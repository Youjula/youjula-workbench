import {
  canonical,
  isSourcePlacement,
  validateCommand,
  type Board,
  type Command,
  type Placement,
  type Relation,
  type Result,
  type Source,
  type Version,
  type View,
} from "../../core/domain.ts";
import {
  compactLedgerChanges,
  compactLedgerFingerprint,
  pruneLedger,
  pruneUnreferencedVersions,
} from "./board-migration.ts";
import { finishBoardDelete, prepareBoardDelete, type BoardDeletePlan } from "./board-delete.ts";
import { buildExampleBoard } from "./example-boards.ts";
import { applyAnswerExcerpt, applyCardsCreate, applyCardsDuplicate, applySourceMutation } from "./batch-card-commands.ts";
import {
  applyBoardUpdate,
  applySubboardCreate,
  applySubboardPack,
  collectDescendantSources,
  validateCoverImageAttachment,
  validateSubboardPortalInPatch,
  validateSubtreePathBudgets,
} from "./subboard-commands.ts";
import { recordTrashedPlacements } from "./trash-store.ts";
import { applyUndo, type CheckRevisionFn, type PutEntityFn } from "./undo-executor.ts";
import { cacheEphemeralResult, executeViewSetCommand } from "./view-state.ts";
import {
  cloneClean,
  createTableIndexer,
  getEntity,
  tableList,
  type DiskMoveRecord,
  type LedgerChange,
  type PersistedState,
  type Table,
} from "./vault-types.ts";

export interface CommandExecutionContext {
  data: PersistedState;
  notesRootDir?: string;
  ephemeralCommandCache: Map<string, { fingerprint: string; result: Result }>;
  scheduleLayoutSave: () => void;
  scheduleViewSave: () => void;
  saveViewState: () => Promise<void>;
  syncSourceMarkdown: (sourceId: string, onDiskMove?: (move: DiskMoveRecord) => void) => Promise<void>;
  rollbackDiskMoves?: (moves: DiskMoveRecord[]) => Promise<void>;
  trashNoteFile?: (path: string) => Promise<void>;
  cleanupEmptyDir?: (dir: string) => Promise<void>;
  saveState: () => Promise<void>;
}

