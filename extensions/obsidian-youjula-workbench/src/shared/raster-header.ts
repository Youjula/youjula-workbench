// yj-patch: shared/raster-header.ts:headerBoundsAndGifGuard
export type RasterMime =
  | "image/png"
  | "image/jpeg"
  | "image/webp"
  | "image/gif"
  | "image/avif"
  | "image/bmp"
  | "image/x-icon";

const DIB_HEADER_SIZES = new Set([12, 40, 52, 56, 108, 124]);

function readAscii(bytes: Uint8Array, start: number, end: number): string {
  return String.fromCharCode(...bytes.subarray(start, Math.min(end, bytes.length)));
}

function u16le(bytes: Uint8Array, off: number): number {
  return bytes[off] | (bytes[off + 1] << 8);
}

function u32le(bytes: Uint8Array, off: number): number {
  return (
    (bytes[off] |
      (bytes[off + 1] << 8) |
      (bytes[off + 2] << 16) |
      (bytes[off + 3] << 24)) >>>
    0
  );
}

function i32le(bytes: Uint8Array, off: number): number {
  return (
    bytes[off] |
    (bytes[off + 1] << 8) |
    (bytes[off + 2] << 16) |
    (bytes[off + 3] << 24)
  );
}

function u16be(bytes: Uint8Array, off: number): number {
  return (bytes[off] << 8) | bytes[off + 1];
}

function u32be(bytes: Uint8Array, off: number): number {
  return (
    ((bytes[off] << 24) |
      (bytes[off + 1] << 16) |
      (bytes[off + 2] << 8) |
      bytes[off + 3]) >>>
    0
  );
}

/** Validate GIF87a/89a header, non-zero logical screen, and block introducer after any GCT. */
export function isValidGifHeader(bytes: Uint8Array): boolean {
  if (bytes.length < 14) return false;
  const hdr = readAscii(bytes, 0, 6);
  if (hdr !== "GIF87a" && hdr !== "GIF89a") return false;
  const width = u16le(bytes, 6);
  const height = u16le(bytes, 8);
  if (width <= 0 || height <= 0) return false;
  const packed = bytes[10];
  const hasGct = (packed & 0x80) !== 0;
  const gctBytes = hasGct ? 3 * (1 << ((packed & 0x07) + 1)) : 0;
  const gctEnd = 13 + gctBytes;
  if (bytes.length <= gctEnd) return false;
  const nextByte = bytes[gctEnd];
  return nextByte === 0x21 || nextByte === 0x2c || nextByte === 0x3b;
}

/** Conservative raster signature allowlist shared across core domain validation and UI preview cache. */
export function detectRasterMime(bytes: Uint8Array): RasterMime | null {
  const at = (offset: number, values: number[]) =>
    offset + values.length <= bytes.length &&
    values.every((v, i) => bytes[offset + i] === v);

  if (
    bytes.length >= 24 &&
    at(0, [137, 80, 78, 71, 13, 10, 26, 10]) &&
    at(12, [73, 72, 68, 82])
  ) {
    return "image/png";
  }
  if (bytes.length >= 4 && at(0, [255, 216, 255])) return "image/jpeg";
  if (bytes.length >= 16 && at(0, [82, 73, 70, 70]) && at(8, [87, 69, 66, 80])) {
    return "image/webp";
  }
  if (isValidGifHeader(bytes)) return "image/gif";
  if (bytes.length >= 16 && readAscii(bytes, 4, 8) === "ftyp") {
    const rawBoxSize = u32be(bytes, 0);
    const limit =
      rawBoxSize >= 16 ? Math.min(bytes.length, rawBoxSize, 64) : Math.min(bytes.length, 64);
    const major = readAscii(bytes, 8, 12);
    if (major === "avif" || major === "avis") return "image/avif";
    for (let off = 16; off + 4 <= limit; off += 4) {
      const compat = readAscii(bytes, off, off + 4);
      if (compat === "avif" || compat === "avis") return "image/avif";
    }
  }
  if (
    bytes.length >= 26 &&
    bytes[0] === 0x42 &&
    bytes[1] === 0x4d &&
    bytes[6] === 0 &&
    bytes[7] === 0 &&
    bytes[8] === 0 &&
    bytes[9] === 0
  ) {
    const dibSize = u32le(bytes, 14);
    if (DIB_HEADER_SIZES.has(dibSize)) return "image/bmp";
  }
  if (bytes.length >= 22 && at(0, [0, 0, 1, 0])) {
    const count = u16le(bytes, 4);
    if (count >= 1 && count <= 64) return "image/x-icon";
  }
  return null;
}

