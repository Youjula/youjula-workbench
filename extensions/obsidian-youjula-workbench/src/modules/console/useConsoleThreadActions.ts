import { tr } from "../../shared/index.ts";
import { useConsoleTimeout } from "./useConsoleTimers.ts";
import { useCallback, useState, type RefObject } from "react";
import {
  projectBoardDiscussion,
  type BoardDiscussionData,
  type DiscussionMessage,
  type DiscussionStore,
} from "./discussion-store.ts";

export function useConsoleThreadActions({
  anchor,
  activeBoardIdRef,
  activeBoardId,
  discussionStore,
  boardDataRef,
  streamingRef,
  setBoardData,
  setChatError,
  setPopover,
  setUnpinnedThreadId,
}: {
  anchor: RefObject<HTMLElement | null>;
  activeBoardIdRef: RefObject<string>;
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
  const { schedule: clearCopyAfter } = useConsoleTimeout(anchor);

  const onSaveFailed = useCallback(() => {
    if (activeBoardIdRef.current === activeBoardId) {
      setChatError(tr("未能保存对话，请检查笔记库。", "Couldn’t save your chat. Check your vault."));
    }
  }, [activeBoardId, activeBoardIdRef, setChatError]);

  const applyChange = useCallback(async (change: Promise<BoardDiscussionData>) => {
    const next = await change.catch(onSaveFailed);
    if (!next || activeBoardIdRef.current !== next.boardId) return;
    boardDataRef.current = next;
    setBoardData(next);
  }, [activeBoardIdRef, boardDataRef, onSaveFailed, setBoardData]);

  const handleCreateThread = useCallback(async () => {
    if (streamingRef.current) return;
    setChatError("");
    setPopover(null);
    setUnpinnedThreadId(null);
    await applyChange(discussionStore.createThread(
      activeBoardId,
      boardDataRef.current?.stagedPlacementIds ?? [],
    ));
  }, [
    activeBoardId, applyChange, boardDataRef, discussionStore, setChatError,
    setPopover, setUnpinnedThreadId, streamingRef,
  ]);

  const handleSwitchThread = useCallback(
    async (threadId: string) => {
      if (streamingRef.current) return;
      setChatError("");
      setPopover(null);
      setUnpinnedThreadId(null);
      await applyChange(discussionStore.switchThread(activeBoardId, threadId));
    },
    [activeBoardId, applyChange, discussionStore, setChatError, setPopover, setUnpinnedThreadId, streamingRef],
  );

  const handleRenameThread = useCallback(
    (threadId: string, title: string) =>
      applyChange(discussionStore.renameThread(activeBoardId, threadId, title)),
    [activeBoardId, applyChange, discussionStore],
  );

  const handleDeleteThread = useCallback(
    async (threadId: string) => {
      if (streamingRef.current) return;
      setChatError("");
      setPopover(null);
      await applyChange(discussionStore.deleteThread(activeBoardId, threadId));
    },
    [activeBoardId, applyChange, discussionStore, setChatError, setPopover, streamingRef],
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
      void discussionStore.saveBoard(next).catch(onSaveFailed);
    },
    [boardDataRef, discussionStore, onSaveFailed, setBoardData],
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
      const clipboard = anchor.current?.ownerDocument.defaultView?.navigator.clipboard;
      if (!clipboard) throw Error("Clipboard unavailable");
      await clipboard.writeText(msg.text);
      setCopiedMsgId(msg.id);
      clearCopyAfter(() => setCopiedMsgId(null), 1500);
    } catch {
      setCopiedMsgId(null);
      setChatError(tr("复制失败，请检查剪贴板权限。", "Copy failed. Check clipboard permissions."));
    }
  }, [anchor, clearCopyAfter, setChatError]);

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
