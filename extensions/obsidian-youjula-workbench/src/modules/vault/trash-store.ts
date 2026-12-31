import {
  applyColumnReflow, hasLiveSubBoardPortal, isSourcePlacement,
  type Board, type Placement, type Relation, type Source, type Version,
} from "../../core/domain.ts";
import { emptyTrashSubBoards } from "./trash-subboards.ts";
import {
  cloneClean, getEntity, type PersistedState, type TrashEmptyResult,
  type TrashedPlacement, type VaultPort,
} from "./vault-types.ts";

export const MAX_TRASH_ENTRIES = 200;
export const TRASH_RETENTION_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

function resolveTrashMeta(
  data: PersistedState,
  placement: Placement,
): { sourceKind: string; title: string } {
  if (placement.frame) {
    return {
      sourceKind: "frame",
      title:
        placement.frame.title.trim() ||
        (placement.frame.layout === "column" ? "分栏列" : "分组框"),
    };
  }
  if (placement.subBoardId) {
    const child = getEntity<Board>(data, "boards", placement.subBoardId);
    return {
      sourceKind: "subboard",
      title: child?.title.trim() || "未命名子画板",
    };
  }
  const source = getEntity<Source>(data, "sources", placement.sourceId);
  const version = source
    ? getEntity<Version>(data, "versions", placement.versionId ?? source.versionId)
    : undefined;
  const rawTitle = version?.link?.displayTitle || version?.title || "未命名卡片";
  return {
    sourceKind: source?.kind ?? "note",
    title: rawTitle.trim() || "未命名卡片",
  };
}

export function recordTrashedPlacements(
  data: PersistedState,
  board: Board,
  removedPlacements: Placement[],
  removedRelations: Relation[],
  nowIso = new Date().toISOString(),
): void {
  if (!removedPlacements.length) return;
  const removedIds = new Set(removedPlacements.map((p) => p.id));
  const current = (data.trashedPlacements ?? []).filter(
    (item) => !removedIds.has(item.placement.id),
  );
  const nextEntries: TrashedPlacement[] = removedPlacements.map((placement) => {
    const meta = resolveTrashMeta(data, placement);
    const attachedRelations = removedRelations.filter(
      (r) => r.from === placement.id || r.to === placement.id,
    );
    return {
      trashId: globalThis.crypto.randomUUID(),
      boardId: board.id,
      boardTitle: board.title || "未命名画板",
      placement: cloneClean(placement),
      relations: cloneClean(attachedRelations),
      sourceKind: meta.sourceKind,
      title: meta.title,
      deletedAt: nowIso,
    };
  });
  data.trashedPlacements = [...nextEntries, ...current].slice(0, MAX_TRASH_ENTRIES);
}

export async function pruneExpiredTrashWithFiles(
  data: PersistedState,
  port: VaultPort,
  options?: { nowMs?: number; onInvalidatePath?: (path: string) => void },
): Promise<boolean> {
  if (!Array.isArray(data.trashedPlacements)) {
    data.trashedPlacements = [];
    return false;
  }
  const cutoff = (options?.nowMs ?? Date.now()) - TRASH_RETENTION_DAYS * DAY_MS;
  const kept: TrashedPlacement[] = [];
  const removed: TrashedPlacement[] = [];
  for (const item of data.trashedPlacements) {
    if (!item || !item.placement) { removed.push(item); continue; }
    const ts = Date.parse(item.deletedAt);
    if ((!Number.isFinite(ts) || ts >= cutoff) && kept.length < MAX_TRASH_ENTRIES) {
      kept.push(item);
    } else {
      removed.push(item);
    }
  }
  if (removed.length === 0) return false;

  const keptSourceIds = new Set(
    kept.filter((i) => !i.placement.frame && i.placement.sourceId).map((i) => i.placement.sourceId),
  );
  const placementIdsBySource = new Map<string, Set<string>>();
  for (const item of removed) {
    if (!item?.placement || item.placement.frame || !item.placement.sourceId) continue;
    const sid = item.placement.sourceId;
    const set = placementIdsBySource.get(sid) ?? new Set<string>();
    set.add(item.placement.id);
    placementIdsBySource.set(sid, set);
  }

  const failedSourceIds = new Set<string>();
  for (const [sourceId, removedPlacementIds] of placementIdsBySource) {
    if (
      data.snapshot.placements.some((p) => !p.frame && p.sourceId === sourceId) ||
      keptSourceIds.has(sourceId) ||
      data.sourceCustomDirs?.[sourceId] !== undefined
    ) continue;
    const notePath = data.sourceNotePaths[sourceId];
    if (notePath) {
      try {
        if (await port.exists(notePath)) {
          await (port.trash ? port.trash(notePath) : port.remove(notePath));
          options?.onInvalidatePath?.(notePath);
        }
      } catch {
        failedSourceIds.add(sourceId);
        continue;
      }
    }
    purgeSourceReferences(data, sourceId, removedPlacementIds);
  }

  const retainedFailed = removed.filter(
    (i) => i?.placement && !i.placement.frame && Boolean(i.placement.sourceId) && failedSourceIds.has(i.placement.sourceId),
  );
  data.trashedPlacements = [...kept, ...retainedFailed];
  return true;
}

