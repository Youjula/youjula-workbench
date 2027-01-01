import { isViewportHost } from "../../application/viewportHost";
// yj-patch: columnFrameResize:extractedController
// Frame / column resize controller extracted verbatim from `Canvas.tsx` (keeps
// Canvas under its legacy line ceiling) plus right-neighbour collision
// avoidance (`columnPolicy:pushRightNeighbors`) shared by live preview and the
// committed single `layout.patch` (1-step Undo restores width and neighbours).
import type { Node } from "@xyflow/react";
import type { RefObject } from "react";
import { computeChecklistHeight } from "../../../shared/domain/checklist";
import { pushColumnNeighbors } from "../../../shared/domain/columnPolicy";
import { classifyDocumentFormat } from "../../../shared/domain/documentPreview";
import {
  COLUMN_LAYOUT,
  columnWidthBounds,
  resizeColumnWithMembers,
  type ColumnResizeConstraints,
} from "../../../shared/domain/frames";
import type { Placement } from "../../../shared/domain/model";
import { measuredLinkHeightSync } from "../../application/linkCardLayout";
import { definitionFor } from "../../application/nodeCapabilities";
import type { Workspace } from "../../application/workspace";

export type FrameResizeSession = {
  epoch: number;
  board: string;
  frame: Placement;
  members: Placement[];
  /** Same-board placements outside this frame, snapshotted at resize start. */
  board0: Placement[];
  minWidth: number;
  maxWidth: number;
  minHeights: Record<string, number>;
  maxHeights: Record<string, number>;
  kinds: Record<string, string>;
  texts: Record<string, string>;
  fixedDocIds: Set<string>;
  hasFlexible: boolean;
};

export type FrameResizeRect = { x: number; y: number; width: number; height: number };

export type FrameResizeController = {
  start: (id: string) => void;
  allowed: () => boolean;
  resize: (r: FrameResizeRect) => void;
  end: (r: FrameResizeRect) => void;
};

type SetNodes<N extends Node> = (update: (prev: N[]) => N[]) => void;

// yj-patch: columnFrameResize:gestureActiveAttr
// Chromium's native `<audio controls>` / `<video controls>` shadow DOM and
// `<iframe>` swallow `pointerup`/`mouseup` (even at window capture), so a
// drag/resize released over one never ends. While a canvas gesture is live the
// container carries `data-yj-gesture-active="true"` and `obsidian-host.css`
// turns off hit-testing on those elements inside `.react-flow__nodes`.
export const GESTURE_ACTIVE_ATTR = "data-yj-gesture-active";

export function setGestureActive(el: Element | null | undefined, active: boolean): void {
  if (!el) return;
  if (active) el.setAttribute(GESTURE_ACTIVE_ATTR, "true");
  else el.removeAttribute(GESTURE_ACTIVE_ATTR);
}

export function buildColumnConstraints(
  w: Workspace,
  g: FrameResizeSession,
): ColumnResizeConstraints {
  const fixedHeights: Record<string, number> = {};
  for (const m of g.members) {
    const k = g.kinds[m.id] ?? "note";
    if (k === "checklist") {
      fixedHeights[m.id] = computeChecklistHeight(g.texts[m.id] ?? "");
    } else if (k === "link") {
      fixedHeights[m.id] = measuredLinkHeightSync(w, m.id) ?? m.h;
    } else if (k === "subboard") {
      fixedHeights[m.id] = Math.min(180, Math.max(112, m.h));
    } else if (k === "document" && g.fixedDocIds.has(m.id)) {
      fixedHeights[m.id] = 100;
    }
  }
  return {
    minWidth: g.minWidth,
    maxWidth: g.maxWidth,
    minHeights: g.minHeights,
    maxHeights: g.maxHeights,
    fixedHeights,
  };
}

/** Column + members for `r`, plus every right-hand neighbour it pushes (one atomic set). */
export function settleColumnResize(
  w: Workspace,
  g: FrameResizeSession,
  r: FrameResizeRect,
): { column: Placement; members: Placement[]; pushed: Placement[] } {
  const { column, members } = resizeColumnWithMembers(
    g.frame,
    g.members,
    { x: r.x, y: r.y, w: r.width, h: r.height },
    buildColumnConstraints(w, g),
  );
  return { column, members, pushed: pushColumnNeighbors(g.board0, g.frame, column) };
}

