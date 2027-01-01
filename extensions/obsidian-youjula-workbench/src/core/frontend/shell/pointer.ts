import { viewWindow } from "../application/viewWindow";
import type { PointerEvent as ReactPointerEvent } from "react";
export function trackPointer(
  e: ReactPointerEvent,
  move: (dx: number, dy: number) => void,
  end: () => void = () => {},
) {
  e.preventDefault();
  const view = viewWindow(e.currentTarget);
  const x = e.clientX,
    y = e.clientY;
  const onMove = (p: PointerEvent) =>
    move(p.clientX - x, p.clientY - y);
  const onEnd = () => {
    view.removeEventListener("pointermove", onMove);
    view.removeEventListener("pointerup", onEnd);
    view.removeEventListener("pointercancel", onEnd);
    end();
  };
  view.addEventListener("pointermove", onMove);
  view.addEventListener("pointerup", onEnd, { once: true });
  view.addEventListener("pointercancel", onEnd, { once: true });
}
