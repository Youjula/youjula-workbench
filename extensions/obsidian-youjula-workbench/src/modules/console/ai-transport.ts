import { runtimeTimers, tr, getUiLanguage } from "../../shared/index.ts";
import { consumeNodeIncomingResponse } from "./ai-node-stream.ts";
import { formatTransportError } from "./error-redaction.ts";

const MAX_CLI_OUTPUT_BYTES = 4 * 1024 * 1024;

export interface HttpTransportRequest {
  url: string;
  method: "GET" | "POST";
  headers?: Record<string, string>;
  body?: string;
  timeoutMs: number;
  signal?: AbortSignal;
  onChunk?: (chunkText: string, meta: { status: number; contentType: string }) => void;
}

export interface HttpTransportResponse {
  status: number;
  body: string;
  contentType?: string;
}

export type HttpTransport = (
  req: HttpTransportRequest,
) => Promise<HttpTransportResponse>;

export interface CliRunRequest {
  commandPath: string;
  args: string[];
  stdinText?: string;
  timeoutMs: number;
  signal?: AbortSignal;
}

export interface CliRunResponse {
  exitCode: number | null;
  stdout: string;
  stderr: string;
}

export type CliRunner = (req: CliRunRequest) => Promise<CliRunResponse>;

// Prefer the desktop loader. In Node ESM use the runtime's built-ins so the
// same streaming, size-limit and cancellation logic runs in both hosts.
function loadHttpModule(protocol: "http:" | "https:") {
  const id = protocol === "https:" ? "node:https" : "node:http";
  const load = typeof require === "function" ? require : undefined;
  if (load) {
    try {
      return load(id) as typeof import("node:http") | typeof import("node:https");
    } catch {
      // An ESM bundler may expose a loader stub without CommonJS support.
    }
  }
  return typeof process === "undefined" ? undefined : process.getBuiltinModule?.(id);
}

/**
 * Node http/https transport for Electron desktop & tests:
 * bypasses browser CORS for local loopback, streams UTF-8 chunks live,
 * resets idle timers on active chunks, and aborts sockets immediately on cancel.
 */
export function createDesktopHttpTransport(): HttpTransport {
  return async (req) => {
    if (req.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const parsed = new URL(req.url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      throw Error(tr("仅支持 HTTP 和 HTTPS 接口", "Only HTTP and HTTPS endpoints are supported"));
    }
    const mod = loadHttpModule(parsed.protocol);
    if (!mod) {
      throw Error(tr("当前环境无法使用桌面网络模块", "Desktop networking is unavailable in this environment"));
    }
    return await new Promise<HttpTransportResponse>((resolve, reject) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout>;
      let clientReq: import("node:http").ClientRequest;
      let activeRes: import("node:http").IncomingMessage | null = null;

      const destroyStreams = () => {
        if (activeRes && !activeRes.destroyed) {
          activeRes.destroy();
        }
        if (!clientReq.destroyed) {
          clientReq.destroy();
        }
      };

      const finishErr = (err: unknown) => {
        if (settled) return;
        settled = true;
        runtimeTimers.clearTimeout(timer);
        req.signal?.removeEventListener("abort", onAbort);
        destroyStreams();
        if (err instanceof Error && err.name === "AbortError") {
          reject(err);
        } else {
          reject(Error(formatTransportError(err)));
        }
      };
      const finishOk = (res: HttpTransportResponse) => {
        if (settled) return;
        settled = true;
        runtimeTimers.clearTimeout(timer);
        req.signal?.removeEventListener("abort", onAbort);
        resolve(res);
      };

      const onTimeout = () => {
        const timeoutErr = Error((getUiLanguage() === "en" ? `Request timed out (>${Math.round(req.timeoutMs / 1000)}s)` : `请求超时（>${Math.round(req.timeoutMs / 1000)}s）`));
        finishErr(timeoutErr);
      };

      const resetTimer = () => {
        runtimeTimers.clearTimeout(timer);
        timer = runtimeTimers.setTimeout(onTimeout, req.timeoutMs);
      };

      clientReq = mod.request(
        parsed,
        {
          method: req.method,
          headers: {
            ...(req.headers ?? {}),
            ...(req.body
              ? { "Content-Length": String(Buffer.byteLength(req.body, "utf8")) }
              : {}),
          },
        },
        (res) => {
          activeRes = res;
          consumeNodeIncomingResponse(res, {
            isSettled: () => settled,
            resetTimer,
            onChunk: req.onChunk,
            finishOk,
            finishErr,
          });
        },
      );

      const onAbort = () => {
        finishErr(new DOMException("Aborted", "AbortError"));
      };
      req.signal?.addEventListener("abort", onAbort, { once: true });

      timer = runtimeTimers.setTimeout(onTimeout, req.timeoutMs);

      clientReq.on("error", finishErr);
      if (req.body) clientReq.write(req.body, "utf8");
      clientReq.end();
    });
  };
}

