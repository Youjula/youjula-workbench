// yj-patch: uiLanguage:subboards
import { tr } from "../../../shared/index.ts";
// yj-patch: domain:subboards
import type { Board, Placement, Relation, Snapshot } from "./model.ts";
import { applyColumnReflow } from "./frames.ts";

export const MAX_SUBBOARD_DEPTH = 3;
export const SUBBOARD_DEFAULT_W = 204;
export const SUBBOARD_DEFAULT_H = 128;
export const MAX_SUBBOARD_REL_MD_PATH = 180;

export const SUBBOARD_ICONS = [
  "folder",
  "users",
  "compass",
  "film",
  "sparkles",
  "book",
  "layers",
  "palette",
] as const;
export type SubBoardIconId = (typeof SUBBOARD_ICONS)[number];

export const SUBBOARD_ACCENTS = [
  "indigo",
  "violet",
  "sky",
  "emerald",
  "amber",
  "rose",
  "slate",
] as const;
export type SubBoardAccentId = (typeof SUBBOARD_ACCENTS)[number];

export const SUBBOARD_COVER_STYLES = ["full", "framed"] as const;
export type SubBoardCoverStyle = (typeof SUBBOARD_COVER_STYLES)[number];

export const SUBBOARD_COVER_PRESETS = [
  "sunset",
  "mist",
  "botanical",
  "film",
] as const;
export type SubBoardCoverPresetId = (typeof SUBBOARD_COVER_PRESETS)[number];

export type SubBoardStats = {
  cardCount: number;
  subBoardCount: number;
  icon: SubBoardIconId;
  accent: SubBoardAccentId;
  coverAttachmentId?: string;
  coverPreset?: SubBoardCoverPresetId;
  coverStyle: SubBoardCoverStyle;
  missing: boolean;
};

export type BoardTreeItem = {
  board: Board;
  depth: number;
  hasPortal: boolean;
  cardCount: number;
  subBoardCount: number;
};

export function isSourcePlacement(
  p: Pick<Placement, "frame" | "subBoardId" | "sourceId">,
): boolean {
  return !p.frame && !p.subBoardId && Boolean(p.sourceId);
}

/** Root-to-target ancestor chain guarded against parent cycles. */
export function getBoardAncestors(
  boards: readonly Board[],
  boardId: string,
): Board[] {
  const byId = new Map(boards.map((b) => [b.id, b]));
  const chain: Board[] = [];
  const seen = new Set<string>();
  let cur = byId.get(boardId);
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    chain.push(cur);
    if (!cur.parentBoardId || cur.parentBoardId === cur.id) break;
    cur = byId.get(cur.parentBoardId);
  }
  chain.reverse();
  return chain;
}

export function getBoardDepth(
  boards: readonly Board[],
  boardId: string,
): number {
  return Math.max(0, getBoardAncestors(boards, boardId).length - 1);
}

export function getDescendantBoardIds(
  boards: readonly Board[],
  rootId: string,
): string[] {
  const byId = new Map(boards.map((b) => [b.id, b]));
  if (!byId.has(rootId)) return [];
  const childrenByParent = new Map<string, string[]>();
  for (const b of boards) {
    if (!b.parentBoardId || b.parentBoardId === b.id) continue;
    const list = childrenByParent.get(b.parentBoardId) ?? [];
    list.push(b.id);
    childrenByParent.set(b.parentBoardId, list);
  }
  const seen = new Set<string>([rootId]);
  const out = [rootId];
  for (let i = 0; i < out.length; i++) {
    const kids = childrenByParent.get(out[i]) ?? [];
    for (const kid of kids) {
      if (!seen.has(kid)) {
        seen.add(kid);
        out.push(kid);
      }
    }
  }
  return out;
}

/** Maximum downward nesting distance from rootId to its deepest descendant leaf (0 for leaf). */
export function getSubtreeMaxHeight(
  boards: readonly Board[],
  rootId: string,
): number {
  const childrenByParent = new Map<string, string[]>();
  for (const b of boards) {
    if (!b.parentBoardId || b.parentBoardId === b.id) continue;
    const list = childrenByParent.get(b.parentBoardId) ?? [];
    list.push(b.id);
    childrenByParent.set(b.parentBoardId, list);
  }
  const visit = (id: string, visiting: Set<string>): number => {
    const kids = childrenByParent.get(id);
    if (!kids?.length) return 0;
    let maxChild = 0;
    for (const kid of kids) {
      if (visiting.has(kid)) continue;
      visiting.add(kid);
      const h = 1 + visit(kid, visiting);
      visiting.delete(kid);
      if (h > maxChild) maxChild = h;
    }
    return maxChild;
  };
  return visit(rootId, new Set([rootId]));
}

export function getBoardBreadcrumbTitles(
  boards: readonly Board[],
  boardId: string,
): string[] {
  return getBoardAncestors(boards, boardId).map(
    (b) => b.title.trim() || tr("未命名画板", "Untitled board"),
  );
}

