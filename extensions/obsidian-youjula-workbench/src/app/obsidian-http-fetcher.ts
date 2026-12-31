import { uiText } from "../shared/index.ts";
import { requestUrl } from "obsidian";
import {
  UnsafeUrlError,
  assertPublicHost,
  assertPublicUrl,
  createPinnedLookup,
  resolvePinnedPublicAddresses,
  resolveRedirectCookie,
  resolveRedirectReferer,
  type HttpFetchOptions,
  type HttpFetchResponse,
  type HttpFetcher,
  type NodePinnedLookup,
  type PublicHostLookup,
} from "../modules/link-preview/index.ts";
import { canUseSocks5Proxy, openSocks5HttpRequest, parseSocks5Authority, type NodeNetConnectLike } from "./socks5-tunnel.ts";
import {
  openNodeHttpRequest,
  resolveProxyDirectives,
  type NodeHttpTransportLike,
  type ProxyDirective,
  type ProxyResolverOverrides,
} from "./http-proxy.ts";
import { abortableDelay, allowHtmlTruncation, concatChunks, createHeadStopProbe, isTransientTransportError } from "./http-body-limits.ts";
import { getKeepAliveAgent } from "./http-connection-pool.ts";

export interface RedirectSafetyGuards {
  assertPublicUrl: (raw: string) => URL;
  assertPublicHost: (
    hostname: string,
    opts?: { signal?: AbortSignal; timeoutMs?: number; url?: string },
  ) => Promise<void>;
}

export interface HttpFetcherTestOverrides {
  nodeModules?: NodeHttpModules | null;
  requestUrlFn?: typeof requestUrl;
  proxyOverrides?: ProxyResolverOverrides;
  dnsLookup?: PublicHostLookup;
}

const DEFAULT_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const MAX_REDIRECTS = 5;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const SUPPORTED_CONTENT_ENCODINGS = new Set(["", "identity", "gzip", "x-gzip", "deflate", "br"]);

interface NodeIncomingMessage {
  statusCode?: number;
  headers: Record<string, string | string[] | undefined>;
  on(event: "data", listener: (chunk: Uint8Array) => void): this;
  on(event: "end", listener: () => void): this;
  on(event: "aborted", listener: () => void): this;
  on(event: "close", listener: () => void): this;
  on(event: "error", listener: (err: Error) => void): this;
  destroy(error?: Error): this;
  pipe<T>(dest: T): T;
}

interface NodeTransformStream {
  on(event: "data", listener: (chunk: Uint8Array) => void): this;
  on(event: "end", listener: () => void): this;
  on(event: "error", listener: (err: Error) => void): this;
  destroy(error?: Error): this;
}

interface NodeZlibOptions {
  maxOutputLength?: number;
}

interface NodeZlibLike {
  createGunzip(opts?: NodeZlibOptions): NodeTransformStream;
  createInflate(opts?: NodeZlibOptions): NodeTransformStream;
  createBrotliDecompress?(opts?: NodeZlibOptions): NodeTransformStream;
}

interface NodeHttpModules {
  http: NodeHttpTransportLike;
  https: NodeHttpTransportLike;
  zlib: NodeZlibLike | null;
  net?: { connect: NodeNetConnectLike } | null;
}

function loadNodeBuiltin<T>(id: string): T | null {
  const proc = (
    globalThis as {
      process?: {
        getBuiltinModule?: (name: string) => unknown;
        mainModule?: { require?: (name: string) => unknown };
      };
    }
  ).process;
  const builtin =
    proc?.getBuiltinModule?.(id) ?? proc?.getBuiltinModule?.(`node:${id}`);
  if (builtin) return builtin as T;

  const gReq = (globalThis as { require?: (name: string) => unknown }).require;
  const req =
    typeof gReq === "function"
      ? gReq
      : typeof proc?.mainModule?.require === "function"
        ? proc.mainModule.require.bind(proc.mainModule)
        : null;
  if (req) {
    try {
      return req(id) as T;
    } catch {
      try {
        return req(`node:${id}`) as T;
      } catch {
        return null;
      }
    }
  }
  return null;
}

function resolveNodeHttpModules(): NodeHttpModules | null {
  const http = loadNodeBuiltin<NodeHttpTransportLike & { request?: unknown }>("http");
  const https = loadNodeBuiltin<NodeHttpTransportLike & { request?: unknown }>("https");
  if (typeof http?.request !== "function" || typeof https?.request !== "function") return null;
  const zlib = loadNodeBuiltin<NodeZlibLike>("zlib");
  const net = loadNodeBuiltin<{ connect?: NodeNetConnectLike }>("net");
  return { http, https, zlib, net: typeof net?.connect === "function" ? { connect: net.connect } : null };
}

