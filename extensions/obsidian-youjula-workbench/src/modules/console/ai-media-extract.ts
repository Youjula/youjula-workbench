import { imageMime } from "../../core/domain.ts";
import {
  createDetachedElement,
  hostExtractPdfContent,
  hostPortalRoot,
  type AiConsoleSettings,
  type ExtractedPdfContent,
} from "../../shared/index.ts";

const KNOWN_TEXT_ONLY_MODEL_RE =
  /^(?:deepseek-(?!vl)|qwen(?:1\.5|2|2\.5|3)?[-:](?:coder|math|turbo|plus|max|\d+b)(?!.*(?:-vl|-omni|-qvq|vision))|glm-(?:3|4(?:[-:](?:flash|air|airx|plus|long|0520|9b))?)(?!v)|moonshot-v1-(?:8k|32k|128k)$|llama-?3(?:\.[123])?(?:$|[-:](?!.*vision))|yi-(?:large|medium|spark)(?!.*vision))/i;

const MAX_DOCX_UNCOMPRESSED_BYTES = 6 * 1024 * 1024;
const MAX_PDF_CACHE_ENTRIES = 16;

const pdfExtractCache = new Map<string, ExtractedPdfContent>();

export function clearHydratedPdfCache(): void {
  pdfExtractCache.clear();
}

export function activeConfiguredModelName(
  settings: Pick<AiConsoleSettings, "provider"> & Partial<AiConsoleSettings>,
): string {
  if (settings.provider === "hermes-cli") return "hermes-cli";
  if (settings.provider === "hermes-gateway") {
    return (settings.hermesGatewayModel ?? "").trim() || "hermes-agent";
  }
  return (settings.openaiModel ?? "").trim() || "default";
}

function isKnownTextOnlyModelId(rawModel: string): boolean {
  const trimmed = rawModel.trim();
  if (!trimmed) return false;
  const leaf = trimmed.split("/").pop()?.trim() ?? trimmed;
  return KNOWN_TEXT_ONLY_MODEL_RE.test(leaf);
}

/**
 * Return false when the configured AI channel/model is known to be text-only
 * (e.g. `hermes-cli`, `deepseek-flash`, `deepseek/deepseek-r1`, `llama3.2`),
 * preventing `image_url` HTTP 400 errors and surfacing clear user guidance.
 */
export function supportsVisionInput(
  settings: Pick<AiConsoleSettings, "provider"> & Partial<AiConsoleSettings>,
): boolean {
  if (settings.provider === "hermes-cli") return false;
  if (settings.provider === "hermes-gateway") {
    const gwModel = (settings.hermesGatewayModel ?? "").trim();
    return !gwModel || !isKnownTextOnlyModelId(gwModel);
  }
  const baseUrl = (settings.openaiBaseUrl ?? "").toLowerCase();
  const model = (settings.openaiModel ?? "").trim();
  if (baseUrl.includes("api.deepseek.com") && !/vl/i.test(model)) {
    return false;
  }
  if (!model) return true;
  return !isKnownTextOnlyModelId(model);
}

function decodeXmlEntities(raw: string): string {
  if (!raw || !raw.includes("&")) return raw;
  return raw.replace(
    /&(?:#(\d+)|#x([0-9a-f]+)|(amp|lt|gt|quot|apos));/gi,
    (full, dec?: string, hex?: string, named?: string) => {
      if (dec !== undefined) {
        const cp = Number.parseInt(dec, 10);
        return cp >= 1 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
      }
      if (hex !== undefined) {
        const cp = Number.parseInt(hex, 16);
        return cp >= 1 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
      }
      switch ((named ?? "").toLowerCase()) {
        case "amp":
          return "&";
        case "lt":
          return "<";
        case "gt":
          return ">";
        case "quot":
          return '"';
        case "apos":
          return "'";
        default:
          return full;
      }
    },
  );
}

function readU16LE(b: Uint8Array, off: number): number {
  return b[off] | (b[off + 1] << 8);
}

function readU32LE(b: Uint8Array, off: number): number {
  return (
    (b[off] | (b[off + 1] << 8) | (b[off + 2] << 16) | (b[off + 3] << 24)) >>> 0
  );
}

async function inflateRawBytes(
  compressed: Uint8Array,
  expectedSize: number,
): Promise<Uint8Array | null> {
  if (typeof DecompressionStream !== "function") return null;
  const ds = new DecompressionStream("deflate-raw");
  const writer = ds.writable.getWriter();
  void writer.write(compressed as unknown as BufferSource).catch(() => {});
  void writer.close().catch(() => {});
  const reader = ds.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > MAX_DOCX_UNCOMPRESSED_BYTES || total > expectedSize + 65536) {
          await reader.cancel().catch(() => {});
          return null;
        }
        chunks.push(value);
      }
    }
  } catch {
    await reader.cancel().catch(() => {});
    return null;
  }
  const out = new Uint8Array(total);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.byteLength;
  }
  return out;
}

