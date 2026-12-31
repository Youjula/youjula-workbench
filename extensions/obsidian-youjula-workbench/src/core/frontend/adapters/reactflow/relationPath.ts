import type { PathStyle } from "../../application/canvasPreferences.ts";
// World-coordinate routes: cubic curve, direct segment, middle-X elbows,
// and 15-unit rounded elbows (short segments intentionally remain square).
export function relationPath(
  x: number,
  y: number,
  tx: number,
  ty: number,
  style: PathStyle,
): string {
  const start = `M ${x} ${y}`,
    end = `${tx} ${ty}`,
    middle = (x + tx) / 2;
  if (style === "STRAIGHT") return `${start} L ${end}`;
  if (style === "CURVE") {
    const reach = Math.max(Math.abs(tx - x) / 2, 50);
    return `${start} C ${x + reach} ${y} ${tx - reach} ${ty} ${end}`;
  }
  if (style === "STEP" || Math.abs(tx - x) < 30 || Math.abs(ty - y) < 30)
    return `${start} L ${middle} ${y} L ${middle} ${ty} L ${end}`;
  const rx = 15 * Math.sign(tx - x),
    ry = 15 * Math.sign(ty - y);
  return `${start} L ${middle - rx} ${y} Q ${middle} ${y} ${middle} ${y + ry} L ${middle} ${ty - ry} Q ${middle} ${ty} ${middle + rx} ${ty} L ${end}`;
}