function applyLayoutPatch(
  data: PersistedState,
  a: Extract<Command["action"], { type: "layout.patch" }>,
  check: CheckRevisionFn,
  put: PutEntityFn,
  revisions: Record<string, number>,
  touchedSources: Set<string>,
  skipSourceCheck?: ReadonlySet<string>,
): { noOp: boolean; pureLayoutMove: boolean } {
  const board = getEntity<Board>(data, "boards", a.boardId);
  if (!board) throw Error("Board missing");
  check("board", a.boardId);

  const original = new Map((data.snapshot.placements ?? []).map((p) => [p.id, p]));
  const final = new Map(original);
  const submitted = new Set<string>();
  const removed = new Set(a.removePlacements ?? []);
  let dirtyCount = 0;
  const trackPut: PutEntityFn = (table, id, after) => { dirtyCount++; put(table, id, after); };
  // Lazy lookups for the per-placement loop (no puts/source writes happen inside it): sources
  // stay first-wins like `getEntity`; the trash set is re-derived if the array is replaced.
  const sourceIndex = createTableIndexer();
  let trashedSources: { list: unknown; firstAt: Map<string, number>; badAt: number } | undefined;
  const allPreExistingSameFrame = (a.placements ?? []).every((p) => {
    const b = original.get(p.id);
    return Boolean(b && (b.frame?.title ?? "") === (p.frame?.title ?? "") && (b.frame?.layout ?? "") === (p.frame?.layout ?? ""));
  });

  for (const p of a.placements ?? []) {
    if (submitted.has(p.id) || removed.has(p.id)) {
      throw Error("Duplicate placement mutation");
    }
    submitted.add(p.id);
    const before = original.get(p.id);
    if (before && before.boardId !== a.boardId) throw Error("Cross-board placement");
    if (before && Boolean(before.frame) !== Boolean(p.frame)) {
      throw Error("Placement kind cannot change");
    }
    if (before && (before.subBoardId ?? "") !== (p.subBoardId ?? "")) {
      throw Error("Placement subBoardId cannot change");
    }
    if (p.subBoardId) {
      validateSubboardPortalInPatch(data, a.boardId, p, before, check);
    } else if (!p.frame) {
      const sourceAt = sourceIndex.indexOf("sources", data.snapshot.sources, p.sourceId);
      if (sourceAt < 0) throw Error("Source missing");
      if (p.versionId !== undefined) {
        const ver = getEntity<Version>(data, "versions", p.versionId);
        if (!ver || ver.sourceId !== p.sourceId) {
          throw Error("Version missing or mismatched source");
        }
      }
      if ((!before || before.sourceId !== p.sourceId) && !skipSourceCheck?.has(p.sourceId)) {
        check("source", p.sourceId);
      }
      data.sourceBoardIds ??= {};
      const trashList = data.trashedPlacements ?? [];
      if (data.sourceCustomDirs?.[p.sourceId] === undefined && trashedSources?.list !== trashList) {
        const ts: NonNullable<typeof trashedSources> = { list: trashList, firstAt: new Map(), badAt: Infinity };
        for (let i = 0; i < trashList.length; i++) {
          const t = trashList[i];
          if (t == null || t.placement == null) { ts.badAt = i; break; }
          if (isSourcePlacement(t.placement) && !ts.firstAt.has(t.placement.sourceId)) ts.firstAt.set(t.placement.sourceId, i);
        }
        trashedSources = ts;
      }
      // Same answer as `trash.some(isSourcePlacement && sameSource)`; corrupt entries replay the scan to throw identically.
      const wasInTrash =
        data.sourceCustomDirs?.[p.sourceId] === undefined &&
        ((trashedSources!.firstAt.get(p.sourceId) ?? Infinity) < trashedSources!.badAt ||
          (trashedSources!.badAt !== Infinity &&
            trashList.some((t) => isSourcePlacement(t.placement) && t.placement.sourceId === p.sourceId)));
      if (!data.sourceBoardIds[p.sourceId] || wasInTrash) {
        if (!data.sourceBoardIds[p.sourceId]) {
          data.sourceBoardIds[p.sourceId] = p.boardId;
        }
        if (data.sourceCustomDirs?.[p.sourceId] === undefined) {
          touchedSources.add(p.sourceId);
        }
      }
    }
    final.set(p.id, p);
  }

  const removedPlacements: Placement[] = [];
  for (const id of removed) {
    const p = original.get(id);
    if (!p || p.boardId !== a.boardId) throw Error("Placement missing/wrong board");
    removedPlacements.push(p);
    final.delete(id);
  }

  for (const [id, p] of final) {
    if (p.boardId !== a.boardId || !p.frameId) continue;
    if (removed.has(p.frameId)) {
      const detached = { ...p };
      delete detached.frameId;
      final.set(id, detached);
    } else if (!submitted.has(id)) {
      const beforeParent = original.get(p.frameId);
      const parent = final.get(p.frameId);
      if (
        beforeParent &&
        parent &&
        (parent.x !== beforeParent.x || parent.y !== beforeParent.y)
      ) {
        final.set(id, {
          ...p,
          x: p.x + parent.x - beforeParent.x,
          y: p.y + parent.y - beforeParent.y,
        });
      }
    }
  }

  for (const p of final.values()) {
    if (p.boardId !== a.boardId || !p.frameId) continue;
    const parent = final.get(p.frameId);
    if (p.frame || p.id === p.frameId || !parent?.frame || parent.boardId !== p.boardId) {
      throw Error("Invalid Frame membership");
    }
  }

  for (const [id, p] of final) {
    const before = original.get(id);
    // Same object reference => identical canonical form; only re-serialize real candidates.
    if (before === p) continue;
    if (canonical(before ?? null) !== canonical(p)) trackPut("placements", id, p);
  }
  const removedRelations: Relation[] = [];
  for (const id of removed) {
    for (const e of data.snapshot.relations.filter((r) => r.from === id || r.to === id)) {
      removedRelations.push(e);
      trackPut("relations", e.id, null);
    }
    trackPut("placements", id, null);
  }
  const autoRemovedRelIds = new Set(removedRelations.map((r) => r.id));
  if (a.trashReason === "delete" && removedPlacements.length > 0) {
    recordTrashedPlacements(data, board, removedPlacements, removedRelations);
    for (const p of removedPlacements) {
      if (isSourcePlacement(p) && data.sourceCustomDirs?.[p.sourceId] === undefined) {
        touchedSources.add(p.sourceId);
      }
    }
  }
  for (const id of a.removeRelations ?? []) {
    if (autoRemovedRelIds.has(id)) continue;
    const e = getEntity<Relation>(data, "relations", id);
    if (!e || e.boardId !== a.boardId) throw Error("Relation missing/wrong board");
    trackPut("relations", id, null);
  }
  for (const e of a.relations ?? []) {
    const before = getEntity<Relation>(data, "relations", e.id);
    if (before && before.boardId !== a.boardId) throw Error("Cross-board relation");
    if (
      e.from === e.to ||
      [e.from, e.to].some((nid) => {
        const node = final.get(nid);
        return !node || node.boardId !== a.boardId || !!node.frame;
      })
    ) {
      throw Error("Invalid endpoints");
    }
    if (
      data.snapshot.relations.some(
        (r) =>
          r.id !== e.id && r.boardId === a.boardId && r.from === e.from && r.to === e.to,
      )
    ) {
      throw Error("Duplicate relation");
    }
    trackPut("relations", e.id, e);
  }

  if (dirtyCount === 0) {
    revisions[`board:${a.boardId}`] = board.revision;
    return { noOp: true, pureLayoutMove: false };
  }
  const boardRev = board.revision + 1;
  put("boards", a.boardId, { ...board, revision: boardRev });
  revisions[`board:${a.boardId}`] = boardRev;
  return { noOp: false, pureLayoutMove: allPreExistingSameFrame && !a.removePlacements?.length && !a.relations?.length && !a.removeRelations?.length };
}

