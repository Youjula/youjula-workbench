import { runtimeTimers } from "../../shared/index.ts";
import {
  getBoardDepth,
  getDescendantBoardIds,
  getSubtreeMaxHeight,
  hasLiveSubBoardPortal,
  isSourcePlacement,
  MAX_SUBBOARD_DEPTH,
  MAX_SUBBOARD_REL_MD_PATH,
  type Board,
  type Command,
  type Placement,
  type Relation,
  type Source,
  type Version,
} from "../../core/domain.ts";
import { boardRelativeDir, trashNotesRootDir } from "./markdown-codec.ts";
import { removeTrashedBySubBoardId } from "./trash-store.ts";
import type { CheckRevisionFn, PutEntityFn } from "./undo-executor.ts";
import {
  getEntity,
  normalizeRelPath,
  sanitizeFilename,
  type DiskMoveRecord,
  type PersistedState,
  type VaultPort,
} from "./vault-types.ts";

const WORST_CASE_NOTE_FILENAME_LEN = 54;
const ALLOWED_COVER_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/avif",
  "image/bmp",
  "image/x-icon",
]);

export function collectDescendantSources(
  data: PersistedState,
  boardId: string,
  out = new Set<string>(),
): Set<string> {
  const descendantSet = new Set(getDescendantBoardIds(data.snapshot.boards, boardId));
  for (const [sid, bid] of Object.entries(data.sourceBoardIds ?? {})) {
    if (descendantSet.has(bid)) {
      out.add(sid);
    }
  }
  return out;
}

export function validateSubtreePathBudgets(
  data: PersistedState,
  notesRootDir: string,
  rootBoardIds: string[],
): void {
  const rootNorm = normalizeRelPath(notesRootDir);
  const trashNorm = trashNotesRootDir(notesRootDir);
  const boardFileMaxLen = new Map<string, number>();

  for (const [sid, bid] of Object.entries(data.sourceBoardIds ?? {})) {
    if (data.sourceCustomDirs?.[sid] !== undefined) continue;
    const src = getEntity<Source>(data, "sources", sid);
    const ver = src ? getEntity<Version>(data, "versions", src.versionId) : undefined;
    const title = sanitizeFilename(
      ver?.link?.displayTitle || ver?.title || src?.kind || "",
      src?.kind || "note",
    );
    const len = title.length + 14; // optional " (8hexId).md"
    boardFileMaxLen.set(bid, Math.max(boardFileMaxLen.get(bid) ?? 0, len));
  }

  for (const rootId of rootBoardIds) {
    for (const bid of getDescendantBoardIds(data.snapshot.boards, rootId)) {
      const rel = boardRelativeDir(data, bid);
      if (!rel) continue;
      const suffixLen = boardFileMaxLen.get(bid) ?? WORST_CASE_NOTE_FILENAME_LEN;
      const activeLen = `${rootNorm}/${rel}`.length + 1 + suffixLen;
      const trashLen = `${trashNorm}/${rel}`.length + 1 + suffixLen;
      if (Math.max(activeLen, trashLen) > MAX_SUBBOARD_REL_MD_PATH) {
        throw Error("子画板层级路径过长，请缩短画板名称后重试");
      }
    }
  }
}

export function validateCoverImageAttachment(
  data: PersistedState,
  attachmentId: string,
  label = "子画板封面",
): void {
  const att = data.attachments[attachmentId];
  if (!att) throw Error(`${label}附件缺失`);
  if (!ALLOWED_COVER_MIMES.has(att.mime)) {
    throw Error(`${label}仅支持 PNG、JPEG 或 WebP 图片`);
  }
}

export function validateSubboardPortalInPatch(
  data: PersistedState,
  boardId: string,
  p: Placement,
  before: Placement | undefined,
  check: CheckRevisionFn,
): void {
  const childId = p.subBoardId!;
  const child = getEntity<Board>(data, "boards", childId);
  if (!child || child.parentBoardId !== boardId) {
    throw Error("子画板不存在或父子层级不匹配");
  }
  if (!before) {
    if (hasLiveSubBoardPortal(data.snapshot.placements, childId)) {
      throw Error("该子画板已存在入口卡片，不能重复创建");
    }
    check("board", childId);
  }
  removeTrashedBySubBoardId(data, childId);
}

