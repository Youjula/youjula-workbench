import { viewWindow } from "../../application/viewWindow";
// yj-patch: uiLanguage:MediaResizeHandles
import { uiText } from "../../../../shared/index.ts";
import { useEffect, useRef } from "react";
import { useUpdateNodeInternals } from "@xyflow/react";
import type { Workspace } from "../../application/workspace";
import type { Card } from "../../../shared/domain/model";
import {
  MEDIA_MIN_HEIGHT,
  MEDIA_MIN_WIDTH,
  fitMediaBox,
  projectDiagonalMediaResize,
  type MediaCorner,
} from "../../../shared/domain/files";
import { applyColumnReflow } from "../../../shared/domain/frames";
import { getMediaAspect } from "../../application/mediaAspect";
import { setGestureActive } from "./columnFrameResize";

const CORNERS: readonly MediaCorner[] = ["nw", "ne", "sw", "se"];

export function MediaResizeHandles({
  card,
  w,
  minWidth = MEDIA_MIN_WIDTH,
  minHeight = MEDIA_MIN_HEIGHT,
}: {
  card: Card;
  w: Workspace;
  minWidth?: number;
  minHeight?: number;
}) {
  const updateInternals = useUpdateNodeInternals();
  const cleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => () => cleanupRef.current?.(), []);

  const startResize = (
    e: React.PointerEvent<HTMLButtonElement>,
    corner: MediaCorner,
  ) => {
    if (e.button !== 0) return;
    if (w.busy || !w.writable) {
      w.fail(uiText("正在保存；尺寸未改变，请保存完成后再调整"));
      return;
    }
    const p = w.gesturePlacements.find((pl) => pl.id === card.id);
    const nodeEl = e.currentTarget.closest<HTMLElement>(".react-flow__node");
    if (!p || !nodeEl) return;

    e.preventDefault();
    e.stopPropagation();
    cleanupRef.current?.();

    const handleEl = e.currentTarget;
    const view = viewWindow(handleEl);
    try {
      handleEl.setPointerCapture(e.pointerId);
    } catch (error) {
      // A released pointer cannot continue resizing. Never install orphaned listeners.
      if (error instanceof view.DOMException && error.name === "NotFoundError") return;
      throw error;
    }

    const aspect = getMediaAspect(card);
    const fitted = aspect
      ? fitMediaBox(p.w, p.h, aspect.w, aspect.h, minWidth, minHeight)
      : { w: nodeEl.offsetWidth || p.w, h: nodeEl.offsetHeight || p.h };
    const start = { x: p.x, y: p.y, w: fitted.w, h: fitted.h };
    const startClientX = e.clientX;
    const startClientY = e.clientY;
    const startTransform = nodeEl.style.transform;
    const startWidth = nodeEl.style.width;
    const startHeight = nodeEl.style.height;
    const rectW = nodeEl.getBoundingClientRect().width;
    const safeZoom = nodeEl.offsetWidth > 0 && rectW > 0 ? rectW / nodeEl.offsetWidth : w.view.zoom || 1;
    const rootEl = nodeEl.closest<HTMLElement>(".youjula-workbench-root");
    let latest = start;
    let settled = false;

    setGestureActive(rootEl, true);

    const finish = (commit: boolean) => {
      if (settled) return;
      settled = true;
      view.removeEventListener("pointermove", onMove);
      view.removeEventListener("pointerup", onUp);
      view.removeEventListener("pointercancel", onCancel);
      view.removeEventListener("keydown", onKeyDown);
      cleanupRef.current = null;
      setGestureActive(rootEl, false);
      if (!commit) {
        nodeEl.style.transform = startTransform;
        nodeEl.style.width = startWidth;
        nodeEl.style.height = startHeight;
        updateInternals(card.id);
        return;
      }
      const next = {
        ...p,
        x: Math.round(latest.x),
        y: Math.round(latest.y),
        w: Math.round(latest.w),
        h: Math.round(latest.h),
      };
      if (
        next.x === p.x &&
        next.y === p.y &&
        next.w === p.w &&
        next.h === p.h
      ) {
        updateInternals(card.id);
        return;
      }
      const boardPlacements = w.gesturePlacements.filter((pl) => pl.boardId === w.active);
      void w.layoutGesture(applyColumnReflow(boardPlacements, [next]));
      updateInternals(card.id);
    };

    const onMove = (ev: PointerEvent) => {
      const dx = (ev.clientX - startClientX) / safeZoom;
      const dy = (ev.clientY - startClientY) / safeZoom;
      latest = projectDiagonalMediaResize(start, corner, dx, dy, {
        minW: minWidth,
        minH: minHeight,
      });
      nodeEl.style.width = `${latest.w}px`;
      nodeEl.style.height = `${latest.h}px`;
      nodeEl.style.transform = `translate(${latest.x}px, ${latest.y}px)`;
    };
    const onUp = () => finish(true);
    const onCancel = () => finish(false);
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        finish(false);
      }
    };

    cleanupRef.current = () => finish(false);
    view.addEventListener("pointermove", onMove);
    view.addEventListener("pointerup", onUp);
    view.addEventListener("pointercancel", onCancel);
    view.addEventListener("keydown", onKeyDown);
  };

  return (
    <>
      {CORNERS.map((corner) => (
        <button
          key={corner}
          type="button"
          data-corner={corner}
          className={`react-flow__resize-control nodrag nopan nowheel yj-media-corner yj-corner-${corner}`}
          onPointerDown={(e) => startResize(e, corner)}
        />
      ))}
    </>
  );
}
