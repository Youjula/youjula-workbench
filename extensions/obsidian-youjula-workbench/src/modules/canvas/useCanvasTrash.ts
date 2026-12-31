import { uiText } from "../../shared/index.ts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  summarizeSubBoardSubtree,
  type SubBoardSubtreeSummary,
  type useWorkspace,
} from "../../core/index.ts";
import type { TrashedPlacement } from "../vault/index.ts";

type WorkbenchWorkspace = ReturnType<typeof useWorkspace>;

export function useCanvasTrash({
  w,
  trashOpen,
  setTrashOpen,
  pushToast,
}: {
  w: WorkbenchWorkspace;
  trashOpen: boolean;
  setTrashOpen: (next: boolean) => void;
  pushToast: (
    message: string,
    onUndo?: () => Promise<void>,
    undoLabel?: string,
  ) => void;
}) {
  const [trashItems, setTrashItems] = useState<TrashedPlacement[]>([]);
  const [trashBusy, setTrashBusy] = useState(false);
  const trashBusyRef = useRef(false);

  const reloadTrash = useCallback(async () => {
    try {
      const list = (await w.api("trash")) as TrashedPlacement[];
      if (Array.isArray(list)) {
        setTrashItems(list);
      }
    } catch {
      // Ignore transient load failures before store finishes init.
    }
  }, [w]);

  useEffect(() => {
    void reloadTrash();
  }, [
    reloadTrash,
    w.active,
    w.state.placements.length,
    w.state.boards.length,
    w.trashGeneration,
    trashOpen,
  ]);

  const subBoardSummaries = useMemo(() => {
    const map: Record<string, SubBoardSubtreeSummary> = {};
    for (const item of trashItems) {
      const subId = item.placement.subBoardId;
      if (subId && !map[subId]) {
        map[subId] = summarizeSubBoardSubtree(w.state, subId, trashItems);
      }
    }
    return map;
  }, [trashItems, w.state]);

  const trashCanvasCard = useCallback(
    async (cardIds: string | readonly string[], title: string) => {
      if (!w.active || !w.writable) return;
      if (w.busy) {
        pushToast(uiText("画布正在保存，请松手后再拖入垃圾桶"));
        return;
      }
      const ids = [...new Set(typeof cardIds === "string" ? [cardIds] : cardIds)].filter(Boolean);
      if (ids.length === 0) return;
      await w.remove(ids, [], { trashReason: "delete" });
      if (ids.every((id) => !w.state.placements.some((p) => p.id === id))) {
        await reloadTrash();
        const label = ids.length === 1 ? `「${title || uiText("卡片")}」` : uiText("{} 张卡片", ids.length);
        pushToast(
          uiText("已将{}放入垃圾桶", label),
          async () => {
            await w.undo(false);
            await reloadTrash();
          },
          uiText("撤销"),
        );
      } else if (w.error) {
        pushToast(w.error);
      }
    },
    [w, reloadTrash, pushToast],
  );

  const restoreTrashItem = useCallback(
    async (trashId: string) => {
      if (trashBusyRef.current) return;
      trashBusyRef.current = true;
      setTrashBusy(true);
      try {
        const res = (await w.api("trash/restore", {
          trashId,
          fallbackBoardId: w.active || undefined,
        })) as {
          boardId: string;
          placementId: string;
          boardRevision: number;
        };
        let switchedBoard = true;
        if (
          res.boardId &&
          res.boardId !== w.active &&
          w.state.boards.some((b) => b.id === res.boardId)
        ) {
          switchedBoard = w.openBoard(res.boardId);
        }
        if (switchedBoard) {
          w.selected = [res.placementId];
          w.selectedRelations = [];
          w.notify();
          await reloadTrash();
          pushToast(uiText("已从垃圾桶放回原位"));
        } else {
          await reloadTrash();
          pushToast(uiText("已放回原画板（当前画板有未保存改动，未自动切换）"));
        }
      } catch (err) {
        pushToast(uiText("放回失败：") + String(err));
      } finally {
        trashBusyRef.current = false;
        setTrashBusy(false);
      }
    },
    [w, reloadTrash, pushToast],
  );

  const emptyTrash = useCallback(
    async (options: { trashOrphanNotes: boolean; deleteSubBoards: boolean }) => {
      if (trashBusyRef.current) return;
      trashBusyRef.current = true;
      setTrashBusy(true);
      try {
        const res = await w.emptyTrash({
          trashOrphanNotes: options.trashOrphanNotes,
          deleteSubBoards: options.deleteSubBoards,
        });
        await reloadTrash();
        if (res.clearedCount === 0) {
          setTrashOpen(false);
          return;
        }
        const boardSuffix =
          res.deletedBoardIds && res.deletedBoardIds.length > 0
            ? uiText("，已清理 {} 个子画板", res.deletedBoardIds.length)
            : "";
        if (!options.trashOrphanNotes) {
          pushToast(
            uiText("已清空垃圾桶（{} 项{}，Vault .md 原文件保留）", res.clearedCount, boardSuffix),
          );
        } else if (res.trashedVaultFiles === 0 && res.protectedCustomNotes === 0) {
          pushToast(
            uiText("已清空垃圾桶（{} 项{}，无孤立笔记需要移入系统回收站）", res.clearedCount, boardSuffix),
          );
        } else {
          const protectedSuffix =
            res.protectedCustomNotes > 0
              ? uiText("；{} 篇外部归档笔记已保护跳过", res.protectedCustomNotes)
              : "";
          pushToast(
            uiText("已清空垃圾桶{}，{} 篇孤立笔记已移入 Obsidian .trash{}", boardSuffix, res.trashedVaultFiles, protectedSuffix),
          );
        }
        setTrashOpen(false);
      } catch (err) {
        pushToast(uiText("清空失败：") + String(err));
      } finally {
        trashBusyRef.current = false;
        setTrashBusy(false);
      }
    },
    [w, reloadTrash, pushToast, setTrashOpen],
  );

  return {
    trashItems,
    subBoardSummaries,
    trashBusy,
    reloadTrash,
    trashCanvasCard,
    restoreTrashItem,
    emptyTrash,
  };
}
