type Rect = { id: string; x: number; y: number; w: number; h: number };
export function portsFor(
  a: Rect,
  b: Rect,
): {
  source: "left" | "right" | "top" | "bottom";
  target: "left" | "right" | "top" | "bottom";
  sourcePercent: number;
  targetPercent: number;
} {
  const overlap = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x),
    below = b.y >= a.y + a.h,
    above = a.y >= b.y + b.h;
  if (overlap >= 0 && (below || above)) {
    const x = Math.max(
      Math.max(a.x, b.x),
      Math.min(a.x + a.w / 2, Math.min(a.x + a.w, b.x + b.w)),
    );
    return {
      source: below ? "bottom" : "top",
      target: below ? "top" : "bottom",
      sourcePercent: ((x - a.x) / a.w) * 100,
      targetPercent: ((x - b.x) / b.w) * 100,
    };
  }
  const reverse = b.x + b.w / 2 < a.x + a.w / 2;
  return {
    source: reverse ? "left" : "right",
    target: reverse ? "right" : "left",
    sourcePercent: 50,
    targetPercent: 50,
  };
}
