import { getLocalStorage } from "../shared/index.ts";
import type { Board, View } from "../core/index.ts";

export function viewsShallowEqual(a: View, b: View): boolean {
  return (
    a.id === b.id && a.boardId === b.boardId && a.revision === b.revision &&
    a.x === b.x && a.y === b.y && a.zoom === b.zoom &&
    a.panel.mode === b.panel.mode && a.panel.x === b.panel.x && a.panel.y === b.panel.y &&
    a.panel.w === b.panel.w && a.panel.h === b.panel.h &&
    a.panel.collapsed === b.panel.collapsed && a.panel.ghost === b.panel.ghost
  );
}

export function lastBoardStorageKey(workspaceId: string): string {
  return workspaceId ? `yj-last-board:${workspaceId}` : "";
}

export function readLastBoardId(workspaceId: string): string {
  const key = lastBoardStorageKey(workspaceId);
  if (!key) return "";
  try {
    return getLocalStorage()?.getItem(key)?.trim() ?? "";
  } catch {
    return "";
  }
}

export function writeLastBoardId(
  workspaceId: string,
  boards: readonly Pick<Board, "id">[],
  boardId: string,
): void {
  const key = lastBoardStorageKey(workspaceId);
  if (!key || !boardId) return;
  if (!boards.some((b) => b.id === boardId)) return;
  try {
    getLocalStorage()?.setItem(key, boardId);
  } catch {
    // A full or read-only preferences store must not prevent switching boards.
  }
}

export function pickInitialBoardId(
  workspaceId: string,
  boards: readonly Pick<Board, "id" | "parentBoardId">[],
): string {
  const saved = readLastBoardId(workspaceId);
  if (saved && boards.some((b) => b.id === saved)) return saved;
  return (boards.find((b) => !b.parentBoardId) ?? boards[0])?.id ?? "";
}