async function readZipEntryUtf8(
  zip: Uint8Array,
  targetEntryName: string,
): Promise<string | null> {
  if (zip.byteLength < 22) return null;
  const minEocd = Math.max(0, zip.byteLength - 65557);
  let eocdOff = -1;
  for (let i = zip.byteLength - 22; i >= minEocd; i--) {
    if (readU32LE(zip, i) === 0x06054b50) {
      eocdOff = i;
      break;
    }
  }
  if (eocdOff < 0) return null;

  const totalEntries = readU16LE(zip, eocdOff + 10);
  const cdOffset = readU32LE(zip, eocdOff + 16);
  if (cdOffset >= zip.byteLength) return null;

  const dec = new TextDecoder("utf-8", { fatal: false });
  let ptr = cdOffset;
  for (let idx = 0; idx < totalEntries && ptr + 46 <= zip.byteLength; idx++) {
    if (readU32LE(zip, ptr) !== 0x02014b50) break;
    const method = readU16LE(zip, ptr + 10);
    const compSize = readU32LE(zip, ptr + 20);
    const uncompSize = readU32LE(zip, ptr + 24);
    const nameLen = readU16LE(zip, ptr + 28);
    const extraLen = readU16LE(zip, ptr + 30);
    const commentLen = readU16LE(zip, ptr + 32);
    const localOff = readU32LE(zip, ptr + 42);
    if (ptr + 46 + nameLen > zip.byteLength) break;

    const entryName = dec.decode(zip.subarray(ptr + 46, ptr + 46 + nameLen));
    ptr += 46 + nameLen + extraLen + commentLen;
    if (entryName !== targetEntryName) continue;

    if (
      uncompSize > MAX_DOCX_UNCOMPRESSED_BYTES ||
      localOff + 30 > zip.byteLength ||
      readU32LE(zip, localOff) !== 0x04034b50
    ) {
      return null;
    }
    const localNameLen = readU16LE(zip, localOff + 26);
    const localExtraLen = readU16LE(zip, localOff + 28);
    const dataStart = localOff + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compSize;
    if (dataEnd > zip.byteLength) return null;
    const slice = zip.subarray(dataStart, dataEnd);

    if (method === 0) {
      return dec.decode(slice);
    }
    if (method === 8) {
      const inflated = await inflateRawBytes(slice, uncompSize);
      return inflated ? dec.decode(inflated) : null;
    }
    return null;
  }
  return null;
}

/**
 * Zero-dependency Web-Standard `.docx` OOXML text extractor (paragraphs + tables).
 */
