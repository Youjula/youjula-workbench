import { uiText } from "../shared/index.ts";
import { assertPublicUrl, type NodePinnedLookup } from "../modules/link-preview/index.ts";
import { getCachedProxyDirectives, setCachedProxyDirectives } from "./http-connection-pool.ts";

export type ProxyDirective =
  | { type: "direct" }
  | { type: "http"; host: string; port: number; authHeader?: string }
  | { type: "unsupported"; scheme: string; raw: string };

export interface ProxyResolverOverrides {
  resolveElectronProxy?: (url: string) => Promise<string | null> | string | null;
  env?: Record<string, string | undefined>;
}

interface ElectronRemoteSessionLike {
  session?: {
    defaultSession?: {
      resolveProxy?: (url: string) => Promise<string>;
    };
  };
  remote?: ElectronRemoteSessionLike;
}

function parseAuthority(rawAuthority: string): { host: string; port: number } | null {
  const trimmed = rawAuthority.trim();
  if (!trimmed || /[\s/\\]/.test(trimmed)) return null;
  let host = "";
  let portStr = "";
  if (trimmed.startsWith("[")) {
    const closeIdx = trimmed.indexOf("]");
    if (closeIdx <= 1 || trimmed[closeIdx + 1] !== ":") return null;
    host = trimmed.slice(1, closeIdx);
    portStr = trimmed.slice(closeIdx + 2);
  } else {
    const colonIdx = trimmed.lastIndexOf(":");
    if (colonIdx <= 0) return null;
    host = trimmed.slice(0, colonIdx);
    portStr = trimmed.slice(colonIdx + 1);
    if (host.includes(":")) return null;
  }
  if (!host || !/^\d{1,5}$/.test(portStr)) return null;
  const port = Number(portStr);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { host, port };
}

/**
 * Parses a Chromium / PAC proxy resolution string (e.g. `"PROXY 127.0.0.1:7897; DIRECT"`).
 */
export function parsePacProxyString(raw: string): ProxyDirective[] {
  if (typeof raw !== "string" || !raw.trim()) return [];
  const out: ProxyDirective[] = [];
  for (const seg of raw.split(";")) {
    const entry = seg.trim();
    if (!entry) continue;
    if (/^DIRECT$/i.test(entry)) {
      out.push({ type: "direct" });
      continue;
    }
    const match = /^(PROXY|HTTP|HTTPS|SOCKS5|SOCKS4|SOCKS)\s+(.+)$/i.exec(entry);
    if (!match) continue;
    const kind = match[1].toUpperCase();
    const rest = match[2].trim();
    if (kind === "PROXY" || kind === "HTTP") {
      const parsed = parseAuthority(rest);
      if (parsed) {
        out.push({ type: "http", host: parsed.host, port: parsed.port });
      }
      continue;
    }
    out.push({ type: "unsupported", scheme: kind.toLowerCase(), raw: entry });
  }
  return out;
}

function parseNoProxyToken(token: string): { host: string; port?: number } | null {
  const clean = token.trim();
  if (!clean) return null;
  let host = clean;
  let portStr: string | undefined;
  if (clean.startsWith("[")) {
    const closeIdx = clean.indexOf("]");
    if (closeIdx <= 1) return null;
    host = clean.slice(1, closeIdx);
    const tail = clean.slice(closeIdx + 1);
    if (tail) {
      if (!tail.startsWith(":")) return null;
      portStr = tail.slice(1);
    }
  } else {
    const colonIdx = clean.indexOf(":");
    if (colonIdx > 0 && colonIdx === clean.lastIndexOf(":")) {
      const candidatePort = clean.slice(colonIdx + 1);
      if (/^\d{1,5}$/.test(candidatePort)) {
        host = clean.slice(0, colonIdx);
        portStr = candidatePort;
      }
    }
  }
  const normalized = host.toLowerCase().replace(/^\.+/, "").replace(/\.+$/, "");
  if (!normalized) return null;
  if (portStr === undefined) return { host: normalized };
  const port = Number(portStr);
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? { host: normalized, port } : null;
}

/**
 * Matches standard `NO_PROXY` rules including `*`, `.domain.com`, bare `domain.com`,
 * IPv6 brackets, and optional `:port` qualifiers without matching unrelated suffixes.
 */
