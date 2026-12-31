import { uiText } from "../../shared/index.ts";
import {
  SUBBOARD_DEFAULT_H,
  SUBBOARD_DEFAULT_W,
  defaultDocumentPlacementSize,
  frameTarget,
  type Placement,
} from "../../core/index.ts";
import type {
  ActiveDragSession,
  DragPreviewState,
  TrayDragFeedback,
} from "./canvas-types.ts";
import { computeGridOrListInsertionIndex } from "./unsorted-order.ts";

export interface CachedTargetRect {
  el: HTMLElement;
  rect: DOMRect;
}

export interface CachedDragBounds {
  cRect: DOMRect;
  trayEl: HTMLElement | null;
  trayRect: DOMRect | null;
  listEl: HTMLElement | null;
  listRect?: DOMRect | null;
  scrollTopAtCapture?: number;
  entryCardRects?: readonly { top: number; bottom: number; height: number; left?: number; width?: number }[];
  aiCardRects?: readonly { top: number; bottom: number; height: number; left?: number; width?: number }[];
  boardFrames?: Placement[];
  mRect: DOMRect | null;
}

export function isRectHit(rect: DOMRect, x: number, y: number, margin = 0): boolean {
  return (
    x >= rect.left - margin &&
    x <= rect.right + margin &&
    y >= rect.top - margin &&
    y <= rect.bottom + margin
  );
}

export function findTrashDropTarget(
  root: HTMLElement | null,
  x: number,
  y: number,
  margin = 18,
): HTMLElement | null {
  if (!root) return null;
  for (const el of root.querySelectorAll<HTMLElement>('[data-trash-drop="true"]')) {
    if (el.offsetParent === null) continue;
    if (isRectHit(el.getBoundingClientRect(), x, y, margin)) return el;
  }
  return null;
}

export function findUnsortedDropTarget(root: HTMLElement | null, x: number, y: number): HTMLElement | null {
  if (!root) return null;
  for (const el of root.querySelectorAll<HTMLElement>('[data-unsorted-drop="true"]')) {
    if (el.offsetParent === null) continue;
    const isPill = el.hasAttribute("data-unsorted-trigger");
    if (isRectHit(el.getBoundingClientRect(), x, y, isPill ? 6 : 0)) return el;
  }
  return null;
}

export function hitCachedUnsortedTarget(targets: readonly CachedTargetRect[], x: number, y: number): HTMLElement | null {
  for (const { el, rect } of targets) {
    const isPill = el.hasAttribute("data-unsorted-trigger");
    if (isRectHit(rect, x, y, isPill ? 6 : 0)) return el;
  }
  return null;
}

export function hitCachedTrashTarget(
  targets: readonly CachedTargetRect[],
  x: number,
  y: number,
  margin = 18,
): HTMLElement | null {
  for (const { el, rect } of targets) {
    if (isRectHit(rect, x, y, margin)) return el;
  }
  return null;
}

function captureCardRects(trayEl: HTMLElement | null, selector: string) {
  if (!trayEl) return [];
  return Array.from(trayEl.querySelectorAll<HTMLElement>(selector), (el) => {
    const r = el.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom, height: r.height, left: r.left, width: r.width };
  });
}

export function computeTrayInsertSlot(trayEl: HTMLElement | null, pointerY: number, _group: "entry" | "ai-output" = "entry", pointerX = 0): number {
  const isGrid = Boolean(trayEl?.querySelector?.(".yj-u-list.is-grid"));
  return computeGridOrListInsertionIndex(captureCardRects(trayEl, ".yj-u-list .yj-u-card"), pointerX, pointerY, isGrid);
}

