import type { Placement } from "../core/index.ts";

export function computeBoardFitViewport(
  items: readonly Placement[],
  width: number,
  height: number,
  isExample = false,
): { x: number; y: number; zoom: number } | null {
  if (!items.length) return null;
  const minX = Math.min(...items.map((p) => p.x));
  const minY = Math.min(...items.map((p) => p.y)) - 32;
  const maxX = Math.max(...items.map((p) => p.x + p.w));
  const maxY = Math.max(...items.map((p) => p.y + p.h));
  const spanW = Math.max(200, maxX - minX);
  const spanH = Math.max(200, maxY - minY);
  // Leave the left tool palette clear on first fit. Saved views remain untouched.
  const left = 92, right = 36;
  const availW = Math.max(200, width - left - right);
  const availH = Math.max(240, height - 190);
  const zoom = Math.max(
    width < 640 ? 0.2 : 0.42,
    Math.min(isExample ? 1.25 : 0.86, Math.min(availW / spanW, availH / spanH)),
  );
  const roundedZoom = Number(zoom.toFixed(2));
  return {
    zoom: roundedZoom,
    x: Math.round(left + (availW - spanW * roundedZoom) / 2 - minX * roundedZoom),
    y: Math.round(92 + (availH - spanH * roundedZoom) / 2 - minY * roundedZoom),
  };
}
