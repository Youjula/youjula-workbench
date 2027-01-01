import { desktopRequire } from "./desktop-runtime.ts";
import { runtimeTimers } from "../shared/index.ts";
import { uiText } from "../shared/index.ts";
import {
  assertPublicHost,
  detectBlockedUrl,
  DOUYIN_HOSTS,
  type DouyinBrowserFallback,
  type DouyinHydratedDetail,
  type DouyinTarget,
} from "../modules/link-preview/index.ts";

interface RemoteSession {
  webRequest?: {
    onBeforeRequest(
      cb: ((details: { url: string; resourceType?: string }, done: (r: { cancel?: boolean }) => void) => void) | null,
    ): void;
  };
  clearStorageData?: () => Promise<void>;
  on?: (event: string, cb: (ev: unknown, item: { cancel?: () => void }) => void) => void;
  removeAllListeners?: (event?: string) => void;
}

interface RemoteWebContents {
  session: RemoteSession;
  getURL(): string;
  loadURL(url: string): Promise<void>;
  executeJavaScript<T = unknown>(code: string, userGesture?: boolean): Promise<T>;
  stop?: () => void;
  on?: (event: string, listener: (...args: unknown[]) => void) => void;
  removeListener?: (event: string, listener: (...args: unknown[]) => void) => void;
  setWindowOpenHandler?: (handler: () => { action: "deny" | "allow" }) => void;
}

export interface RemoteBrowserWindow {
  readonly webContents: RemoteWebContents;
  isDestroyed(): boolean;
  destroy(): void;
  close(): void;
}

export interface RemoteBrowserWindowCtor {
  new (options: Record<string, unknown>): RemoteBrowserWindow;
}

export interface RemoteModule {
  BrowserWindow?: RemoteBrowserWindowCtor;
}

export interface DouyinFallbackDeps {
  loadRemote?: () => RemoteModule | null;
  assertHost?: (
    hostname: string,
    opts?: { signal?: AbortSignal; timeoutMs?: number; url?: string },
  ) => Promise<void>;
  clearStorageTimeoutMs?: number;
}

export interface DouyinFallbackController {
  fallback: DouyinBrowserFallback;
  dispose: () => Promise<void>;
}

const ALLOWED_DOUYIN_BROWSER_HOSTS = new Set([
  ...DOUYIN_HOSTS,
  "lf-douyin-pc-web.douyinstatic.com",
  "lf3-cdn-tos.bytescm.com",
  "lf6-cdn-tos.bytescm.com",
  "lf9-cdn-tos.bytescm.com",
  "lf26-cdn-tos.bytescm.com",
]);

const BLOCKED_RESOURCE_TYPES = new Set(["media", "image", "font", "webSocket", "websocket", "stylesheet"]);
const CORE_CDN_SCRIPT_RE = /(?:bdms|acrawler|mssdk|secsdk|verify|ttwid|passport)/i;
const CHALLENGE_TEXT_RE = /(?:请完成验证|安全验证|拖动滑块|验证后继续|登录后观看|登录后查看|验证码中间页)/;

const PROBE_SCRIPT = `(() => {const t = document.title || "";const b = document.body ? document.body.innerText.slice(0, 1200) : "";const ok = Boolean(document.getElementById("RENDER_DATA")) || (Array.isArray(window.__pace_f) && window.__pace_f.length > 0) || b.trim().length > 200;return { title: t, body: b, hasRealShell: ok };})()`;