export function computeCachedTrayInsertSlot(bounds: CachedDragBounds | null | undefined, pointerY: number, _group: "entry" | "ai-output" = "entry", pointerX = 0): number {
  const rects = bounds?.entryCardRects;
  if (!bounds || !rects) return computeTrayInsertSlot(bounds?.trayEl ?? null, pointerY, "entry", pointerX);
  const dy = bounds.listEl ? bounds.listEl.scrollTop - (bounds.scrollTopAtCapture ?? 0) : 0;
  const isGrid = Boolean(bounds.listEl?.classList?.contains("is-grid"));
  return computeGridOrListInsertionIndex(rects, pointerX, pointerY + dy, isGrid);
}

export function syncFrameTargetHighlight(
  regionEl: HTMLElement | null,
  frameId: string | null,
): void {
  if (!regionEl) return;
  for (const node of regionEl.querySelectorAll<HTMLElement>(
    ".react-flow__node.yj-drop-frame-target",
  )) {
    if (!frameId || node.dataset.id !== frameId) {
      node.classList.remove("yj-drop-frame-target");
    }
  }
  if (!frameId) return;
  for (const node of regionEl.querySelectorAll<HTMLElement>(".react-flow__node")) {
    if (node.dataset.id === frameId) {
      node.classList.add("yj-drop-frame-target");
      break;
    }
  }
}

export function findCanvasFrameDropTarget(
  flowX: number,
  flowY: number,
  cardW: number,
  cardH: number,
  placements: readonly Placement[],
  activeBoardId: string,
): { id: string; title: string; isColumn: boolean } | null {
  if (!activeBoardId) return null;
  const boardPlacements = placements.filter((p) => p.boardId === activeBoardId);
  const probe: Placement = {
    id: "__drop_probe__",
    boardId: activeBoardId,
    sourceId: "",
    x: Math.round(flowX - cardW / 2),
    y: Math.round(flowY - cardH / 2),
    w: cardW,
    h: cardH,
  };
  const hit = frameTarget(probe, boardPlacements);
  if (!hit || !hit.frame) return null;
  return {
    id: hit.id,
    title: hit.frame.title || (hit.frame.layout === "column" ? uiText("分栏") : uiText("分组")),
    isColumn: hit.frame.layout === "column",
  };
}

export function stepListAutoScroll(listEl: HTMLElement | null, pointerY: number, cachedRect?: DOMRect | null): boolean {
  if (!listEl || listEl.scrollHeight <= listEl.clientHeight + 2) return false;
  const rect = cachedRect ?? listEl.getBoundingClientRect();
  const edge = 36;
  if (pointerY < rect.top || pointerY > rect.bottom) return false;
  if (pointerY - rect.top < edge && listEl.scrollTop > 0) {
    listEl.scrollTop = Math.max(0, listEl.scrollTop - 6);
    return true;
  }
  if (
    rect.bottom - pointerY < edge &&
    listEl.scrollTop < listEl.scrollHeight - listEl.clientHeight
  ) {
    listEl.scrollTop = Math.min(
      listEl.scrollHeight - listEl.clientHeight,
      listEl.scrollTop + 6,
    );
    return true;
  }
  return false;
}

export function trayFeedbackSig(fb: TrayDragFeedback | null): string {
  if (!fb) return "";
  return [
    fb.mode,
    fb.group ?? "",
    fb.draggedId ?? "",
    fb.insertIndex ?? "",
    fb.incomingTitle ?? "",
    fb.overPill ? "1" : "0",
    fb.blockReason ?? "",
  ].join("|");
}

export function getGhostOffset(
  source: DragPreviewState["source"],
  mode?: DragPreviewState["mode"],
): { ox: number; oy: number } {
  if (source === "unsorted") {
    return mode === "reorder" ? { ox: 116, oy: 24 } : { ox: 143, oy: 42 };
  }
  if (source === "canvas") {
    return { ox: 143, oy: 42 };
  }
  return { ox: 114, oy: 36 };
}

