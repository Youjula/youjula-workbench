// yj-patch: domain:universalMediaFormats
import { detectRasterMime } from "../../../shared/index.ts";

export const MAX_FILE_BYTES = 32 * 1024 * 1024;

export const IMAGE_FILE_ACCEPT =
  "image/png,image/jpeg,image/webp,image/gif,image/avif,image/bmp,image/x-icon,.ico";

export const MEDIA_DOC_FILE_ACCEPT =
  "image/png,image/jpeg,image/webp,image/gif,image/avif,image/bmp,.ico,.mp4,.m4v,.mov,.webm,.ogv,.mp3,.m4a,.aac,.wav,.ogg,.oga,.opus,.flac,.weba,.pdf,.docx,.json,.csv,.tsv,.yaml,.yml,.md,.txt,.doc";

export type FileMetadata = {
  schemaVersion: 1;
  mime:
    | "image/png"
    | "image/jpeg"
    | "image/webp"
    | "image/gif"
    | "image/avif"
    | "image/bmp"
    | "image/x-icon"
    | "audio/wav"
    | "audio/mpeg"
    | "audio/ogg"
    | "audio/flac"
    | "audio/mp4"
    | "audio/aac"
    | "video/mp4"
    | "video/quicktime"
    | "video/webm"
    | "video/ogg"
    | "audio/webm"
    | "application/pdf"
    | "application/json"
    | "text/csv"
    | "text/plain"
    | "text/markdown"
    | "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  name: string;
  size: number;
};

/** Conservative raster signature allowlist; the reader must still decode. Never render SVG/HTML. */
export function imageMime(bytes: Uint8Array): FileMetadata["mime"] | null {
  return detectRasterMime(bytes);
}

export const MEDIA_MIN_WIDTH = 180;
export const MEDIA_MIN_HEIGHT = 120;
const MEDIA_MIN_RATIO = 0.28;
const MEDIA_MAX_RATIO = 3.6;

/**
 * Constant-area placement size preserving natural image/video aspect ratio
 * and matching NodeResizer's exact 180x120 floor so portraits, squares, and landscapes never jump on resize.
 */
export function computeMediaPlacementSize(
  kind: "image" | "video",
  width?: number,
  height?: number,
): { w: number; h: number } {
  const fallback = kind === "video" ? { w: 320, h: 200 } : { w: 300, h: 240 };
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    (width as number) <= 0 ||
    (height as number) <= 0
  ) {
    return fallback;
  }
  const targetArea = kind === "video" ? 84_000 : 78_000;
  const maxLong = kind === "video" ? 420 : 380;
  const ratio = Math.max(MEDIA_MIN_RATIO, Math.min(MEDIA_MAX_RATIO, (width as number) / (height as number)));
  let w = Math.sqrt(targetArea * ratio);
  let h = Math.sqrt(targetArea / ratio);
  if (Math.max(w, h) > maxLong) {
    const scale = maxLong / Math.max(w, h);
    w *= scale;
    h *= scale;
  }
  if (w < MEDIA_MIN_WIDTH) {
    w = MEDIA_MIN_WIDTH;
    h = w / ratio;
  }
  if (h < MEDIA_MIN_HEIGHT) {
    h = MEDIA_MIN_HEIGHT;
    w = h * ratio;
  }
  return {
    w: Math.max(MEDIA_MIN_WIDTH, Math.round(w)),
    h: Math.max(MEDIA_MIN_HEIGHT, Math.round(h)),
  };
}

/**
 * Fit an existing node box tightly around the media's natural aspect ratio
 * without mutating persisted state or exceeding reasonable canvas bounds.
 */
export function fitMediaBox(
  boxW: number,
  boxH: number,
  naturalW: number,
  naturalH: number,
  minW = MEDIA_MIN_WIDTH,
  minH = MEDIA_MIN_HEIGHT,
): { w: number; h: number } {
  if (
    !Number.isFinite(boxW) ||
    !Number.isFinite(boxH) ||
    !Number.isFinite(naturalW) ||
    !Number.isFinite(naturalH) ||
    boxW <= 0 ||
    boxH <= 0 ||
    naturalW <= 0 ||
    naturalH <= 0
  ) {
    return { w: Math.max(minW, Math.round(boxW || minW)), h: Math.max(minH, Math.round(boxH || minH)) };
  }
  const ratio = Math.max(MEDIA_MIN_RATIO, Math.min(MEDIA_MAX_RATIO, naturalW / naturalH));
  const boxRatio = boxW / boxH;
  let w = boxRatio > ratio ? boxH * ratio : boxW;
  let h = boxRatio > ratio ? boxH : boxW / ratio;
  if (w < minW) {
    w = minW;
    h = w / ratio;
  }
  if (h < minH) {
    h = minH;
    w = h * ratio;
  }
  const rw = Math.round(w);
  const rh = Math.round(h);
  if (Math.abs(rw - boxW) <= 2 && Math.abs(rh - boxH) <= 2) {
    return { w: Math.round(boxW), h: Math.round(boxH) };
  }
  return { w: rw, h: rh };
}

