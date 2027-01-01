// yj-patch: readableFiles:universalMediaAndDocs
import { imageMime, MAX_FILE_BYTES, type FileMetadata } from "./files.ts";

export type ReadableKind = "image" | "audio" | "video" | "document";

const MP4_BRAND_RE =
  /^(?:isom|iso[2-9]|mp4[12]|avc1|hvc1|hev1|M4V |dash|MSNV|f4v |mp71|3gp[4-9])$/;

export function readableFile(
  bytes: Uint8Array,
  name: string,
): { kind: ReadableKind; mime: FileMetadata["mime"] } | null {
  if (bytes.length > MAX_FILE_BYTES) {
    throw Error("单附件上限 32 MiB；暂不支持超大文件");
  }
  const image = imageMime(bytes);
  if (image) return { kind: "image", mime: image };

  const ascii = (start: number, end: number) =>
    String.fromCharCode(...bytes.subarray(start, Math.min(end, bytes.length)));

  if (bytes.length >= 36 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WAVE") {
    return { kind: "audio", mime: "audio/wav" };
  }
  if (bytes.length >= 4 && ascii(0, 4) === "fLaC") {
    return { kind: "audio", mime: "audio/flac" };
  }
  if (bytes.length >= 28 && ascii(0, 4) === "OggS") {
    const head = ascii(0, 256);
    if (/theora/i.test(head) || /\.ogv$/i.test(name)) {
      return { kind: "video", mime: "video/ogg" };
    }
    if (/OpusHead|vorbis|Speex|FLAC/.test(head) || /\.(ogg|oga|opus)$/i.test(name)) {
      return { kind: "audio", mime: "audio/ogg" };
    }
  }
  if (bytes.length >= 10 && ascii(0, 3) === "ID3") {
    return /\.aac$/i.test(name)
      ? { kind: "audio", mime: "audio/aac" }
      : { kind: "audio", mime: "audio/mpeg" };
  }
  if (bytes.length >= 4 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0) {
    const layer = (bytes[1] >> 1) & 0x03;
    const version = (bytes[1] >> 3) & 0x03;
    if (layer === 0 && (bytes[1] & 0xf6) === 0xf0) {
      return { kind: "audio", mime: "audio/aac" };
    }
    if ((layer === 1 || layer === 2) && version !== 1) {
      return { kind: "audio", mime: "audio/mpeg" };
    }
  }
  if (bytes.length >= 16 && ascii(4, 8) === "ftyp") {
    const major = ascii(8, 12);
    const brands: string[] = [major];
    const rawBoxSize =
      ((bytes[0] << 24) | (bytes[1] << 16) | (bytes[2] << 8) | bytes[3]) >>> 0;
    const limit =
      rawBoxSize >= 16 ? Math.min(bytes.length, rawBoxSize, 64) : Math.min(bytes.length, 64);
    for (let off = 16; off + 4 <= limit; off += 4) {
      brands.push(ascii(off, off + 4));
    }
    const isMov = major === "qt  " || /\.mov$/i.test(name);
    const isM4a = major === "M4A " || major === "M4B " || /\.(m4a|m4b|aac)$/i.test(name);
    const hasMp4Brand = brands.some((b) => b === "qt  " || b === "M4A " || b === "M4B " || MP4_BRAND_RE.test(b));
    if (isMov && hasMp4Brand) return { kind: "video", mime: "video/quicktime" };
    if (isM4a && hasMp4Brand) return { kind: "audio", mime: "audio/mp4" };
    if (hasMp4Brand) return { kind: "video", mime: "video/mp4" };
  }
  if (
    bytes.length >= 32 &&
    bytes[0] === 26 &&
    bytes[1] === 69 &&
    bytes[2] === 223 &&
    bytes[3] === 163
  ) {
    const ebmlHead = ascii(0, 256).toLowerCase();
    if (ebmlHead.includes("webm") || ebmlHead.includes("matroska")) {
      return /\.(weba|mka)$/i.test(name)
        ? { kind: "audio", mime: "audio/webm" }
        : { kind: "video", mime: "video/webm" };
    }
  }
  if (
    bytes.length >= 16 &&
    !/\.(txt|md|markdown|json|csv|tsv|yaml|yml)$/i.test(name) &&
    /^%PDF-[12]\.\d/.test(ascii(0, 12)) &&
    ascii(Math.max(0, bytes.length - 4096), bytes.length).includes("%%EOF")
  ) {
    return { kind: "document", mime: "application/pdf" };
  }
  if (
    /\.docx$/i.test(name) &&
    bytes.length >= 22 &&
    ascii(0, 4) === "PK\u0003\u0004"
  ) {
    return {
      kind: "document",
      mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    };
  }
  if (/\.(txt|md|markdown|json|csv|tsv|yaml|yml)$/i.test(name)) {
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      // Permit tabs and line endings in text files, but reject binary control bytes.
      for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i);
        if (code < 32 && code !== 9 && code !== 10 && code !== 13) return null;
      }
      if (/\.(md|markdown)$/i.test(name)) {
        return { kind: "document", mime: "text/markdown" };
      }
      if (/\.json$/i.test(name)) {
        return { kind: "document", mime: "application/json" };
      }
      if (/\.(csv|tsv)$/i.test(name)) {
        return { kind: "document", mime: "text/csv" };
      }
      return { kind: "document", mime: "text/plain" };
    } catch {
      return null;
    }
  }
  return null;
}