export function hasLiveSubBoardPortal(
  placements: readonly Placement[],
  subBoardId: string,
): boolean {
  return placements.some((p) => p.subBoardId === subBoardId);
}

export function computeSubBoardStats(
  snapshot: Snapshot,
  subBoardId: string,
): SubBoardStats {
  const board = snapshot.boards.find((b) => b.id === subBoardId);
  let cardCount = 0;
  let subBoardCount = 0;
  for (const p of snapshot.placements) {
    if (p.boardId !== subBoardId) continue;
    if (isSourcePlacement(p)) cardCount++;
    else if (p.subBoardId) subBoardCount++;
  }
  return subBoardStatsFrom(board, cardCount, subBoardCount);
}

// yj-patch: subboards:subBoardStatsFrom
/** Shared by `computeSubBoardStats` and batched callers that pre-count placements once. */
export function subBoardStatsFrom(
  board: Board | undefined,
  cardCount: number,
  subBoardCount: number,
): SubBoardStats {
  return {
    cardCount,
    subBoardCount,
    icon: board?.icon ?? "folder",
    accent: board?.accent ?? "indigo",
    ...(board?.coverAttachmentId
      ? { coverAttachmentId: board.coverAttachmentId }
      : {}),
    ...(board?.coverPreset ? { coverPreset: board.coverPreset } : {}),
    coverStyle: board?.coverStyle ?? "full",
    missing: !board,
  };
}

export function buildBoardTreeItems(
  boards: readonly Board[],
  placements: readonly Placement[],
): BoardTreeItem[] {
  const byId = new Map(boards.map((b) => [b.id, b]));
  const portalSet = new Set<string>();
  const counts = new Map<string, { cards: number; subs: number }>();
  for (const p of placements) {
    if (p.subBoardId) portalSet.add(p.subBoardId);
    const cur = counts.get(p.boardId) ?? { cards: 0, subs: 0 };
    if (isSourcePlacement(p)) cur.cards++;
    else if (p.subBoardId) cur.subs++;
    counts.set(p.boardId, cur);
  }
  const childrenByParent = new Map<string, Board[]>();
  const roots: Board[] = [];
  for (const b of boards) {
    if (!b.parentBoardId || b.parentBoardId === b.id || !byId.has(b.parentBoardId)) {
      roots.push(b);
    } else {
      const list = childrenByParent.get(b.parentBoardId) ?? [];
      list.push(b);
      childrenByParent.set(b.parentBoardId, list);
    }
  }
  const out: BoardTreeItem[] = [];
  const visited = new Set<string>();
  const walk = (b: Board, depth: number) => {
    if (visited.has(b.id)) return;
    visited.add(b.id);
    const stat = counts.get(b.id) ?? { cards: 0, subs: 0 };
    out.push({
      board: b,
      depth,
      hasPortal: !b.parentBoardId || portalSet.has(b.id),
      cardCount: stat.cards,
      subBoardCount: stat.subs,
    });
    for (const child of childrenByParent.get(b.id) ?? []) {
      walk(child, depth + 1);
    }
  };
  for (const r of roots) walk(r, 0);
  for (const b of boards) {
    if (!visited.has(b.id)) walk(b, 0);
  }
  return out;
}

export type SubboardPackPayload = {
  parentBoardId: string;
  subBoard: { id: string; title: string; icon?: SubBoardIconId; accent?: SubBoardAccentId };
  portalPlacement: Placement;
  movePlacementIds: string[];
  packedPlacements: Placement[];
  movedRelations: Relation[];
  rewiredRelations: Relation[];
  removeRelationIds: string[];
  parentReflowPlacements?: Placement[];
};

export type BuildSubboardPackResult =
  | { ok: true; action: SubboardPackPayload }
  | { ok: false; reason: string };

