import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import {
  projectBoardDiscussion,
  type BoardDiscussionData,
  type DiscussionMessage,
  type DiscussionStore,
} from "./discussion-store.ts";

export function useConsoleThreadActions({
  activeBoardId,
  discussionStore,
  boardDataRef,
  streamingRef,
  setBoardData,
  setChatError,
  setPopover,
  setUnpinnedThreadId,
}: {
  activeBoardId: string;
  discussionStore: DiscussionStore;
  boardDataRef: RefObject<BoardDiscussionData | null>;
  streamingRef: RefObject<boolean>;
  setBoardData: (next: BoardDiscussionData) => void;
  setChatError: (msg: string) => void;
  setPopover: (next: "scope" | "slash" | null) => void;
  setUnpinnedThreadId: (next: string | null) => void;
}) {
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, []);

  const handleCreateThread = useCallback(async () => {
    if (streamingRef.current) return;
    setChatError("");
    setPopover(null);
    setUnpinnedThreadId(null);
    const next = await discussionStore.createThread(
      activeBoardId,
      boardDataRef.current?.stagedPlacementIds ?? [],
    );
    boardDataRef.current = next;
    setBoardData(next);
  }, [
    activeBoardId,
    boardDataRef,
    discussionStore,
    setBoardData,
    setChatError,
    setPopover,
    setUnpinnedThreadId,
    streamingRef,
  ]);

  const handleSwitchThread = useCallback(
    async (threadId: string) => {
      if (streamingRef.current) return;
      setChatError("");
      setPopover(null);
      setUnpinnedThreadId(null);
      const next = await discussionStore.switchThread(activeBoardId, threadId);
      boardDataRef.current = next;
      setBoardData(next);
    },
    [
      activeBoardId,
      boardDataRef,
      discussionStore,
      setBoardData,
      setChatError,
      setPopover,
      setUnpinnedThreadId,
      streamingRef,
    ],
  );

  const handleRenameThread = useCallback(
    async (threadId: string, title: string) => {
      const next = await discussionStore.renameThread(activeBoardId, threadId, title);
      boardDataRef.current = next;
      setBoardData(next);
    },
    [activeBoardId, boardDataRef, discussionStore, setBoardData],
  );

  const handleDeleteThread = useCallback(
    async (threadId: string) => {
      if (streamingRef.current) return;
      setChatError("");
      setPopover(null);
      const next = await discussionStore.deleteThread(activeBoardId, threadId);
      boardDataRef.current = next;
      setBoardData(next);
    },
    [
      activeBoardId,
      boardDataRef,
      discussionStore,
      setBoardData,
      setChatError,
      setPopover,
      streamingRef,
    ],
  );

  const updateActiveThread = useCallback(
    (
      updater: (cur: BoardDiscussionData) => {
        stagedPlacementIds?: string[];
        messages?: DiscussionMessage[];
        title?: string;
      },
    ) => {
      const cur = boardDataRef.current;
      if (!cur) return;
      const patch = updater(cur);
      const now = new Date().toISOString();
      const updatedThreads = cur.threads.map((t) =>
        t.id === cur.activeThreadId
          ? {
              ...t,
              ...(patch.title !== undefined ? { title: patch.title } : {}),
              stagedPlacementIds: patch.stagedPlacementIds ?? t.stagedPlacementIds,
              messages: patch.messages ?? t.messages,
              updatedAt: now,
            }
          : t,
      );
      const next = projectBoardDiscussion(
        cur.boardId,
        updatedThreads,
        cur.activeThreadId,
        now,
      );
      boardDataRef.current = next;
      setBoardData(next);
      void discussionStore.saveBoard(next);
    },
    [boardDataRef, discussionStore, setBoardData],
  );

  const handleToggleSegment = useCallback(
    (msgId: string, segIdx: number) => {
      updateActiveThread((cur) => ({
        messages: cur.messages.map((m) => {
          if (m.id !== msgId) return m;
          const curPicked = m.pickedSegments ?? [];
          const nextPicked = curPicked.includes(segIdx)
            ? curPicked.filter((x) => x !== segIdx)
            : [...curPicked, segIdx].sort((a, b) => a - b);
          return { ...m, pickedSegments: nextPicked };
        }),
      }));
    },
    [updateActiveThread],
  );

  const handleCopyMessage = useCallback(async (msg: DiscussionMessage) => {
    try {
      await navigator.clipboard?.writeText(msg.text);
      setCopiedMsgId(msg.id);
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => {
        copyTimerRef.current = null;
        setCopiedMsgId(null);
      }, 1500);
    } catch {}
  }, []);

  return {
    copiedMsgId,
    handleCreateThread,
    handleSwitchThread,
    handleRenameThread,
    handleDeleteThread,
    handleToggleSegment,
    handleCopyMessage,
  };
}
