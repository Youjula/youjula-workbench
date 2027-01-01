import { memo, useSyncExternalStore, useMemo } from "react";
import {
  BookmarkPlus,
  Check,
  Compass,
  Copy,
  GripVertical,
  LayoutGrid,
  Scissors,
  Sparkles,
  StickyNote,
} from "lucide-react";
import { tr, getUiLanguage, subscribeUiLanguage, type AiProviderKind } from "../../shared/index.ts";
import { providerDisplayName } from "./ai-provider.ts";
import type { AnswerSegment } from "./console-segments.ts";
import {
  extractSmartNoteTitle,
  parseProposedCardDraft,
  splitReplyProseAndProposals,
  type ProposedCardDraft,
} from "./console-export.ts";
import type { DiscussionMessage } from "./discussion-store.ts";
import { ConsoleMarkdown } from "./ConsoleMarkdown.tsx";
import { ConsoleProposalPreview } from "./ConsoleProposalPreview.tsx";

export const ConsoleMessageRow = memo(function ConsoleMessageRow({
  msg,
  segments,
  splitOpen,
  isCopied,
  activeProvider,
  canDrag,
  writable,
  exporting,
  hasActiveCockpit,
  placedCardIdByTitle,
  onPulsePlacement,
  onToggleSplit,
  onToggleSegment,
  onCopyMessage,
  onExportFullNote,
  onExportSingleProposal,
  onExportMergedNote,
  onExportSplitNotes,
  onExportCitation,
  onSendToCockpitDigest,
}: {
  msg: DiscussionMessage;
  segments: AnswerSegment[];
  splitOpen: boolean;
  isCopied: boolean;
  activeProvider: AiProviderKind;
  canDrag: boolean;
  writable: boolean;
  exporting: boolean;
  hasActiveCockpit: boolean;
  placedCardIdByTitle?: ReadonlyMap<string, string>;
  onPulsePlacement: (placementId: string) => void;
  onToggleSplit: (msgId: string) => void;
  onToggleSegment: (msgId: string, segIdx: number) => void;
  onCopyMessage: (msg: DiscussionMessage) => Promise<void>;
  onExportFullNote: (msg: DiscussionMessage) => Promise<void>;
  onExportSingleProposal: (msg: DiscussionMessage, proposal: ProposedCardDraft) => Promise<void>;
  onExportMergedNote: (msg: DiscussionMessage) => Promise<void>;
  onExportSplitNotes: (msg: DiscussionMessage) => Promise<void>;
  onExportCitation: (msg: DiscussionMessage) => Promise<void>;
  onSendToCockpitDigest: (msg: DiscussionMessage) => Promise<void>;
}) {
  useSyncExternalStore(subscribeUiLanguage, getUiLanguage, getUiLanguage);
  const parsedProposalView = useMemo(
    () =>
      msg.role === "user"
        ? { prose: "", proposals: [] }
        : splitReplyProseAndProposals(msg.text),
    [msg.role, msg.text, getUiLanguage()],
  );

  if (msg.role === "user") {
    return <div className="yj-cn-user-pill">{msg.text}</div>;
  }
  const proposals = parsedProposalView.proposals;
  const hasStructuredProposals = proposals.length > 0;
  const canSplit = !hasStructuredProposals && segments.length >= 2;
  const isSplitOpen = splitOpen && canSplit;
  const picked = msg.pickedSegments ?? [0];
  const msgBrand = providerDisplayName(msg.provider ?? activeProvider);
  const srcList = msg.sources ?? [];
  const draft = proposals[0] ?? parseProposedCardDraft(msg.text);
  const unplacedProposals = hasStructuredProposals
    ? proposals.filter((p) => !placedCardIdByTitle?.has(p.title.trim()))
    : [];
  const allProposalsPlaced = hasStructuredProposals && unplacedProposals.length === 0;
  const firstPlacedProposalId = hasStructuredProposals
    ? (placedCardIdByTitle?.get(proposals[0].title.trim()) ?? null)
    : null;
  const primaryBtnLabel = allProposalsPlaced
    ? proposals.length >= 2
      ? tr("已全部放画布", "All added")
      : tr("已放画布", "Added")
    : proposals.length >= 2
      ? unplacedProposals.length < proposals.length
        ? (getUiLanguage() === "en" ? `Add remaining (${unplacedProposals.length})` : `放其余 ${unplacedProposals.length} 张`)
        : (getUiLanguage() === "en" ? `Add all (${proposals.length})` : `全部放到画布 (${proposals.length})`)
      : draft?.isProposal
        ? draft.kind === "checklist"
          ? tr("建为待办", "Add as tasks")
          : tr("放到画布", "Add to canvas")
        : tr("贴成便签", "Add as note");
  const primaryBtnTitle = allProposalsPlaced
    ? tr("全部提案卡片已在画布上，点击定位首张卡片", "All cards have been added. Go to the first one.")
    : proposals.length >= 2
      ? tr(`将未落盘的 ${unplacedProposals.length} 张卡片提案放到画布（单步 Ctrl+Z 可撤回）`, "Add remaining cards. Undo together with Ctrl+Z.")
      : draft?.isProposal
        ? draft.kind === "checklist"
          ? tr("将提案建为待办清单卡片到画布", "Add this proposal as a checklist")
          : tr("将卡片提案放到画布（也可直接拖到画布）", "Add or drag this proposal onto the canvas")
        : tr("整段回复贴成可编辑便签卡片（也可直接拖到画布）", "Add or drag the full reply as an editable note");

  return (
    <article
      className="yj-cn-ai-card"
      draggable={canDrag}
      onDragStart={(e) => {
        if (!canDrag) return;
        const payload = JSON.stringify({
          title: draft?.title || extractSmartNoteTitle(msg.text),
          kind: draft?.kind ?? "note",
          text: draft ? draft.body : msg.text,
          sourceTitles: srcList.map((s) => s.title),
        });
        e.dataTransfer.setData("application/x-youjula-chat-note", payload);
        e.dataTransfer.setData("text/plain", draft ? draft.body : msg.text);
        e.dataTransfer.effectAllowed = "copy";
      }}
    >
      <div className="yj-cn-card-head">
        <div className="yj-cn-brand">
          <span
            className="yj-cn-drag-handle"
            title={tr("拖到画布直接贴成便签", "Drag onto the canvas to create a note")}
            aria-hidden="true"
          >
            <GripVertical size={12} strokeWidth={1.75} />
          </span>
          <Sparkles size={13} strokeWidth={1.75} />
          <strong>{msgBrand}</strong>
          <span className="yj-mono yj-meta-muted">
            {msg.model || "default"} · {((msg.latencyMs ?? 0) / 1000).toFixed(1)}s
          </span>
          {msg.interrupted && <span className="yj-interrupted-pill">{tr("已中断", "Interrupted")}</span>}
        </div>
        {srcList.length > 0 && (
          <span className="yj-lock-pill">{srcList.length} {tr("处来源", srcList.length === 1 ? "source" : "sources")}</span>
        )}
      </div>

      {hasStructuredProposals ? (
        <ConsoleProposalPreview
          prose={parsedProposalView.prose}
          proposals={proposals}
          writable={writable}
          exporting={exporting}
          placedCardIdByTitle={placedCardIdByTitle}
          onPulsePlacement={onPulsePlacement}
          onExportSingle={(proposal) => void onExportSingleProposal(msg, proposal)}
        />
      ) : isSplitOpen ? (
        segments.map((seg) => {
          const isPicked = picked.includes(seg.index);
          return (
            <div
              key={seg.index}
              role="button"
              tabIndex={0}
              className={`yj-cn-seg-row ${isPicked ? "picked" : ""}`}
              onClick={() => onToggleSegment(msg.id, seg.index)}
              onKeyDown={(ev) => {
                const view = ev.currentTarget.ownerDocument.defaultView;
                if (view && ev.target instanceof view.Element && ev.target.closest("a")) return;
                if (ev.key === "Enter" || ev.key === " ") {
                  ev.preventDefault();
                  onToggleSegment(msg.id, seg.index);
                }
              }}
            >
              <span className="yj-cn-seg-check" aria-hidden="true">
                {isPicked && <Check size={10} strokeWidth={2.2} />}
              </span>
              <div className="yj-cn-seg-content">
                <div className="yj-cn-seg-label">{seg.label}</div>
                <div className="yj-cn-seg-text">
                  <ConsoleMarkdown text={seg.text} />
                </div>
              </div>
            </div>
          );
        })
      ) : (
        <div className="yj-cn-prose-body">
          <ConsoleMarkdown text={msg.text} />
        </div>
      )}

      <div className="yj-cn-card-foot">
        <div className="yj-cn-sources">
          {srcList.map((src) => (
            <button
              key={src.placementId}
              type="button"
              className="yj-source-pill"
              onClick={() => onPulsePlacement(src.placementId)}
              title={tr("点击定位并高亮画布卡片", "Find and highlight this card")}
            >
              {src.title}
            </button>
          ))}
        </div>
        <div className="yj-cn-foot-actions">
          <button
            type="button"
            className="yj-btn-xs"
            title={tr("复制完整回复", "Copy full reply")}
            aria-label={tr("复制完整回复", "Copy full reply")}
            onClick={() => void onCopyMessage(msg)}
          >
            {isCopied ? (
              <Check size={11} strokeWidth={1.75} />
            ) : (
              <Copy size={11} strokeWidth={1.75} />
            )}
          </button>
          {hasActiveCockpit && (
            <button
              type="button"
              className="yj-btn-xs"
              title={tr("将本条回复送入当前画板的项目控台做逐字校验与态势提炼", "Send this reply to the project dashboard for review and summarization")}
              onClick={() => void onSendToCockpitDigest(msg)}
            >
              <Compass size={11} strokeWidth={1.75} />
              <span>{tr("送入态势", "Review")}</span>
            </button>
          )}
          {canSplit && (
            <button
              type="button"
              className={`yj-btn-xs ${isSplitOpen ? "active" : ""}`}
              title={tr("按段落拆分勾选摘录", "Select paragraphs to excerpt")}
              onClick={() => onToggleSplit(msg.id)}
            >
              <Scissors size={11} strokeWidth={1.75} />
              <span>{isSplitOpen ? tr("收起拆分", "Close") : tr("按段拆分", "Split")}</span>
            </button>
          )}
          {isSplitOpen && (
            <>
              <button
                type="button"
                className="yj-btn-xs"
                title={tr("合并已勾段落为一张便签", "Combine selected paragraphs in one note")}
                disabled={!writable || exporting || picked.length === 0}
                onClick={() => void onExportMergedNote(msg)}
              >
                <span>{tr("摘录", "Excerpt")} ({picked.length})</span>
              </button>
              {picked.length >= 2 && (
                <button
                  type="button"
                  className="yj-btn-xs yj-btn-split"
                  title={tr("拆分为独立的可编辑便签卡片", "Create separate editable notes")}
                  disabled={!writable || exporting}
                  onClick={() => void onExportSplitNotes(msg)}
                >
                  <LayoutGrid size={11} strokeWidth={1.75} />
                  <span>{tr(`拆为 ${picked.length} 张`, `Split into ${picked.length} notes`)}</span>
                </button>
              )}
            </>
          )}
          <button
            type="button"
            className="yj-btn-xs"
            title={tr("存为只读 AI 引用卡", "Save a read-only AI citation card")}
            disabled={!writable || exporting || picked.length === 0}
            onClick={() => void onExportCitation(msg)}
          >
            <BookmarkPlus size={11} strokeWidth={1.75} />
            <span>{tr("引用卡", "Cite")}</span>
          </button>
          <button
            type="button"
            className={allProposalsPlaced ? "yj-btn-xs yj-cn-proposal-apply is-placed" : "yj-btn-send yj-btn-excerpt"}
            title={primaryBtnTitle}
            disabled={!allProposalsPlaced && (!writable || exporting)}
            onClick={() => {
              if (allProposalsPlaced) {
                if (firstPlacedProposalId) onPulsePlacement(firstPlacedProposalId);
                return;
              }
              void onExportFullNote(msg);
            }}
          >
            {allProposalsPlaced ? (
              <Check size={11} strokeWidth={2.2} />
            ) : (
              <StickyNote size={11} strokeWidth={1.75} />
            )}
            <span>{primaryBtnLabel}</span>
          </button>
        </div>
      </div>
    </article>
  );
});