export function buildSubboardPackAction(params: {
  snapshot: Snapshot;
  parentBoardId: string;
  selectedIds: readonly string[];
  newSubBoardId: string;
  portalPlacementId: string;
  title?: string;
  icon?: SubBoardIconId;
  accent?: SubBoardAccentId;
  newRelationId?: () => string;
}): BuildSubboardPackResult {
  const {
    snapshot, parentBoardId, selectedIds, newSubBoardId, portalPlacementId,
    title, icon = "folder", accent, newRelationId = () => globalThis.crypto.randomUUID(),
  } = params;
  if (!parentBoardId || !snapshot.boards.some((b) => b.id === parentBoardId)) {
    return { ok: false, reason: "当前画板不存在" };
  }
  const parentBoardPlacements = snapshot.placements.filter((p) => p.boardId === parentBoardId);
  const selectedSet = new Set(selectedIds);
  const movedFrameIds = new Set(
    parentBoardPlacements.filter((p) => p.frame && selectedSet.has(p.id)).map((p) => p.id),
  );
  const movedOriginals = parentBoardPlacements.filter(
    (p) => selectedSet.has(p.id) || (p.frameId ? movedFrameIds.has(p.frameId) : false),
  );
  if (movedOriginals.length < 1 || movedOriginals.length > 500) {
    return {
      ok: false,
      reason: movedOriginals.length < 1 ? "请先选择要打包的内容" : "单次打包最多支持 500 个节点",
    };
  }
  const moveIdSet = new Set(movedOriginals.map((p) => p.id));
  const movePlacementIds = movedOriginals.map((p) => p.id);
  let maxReparentedHeight = -1;
  for (const p of movedOriginals) {
    if (p.subBoardId) {
      const h = getSubtreeMaxHeight(snapshot.boards, p.subBoardId);
      if (h > maxReparentedHeight) maxReparentedHeight = h;
    }
  }
  const newDepth = getBoardDepth(snapshot.boards, parentBoardId) + 1;
  const finalDepth = maxReparentedHeight >= 0 ? newDepth + 1 + maxReparentedHeight : newDepth;
  if (finalDepth > MAX_SUBBOARD_DEPTH) {
    return { ok: false, reason: "打包后子画板嵌套超过 4 层上限，请先调整层级" };
  }
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of movedOriginals) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x + p.w);
    maxY = Math.max(maxY, p.y + p.h);
  }
  const dx = 120 - minX;
  const dy = 100 - minY;
  const siblingCount = snapshot.boards.filter((b) => b.parentBoardId === parentBoardId).length;
  const portalPlacement: Placement = {
    id: portalPlacementId,
    boardId: parentBoardId,
    sourceId: "",
    subBoardId: newSubBoardId,
    x: Math.round((minX + maxX) / 2 - SUBBOARD_DEFAULT_W / 2),
    y: Math.round((minY + maxY) / 2 - SUBBOARD_DEFAULT_H / 2),
    w: SUBBOARD_DEFAULT_W,
    h: SUBBOARD_DEFAULT_H,
  };
  const packedPlacements: Placement[] = movedOriginals.map((p) => {
    const next: Placement = {
      ...p,
      boardId: newSubBoardId,
      x: Math.round(p.x + dx),
      y: Math.round(p.y + dy),
    };
    if (next.frameId && !moveIdSet.has(next.frameId)) delete next.frameId;
    return next;
  });
  const parentById = new Map(parentBoardPlacements.map((p) => [p.id, p]));
  const parentRelations = snapshot.relations.filter((r) => r.boardId === parentBoardId);
  const existingPairs = new Set<string>();
  for (const r of parentRelations) {
    if (!moveIdSet.has(r.from) && !moveIdSet.has(r.to)) existingPairs.add(`${r.from}->${r.to}`);
  }
  const movedRelations: Relation[] = [];
  const rewiredRelations: Relation[] = [];
  const removeRelationIds: string[] = [];
  for (const r of parentRelations) {
    const fromIn = moveIdSet.has(r.from);
    const toIn = moveIdSet.has(r.to);
    if (fromIn && toIn) {
      movedRelations.push({ ...r, boardId: newSubBoardId });
      continue;
    }
    if (!fromIn && !toIn) continue;
    removeRelationIds.push(r.id);
    const newFrom = fromIn ? portalPlacementId : r.from;
    const newTo = fromIn ? r.to : portalPlacementId;
    if (newFrom === newTo) continue;
    const fromNode = fromIn ? portalPlacement : parentById.get(newFrom);
    const toNode = toIn ? portalPlacement : parentById.get(newTo);
    if (!fromNode || !toNode || fromNode.frame || toNode.frame) continue;
    const pairKey = `${newFrom}->${newTo}`;
    if (existingPairs.has(pairKey)) continue;
    existingPairs.add(pairKey);
    rewiredRelations.push({
      id: newRelationId(),
      boardId: parentBoardId,
      from: newFrom,
      to: newTo,
      fromPort: fromIn ? "out" : r.fromPort,
      toPort: toIn ? "in" : r.toPort,
    });
  }
  const parentReflowPlacements = applyColumnReflow(
    parentBoardPlacements,
    [],
    moveIdSet,
  ).filter((p) => !moveIdSet.has(p.id));
  return {
    ok: true,
    action: {
      parentBoardId,
      subBoard: {
        id: newSubBoardId,
        title: title?.trim() || `子画板 ${siblingCount + 1}`,
        icon,
        accent: accent ?? SUBBOARD_ACCENTS[siblingCount % SUBBOARD_ACCENTS.length],
      },
      portalPlacement,
      movePlacementIds,
      packedPlacements,
      movedRelations,
      rewiredRelations,
      removeRelationIds,
      ...(parentReflowPlacements.length > 0 ? { parentReflowPlacements } : {}),
    },
  };
}