export function removeTrashedByPlacementIds(
  data: PersistedState,
  placementIds: string[],
): boolean {
  if (!placementIds.length || !data.trashedPlacements?.length) return false;
  const idSet = new Set(placementIds);
  const next = data.trashedPlacements.filter(
    (item) => !idSet.has(item.placement.id),
  );
  if (next.length === data.trashedPlacements.length) return false;
  data.trashedPlacements = next;
  return true;
}

function collectCommandIdsForPlacementsAndRelations(
  data: PersistedState,
  placementIds: Set<string>,
  relationIds: Set<string>,
): string[] {
  const matched: string[] = [];
  for (const [cmdId, entry] of Object.entries(data.ledger ?? {})) {
    const touches = (entry?.changes ?? []).some((ch) => {
      if (ch.table === "placements") return placementIds.has(ch.id);
      if (ch.table === "relations") {
        if (relationIds.has(ch.id)) return true;
        const rb = ch.before as Relation | null;
        const ra = ch.after as Relation | null;
        return Boolean(
          (rb && (placementIds.has(rb.from) || placementIds.has(rb.to))) ||
            (ra && (placementIds.has(ra.from) || placementIds.has(ra.to))),
        );
      }
      return false;
    });
    if (touches) matched.push(cmdId);
  }
  return matched;
}

export function removeTrashedBySubBoardId(data: PersistedState, subBoardId: string): boolean {
  if (!subBoardId || !data.trashedPlacements?.length) return false;
  const next = data.trashedPlacements.filter((item) => item.placement.subBoardId !== subBoardId);
  if (next.length === data.trashedPlacements.length) return false;
  data.trashedPlacements = next;
  return true;
}