export function dropHalfDims(ds: ActiveDragSession): { halfW: number; halfH: number } {
  if (ds.source === "palette") {
    if (ds.paletteKind === "subboard") {
      return {
        halfW: Math.round(SUBBOARD_DEFAULT_W / 2),
        halfH: Math.round(SUBBOARD_DEFAULT_H / 2),
      };
    }
    if (ds.paletteKind === "live-frame") return { halfW: 220, halfH: 170 };
    return { halfW: 150, halfH: 80 };
  }
  if (ds.unsortedAiItem) return { halfW: 220, halfH: 170 };
  const vm = ds.unsortedVm;
  const kind = vm?.cardKind;
  if (kind === "link") return { halfW: 180, halfH: 160 };
  if (kind === "checklist") return { halfW: 150, halfH: 100 };
  if (kind === "cast") return { halfW: 175, halfH: 200 };
  if (kind === "document") {
    const size = defaultDocumentPlacementSize(vm?.file?.mime, vm?.file?.name || vm?.title);
    return { halfW: Math.round(size.w / 2), halfH: Math.round(size.h / 2) };
  }
  return { halfW: 170, halfH: 120 };
}

export function captureRegionDragGeometry(
  region: HTMLElement,
  mainEl: HTMLElement | null,
  unsortedOpen: boolean,
  boardFrames: Placement[] = [],
): { dropTargets: CachedTargetRect[]; trashTargets: CachedTargetRect[]; bounds: CachedDragBounds } {
  const dropTargets = Array.from(region.querySelectorAll<HTMLElement>('[data-unsorted-drop="true"]'))
    .filter((el) => el.offsetParent !== null)
    .map((el) => ({ el, rect: el.getBoundingClientRect() }));
  const trashTargets = Array.from(region.querySelectorAll<HTMLElement>('[data-trash-drop="true"]'))
    .filter((el) => el.offsetParent !== null)
    .map((el) => ({ el, rect: el.getBoundingClientRect() }));
  const trayEl = unsortedOpen ? region.querySelector<HTMLElement>(".yj-unsorted-tray") : null;
  const listEl = trayEl?.querySelector<HTMLElement>(".yj-u-list") ?? null;
  return {
    dropTargets,
    trashTargets,
    bounds: {
      cRect: region.getBoundingClientRect(),
      trayEl,
      trayRect: trayEl ? trayEl.getBoundingClientRect() : null,
      listEl,
      listRect: listEl ? listEl.getBoundingClientRect() : null,
      scrollTopAtCapture: listEl?.scrollTop ?? 0,
      entryCardRects: captureCardRects(trayEl, ".yj-u-list .yj-u-card"),
      aiCardRects: [],
      boardFrames,
      mRect: mainEl?.getBoundingClientRect() ?? null,
    },
  };
}

export function computeCanvasCardDragHover(
  ds: ActiveDragSession,
  clientX: number,
  clientY: number,
  trashTargets: readonly CachedTargetRect[],
  dropTargets: readonly CachedTargetRect[],
  bounds: CachedDragBounds | null,
): {
  overTrash: boolean;
  shouldAutoScroll: boolean;
  feedback: TrayDragFeedback | null;
} {
  const trashTarget = hitCachedTrashTarget(trashTargets, clientX, clientY, 18);
  const blockReason: TrayDragFeedback["blockReason"] | undefined =
    ds.canvasCard?.isSubBoard && !ds.canvasCard?.isMultiSelect ? "subboard" : undefined;
  const blocked = Boolean(blockReason);
  const dropTarget = trashTarget
    ? null
    : hitCachedUnsortedTarget(dropTargets, clientX, clientY);

  for (const { el } of dropTargets) {
    el.classList.toggle("yj-drop-receive", !blocked && el === dropTarget);
  }

  if (dropTarget && blocked) {
    return {
      overTrash: false,
      shouldAutoScroll: false,
      feedback: {
        mode: "incoming-blocked",
        incomingTitle: ds.canvasCard?.title,
        overPill: dropTarget !== bounds?.trayEl,
        blockReason,
      },
    };
  }
  if (dropTarget && bounds?.trayEl && dropTarget === bounds.trayEl) {
    const idx = computeCachedTrayInsertSlot(bounds, clientY, "entry", clientX);
    return {
      overTrash: false,
      shouldAutoScroll: true,
      feedback: {
        mode: "incoming",
        group: "entry",
        insertIndex: idx,
        incomingTitle: ds.canvasCard?.title,
        overPill: false,
      },
    };
  }
  return {
    overTrash: Boolean(trashTarget),
    shouldAutoScroll: false,
    feedback: dropTarget
      ? {
          mode: "incoming",
          group: "entry",
          insertIndex: 0,
          incomingTitle: ds.canvasCard?.title,
          overPill: true,
        }
      : trashTarget
        ? null
        : { mode: "canvas-dragging" },
  };
}

