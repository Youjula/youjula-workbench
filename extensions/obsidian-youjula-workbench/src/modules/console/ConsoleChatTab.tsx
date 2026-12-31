import { memo, useSyncExternalStore, useCallback, useState, type RefObject } from "react";
import { AlertTriangle, ChevronRight, Sparkles } from "lucide-react";
import { tr, getUiLanguage, subscribeUiLanguage, type AiProviderKind } from "../../shared/index.ts";
import { providerDisplayName, type AiScopeSnapshot } from "./ai-provider.ts";
import type { AnswerSegment } from "./console-segments.ts";
import type { ProposedCardDraft } from "./console-export.ts";
import type { BoardDiscussionData, DiscussionMessage } from "./discussion-store.ts";
import { SLASH_PROMPTS } from "./console-panel-utils.ts";
import { ConsoleThreadBar } from "./ConsoleThreadBar.tsx";
import { ConsoleMarkdown } from "./ConsoleMarkdown.tsx";
import { ConsoleMessageRow } from "./ConsoleMessageRow.tsx";
import { ConsoleComposerDeck } from "./ConsoleComposerDeck.tsx";

const EMPTY_SEGMENTS: AnswerSegment[] = [];

export const ConsoleChatTab = memo(function ConsoleChatTab({
  boardData,
  activeProvider,
  streaming,
  streamingText,
  reasoningActive = false,
  chatError,
  undoToast,
  onUndoExcerpt,
  chatScrollRef,
  scopeSnapshot,
  primarySelectionTitles,
  pendingImageCount,
  mentionableCards,
  parsedSegmentsByMsg,
  copiedMsgId,
  popover,
  onSetPopover,
  draftInput,
  onChangeDraftInput,
  maxContextChars,
  writable,
  exporting,
  hasActiveCockpit = false,
  placedCardIdByTitle,
  statusIsOffline,
  statusText,
  onOpenSystem,
  onPulsePlacement,
  onClearSelection,
  onSend,
  onCancelStream,
  onToggleSegment,
  onCopyMessage,
  onExportFullNote,
  onExportSingleProposal,
  onExportMergedNote,
  onExportSplitNotes,
  onExportCitation,
  onSendToCockpitDigest,
  onCreateThread,
  onSwitchThread,
  onRenameThread,
  onDeleteThread,
}: {
  boardData: BoardDiscussionData | null;
  activeProvider: AiProviderKind;
  streaming: boolean;
  streamingText: string;
  reasoningActive?: boolean;
  chatError: string;
  undoToast: { message: string } | null;
  onUndoExcerpt: () => void;
  chatScrollRef: RefObject<HTMLDivElement | null>;
  scopeSnapshot: AiScopeSnapshot;
  primarySelectionTitles: string[];
  pendingImageCount: number;
  mentionableCards: Array<{ placementId: string; title: string; kind: string }>;
  parsedSegmentsByMsg: Map<string, AnswerSegment[]>;
  copiedMsgId: string | null;
  popover: "scope" | "slash" | null;
  onSetPopover: (next: "scope" | "slash" | null) => void;
  draftInput: string;
  onChangeDraftInput: (val: string) => void;
  maxContextChars: number;
  writable: boolean;
  exporting: boolean;
  hasActiveCockpit?: boolean;
  placedCardIdByTitle?: ReadonlyMap<string, string>;
  statusIsOffline: boolean;
  statusText: string;
  onOpenSystem: () => void;
  onPulsePlacement: (placementId: string) => void;
  onClearSelection: () => void;
  onSend: (overrideQuestion?: string) => Promise<void>;
  onCancelStream: () => void;
  onToggleSegment: (msgId: string, segIdx: number) => void;
  onCopyMessage: (msg: DiscussionMessage) => Promise<void>;
  onExportFullNote: (msg: DiscussionMessage) => Promise<void>;
  onExportSingleProposal: (msg: DiscussionMessage, proposal: ProposedCardDraft) => Promise<void>;
  onExportMergedNote: (msg: DiscussionMessage) => Promise<void>;
  onExportSplitNotes: (msg: DiscussionMessage) => Promise<void>;
  onExportCitation: (msg: DiscussionMessage) => Promise<void>;
  onSendToCockpitDigest: (msg: DiscussionMessage) => Promise<void>;
  onCreateThread: () => Promise<void>;
  onSwitchThread: (threadId: string) => Promise<void>;
  onRenameThread: (threadId: string, title: string) => Promise<void>;
  onDeleteThread: (threadId: string) => Promise<void>;
}) {
  useSyncExternalStore(subscribeUiLanguage, getUiLanguage, getUiLanguage);
  const activeBrand = providerDisplayName(activeProvider);
  const [splitOpenIds, setSplitOpenIds] = useState<Record<string, boolean>>({});

  const handleToggleSplit = useCallback((msgId: string) => {
    setSplitOpenIds((prev) => ({
      ...prev,
      [msgId]: !prev[msgId],
    }));
  }, []);

  return (
    <div className="yj-cn-stage">
      {boardData && (
        <ConsoleThreadBar
          threads={boardData.threads}
          activeThreadId={boardData.activeThreadId}
          streaming={streaming}
          onSwitchThread={onSwitchThread}
          onCreateThread={onCreateThread}
          onRenameThread={onRenameThread}
          onDeleteThread={onDeleteThread}
        />
      )}

      {undoToast && (
        <div className="yj-inline-toast" role="status">
          <span>{undoToast.message}</span>
          <button type="button" onClick={onUndoExcerpt}>
            {tr("撤销", "Undo")}
          </button>
        </div>
      )}

      <div className="yj-cn-scroll nowheel" ref={chatScrollRef}>
        {chatError && (
          <div className="yj-offline-banner" role="alert">
            <div className="yj-offline-left">
              <AlertTriangle size={14} strokeWidth={1.75} />
              <span>{chatError}</span>
            </div>
            <button type="button" className="yj-btn-xs" onClick={onOpenSystem}>
              {tr("前往设置", "Open settings")}
            </button>
          </div>
        )}

        {(!boardData || boardData.messages.length === 0) && !streaming ? (
          <div className="yj-empty-starter">
            <span className="yj-starter-badge">
              <Sparkles size={17} strokeWidth={1.75} />
            </span>
            <div>
              <div className="yj-starter-title">{tr("准备就绪 · 卡片工作台对话", "Ask about your board")}</div>
              <div className="yj-starter-sub">
                {scopeSnapshot.scopeMode === "selected"
                  ? tr(`当前已聚焦 ${primarySelectionTitles.length} 张画布卡片，可直接提问或点下方快捷操作。`, `Selected cards · ${primarySelectionTitles.length}. Ask a question or try a prompt below.`)
                  : tr(`未单选时自动参阅本画板（${scopeSnapshot.cards.length} 张卡），点选卡片或在输入中用 @ 可聚焦特定卡片。`, `Board context · ${scopeSnapshot.cards.length} ${scopeSnapshot.cards.length === 1 ? "card" : "cards"}. Select a card or type @ to focus on it.`)}
              </div>
            </div>
            <div className="yj-starter-list">
              {SLASH_PROMPTS.map((sp) => (
                <button
                  key={sp.title}
                  type="button"
                  className="yj-starter-btn"
                  onClick={() => void onSend(sp.question)}
                >
                  <span>
                    {sp.title} · {sp.desc}
                  </span>
                  <ChevronRight size={13} strokeWidth={1.75} />
                </button>
              ))}
            </div>
          </div>
        ) : (
          <>
            {(boardData?.messages ?? []).map((m) => (
              <ConsoleMessageRow
                key={m.id}
                msg={m}
                segments={parsedSegmentsByMsg.get(m.id) ?? EMPTY_SEGMENTS}
                splitOpen={Boolean(splitOpenIds[m.id])}
                isCopied={copiedMsgId === m.id}
                activeProvider={activeProvider}
                canDrag={!streaming}
                writable={writable}
                exporting={exporting}
                hasActiveCockpit={hasActiveCockpit}
                placedCardIdByTitle={placedCardIdByTitle}
                onPulsePlacement={onPulsePlacement}
                onToggleSplit={handleToggleSplit}
                onToggleSegment={onToggleSegment}
                onCopyMessage={onCopyMessage}
                onExportFullNote={onExportFullNote}
                onExportSingleProposal={onExportSingleProposal}
                onExportMergedNote={onExportMergedNote}
                onExportSplitNotes={onExportSplitNotes}
                onExportCitation={onExportCitation}
                onSendToCockpitDigest={onSendToCockpitDigest}
              />
            ))}

            {streaming && (
              <article className="yj-cn-ai-card yj-streaming-card">
                <div className="yj-cn-card-head">
                  <div className="yj-cn-brand">
                    <Sparkles size={13} strokeWidth={1.75} />
                    <strong>{activeBrand}</strong>
                    <span className="yj-meta-muted">
                      {streamingText
                        ? tr("正在流式输出...", "Writing…")
                        : reasoningActive
                          ? tr("正在思考推理...", "Thinking…")
                          : scopeSnapshot.scopeMode === "selected"
                            ? tr("正在读取选中上下文...", "Reading selected cards…")
                            : tr("正在读取当前画板上下文...", "Reading the board…")}
                    </span>
                  </div>
                </div>
                {streamingText && (
                  <div className="yj-streaming-body">
                    <ConsoleMarkdown text={streamingText} />
                  </div>
                )}
              </article>
            )}
          </>
        )}
      </div>

      <ConsoleComposerDeck
        activeBrand={activeBrand}
        streaming={streaming}
        scopeSnapshot={scopeSnapshot}
        primarySelectionTitles={primarySelectionTitles}
        pendingImageCount={pendingImageCount}
        mentionableCards={mentionableCards}
        popover={popover}
        onSetPopover={onSetPopover}
        draftInput={draftInput}
        onChangeDraftInput={onChangeDraftInput}
        maxContextChars={maxContextChars}
        statusIsOffline={statusIsOffline}
        statusText={statusText}
        onOpenSystem={onOpenSystem}
        onPulsePlacement={onPulsePlacement}
        onClearSelection={onClearSelection}
        onSend={onSend}
        onCancelStream={onCancelStream}
        onCreateThread={onCreateThread}
      />
    </div>
  );
});
