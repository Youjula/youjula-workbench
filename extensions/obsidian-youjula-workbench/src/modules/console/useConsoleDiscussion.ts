import { useConsoleFrame } from "./useConsoleTimers.ts";
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { useWorkspace, type Panel } from "../../core/index.ts";
import { tr, getUiLanguage, type AiConsoleSettings } from "../../shared/index.ts";
import {
  buildAiScopeSnapshot,
  providerDisplayName,
  type AiProbeResult,
  type AiProviderService,
} from "./ai-provider.ts";
import { parseAnswerSegments } from "./console-segments.ts";
import type { StageRequest } from "./console-context.tsx";
import {
  deriveThreadTitle,
  projectBoardDiscussion,
  type BoardDiscussionData,
  type DiscussionMessage,
  type DiscussionSourceRef,
  type DiscussionStore,
} from "./discussion-store.ts";
import {
  activeConfiguredModelName,
  hydrateAllContextTextCards,
  hydrateContextCardImages,
  overlayLiveCardDrafts,
  resolveThreadContextCards,
  supportsVisionInput,
} from "./console-panel-utils.ts";
import type { ProposedCardDraft } from "./console-export.ts";
import { useConsoleExport } from "./useConsoleExport.ts";
import { useConsoleScopeState } from "./useConsoleScopeState.ts";
import { useConsoleThreadActions } from "./useConsoleThreadActions.ts";

