import type { PointerEvent } from "react";
export function trackPointer(
  e: PointerEvent,
  move: (dx: number, dy: number) => void,
  end: () => void = () => {},
) {
  e.preventDefault();
  const x = e.clientX,
    y = e.clientY;
  const onMove = (p: globalThis.PointerEvent) =>
    move(p.clientX - x, p.clientY - y);
  const onEnd = () => {
    removeEventListener("pointermove", onMove);
    removeEventListener("pointerup", onEnd);
    removeEventListener("pointercancel", onEnd);
    end();
  };
  addEventListener("pointermove", onMove);
  addEventListener("pointerup", onEnd, { once: true });
  addEventListener("pointercancel", onEnd, { once: true });
}