export type MediaCorner = "nw" | "ne" | "sw" | "se";

export const MEDIA_MAX_RESIZE_SIDE = 1600;

/**
 * Project corner drag delta onto the card's unit diagonal vector so horizontal, vertical,
 * and diagonal drags share uniform sensitivity with zero axis-flipping or 20px grid snapping.
 */
export function projectDiagonalMediaResize(
  start: { x: number; y: number; w: number; h: number },
  corner: MediaCorner,
  dx: number,
  dy: number,
  bounds?: { minW?: number; minH?: number; maxW?: number; maxH?: number },
): { x: number; y: number; w: number; h: number } {
  const minW = bounds?.minW ?? MEDIA_MIN_WIDTH;
  const minH = bounds?.minH ?? MEDIA_MIN_HEIGHT;
  const maxW = bounds?.maxW ?? MEDIA_MAX_RESIZE_SIDE;
  const maxH = bounds?.maxH ?? MEDIA_MAX_RESIZE_SIDE;
  const diagLen = Math.hypot(start.w, start.h);
  if (!Number.isFinite(diagLen) || diagLen <= 0) return { ...start };

  const dirX = corner.includes("w") ? -1 : 1;
  const dirY = corner.includes("n") ? -1 : 1;
  const ux = (dirX * start.w) / diagLen;
  const uy = (dirY * start.h) / diagLen;
  const proj = dx * ux + dy * uy;
  const rawScale = (diagLen + proj) / diagLen;
  const minScale = Math.max(minW / start.w, minH / start.h);
  const maxScale = Math.min(maxW / start.w, maxH / start.h);
  const scale =
    minScale <= maxScale
      ? Math.max(minScale, Math.min(maxScale, rawScale))
      : minScale;

  const w = start.w * scale;
  const h = start.h * scale;
  const x = corner.includes("w") ? start.x + start.w - w : start.x;
  const y = corner.includes("n") ? start.y + start.h - h : start.y;
  return { x, y, w, h };
}

/** Scale a media item proportionally to match a target display height within node bounds. */
export function scaleMediaToHeight(
  naturalW: number,
  naturalH: number,
  targetH: number,
  minW = MEDIA_MIN_WIDTH,
  minH = MEDIA_MIN_HEIGHT,
  maxLong = 960,
): { w: number; h: number } {
  if (
    !Number.isFinite(naturalW) ||
    !Number.isFinite(naturalH) ||
    naturalW <= 0 ||
    naturalH <= 0
  ) {
    const h = Math.max(minH, Math.round(targetH));
    return { w: Math.max(minW, h), h };
  }
  const ratio = Math.max(MEDIA_MIN_RATIO, Math.min(MEDIA_MAX_RATIO, naturalW / naturalH));
  let h = Math.max(minH, targetH);
  let w = h * ratio;
  if (w < minW) {
    w = minW;
    h = w / ratio;
  }
  if (Math.max(w, h) > maxLong) {
    const s = maxLong / Math.max(w, h);
    w *= s;
    h *= s;
  }
  return { w: Math.max(minW, Math.round(w)), h: Math.max(minH, Math.round(h)) };
}

/** Return updated placements sizing selected free media items to their median height without cropping or moving origins. */
export function computeEqualHeightMediaPlacements<
  T extends { id: string; x: number; y: number; w: number; h: number },
>(
  items: readonly T[],
  aspectById: ReadonlyMap<string, { w: number; h: number }>,
): T[] {
  if (items.length < 2) return [...items];
  const heights = items
    .map((item) => {
      const a = aspectById.get(item.id);
      return a ? fitMediaBox(item.w, item.h, a.w, a.h).h : item.h;
    })
    .sort((a, b) => a - b);
  const mid = Math.floor(heights.length / 2);
  const targetH =
    heights.length % 2 === 1
      ? heights[mid]
      : Math.round((heights[mid - 1] + heights[mid]) / 2);
  return items.map((item) => {
    const a = aspectById.get(item.id);
    const natW = a?.w ?? item.w;
    const natH = a?.h ?? item.h;
    const next = scaleMediaToHeight(natW, natH, targetH);
    return { ...item, w: next.w, h: next.h };
  });
}
