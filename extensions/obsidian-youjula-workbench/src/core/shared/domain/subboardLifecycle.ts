// yj-patch: domain:subboardLifecycle
import type { Board, Placement, Snapshot } from "./model.ts";
import {
  buildBoardTreeItems,
  getDescendantBoardIds,
  hasLiveSubBoardPortal,
  isSourcePlacement,
  SUBBOARD_DEFAULT_H,
  SUBBOARD_DEFAULT_W,
  type BoardTreeItem,
} from "./subboards.ts";

export type TrashedPlacementRef = {
  boardId?: string;
  placement: Pick<
    Placement,
    "id" | "boardId" | "sourceId" | "subBoardId" | "frame"
  >;
};

export type SubBoardSubtreeSummary = {
  boardId: string;
  boardIds: string[];
  childBoardCount: number;
  cardCount: number;
  frameCount: number;
  placementCount: number;
  trashedCount: number;
  sourceIds: string[];
  sharedSourceIds: string[];
  exclusiveSourceIds: string[];
  isEmpty: boolean;
};

/**
 * Filter board tree items for switchers & project managers:
 * hides any child board that currently has no live portal AND has a portal
 * sitting in Trash (plus any descendants under that hidden child board).
 * Legacy portal-less boards NOT in Trash stay visible so users can recreate
 * their portal or delete the board explicitly.
 */
export function visibleBoardTreeItems(
  boards: readonly Board[],
  placements: readonly Placement[],
  trashedPlacements: readonly TrashedPlacementRef[] = [],
): BoardTreeItem[] {
  const all = buildBoardTreeItems(boards, placements);
  const trashedSubBoardIds = new Set<string>();
  for (const item of trashedPlacements) {
    if (item?.placement?.subBoardId) {
      trashedSubBoardIds.add(item.placement.subBoardId);
    }
  }
  if (trashedSubBoardIds.size === 0) return all;

  const hiddenIds = new Set<string>();
  for (const item of all) {
    if (
      item.board.parentBoardId &&
      !item.hasPortal &&
      trashedSubBoardIds.has(item.board.id)
    ) {
      hiddenIds.add(item.board.id);
    }
  }
  if (hiddenIds.size === 0) return all;

  let changed = true;
  while (changed) {
    changed = false;
    for (const item of all) {
      if (
        !hiddenIds.has(item.board.id) &&
        item.board.parentBoardId &&
        hiddenIds.has(item.board.parentBoardId)
      ) {
        hiddenIds.add(item.board.id);
        changed = true;
      }
    }
  }
  return all.filter((item) => !hiddenIds.has(item.board.id));
}

export function summarizeSubBoardSubtree(
  snapshot: Snapshot,
  boardId: string,
  trashedPlacements: readonly TrashedPlacementRef[] = [],
): SubBoardSubtreeSummary {
  const boardIds = getDescendantBoardIds(snapshot.boards, boardId);
  if (boardIds.length === 0) {
    return {
      boardId,
      boardIds: [],
      childBoardCount: 0,
      cardCount: 0,
      frameCount: 0,
      placementCount: 0,
      trashedCount: 0,
      sourceIds: [],
      sharedSourceIds: [],
      exclusiveSourceIds: [],
      isEmpty: true,
    };
  }
  const deletedSet = new Set(boardIds);
  const insideSources = new Set<string>();
  const outsideSources = new Set<string>();
  let cardCount = 0;
  let frameCount = 0;
  let placementCount = 0;
  let trashedCount = 0;

  for (const p of snapshot.placements) {
    if (deletedSet.has(p.boardId)) {
      placementCount++;
      if (isSourcePlacement(p)) {
        cardCount++;
        insideSources.add(p.sourceId);
      } else if (p.frame) {
        frameCount++;
      }
    } else if (isSourcePlacement(p)) {
      outsideSources.add(p.sourceId);
    }
  }

  for (const t of trashedPlacements) {
    if (!t?.placement) continue;
    const inDeletedBoard = Boolean(t.boardId && deletedSet.has(t.boardId));
    if (inDeletedBoard) {
      trashedCount++;
      if (isSourcePlacement(t.placement)) {
        insideSources.add(t.placement.sourceId);
      }
    } else if (
      !(t.placement.subBoardId && deletedSet.has(t.placement.subBoardId)) &&
      isSourcePlacement(t.placement)
    ) {
      outsideSources.add(t.placement.sourceId);
    }
  }

  const sourceIds = [...insideSources];
  const sharedSourceIds = sourceIds.filter((sid) => outsideSources.has(sid));
  const exclusiveSourceIds = sourceIds.filter((sid) => !outsideSources.has(sid));
  const childBoardCount = Math.max(0, boardIds.length - 1);

  return {
    boardId,
    boardIds,
    childBoardCount,
    cardCount,
    frameCount,
    placementCount,
    trashedCount,
    sourceIds,
    sharedSourceIds,
    exclusiveSourceIds,
    isEmpty: childBoardCount === 0 && placementCount === 0 && trashedCount === 0,
  };
}