export function resolveCanvasCardDropAction(
  clientX: number,
  clientY: number,
  regionEl: HTMLElement,
  trashTargets: readonly CachedTargetRect[],
  dropTargets: readonly CachedTargetRect[],
  bounds: CachedDragBounds | null,
): { action: "trash" | "unsorted" | "none"; insertSlot: number } {
  const trashTarget =
    trashTargets.length > 0
      ? hitCachedTrashTarget(trashTargets, clientX, clientY, 18)
      : findTrashDropTarget(regionEl, clientX, clientY, 18);
  if (trashTarget) return { action: "trash", insertSlot: 0 };
  const unsortedTarget =
    hitCachedUnsortedTarget(dropTargets, clientX, clientY) ??
    findUnsortedDropTarget(regionEl, clientX, clientY);
  if (!unsortedTarget) return { action: "none", insertSlot: 0 };
  const insertSlot =
    bounds?.trayEl && unsortedTarget === bounds.trayEl
      ? computeTrayInsertSlot(bounds.trayEl, clientY, "entry", clientX)
      : 0;
  return { action: "unsorted", insertSlot };
}

export function resolvePaletteOrUnsortedDragHover({
  ds,
  clientX,
  clientY,
  bounds,
  trashTargets,
  placements,
  activeBoardId,
  view,
  computeFlowPoint,
}: {
  ds: ActiveDragSession;
  clientX: number;
  clientY: number;
  bounds: CachedDragBounds | null;
  trashTargets: readonly CachedTargetRect[];
  placements: readonly Placement[];
  activeBoardId: string;
  view: { x: number; y: number; zoom: number };
  computeFlowPoint: (
    cx: number,
    cy: number,
    cRect: DOMRect,
    v: { x: number; y: number; zoom: number },
  ) => { x: number; y: number };
}): {
  mode: DragPreviewState["mode"];
  overCanvas: boolean;
  overTrash: boolean;
  shouldAutoScroll: boolean;
  highlightFrameId: string | null;
  targetFrameLabel?: string;
  trayFeedback: TrayDragFeedback | null;
} {
  const overTray = Boolean(bounds?.trayRect && isRectHit(bounds.trayRect, clientX, clientY));
  const overTrash = Boolean(hitCachedTrashTarget(trashTargets, clientX, clientY, 12));
  const overCanvas = Boolean(
    bounds && isRectHit(bounds.cRect, clientX, clientY) && !overTray && !overTrash,
  );
  const draggedId = ds.unsortedAiItem?.id ?? ds.unsortedEntry?.id;
  const group = ds.unsortedAiItem ? "ai-output" : "entry";

  if (ds.source === "unsorted" && overTray && bounds?.trayEl) {
    const idx = computeCachedTrayInsertSlot(bounds, clientY, "entry", clientX);
    return {
      mode: "reorder",
      overCanvas: false,
      overTrash: false,
      shouldAutoScroll: true,
      highlightFrameId: null,
      trayFeedback: { mode: "reorder", group: "entry", draggedId, insertIndex: idx },
    };
  }
  if (ds.source === "unsorted" && overTrash) {
    return {
      mode: "cancel",
      overCanvas: false,
      overTrash: true,
      shouldAutoScroll: false,
      highlightFrameId: null,
      trayFeedback: { mode: "drag-out", group, draggedId },
    };
  }
  if (overCanvas && bounds?.cRect) {
    const flowPt = computeFlowPoint(clientX, clientY, bounds.cRect, view);
    const { halfW, halfH } = dropHalfDims(ds);
    const frameHit =
      ds.paletteKind === "frame" || ds.paletteKind === "column"
        ? null
        : findCanvasFrameDropTarget(flowPt.x, flowPt.y, halfW * 2, halfH * 2, bounds.boardFrames ?? placements, activeBoardId);
    return {
      mode: "place",
      overCanvas: true,
      overTrash: false,
      shouldAutoScroll: false,
      highlightFrameId: frameHit?.id ?? null,
      targetFrameLabel: frameHit
        ? frameHit.isColumn
          ? uiText("放入分栏「{}」", frameHit.title)
          : uiText("放入分组「{}」", frameHit.title)
        : undefined,
      trayFeedback: ds.source === "unsorted" ? { mode: "drag-out", group, draggedId } : null,
    };
  }
  return {
    mode: "cancel",
    overCanvas: false,
    overTrash: false,
    shouldAutoScroll: false,
    highlightFrameId: null,
    trayFeedback: ds.source === "unsorted" ? { mode: "drag-out", group, draggedId } : null,
  };
}

