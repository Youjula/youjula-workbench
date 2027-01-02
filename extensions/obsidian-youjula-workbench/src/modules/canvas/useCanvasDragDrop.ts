import { uiText } from "../../shared/index.ts";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";
import type { useWorkspace } from "../../core/index.ts";
import {
  buildCanvasCardDragVm,
  buildCanvasDragPreview,
  computeAutoScrollFeedback,
  syncHiddenCanvasDragElements,
} from "./canvas-drag-helpers.ts";
import { computeFlowDropPoint } from "./canvas-paste.ts";
import type {
  ActiveDragSession,
  DragPreviewState,
  PaletteToolKind,
  TrayDragFeedback,
} from "./canvas-types.ts";
import {
  captureRegionDragGeometry,
  computeCanvasCardDragHover,
  findTrashDropTarget,
  findUnsortedDropTarget,
  getGhostOffset,
  isRectHit,
  resolveCanvasCardDropAction,
  resolvePaletteOrUnsortedDragHover,
  resolvePaletteOrUnsortedDropAction,
  stepListAutoScroll,
  syncFrameTargetHighlight,
  trayFeedbackSig,
  type CachedDragBounds,
  type CachedTargetRect,
} from "./unsorted-drop-helpers.ts";
import type { TimelineEntry } from "../timeline/model.ts";

type WorkbenchWorkspace = ReturnType<typeof useWorkspace>;

export { findTrashDropTarget, findUnsortedDropTarget, isRectHit };

