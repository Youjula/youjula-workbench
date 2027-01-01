import {
  applyColumnReflow,
  getDescendantBoardIds,
  isSourcePlacement,
  type Board,
  type Command,
  type Placement,
  type Relation,
  type Source,
  type Version,
  type View,
} from "../../core/domain.ts";
import { boardRelativeDir, trashNotesRootDir } from "./markdown-codec.ts";
import type { CheckRevisionFn, PutEntityFn } from "./undo-executor.ts";
import {
  getEntity,
  normalizeRelPath,
  type PersistedState,
  type TrashedPlacement,
  type VaultPort,
} from "./vault-types.ts";

export interface BoardDeletePlan {
  deletedBoardIds: string[];
  deletedBoardSet: Set<string>;
  removedPlacementIds: Set<string>;
  purgedSourceIds: Set<string>;
  orphanNotesToTrash: Array<{ sourceId: string; notePath: string }>;
  candidateDirs: string[];
  protectedCustomNotes: number;
}

export interface BoardDeleteDiskContext {
  data: PersistedState;
  trashNoteFile?: (path: string) => Promise<void>;
  cleanupEmptyDir?: (dir: string) => Promise<void>;
}

export function collectCandidateBoardDirs(
  data: PersistedState,
  notesRootDir: string,
  deletedBoardIds: readonly string[],
): string[] {
  const rootNorm = normalizeRelPath(notesRootDir);
  const trashNorm = trashNotesRootDir(notesRootDir);
  const dirs = new Set<string>();
  for (const bid of deletedBoardIds) {
    const rel = boardRelativeDir(data, bid);
    if (!rel || rel.split("/").includes("..")) continue;
    const activeDir = `${rootNorm}/${rel}`;
    const trashDir = `${trashNorm}/${rel}`;
    if (activeDir.startsWith(`${rootNorm}/`)) dirs.add(activeDir);
    if (trashDir.startsWith(`${trashNorm}/`)) dirs.add(trashDir);
  }
  return [...dirs].sort((a, b) => b.length - a.length);
}

export async function cleanupEmptyDirectory(
  port: VaultPort,
  dir: string,
): Promise<void> {
  if (!port.list || !port.rmdir) return;
  if (!(await port.exists(dir))) return;
  const listed = await port.list(dir);
  if (listed.files.length === 0 && listed.folders.length === 0) {
    await port.rmdir(dir);
  }
}

export function purgeLedgerForDeletedSubtree(
  data: PersistedState,
  deletedBoardSet: Set<string>,
  removedPlacementIds: Set<string>,
  purgedSourceIds: Set<string>,
): string[] {
  const allPlacementIds = new Set<string>(removedPlacementIds);
  if (purgedSourceIds.size > 0) {
    for (const entry of Object.values(data.ledger ?? {})) {
      for (const ch of entry?.changes ?? []) {
        if (ch.table !== "placements") continue;
        const pb = ch.before as Placement | null;
        const pa = ch.after as Placement | null;
        if (
          (pb?.sourceId && purgedSourceIds.has(pb.sourceId)) ||
          (pa?.sourceId && purgedSourceIds.has(pa.sourceId))
        ) {
          allPlacementIds.add(ch.id);
        }
      }
    }
  }

  const purgedSet = new Set<string>();
  for (const [cmdId, entry] of Object.entries(data.ledger ?? {})) {
    const hits = (entry?.changes ?? []).some((ch) => {
      if (ch.table === "boards") return deletedBoardSet.has(ch.id);
      if (ch.table === "views") {
        const vb = ch.before as View | null;
        const va = ch.after as View | null;
        return Boolean(
          (vb?.boardId && deletedBoardSet.has(vb.boardId)) ||
            (va?.boardId && deletedBoardSet.has(va.boardId)),
        );
      }
      if (ch.table === "sources") return purgedSourceIds.has(ch.id);
      if (ch.table === "versions") {
        const vb = ch.before as Version | null;
        const va = ch.after as Version | null;
        return Boolean(
          (vb?.sourceId && purgedSourceIds.has(vb.sourceId)) ||
            (va?.sourceId && purgedSourceIds.has(va.sourceId)),
        );
      }
      if (ch.table === "placements") {
        if (allPlacementIds.has(ch.id)) return true;
        const pb = ch.before as Placement | null;
        const pa = ch.after as Placement | null;
        return Boolean(
          (pb &&
            (deletedBoardSet.has(pb.boardId) ||
              (pb.subBoardId && deletedBoardSet.has(pb.subBoardId)) ||
              (pb.sourceId && purgedSourceIds.has(pb.sourceId)))) ||
            (pa &&
              (deletedBoardSet.has(pa.boardId) ||
                (pa.subBoardId && deletedBoardSet.has(pa.subBoardId)) ||
                (pa.sourceId && purgedSourceIds.has(pa.sourceId)))),
        );
      }
      if (ch.table === "relations") {
        const rb = ch.before as Relation | null;
        const ra = ch.after as Relation | null;
        return Boolean(
          (rb &&
            (deletedBoardSet.has(rb.boardId) ||
              allPlacementIds.has(rb.from) ||
              allPlacementIds.has(rb.to))) ||
            (ra &&
              (deletedBoardSet.has(ra.boardId) ||
                allPlacementIds.has(ra.from) ||
                allPlacementIds.has(ra.to))),
        );
      }
      return false;
    });
    if (hits) purgedSet.add(cmdId);
  }

  // Cascade-purge undo entries targeting any purged commandId.
  let changed = true;
  while (changed) {
    changed = false;
    for (const [cmdId, entry] of Object.entries(data.ledger ?? {})) {
      if (purgedSet.has(cmdId)) continue;
      try {
        const act = JSON.parse(entry.fingerprint) as {
          type?: unknown;
          targetId?: unknown;
        };
        if (
          act?.type === "undo" &&
          typeof act.targetId === "string" &&
          purgedSet.has(act.targetId)
        ) {
          purgedSet.add(cmdId);
          changed = true;
        }
      } catch {
        // Never purge an entry unless its fingerprint identifies a deleted command.
        continue;
      }
    }
  }

  for (const cmdId of purgedSet) {
    delete data.ledger[cmdId];
  }
  return [...purgedSet];
}