function nextLedgerSeq(ledger: PersistedState["ledger"]): number {
  let maxSeq = Object.keys(ledger).length;
  for (const entry of Object.values(ledger)) {
    if (typeof entry?.seq === "number" && entry.seq > maxSeq) maxSeq = entry.seq;
  }
  return maxSeq + 1;
}

export async function executeVaultCommand(
  ctx: CommandExecutionContext,
  raw: unknown,
): Promise<Result> {
  validateCommand(raw);
  const c = raw as Command;
  const rawFingerprint = canonical(c.action);
  const fingerprint = compactLedgerFingerprint(rawFingerprint);
  const cachedEphemeral = ctx.ephemeralCommandCache.get(c.commandId);
  if (cachedEphemeral) {
    if (
      cachedEphemeral.fingerprint !== fingerprint &&
      cachedEphemeral.fingerprint !== rawFingerprint
    ) {
      throw Error("Command identity conflict");
    }
    return cachedEphemeral.result;
  }
  const existing = ctx.data.ledger[c.commandId];
  if (existing) {
    if (existing.fingerprint !== fingerprint && existing.fingerprint !== rawFingerprint) {
      throw Error("Command identity conflict");
    }
    return existing.result;
  }

  const check: CheckRevisionFn = (scope, id) => {
    const table: Table =
      scope === "board" ? "boards" : scope === "source" ? "sources" : "views";
    const item = getEntity<Board | Source | View>(ctx.data, table, id);
    const rev = item?.revision ?? 0;
    const key = `${scope}:${id}`;
    if (c.expected[key] !== rev) throw Error(`Revision conflict ${key}; actual ${rev}`);
    return rev;
  };

  if (c.action.type === "view.set") {
    return executeViewSetCommand(ctx.data, ctx.ephemeralCommandCache, ctx.scheduleViewSave, c, fingerprint, check);
  }

  const beforeRollback = {
    ledger: { ...ctx.data.ledger },
    sourceNotePaths: { ...ctx.data.sourceNotePaths },
    sourceBoardIds: ctx.data.sourceBoardIds ? { ...ctx.data.sourceBoardIds } : undefined,
    sourceCustomDirs: ctx.data.sourceCustomDirs ? { ...ctx.data.sourceCustomDirs } : undefined,
    trashedPlacements: ctx.data.trashedPlacements ? [...ctx.data.trashedPlacements] : undefined,
  };
  const changes: LedgerChange[] = [];
  const changeIndices: number[] = [];
  const revisions: Record<string, number> = {};
  const touchedSources = new Set<string>();

  const tableIndex = createTableIndexer();
  const put: PutEntityFn = (table, id, after) => {
    const list = tableList(ctx.data, table);
    const beforeIndex = tableIndex.indexOf(table, list, id);
    const before = beforeIndex >= 0 ? list[beforeIndex] : null;
    const storedAfter = after === null ? null : cloneClean(after);
    changes.push({ table, id, before, after: storedAfter });
    changeIndices.push(beforeIndex);
    if (storedAfter === null) {
      if (beforeIndex >= 0) {
        list.splice(beforeIndex, 1);
        tableIndex.spliced(table);
      }
    } else if (beforeIndex >= 0) {
      list[beforeIndex] = storedAfter;
    } else {
      list.push(storedAfter);
      tableIndex.pushed(table, list, id);
    }
    if (table === "sources") touchedSources.add(id);
  };

  const completedDiskMoves: DiskMoveRecord[] = [];
  const notesRootDir = ctx.notesRootDir ?? "Youjula Workbench/画板";
  let deletePlan: BoardDeletePlan | null = null;
  let layoutOutcome: { noOp: boolean; pureLayoutMove: boolean } | null = null;

  try {
    const a = c.action;
    if (a.type === "board.create") {
      if (getEntity(ctx.data, "boards", a.id)) throw Error("Board exists");
      if (a.exampleCoverId === undefined) {
        put("boards", a.id, { id: a.id, title: a.title, revision: 0 });
      } else {
        const example = a.exampleKey ?? "lunar-podcast"; // v1.0.3 commands only carried a cover.
        if (ctx.data.snapshot.boards.some((b) => b.example === example && b.exampleLanguage === a.exampleLanguage)) {
          throw Error("示例画板已创建，请重新打开");
        }
        validateCoverImageAttachment(ctx.data, a.exampleCoverId, "示例画板封面");
        put("boards", a.id, { id: a.id, title: a.title, revision: 0, example,
          ...(a.exampleLanguage ? { exampleLanguage: a.exampleLanguage } : {}) });
        // Commit the template in this board's transaction, including Markdown rollback.
        const { sources, layout } = buildExampleBoard(example, a.id, a.exampleCoverId, a.exampleLanguage);
        for (const source of sources) {
          validateCommand({ ...c, action: source });
          applySourceMutation(ctx.data, source, check, put, revisions);
        }
        validateCommand({ ...c, action: layout });
        applyLayoutPatch(ctx.data, layout, check, put, revisions, touchedSources, new Set(sources.map((s) => s.id)));
      }
    } else if (a.type === "board.rename") {
      const b = getEntity<Board>(ctx.data, "boards", a.id);
      if (!b) throw Error("Board missing");
      check("board", a.id);
      const rev = b.revision + 1;
      put("boards", a.id, { ...b, title: a.title, revision: rev });
      revisions[`board:${a.id}`] = rev;
      validateSubtreePathBudgets(ctx.data, notesRootDir, [a.id]);
      collectDescendantSources(ctx.data, a.id, touchedSources);
    } else if (a.type === "subboard.create") {
      applySubboardCreate(ctx.data, notesRootDir, a, check, put, revisions);
    } else if (a.type === "board.update") {
      applyBoardUpdate(ctx.data, notesRootDir, a, check, put, revisions, touchedSources);
    } else if (a.type === "board.delete") {
      deletePlan = prepareBoardDelete(ctx.data, notesRootDir, a, check, put, revisions, touchedSources, c.expected);
    } else if (a.type === "subboard.pack") {
      applySubboardPack(ctx.data, notesRootDir, a, check, put, revisions, touchedSources);
    } else if (a.type === "source.create" || a.type === "source.update") {
      applySourceMutation(ctx.data, a, check, put, revisions);
    } else if (a.type === "layout.patch") {
      layoutOutcome = applyLayoutPatch(ctx.data, a, check, put, revisions, touchedSources);
    } else if (a.type === "answer.excerpt") {
      applyAnswerExcerpt(ctx.data, a, check, put, revisions);
    } else if (a.type === "cards.create") {
      applyCardsCreate(ctx.data, a, check, put, revisions);
    } else if (a.type === "cards.duplicate") {
      layoutOutcome = applyCardsDuplicate(ctx.data, a, check, put, revisions, (p, skip) => applyLayoutPatch(ctx.data, p, check, put, revisions, touchedSources, skip));
    } else if (a.type === "undo") {
      applyUndo(ctx.data, a.targetId, check, put, revisions, touchedSources);
    } else {
      throw Error(`Unsupported action in Stage 1: ${(a as { type?: string }).type}`);
    }

    if (layoutOutcome?.noOp) {
      const noOpRes: Result = { commandId: c.commandId, generation: c.generation, status: "committed", revisions };
      return cacheEphemeralResult(ctx.ephemeralCommandCache, c.commandId, fingerprint, noOpRes);
    }

    for (const sourceId of touchedSources) {
      await ctx.syncSourceMarkdown(sourceId, (move) => completedDiskMoves.push(move));
    }
    if (deletePlan) await finishBoardDelete(ctx, deletePlan);

    const result: Result = { commandId: c.commandId, generation: c.generation, status: "committed", revisions };
    const ledgerBeforePrune = { ...ctx.data.ledger };
    const versionsBeforePrune = ctx.data.snapshot.versions;
    const slimChanges = a.type === "board.delete" ? [] : compactLedgerChanges(changes).changes;
    ctx.data.ledger[c.commandId] = { commandId: c.commandId, fingerprint, result, changes: slimChanges, seq: nextLedgerSeq(ctx.data.ledger) };
    pruneLedger(ctx.data);
    const didPruneVersions = pruneUnreferencedVersions(ctx.data);
    const touchedViews = changes.some((ch) => ch.table === "views") || Boolean(deletePlan);
    try {
      if (layoutOutcome?.pureLayoutMove && touchedSources.size === 0 && !didPruneVersions) {
        ctx.scheduleLayoutSave();
      } else {
        await ctx.saveState();
      }
      if (touchedViews) await ctx.saveViewState();
    } catch (saveErr) {
      ctx.data.ledger = ledgerBeforePrune;
      if (didPruneVersions) {
        ctx.data.snapshot.versions = versionsBeforePrune;
      }
      throw saveErr;
    }
    return result;
  } catch (err) {
    if (completedDiskMoves.length && ctx.rollbackDiskMoves) {
      await ctx.rollbackDiskMoves(completedDiskMoves).catch(() => {});
    }
    for (let i = changes.length - 1; i >= 0; i--) {
      const ch = changes[i];
      const beforeIndex = changeIndices[i];
      const list = tableList(ctx.data, ch.table);
      const curIdx = list.findIndex((item) => item.id === ch.id);
      if (ch.before === null) {
        if (curIdx >= 0) list.splice(curIdx, 1);
      } else if (curIdx >= 0) {
        list[curIdx] = ch.before;
      } else if (beforeIndex >= 0 && beforeIndex <= list.length) {
        list.splice(beforeIndex, 0, ch.before);
      } else {
        list.push(ch.before);
      }
    }
    ctx.data.ledger = beforeRollback.ledger;
    ctx.data.sourceNotePaths = beforeRollback.sourceNotePaths;
    ctx.data.sourceBoardIds = beforeRollback.sourceBoardIds;
    ctx.data.sourceCustomDirs = beforeRollback.sourceCustomDirs;
    ctx.data.trashedPlacements = beforeRollback.trashedPlacements;
    const rejected: Result = {
      commandId: c.commandId,
      generation: c.generation,
      status: "rejected",
      revisions: {},
      error: err instanceof Error ? err.message : String(err),
    };
    const catchLedgerBackup = { ...ctx.data.ledger };
    const catchVersionsBackup = ctx.data.snapshot.versions;
    ctx.data.ledger[c.commandId] = { commandId: c.commandId, fingerprint, result: rejected, changes: [], seq: nextLedgerSeq(ctx.data.ledger) };
    pruneLedger(ctx.data);
    const didCatchPruneVersions = pruneUnreferencedVersions(ctx.data);
    try {
      await ctx.saveState();
    } catch (saveErr) {
      ctx.data.ledger = catchLedgerBackup;
      if (didCatchPruneVersions) {
        ctx.data.snapshot.versions = catchVersionsBackup;
      }
      throw saveErr;
    }
    return rejected;
  }
}