export function restoreTrashedPlacement(
  data: PersistedState,
  trashId: string,
  fallbackBoardId?: string,
): { boardId: string; placementId: string; boardRevision: number; invalidatedCommandIds: string[]; sourceId?: string } {
  const list = data.trashedPlacements ?? [];
  const idx = list.findIndex((item) => item.trashId === trashId);
  if (idx < 0) throw Error("垃圾桶条目不存在");
  const entry = list[idx];
  const restored = cloneClean(entry.placement);
  const originalPlacementId = restored.id;
  let targetBoard: Board | undefined;
  if (restored.subBoardId) {
    const childBoard = getEntity<Board>(data, "boards", restored.subBoardId);
    if (!childBoard?.parentBoardId) throw Error("对应子画板已被移除或无父级画板，无法放回画布");
    if (hasLiveSubBoardPortal(data.snapshot.placements, restored.subBoardId)) throw Error("该子画板已在父画板拥有入口卡片");
    targetBoard = getEntity<Board>(data, "boards", childBoard.parentBoardId);
    if (!targetBoard) throw Error("父画板不存在，无法放回子画板入口");
  } else {
    targetBoard =
      getEntity<Board>(data, "boards", entry.boardId) ??
      (fallbackBoardId ? getEntity<Board>(data, "boards", fallbackBoardId) : undefined) ??
      data.snapshot.boards[0];
    if (!targetBoard) throw Error("目标画板不存在，无法放回卡片");
    if (!restored.frame) {
      const source = getEntity<Source>(data, "sources", restored.sourceId);
      if (!source) throw Error("对应笔记来源已被彻底移除，无法放回画布");
      if (restored.versionId && !getEntity<Version>(data, "versions", restored.versionId)) delete restored.versionId;
    }
  }

  restored.boardId = targetBoard.id;
  if (restored.frameId) {
    const sameBoard = entry.boardId === targetBoard.id;
    const frameAlive = data.snapshot.placements.some(
      (p) => p.id === restored.frameId && p.boardId === targetBoard.id && Boolean(p.frame),
    );
    if (!sameBoard || !frameAlive) {
      delete restored.frameId;
    }
  }

  let remappedId: string | null = null;
  if (data.snapshot.placements.some((p) => p.id === restored.id)) {
    remappedId = globalThis.crypto.randomUUID();
    restored.id = remappedId;
  }

  data.snapshot.placements.push(restored);
  const affectedReflowIds = new Set<string>([originalPlacementId, restored.id]);
  if (!restored.frame && restored.frameId) {
    const boardPlacements = data.snapshot.placements.filter(
      (p) => p.boardId === targetBoard.id && p.id !== restored.id,
    );
    const reflowed = applyColumnReflow(boardPlacements, [restored]);
    if (reflowed.length) {
      const updatedById = new Map(reflowed.map((p) => [p.id, p]));
      data.snapshot.placements = data.snapshot.placements.map(
        (p) => updatedById.get(p.id) ?? p,
      );
      for (const p of reflowed) {
        affectedReflowIds.add(p.id);
      }
    }
  }
  if (isSourcePlacement(restored)) {
    data.sourceBoardIds ??= {};
    if (!data.sourceBoardIds[restored.sourceId]) {
      data.sourceBoardIds[restored.sourceId] = targetBoard.id;
    }
  }

  const boardNodes = new Map(
    data.snapshot.placements
      .filter((p) => p.boardId === targetBoard.id)
      .map((p) => [p.id, p]),
  );
  const restoredRelationIds = new Set<string>(entry.relations.map((r) => r.id));
  for (const rel of entry.relations) {
    const from =
      remappedId && rel.from === originalPlacementId ? remappedId : rel.from;
    const to =
      remappedId && rel.to === originalPlacementId ? remappedId : rel.to;
    if (from === to) continue;
    const a = boardNodes.get(from);
    const b = boardNodes.get(to);
    if (!a || !b || a.frame || b.frame) continue;
    const duplicate = data.snapshot.relations.some(
      (r) => r.boardId === targetBoard.id && r.from === from && r.to === to,
    );
    if (duplicate) continue;
    const relIdConflict = data.snapshot.relations.some((r) => r.id === rel.id);
    const finalRelId = relIdConflict ? globalThis.crypto.randomUUID() : rel.id;
    restoredRelationIds.add(finalRelId);
    data.snapshot.relations.push({
      ...cloneClean(rel),
      id: finalRelId,
      boardId: targetBoard.id,
      from,
      to,
    });
  }

  targetBoard.revision += 1;
  list.splice(idx, 1);
  data.trashedPlacements = list;
  const invalidatedCommandIds = collectCommandIdsForPlacementsAndRelations(
    data,
    affectedReflowIds,
    restoredRelationIds,
  );
  return {
    boardId: targetBoard.id,
    placementId: restored.id,
    boardRevision: targetBoard.revision,
    invalidatedCommandIds,
    ...(isSourcePlacement(restored) ? { sourceId: restored.sourceId } : {}),
  };
}

function purgeSourceReferences(
  data: PersistedState,
  sourceId: string,
  extraPlacementIds?: Set<string>,
): string[] {
  delete data.sourceNotePaths[sourceId];
  if (data.sourceBoardIds) delete data.sourceBoardIds[sourceId];
  if (data.sourceCustomDirs) delete data.sourceCustomDirs[sourceId];
  data.snapshot.sources = data.snapshot.sources.filter((s) => s.id !== sourceId);
  data.snapshot.versions = data.snapshot.versions.filter(
    (v) => v.sourceId !== sourceId,
  );
  const placementIds = new Set<string>(extraPlacementIds ?? []);
  for (const entry of Object.values(data.ledger ?? {})) {
    for (const ch of entry?.changes ?? []) {
      if (ch.table !== "placements") continue;
      const pb = ch.before as Placement | null;
      const pa = ch.after as Placement | null;
      if (pb?.sourceId === sourceId || pa?.sourceId === sourceId) {
        placementIds.add(ch.id);
      }
    }
  }
  const purgedCommandIds: string[] = [];
  for (const [cmdId, entry] of Object.entries(data.ledger ?? {})) {
    const referencesPurged = (entry?.changes ?? []).some((ch) => {
      if (ch.table === "sources" && ch.id === sourceId) return true;
      if (ch.table === "versions") {
        const vb = ch.before as Version | null;
        const va = ch.after as Version | null;
        return vb?.sourceId === sourceId || va?.sourceId === sourceId;
      }
      if (ch.table === "placements") {
        if (placementIds.has(ch.id)) return true;
        const pb = ch.before as Placement | null;
        const pa = ch.after as Placement | null;
        return pb?.sourceId === sourceId || pa?.sourceId === sourceId;
      }
      if (ch.table === "relations") {
        const rb = ch.before as Relation | null;
        const ra = ch.after as Relation | null;
        return Boolean(
          (rb && (placementIds.has(rb.from) || placementIds.has(rb.to))) ||
            (ra && (placementIds.has(ra.from) || placementIds.has(ra.to))),
        );
      }
      return false;
    });
    if (referencesPurged) {
      delete data.ledger[cmdId];
      purgedCommandIds.push(cmdId);
    }
  }
  return purgedCommandIds;
}

