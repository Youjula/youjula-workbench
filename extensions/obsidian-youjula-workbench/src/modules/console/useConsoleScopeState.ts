import { useEffect, useMemo, useRef, type RefObject } from "react";
import { isViewportHost, type Panel, type useWorkspace } from "../../core/index.ts";
import { getUiLanguage, hostViewportHeight, type AiConsoleSettings } from "../../shared/index.ts";
import {
  buildAiScopeSnapshot,
  type AiContextCard,
  type AiScopeMode,
  type AiScopeSnapshot,
} from "./ai-provider.ts";
import { parseAnswerSegments, type AnswerSegment } from "./console-segments.ts";
import type { StageRequest } from "./console-context.tsx";
import {
  projectBoardDiscussion,
  type BoardDiscussionData,
  type DiscussionStore,
} from "./discussion-store.ts";
import {
  cardTitle,
  clampPanel,
  MAX_CONTEXT_IMAGES,
  overlayLiveCardDrafts,
  resolveThreadContextCards,
  supportsVisionInput,
} from "./console-panel-utils.ts";

const MAX_SEGMENT_CACHE = 200;
const EMPTY_RESOLVED_SCOPE: {
  scopeMode: AiScopeMode;
  cards: AiContextCard[];
  primaryTitles: string[];
} = {
  scopeMode: "board",
  cards: [],
  primaryTitles: [],
};
const EMPTY_MENTIONABLE_CARDS: Array<{
  placementId: string;
  title: string;
  kind: string;
}> = [];

type WorkbenchWorkspace = ReturnType<typeof useWorkspace>;

