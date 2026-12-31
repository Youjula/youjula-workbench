import { tr, getUiLanguage, subscribeUiLanguage } from "../../shared/index.ts";
import { memo, useSyncExternalStore } from "react";
import { Check, ListTodo, StickyNote } from "lucide-react";
import type { ProposedCardDraft } from "./console-export.ts";
import { ConsoleMarkdown } from "./ConsoleMarkdown.tsx";

export const ConsoleProposalPreview = memo(function ConsoleProposalPreview({
  prose,
  proposals,
  writable,
  exporting,
  placedCardIdByTitle,
  onPulsePlacement,
  onExportSingle,
}: {
  prose: string;
  proposals: ProposedCardDraft[];
  writable: boolean;
  exporting: boolean;
  placedCardIdByTitle?: ReadonlyMap<string, string>;
  onPulsePlacement?: (placementId: string) => void;
  onExportSingle: (proposal: ProposedCardDraft) => void;
}) {
  useSyncExternalStore(subscribeUiLanguage, getUiLanguage, getUiLanguage);
  return (
    <div className="yj-cn-proposal-wrap">
      {prose && (
        <div className="yj-cn-prose-body">
          <ConsoleMarkdown text={prose} />
        </div>
      )}
      <div className="yj-cn-proposal-stack" role="list" aria-label={tr("AI 卡片提案预览", "AI card suggestions")}>
        {proposals.map((item, idx) => {
          const isChecklist = item.kind === "checklist";
          const placedId = placedCardIdByTitle?.get(item.title.trim()) ?? null;
          return (
            <div
              key={`${item.kind}-${idx}-${item.title}`}
              role="listitem"
              className="yj-cn-proposal-card"
            >
              <div className="yj-cn-proposal-head">
                <div className="yj-cn-proposal-title-wrap">
                  {isChecklist ? (
                    <ListTodo size={13} strokeWidth={1.85} />
                  ) : (
                    <StickyNote size={13} strokeWidth={1.85} />
                  )}
                  <strong className="yj-cn-proposal-title">{item.title}</strong>
                  <span className="yj-cn-proposal-kind">
                    {isChecklist ? tr("待办", "Tasks") : tr("便签", "Note")}
                  </span>
                </div>
                {placedId ? (
                  <button
                    type="button"
                    className="yj-btn-xs yj-cn-proposal-apply is-placed"
                    onClick={() => onPulsePlacement?.(placedId)}
                    title={tr("该卡片已在画布上，点击定位高亮", "Already on the board. Go to this card.")}
                  >
                    <Check size={11} strokeWidth={2.2} />
                    <span>{tr("已放画布", "Added")}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    className="yj-btn-xs yj-cn-proposal-apply"
                    disabled={!writable || exporting}
                    onClick={() => onExportSingle(item)}
                    title={isChecklist ? tr("将此提案建为画布待办卡", "Add this proposal as a checklist") : tr("将此提案放到画布", "Add this proposal to the canvas")}
                  >
                    <span>{isChecklist ? tr("建为待办", "Add as tasks") : tr("放到画布", "Add to canvas")}</span>
                  </button>
                )}
              </div>
              <div className="yj-cn-proposal-body">
                <ConsoleMarkdown text={item.body} />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
});