function normalizeHeaders(
  headers: Record<string, string | string[] | undefined> | undefined,
): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers) return out;
  for (const [k, v] of Object.entries(headers)) {
    if (typeof v === "string") {
      out[k.toLowerCase()] = v;
    } else if (Array.isArray(v) && v.length > 0) {
      out[k.toLowerCase()] = v.join(", ");
    }
  }
  return out;
}

function fetchSingleHopNode(
  targetUrl: string,
  opts: HttpFetchOptions,
  modules: NodeHttpModules,
  remainingMs: number,
  proxy: ProxyDirective = { type: "direct" },
  lookup?: NodePinnedLookup,
): Promise<HttpFetchResponse & { redirectLocation?: string }> {
  if (opts.signal?.aborted) {
    return Promise.reject(Error(uiText("请求已取消")));
  }
  if (remainingMs <= 0) {
    return Promise.reject(Error(uiText("请求超时")));
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let destroyTransport: (() => void) | null = null;
    let bodyStream: NodeTransformStream | NodeIncomingMessage | null = null;

    const cleanup = () => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      opts.signal?.removeEventListener("abort", onAbort);
    };

    const teardown = () => { try { bodyStream?.destroy(); } catch {} try { destroyTransport?.(); } catch {} };
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      teardown();
      reject(err);
    };

    const succeed = (val: HttpFetchResponse & { redirectLocation?: string }) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(val);
    };

    const onAbort = () => fail(Error(uiText("请求已取消")));
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    timer = setTimeout(() => fail(Error(uiText("请求超时"))), remainingMs);

    try {
      const headers: Record<string, string> = {
        "User-Agent": opts.userAgent || DEFAULT_UA,
        Accept: opts.accept,
        "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
        "Accept-Encoding": modules.zlib ? "gzip, deflate, br" : "identity",
      };
      if (opts.referer && !/[\r\n]/.test(opts.referer)) {
        headers.Referer = opts.referer;
      }
      if (opts.cookie && !/[\r\n]/.test(opts.cookie)) {
        headers.Cookie = opts.cookie;
      }
      const handleResponse = (res: NodeIncomingMessage) => {
        const status = res.statusCode ?? 0;
        const respHeaders = normalizeHeaders(res.headers);
        if (REDIRECT_STATUSES.has(status) && respHeaders.location !== undefined) {
          try { res.destroy(); } catch {}
          succeed({
            status,
            headers: respHeaders,
            bytes: new Uint8Array(0),
            url: targetUrl,
            redirectLocation: respHeaders.location,
          });
          return;
        }

        const encoding = (respHeaders["content-encoding"] ?? "").trim().toLowerCase();
        if (encoding.includes(",") || !SUPPORTED_CONTENT_ENCODINGS.has(encoding)) {
          return fail(Error(uiText("不支持的响应编码: {}", encoding)));
        }
        const isCompressed = encoding !== "" && encoding !== "identity";
        const allowTruncate = allowHtmlTruncation(opts, respHeaders);
        const rawCap = allowTruncate ? Math.max(opts.maxBytes * 4, 8 * 1024 * 1024) : Math.max(opts.maxBytes * 4, opts.maxBytes);
        const declaredLen = Number(respHeaders["content-length"]);
        if (!allowTruncate && Number.isFinite(declaredLen) && declaredLen > (isCompressed ? rawCap : opts.maxBytes)) {
          return fail(Error(uiText("响应体积超出上限")));
        }

        const zlibOpts: NodeZlibOptions = { maxOutputLength: opts.maxBytes + (allowTruncate ? 512 * 1024 : 1) };
        let stream: NodeTransformStream | NodeIncomingMessage = res;
        if (encoding === "gzip" || encoding === "x-gzip") {
          if (!modules.zlib) return fail(Error(uiText("缺少 gzip 解压支持")));
          stream = res.pipe(modules.zlib.createGunzip(zlibOpts));
        } else if (encoding === "deflate") {
          if (!modules.zlib) return fail(Error(uiText("缺少 deflate 解压支持")));
          stream = res.pipe(modules.zlib.createInflate(zlibOpts));
        } else if (encoding === "br") {
          if (!modules.zlib?.createBrotliDecompress) return fail(Error(uiText("缺少 br 解压支持")));
          stream = res.pipe(modules.zlib.createBrotliDecompress(zlibOpts));
        }
        bodyStream = stream;

        let resEnded = false;
        const onPrematureClose = () => {
          if (!settled && !resEnded) fail(Object.assign(Error(uiText("连接意外中断")), { code: "ECONNRESET" }));
        };
        res.on("end", () => { resEnded = true; });
        res.on("aborted", onPrematureClose);
        res.on("close", onPrematureClose);
        res.on("error", (err) => fail(err));
        if (stream !== res) {
          let rawBytes = 0;
          res.on("data", (chunk) => {
            if (settled) return;
            rawBytes += chunk.byteLength;
            if (rawBytes > rawCap) fail(Error(uiText("响应体积超出上限")));
          });
        }

        const chunks: Uint8Array[] = [];
        let totalBytes = 0;
        // Settle first so the teardown-triggered close/abort events are ignored.
        const succeedTruncated = (bytes = concatChunks(chunks)) => {
          succeed({ status, headers: respHeaders, bytes, url: targetUrl, truncated: true });
          teardown();
          try { res.destroy(); } catch {}
        };
        // stopAfterHead: settle on a useful `<head>` prefix (checked once) with the same teardown order.
        const headProbe = allowTruncate && opts.stopAfterHead === true ? createHeadStopProbe(opts.maxBytes) : null;
        stream.on("data", (chunk) => {
          if (settled) return;
          const head = headProbe?.(chunk, chunks);
          if (head) return succeedTruncated(head);
          if (allowTruncate && totalBytes + chunk.byteLength >= opts.maxBytes) {
            chunks.push(chunk.subarray(0, opts.maxBytes - totalBytes));
            return succeedTruncated();
          }
          totalBytes += chunk.byteLength;
          if (totalBytes > opts.maxBytes) return fail(Error(uiText("响应体积超出上限")));
          chunks.push(chunk);
        });
        stream.on("end", () => {
          if (settled) return;
          succeed({ status, headers: respHeaders, bytes: concatChunks(chunks), url: targetUrl });
        });
        stream.on("error", (err) => {
          const code = (err as { code?: string }).code;
          if (code === "ERR_BUFFER_TOO_LARGE" && allowTruncate && chunks.length > 0 && !settled) return succeedTruncated();
          fail(code === "ERR_BUFFER_TOO_LARGE" ? Error(uiText("响应体积超出上限")) : err);
        });
      };

      const netConnect = modules.net?.connect ?? loadNodeBuiltin<{ connect?: NodeNetConnectLike }>("net")?.connect;
      const socksProxy = proxy.type === "unsupported" && proxy.scheme === "socks5" ? parseSocks5Authority(proxy.raw) : null;
      if (socksProxy && typeof netConnect === "function") {
        openSocks5HttpRequest({ targetUrl, headers, proxy: socksProxy, netConnect, http: modules.http, https: modules.https, isSettled: () => settled, onResponse: handleResponse, onFail: fail, onCleanupHandle: (fn) => { destroyTransport = fn; } });
      } else {
        // Keep-alive only for plain direct requests; truncation-capable HTML fetches stay `agent: false` + `Connection: close`.
        const isHttps = targetUrl.startsWith("https:"), keepAliveAgent = proxy.type === "direct" && opts.truncateHtmlOnMaxBytes !== true ? getKeepAliveAgent(isHttps, isHttps ? modules.https : modules.http) : false;
        openNodeHttpRequest({ targetUrl, headers, proxy, http: modules.http, https: modules.https, lookup, keepAliveAgent, isSettled: () => settled, onResponse: handleResponse, onFail: fail, onCleanupHandle: (fn) => { destroyTransport = fn; } });
      }
    } catch (err) {
      fail(err instanceof Error ? err : Error(String(err)));
    }
  });
}