/** Parse declared raster pixel dimensions from headers prior to decoding (prevents decode bombs). */
export function readRasterDimensions(
  bytes: Uint8Array,
): { width: number; height: number } | null {
  const mime = detectRasterMime(bytes);
  if (!mime) return null;
  if (mime === "image/png" && bytes.length >= 24) {
    return { width: u32be(bytes, 16), height: u32be(bytes, 20) };
  }
  if (mime === "image/gif" && bytes.length >= 10) {
    return { width: u16le(bytes, 6), height: u16le(bytes, 8) };
  }
  if (mime === "image/bmp" && bytes.length >= 26) {
    const dibSize = u32le(bytes, 14);
    if (dibSize === 12) {
      return { width: u16le(bytes, 18), height: u16le(bytes, 20) };
    }
    const width = i32le(bytes, 18);
    const height = Math.abs(i32le(bytes, 22));
    return width > 0 && height > 0 ? { width, height } : { width: 0, height: 0 };
  }
  if (mime === "image/webp" && bytes.length >= 30) {
    const chunk = readAscii(bytes, 12, 16);
    if (
      chunk === "VP8 " &&
      bytes[23] === 0x9d &&
      bytes[24] === 0x01 &&
      bytes[25] === 0x2a
    ) {
      return { width: u16le(bytes, 26) & 0x3fff, height: u16le(bytes, 28) & 0x3fff };
    }
    if (chunk === "VP8L" && bytes[20] === 0x2f) {
      const bits = u32le(bytes, 21);
      return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
    }
    if (chunk === "VP8X") {
      const width = (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16)) + 1;
      const height = (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16)) + 1;
      return { width, height };
    }
    return null;
  }
  if (mime === "image/x-icon" && bytes.length >= 22) {
    const count = u16le(bytes, 4);
    let bestW = 0;
    let bestH = 0;
    for (let i = 0; i < count; i++) {
      const off = 6 + i * 16;
      if (off + 16 > bytes.length) break;
      const w = bytes[off] === 0 ? 256 : bytes[off];
      const h = bytes[off + 1] === 0 ? 256 : bytes[off + 1];
      if (w * h >= bestW * bestH) {
        bestW = w;
        bestH = h;
      }
    }
    return bestW > 0 && bestH > 0 ? { width: bestW, height: bestH } : null;
  }
  if (mime === "image/jpeg") {
    let off = 2;
    const limit = Math.min(bytes.length, 262144);
    while (off + 1 < limit) {
      if (bytes[off] !== 0xff) {
        off++;
        continue;
      }
      while (off < limit && bytes[off] === 0xff) off++;
      if (off >= limit) break;
      const marker = bytes[off++];
      if (marker === 0xd9 || marker === 0xda) break;
      if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
        continue;
      }
      if (off + 2 > limit) break;
      const segLen = u16be(bytes, off);
      if (segLen < 2) break;
      if (
        marker >= 0xc0 &&
        marker <= 0xcf &&
        marker !== 0xc4 &&
        marker !== 0xc8 &&
        marker !== 0xcc
      ) {
        if (off + 7 <= bytes.length) {
          return { width: u16be(bytes, off + 5), height: u16be(bytes, off + 3) };
        }
        break;
      }
      off += segLen;
    }
    return null;
  }
  return null;
}