export function applySubboardCreate(
  data: PersistedState,
  notesRootDir: string,
  a: Extract<Command["action"], { type: "subboard.create" }>,
  check: CheckRevisionFn,
  put: PutEntityFn,
  revisions: Record<string, number>,
): void {
  const parent = getEntity<Board>(data, "boards", a.boardId);
  if (!parent) throw Error("Board missing");
  check("board", a.boardId);
  if (getBoardDepth(data.snapshot.boards, a.boardId) >= MAX_SUBBOARD_DEPTH) {
    throw Error("子画板最多支持 4 级嵌套，当前已达上限");
  }
  if (getEntity(data, "boards", a.subBoard.id)) throw Error("Board exists");
  if (getEntity(data, "placements", a.placement.id)) throw Error("Placement exists");
  if (a.subBoard.coverAttachmentId) {
    validateCoverImageAttachment(data, a.subBoard.coverAttachmentId);
  }
  if (a.placement.frameId) {
    const framePl = getEntity<Placement>(data, "placements", a.placement.frameId);
    if (!framePl?.frame || framePl.boardId !== a.boardId) {
      throw Error("Invalid Frame membership");
    }
  }

  put("boards", a.subBoard.id, {
    id: a.subBoard.id,
    title: a.subBoard.title.trim(),
    revision: 0,
    parentBoardId: a.boardId,
    ...(a.subBoard.icon ? { icon: a.subBoard.icon } : {}),
    ...(a.subBoard.accent ? { accent: a.subBoard.accent } : {}),
    ...(a.subBoard.coverAttachmentId
      ? { coverAttachmentId: a.subBoard.coverAttachmentId }
      : {}),
    ...(a.subBoard.coverPreset ? { coverPreset: a.subBoard.coverPreset } : {}),
    ...(a.subBoard.coverStyle ? { coverStyle: a.subBoard.coverStyle } : {}),
  });
  validateSubtreePathBudgets(data, notesRootDir, [a.subBoard.id]);
  put("placements", a.placement.id, a.placement);

  const parentRev = parent.revision + 1;
  put("boards", a.boardId, { ...parent, revision: parentRev });
  revisions[`board:${a.boardId}`] = parentRev;
  revisions[`board:${a.subBoard.id}`] = 0;
}

export function applyBoardUpdate(
  data: PersistedState,
  notesRootDir: string,
  a: Extract<Command["action"], { type: "board.update" }>,
  check: CheckRevisionFn,
  put: PutEntityFn,
  revisions: Record<string, number>,
  touchedSources: Set<string>,
): void {
  const board = getEntity<Board>(data, "boards", a.id);
  if (!board) throw Error("Board missing");
  check("board", a.id);
  if (a.coverAttachmentId) {
    validateCoverImageAttachment(data, a.coverAttachmentId);
  }
  const next: Board = {
    ...board,
    ...(a.title !== undefined ? { title: a.title.trim() } : {}),
    ...(a.icon !== undefined ? { icon: a.icon } : {}),
    ...(a.accent !== undefined ? { accent: a.accent } : {}),
    ...(a.coverStyle !== undefined ? { coverStyle: a.coverStyle } : {}),
  };
  if (a.coverAttachmentId === null) delete next.coverAttachmentId;
  else if (a.coverAttachmentId !== undefined) next.coverAttachmentId = a.coverAttachmentId;
  if (a.coverPreset === null) delete next.coverPreset;
  else if (a.coverPreset !== undefined) next.coverPreset = a.coverPreset;

  const rev = board.revision + 1;
  put("boards", a.id, { ...next, revision: rev });
  revisions[`board:${a.id}`] = rev;

  if (a.title !== undefined && next.title !== board.title) {
    validateSubtreePathBudgets(data, notesRootDir, [a.id]);
    collectDescendantSources(data, a.id, touchedSources);
  }
}