async function resolveDirectHopLookup(
  parsedCur: URL,
  opts: HttpFetchOptions,
  deadline: number,
  guards?: RedirectSafetyGuards,
  dnsLookup?: PublicHostLookup,
): Promise<NodePinnedLookup> {
  const budget = deadline - Date.now();
  if (budget <= 0) throw Error(uiText("请求超时"));
  const dnsOpts = { signal: opts.signal, timeoutMs: Math.min(5000, Math.max(1, budget)), url: parsedCur.href };
  if (guards) await guards.assertPublicHost(parsedCur.hostname, dnsOpts);
  const pinned = await resolvePinnedPublicAddresses(parsedCur.hostname, { ...dnsOpts, customLookup: dnsLookup });
  return createPinnedLookup(parsedCur.hostname, pinned);
}

async function fetchViaNodeStream(
  url: string,
  opts: HttpFetchOptions,
  modules: NodeHttpModules,
  guards?: RedirectSafetyGuards,
  requestUrlFn: typeof requestUrl = requestUrl,
  proxyOverrides?: ProxyResolverOverrides,
  dnsLookup?: PublicHostLookup,
): Promise<HttpFetchResponse> {
  let currentUrl = url;
  let activeReferer = opts.referer;
  let activeCookie = opts.cookie;
  const deadline = Date.now() + opts.timeoutMs;
  const checkUrl = guards?.assertPublicUrl ?? assertPublicUrl;
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
    if (opts.signal?.aborted) throw Error(uiText("请求已取消"));
    const parsedCur = checkUrl(currentUrl);
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) throw Error(uiText("请求超时"));
    const directives = await resolveProxyDirectives(currentUrl, { timeoutMs: remainingMs, signal: opts.signal, overrides: proxyOverrides });
    const primary = directives[0] ?? { type: "direct" as const };
    let activeDirective: ProxyDirective = primary;
    if (primary.type === "unsupported") {
      const netConn = modules.net?.connect ?? loadNodeBuiltin<{ connect?: NodeNetConnectLike }>("net")?.connect;
      if (!(primary.scheme === "socks5" && canUseSocks5Proxy(primary.raw, netConn))) {
        if (!activeCookie && opts.followRedirects !== false) {
          return fetchViaRequestUrl(currentUrl, { ...opts, referer: activeReferer, timeoutMs: Math.max(1, deadline - Date.now()) }, guards, requestUrlFn, { skipHostDnsCheck: true, proxyOverrides });
        }
        if (directives.some((d) => d.type === "direct")) activeDirective = { type: "direct" };
        else throw Error(uiText("当前代理协议 ({}) 暂不支持隔离 Cookie 或禁止重定向请求", primary.scheme));
      }
    }
    const directLookup =
      activeDirective.type === "direct"
        ? await resolveDirectHopLookup(parsedCur, opts, deadline, guards, dnsLookup)
        : undefined;

    const hopOpts = { ...opts, referer: activeReferer, cookie: activeCookie };
    const runHop = (d: ProxyDirective, l?: NodePinnedLookup) => fetchSingleHopNode(currentUrl, hopOpts, modules, deadline - Date.now(), d, l);
    let hop: HttpFetchResponse & { redirectLocation?: string };
    try {
      // One retry on the same directive for a transient pre-response transport disconnect.
      hop = await runHop(activeDirective, directLookup).catch(async (err: unknown) => {
        if (!isTransientTransportError(err) || opts.signal?.aborted || deadline - Date.now() <= 1200) throw err;
        await abortableDelay(150, opts.signal);
        return runHop(activeDirective, directLookup);
      });
    } catch (err) {
      const canRetryDirect =
        activeDirective.type === "http" &&
        directives.some((d) => d.type === "direct") &&
        !opts.signal?.aborted &&
        deadline - Date.now() > 250;
      if (!canRetryDirect) throw err;
      const retryLookup = await resolveDirectHopLookup(parsedCur, opts, deadline, guards, dnsLookup);
      hop = await runHop({ type: "direct" }, retryLookup);
    }
    if (hop.redirectLocation !== undefined) {
      if (opts.followRedirects === false) {
        return { status: hop.status, headers: hop.headers, bytes: hop.bytes, url: currentUrl };
      }
      if (redirects >= MAX_REDIRECTS) throw Error(uiText("重定向次数过多"));
      const rawLoc = hop.redirectLocation.trim();
      if (!rawLoc || /[\r\n]/.test(rawLoc)) throw Error(uiText("重定向目标地址无效"));
      const parsedNext = checkUrl(new URL(rawLoc, currentUrl).href);
      if (opts.signal?.aborted) throw Error(uiText("请求已取消"));
      if (deadline - Date.now() <= 0) throw Error(uiText("请求超时"));
      activeReferer = resolveRedirectReferer(currentUrl, parsedNext.href, activeReferer);
      activeCookie = resolveRedirectCookie(currentUrl, parsedNext.href, activeCookie);
      currentUrl = parsedNext.href;
      continue;
    }
    return { status: hop.status, headers: hop.headers, bytes: hop.bytes, url: currentUrl, ...(hop.truncated ? { truncated: true } : {}) };
  }
  throw Error(uiText("重定向次数过多"));
}

