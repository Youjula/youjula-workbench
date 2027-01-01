import { desktopRequire } from "./desktop-runtime.ts";
import { runtimeTimers } from "../shared/index.ts";
import { uiText } from "../shared/index.ts";
import { requestUrl } from "obsidian";
import {
  consumeNodeIncomingResponse,
  createDesktopHttpTransport,
  formatTransportError,
  type HttpTransport,
  type HttpTransportRequest,
  type HttpTransportResponse,
} from "../modules/console/model.ts";
import {
  openNodeHttpRequest,
  resolveProxyDirectives,
  type NodeHttpTransportLike,
  type ProxyDirective,
  type ProxyResolverOverrides,
} from "./http-proxy.ts";

function isLoopbackHost(rawUrl: string): boolean {
  try {
    const h = new URL(rawUrl).hostname.replace(/^\[|\]$/g, "").toLowerCase();
    return h === "localhost" || h === "127.0.0.1" || h === "::1" || h.startsWith("127.");
  } catch {
    return false;
  }
}

async function runViaRequestUrl(
  req: HttpTransportRequest,
  requestUrlFn: typeof requestUrl,
): Promise<HttpTransportResponse> {
  if (req.signal?.aborted) throw new DOMException("Aborted", "AbortError");
  const resp = await requestUrlFn({
    url: req.url,
    method: req.method,
    headers: req.headers,
    body: req.body,
    throw: false,
  });
  const contentType = resp.headers?.["content-type"] ?? resp.headers?.["Content-Type"] ?? "";
  return { status: resp.status, body: resp.text ?? "", contentType };
}

function sendViaNodeWithProxy(
  req: HttpTransportRequest,
  proxy: ProxyDirective,
  http: NodeHttpTransportLike,
  https: NodeHttpTransportLike,
): Promise<HttpTransportResponse> {
  return new Promise<HttpTransportResponse>((resolve, reject) => {
    if (req.signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    let settled = false;
    let timer: ReturnType<typeof setTimeout>;
    let destroyTransport: () => void = () => {};
    let activeRes: import("node:http").IncomingMessage | null = null;

    const cleanup = () => {
      runtimeTimers.clearTimeout(timer);
      req.signal?.removeEventListener("abort", onAbort);
    };
    const finishErr = (err: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (activeRes && !activeRes.destroyed) activeRes.destroy();
      destroyTransport();
      if (err instanceof Error && err.name === "AbortError") reject(err);
      else reject(Error(formatTransportError(err)));
    };
    const finishOk = (res: HttpTransportResponse) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(res);
    };
    const resetTimer = () => {
      runtimeTimers.clearTimeout(timer);
      timer = runtimeTimers.setTimeout(() => finishErr(Error(uiText("请求超时（>{}s）", Math.round(req.timeoutMs / 1000)))), req.timeoutMs);
    };
    const onAbort = () => finishErr(new DOMException("Aborted", "AbortError"));
    req.signal?.addEventListener("abort", onAbort, { once: true });
    timer = runtimeTimers.setTimeout(() => finishErr(Error(uiText("请求超时（>{}s）", Math.round(req.timeoutMs / 1000)))), req.timeoutMs);

    const hasContentLength = Object.keys(req.headers ?? {}).some(
      (k) => k.toLowerCase() === "content-length",
    );
    const headers: Record<string, string> = {
      ...(req.headers ?? {}),
      ...(req.body !== undefined && !hasContentLength
        ? { "Content-Length": String(Buffer.byteLength(req.body, "utf8")) }
        : {}),
    };

    try {
      openNodeHttpRequest({
        targetUrl: req.url,
        method: req.method,
        body: req.body,
        headers,
        proxy,
        http,
        https,
        isSettled: () => settled,
        onCleanupHandle: (fn) => { destroyTransport = fn; },
        onFail: finishErr,
        onResponse: (rawRes: import("node:http").IncomingMessage) => {
          activeRes = rawRes;
          consumeNodeIncomingResponse(rawRes, {
            isSettled: () => settled,
            resetTimer,
            onChunk: req.onChunk,
            finishOk,
            finishErr,
          });
        },
      });
    } catch (err) {
      finishErr(err);
    }
  });
}

/**
 * Proxy-aware HTTP transport for AI Console & Gemini Decisions.
 * Reuses Electron/env proxy resolution + HTTP CONNECT tunneling (`http-proxy.ts`)
 * so desktop requests work transparently behind Clash/PAC/system proxies while
 * keeping loopback endpoints direct and streaming SSE natively.
 */
export function createProxyAwareAiHttpTransport(opts?: {
  proxyOverrides?: ProxyResolverOverrides;
  requestUrlFn?: typeof requestUrl;
}): HttpTransport {
  const fallback = createDesktopHttpTransport();
  const reqUrlFn = opts?.requestUrlFn ?? requestUrl;
  return async (req) => {
    const dynRequire = desktopRequire();
    if (typeof dynRequire !== "function") return fallback(req);
    let nodeHttp: NodeHttpTransportLike;
    let nodeHttps: NodeHttpTransportLike;
    try {
      nodeHttp = dynRequire("node:http") as NodeHttpTransportLike;
      nodeHttps = dynRequire("node:https") as NodeHttpTransportLike;
    } catch {
      return fallback(req);
    }

    if (isLoopbackHost(req.url)) {
      return sendViaNodeWithProxy(req, { type: "direct" }, nodeHttp, nodeHttps);
    }

    let directives: ProxyDirective[];
    try {
      directives = await resolveProxyDirectives(req.url, {
        timeoutMs: Math.min(1500, req.timeoutMs),
        signal: req.signal,
        overrides: opts?.proxyOverrides,
      });
    } catch (err) {
      if (req.signal?.aborted || (err instanceof Error && err.name === "AbortError")) {
        throw new DOMException("Aborted", "AbortError");
      }
      throw Error(formatTransportError(err));
    }
    const candidates: ProxyDirective[] = directives.length > 0 ? directives : [{ type: "direct" }];
    let lastErr: unknown = null;
    for (const proxy of candidates) {
      if (req.signal?.aborted) throw new DOMException("Aborted", "AbortError");
      if (proxy.type === "unsupported") {
        if (!req.onChunk && typeof reqUrlFn === "function") {
          try {
            return await runViaRequestUrl(req, reqUrlFn);
          } catch (err) {
            if (req.signal?.aborted || (err instanceof Error && err.name === "AbortError")) {
              throw new DOMException("Aborted", "AbortError");
            }
            lastErr = err;
            continue;
          }
        }
        lastErr = Error(uiText("当前代理类型暂不支持流式请求，请改用 HTTP 代理或直连"));
        continue;
      }
      let chunkEmitted = false;
      const guardedReq: HttpTransportRequest = req.onChunk
        ? {
            ...req,
            onChunk: (text, meta) => {
              chunkEmitted = true;
              req.onChunk!(text, meta);
            },
          }
        : req;
      try {
        return await sendViaNodeWithProxy(guardedReq, proxy, nodeHttp, nodeHttps);
      } catch (err) {
        if (req.signal?.aborted || (err instanceof Error && err.name === "AbortError")) {
          throw new DOMException("Aborted", "AbortError");
        }
        if (chunkEmitted) throw Error(formatTransportError(err));
        lastErr = err;
      }
    }
    throw Error(formatTransportError(lastErr));
  };
}
