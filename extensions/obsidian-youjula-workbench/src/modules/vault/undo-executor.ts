import {
  canonical,
  getDescendantBoardIds,
  isSourcePlacement,
  type Board,
  type Placement,
  type Relation,
  type Source,
} from "../../core/domain.ts";
import { recordTrashedPlacements, removeTrashedByPlacementIds } from "./trash-store.ts";
import {
  getEntity,
  type Entity,
  type LedgerEntry,
  type PersistedState,
  type Table,
} from "./vault-types.ts";

export type CheckRevisionFn = (scope: "board" | "source" | "view", id: string) => number;
export type PutEntityFn = (table: Table, id: string, after: Entity | null) => void;

function resolveRootAction(
  ledger: PersistedState["ledger"],
  start: LedgerEntry | undefined,
): { type?: string; trashReason?: string } | null {
  let cur = start;
  const seen = new Set<string>();
  for (let hops = 0; hops < 25 && cur; hops++) {
    if (seen.has(cur.commandId)) return null;
    seen.add(cur.commandId);
    try {
      const act = JSON.parse(cur.fingerprint) as {
        type?: unknown;
        targetId?: unknown;
        trashReason?: unknown;
      };
      if (act?.type === "undo" && typeof act.targetId === "string") {
        cur = ledger[act.targetId];
        continue;
      }
      return {
        type: typeof act?.type === "string" ? act.type : undefined,
        trashReason:
          typeof act?.trashReason === "string" ? act.trashReason : undefined,
      };
    } catch {
      return null;
    }
  }
  return null;
}

function sameIdSet(actualIds: string[], expectedSet: Set<string>): boolean {
  if (actualIds.length !== expectedSet.size) return false;
  return actualIds.every((id) => expectedSet.has(id));
}

function assertSubboardUndoSafe(
  data: PersistedState,
  entry: LedgerEntry,
  originType: string | undefined,
): void {
  const createdBoardCh = entry.changes.find((ch) => ch.table === "boards" && !ch.before);
  if (!createdBoardCh) return;
  const subBoardId = createdBoardCh.id;
  if (originType === "subboard.create") {
    const hasContent =
      data.snapshot.placements.some((p) => p.boardId === subBoardId) ||
      data.snapshot.relations.some((r) => r.boardId === subBoardId) ||
      data.snapshot.boards.some((b) => b.parentBoardId === subBoardId) ||
      (data.trashedPlacements ?? []).some((t) => t.boardId === subBoardId);
    if (hasContent) {
      throw Error("SUBBOARD_UNDO_BLOCKED:该子画板内已有内容，无法直接撤销创建");
    }
    return;
  }
  if (originType === "subboard.pack") {
    const expectedPls = new Set(
      entry.changes
        .filter(
          (ch) =>
            ch.table === "placements" &&
            ch.after &&
            (ch.after as Placement).boardId === subBoardId,
        )
        .map((ch) => ch.id),
    );
    const expectedRels = new Set(
      entry.changes
        .filter(
          (ch) =>
            ch.table === "relations" &&
            ch.after &&
            (ch.after as Relation).boardId === subBoardId,
        )
        .map((ch) => ch.id),
    );
    const expectedKids = new Set(
      entry.changes
        .filter(
          (ch) =>
            ch.table === "boards" &&
            ch.after &&
            (ch.after as Board).parentBoardId === subBoardId,
        )
        .map((ch) => ch.id),
    );
    const actualPls = data.snapshot.placements
      .filter((p) => p.boardId === subBoardId)
      .map((p) => p.id);
    const actualRels = data.snapshot.relations
      .filter((r) => r.boardId === subBoardId)
      .map((r) => r.id);
    const actualKids = data.snapshot.boards
      .filter((b) => b.parentBoardId === subBoardId)
      .map((b) => b.id);
    const hasTrashed = (data.trashedPlacements ?? []).some(
      (t) => t.boardId === subBoardId,
    );
    if (
      hasTrashed ||
      !sameIdSet(actualPls, expectedPls) ||
      !sameIdSet(actualRels, expectedRels) ||
      !sameIdSet(actualKids, expectedKids)
    ) {
      throw Error("SUBBOARD_UNDO_BLOCKED:该子画板内已有新增或改动，无法直接撤销打包");
    }
    return;
  }
  throw Error("Cannot undo board creation");
}