export function useConsoleDiscussion({
  aiSettings, aiService, discussionStore, stageRequest, panel, panelRef,
  panelCollapsed = false, onConsumeStageRequest, onOpenChatTab, onSetProbeResult,
}: {
  aiSettings: AiConsoleSettings; aiService: AiProviderService; discussionStore: DiscussionStore;
  stageRequest: StageRequest; panel: Panel; panelRef?: RefObject<HTMLElement | null>;
  panelCollapsed?: boolean; onConsumeStageRequest: (nonce: number) => void;
  onOpenChatTab: () => void; onSetProbeResult: (res: AiProbeResult) => void;
}) {
  const w = useWorkspace();
  const [boardData, setBoardData] = useState<BoardDiscussionData | null>(null);
  const [draftInput, setDraftInput] = useState("");
  const [popover, setPopover] = useState<"scope" | "slash" | null>(null);
  const [streaming, setStreaming] = useState(false);
  const [streamingText, setStreamingText] = useState("");
  const [reasoningActive, setReasoningActive] = useState(false);
  const [chatError, setChatError] = useState("");
  const [unpinnedThreadId, setUnpinnedThreadId] = useState<string | null>(null);
  const unpinnedRef = useRef<string | null>(null);
  unpinnedRef.current = unpinnedThreadId;
  const abortRef = useRef<AbortController | null>(null);
  const chatScrollRef = useRef<HTMLDivElement>(null);
  const streamSeqRef = useRef(0);
  const activeStreamSeqRef = useRef(0);
  const streamingTextRef = useRef("");
  const anchor = panelRef ?? chatScrollRef;
  const { schedule: renderReply, cancel: cancelStreamRaf } = useConsoleFrame(anchor);
  const { schedule: scrollChat } = useConsoleFrame(chatScrollRef);

  const activeBoardId = w.active || "global";
  const activeBoardIdRef = useRef(activeBoardId);
  activeBoardIdRef.current = activeBoardId;

  const boardDataRef = useRef(boardData);
  boardDataRef.current = boardData;
  const draftInputRef = useRef(draftInput);
  draftInputRef.current = draftInput;
  const streamingRef = useRef(streaming);
  streamingRef.current = streaming;
  const aiSettingsRef = useRef(aiSettings);
  aiSettingsRef.current = aiSettings;

  const exporter = useConsoleExport({
    anchor,
    aiSettings,
    activeThreadId: boardData?.activeThreadId,
    onSetChatError: setChatError,
  });
  const exporterRef = useRef(exporter);
  exporterRef.current = exporter;

  useEffect(() => {
    let alive = true;
    streamSeqRef.current++;
    activeStreamSeqRef.current = 0;
    abortRef.current?.abort();
    abortRef.current = null;
    cancelStreamRaf();
    streamingTextRef.current = "";
    setStreaming(false);
    setStreamingText("");
    setReasoningActive(false);
    setChatError("");
    setPopover(null);
    void discussionStore.loadBoard(activeBoardId).then((loaded) => {
      if (alive) {
        boardDataRef.current = loaded;
        setBoardData(loaded);
      }
    }).catch(() => {
      if (alive) setChatError(tr("读取对话失败，请检查笔记库。", "Couldn’t load this chat. Check your vault."));
    });
    return () => {
      alive = false;
      streamSeqRef.current++;
      activeStreamSeqRef.current = 0;
      abortRef.current?.abort();
      cancelStreamRaf();
    };
  }, [activeBoardId, discussionStore, cancelStreamRaf]);

  const {
    resolvedScope, scopeSnapshot, mentionableCards, pendingImageCount, parsedSegmentsByMsg,
  } = useConsoleScopeState({
    w, activeBoardId, boardData, setBoardData, boardDataRef, draftInput, streaming,
    panelCollapsed, unpinnedThreadId, aiSettings, discussionStore, stageRequest,
    panel, panelRef, onConsumeStageRequest, onOpenChatTab,
  });

  const {
    copiedMsgId, handleCreateThread, handleSwitchThread, handleRenameThread,
    handleDeleteThread, handleToggleSegment, handleCopyMessage,
  } = useConsoleThreadActions({
    anchor, activeBoardIdRef, activeBoardId, discussionStore, boardDataRef, streamingRef,
    setBoardData, setChatError, setPopover, setUnpinnedThreadId,
  });

  const handleClearCanvasSelection = useCallback(() => {
    setUnpinnedThreadId(boardDataRef.current?.activeThreadId ?? null);
    w.selected = [];
    w.selectedRelations = [];
    w.notify();
  }, [w]);

  const scrollChatBottom = useCallback(() => {
    scrollChat(() => {
      if (chatScrollRef.current) {
        chatScrollRef.current.scrollTop = chatScrollRef.current.scrollHeight;
      }
    });
  }, [scrollChat]);

  const handleSend = useCallback(
    async (overrideQuestion?: string) => {
      if (streamingRef.current) return;
      const q = (overrideQuestion ?? draftInputRef.current).trim();
      if (!q) return;

      const currentAiSettings = aiSettingsRef.current;
      let currentBoard = boardDataRef.current;
      if (!currentBoard || currentBoard.boardId !== activeBoardId) {
        try {
          currentBoard = await discussionStore.loadBoard(activeBoardId);
        } catch {
          if (activeBoardIdRef.current === activeBoardId) {
            setChatError(tr("读取对话失败，请检查笔记库。", "Couldn’t load this chat. Check your vault."));
          }
          return;
        }
        if (activeBoardIdRef.current !== activeBoardId || streamingRef.current) return;
        boardDataRef.current = currentBoard;
        setBoardData(currentBoard);
      }
      const sentBoardId = currentBoard.boardId;
      const sentThreadId = currentBoard.activeThreadId;
      const mySeq = ++streamSeqRef.current;
      activeStreamSeqRef.current = mySeq;
      let localFullText = "";
      const streamStartMs = Date.now();

      if (w.selected.length > 0) setUnpinnedThreadId(null);
      const stickyMsgs =
        w.selected.length === 0 && unpinnedRef.current === sentThreadId
          ? undefined
          : currentBoard.messages;
      const liveCards = overlayLiveCardDrafts(w.cards, {
        readBody: (c) => (c.sourceId ? w.drafts.get(c.sourceId)?.value : undefined),
        readTitle: (c) => {
          const td = w.peekTitleDraft(c);
          return td.dirty ? td.value : undefined;
        },
      });
      const freshResolved = resolveThreadContextCards(
        liveCards,
        w.relations,
        w.selected,
        q,
        stickyMsgs,
      );
      const preSnapshot = buildAiScopeSnapshot(
        sentBoardId,
        freshResolved.cards,
        currentAiSettings,
        freshResolved.scopeMode,
      );
      let sourceRefs: DiscussionSourceRef[] = preSnapshot.cards.map((c) => ({
        placementId: c.placementId,
        sourceId: c.sourceId,
        title: c.title,
      }));

      const userMsg: DiscussionMessage = {
        id: `msg-${crypto.randomUUID()}`,
        role: "user",
        text: q,
        createdAt: new Date().toISOString(),
        sources: sourceRefs,
      };

      const now = new Date().toISOString();
      const threadsWithUser = currentBoard.threads.map((t) => {
        if (t.id !== sentThreadId) return t;
        const shouldAutoTitle =
          t.messages.length === 0 && (t.title === "默认对话" || t.title === "新对话");
        return {
          ...t,
          title: shouldAutoTitle ? deriveThreadTitle([userMsg], t.title) : t.title,
          messages: [...t.messages, userMsg],
          updatedAt: now,
        };
      });
      const withUser = projectBoardDiscussion(
        sentBoardId,
        threadsWithUser,
        sentThreadId,
        now,
      );

      if (!overrideQuestion) setDraftInput("");
      setPopover(null);
      setChatError("");
      boardDataRef.current = withUser;
      setBoardData(withUser);
      void discussionStore.saveBoard(withUser).catch(() => {
        if (activeBoardIdRef.current === sentBoardId) {
          setChatError(tr("问题未能保存，请检查笔记库。", "Couldn’t save your question. Check your vault."));
        }
      });
      scrollChatBottom();

      const controller = new AbortController();
      abortRef.current = controller;
      cancelStreamRaf();
      streamingTextRef.current = "";
      setStreamingText("");
      setReasoningActive(false);
      setStreaming(true);

      const isSameActiveStream = () =>
        streamSeqRef.current === mySeq &&
        activeStreamSeqRef.current === mySeq &&
        activeBoardIdRef.current === sentBoardId;

      try {
        const visionEnabled = supportsVisionInput(currentAiSettings);
        const textHydrated = await hydrateAllContextTextCards(freshResolved.cards, liveCards, {
          anchorEl: chatScrollRef.current,
          token: w.token,
          signal: controller.signal,
          visionEnabled,
        });
        const budgetedSnapshot = buildAiScopeSnapshot(
          sentBoardId,
          textHydrated,
          currentAiSettings,
          freshResolved.scopeMode,
        );
        sourceRefs = budgetedSnapshot.cards.map((c) => ({
          placementId: c.placementId,
          sourceId: c.sourceId,
          title: c.title,
        }));
        const hydratedCards = await hydrateContextCardImages(
          budgetedSnapshot.cards,
          w.token,
          controller.signal,
          visionEnabled,
          activeConfiguredModelName(currentAiSettings),
        );
        const snapshot =
          hydratedCards === budgetedSnapshot.cards
            ? budgetedSnapshot
            : {
                ...budgetedSnapshot,
                cards: hydratedCards,
                imageCount: hydratedCards.filter((c) => Boolean(c.imageDataUrl)).length,
              };

        const reply = await aiService.sendChat({
          question: q,
          scope: snapshot,
          history: currentBoard.messages.map((m) => ({ role: m.role, content: m.text })),
          settings: currentAiSettings,
          signal: controller.signal,
          onReasoningDelta: () => {
            if (!isSameActiveStream() || streamingTextRef.current.length > 0) return;
            setReasoningActive(true);
          },
          onDelta: (_delta, full) => {
            localFullText = full;
            if (!isSameActiveStream()) return;
            streamingTextRef.current = full;
            renderReply(() => {
              if (isSameActiveStream()) {
                setReasoningActive(false);
                setStreamingText(streamingTextRef.current);
              }
            });
          },
        });

        if (isSameActiveStream()) {
          cancelStreamRaf();
          setReasoningActive(false);
          setStreamingText(localFullText);
        }

        const segs = parseAnswerSegments(reply.text);
        const updated = await discussionStore.appendMessage(sentBoardId, sentThreadId, {
          id: `msg-${crypto.randomUUID()}`,
          role: "assistant",
          text: reply.text,
          createdAt: new Date().toISOString(),
          provider: reply.provider,
          model: reply.model,
          latencyMs: reply.latencyMs,
          snapshotId: `snap-${crypto.randomUUID()}`,
          taskId: `task-${crypto.randomUUID()}`,
          sources: sourceRefs,
          pickedSegments: segs.map((s) => s.index).slice(0, 2),
        });
        if (isSameActiveStream()) {
          boardDataRef.current = updated;
          setBoardData(updated);
          onSetProbeResult({
            ok: true,
            provider: reply.provider,
            latencyMs: reply.latencyMs,
            detail: (getUiLanguage() === "en" ? `Connected to ${providerDisplayName(reply.provider)} · ${reply.latencyMs} ms` : `已连通 ${providerDisplayName(reply.provider)} · ${reply.latencyMs} ms`),
          });
        }
      } catch (err) {
        if (isSameActiveStream()) {
          cancelStreamRaf();
          setReasoningActive(false);
          setStreamingText(localFullText);
        }
        if (err instanceof Error && err.name === "AbortError") {
          const partial = localFullText.trim();
          if (partial.length > 0) {
            const segs = parseAnswerSegments(partial);
            const updated = await discussionStore.appendMessage(sentBoardId, sentThreadId, {
              id: `msg-${crypto.randomUUID()}`,
              role: "assistant",
              text: partial,
              createdAt: new Date().toISOString(),
              provider: currentAiSettings.provider,
              model: activeConfiguredModelName(currentAiSettings),
              latencyMs: Math.max(1, Date.now() - streamStartMs),
              snapshotId: `snap-${crypto.randomUUID()}`,
              taskId: `task-${crypto.randomUUID()}`,
              sources: sourceRefs,
              pickedSegments: segs.map((s) => s.index).slice(0, 2),
              interrupted: true,
            }).catch(() => {
              if (isSameActiveStream()) setChatError(tr("未能保存中断的回复。", "Couldn’t save the interrupted reply."));
              return null;
            });
            if (updated && isSameActiveStream()) {
              boardDataRef.current = updated;
              setBoardData(updated);
            }
          } else if (isSameActiveStream()) {
            setChatError(tr("已取消本次请求，上下文与历史均未改动。", "Request cancelled. Your context and history are unchanged."));
          }
        } else if (isSameActiveStream()) {
          const msg = err instanceof Error ? err.message : String(err);
          setChatError(msg);
          onSetProbeResult({
            ok: false,
            provider: currentAiSettings.provider,
            latencyMs: 0,
            detail: msg,
          });
        }
      } finally {
        if (isSameActiveStream()) {
          cancelStreamRaf();
          activeStreamSeqRef.current = 0;
          abortRef.current = null;
          streamingTextRef.current = "";
          setStreamingText("");
          setReasoningActive(false);
          setStreaming(false);
          scrollChatBottom();
        }
      }
    },
    [
      activeBoardId,
      aiService,
      discussionStore,
      w,
      onSetProbeResult,
      cancelStreamRaf,
      renderReply,
      scrollChatBottom,
    ],
  );

  const handleCancelStream = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  const dismissUndoToast = useCallback(() => exporterRef.current.dismissUndoToast(), []);
  const handleExportFullNote = useCallback(
    (msg: DiscussionMessage) => exporterRef.current.handleExportFullNote(msg),
    [],
  );
  const handleExportMergedNote = useCallback(
    (msg: DiscussionMessage) => exporterRef.current.handleExportMergedNote(msg),
    [],
  );
  const handleExportSplitNotes = useCallback(
    (msg: DiscussionMessage) => exporterRef.current.handleExportSplitNotes(msg),
    [],
  );
  const handleExportCitation = useCallback(
    (msg: DiscussionMessage) => exporterRef.current.handleExportCitation(msg),
    [],
  );

  const handleExportSingleProposal = useCallback(
    (msg: DiscussionMessage, proposal: ProposedCardDraft) =>
      exporterRef.current.handleExportSingleProposal(msg, proposal),
    [],
  );
  const handleSendToCockpitDigest = useCallback(
    (msg: DiscussionMessage, onPulse?: (id: string) => void) =>
      exporterRef.current.handleSendToCockpitDigest(msg, chatScrollRef.current, onPulse),
    [],
  );

  return {
    boardData,
    draftInput,
    setDraftInput,
    popover,
    setPopover,
    streaming,
    streamingText,
    reasoningActive,
    chatError,
    copiedMsgId,
    exporting: exporter.exporting,
    hasActiveCockpit: exporter.hasActiveCockpit,
    undoToast: exporter.undoToast,
    dismissUndoToast,
    chatScrollRef,
    scopeSnapshot,
    primarySelectionTitles: resolvedScope.primaryTitles,
    pendingImageCount,
    mentionableCards,
    parsedSegmentsByMsg,
    handleClearCanvasSelection,
    handleCreateThread,
    handleSwitchThread,
    handleRenameThread,
    handleDeleteThread,
    handleSend,
    handleCancelStream,
    handleToggleSegment,
    handleExportFullNote,
    handleExportSingleProposal,
    handleExportMergedNote,
    handleExportSplitNotes,
    handleExportCitation,
    handleSendToCockpitDigest,
    handleCopyMessage,
  };
}
