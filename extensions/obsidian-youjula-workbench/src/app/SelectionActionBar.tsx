import { onHostWindowChange, uiText } from "../shared/index.ts";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  BoxSelect,
  Check,
  CopyPlus,
  Equal,
  FolderKanban,
  Inbox,
  MessageSquare,
  Send,
  Sparkles,
  Trash2,
} from "lucide-react";
import {
  buildSubboardPackAction,
  clearCanvasAgentBundlePreview,
  computeEqualHeightMediaPlacements,
  getMediaAspect,
  isViewportHost,
  previewCanvasAgentBundle,
  useWorkspace,
} from "../core/index.ts";
import { copyCardsForAgent } from "../modules/canvas/index.ts";
import { subscribeHostResize } from "../shared/index.ts";

interface RectBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export function SelectionActionBar({
  onStageToConsole,
  onRequestInlineAi,
}: {
  onStageToConsole: (placementIds: string[]) => void;
  onRequestInlineAi: (placementIds: string[]) => void;
}) {
  const w = useWorkspace();
  const barRef = useRef<HTMLDivElement>(null);
  const cancelCopyTimer = useRef<(() => void) | null>(null);
  const [copiedAgent, setCopiedAgent] = useState(false);
  const selectedIdsRef = useRef<string[]>([]);
  const selectedCardsRef = useRef<typeof w.cards>([]);
  const viewRef = useRef(w.view);

  useEffect(() => {
    return () => {
      cancelCopyTimer.current?.();
      clearCanvasAgentBundlePreview(barRef.current);
    };
  }, []);

  const activeCanvas = w.screen === "canvas" && w.selected.length >= 2;
  const selectedSet = activeCanvas ? new Set(w.selected) : null;
  const selectedCards = selectedSet
    ? w.cards.filter((c) => selectedSet.has(c.id))
    : [];
  selectedIdsRef.current = activeCanvas ? w.selected : [];
  selectedCardsRef.current = selectedCards;
  viewRef.current = w.view;

  const selectedKey = activeCanvas ? w.selected.join(",") : "";
  const cardsGeomKey = activeCanvas
    ? selectedCards.map((c) => `${c.id}:${c.x},${c.y},${c.w},${c.h}`).join(";")
    : "";

  useLayoutEffect(() => {
    const barEl = barRef.current;
    if (!activeCanvas || !barEl) return;
    const rootEl = barEl.closest<HTMLElement>(".youjula-workbench-root");
    const canvasEl = rootEl?.querySelector<HTMLElement>(".canvas-region");
    if (!rootEl || !canvasEl) return;

    const place = () => {
      const rootRect = rootEl.getBoundingClientRect();
      const canvasRect = canvasEl.getBoundingClientRect();
      if (canvasRect.width <= 0 || canvasRect.height <= 0) return;

      let selRect: RectBox | null = null;
      const selBoxEl = canvasEl.querySelector<HTMLElement>(
        ".react-flow__nodesselection-rect",
      );
      if (selBoxEl) {
        const r = selBoxEl.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) {
          selRect = {
            left: r.left,
            top: r.top,
            right: r.right,
            bottom: r.bottom,
          };
        }
      }

      if (!selRect && selectedIdsRef.current.length > 0) {
        let minL = Infinity;
        let minT = Infinity;
        let maxR = -Infinity;
        let maxB = -Infinity;
        for (const id of selectedIdsRef.current) {
          const nodeEl = canvasEl.querySelector<HTMLElement>(
            `[data-testid="rf__node-${CSS.escape(id)}"]`,
          );
          if (!nodeEl) continue;
          const nr = nodeEl.getBoundingClientRect();
          if (nr.width <= 0 || nr.height <= 0) continue;
          minL = Math.min(minL, nr.left);
          minT = Math.min(minT, nr.top);
          maxR = Math.max(maxR, nr.right);
          maxB = Math.max(maxB, nr.bottom);
        }
        if (Number.isFinite(minL)) {
          selRect = { left: minL, top: minT, right: maxR, bottom: maxB };
        }
      }

      if (!selRect && selectedCardsRef.current.length > 0) {
        const { x: vx, y: vy, zoom } = viewRef.current;
        const safeZoom = zoom > 0 ? zoom : 1;
        let minL = Infinity;
        let minT = Infinity;
        let maxR = -Infinity;
        let maxB = -Infinity;
        for (const c of selectedCardsRef.current) {
          minL = Math.min(minL, canvasRect.left + vx + c.x * safeZoom);
          minT = Math.min(minT, canvasRect.top + vy + c.y * safeZoom);
          maxR = Math.max(maxR, canvasRect.left + vx + (c.x + c.w) * safeZoom);
          maxB = Math.max(maxB, canvasRect.top + vy + (c.y + c.h) * safeZoom);
        }
        if (Number.isFinite(minL)) {
          selRect = { left: minL, top: minT, right: maxR, bottom: maxB };
        }
      }

      if (!selRect) {
        if (!barEl.dataset.offscreen) barEl.dataset.offscreen = "true";
        return;
      }

      const offscreen =
        selRect.right < canvasRect.left + 8 ||
        selRect.left > canvasRect.right - 8 ||
        selRect.bottom < canvasRect.top + 8 ||
        selRect.top > canvasRect.bottom - 8;
      if (offscreen) {
        if (!barEl.dataset.offscreen) barEl.dataset.offscreen = "true";
        return;
      }

      const barW = barEl.offsetWidth || 360;
      const barH = barEl.offsetHeight || 38;
      const rawLeft = (selRect.left + selRect.right) / 2 - barW / 2;
      const minLeft = canvasRect.left + 12;
      const maxLeft = Math.max(minLeft, canvasRect.right - barW - 12);
      const left = Math.max(minLeft, Math.min(rawLeft, maxLeft));

      const preferredTop = selRect.top - barH - 26;
      const minTop = canvasRect.top + 64;
      const maxTop = Math.max(minTop, canvasRect.bottom - barH - 72);
      const top = Math.max(minTop, Math.min(preferredTop, maxTop));

      if (barEl.dataset.offscreen) delete barEl.dataset.offscreen;
      barEl.style.transform = `translate3d(${Math.round(left - rootRect.left)}px, ${Math.round(top - rootRect.top)}px, 0)`;
    };

    let owner: Window = canvasEl.ownerDocument.defaultView ?? window;
    let rafId = 0;
    const schedulePlace = () => {
      if (rafId) return;
      rafId = owner.requestAnimationFrame(() => {
        rafId = 0;
        place();
      });
    };

    place();
    const unsubViewport = isViewportHost(w)
      ? w.subscribeViewport(schedulePlace)
      : undefined;
    const unsubResize = subscribeHostResize(schedulePlace);
    const resizeObs =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(schedulePlace) : null;
    resizeObs?.observe(barEl);
    resizeObs?.observe(canvasEl);

    let observedSelWrap: HTMLElement | null = null;
    let observedSelBox: HTMLElement | null = null;
    const selBoxObs =
      typeof MutationObserver !== "undefined" ? new MutationObserver(schedulePlace) : null;
    const syncSelBoxObserver = () => {
      if (!selBoxObs) return;
      const nextWrap = canvasEl.querySelector<HTMLElement>(".react-flow__nodesselection");
      const nextBox = canvasEl.querySelector<HTMLElement>(".react-flow__nodesselection-rect");
      if (nextWrap === observedSelWrap && nextBox === observedSelBox) return;
      selBoxObs.disconnect();
      observedSelWrap = nextWrap;
      observedSelBox = nextBox;
      if (nextWrap) {
        selBoxObs.observe(nextWrap, { attributes: true, attributeFilter: ["style", "class"] });
      }
      if (nextBox) {
        selBoxObs.observe(nextBox, { attributes: true, attributeFilter: ["style", "class"] });
      }
    };
    syncSelBoxObserver();

    const mountObs =
      typeof MutationObserver !== "undefined"
        ? new MutationObserver(() => {
            syncSelBoxObserver();
            schedulePlace();
          })
        : null;
    const mountTarget =
      canvasEl.querySelector(".react-flow__pane") ??
      canvasEl.querySelector(".react-flow__renderer") ??
      canvasEl;
    mountObs?.observe(mountTarget, { childList: true });
    owner.addEventListener("resize", schedulePlace);
    const unsubscribeMigration = onHostWindowChange(canvasEl, (next) => {
      if (rafId) owner.cancelAnimationFrame(rafId);
      rafId = 0;
      owner.removeEventListener("resize", schedulePlace);
      owner = next;
      owner.addEventListener("resize", schedulePlace);
      schedulePlace();
    });

    return () => {
      unsubscribeMigration?.();
      if (rafId) owner.cancelAnimationFrame(rafId);
      unsubViewport?.();
      unsubResize();
      resizeObs?.disconnect();
      selBoxObs?.disconnect();
      mountObs?.disconnect();
      owner.removeEventListener("resize", schedulePlace);
    };
  }, [activeCanvas, w, selectedKey, cardsGeomKey]);

  if (!activeCanvas) return null;
  const hasFrame = selectedCards.some((c) => c.frame);
  const allSubBoards =
    selectedCards.length > 0 &&
    selectedCards.every((c) => Boolean(c.subBoardId));
  const freeMediaCards = selectedCards.filter(
    (c) => !c.frameId && (c.kind === "image" || c.kind === "video"),
  );
  const stageableIds = selectedCards
    .filter((c) => !c.frame && !c.subBoardId)
    .map((c) => c.id);
  const packPreview = buildSubboardPackAction({
    snapshot: w.state,
    parentBoardId: w.active,
    selectedIds: w.selected,
    newSubBoardId: "preview-sb",
    portalPlacementId: "preview-pl",
  });
  return (
    <div
      ref={barRef}
      className="youjula-multi-toolbar glass nodrag nopan"
      role="toolbar"
      aria-label={uiText("多选操作")}
    >
      <span>{uiText("已选")} {w.selected.length} {uiText("项")}</span>
      {stageableIds.length > 0 && (
        <>
          <button
            type="button"
            data-yj-action="ai"
            onClick={() => onRequestInlineAi(stageableIds)}
          >
            <Sparkles size={14} /> {uiText("让 AI 联合处理")}
          </button>
          <button
            type="button"
            onPointerEnter={(e) => {
              const targetIds = selectedCards
                .filter((c) => !c.frame && !c.subBoardId)
                .map((c) => c.id);
              previewCanvasAgentBundle(
                targetIds,
                w.cards,
                w.relations,
                e.currentTarget,
              );
            }}
            onPointerLeave={(e) => clearCanvasAgentBundlePreview(e.currentTarget)}
            onBlur={(e) => clearCanvasAgentBundlePreview(e.currentTarget)}
            onClick={(e) => {
              clearCanvasAgentBundlePreview(e.currentTarget);
              const targetIds = selectedCards
                .filter((c) => !c.frame && !c.subBoardId)
                .map((c) => c.id);
              void copyCardsForAgent(
                w,
                targetIds,
                (msg) => w.fail(Error(msg)),
                barRef.current,
              ).then((ok) => {
                if (!ok) return;
                const owner = barRef.current?.ownerDocument.defaultView;
                if (!owner) return;
                setCopiedAgent(true);
                cancelCopyTimer.current?.();
                const timer = owner.setTimeout(() => {
                  cancelCopyTimer.current = null;
                  setCopiedAgent(false);
                }, 1600);
                cancelCopyTimer.current = () => owner.clearTimeout(timer);
              });
            }}
          >
            {copiedAgent ? <Check size={14} /> : <Send size={14} />}
            {copiedAgent ? uiText("已复制") : uiText("交给外部 AI")}
          </button>
          <button
            type="button"
            data-yj-action="quote"
            onClick={() => onStageToConsole(stageableIds)}
          >
            <MessageSquare size={14} /> {uiText("去侧栏聊")}
          </button>
        </>
      )}
      {freeMediaCards.length >= 2 && (
        <button
          type="button"
          disabled={!w.writable || w.busy}
          title={uiText("将所选图片与视频等比对齐到相同高度（不裁切）")}
          onClick={() => {
            const mediaIdSet = new Set(freeMediaCards.map((c) => c.id));
            const aspectById = new Map<string, { w: number; h: number }>();
            for (const c of freeMediaCards) {
              const a = getMediaAspect(c);
              if (a) aspectById.set(c.id, a);
            }
            const boardPlacements = w.gesturePlacements.filter((pl) => pl.boardId === w.active);
            const targetPlacements = boardPlacements.filter((pl) => mediaIdSet.has(pl.id));
            const aligned = computeEqualHeightMediaPlacements(targetPlacements, aspectById);
            const byId = new Map(aligned.map((pl) => [pl.id, pl]));
            void w.layoutGesture(boardPlacements.map((pl) => byId.get(pl.id) ?? pl));
          }}
        >
          <Equal size={14} /> {uiText("等高对齐")}
        </button>
      )}
      <button
        type="button"
        disabled={!w.writable || w.busy || hasFrame}
        onClick={() => void w.groupSelection()}
      >
        <BoxSelect size={14} /> {uiText("成组 (Ctrl+G)")}
      </button>
      <button
        type="button"
        disabled={!w.writable || w.busy || !packPreview.ok}
        title={
          packPreview.ok
            ? uiText("将所选内容打包进新子画板")
            : packPreview.reason
        }
        onClick={() => {
          const built = buildSubboardPackAction({
            snapshot: w.state,
            parentBoardId: w.active,
            selectedIds: w.selected,
            newSubBoardId: crypto.randomUUID(),
            portalPlacementId: crypto.randomUUID(),
          });
          if (!built.ok) {
            w.fail(built.reason, true);
            return;
          }
          void w.packSubBoard(built.action);
        }}
      >
        <FolderKanban size={14} /> {uiText("打包为子画板")}
      </button>
      <button
        type="button"
        disabled={!w.writable || w.busy || allSubBoards}
        onClick={() => void w.duplicate()}
      >
        <CopyPlus size={14} /> {uiText("创建副本")}
      </button>
      <button
        type="button"
        disabled={!w.writable || w.busy || allSubBoards}
        onClick={() =>
          window.dispatchEvent(
            new CustomEvent("yj:stash-cards", { detail: { cardIds: [...w.selected] } }),
          )
        }
      >
        <Inbox size={14} /> {uiText("收进待整理")}
      </button>
      <button
        type="button"
        disabled={!w.writable || w.busy}
        onClick={() => void w.remove()}
      >
        <Trash2 size={14} /> {uiText("删除摆放")}
      </button>
    </div>
  );
}

export { SelectionActionBar as MultiSelectBar };