export function applyUndo(
  data: PersistedState,
  targetId: string,
  check: CheckRevisionFn,
  put: PutEntityFn,
  revisions: Record<string, number>,
  touchedSources: Set<string>,
): void {
  const entry = data.ledger[targetId];
  if (!entry || entry.result.status !== "committed") {
    throw Error("Cannot undo unknown/rejected command");
  }

  const origin = resolveRootAction(data.ledger, entry);
  if (origin?.type === "board.delete") {
    throw Error("Cannot undo board deletion");
  }
  assertSubboardUndoSafe(data, entry, origin?.type);

  const isDeleteOrigin =
    origin?.type === "layout.patch" && origin.trashReason === "delete";
  const priorChanges = entry.changes.filter(
    (ch) => ch.table !== "versions" && ch.table !== "views",
  );

  for (const ch of priorChanges) {
    const current = getEntity(data, ch.table, ch.id);
    if (ch.table === "boards" || ch.table === "sources") {
      if (ch.after === null) {
        if (current !== undefined) throw Error("Undo target changed");
        continue;
      }
      check(ch.table === "boards" ? "board" : "source", ch.id);
      const curObj = current as Board | Source | null;
      const afterObj = ch.after as Board | Source | null;
      if (
        !curObj ||
        !afterObj ||
        canonical({ ...curObj, revision: afterObj.revision }) !== canonical(afterObj)
      ) {
        throw Error("Undo target changed");
      }
    } else if (canonical(current ?? null) !== canonical(ch.after)) {
      throw Error("Undo target changed");
    }
  }

  const deletedSourceIds = new Set<string>();
  const removedPlacementIds = new Set<string>();
  for (const ch of priorChanges) {
    if (ch.table === "sources" && ch.before === null) deletedSourceIds.add(ch.id);
    if (ch.table === "placements" && ch.before === null) removedPlacementIds.add(ch.id);
  }
  if (deletedSourceIds.size > 0) {
    for (const pl of data.snapshot.placements) {
      if (!removedPlacementIds.has(pl.id) && isSourcePlacement(pl) && deletedSourceIds.has(pl.sourceId)) {
        throw Error("Undo target still referenced by placements");
      }
    }
  }

  const descendantsByBoard = new Map<string, string[]>();
  for (const ch of priorChanges) {
    if (ch.table === "boards") {
      descendantsByBoard.set(ch.id, getDescendantBoardIds(data.snapshot.boards, ch.id));
    }
  }

  const restoredPlacementIds: string[] = [];
  const candidateRemovedPlacements: Placement[] = [];
  const deletedRelations: Relation[] = [];

  for (const ch of [...priorChanges].reverse()) {
    let value = ch.before ?? null;
    if ((ch.table === "boards" || ch.table === "sources") && value) {
      const current = getEntity<Board | Source>(data, ch.table, ch.id);
      const rev = (current?.revision ?? 0) + 1;
      value = { ...value, revision: rev };
      revisions[`${ch.table === "boards" ? "board" : "source"}:${ch.id}`] = rev;
      if (ch.table === "boards") {
        const desc = new Set(
          descendantsByBoard.get(ch.id) ??
            getDescendantBoardIds(data.snapshot.boards, ch.id),
        );
        desc.add(ch.id);
        for (const [sid, bid] of Object.entries(data.sourceBoardIds ?? {})) {
          if (desc.has(bid) && data.sourceCustomDirs?.[sid] === undefined) {
            touchedSources.add(sid);
          }
        }
      }
    } else if (ch.table === "boards" && value === null) {
      for (const v of data.snapshot.views.filter((item) => item.boardId === ch.id)) {
        put("views", v.id, null);
      }
    }
    put(ch.table, ch.id, value);
    if (ch.table === "placements") {
      if (value) {
        restoredPlacementIds.push(ch.id);
        const pl = value as Placement;
        if (isSourcePlacement(pl)) {
          data.sourceBoardIds ??= {};
          const afterBoardId = (ch.after as Placement | null)?.boardId;
          const curOwner = data.sourceBoardIds[pl.sourceId];
          if (!curOwner || !afterBoardId || curOwner === afterBoardId) {
            data.sourceBoardIds[pl.sourceId] = pl.boardId;
            if (data.sourceCustomDirs?.[pl.sourceId] === undefined) {
              touchedSources.add(pl.sourceId);
            }
          }
        }
      } else if (ch.after) {
        candidateRemovedPlacements.push(ch.after as Placement);
      }
    } else if (ch.table === "relations" && value === null && ch.after && isDeleteOrigin) {
      deletedRelations.push(ch.after as Relation);
    }
  }

  removeTrashedByPlacementIds(data, restoredPlacementIds);

  const reTrashedByBoard = new Map<string, Placement[]>();
  for (const removedPl of candidateRemovedPlacements) {
    const hasAliveSource =
      Boolean(removedPl.frame) ||
      (removedPl.subBoardId
        ? Boolean(getEntity<Board>(data, "boards", removedPl.subBoardId))
        : Boolean(getEntity<Source>(data, "sources", removedPl.sourceId)));
    if (isSourcePlacement(removedPl) && hasAliveSource) {
      if (data.sourceCustomDirs?.[removedPl.sourceId] === undefined) {
        touchedSources.add(removedPl.sourceId);
      }
    }
    if (isDeleteOrigin && removedPl.boardId && hasAliveSource) {
      const list = reTrashedByBoard.get(removedPl.boardId) ?? [];
      list.push(removedPl);
      reTrashedByBoard.set(removedPl.boardId, list);
    }
  }

  for (const [boardId, groupPls] of reTrashedByBoard) {
    const board = getEntity<Board>(data, "boards", boardId) ?? {
      id: boardId,
      title: "未命名画板",
      revision: 0,
    };
    const ids = new Set(groupPls.map((p) => p.id));
    const rels = deletedRelations.filter((r) => ids.has(r.from) || ids.has(r.to));
    recordTrashedPlacements(data, board, groupPls, rels);
  }
}