export function applySubboardPack(
  data: PersistedState,
  notesRootDir: string,
  a: Extract<Command["action"], { type: "subboard.pack" }>,
  check: CheckRevisionFn,
  put: PutEntityFn,
  revisions: Record<string, number>,
  touchedSources: Set<string>,
): void {
  const parent = getEntity<Board>(data, "boards", a.parentBoardId);
  if (!parent) throw Error("Board missing");
  check("board", a.parentBoardId);
  if (getEntity(data, "boards", a.subBoard.id)) throw Error("Board exists");
  if (getEntity(data, "placements", a.portalPlacement.id)) throw Error("Placement exists");

  const moveIdSet = new Set(a.movePlacementIds);
  const packedById = new Map(a.packedPlacements.map((p) => [p.id, p]));
  const movedOriginals: Placement[] = [];
  const reparentedChildren: Board[] = [];
  let maxReparentedHeight = -1;

  for (const pid of a.movePlacementIds) {
    const orig = getEntity<Placement>(data, "placements", pid);
    if (!orig || orig.boardId !== a.parentBoardId) {
      throw Error("Placement missing/wrong board");
    }
    const packed = packedById.get(pid);
    if (
      !packed ||
      packed.boardId !== a.subBoard.id ||
      Boolean(orig.frame) !== Boolean(packed.frame) ||
      orig.sourceId !== packed.sourceId ||
      (orig.subBoardId ?? "") !== (packed.subBoardId ?? "") ||
      orig.versionId !== packed.versionId
    ) {
      throw Error("Packed placement identity mismatch");
    }
    if (packed.frameId && !moveIdSet.has(packed.frameId)) {
      throw Error("External frameId must be stripped when packing");
    }
    if (orig.subBoardId) {
      const child = getEntity<Board>(data, "boards", orig.subBoardId);
      if (!child || child.parentBoardId !== a.parentBoardId) {
        throw Error("子画板不存在或父子层级不匹配");
      }
      check("board", child.id);
      reparentedChildren.push(child);
      const h = getSubtreeMaxHeight(data.snapshot.boards, child.id);
      if (h > maxReparentedHeight) maxReparentedHeight = h;
    }
    movedOriginals.push(orig);
  }

  for (const packed of a.packedPlacements) {
    if (!packed.frameId) continue;
    const parentFrame = packedById.get(packed.frameId);
    if (packed.frame || packed.id === packed.frameId || !parentFrame?.frame) {
      throw Error("Invalid Frame membership in packedPlacements");
    }
  }

  const newDepth = getBoardDepth(data.snapshot.boards, a.parentBoardId) + 1;
  const finalDepth =
    maxReparentedHeight >= 0 ? newDepth + 1 + maxReparentedHeight : newDepth;
  if (finalDepth > MAX_SUBBOARD_DEPTH) {
    throw Error("打包后子画板嵌套超过 4 级上限，请先调整层级");
  }

  if (a.portalPlacement.frameId) {
    const pf = getEntity<Placement>(data, "placements", a.portalPlacement.frameId);
    if (!pf?.frame || pf.boardId !== a.parentBoardId || moveIdSet.has(pf.id)) {
      throw Error("Invalid portal Frame membership");
    }
  }

  put("boards", a.subBoard.id, {
    id: a.subBoard.id,
    title: a.subBoard.title.trim(),
    revision: 0,
    parentBoardId: a.parentBoardId,
    ...(a.subBoard.icon ? { icon: a.subBoard.icon } : {}),
    ...(a.subBoard.accent ? { accent: a.subBoard.accent } : {}),
  });
  for (const child of reparentedChildren) {
    const rev = child.revision + 1;
    put("boards", child.id, { ...child, parentBoardId: a.subBoard.id, revision: rev });
    revisions[`board:${child.id}`] = rev;
  }
  validateSubtreePathBudgets(data, notesRootDir, [a.subBoard.id]);

  for (const packed of a.packedPlacements) {
    put("placements", packed.id, packed);
  }
  put("placements", a.portalPlacement.id, a.portalPlacement);
  for (const rp of a.parentReflowPlacements ?? []) {
    const before = getEntity<Placement>(data, "placements", rp.id);
    if (!before || before.boardId !== a.parentBoardId || moveIdSet.has(rp.id)) {
      throw Error("Invalid parentReflow placement");
    }
    if (
      Boolean(before.frame) !== Boolean(rp.frame) ||
      before.sourceId !== rp.sourceId ||
      (before.subBoardId ?? "") !== (rp.subBoardId ?? "")
    ) {
      throw Error("Parent reflow placement identity mismatch");
    }
    put("placements", rp.id, rp);
  }

  for (const rid of a.removeRelationIds) {
    const rel = getEntity<Relation>(data, "relations", rid);
    if (!rel || rel.boardId !== a.parentBoardId) throw Error("Relation missing/wrong board");
    put("relations", rid, null);
  }
  for (const rel of a.movedRelations) {
    const orig = getEntity<Relation>(data, "relations", rel.id);
    if (!orig || orig.boardId !== a.parentBoardId || rel.boardId !== a.subBoard.id) {
      throw Error("Invalid moved relation");
    }
    const aNode = packedById.get(rel.from);
    const bNode = packedById.get(rel.to);
    if (rel.from === rel.to || !aNode || !bNode || aNode.frame || bNode.frame) {
      throw Error("Invalid moved relation endpoints");
    }
    put("relations", rel.id, rel);
  }
  const parentPlacements = new Map(
    data.snapshot.placements
      .filter((p) => p.boardId === a.parentBoardId)
      .map((p) => [p.id, p]),
  );
  for (const rel of a.rewiredRelations) {
    if (rel.boardId !== a.parentBoardId || rel.from === rel.to) {
      throw Error("Invalid rewired relation");
    }
    const aNode = parentPlacements.get(rel.from);
    const bNode = parentPlacements.get(rel.to);
    if (!aNode || !bNode || aNode.frame || bNode.frame) {
      throw Error("Invalid rewired relation endpoints");
    }
    const dup = data.snapshot.relations.some(
      (r) =>
        r.id !== rel.id &&
        r.boardId === a.parentBoardId &&
        r.from === rel.from &&
        r.to === rel.to,
    );
    if (!dup) put("relations", rel.id, rel);
  }

  const remainingOnParent = new Set(
    data.snapshot.placements
      .filter((p) => p.boardId === a.parentBoardId && isSourcePlacement(p))
      .map((p) => p.sourceId),
  );
  data.sourceBoardIds ??= {};
  for (const orig of movedOriginals) {
    if (
      isSourcePlacement(orig) &&
      (!data.sourceBoardIds[orig.sourceId] ||
        data.sourceBoardIds[orig.sourceId] === a.parentBoardId) &&
      data.sourceCustomDirs?.[orig.sourceId] === undefined &&
      !remainingOnParent.has(orig.sourceId)
    ) {
      data.sourceBoardIds[orig.sourceId] = a.subBoard.id;
      touchedSources.add(orig.sourceId);
    }
  }
  for (const child of reparentedChildren) {
    collectDescendantSources(data, child.id, touchedSources);
  }

  const parentRev = parent.revision + 1;
  put("boards", a.parentBoardId, { ...parent, revision: parentRev });
  revisions[`board:${a.parentBoardId}`] = parentRev;
  revisions[`board:${a.subBoard.id}`] = 0;
}

export async function rollbackDiskMoves(
  port: VaultPort,
  internalRenames: Set<string>,
  moves: DiskMoveRecord[],
): Promise<void> {
  for (let i = moves.length - 1; i >= 0; i--) {
    const { from, to, prevRaw } = moves[i];
    try {
      if (!(await port.exists(to))) continue;
      if (!from) {
        if (prevRaw !== undefined) await port.writeText(to, prevRaw);
        else await port.remove(to);
      } else if (port.rename) {
        const key = `${normalizeRelPath(to)}\0${normalizeRelPath(from)}`;
        internalRenames.add(key);
        runtimeTimers.setTimeout(() => internalRenames.delete(key), 5000);
        await port.rename(to, from);
        if (prevRaw !== undefined) {
          await port.writeText(from, prevRaw);
        }
      } else {
        if (prevRaw !== undefined) {
          await port.writeText(from, prevRaw);
        }
        await port.remove(to);
      }
    } catch {
      // Best-effort reverse rollback for remaining files
    }
  }
}