export async function extractDocxPlainText(
  bytes: Uint8Array,
  maxChars = 4800,
): Promise<string> {
  const xml = await readZipEntryUtf8(bytes, "word/document.xml");
  if (!xml) return "";
  const formatted = xml
    .replace(/<w:(?:instrText|delText)\b[^>]*>[\s\S]*?<\/w:(?:instrText|delText)>/gi, "")
    .replace(/<w:tab\b[^>]*\/?>/gi, "\t")
    .replace(/<w:(?:br|cr)\b[^>]*\/?>/gi, "\n")
    .replace(/(?:<\/w:p>\s*)+<\/w:tc>/gi, " | ")
    .replace(/<\/w:tc>/gi, " | ")
    .replace(/<\/w:tr>/gi, "\n")
    .replace(/<\/w:p>/gi, "\n\n")
    .replace(/<[^>]+>/g, "");

  const cleaned = decodeXmlEntities(formatted)
    .replace(/[ \t]+\|\s*\n/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n[ \t]+/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  if (!cleaned) return "";
  return cleaned.length > maxChars ? `${cleaned.slice(0, maxChars)}\n...(已截断)` : cleaned;
}

export async function extractCachedPdfAttachment(
  attachmentId: string,
  bytes: Uint8Array,
  anchorEl?: Element | null,
  renderScannedPages = 1,
): Promise<ExtractedPdfContent | null> {
  const hit = pdfExtractCache.get(attachmentId);
  if (hit) {
    const hasText = hit.text.replace(/\[第 \d+ 页\]|\s+/g, "").length >= 24;
    const needsScanRetry = !hasText && renderScannedPages > 0 && !hit.scannedPageImages;
    if (!needsScanRetry) {
      pdfExtractCache.delete(attachmentId);
      pdfExtractCache.set(attachmentId, hit);
      return hit;
    }
  }
  const extracted = await hostExtractPdfContent(
    bytes,
    { maxPages: 28, maxChars: 6400, renderScannedPages },
    anchorEl,
  );
  if (!extracted) return null;
  if (pdfExtractCache.size >= MAX_PDF_CACHE_ENTRIES && !pdfExtractCache.has(attachmentId)) {
    const oldest = pdfExtractCache.keys().next().value;
    if (oldest !== undefined) pdfExtractCache.delete(oldest);
  }
  pdfExtractCache.delete(attachmentId);
  pdfExtractCache.set(attachmentId, extracted);
  return extracted;
}

/**
 * Sample a representative keyframe JPEG data URL from a local video attachment
 * using browser `<video>` + `<canvas>` (strict 2.4s timeout, zero external deps).
 */
export async function extractVideoKeyframeDataUrl(
  bytes: Uint8Array,
  mime = "video/mp4",
): Promise<string | null> {
  if (
    typeof document === "undefined" ||
    typeof URL === "undefined" ||
    typeof URL.createObjectURL !== "function"
  ) {
    return null;
  }
  const playbackMime = /quicktime/i.test(mime) ? "video/mp4" : mime || "video/mp4";
  const blobUrl = URL.createObjectURL(
    new Blob([bytes], { type: playbackMime }),
  );
  const video = createDetachedElement(hostPortalRoot().ownerDocument, "video");
  const view = video.ownerDocument.defaultView;
  if (!view) {
    URL.revokeObjectURL(blobUrl);
    return null;
  }
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";

  try {
    const frameReady = await new Promise<boolean>((resolve) => {
      let settled = false;
      const done = (ok: boolean) => {
        if (settled) return;
        settled = true;
        view.clearTimeout(timer);
        resolve(ok);
      };
      const timer = view.setTimeout(() => done(false), 2400);
      video.onerror = () => done(false);
      video.onloadedmetadata = () => {
        const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
        const targetTime = dur > 0.4 ? Math.min(1.2, dur * 0.25) : 0;
        if (targetTime <= 0) {
          video.onloadeddata = () => done(true);
          if (video.readyState >= 2) done(true);
        } else {
          video.onseeked = () => done(true);
          try {
            video.currentTime = targetTime;
          } catch {
            done(video.readyState >= 2);
          }
        }
      };
      video.src = blobUrl;
    });
    if (!frameReady || video.videoWidth <= 0 || video.videoHeight <= 0) {
      return null;
    }
    const longest = Math.max(video.videoWidth, video.videoHeight, 1);
    const scale = longest > 1024 ? 1024 / longest : 1;
    const w = Math.max(1, Math.round(video.videoWidth * scale));
    const h = Math.max(1, Math.round(video.videoHeight * scale));
    const canvas = createDetachedElement(video.ownerDocument, "canvas");
    canvas.width = w;
    canvas.height = h;
    try {
      const ctx = canvas.getContext("2d");
      if (!ctx) return null;
      ctx.drawImage(video, 0, 0, w, h);
      const url = canvas.toDataURL("image/jpeg", 0.8);
      return url.startsWith("data:image/") && url.length <= 750_000 ? url : null;
    } finally {
      canvas.width = 0;
      canvas.height = 0;
    }
  } catch {
    return null;
  } finally {
    video.onerror = null;
    video.onloadedmetadata = null;
    video.onloadeddata = null;
    video.onseeked = null;
    video.removeAttribute("src");
    try {
      video.load();
    } catch {
      // A detached media element may reject load. Release its object URL regardless.
    }
    URL.revokeObjectURL(blobUrl);
  }
}

const MAX_IMAGE_EDGE_PX = 1536;
const MAX_IMAGE_DATA_URL_LEN = 750_000;
const FAST_PATH_MAX_BYTES = 560 * 1024;
const MAX_JPEG_BLOB_BYTES = Math.floor(((MAX_IMAGE_DATA_URL_LEN - 23) * 3) / 4);

function bytesToBase64(bytes: Uint8Array): string {
  const CHUNK_SIZE = 0x4000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += CHUNK_SIZE) {
    const slice = bytes.subarray(i, Math.min(i + CHUNK_SIZE, bytes.length));
    parts.push(String.fromCharCode.apply(null, slice as unknown as number[]));
  }
  return btoa(parts.join(""));
}

