import {
  getBoardDepth,
  hasLiveSubBoardPortal,
  summarizeSubBoardSubtree,
  type Board,
} from "../../core/domain.ts";
import {
  cleanupEmptyDirectory,
  prepareBoardDelete,
  purgeLedgerForDeletedSubtree,
} from "./board-delete.ts";
import type { CheckRevisionFn, PutEntityFn } from "./undo-executor.ts";
import {
  getEntity,
  setEntity,
  type Entity,
  type PersistedState,
  type Table,
  type TrashedPlacement,
  type VaultPort,
} from "./vault-types.ts";

export async function emptyTrashSubBoards(
  data: PersistedState,
  port: VaultPort,
  items: readonly TrashedPlacement[],
  failedSourceIds: Set<string>,
  options?: {
    trashOrphanNotes?: boolean;
    deleteSubBoards?: boolean;
    notesRootDir?: string;
    onInvalidatePath?: (path: string) => void;
    syncSourceMarkdown?: (sourceId: string) => Promise<void>;
  },
): Promise<{
  trashedVaultFiles: number;
  protectedCustomNotes: number;
  purgedCommandIds: string[];
  deletedBoardIds: string[];
  failedSubBoardIds: Set<string>;
}> {
  const notesRootDir = options?.notesRootDir ?? "Youjula Workbench/画板";
  const subBoardItems = items.filter((item) => Boolean(item.placement?.subBoardId));
  if (subBoardItems.length === 0) {
    return {
      trashedVaultFiles: 0,
      protectedCustomNotes: 0,
      purgedCommandIds: [],
      deletedBoardIds: [],
      failedSubBoardIds: new Set(),
    };
  }

  // Sort deepest children first so nested empty sub-boards collapse cleanly bottom-up.
  const orderedSubIds = [...new Set(subBoardItems.map((i) => i.placement.subBoardId!))].sort(
    (a, b) =>
      getBoardDepth(data.snapshot.boards, b) -
      getBoardDepth(data.snapshot.boards, a),
  );

  let trashedVaultFiles = 0;
  let protectedCustomNotes = 0;
  const purgedCommandIdSet = new Set<string>();
  const deletedBoardIds: string[] = [];
  const failedSubBoardIds = new Set<string>();

  const noopCheck: CheckRevisionFn = () => 0;
  const directPut: PutEntityFn = (table: Table, id: string, after: Entity | null) => {
    setEntity(data, table, id, after);
  };

  for (const subBoardId of orderedSubIds) {
    const board = getEntity<Board>(data, "boards", subBoardId);
    if (!board) continue;
    if (hasLiveSubBoardPortal(data.snapshot.placements, subBoardId)) continue;

    const remainingTrash = items.filter(
      (item) =>
        (!item.placement.frame &&
          Boolean(item.placement.sourceId) &&
          failedSourceIds.has(item.placement.sourceId)) ||
        (Boolean(item.placement.subBoardId) &&
          failedSubBoardIds.has(item.placement.subBoardId!)),
    );
    const summary = summarizeSubBoardSubtree(
      data.snapshot,
      subBoardId,
      remainingTrash,
    );
    if (!summary.isEmpty && options?.deleteSubBoards !== true) {
      continue;
    }

    const descSet = new Set(summary.boardIds);
    const remainingRoots = data.snapshot.boards.filter(
      (b) => !b.parentBoardId && !descSet.has(b.id),
    );
    if (remainingRoots.length === 0) {
      continue;
    }

    // Trash exclusive managed notes BEFORE mutating snapshot so disk errors preserve state.
    if (options?.trashOrphanNotes === true && summary.exclusiveSourceIds.length > 0) {
      let failed = false;
      for (const sid of summary.exclusiveSourceIds) {
        if (data.sourceCustomDirs?.[sid] !== undefined) continue;
        const notePath = data.sourceNotePaths[sid];
        if (!notePath) continue;
        try {
          if (await port.exists(notePath)) {
            await (port.trash ? port.trash(notePath) : port.remove(notePath));
            trashedVaultFiles++;
            options.onInvalidatePath?.(notePath);
          }
        } catch {
          failed = true;
          break;
        }
      }
      if (failed) {
        failedSubBoardIds.add(subBoardId);
        continue;
      }
    }

    const touchedSources = new Set<string>();
    const revisions: Record<string, number> = {};
    const plan = prepareBoardDelete(
      data,
      notesRootDir,
      {
        type: "board.delete",
        boardId: subBoardId,
        trashOrphanNotes: options?.trashOrphanNotes === true,
      },
      noopCheck,
      directPut,
      revisions,
      touchedSources,
    );
    protectedCustomNotes += plan.protectedCustomNotes;
    deletedBoardIds.push(...plan.deletedBoardIds);

    if (options?.syncSourceMarkdown) {
      for (const sid of touchedSources) {
        await options.syncSourceMarkdown(sid);
      }
    }
    for (const dir of plan.candidateDirs) {
      await cleanupEmptyDirectory(port, dir).catch(() => {});
    }
    for (const cid of purgeLedgerForDeletedSubtree(
      data,
      plan.deletedBoardSet,
      plan.removedPlacementIds,
      plan.purgedSourceIds,
    )) {
      purgedCommandIdSet.add(cid);
    }
  }

  return {
    trashedVaultFiles,
    protectedCustomNotes,
    purgedCommandIds: [...purgedCommandIdSet],
    deletedBoardIds,
    failedSubBoardIds,
  };
}
