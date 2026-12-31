import { tr, getUiLanguage } from "../../shared/index.ts";
import {
  consumeNodeIncomingResponse,
  MAX_HTTP_RESPONSE_BYTES,
  MAX_SSE_STREAM_BYTES,
} from "./ai-node-stream.ts";
import { isSseContentType } from "./ai-sse.ts";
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

/**
 * Node http/https transport for Electron desktop & tests:
 * bypasses browser CORS for local loopback, streams UTF-8 chunks live,
 * resets idle timers on active chunks, and aborts sockets immediately on cancel.
 */
export function createDesktopHttpTransport(): HttpTransport {
  return async (req) => {
    const dynRequire = (globalThis as { require?: (id: string) => unknown }).require;
    if (typeof dynRequire === "function") {
      let nodeHttp: typeof import("node:http") | null = null;
      let nodeHttps: typeof import("node:https") | null = null;
      try {
        nodeHttp = dynRequire("node:http") as typeof import("node:http");
        nodeHttps = dynRequire("node:https") as typeof import("node:https");
      } catch {
        nodeHttp = null;
      }

      if (nodeHttp && nodeHttps) {
        const parsed = new URL(req.url);
        const mod = parsed.protocol === "https:" ? nodeHttps : nodeHttp;
        return await new Promise<HttpTransportResponse>((resolve, reject) => {
          if (req.signal?.aborted) {
            reject(new DOMException("Aborted", "AbortError"));
            return;
          }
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
            clearTimeout(timer);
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
            clearTimeout(timer);
            req.signal?.removeEventListener("abort", onAbort);
            resolve(res);
          };

          const onTimeout = () => {
            const timeoutErr = Error((getUiLanguage() === "en" ? `Request timed out (>${Math.round(req.timeoutMs / 1000)}s)` : `请求超时（>${Math.round(req.timeoutMs / 1000)}s）`));
            finishErr(timeoutErr);
          };

          const resetTimer = () => {
            clearTimeout(timer);
            timer = setTimeout(onTimeout, req.timeoutMs);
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

          timer = setTimeout(onTimeout, req.timeoutMs);

          clientReq.on("error", finishErr);
          if (req.body) clientReq.write(req.body, "utf8");
          clientReq.end();
        });
      }
    }

    if (req.signal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }

    const controller = new AbortController();
    const onParentAbort = () => controller.abort();
    req.signal?.addEventListener("abort", onParentAbort, { once: true });
    let timer: ReturnType<typeof setTimeout>;
    const resetFetchTimer = () => {
      clearTimeout(timer);
      timer = setTimeout(() => controller.abort(), req.timeoutMs);
    };
    timer = setTimeout(() => controller.abort(), req.timeoutMs);
    let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;

    try {
      const resp = await globalThis.fetch(req.url, {
        method: req.method,
        headers: req.headers,
        body: req.body,
        signal: controller.signal,
      });
      const contentType = resp.headers.get("content-type") ?? "";
      if (req.onChunk && resp.ok && resp.body) {
        reader = resp.body.getReader();
        const decoder = new TextDecoder("utf-8");
        const streamOnlySse = isSseContentType(contentType);
        let fullBody = "";
        let totalBytes = 0;
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          resetFetchTimer();
          totalBytes += value.byteLength;
          const limit = streamOnlySse ? MAX_SSE_STREAM_BYTES : MAX_HTTP_RESPONSE_BYTES;
          if (totalBytes > limit) {
            throw Error(tr("响应体超出大小上限", "Response exceeds the size limit"));
          }
          const text = decoder.decode(value, { stream: true });
          if (text) {
            if (!streamOnlySse) fullBody += text;
            req.onChunk(text, { status: resp.status, contentType });
          }
        }
        const tail = decoder.decode();
        if (tail) {
          if (!streamOnlySse) fullBody += tail;
          req.onChunk(tail, { status: resp.status, contentType });
        }
        return { status: resp.status, body: fullBody, contentType };
      }
      if (resp.body) {
        reader = resp.body.getReader();
        const decoder = new TextDecoder("utf-8");
        let fullBody = "";
        let totalBytes = 0;
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          resetFetchTimer();
          totalBytes += value.byteLength;
          if (totalBytes > MAX_HTTP_RESPONSE_BYTES) {
            throw Error(tr("响应体超出 8 MB 上限", "Response exceeds 8 MB"));
          }
          fullBody += decoder.decode(value, { stream: true });
        }
        fullBody += decoder.decode();
        return {
          status: resp.status,
          body: fullBody,
          contentType,
        };
      }
      const bodyText = await resp.text();
      if (bodyText.length > MAX_HTTP_RESPONSE_BYTES) {
        throw Error(tr("响应体超出 8 MB 上限", "Response exceeds 8 MB"));
      }
      return {
        status: resp.status,
        body: bodyText,
        contentType,
      };
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") throw err;
      throw Error(formatTransportError(err));
    } finally {
      clearTimeout(timer);
      req.signal?.removeEventListener("abort", onParentAbort);
      if (reader) {
        void reader.cancel().catch(() => {});
      }
    }
  };
}

export function createDesktopCliRunner(): CliRunner {
  return async (req) => {
    const dynRequire = (globalThis as { require?: (id: string) => unknown }).require;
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
          } catch {}
        }
        try {
          child.kill();
        } catch {}
      };

      const onAbort = () => {
        killChild();
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new DOMException("Aborted", "AbortError"));
        }
      };
      req.signal?.addEventListener("abort", onAbort, { once: true });

      const timer = setTimeout(() => {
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
          clearTimeout(timer);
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
          clearTimeout(timer);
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
          clearTimeout(timer);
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
          clearTimeout(timer);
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