function canvasToBlobAsync(
  canvas: HTMLCanvasElement,
  type: string,
  quality: number,
): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

export async function encodePreviewBytesAsDataUrl(
  bytes: Uint8Array,
): Promise<string | null> {
  const mime = imageMime(bytes);
  if (!mime || typeof createImageBitmap !== "function" || typeof document === "undefined") {
    return null;
  }
  const blob = new Blob([bytes], { type: mime });
  const bmp = await createImageBitmap(blob);
  try {
    const longest = Math.max(bmp.width, bmp.height, 1);
    const fastCompatible =
      mime === "image/png" ||
      mime === "image/jpeg" ||
      mime === "image/webp" ||
      mime === "image/gif";
    if (
      fastCompatible &&
      bytes.byteLength <= FAST_PATH_MAX_BYTES &&
      longest <= MAX_IMAGE_EDGE_PX
    ) {
      const fastUrl = `data:${mime};base64,${bytesToBase64(bytes)}`;
      if (fastUrl.length <= MAX_IMAGE_DATA_URL_LEN) return fastUrl;
    }

    const scale = longest > MAX_IMAGE_EDGE_PX ? MAX_IMAGE_EDGE_PX / longest : 1;
    const targetW = Math.max(1, Math.round(bmp.width * scale));
    const targetH = Math.max(1, Math.round(bmp.height * scale));
    const canvas = createDetachedElement(hostPortalRoot().ownerDocument, "canvas");
    canvas.width = targetW;
    canvas.height = targetH;
    try {
      const ctx = canvas.getContext("2d");
      if (!ctx) return null;
      ctx.drawImage(bmp, 0, 0, targetW, targetH);

      const jpegHigh = await canvasToBlobAsync(canvas, "image/jpeg", 0.85);
      if (jpegHigh && jpegHigh.size <= MAX_JPEG_BLOB_BYTES) {
        const highBytes = new Uint8Array(await jpegHigh.arrayBuffer());
        const highUrl = `data:image/jpeg;base64,${bytesToBase64(highBytes)}`;
        if (highUrl.length <= MAX_IMAGE_DATA_URL_LEN) return highUrl;
      }

      const jpegLow = await canvasToBlobAsync(canvas, "image/jpeg", 0.65);
      if (!jpegLow || jpegLow.size > MAX_JPEG_BLOB_BYTES) return null;
      const lowBytes = new Uint8Array(await jpegLow.arrayBuffer());
      const fallbackUrl = `data:image/jpeg;base64,${bytesToBase64(lowBytes)}`;
      if (fallbackUrl.length > MAX_IMAGE_DATA_URL_LEN) return null;
      return fallbackUrl;
    } finally {
      canvas.width = 0;
      canvas.height = 0;
    }
  } finally {
    bmp.close();
  }
}