export function createFrameResize<N extends Node>(
  w: Workspace,
  internals: { mark: (id: string) => unknown },
  setNodes: SetNodes<N>,
  resize: RefObject<FrameResizeSession | null>,
  // yj-patch: columnFrameResize:gestureActiveCallback
  onGestureActive?: (active: boolean) => void,
): FrameResizeController {
  /** Live-preview neighbour positions: pushed frames move, the rest return to start. */
  const neighbourX = (g: FrameResizeSession, pushed: Placement[]) => {
    const xs = new Map<string, number>();
    for (const p of g.board0) if (p.frame && !p.frameId) xs.set(p.id, p.x);
    for (const p of pushed) if (p.frame && !p.frameId) xs.set(p.id, p.x);
    return xs;
  };
  return {
    start(id: string) {
      // The native resize drag is live even when this session is refused.
      onGestureActive?.(true);
      const frame = w.gesturePlacements.find((p) => p.id === id);
      if (!frame || !w.gestureWritable) {
        resize.current = null;
        return;
      }
      const members = w.gesturePlacements
        .filter((p) => p.frameId === id)
        .map((p) => ({ ...p }));
      const board0 = w.gesturePlacements
        .filter((p) => p.boardId === frame.boardId && p.id !== id && p.frameId !== id)
        .map((p) => ({ ...p }));
      const cardById = new Map(w.cards.map((c) => [c.id, c]));
      const minHeights: Record<string, number> = {};
      const maxHeights: Record<string, number> = {};
      const kinds: Record<string, string> = {};
      const texts: Record<string, string> = {};
      const fixedDocIds = new Set<string>();
      const memberMinWidths: number[] = [];
      let hasFlexible = false;
      for (const m of members) {
        const card = cardById.get(m.id);
        const k = card?.kind ?? "note";
        const def = definitionFor(k);
        const isCompactDoc =
          k === "document" &&
          card !== undefined &&
          classifyDocumentFormat(card.file?.mime, card.file?.name ?? card.title)
            .layoutMode === "compact";
        kinds[m.id] = k;
        minHeights[m.id] = def.minHeight;
        maxHeights[m.id] = COLUMN_LAYOUT.maxFlexibleMemberHeight;
        if (k === "checklist" && card) {
          texts[m.id] = w.draft(card).value;
        } else if (isCompactDoc) {
          fixedDocIds.add(m.id);
        } else if (k !== "link" && k !== "subboard") {
          hasFlexible = true;
        }
        memberMinWidths.push(
          Math.max(def.minWidth, k === "link" || k === "cast" ? 260 : 220),
        );
      }
      const wBounds = columnWidthBounds(memberMinWidths);
      resize.current = {
        epoch: w.gestureEpoch,
        board: w.active,
        frame: { ...frame },
        members,
        board0,
        minWidth: wBounds.minWidth,
        maxWidth: wBounds.maxWidth,
        minHeights,
        maxHeights,
        kinds,
        texts,
        fixedDocIds,
        hasFlexible,
      };
    },
    allowed() {
      return (
        !!resize.current &&
        resize.current.epoch === w.gestureEpoch &&
        resize.current.board === w.active &&
        w.gestureWritable
      );
    },
    resize(r: FrameResizeRect) {
      const g = resize.current;
      if (
        !g ||
        g.board !== w.active ||
        g.epoch !== w.gestureEpoch ||
        g.frame.frame?.layout !== "column"
      )
        return;
      const { column, members, pushed } = settleColumnResize(w, g, r);
      const memberById = new Map(members.map((m) => [m.id, m]));
      const frameX = neighbourX(g, pushed);
      const syncColH = !g.hasFlexible || column.h > Math.round(r.height);
      setNodes((prev) =>
        prev.map((n) => {
          if (n.id === column.id) {
            if (!syncColH) return n;
            return {
              ...n,
              height: column.h,
              measured: { width: column.w, height: column.h },
              style: { ...n.style, height: column.h },
            };
          }
          const nx = frameX.get(n.id);
          if (nx !== undefined) {
            return nx === n.position.x ? n : { ...n, position: { x: nx, y: n.position.y } };
          }
          const m = memberById.get(n.id);
          if (!m) return n;
          return {
            ...n,
            position: { x: m.x - column.x, y: m.y - column.y },
            width: m.w,
            height: m.h,
            measured: { width: m.w, height: m.h },
            style: { ...n.style, width: m.w, height: m.h },
          };
        }),
      );
      for (const m of members) internals.mark(m.id);
    },
    end(r: FrameResizeRect) {
      // The pointer is released on every branch, including the deferred rAF one.
      onGestureActive?.(false);
      const g = resize.current;
      if (!g || g.board !== w.active || g.epoch !== w.gestureEpoch) {
        resize.current = null;
        w.geometryGeneration++;
        w.notify();
        return;
      }
      if (g.frame.frame?.layout === "column") {
        const hasLink = g.members.some((m) => g.kinds[m.id] === "link");
        if (hasLink) {
          const { column, members } = settleColumnResize(w, g, r);
          const memberById = new Map(members.map((m) => [m.id, m]));
          setNodes((prev) =>
            prev.map((n) => {
              const m = memberById.get(n.id);
              if (!m) return n;
              return {
                ...n,
                position: { x: m.x - column.x, y: m.y - column.y },
                width: m.w,
                style: { ...n.style, width: m.w },
              };
            }),
          );
          const view = isViewportHost(w) ? w.getHostRoot?.()?.ownerDocument.defaultView : null;
          const nextFrame = view?.requestAnimationFrame.bind(view) ??
            (typeof requestAnimationFrame === "function" ? requestAnimationFrame : queueMicrotask);
          nextFrame(() => {
            // A newer resize owns the flag (and resize.current) once started.
            if (resize.current !== g) return;
            resize.current = null;
            onGestureActive?.(false);
            if (g.board !== w.active || g.epoch !== w.gestureEpoch) {
              w.geometryGeneration++;
              w.notify();
              return;
            }
            const settled = settleColumnResize(w, g, r);
            void w.layoutGesture(
              [settled.column, ...settled.members, ...settled.pushed],
              g.epoch,
            );
          });
          return;
        }
        resize.current = null;
        const { column, members, pushed } = settleColumnResize(w, g, r);
        void w.layoutGesture([column, ...members, ...pushed], g.epoch);
      } else {
        resize.current = null;
        const resizedFrame = {
          ...g.frame,
          x: r.x,
          y: r.y,
          w: r.width,
          h: r.height,
        };
        void w.layoutGesture([resizedFrame, ...g.members], g.epoch);
      }
    },
  };
}