export function useCanvasDragDrop(props: {
  w: WorkbenchWorkspace;
  mainRef: RefObject<HTMLElement | null>;
  canvasRegionRef: RefObject<HTMLDivElement | null>;
  unsortedOpen: boolean;
  externalDropCancelRef?: RefObject<boolean>;
  runCreateTool: (kind: PaletteToolKind, wx?: number, wy?: number, clientX?: number, clientY?: number) => void;
  placeUnsortedEntry: (entry: TimelineEntry, flowX: number, flowY: number) => Promise<void>;
  placeAiOutputFile?: (filePath: string, flowX: number, flowY: number) => Promise<void>;
  stashCanvasCardsToUnsorted: (cardIds: readonly string[], insertBeforeIndex?: number | null) => Promise<boolean>;
  reorderUnsortedItems?: (group: "entry" | "ai-output", draggedId: string, insertBeforeIndex: number) => void;
  dismissUnsortedItem?: (session: ActiveDragSession) => Promise<void>;
  trashCanvasCard: (cardId: string | readonly string[], title: string) => Promise<void>;
  pushToast?: (message: string) => void;
}) {
  const { w, mainRef, canvasRegionRef, unsortedOpen, externalDropCancelRef } = props;
  const dragGhostRef = useRef<HTMLDivElement>(null);
  const cachedDropTargetsRef = useRef<CachedTargetRect[]>([]);
  const cachedTrashTargetsRef = useRef<CachedTargetRect[]>([]);
  const cachedDragBoundsRef = useRef<CachedDragBounds | null>(null);
  const dragSessionRef = useRef<ActiveDragSession | null>(null);
  const overTrashRef = useRef(false);
  const lastDragClientRef = useRef<{ x: number; y: number } | null>(null);
  const autoScrollRafRef = useRef<number | null>(null);
  const trayFeedbackSigRef = useRef("");
  const lastHiddenCardIdRef = useRef<string | null>(null);
  const lastHighlightFrameIdRef = useRef<string | null>(null);
  const cancelActiveDragRef = useRef<(() => void) | null>(null);
  const latestRef = useRef(props);
  latestRef.current = props;

  const [dragPreview, setDragPreview] = useState<DragPreviewState | null>(null);
  const [overTrashZone, setOverTrashZone] = useState(false);
  const [trashDropLabel, setTrashDropLabel] = useState<string | undefined>(undefined);
  const overTrashDismissRef = useRef(false);
  const [trayDragFeedback, setTrayDragFeedback] = useState<TrayDragFeedback | null>(null);

  const commitTrayFeedback = useCallback((next: TrayDragFeedback | null) => {
    const sig = trayFeedbackSig(next);
    if (sig === trayFeedbackSigRef.current) return;
    trayFeedbackSigRef.current = sig;
    setTrayDragFeedback(next);
  }, []);

  const syncGhostPosition = useCallback((clientX: number, clientY: number, source: DragPreviewState["source"], mode?: DragPreviewState["mode"]) => {
    const mRect = cachedDragBoundsRef.current?.mRect;
    if (!dragGhostRef.current || !mRect) return;
    const { ox, oy } = getGhostOffset(source, mode);
    dragGhostRef.current.style.transform = `translate3d(${Math.round(clientX - mRect.left - ox)}px, ${Math.round(clientY - mRect.top - oy)}px, 0)`;
  }, []);

  useLayoutEffect(() => {
    if (!dragPreview || !lastDragClientRef.current) return;
    syncGhostPosition(lastDragClientRef.current.x, lastDragClientRef.current.y, dragPreview.source, dragPreview.mode);
  }, [dragPreview, syncGhostPosition]);

  const captureDropGeometry = useCallback(() => {
    const region = canvasRegionRef.current;
    if (!region) return;
    const { w: curW } = latestRef.current;
    const frames = curW.state.placements.filter((p) => p.boardId === curW.active && Boolean(p.frame));
    const cap = captureRegionDragGeometry(region, mainRef.current, unsortedOpen, frames);
    cachedDropTargetsRef.current = cap.dropTargets;
    cachedTrashTargetsRef.current = cap.trashTargets;
    cachedDragBoundsRef.current = cap.bounds;
  }, [unsortedOpen, canvasRegionRef, mainRef]);

  const beginDragSession = useCallback(
    (
      e: ReactPointerEvent<HTMLElement>,
      session: Omit<ActiveDragSession, "startX" | "startY" | "active">,
    ) => {
      if (e.button !== 0) return;
      if (session.source !== "canvas") e.preventDefault();
      if (dragSessionRef.current) cancelActiveDragRef.current?.();
      if (session.source !== "canvas") {
        captureDropGeometry();
      }
      dragSessionRef.current = {
        ...session,
        startX: e.clientX,
        startY: e.clientY,
        active: false,
      };
    },
    [captureDropGeometry],
  );

  useEffect(() => {
    const view = canvasRegionRef.current?.ownerDocument.defaultView ?? window;
    const stopAutoScroll = () => {
      if (autoScrollRafRef.current !== null) {
        view.cancelAnimationFrame(autoScrollRafRef.current);
        autoScrollRafRef.current = null;
      }
    };

    const clearDropHighlights = () => {
      for (const { el } of cachedDropTargetsRef.current) el.classList.remove("yj-drop-receive");
      if (overTrashRef.current || overTrashDismissRef.current) {
        overTrashRef.current = false;
        overTrashDismissRef.current = false;
        setOverTrashZone(false);
        setTrashDropLabel(undefined);
      }
      if (lastHighlightFrameIdRef.current !== null) {
        lastHighlightFrameIdRef.current = null;
        syncFrameTargetHighlight(canvasRegionRef.current, null);
      }
    };

    const setTrashHover = (next: boolean, isDismiss = false) => {
      if (overTrashRef.current !== next || overTrashDismissRef.current !== isDismiss) {
        overTrashRef.current = next;
        overTrashDismissRef.current = isDismiss;
        setOverTrashZone(next);
        setTrashDropLabel(next && isDismiss ? uiText("松手移出") : undefined);
      }
    };

    const clearCachedDropGeometry = () => {
      cachedDropTargetsRef.current = [];
      cachedTrashTargetsRef.current = [];
      cachedDragBoundsRef.current = null;
      lastDragClientRef.current = null;
    };

    // Chromium media controls / iframes swallow pointerup; while an external or
    // cross-region drag is live, obsidian-host.css drops their hit-testing.
    const setRegionGestureActive = (active: boolean) => {
      const region = canvasRegionRef.current;
      if (!region) return;
      if (active) region.setAttribute("data-yj-gesture-active", "true");
      else region.removeAttribute("data-yj-gesture-active");
    };

    const forceCancelDrag = () => {
      setRegionGestureActive(false);
      stopAutoScroll();
      if (lastHiddenCardIdRef.current !== null) {
        lastHiddenCardIdRef.current = null;
        syncHiddenCanvasDragElements(canvasRegionRef.current, null, latestRef.current.w.relations, false);
      }
      if (!dragSessionRef.current) return;
      dragSessionRef.current = null;
      setDragPreview(null);
      commitTrayFeedback(null);
      clearDropHighlights();
      clearCachedDropGeometry();
    };
    cancelActiveDragRef.current = forceCancelDrag;

    const onKeyDownCancelDrag = (e: KeyboardEvent) => {
      if (e.key === "Escape" && dragSessionRef.current) forceCancelDrag();
    };

    const tickAutoScroll = () => {
      autoScrollRafRef.current = null;
      const ds = dragSessionRef.current;
      const client = lastDragClientRef.current;
      const bounds = cachedDragBoundsRef.current;
      if (!ds?.active || !client || !bounds?.trayRect || !bounds.listEl) return;
      if (!isRectHit(bounds.trayRect, client.x, client.y)) return;
      if (!stepListAutoScroll(bounds.listEl, client.y, bounds.listRect)) return;

      const fb = computeAutoScrollFeedback(ds, bounds, client.y);
      if (fb) commitTrayFeedback(fb);
      autoScrollRafRef.current = view.requestAnimationFrame(tickAutoScroll);
    };

    const ensureAutoScroll = (clientY: number) => {
      const listEl = cachedDragBoundsRef.current?.listEl;
      if (!listEl || listEl.scrollHeight <= listEl.clientHeight + 2) {
        stopAutoScroll();
        return;
      }
      const rect = cachedDragBoundsRef.current?.listRect ?? listEl.getBoundingClientRect();
      const nearEdge =
        clientY >= rect.top &&
        clientY <= rect.bottom &&
        (clientY - rect.top < 36 || rect.bottom - clientY < 36);
      if (nearEdge && autoScrollRafRef.current === null) {
        autoScrollRafRef.current = view.requestAnimationFrame(tickAutoScroll);
      } else if (!nearEdge) {
        stopAutoScroll();
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      const ds = dragSessionRef.current;
      if (!ds) return;
      if (ds.active && e.buttons === 0) {
        forceCancelDrag();
        return;
      }
      if (!ds.active && Math.hypot(e.clientX - ds.startX, e.clientY - ds.startY) < 6) {
        return;
      }
      const { w: curW } = latestRef.current;
      lastDragClientRef.current = { x: e.clientX, y: e.clientY };
      if (!ds.active && ds.source === "canvas") captureDropGeometry();
      if (!ds.active) setRegionGestureActive(true);
      ds.active = true;

      if (ds.source === "canvas") {
        const res = computeCanvasCardDragHover(
          ds,
          e.clientX,
          e.clientY,
          cachedTrashTargetsRef.current,
          cachedDropTargetsRef.current,
          cachedDragBoundsRef.current,
        );
        setTrashHover(res.overTrash);
        if (res.shouldAutoScroll) ensureAutoScroll(e.clientY);
        else stopAutoScroll();
        commitTrayFeedback(res.feedback);
        const overOpenTray =
          res.feedback?.mode === "incoming" &&
          !res.feedback.overPill &&
          Boolean(ds.canvasCard && !(ds.canvasCard.isSubBoard && !ds.canvasCard.isMultiSelect));
        if (overOpenTray && ds.canvasCard) {
          const hideIds = ds.canvasCard.selectedIds?.length ? ds.canvasCard.selectedIds : [ds.canvasCard.id];
          const hideKey = hideIds.join(",");
          if (lastHiddenCardIdRef.current !== hideKey) {
            lastHiddenCardIdRef.current = hideKey;
            syncHiddenCanvasDragElements(canvasRegionRef.current, hideIds, curW.relations, true);
          }
          syncGhostPosition(e.clientX, e.clientY, "canvas", "place");
          setDragPreview((prev) =>
            prev?.source === "canvas" && prev.title === ds.title && prev.multiCount === (hideIds.length > 1 ? hideIds.length : undefined)
              ? prev
              : buildCanvasDragPreview(ds),
          );
        } else {
          if (lastHiddenCardIdRef.current !== null) {
            lastHiddenCardIdRef.current = null;
            syncHiddenCanvasDragElements(canvasRegionRef.current, null, curW.relations, false);
          }
          setDragPreview((prev) => (prev?.source === "canvas" ? null : prev));
        }
        return;
      }

      const hover = resolvePaletteOrUnsortedDragHover({
        ds, clientX: e.clientX, clientY: e.clientY, bounds: cachedDragBoundsRef.current,
        trashTargets: cachedTrashTargetsRef.current, placements: curW.state.placements,
        activeBoardId: curW.active, view: curW.view, computeFlowPoint: computeFlowDropPoint,
      });
      setTrashHover(ds.source === "unsorted" && hover.overTrash, ds.source === "unsorted" && hover.overTrash);
      if (hover.highlightFrameId !== lastHighlightFrameIdRef.current) {
        lastHighlightFrameIdRef.current = hover.highlightFrameId;
        syncFrameTargetHighlight(canvasRegionRef.current, hover.highlightFrameId);
      }
      if (hover.shouldAutoScroll) ensureAutoScroll(e.clientY);
      else stopAutoScroll();
      if (hover.trayFeedback) commitTrayFeedback(hover.trayFeedback);
      syncGhostPosition(e.clientX, e.clientY, ds.source, hover.mode);
      setDragPreview((prev) =>
        prev &&
        prev.source === ds.source &&
        prev.mode === hover.mode &&
        prev.overUnsorted === !hover.overCanvas &&
        prev.targetFrameLabel === hover.targetFrameLabel
          ? prev
          : {
              source: ds.source,
              title: ds.title,
              excerpt: ds.excerpt,
              barKind: ds.barKind,
              overUnsorted: !hover.overCanvas,
              mode: hover.mode,
              targetFrameLabel: hover.targetFrameLabel,
              unsortedVm: ds.unsortedVm,
              unsortedEntryPath: ds.unsortedEntryPath,
              unsortedAiItem: ds.unsortedAiItem,
            },
      );
    };

    const onPointerUp = (e: PointerEvent) => {
      const cur = latestRef.current;
      setRegionGestureActive(false);
      stopAutoScroll();
      if (lastHiddenCardIdRef.current !== null) {
        lastHiddenCardIdRef.current = null;
        syncHiddenCanvasDragElements(canvasRegionRef.current, null, cur.w.relations, false);
      }
      const ds = dragSessionRef.current;
      if (!ds) return;
      dragSessionRef.current = null;
      setDragPreview(null);
      commitTrayFeedback(null);
      clearDropHighlights();

      const regionEl = canvasRegionRef.current;
      if (!ds.active || !regionEl) {
        const clickKind = !ds.active && ds.source === "palette" ? ds.paletteKind : undefined;
        clearCachedDropGeometry();
        if (clickKind) cur.runCreateTool(clickKind);
        return;
      }

      if (ds.source === "canvas" && ds.canvasCard) {
        const dropRes = resolveCanvasCardDropAction(
          e.clientX,
          e.clientY,
          regionEl,
          cachedTrashTargetsRef.current,
          cachedDropTargetsRef.current,
          cachedDragBoundsRef.current,
        );
        clearCachedDropGeometry();
        if (dropRes.action === "trash") {
          if (externalDropCancelRef) externalDropCancelRef.current = true;
          const targetIds = ds.canvasCard.selectedIds?.length ? ds.canvasCard.selectedIds : [ds.canvasCard.id];
          void cur.trashCanvasCard(targetIds, ds.canvasCard.title);
          return;
        }
        if (dropRes.action === "unsorted") {
          if (externalDropCancelRef) externalDropCancelRef.current = true;
          const targetIds = ds.canvasCard.selectedIds?.length
            ? ds.canvasCard.selectedIds
            : [ds.canvasCard.id];
          void cur.stashCanvasCardsToUnsorted(targetIds, dropRes.insertSlot);
        }
        return;
      }

      const action = resolvePaletteOrUnsortedDropAction({
        ds,
        clientX: e.clientX,
        clientY: e.clientY,
        regionEl,
        unsortedOpen: cur.unsortedOpen,
        bounds: cachedDragBoundsRef.current,
        trashTargets: cachedTrashTargetsRef.current,
        view: cur.w.view,
        computeFlowPoint: computeFlowDropPoint,
      });
      clearCachedDropGeometry();
      if (action.type === "trash") {
        if (externalDropCancelRef) externalDropCancelRef.current = true;
        void cur.dismissUnsortedItem?.(ds);
      } else if (action.type === "reorder") {
        cur.reorderUnsortedItems?.(action.group, action.draggedId, action.insertSlot);
      } else if (action.type === "place") {
        if (ds.source === "palette" && ds.paletteKind) {
          cur.runCreateTool(ds.paletteKind, action.x, action.y, e.clientX, e.clientY);
        } else if (ds.source === "unsorted" && ds.unsortedEntry) {
          void cur.placeUnsortedEntry(ds.unsortedEntry, action.x, action.y);
        } else if (ds.source === "unsorted" && ds.unsortedAiItem) {
          void cur.placeAiOutputFile?.(ds.unsortedAiItem.path, action.x, action.y);
        }
      }
    };

    view.addEventListener("pointermove", onPointerMove);
    view.addEventListener("pointerup", onPointerUp, true);
    view.addEventListener("pointercancel", forceCancelDrag);
    view.addEventListener("blur", forceCancelDrag);
    view.addEventListener("keydown", onKeyDownCancelDrag, true);
    return () => {
      cancelActiveDragRef.current = null;
      setRegionGestureActive(false);
      stopAutoScroll();
      if (lastHiddenCardIdRef.current !== null) {
        lastHiddenCardIdRef.current = null;
        syncHiddenCanvasDragElements(canvasRegionRef.current, null, latestRef.current.w.relations, false);
      }
      if (lastHighlightFrameIdRef.current !== null) {
        lastHighlightFrameIdRef.current = null;
        syncFrameTargetHighlight(canvasRegionRef.current, null);
      }
      view.removeEventListener("pointermove", onPointerMove);
      view.removeEventListener("pointerup", onPointerUp, true);
      view.removeEventListener("pointercancel", forceCancelDrag);
      view.removeEventListener("blur", forceCancelDrag);
      view.removeEventListener("keydown", onKeyDownCancelDrag, true);
      dragSessionRef.current = null;
      setDragPreview(null);
      clearCachedDropGeometry();
    };
  }, [canvasRegionRef, externalDropCancelRef, commitTrayFeedback, syncGhostPosition]);

  const handleCanvasRegionPointerDownCapture = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (e.button !== 0 || e.altKey || w.screen !== "canvas" || !w.writable) return;
      const target = e.target;
      const view = e.currentTarget.ownerDocument.defaultView ?? window;
      if (!(target instanceof view.Element)) return;
      if (
        target.closest(
          'button,input,textarea,select,a,[contenteditable="true"],.nodrag,.react-flow__handle,.react-flow__resize-control,.yj-unsorted-tray,.yj-unsorted-trigger-fixed,.yj-a3-island,.yj-spine-wrap,.yj-spine-unfold,.yj-a3-palette,.yj-library-pop,.yj-live-picker,[data-yj-popover],.yj-trash-pill,.yj-trash-drawer,.yj-a3-nav,.popover',
        )
      ) {
        return;
      }
      const nodeEl = target.closest<HTMLElement>(".react-flow__node");
      const cardId = nodeEl?.dataset.id;
      if (!cardId) return;
      const card = w.cards.find((c) => c.id === cardId && !c.frame);
      if (!card) return;

      if (dragSessionRef.current) cancelActiveDragRef.current?.();
      const title = card.link?.displayTitle || card.title || uiText("画布卡片");
      dragSessionRef.current = {
        source: "canvas",
        startX: e.clientX,
        startY: e.clientY,
        active: false,
        title,
        excerpt: "",
        barKind: card.kind === "link" ? "link" : "note",
        unsortedVm: buildCanvasCardDragVm(card),
        canvasCard: {
          id: card.id,
          sourceId: card.sourceId,
          title,
          cardKind: card.kind,
          isSubBoard: Boolean(card.subBoardId),
          isLiveFrame: card.kind === "live-frame",
          isMultiSelect: w.selected.length > 1 && w.selected.includes(card.id),
          selectedIds:
            w.selected.length > 1 && w.selected.includes(card.id)
              ? [...w.selected]
              : [card.id],
        },
      };
    },
    [w, captureDropGeometry],
  );

  return { dragGhostRef, dragPreview, overTrashZone, trashDropLabel, trayDragFeedback, beginDragSession, handleCanvasRegionPointerDownCapture };
}