export function buildRecreatePortalPlacement(params: {
  snapshot: Snapshot;
  subBoardId: string;
  placementId: string;
}):
  | { ok: true; parentBoardId: string; placement: Placement }
  | { ok: false; reason: string } {
  const { snapshot, subBoardId, placementId } = params;
  const child = snapshot.boards.find((b) => b.id === subBoardId);
  if (!child?.parentBoardId) {
    return { ok: false, reason: "该画板没有父画板，无法重建入口" };
  }
  const parent = snapshot.boards.find((b) => b.id === child.parentBoardId);
  if (!parent) {
    return { ok: false, reason: "父画板不存在，无法重建入口" };
  }
  if (hasLiveSubBoardPortal(snapshot.placements, subBoardId)) {
    return { ok: false, reason: "该子画板已在父画板拥有入口卡片" };
  }
  const siblingPlacements = snapshot.placements.filter(
    (p) => p.boardId === parent.id && !p.frameId,
  );
  const w = SUBBOARD_DEFAULT_W;
  const h = SUBBOARD_DEFAULT_H;
  const gap = 24;
  let x = 120;
  let y = 120;
  if (siblingPlacements.length > 0) {
    const maxRight = Math.max(...siblingPlacements.map((p) => p.x + p.w));
    const minTop = Math.min(...siblingPlacements.map((p) => p.y));
    x = Math.round(maxRight + gap);
    y = Math.round(minTop);
  }
  return {
    ok: true,
    parentBoardId: parent.id,
    placement: {
      id: placementId,
      boardId: parent.id,
      sourceId: "",
      subBoardId,
      x,
      y,
      w,
      h,
    },
  };
}

export function actionTouchedBoardIds(action: {
  type: string;
  boardId?: string;
  parentBoardId?: string;
  id?: string;
  subBoard?: { id?: string };
  placement?: { boardId?: string };
  placements?: Array<{ subBoardId?: string }>;
}): string[] {
  const ids = new Set<string>();
  if (action.type === "layout.patch") {
    if (action.boardId) ids.add(action.boardId);
    for (const p of action.placements ?? []) {
      if (p.subBoardId) ids.add(p.subBoardId);
    }
  } else if (action.type === "board.rename" || action.type === "board.update") {
    if (action.id) ids.add(action.id);
  } else if (action.type === "subboard.create") {
    if (action.boardId) ids.add(action.boardId);
    if (action.subBoard?.id) ids.add(action.subBoard.id);
  } else if (action.type === "subboard.pack") {
    if (action.parentBoardId) ids.add(action.parentBoardId);
    if (action.subBoard?.id) ids.add(action.subBoard.id);
  } else if (action.type === "source.excerpt" || action.type === "answer.excerpt") {
    if (action.placement?.boardId) ids.add(action.placement.boardId);
  } else if (action.type === "cards.create" || action.type === "cards.duplicate") {
    if (action.boardId) ids.add(action.boardId);
  }
  return [...ids];
}

export function resolveFallbackBoardId(
  boards: readonly Board[],
  deletedActiveId: string,
  prevParents: ReadonlyMap<string, string | undefined>,
): string {
  const surviving = new Set(boards.map((b) => b.id));
  let cur: string | undefined = deletedActiveId;
  const seen = new Set<string>();
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const parent = prevParents.get(cur);
    if (parent && surviving.has(parent)) return parent;
    cur = parent;
  }
  return (
    boards.find((b) => !b.parentBoardId)?.id ?? boards[0]?.id ?? ""
  );
}