function buildDetailScript(awemeId: string, apiTimeout: number): string {
  return `(async()=>{const rt=()=>(document.title||'')+'\\n'+(document.body?document.body.innerText.slice(0,1200):'');try{const r=await fetch('/aweme/v1/web/aweme/detail?aweme_id=${awemeId}&device_platform=webapp&aid=6383&channel=channel_pc_web',{credentials:'include',signal:AbortSignal.timeout(${apiTimeout})});const postText=rt();if(!r.ok)return{status:'error',reason:'详情请求失败 (HTTP '+r.status+')',postText};const raw=await r.text();if(!raw)return{status:'error',reason:'详情响应为空',postText};const it=JSON.parse(raw)?.aweme_detail;if(!it)return{status:'error',reason:'详情数据为空',postText};const imgs=Array.isArray(it.images)?it.images.map(m=>m?.url_list?.[0]).filter(Boolean).slice(0,4):[];const vc=it.video?.cover?.url_list?.[0]||it.video?.origin_cover?.url_list?.[0]||'';return{status:'ok',awemeId:String(it.aweme_id||''),description:typeof it.desc==='string'?it.desc.slice(0,2000):'',author:typeof it.author?.nickname==='string'?it.author.nickname.slice(0,200):'',imageUrls:imgs.length?imgs:(vc?[vc]:[]),postText};}catch{return{status:'error',reason:'详情解析异常',postText:rt()};}})()`;
}

function ignoreErr(fn: () => void): void {
  try {
    fn();
  } catch {
    // The hidden window may already be gone when cancellation wins the race.
  }
}

function loadElectronRemote(): RemoteModule | null {
  const req = desktopRequire();
  if (!req) return null;
  for (const modName of ["@electron/remote", "electron"]) {
    try {
      const loaded = req(modName) as RemoteModule & { remote?: RemoteModule };
      const cand = modName === "electron" ? loaded?.remote : loaded;
      if (cand?.BrowserWindow) return cand;
    } catch {
      continue; // Try the other Electron bridge when this one is unavailable.
    }
  }
  return null;
}