export function useConsoleScopeState({
  w,
  activeBoardId,
  boardData,
  setBoardData,
  boardDataRef,
  draftInput,
  streaming,
  panelCollapsed,
  unpinnedThreadId,
  aiSettings,
  discussionStore,
  stageRequest,
  panel,
  panelRef,
  onConsumeStageRequest,
  onOpenChatTab,
}: {
  w: WorkbenchWorkspace;
  activeBoardId: string;
  boardData: BoardDiscussionData | null;
  setBoardData: (next: BoardDiscussionData) => void;
  boardDataRef: RefObject<BoardDiscussionData | null>;
  draftInput: string;
  streaming: boolean;
  panelCollapsed: boolean;
  unpinnedThreadId: string | null;
  aiSettings: AiConsoleSettings;
  discussionStore: DiscussionStore;
  stageRequest: StageRequest;
  panel: Panel;
  panelRef?: RefObject<HTMLElement | null>;
  onConsumeStageRequest: (nonce: number) => void;
  onOpenChatTab: () => void;
}) {
  const handledStageNonceRef = useRef(0);
  const language = getUiLanguage();
  const segmentCache = useMemo(
    () => new Map<string, { text: string; segments: AnswerSegment[] }>(),
    [language],
  );
  const cachedResolvedScopeRef = useRef(EMPTY_RESOLVED_SCOPE);
  const cachedScopeSnapshotRef = useRef<AiScopeSnapshot | null>(null);
  const cachedMentionableRef = useRef(EMPTY_MENTIONABLE_CARDS);

  useEffect(() => {
    if (
      !boardData ||
      boardData.boardId !== activeBoardId ||
      stageRequest.nonce <= handledStageNonceRef.current ||
      stageRequest.placementIds.length === 0
    ) {
      return;
    }
    handledStageNonceRef.current = stageRequest.nonce;
    onConsumeStageRequest(stageRequest.nonce);
    if (stageRequest.openChat) onOpenChatTab();
    if (panel.collapsed) {
      const anchor =
        panelRef?.current ?? (isViewportHost(w) ? w.getHostRoot?.() ?? null : null);
      const targetMode =
        panel.mode === "float" && panel.w < 380 ? aiSettings.defaultDock : panel.mode;
      const targetH =
        targetMode === "float"
          ? Math.max(620, Math.min(760, hostViewportHeight(anchor) - 48))
          : panel.h;
      void w.setPanel(
        clampPanel(
          {
            ...panel,
            mode: targetMode,
            w: Math.max(416, panel.w),
            h: targetH,
            collapsed: false,
          },
          anchor,
        ),
      );
    }

    w.selected = stageRequest.placementIds;
    w.selectedRelations = [];
    w.notify();

    const existingSet = new Set(boardData.stagedPlacementIds);
    const hasNew = stageRequest.placementIds.some((id) => !existingSet.has(id));
    if (!hasNew) return;

    const merged = Array.from(
      new Set([...boardData.stagedPlacementIds, ...stageRequest.placementIds]),
    );
    const updatedThreads = boardData.threads.map((t) =>
      t.id === boardData.activeThreadId ? { ...t, stagedPlacementIds: merged } : t,
    );
    const next = projectBoardDiscussion(
      activeBoardId,
      updatedThreads,
      boardData.activeThreadId,
    );
    boardDataRef.current = next;
    setBoardData(next);
    void discussionStore.saveBoard(next).catch((err: unknown) => w.fail(err));
  }, [
    boardData,
    stageRequest,
    activeBoardId,
    discussionStore,
    panel,
    panelRef,
    aiSettings.defaultDock,
    w,
    boardDataRef,
    setBoardData,
    onConsumeStageRequest,
    onOpenChatTab,
  ]);

  const skipScopeCompute = panelCollapsed && !streaming;
  const mentionQueryDraft =
    !skipScopeCompute && draftInput.includes("@") ? draftInput : "";
  const resolvedScope = useMemo(() => {
    if (skipScopeCompute) return cachedResolvedScopeRef.current;
    const stickyMsgs =
      w.selected.length === 0 && unpinnedThreadId === boardData?.activeThreadId
        ? undefined
        : boardData?.messages;
    const liveCards = overlayLiveCardDrafts(w.cards, {
      readBody: (c) => (c.sourceId ? w.drafts.get(c.sourceId)?.value : undefined),
      readTitle: (c) => {
        const td = w.peekTitleDraft(c);
        return td.dirty ? td.value : undefined;
      },
    });
    const next = resolveThreadContextCards(
      liveCards,
      w.relations,
      w.selected,
      mentionQueryDraft,
      stickyMsgs,
    );
    cachedResolvedScopeRef.current = next;
    return next;
  }, [
    language,
    skipScopeCompute,
    w.cards,
    w.relations,
    w.selected,
    mentionQueryDraft,
    boardData?.activeThreadId,
    boardData?.messages,
    unpinnedThreadId,
  ]);

  const scopeSnapshot = useMemo(() => {
    if (skipScopeCompute && cachedScopeSnapshotRef.current) {
      return cachedScopeSnapshotRef.current;
    }
    const next = buildAiScopeSnapshot(
      activeBoardId,
      resolvedScope.cards,
      aiSettings,
      resolvedScope.scopeMode,
    );
    cachedScopeSnapshotRef.current = next;
    return next;
  }, [skipScopeCompute, activeBoardId, resolvedScope, aiSettings, language]);

  const mentionableCards = useMemo(() => {
    if (skipScopeCompute) return cachedMentionableRef.current;
    const next = w.cards
      .filter((c) => !c.frame)
      .map((c) => ({
        placementId: c.id,
        title: cardTitle(c),
        kind: c.kind,
      }));
    cachedMentionableRef.current = next;
    return next;
  }, [skipScopeCompute, w.cards, language]);

  const pendingImageCount = useMemo(() => {
    if (!supportsVisionInput(aiSettings)) return 0;
    let count = 0;
    for (const c of scopeSnapshot.cards) {
      if ((c.kind === "image" || c.kind === "video") && c.attachmentId) {
        count++;
        if (count >= MAX_CONTEXT_IMAGES) return MAX_CONTEXT_IMAGES;
      }
    }
    return count;
  }, [aiSettings, scopeSnapshot.cards]);

  const parsedSegmentsByMsg = useMemo(() => {
    const cache = segmentCache;
    const map = new Map<string, AnswerSegment[]>();
    for (const m of boardData?.messages ?? []) {
      if (m.role === "user") continue;
      const hit = cache.get(m.id);
      if (hit && hit.text === m.text) {
        cache.delete(m.id);
        cache.set(m.id, hit);
        map.set(m.id, hit.segments);
      } else {
        const segments = parseAnswerSegments(m.text);
        if (hit) cache.delete(m.id);
        cache.set(m.id, { text: m.text, segments });
        if (cache.size > MAX_SEGMENT_CACHE) {
          const oldestKey = cache.keys().next().value;
          if (oldestKey !== undefined) cache.delete(oldestKey);
        }
        map.set(m.id, segments);
      }
    }
    return map;
  }, [boardData?.messages, segmentCache]);

  return {
    resolvedScope,
    scopeSnapshot,
    mentionableCards,
    pendingImageCount,
    parsedSegmentsByMsg,
  };
}
