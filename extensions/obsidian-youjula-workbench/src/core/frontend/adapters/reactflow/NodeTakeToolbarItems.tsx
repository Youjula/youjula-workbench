// yj-patch: uiLanguage:NodeTakeToolbarItems
import { uiText } from "../../../../shared/index.ts";
import { useSyncExternalStore } from "react";
import { RotateCcw, Scissors } from "lucide-react";
import {
  getActiveAiTake,
  getAiTakesVersion,
  getPendingMarkdownSplit,
  markAiTakeActive,
  subscribeAiTakes,
  triggerAiCardShimmer,
} from "../../application/aiTakes";
import { peekCardDraft } from "../../application/context";
import type { Workspace } from "../../application/workspace";
import { computeChecklistHeight } from "../../../shared/domain/checklist";
import type { Card } from "../../../shared/domain/model";

// yj-patch: NodeControls:takeAndSplitToolbar
export function NodeTakeToolbarItems({
  card,
  w,
}: {
  card: Card;
  w: Workspace;
}) {
  useSyncExternalStore(subscribeAiTakes, getAiTakesVersion, getAiTakesVersion);
  if (card.frame || card.versionId) return null;

  const bodySnap = peekCardDraft(w, card);
  const titleSnap = w.peekTitleDraft(card);
  const isDirtyOrPending =
    bodySnap.dirty || titleSnap.dirty || titleSnap.pending || w.nodeState(card).dirty;
  const activeTake = getActiveAiTake(card.sourceId, bodySnap.value, titleSnap.value);
  const pendingSplit = !card.frameId
    ? getPendingMarkdownSplit(card.sourceId, bodySnap.value)
    : null;

  if (!activeTake && !pendingSplit) return null;

  return (
    <>
      {activeTake && (
        <>
          <span className="toolbar-separator" aria-hidden="true" />
          <button
            type="button"
            className="yj-toolbar-take-btn"
            disabled={!w.writable || w.busy || isDirtyOrPending}
            title={
              activeTake.active === "v2"
                ? uiText("无损切回你的原始手稿")
                : uiText("无损切回 AI 改写版")
            }
            onClick={(e) => {
              const root = e.currentTarget.closest(".youjula-workbench-root");
              const nextActive = activeTake.active === "v2" ? "v1" : "v2";
              const nextTitle =
                nextActive === "v2" ? activeTake.v2Title : activeTake.v1Title;
              const nextText =
                nextActive === "v2" ? activeTake.v2Text : activeTake.v1Text;
              void w
                .run(
                  {
                    type: "source.update",
                    id: card.sourceId,
                    title: nextTitle,
                    text: nextText,
                  },
                  undefined,
                  true,
                )
                .then((res) => {
                  if (res?.status === "committed") {
                    markAiTakeActive(card.sourceId, nextActive);
                    triggerAiCardShimmer([card.id], root);
                  }
                });
            }}
          >
            <RotateCcw size={12} strokeWidth={1.9} />
            <span>{activeTake.active === "v2" ? uiText("原稿") : uiText("AI版")}</span>
          </button>
        </>
      )}
      {pendingSplit && (
        <>
          <span className="toolbar-separator" aria-hidden="true" />
          <button
            type="button"
            className="yj-toolbar-take-btn is-split"
            disabled={!w.writable || w.busy || !w.active || isDirtyOrPending}
            title={uiText("将当前多节 Markdown 原地拆分为 {} 张结构化卡片（单步 Ctrl+Z 可撤）", pendingSplit.drafts.length)}
            onClick={(e) => {
              if (!w.active) return;
              const root = e.currentTarget.closest(".youjula-workbench-root");
              const boardId = w.active;
              const colW = 304;
              const gapX = 24;
              const gapY = 22;
              const items = pendingSplit.drafts.map((d, idx) => {
                const col = idx % 2;
                const row = Math.floor(idx / 2);
                const h =
                  d.kind === "checklist" ? computeChecklistHeight(d.body) : 210;
                const sourceId = globalThis.crypto.randomUUID();
                return {
                  id: sourceId,
                  kind: d.kind,
                  title: d.title,
                  text: d.body,
                  placement: {
                    id: globalThis.crypto.randomUUID(),
                    sourceId,
                    boardId,
                    x: Math.round(card.x + col * (colW + gapX)),
                    y: Math.round(card.y + row * (220 + gapY)),
                    w: colW,
                    h,
                  },
                };
              });
              const newIds = items.map((it) => it.placement.id);
              void w
                .run(
                  {
                    type: "cards.create",
                    boardId,
                    items,
                    removePlacements: [card.id],
                  },
                  undefined,
                  true,
                  () => {
                    w.selected = newIds;
                    w.selectedRelations = [];
                  },
                )
                .then((res) => {
                  if (res?.status === "committed") {
                    triggerAiCardShimmer(newIds, root);
                  }
                });
            }}
          >
            <Scissors size={12} strokeWidth={1.9} />
            <span>{uiText("拆为")} {pendingSplit.drafts.length} {uiText("卡")}</span>
          </button>
        </>
      )}
    </>
  );
}