export function isNoProxyHost(hostname: string, port: number, noProxyRaw?: string): boolean {
  if (!noProxyRaw) return false;
  const cleanHost = hostname.replace(/^\[|\]$/g, "").toLowerCase().replace(/\.+$/, "");
  if (!cleanHost) return false;
  for (const token of noProxyRaw.split(/[\s,]+/)) {
    if (!token) continue;
    if (token === "*") return true;
    const rule = parseNoProxyToken(token);
    if (!rule) continue;
    if (rule.port !== undefined && rule.port !== port) continue;
    if (cleanHost === rule.host || cleanHost.endsWith(`.${rule.host}`)) return true;
  }
  return false;
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function encodeBase64Utf8(text: string): string {
  const bufCtor = (globalThis as {
    Buffer?: { from(input: string, enc: string): { toString(enc: string): string } };
  }).Buffer;
  if (bufCtor) {
    return bufCtor.from(text, "utf8").toString("base64");
  }
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

/**
 * Resolves standard `HTTPS_PROXY` / `HTTP_PROXY` / `ALL_PROXY` + `NO_PROXY` settings
 * when OS/Electron proxy inspection is unavailable or returns `DIRECT`.
 */
export function resolveEnvProxyForUrl(
  targetUrl: string,
  env?: Record<string, string | undefined>,
): ProxyDirective[] {
  const sourceEnv =
    env ??
    (globalThis as { process?: { env?: Record<string, string | undefined> } }).process
      ?.env ??
    {};
  let u: URL;
  try {
    u = new URL(targetUrl);
  } catch {
    return [{ type: "direct" }];
  }
  const port = u.port ? Number(u.port) : u.protocol === "https:" ? 443 : 80;
  const noProxy = sourceEnv.NO_PROXY ?? sourceEnv.no_proxy;
  if (isNoProxyHost(u.hostname, port, noProxy)) {
    return [{ type: "direct" }];
  }

  const keys =
    u.protocol === "https:"
      ? ["HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"]
      : ["HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"];
  let rawProxy = "";
  for (const key of keys) {
    const val = sourceEnv[key]?.trim();
    if (val) {
      rawProxy = val;
      break;
    }
  }
  if (!rawProxy) return [{ type: "direct" }];

  const normalized = rawProxy.includes("://") ? rawProxy : `http://${rawProxy}`;
  let p: URL;
  try {
    p = new URL(normalized);
  } catch {
    return [{ type: "direct" }];
  }
  const scheme = p.protocol.replace(/:$/, "").toLowerCase();
  if (scheme === "http") {
    const host = p.hostname.replace(/^\[|\]$/g, "");
    const pPort = p.port ? Number(p.port) : 80;
    if (!host || !Number.isInteger(pPort) || pPort < 1 || pPort > 65535) {
      return [{ type: "direct" }];
    }
    const authHeader =
      p.username || p.password
        ? `Basic ${encodeBase64Utf8(`${safeDecode(p.username)}:${safeDecode(p.password)}`)}`
        : undefined;
    return [
      {
        type: "http",
        host,
        port: pPort,
        ...(authHeader ? { authHeader } : {}),
      },
    ];
  }
  if (
    scheme === "https" ||
    scheme === "socks" ||
    scheme === "socks4" ||
    scheme === "socks4a" ||
    scheme === "socks5" ||
    scheme === "socks5h"
  ) {
    return [{ type: "unsupported", scheme, raw: `${p.protocol}//${p.host}` }];
  }
  return [{ type: "direct" }];
}

function loadElectronResolveProxy(): ((url: string) => Promise<string>) | null {
  const proc = (globalThis as {
    process?: { mainModule?: { require?: (id: string) => unknown } };
  }).process;
  const gReq = (globalThis as { require?: (id: string) => unknown }).require;
  const req =
    typeof gReq === "function"
      ? gReq
      : typeof proc?.mainModule?.require === "function"
        ? proc.mainModule.require.bind(proc.mainModule)
        : null;
  if (typeof req !== "function") return null;
  for (const modName of ["@electron/remote", "electron"]) {
    try {
      const loaded = req(modName) as ElectronRemoteSessionLike | undefined;
      const cand = modName === "electron" ? loaded?.remote : loaded;
      const defaultSession = cand?.session?.defaultSession;
      if (typeof defaultSession?.resolveProxy === "function") {
        return (targetUrl) => defaultSession.resolveProxy!(targetUrl);
      }
    } catch {}
  }
  return null;
}

async function resolveViaElectronWithGuard(
  targetUrl: string,
  fn: (url: string) => Promise<string | null> | string | null,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<string | null> {
  if (signal?.aborted) {
    throw Error(uiText("请求已取消"));
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  try {
    const guards: Array<Promise<string | null>> = [
      new Promise<string | null>((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs);
      }),
    ];
    if (signal) {
      guards.push(
        new Promise<never>((_, reject) => {
          onAbort = () => reject(Error(uiText("请求已取消")));
          signal.addEventListener("abort", onAbort, { once: true });
        }),
      );
    }
    const call = Promise.resolve()
      .then(() => fn(targetUrl))
      .catch(() => null);
    return await Promise.race([call, ...guards]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (onAbort && signal) {
      signal.removeEventListener("abort", onAbort);
    }
  }
}

type ProxyResolveOptions = { timeoutMs?: number; signal?: AbortSignal; overrides?: ProxyResolverOverrides };

/**
 * Resolves proxy directives with Electron's live system/PAC session resolver first,
 * falling back to standard proxy environment variables when Electron yields `DIRECT`.
 * Live (un-overridden) results are cached per origin for 10 s; injected overrides never are.
 */
export async function resolveProxyDirectives(targetUrl: string, opts?: ProxyResolveOptions): Promise<ProxyDirective[]> {
  if (opts?.signal?.aborted) {
    throw Error(uiText("请求已取消"));
  }
  const cacheable = opts?.overrides === undefined;
  const cached = cacheable ? getCachedProxyDirectives(targetUrl) : null;
  if (cached) return cached;
  const directives = await resolveProxyDirectivesUncached(targetUrl, opts);
  if (cacheable) setCachedProxyDirectives(targetUrl, directives);
  return directives;
}

async function resolveProxyDirectivesUncached(targetUrl: string, opts?: ProxyResolveOptions): Promise<ProxyDirective[]> {
  const electronFn = opts?.overrides?.resolveElectronProxy ?? loadElectronResolveProxy();
  if (electronFn) {
    const timeoutMs = Math.min(1500, Math.max(100, opts?.timeoutMs ?? 1500));
    const rawPac = await resolveViaElectronWithGuard(targetUrl, electronFn, timeoutMs, opts?.signal);
    const parsed = rawPac ? parsePacProxyString(rawPac) : [];
    if (parsed.length > 0 && parsed[0].type !== "direct") {
      return parsed;
    }
  }
  return resolveEnvProxyForUrl(targetUrl, opts?.overrides?.env);
}

/**
 * Wraps `assertPublicHost` so explicit OS/env proxies avoid failing on corporate split-DNS
 * or local DNS blackholing while still hard-blocking local/private literal URLs.
 */
export function createProxyAwareHostCheck(
  baseHostCheck: (
    hostname: string,
    opts?: { signal?: AbortSignal; timeoutMs?: number; url?: string },
  ) => Promise<void>,
  overrides?: ProxyResolverOverrides,
): (
  hostname: string,
  opts?: { signal?: AbortSignal; timeoutMs?: number; url?: string },
) => Promise<void> {
  return async (hostname, opts) => {
    const cleanHost = hostname.trim();
    const formattedHost =
      cleanHost.includes(":") && !cleanHost.startsWith("[")
        ? `[${cleanHost}]`
        : cleanHost;
    const targetUrl = opts?.url ?? `https://${formattedHost}/`;
    assertPublicUrl(targetUrl);
    const directives = await resolveProxyDirectives(targetUrl, {
      timeoutMs: opts?.timeoutMs,
      signal: opts?.signal,
      overrides,
    });
    if (directives.length > 0 && directives[0].type !== "direct") {
      return;
    }
    await baseHostCheck(hostname, opts);
  };
}

export function isIpHostname(hostname: string): boolean {
  const clean = hostname.replace(/^\[|\]$/g, "").split("%")[0];
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(clean)) return true;
  return clean.includes(":");
}

export function formatConnectAuthority(url: URL): string {
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const formattedHost = host.includes(":") ? `[${host}]` : host;
  const port = url.port || (url.protocol === "https:" ? "443" : "80");
  return `${formattedHost}:${port}`;
}

export interface NodeDuplexSocketLike {
  on(event: "error", listener: (err: Error) => void): this;
  destroy(error?: Error): this;
  unshift?(chunk: Uint8Array): void;
}
export interface NodeIncomingBase {
  statusCode?: number;
  destroy(error?: Error): this;
}
export interface NodeClientRequestBase {
  on(event: "error", listener: (err: Error) => void): this;
  on(event: "connect", listener: (res: NodeIncomingBase, socket: NodeDuplexSocketLike, head?: Uint8Array) => void): this;
  on(event: "response", listener: (res: NodeIncomingBase) => void): this;
  destroy(error?: Error): this;
  write?(chunk: string, encoding?: string): unknown;
  end(): void;
}
export interface NodeHttpRequestOpts {
  host?: string;
  hostname?: string;
  port: number;
  path: string;
  method: string;
  headers: Record<string, string>;
  socket?: NodeDuplexSocketLike;
  agent?: unknown;
  lookup?: NodePinnedLookup;
  servername?: string;
  rejectUnauthorized?: boolean;
}
export interface NodeHttpTransportLike {
  request(options: NodeHttpRequestOpts, callback?: (res: never) => void): NodeClientRequestBase;
}

const safeDestroy = (target: { destroy?: () => void } | null | undefined): void => {
  try { target?.destroy?.(); } catch {}
};

/**
 * Opens a direct, HTTP-proxied, or CONNECT-tunneled TLS Node request while ensuring
 * aborts/timeouts tear down pending CONNECT sockets without leaks.
 */
export function openNodeHttpRequest(params: {
  targetUrl: string;
  method?: "GET" | "POST";
  body?: string;
  headers: Record<string, string>;
  proxy: ProxyDirective;
  http: NodeHttpTransportLike;
  https: NodeHttpTransportLike;
  lookup?: NodePinnedLookup;
  keepAliveAgent?: unknown;
  isSettled: () => boolean;
  onResponse: (res: never) => void;
  onFail: (err: Error) => void;
  onCleanupHandle: (destroyAll: () => void) => void;
}): void {
  let req: NodeClientRequestBase | null = null, connectReq: NodeClientRequestBase | null = null, tunnelSocket: NodeDuplexSocketLike | null = null;
  params.onCleanupHandle(() => { safeDestroy(req); safeDestroy(connectReq); safeDestroy(tunnelSocket); });
  const parsed = new URL(params.targetUrl), method = params.method ?? "GET";
  const sendReq = (target: NodeClientRequestBase) => {
    target.on("error", params.onFail);
    if (params.body !== undefined) target.write?.(params.body, "utf8");
    target.end();
  };
  if (params.proxy.type === "direct") {
    const isHttps = parsed.protocol === "https:", hostOnly = parsed.hostname.replace(/^\[|\]$/g, "");
    const servername = isHttps && !isIpHostname(hostOnly) ? hostOnly : undefined;
    req = (isHttps ? params.https : params.http).request({
      hostname: hostOnly, port: parsed.port ? Number(parsed.port) : isHttps ? 443 : 80,
      path: `${parsed.pathname}${parsed.search}` || "/", method, agent: params.keepAliveAgent || false,
      headers: { Host: parsed.host, ...params.headers, Connection: params.keepAliveAgent ? "keep-alive" : "close" },
      ...(params.lookup ? { lookup: params.lookup } : {}), ...(servername ? { servername } : {}), ...(isHttps ? { rejectUnauthorized: true } : {}),
    }, params.onResponse);
    sendReq(req); return;
  }
  if (params.proxy.type !== "http") { params.onFail(Error(uiText("不支持直连的代理类型"))); return; }
  const proxyAuth = params.proxy.authHeader ? { "Proxy-Authorization": params.proxy.authHeader } : undefined;
  if (parsed.protocol === "http:") {
    req = params.http.request({
      host: params.proxy.host, port: params.proxy.port, method, path: parsed.href,
      headers: { Host: parsed.host, ...params.headers, ...proxyAuth, Connection: "close" }, agent: false,
    }, params.onResponse);
    sendReq(req); return;
  }
  const authority = formatConnectAuthority(parsed);
  connectReq = params.http.request({ host: params.proxy.host, port: params.proxy.port, method: "CONNECT", path: authority, headers: { Host: authority, ...proxyAuth }, agent: false });
  connectReq.on("error", params.onFail);
  connectReq.on("response", (pRes) => { safeDestroy(pRes); params.onFail(Error(uiText("代理拒绝连接 (HTTP {})", pRes.statusCode ?? 0))); });
  connectReq.on("connect", (pRes, socket, head) => {
    tunnelSocket = socket;
    if (params.isSettled()) return safeDestroy(socket);
    if ((pRes.statusCode ?? 0) !== 200) { safeDestroy(pRes); safeDestroy(socket); return params.onFail(Error(uiText("代理隧道失败 (HTTP {})", pRes.statusCode ?? 0))); }
    if (head && head.byteLength > 0 && socket.unshift) socket.unshift(head);
    socket.on("error", params.onFail);
    const hostOnly = parsed.hostname.replace(/^\[|\]$/g, ""), servername = isIpHostname(hostOnly) ? undefined : hostOnly;
    req = params.https.request({
      host: hostOnly, port: parsed.port ? Number(parsed.port) : 443, path: `${parsed.pathname}${parsed.search}` || "/", method,
      headers: { Host: parsed.host, ...params.headers, Connection: "close" }, socket, agent: false,
      ...(servername ? { servername } : {}), rejectUnauthorized: true,
    }, params.onResponse);
    sendReq(req);
  });
  connectReq.end();
}
