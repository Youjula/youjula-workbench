import { tr } from "../../shared/index.ts";
import { isSseContentType } from "./ai-sse.ts";

export const MAX_HTTP_RESPONSE_BYTES = 8 * 1024 * 1024;
export const MAX_SSE_STREAM_BYTES = 16 * 1024 * 1024;

export interface NodeIncomingResponseLike {
  statusCode?: number;
  headers: Record<string, string | string[] | undefined>;
  destroyed?: boolean;
  destroy: () => void;
  on(event: "data", listener: (chunk: Buffer) => void): unknown;
  on(event: "end" | "close", listener: () => void): unknown;
  on(event: "error", listener: (err: unknown) => void): unknown;
}

export function consumeNodeIncomingResponse(
  rawRes: NodeIncomingResponseLike,
  opts: {
    isSettled: () => boolean;
    resetTimer: () => void;
    onChunk?: (chunkText: string, meta: { status: number; contentType: string }) => void;
    finishOk: (res: { status: number; body: string; contentType: string }) => void;
    finishErr: (err: unknown) => void;
  },
): void {
  if (opts.isSettled()) {
    if (!rawRes.destroyed) rawRes.destroy();
    return;
  }
  const status = rawRes.statusCode ?? 0;
  const rawCt = rawRes.headers["content-type"];
  const contentType = Array.isArray(rawCt) ? rawCt.join("; ") : (rawCt ?? "");
  const decoder = new TextDecoder("utf-8");
  const streamOnlySse = Boolean(
    opts.onChunk && status >= 200 && status < 300 && isSseContentType(contentType),
  );
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  let resEnded = false;

  rawRes.on("data", (chunk: Buffer) => {
    if (opts.isSettled()) return;
    opts.resetTimer();
    totalBytes += chunk.byteLength;
    const limit = streamOnlySse ? MAX_SSE_STREAM_BYTES : MAX_HTTP_RESPONSE_BYTES;
    if (totalBytes > limit) {
      opts.finishErr(Error(tr("响应体超出大小上限", "Response exceeds the size limit")));
      return;
    }
    if (!streamOnlySse) chunks.push(chunk);
    if (opts.onChunk && status >= 200 && status < 300) {
      try {
        const text = decoder.decode(chunk, { stream: true });
        if (text) opts.onChunk(text, { status, contentType });
      } catch (err) {
        opts.finishErr(err);
      }
    }
  });

  rawRes.on("end", () => {
    resEnded = true;
    if (opts.isSettled()) return;
    if (opts.onChunk && status >= 200 && status < 300) {
      try {
        const tail = decoder.decode();
        if (tail) opts.onChunk(tail, { status, contentType });
      } catch (err) {
        opts.finishErr(err);
        return;
      }
    }
    opts.finishOk({
      status,
      body: streamOnlySse ? "" : Buffer.concat(chunks).toString("utf8"),
      contentType,
    });
  });

  rawRes.on("close", () => {
    if (!opts.isSettled() && !resEnded) {
      opts.finishErr(Error(tr("连接意外中断", "Connection interrupted")));
    }
  });

  rawRes.on("error", opts.finishErr);
}