async function fetchViaRequestUrl(
  url: string,
  opts: HttpFetchOptions,
  guards?: RedirectSafetyGuards,
  requestUrlFn: typeof requestUrl = requestUrl,
  reqOpts?: { skipHostDnsCheck?: boolean; proxyOverrides?: ProxyResolverOverrides },
): Promise<HttpFetchResponse> {
  if (opts.signal?.aborted) throw Error(uiText("请求已取消"));
  if (opts.cookie) throw Error(uiText("当前运行环境不支持安全隔离 Cookie 请求"));
  if (opts.followRedirects === false) throw Error(uiText("当前运行环境不支持禁止重定向请求"));
  const checkUrl = guards?.assertPublicUrl ?? assertPublicUrl;
  const checkHost = guards?.assertPublicHost ?? assertPublicHost;
  const startUrl = checkUrl(url);
  let usingProxy = Boolean(reqOpts?.skipHostDnsCheck);
  if (!reqOpts?.skipHostDnsCheck) {
    const directives = await resolveProxyDirectives(startUrl.href, { timeoutMs: opts.timeoutMs, signal: opts.signal, overrides: reqOpts?.proxyOverrides });
    usingProxy = directives.length > 0 && directives[0].type !== "direct";
    if (!usingProxy) {
      await checkHost(startUrl.hostname, {
        signal: opts.signal,
        timeoutMs: Math.min(5000, Math.max(1, opts.timeoutMs)),
        url: startUrl.href,
      });
    }
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  try {
    const abortGuards: Promise<never>[] = [
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(Error(uiText("请求超时"))), opts.timeoutMs);
      }),
    ];
    if (opts.signal) {
      abortGuards.push(
        new Promise<never>((_, reject) => {
          onAbort = () => reject(Error(uiText("请求已取消")));
          opts.signal!.addEventListener("abort", onAbort, { once: true });
        }),
      );
    }
    const headers: Record<string, string> = {
      "User-Agent": opts.userAgent || DEFAULT_UA,
      Accept: opts.accept,
      "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
    };
    if (opts.referer && !/[\r\n]/.test(opts.referer)) {
      headers.Referer = opts.referer;
    }
    const res = await Promise.race([
      requestUrlFn({ url: startUrl.href, method: "GET", throw: false, headers }),
      ...abortGuards,
    ]);
    let bytes = new Uint8Array(res.arrayBuffer);
    const normHeaders = normalizeHeaders(res.headers);
    const truncated = bytes.byteLength > opts.maxBytes && allowHtmlTruncation(opts, normHeaders);
    if (bytes.byteLength > opts.maxBytes && !truncated) throw Error(uiText("响应体积超出上限"));
    if (truncated) bytes = bytes.slice(0, opts.maxBytes); // copy so the oversized buffer can be released
    const rawResolved = (res as { url?: unknown }).url;
    if (typeof rawResolved !== "string" || !rawResolved.trim()) {
      throw new UnsafeUrlError(uiText("回退请求未返回最终跳转地址，已拒绝可能存在 SSRF 风险的响应"));
    }
    const finalParsed = checkUrl(rawResolved);
    if (!usingProxy) {
      await checkHost(finalParsed.hostname, {
        signal: opts.signal,
        timeoutMs: Math.min(5000, Math.max(1, opts.timeoutMs)),
        url: finalParsed.href,
      });
    }
    return { status: res.status, headers: normHeaders, bytes, url: finalParsed.href, ...(truncated ? { truncated: true } : {}) };
  } finally {
    if (timer) clearTimeout(timer);
    if (onAbort && opts.signal) opts.signal.removeEventListener("abort", onAbort);
  }
}

export function createObsidianHttpFetcher(
  guards?: RedirectSafetyGuards,
  testOverrides?: HttpFetcherTestOverrides,
): HttpFetcher {
  let nodeModules: NodeHttpModules | null | undefined = testOverrides?.nodeModules;
  const requestUrlFn = testOverrides?.requestUrlFn ?? requestUrl;
  return async (url, opts) => {
    if (nodeModules === undefined) nodeModules = resolveNodeHttpModules();
    if (nodeModules) {
      return fetchViaNodeStream(url, opts, nodeModules, guards, requestUrlFn, testOverrides?.proxyOverrides, testOverrides?.dnsLookup);
    }
    return fetchViaRequestUrl(url, opts, guards, requestUrlFn, {
      proxyOverrides: testOverrides?.proxyOverrides,
    });
  };
}