export function isAllowedDouyinSubrequest(
  urlStr: string,
  resourceType?: string,
  opts?: { filterCdnScripts?: boolean },
): boolean {
  if (resourceType && BLOCKED_RESOURCE_TYPES.has(resourceType)) return false;
  try {
    const u = new URL(urlStr);
    const host = u.hostname.toLowerCase();
    const baseAllowed =
      (u.protocol === "http:" || u.protocol === "https:") &&
      !u.username &&
      !u.password &&
      (u.port === "" || u.port === "80" || u.port === "443") &&
      ALLOWED_DOUYIN_BROWSER_HOSTS.has(host) &&
      u.pathname !== "/sw.js";
    if (!baseAllowed) return false;
    if (opts?.filterCdnScripts !== false && resourceType === "script" && host !== "www.douyin.com" && host !== "douyin.com") {
      return CORE_CDN_SCRIPT_RE.test(urlStr);
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Obsidian-desktop Tier 2 fallback using an ephemeral, anonymous, non-persistent
 * hidden Chromium BrowserWindow via `@electron/remote` (1 concurrency, strict host
 * allowlist, zero cookies retained, immediate abort on CAPTCHA/login gates).
 */
export function createElectronDouyinFallback(deps?: DouyinFallbackDeps): DouyinFallbackController {
  const resolveRemote = deps?.loadRemote ?? loadElectronRemote;
  const checkHost = deps?.assertHost ?? assertPublicHost;
  const clearStorageTimeoutMs = Math.max(20, deps?.clearStorageTimeoutMs ?? 1500);

  interface QueueSlot {
    cancel: (reason: string) => void;
    done: Promise<void>;
    finishDone: () => void;
    cancelledReason: string;
  }
  interface WaitEntry {
    slot: QueueSlot;
    start: () => void;
  }

  let disposed = false;
  let activeRun: QueueSlot | null = null;
  const waitQueue: WaitEntry[] = [];

  const handoffNext = () => {
    while (waitQueue.length > 0) {
      const next = waitQueue.shift()!;
      if (disposed || next.slot.cancelledReason) {
        next.slot.cancelledReason ||= uiText("插件已卸载");
        next.slot.finishDone();
        next.start();
        continue;
      }
      activeRun = next.slot;
      next.start();
      return;
    }
    activeRun = null;
  };

  async function runPass(
    BrowserWindow: RemoteBrowserWindowCtor,
    target: DouyinTarget,
    passDeadline: number,
    signal: AbortSignal | undefined,
    registerAbort: ((cancelFn: (reason: string) => void) => void) | undefined,
    filterCdnScripts: boolean,
  ): Promise<DouyinHydratedDetail | null> {
    const remainingMs = () => Math.max(0, passDeadline - Date.now());
    if (disposed || signal?.aborted || remainingMs() <= 500) {
      return { status: "error", reason: uiText("匿名窗口任务已取消或超时") };
    }

    const partition = `yj-douyin-anon-${crypto.randomUUID()}`;
    const win = new BrowserWindow({
      show: false,
      width: 1280,
      height: 820,
      webPreferences: { partition, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true },
    });
    const ses = win.webContents.session;
    let settled = false;
    let cancelReason = "";
    let timer: ReturnType<typeof setTimeout> | undefined;
    let pollInterval: ReturnType<typeof setInterval> | undefined;
    let inFlight = false;
    let rerunRequested = false;
    let nonFastAttempts = 0;
    let resolvePass!: (detail: DouyinHydratedDetail) => void;
    const passPromise = new Promise<DouyinHydratedDetail>((resolve) => {
      resolvePass = resolve;
    });

    const settlePass = (detail: DouyinHydratedDetail) => {
      if (settled) return;
      settled = true;
      resolvePass(detail);
    };

    const stopAndBlock = (reason: string) => {
      ignoreErr(() => win.webContents.stop?.());
      settlePass({ status: "blocked", reason });
    };

    const recordAttemptError = (reason?: string) => {
      if (filterCdnScripts) {
        settlePass({ status: "error", reason });
        return;
      }
      nonFastAttempts++;
      if (nonFastAttempts >= 3 || remainingMs() <= 1500) {
        settlePass({ status: "error", reason });
      }
    };

    const triggerCancel = (reason: string) => {
      if (settled || cancelReason) return;
      cancelReason = reason;
      ignoreErr(() => { if (!win.isDestroyed()) win.destroy(); });
      settlePass({ status: "error", reason });
    };

    const onAbort = () => triggerCancel(uiText("请求已取消"));
    signal?.addEventListener("abort", onAbort, { once: true });
    registerAbort?.(triggerCancel);

    const downloadCancel = (_ev: unknown, item: { cancel?: () => void }) => ignoreErr(() => item?.cancel?.());

    const probeAndFetch = async () => {
      if (settled || disposed || cancelReason || signal?.aborted) return;
      if (inFlight) {
        rerunRequested = true;
        return;
      }
      if (win.isDestroyed()) return settlePass({ status: "error", reason: uiText("匿名窗口已关闭") });
      if (remainingMs() <= 400) return settlePass({ status: "error", reason: uiText("抖音匿名预览超时") });

      inFlight = true;
      try {
        const curUrlStr = win.webContents.getURL();
        if (!curUrlStr) return;
        let curUrl: URL;
        try {
          curUrl = new URL(curUrlStr);
        } catch {
          return;
        }
        if (!curUrl.hostname.toLowerCase().endsWith("douyin.com")) return;

        const urlBlocked = detectBlockedUrl(curUrl);
        if (urlBlocked) return stopAndBlock(urlBlocked);

        const probe = await win.webContents.executeJavaScript<{ title: string; body: string; hasRealShell: boolean }>(PROBE_SCRIPT, true);
        if (settled || disposed || cancelReason || signal?.aborted) return;

        if (CHALLENGE_TEXT_RE.test(`${probe.title}\n${probe.body}`)) {
          return stopAndBlock(uiText("抖音页面触发安全验证或登录限制，未绕过"));
        }
        if (!probe.hasRealShell) return;
        if (filterCdnScripts) ignoreErr(() => win.webContents.stop?.());

        const apiTimeout = Math.min(8000, Math.max(1000, remainingMs() - 200));
        const rawDetail = await win.webContents.executeJavaScript<{
          status: string;
          awemeId?: string;
          description?: string;
          author?: string;
          imageUrls?: string[];
          reason?: string;
          postText: string;
        }>(buildDetailScript(target.id, apiTimeout), true);
        if (settled || disposed || cancelReason || signal?.aborted) return;

        if (CHALLENGE_TEXT_RE.test(rawDetail.postText || "")) {
          return stopAndBlock(uiText("抖音页面触发安全验证或登录限制，未绕过"));
        }
        if (rawDetail.status !== "ok") return recordAttemptError(rawDetail.reason);

        const desc = rawDetail.description?.trim() ?? "";
        const truncated = /版本过低|升级.*版本/.test(desc);
        const imgs = rawDetail.imageUrls ?? [];
        settlePass({
          status: truncated || !desc || imgs.length === 0 ? "partial" : "ok",
          awemeId: rawDetail.awemeId,
          description: desc,
          author: rawDetail.author?.trim() || undefined,
          imageUrls: imgs,
        });
      } catch (err) {
        if (!settled) recordAttemptError(err instanceof Error ? err.message : String(err));
      } finally {
        inFlight = false;
        if (rerunRequested && !settled && !disposed && !cancelReason && !signal?.aborted) {
          rerunRequested = false;
          void probeAndFetch();
        }
      }
    };

    let navigating = typeof win.webContents.on === "function";
    const onStartLoading = () => { navigating = true; };
    const onDomReady = () => { navigating = false; void probeAndFetch(); };

    try {
      ses.webRequest?.onBeforeRequest((d, cb) => cb(isAllowedDouyinSubrequest(d.url, d.resourceType, { filterCdnScripts }) ? {} : { cancel: true }));
      ses.on?.("will-download", downloadCancel);
      win.webContents.setWindowOpenHandler?.(() => ({ action: "deny" }));

      const left = remainingMs();
      if (left <= 0) {
        triggerCancel(uiText("抖音匿名预览超时"));
        return await passPromise;
      }
      timer = runtimeTimers.setTimeout(() => triggerCancel(uiText("抖音匿名预览超时")), left);

      win.webContents.on?.("did-start-loading", onStartLoading);
      win.webContents.on?.("dom-ready", onDomReady);
      pollInterval = runtimeTimers.setInterval(() => {
        if (!settled && !navigating && remainingMs() > 1200) void probeAndFetch();
      }, 300);

      void win.webContents.loadURL(`https://www.douyin.com/${target.kind}/${target.id}`)
        .then(() => { navigating = false; if (!settled) void probeAndFetch(); })
        .catch(() => { navigating = false; });

      return await passPromise;
    } catch (err) {
      return { status: "error", reason: err instanceof Error ? err.message : String(err) };
    } finally {
      settled = true;
      if (timer !== undefined) runtimeTimers.clearTimeout(timer);
      if (pollInterval !== undefined) runtimeTimers.clearInterval(pollInterval);
      signal?.removeEventListener("abort", onAbort);
      ignoreErr(() => win.webContents.removeListener?.("did-start-loading", onStartLoading));
      ignoreErr(() => win.webContents.removeListener?.("dom-ready", onDomReady));
      ignoreErr(() => ses.webRequest?.onBeforeRequest(null));
      ignoreErr(() => ses.removeAllListeners?.("will-download"));
      ignoreErr(() => { if (!win.isDestroyed()) win.destroy(); });
      if (ses.clearStorageData) {
        let storageTimer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            ses.clearStorageData().catch(() => {}),
            new Promise<void>((resolve) => { storageTimer = runtimeTimers.setTimeout(resolve, clearStorageTimeoutMs); }),
          ]);
        } finally {
          if (storageTimer !== undefined) runtimeTimers.clearTimeout(storageTimer);
        }
      }
    }
  }

  async function runSingleWindow(
    BrowserWindow: RemoteBrowserWindowCtor,
    target: DouyinTarget,
    timeoutMs: number,
    signal?: AbortSignal,
    registerAbort?: (cancelFn: (reason: string) => void) => void,
  ): Promise<DouyinHydratedDetail | null> {
    if (!/^\d{1,24}$/.test(target.id)) return { status: "error", reason: uiText("无效抖音作品编号") };
    const deadline = Date.now() + Math.min(18000, Math.max(2000, timeoutMs));
    const remainingMs = () => Math.max(0, deadline - Date.now());

    try {
      await checkHost("www.douyin.com", {
        signal,
        timeoutMs: Math.min(4000, Math.max(250, remainingMs())),
        url: "https://www.douyin.com/",
      });
    } catch (err) {
      return { status: "error", reason: err instanceof Error ? err.message : String(err) };
    }

    let currentCancel: (reason: string) => void = () => {};
    registerAbort?.((reason) => currentCancel(reason));

    const pass1Budget = Math.min(8500, Math.max(3000, Math.floor(remainingMs() * 0.55)));
    const fast = await runPass(BrowserWindow, target, Math.min(deadline, Date.now() + pass1Budget), signal, (fn) => { currentCancel = fn; }, true);
    if (!fast || fast.status === "ok" || fast.status === "partial" || fast.status === "blocked") return fast;
    if (disposed || signal?.aborted || remainingMs() <= 3500) return fast;

    return await runPass(BrowserWindow, target, deadline, signal, (fn) => { currentCancel = fn; }, false);
  }

  const fallback: DouyinBrowserFallback = async (target, opts) => {
    if (disposed || opts.signal?.aborted) return null;
    const BrowserWindow = resolveRemote()?.BrowserWindow;
    if (!BrowserWindow) return null;
    if (activeRun && waitQueue.length >= 3) return { status: "error", reason: uiText("匿名浏览器队列已满") };

    let cancelFn: (reason: string) => void = () => {};
    let finishDone!: () => void;
    const done = new Promise<void>((resolve) => { finishDone = resolve; });
    const slot: QueueSlot = {
      cancel: (reason) => {
        if (!slot.cancelledReason) slot.cancelledReason = reason;
        cancelFn(reason);
      },
      done,
      finishDone,
      cancelledReason: "",
    };

    if (activeRun) {
      const acquired = await new Promise<boolean>((resolve) => {
        const onAbort = () => {
          const idx = waitQueue.indexOf(entry);
          if (idx >= 0) waitQueue.splice(idx, 1);
          slot.cancelledReason ||= uiText("请求已取消");
          resolve(false);
        };
        const entry: WaitEntry = {
          slot,
          start: () => {
            opts.signal?.removeEventListener("abort", onAbort);
            resolve(!disposed && !opts.signal?.aborted && !slot.cancelledReason);
          },
        };
        opts.signal?.addEventListener("abort", onAbort, { once: true });
        waitQueue.push(entry);
      });
      if (!acquired || disposed || opts.signal?.aborted || slot.cancelledReason) {
        finishDone();
        if (activeRun === slot) handoffNext();
        return { status: "error", reason: slot.cancelledReason || uiText("匿名浏览器任务已取消") };
      }
    } else {
      activeRun = slot;
    }

    try {
      return await runSingleWindow(BrowserWindow, target, opts.timeoutMs, opts.signal, (fn) => { cancelFn = fn; });
    } finally {
      finishDone();
      if (activeRun === slot) handoffNext();
    }
  };

  const dispose = async () => {
    disposed = true;
    while (waitQueue.length > 0) {
      const entry = waitQueue.shift()!;
      entry.slot.cancelledReason = uiText("插件已卸载");
      entry.slot.finishDone();
      entry.start();
    }
    const current = activeRun;
    if (current) {
      current.cancel(uiText("插件已卸载"));
      await current.done.catch(() => {});
    }
  };

  return { fallback, dispose };
}