export async function emptyTrashEntries(
  data: PersistedState,
  port: VaultPort,
  options?: {
    trashOrphanNotes?: boolean;
    deleteSubBoards?: boolean;
    notesRootDir?: string;
    onInvalidatePath?: (path: string) => void;
    syncSourceMarkdown?: (sourceId: string) => Promise<void>;
  },
): Promise<TrashEmptyResult> {
  const items = [...(data.trashedPlacements ?? [])];
  if (items.length === 0) {
    data.trashedPlacements = [];
    return {
      clearedCount: 0,
      trashedVaultFiles: 0,
      protectedCustomNotes: 0,
      purgedCommandIds: [],
      deletedBoardIds: [],
    };
  }

  let trashedVaultFiles = 0;
  let protectedCustomNotes = 0;
  const failedSourceIds = new Set<string>();
  const purgedCommandIdSet = new Set<string>();

  if (options?.trashOrphanNotes) {
    const candidateSourceIds = new Set<string>();
    const placementIdsBySource = new Map<string, Set<string>>();
    for (const item of items) {
      if (item.placement.frame || item.placement.subBoardId || !item.placement.sourceId) continue;
      const sid = item.placement.sourceId;
      candidateSourceIds.add(sid);
      let set = placementIdsBySource.get(sid);
      if (!set) {
        set = new Set<string>();
        placementIdsBySource.set(sid, set);
      }
      set.add(item.placement.id);
    }

    for (const sourceId of candidateSourceIds) {
      const isStillActive = data.snapshot.placements.some(
        (p) => !p.frame && p.sourceId === sourceId,
      );
      if (isStillActive) continue;
      if (data.sourceCustomDirs?.[sourceId] !== undefined) {
        protectedCustomNotes++;
        continue;
      }
      const notePath = data.sourceNotePaths[sourceId];
      if (notePath) {
        try {
          if (await port.exists(notePath)) {
            await (port.trash ? port.trash(notePath) : port.remove(notePath));
            trashedVaultFiles++;
            options.onInvalidatePath?.(notePath);
          }
        } catch {
          // Leave state & trash entry intact if vault file could not be moved cleanly.
          failedSourceIds.add(sourceId);
          continue;
        }
      }
      for (const cid of purgeSourceReferences(
        data,
        sourceId,
        placementIdsBySource.get(sourceId),
      )) {
        purgedCommandIdSet.add(cid);
      }
    }
  }

  data.trashedPlacements = items.filter(
    (item) =>
      !item.placement.frame &&
      !item.placement.subBoardId &&
      Boolean(item.placement.sourceId) &&
      failedSourceIds.has(item.placement.sourceId),
  );

  const subRes = await emptyTrashSubBoards(data, port, items, failedSourceIds, options);
  trashedVaultFiles += subRes.trashedVaultFiles;
  protectedCustomNotes += subRes.protectedCustomNotes;
  for (const cid of subRes.purgedCommandIds) purgedCommandIdSet.add(cid);

  data.trashedPlacements = items.filter(
    (item) =>
      (!item.placement.frame && !item.placement.subBoardId && Boolean(item.placement.sourceId) && failedSourceIds.has(item.placement.sourceId)) ||
      (Boolean(item.placement.subBoardId) && subRes.failedSubBoardIds.has(item.placement.subBoardId!)),
  );

  return {
    clearedCount: items.length - data.trashedPlacements.length,
    trashedVaultFiles,
    protectedCustomNotes,
    purgedCommandIds: [...purgedCommandIdSet],
    deletedBoardIds: subRes.deletedBoardIds,
  };
}