export function prepareBoardDelete(
  data: PersistedState,
  notesRootDir: string,
  a: Extract<Command["action"], { type: "board.delete" }>,
  check: CheckRevisionFn,
  put: PutEntityFn,
  revisions: Record<string, number>,
  touchedSources: Set<string>,
  expectedKeys?: Record<string, number>,
): BoardDeletePlan {
  const target = getEntity<Board>(data, "boards", a.boardId);
  if (!target) throw Error("Board missing");
  check("board", a.boardId);

  const deletedBoardIds = getDescendantBoardIds(data.snapshot.boards, a.boardId);
  const deletedBoardSet = new Set(deletedBoardIds);
  const remainingRoots = data.snapshot.boards.filter(
    (b) => !b.parentBoardId && !deletedBoardSet.has(b.id),
  );
  if (remainingRoots.length === 0) {
    throw Error("不能删除最后一个根画板；工作台至少需要保留一个根画板");
  }

  const candidateDirs = collectCandidateBoardDirs(
    data,
    notesRootDir,
    deletedBoardIds,
  );

  // Portals on surviving parent boards pointing into deletedBoardSet
  const portalsBySurvivingBoard = new Map<string, string[]>();
  const removedPlacements: Placement[] = [];
  for (const p of data.snapshot.placements) {
    const insideDeleted = deletedBoardSet.has(p.boardId);
    const portalToDeleted = Boolean(p.subBoardId && deletedBoardSet.has(p.subBoardId));
    if (insideDeleted || portalToDeleted) {
      removedPlacements.push(p);
      if (!insideDeleted && portalToDeleted) {
        const list = portalsBySurvivingBoard.get(p.boardId) ?? [];
        list.push(p.id);
        portalsBySurvivingBoard.set(p.boardId, list);
      }
    }
  }

  for (const [survivingBoardId, portalIds] of portalsBySurvivingBoard) {
    if (expectedKeys && `board:${survivingBoardId}` in expectedKeys) {
      check("board", survivingBoardId);
    }
    const parentBoard = getEntity<Board>(data, "boards", survivingBoardId);
    if (!parentBoard) continue;
    const boardPls = data.snapshot.placements.filter(
      (p) => p.boardId === survivingBoardId,
    );
    const reflowed = applyColumnReflow(boardPls, [], new Set(portalIds));
    for (const rp of reflowed) {
      if (!portalIds.includes(rp.id)) {
        put("placements", rp.id, rp);
      }
    }
    const nextRev = parentBoard.revision + 1;
    put("boards", survivingBoardId, { ...parentBoard, revision: nextRev });
    revisions[`board:${survivingBoardId}`] = nextRev;
  }

  const removedPlacementIds = new Set(removedPlacements.map((p) => p.id));
  for (const p of removedPlacements) {
    put("placements", p.id, null);
  }

  const removedRelations = data.snapshot.relations.filter(
    (r) =>
      deletedBoardSet.has(r.boardId) ||
      removedPlacementIds.has(r.from) ||
      removedPlacementIds.has(r.to),
  );
  for (const r of removedRelations) {
    put("relations", r.id, null);
  }

  const removedViews = data.snapshot.views.filter((v) =>
    deletedBoardSet.has(v.boardId),
  );
  for (const v of removedViews) {
    put("views", v.id, null);
  }

  for (const bid of deletedBoardIds) {
    put("boards", bid, null);
  }

  const removedTrashed: TrashedPlacement[] = [];
  const survivingTrashed: TrashedPlacement[] = [];
  for (const t of data.trashedPlacements ?? []) {
    if (
      deletedBoardSet.has(t.boardId) ||
      (t.placement?.subBoardId && deletedBoardSet.has(t.placement.subBoardId)) ||
      (t.placement?.id && removedPlacementIds.has(t.placement.id))
    ) {
      removedTrashed.push(t);
    } else {
      survivingTrashed.push(t);
    }
  }
  data.trashedPlacements = survivingTrashed;

  const affectedSourceIds = new Set<string>();
  for (const p of removedPlacements) {
    if (isSourcePlacement(p)) affectedSourceIds.add(p.sourceId);
  }
  for (const t of removedTrashed) {
    if (t.placement && isSourcePlacement(t.placement)) {
      affectedSourceIds.add(t.placement.sourceId);
    }
  }
  for (const [sid, bid] of Object.entries(data.sourceBoardIds ?? {})) {
    if (deletedBoardSet.has(bid)) {
      affectedSourceIds.add(sid);
    }
  }

  const orphanNotesToTrash: Array<{ sourceId: string; notePath: string }> = [];
  const purgedSourceIds = new Set<string>();
  let protectedCustomNotes = 0;

  for (const sid of affectedSourceIds) {
    const survivingActive = data.snapshot.placements.filter(
      (p) => isSourcePlacement(p) && p.sourceId === sid,
    );
    const survivingTrashForSid = (data.trashedPlacements ?? []).filter(
      (t) => isSourcePlacement(t.placement) && t.placement.sourceId === sid,
    );
    const survives = survivingActive.length > 0 || survivingTrashForSid.length > 0;

    if (survives) {
      const curOwner = data.sourceBoardIds?.[sid];
      if (!curOwner || deletedBoardSet.has(curOwner)) {
        const nextBoardId =
          survivingActive[0]?.boardId ?? survivingTrashForSid[0]?.boardId;
        if (nextBoardId && getEntity<Board>(data, "boards", nextBoardId)) {
          data.sourceBoardIds ??= {};
          data.sourceBoardIds[sid] = nextBoardId;
          if (data.sourceCustomDirs?.[sid] === undefined) {
            touchedSources.add(sid);
          }
        } else if (data.sourceBoardIds) {
          delete data.sourceBoardIds[sid];
        }
      }
      continue;
    }

    // Exclusive to deletedBoardSet
    if (a.trashOrphanNotes) {
      if (data.sourceCustomDirs?.[sid] !== undefined) {
        protectedCustomNotes++;
        if (data.sourceBoardIds && deletedBoardSet.has(data.sourceBoardIds[sid])) {
          delete data.sourceBoardIds[sid];
        }
        continue;
      }
      const notePath = data.sourceNotePaths[sid];
      if (notePath) {
        orphanNotesToTrash.push({ sourceId: sid, notePath });
      }
      purgedSourceIds.add(sid);
      if (getEntity<Source>(data, "sources", sid)) {
        put("sources", sid, null);
      }
      for (const v of [...data.snapshot.versions]) {
        if (v.sourceId === sid) {
          put("versions", v.id, null);
        }
      }
      delete data.sourceNotePaths[sid];
      if (data.sourceBoardIds) delete data.sourceBoardIds[sid];
      if (data.sourceCustomDirs) delete data.sourceCustomDirs[sid];
    } else {
      if (data.sourceBoardIds && deletedBoardSet.has(data.sourceBoardIds[sid])) {
        delete data.sourceBoardIds[sid];
      }
      if (
        getEntity<Source>(data, "sources", sid) &&
        data.sourceCustomDirs?.[sid] === undefined
      ) {
        touchedSources.add(sid);
      }
    }
  }

  return {
    deletedBoardIds,
    deletedBoardSet,
    removedPlacementIds,
    purgedSourceIds,
    orphanNotesToTrash,
    candidateDirs,
    protectedCustomNotes,
  };
}

export async function finishBoardDelete(
  ctx: BoardDeleteDiskContext,
  plan: BoardDeletePlan,
): Promise<string[]> {
  for (const { notePath } of plan.orphanNotesToTrash) {
    if (notePath && ctx.trashNoteFile) {
      await ctx.trashNoteFile(notePath);
    }
  }
  for (const dir of plan.candidateDirs) {
    if (ctx.cleanupEmptyDir) {
      await ctx.cleanupEmptyDir(dir).catch(() => {});
    }
  }
  return purgeLedgerForDeletedSubtree(
    ctx.data,
    plan.deletedBoardSet,
    plan.removedPlacementIds,
    plan.purgedSourceIds,
  );
}
