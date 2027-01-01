import { runtimeTimers } from "../shared/index.ts";
import { uiText } from "../shared/index.ts";
import { UnsafeUrlError, type HttpFetchOptions } from "../modules/link-preview/index.ts";

/**
 * Oversized-body policy: only an explicitly opted-in, inline HTML/XHTML document may be
 * cut to a `maxBytes` prefix. Images, JSON, attachments and every other type keep the
 * strict "响应体积超出上限" rejection.
 */
export function allowHtmlTruncation(opts: HttpFetchOptions, headers: Record<string, string>): boolean {
  const ct = (headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
  const isAttachment = /attachment/i.test(headers["content-disposition"] ?? "");
  return opts.truncateHtmlOnMaxBytes === true && !isAttachment && (ct === "text/html" || ct === "application/xhtml+xml");
}

export function concatChunks(chunks: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const c of chunks) total += c.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

const TRANSIENT_CODES = new Set(["ECONNRESET", "EPIPE", "ECONNABORTED"]);
const TRANSIENT_MESSAGE_RE = /socket disconnected before secure TLS connection|socket hang up|ECONNRESET|连接意外中断/i;
const NON_RETRYABLE_MESSAGE_RE = /请求已取消|请求超时|响应体积超出上限|Request canceled|Request timed out|Response too large/i;

/** True only for transient transport disconnects (never SSRF, abort, timeout or size errors). */
export function isTransientTransportError(err: unknown): boolean {
  if (!(err instanceof Error) || err instanceof UnsafeUrlError) return false;
  if (NON_RETRYABLE_MESSAGE_RE.test(err.message)) return false;
  const code = (err as { code?: unknown }).code;
  return (typeof code === "string" && TRANSIENT_CODES.has(code)) || TRANSIENT_MESSAGE_RE.test(err.message);
}

export function abortableDelay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(Error(uiText("请求已取消")));
    const onAbort = () => {
      runtimeTimers.clearTimeout(timer);
      reject(Error(uiText("请求已取消")));
    };
    const timer = runtimeTimers.setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

const HEAD_CLOSE = [0x3c, 0x2f, 0x68, 0x65, 0x61, 0x64, 0x3e]; // "</head>"
const HEAD_SIGNAL_RE = /og:title|twitter:title|og:image|twitter:image|application\/ld\+json|application\/json\+oembed/i;
const TITLE_RE = /<title\b[^>]*>([^<]*)<\/title>/i;

/** True when an HTML `<head>` prefix already carries metadata worth stopping the body stream for. */
export function hasUsableHeadSignals(headText: string): boolean {
  if (HEAD_SIGNAL_RE.test(headText)) return true;
  const title = TITLE_RE.exec(headText);
  return Boolean(title && title[1].trim());
}

function matchesHeadClose(buf: Uint8Array, at: number): boolean {
  if (at + HEAD_CLOSE.length > buf.byteLength) return false;
  for (let k = 0; k < HEAD_CLOSE.length; k++) {
    const b = buf[at + k];
    // ASCII case-insensitive for the letters only ("<", "/" and ">" must match exactly).
    if ((k >= 2 && k <= 5 ? b | 0x20 : b) !== HEAD_CLOSE[k]) return false;
  }
  return true;
}

/**
 * Incremental ASCII case-insensitive `</head>` finder over streamed (decompressed) chunks.
 * Keeps only a 6-byte rolling tail so a marker split across chunk boundaries is still found
 * without re-copying the accumulated body. Returns the end offset (just past `>`) inside
 * `chunk`, or -1.
 */
export function createHeadCloseFinder(): (chunk: Uint8Array) => number {
  const keep = HEAD_CLOSE.length - 1;
  let tail = new Uint8Array(0);
  return (chunk) => {
    if (tail.byteLength > 0) {
      const joint = concatChunks([tail, chunk.subarray(0, keep)]);
      for (let i = 0; i < tail.byteLength; i++) {
        if (joint[i] === 0x3c && matchesHeadClose(joint, i)) return i + HEAD_CLOSE.length - tail.byteLength;
      }
    }
    for (let i = chunk.indexOf(0x3c); i !== -1; i = chunk.indexOf(0x3c, i + 1)) {
      if (matchesHeadClose(chunk, i)) return i + HEAD_CLOSE.length;
    }
    // Copy (Node Buffer#slice is a view) so the tail never pins a whole stream chunk.
    tail = chunk.byteLength >= keep ? Uint8Array.prototype.slice.call(chunk, chunk.byteLength - keep) : concatChunks([tail, chunk]).slice(-keep);
    return -1;
  };
}

/**
 * Per-response `stopAfterHead` probe. The first time `</head>` appears it decides ONCE whether
 * the `<head>` prefix is useful (`hasUsableHeadSignals`); if so it returns the prefix bytes so the
 * caller can settle early, otherwise it disables itself and the body keeps streaming to `maxBytes`.
 */
export function createHeadStopProbe(maxBytes: number): (chunk: Uint8Array, prior: Uint8Array[]) => Uint8Array | null {
  const find = createHeadCloseFinder();
  let checkedHead = false;
  return (chunk, prior) => {
    if (checkedHead) return null;
    const end = find(chunk);
    if (end < 0) return null;
    checkedHead = true;
    const prefix = concatChunks([...prior, chunk.subarray(0, end)]);
    if (prefix.byteLength > maxBytes) return null;
    return hasUsableHeadSignals(new TextDecoder().decode(prefix)) ? prefix : null;
  };
}
