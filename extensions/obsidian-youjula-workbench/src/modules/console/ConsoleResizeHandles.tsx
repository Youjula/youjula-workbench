import type { RefObject } from "react";
import { trackPointer, type Panel } from "../../core/index.ts";
import { tr, hostViewportHeight, hostViewportWidth } from "../../shared/index.ts";
import { clampPanel } from "./console-panel-utils.ts";

export function ConsoleResizeHandles({
  panel,
  panelRef,
  onCommitPanel,
}: {
  panel: Panel;
  panelRef: RefObject<HTMLElement | null>;
  onCommitPanel: (next: Panel) => void;
}) {
  if (panel.mode === "float") {
    return (
      <>
        {(["n", "ne", "e", "se", "s", "sw", "w", "nw"] as const).map((dir) => (
          <div
            key={dir}
            data-resize={dir}
            className={`resize ${dir}`}
            title={tr("调整控制台尺寸", "Resize console")}
            onPointerDown={(e) => {
              const anchor = panelRef.current ?? e.currentTarget;
              const base = clampPanel(panel, anchor);
              let latest = base;
              const vw = Math.max(360, hostViewportWidth(anchor));
              const vh = Math.max(360, hostViewportHeight(anchor));
              trackPointer(
                e,
                (dx, dy) => {
                  let { x, y, w: width, h: height } = base;
                  if (dir.includes("e")) {
                    width = Math.min(vw - x, Math.max(340, base.w + dx));
                  }
                  if (dir.includes("s")) {
                    height = Math.min(vh - y, Math.max(420, base.h + dy));
                  }
                  if (dir.includes("w")) {
                    const rightEdge = base.x + base.w;
                    const clampedW = Math.min(rightEdge, Math.max(340, base.w - dx));
                    width = clampedW;
                    x = rightEdge - clampedW;
                  }
                  if (dir.includes("n")) {
                    const bottomEdge = base.y + base.h;
                    const clampedH = Math.min(bottomEdge, Math.max(420, base.h - dy));
                    height = clampedH;
                    y = bottomEdge - clampedH;
                  }
                  latest = clampPanel({ ...base, x, y, w: width, h: height }, anchor);
                  if (panelRef.current) {
                    panelRef.current.style.left = `${latest.x}px`;
                    panelRef.current.style.top = `${latest.y}px`;
                    panelRef.current.style.width = `${latest.w}px`;
                    panelRef.current.style.height = `${latest.h}px`;
                  }
                },
                () => onCommitPanel(latest),
              );
            }}
          />
        ))}
      </>
    );
  }

  return (
    <div
      className={`dock-resize ${panel.mode}`}
      title={tr("调整控制台宽度", "Adjust console width")}
      onPointerDown={(e) => {
        const anchor = panelRef.current ?? e.currentTarget;
        const base = clampPanel(panel, anchor);
        let latest = base;
        trackPointer(
          e,
          (dx) => {
            latest = clampPanel({
              ...base,
              w: base.w + (base.mode === "right" ? -dx : dx),
            }, anchor);
            if (panelRef.current) {
              panelRef.current.style.width = `${latest.w}px`;
            }
          },
          () => onCommitPanel(latest),
        );
      }}
    />
  );
}