export function resolvePaletteOrUnsortedDropAction(args: {
  ds: ActiveDragSession;
  clientX: number;
  clientY: number;
  regionEl: HTMLElement;
  unsortedOpen: boolean;
  bounds: CachedDragBounds | null;
  trashTargets: readonly CachedTargetRect[];
  view: { x: number; y: number; zoom: number };
  computeFlowPoint: (
    cx: number,
    cy: number,
    cRect: DOMRect,
    v: { x: number; y: number; zoom: number },
  ) => { x: number; y: number };
}):
  | { type: "none" }
  | { type: "trash" }
  | { type: "reorder"; group: "entry" | "ai-output"; draggedId: string; insertSlot: number }
  | { type: "place"; x: number; y: number } {
  const { ds, clientX, clientY, regionEl, unsortedOpen, bounds, trashTargets, view, computeFlowPoint } = args;
  const cRect = bounds?.cRect ?? regionEl.getBoundingClientRect();
  const trayEl =
    bounds?.trayEl ??
    (unsortedOpen ? regionEl.querySelector<HTMLElement>(".yj-unsorted-tray") : null);
  const trayRect = bounds?.trayRect ?? (trayEl ? trayEl.getBoundingClientRect() : null);
  const overTrash = Boolean(
    trashTargets.length > 0
      ? hitCachedTrashTarget(trashTargets, clientX, clientY, 12)
      : findTrashDropTarget(regionEl, clientX, clientY, 12),
  );
  const overTray = Boolean(trayRect && isRectHit(trayRect, clientX, clientY));

  if (ds.source === "unsorted" && overTrash) {
    return { type: "trash" };
  }
  if (ds.source === "unsorted" && overTray && trayEl) {
    const draggedId = ds.unsortedAiItem?.id ?? ds.unsortedEntry?.id ?? "";
    const insertSlot = computeTrayInsertSlot(trayEl, clientY, "entry", clientX);
    return draggedId ? { type: "reorder", group: "entry", draggedId, insertSlot } : { type: "none" };
  }
  if (!isRectHit(cRect, clientX, clientY) || overTray || overTrash) {
    return { type: "none" };
  }
  const flowPt = computeFlowPoint(clientX, clientY, cRect, view);
  const { halfW, halfH } = dropHalfDims(ds);
  return { type: "place", x: flowPt.x - halfW, y: flowPt.y - halfH };
}