export function createDesktopCliRunner(): CliRunner {
  return async (req) => {
    const dynRequire = typeof require === "function" ? require : undefined;
    if (typeof dynRequire !== "function") {
      throw Error(tr("当前运行环境不支持本地 CLI 进程调用", "Local CLI commands are unavailable in this environment"));
    }
    const cp = dynRequire("node:child_process") as typeof import("node:child_process");
    const fs = dynRequire("node:fs") as typeof import("node:fs");

    const cmdPath = req.commandPath.trim();
    if (!cmdPath) {
      throw Error(tr("请先配置 Hermes CLI 可执行文件或命令名", "Set the Hermes CLI path or command name first"));
    }
    const hasPathSep = /[\\/]/.test(cmdPath);
    const isWin = typeof process !== "undefined" && process.platform === "win32";
    const useCmdShell = /\.(cmd|bat)$/i.test(cmdPath) || (!hasPathSep && isWin);

    if (!hasPathSep && /[\s&|<>^%;(),\r\n"'`$]/.test(cmdPath)) {
      throw Error(tr("Hermes CLI 命令包含非法字符", "Invalid characters in the Hermes CLI command"));
    }
    if (useCmdShell && /[&|<>^%;\r\n"'`$]/.test(cmdPath)) {
      throw Error(tr("Hermes CLI 路径包含不受支持的 shell 控制字符", "Unsupported shell control characters in the Hermes CLI path"));
    }
    if (hasPathSep && !fs.existsSync(cmdPath)) {
      throw Error((getUiLanguage() === "en" ? `Hermes CLI executable not found · ${cmdPath}` : `未找到 Hermes CLI 可执行文件：${cmdPath}`));
    }
    const bin = useCmdShell ? "cmd.exe" : cmdPath;
    const args = useCmdShell ? ["/d", "/c", cmdPath, ...req.args] : req.args;

    return await new Promise<CliRunResponse>((resolve, reject) => {
      if (req.signal?.aborted) {
        reject(new DOMException("Aborted", "AbortError"));
        return;
      }
      const child = cp.spawn(bin, args, {
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
        env: { ...process.env, PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8" },
      });
      const stdoutDecoder = new TextDecoder("utf-8");
      const stderrDecoder = new TextDecoder("utf-8");
      let stdout = "";
      let stderr = "";
      let stdoutBytes = 0;
      let stderrBytes = 0;
      let settled = false;

      const killChild = () => {
        if (isWin && child.pid) {
          try {
            const killer = cp.spawn(
              "taskkill",
              ["/pid", String(child.pid), "/T", "/F"],
              { windowsHide: true, stdio: "ignore" },
            );
            killer.on("error", () => {});
            killer.unref();
          } catch {
            // A missing taskkill must not prevent the direct kill below.
          }
        }
        try {
          child.kill();
        } catch {
          // The process may already have exited. Preserve the original cancellation or timeout.
        }
      };

      const onAbort = () => {
        killChild();
        if (!settled) {
          settled = true;
          runtimeTimers.clearTimeout(timer);
          reject(new DOMException("Aborted", "AbortError"));
        }
      };
      req.signal?.addEventListener("abort", onAbort, { once: true });

      const timer = runtimeTimers.setTimeout(() => {
        killChild();
        if (!settled) {
          settled = true;
          req.signal?.removeEventListener("abort", onAbort);
          reject(Error((getUiLanguage() === "en" ? `Hermes CLI timed out (>${Math.round(req.timeoutMs / 1000)}s)` : `Hermes CLI 执行超时（>${Math.round(req.timeoutMs / 1000)}s）`)));
        }
      }, req.timeoutMs);

      child.stdout?.on("data", (d: Buffer) => {
        if (settled) return;
        stdoutBytes += d.byteLength;
        if (stdoutBytes > MAX_CLI_OUTPUT_BYTES) {
          settled = true;
          runtimeTimers.clearTimeout(timer);
          req.signal?.removeEventListener("abort", onAbort);
          killChild();
          reject(Error(tr("Hermes CLI 输出超出 4 MB 上限", "Hermes CLI output exceeds 4 MB")));
          return;
        }
        stdout += stdoutDecoder.decode(d, { stream: true });
      });
      child.stderr?.on("data", (d: Buffer) => {
        if (settled) return;
        stderrBytes += d.byteLength;
        if (stderrBytes > MAX_CLI_OUTPUT_BYTES) {
          settled = true;
          runtimeTimers.clearTimeout(timer);
          req.signal?.removeEventListener("abort", onAbort);
          killChild();
          reject(Error(tr("Hermes CLI 错误输出超出 4 MB 上限", "Hermes CLI error output exceeds 4 MB")));
          return;
        }
        stderr += stderrDecoder.decode(d, { stream: true });
      });
      child.on("error", (err) => {
        if (!settled) {
          settled = true;
          runtimeTimers.clearTimeout(timer);
          req.signal?.removeEventListener("abort", onAbort);
          const code = (err as NodeJS.ErrnoException | undefined)?.code;
          if (code === "ENOENT") {
            reject(Error((getUiLanguage() === "en" ? `Hermes CLI executable not found · ${cmdPath}` : `未找到 Hermes CLI 可执行文件：${cmdPath}`)));
          } else {
            reject(err);
          }
        }
      });
      child.on("close", (code) => {
        if (!settled) {
          settled = true;
          runtimeTimers.clearTimeout(timer);
          req.signal?.removeEventListener("abort", onAbort);
          stdout += stdoutDecoder.decode();
          stderr += stderrDecoder.decode();
          resolve({ exitCode: code, stdout, stderr });
        }
      });

      child.stdin?.on("error", () => {});
      if (req.stdinText !== undefined) {
        child.stdin?.write(req.stdinText, "utf8");
      }
      child.stdin?.end();
    });
  };
}
