import type { Board, Command, FileMetadata, Placement, Relation, Source, Version } from "../../core/domain.ts";
import { getEntity, type Entity, type PersistedState, type Table } from "./vault-types.ts";

type CheckRevisionFn = (scope: "board" | "source" | "view", id: string) => number;
type PutEntityFn = (table: Table, id: string, after: Entity | null) => void;

export function applySourceMutation(
  data: PersistedState,
  a: Extract<Command["action"], { type: "source.create" | "source.update" }>,
  check: CheckRevisionFn,
  put: PutEntityFn,
  revisions: Record<string, number>,
): void {
  const s = getEntity<Source>(data, "sources", a.id);
  if (a.type === "source.create" && s) throw Error("Source exists");
  if (a.type === "source.update" && !s) throw Error("Source missing");
  if (s) check("source", s.id);
  if (a.type === "source.update" && a.linkTarget) {
    const p = getEntity<Placement>(data, "placements", a.linkTarget.placementId);
    if (!p || p.boardId !== a.linkTarget.boardId || p.sourceId !== a.id || p.versionId) {
      throw Error("原链接摆放已删除或改变，未写入旧预览");
    }
  }
  const prev = s ? getEntity<Version>(data, "versions", s.versionId) : undefined;
  const attachmentId = a.attachmentId ?? prev?.attachmentId;
  const kind = s?.kind ?? (a as { kind: string }).kind;
  if (kind === "frame" || kind === "subboard") {
    throw Error(`${kind} is a container/portal, not a Source`);
  }

  let file: FileMetadata | undefined = prev?.file;
  if (attachmentId) {
    const att = data.attachments[attachmentId];
    if (!att) throw Error("Attachment missing");
    file = {
      schemaVersion: 1,
      mime: att.mime,
      name: a.attachmentId ? a.title : (prev?.file?.name ?? a.title),
      size: att.size,
    };
  }

  const link = a.link ?? prev?.link;
  if (kind === "link" && !link) throw Error("Link metadata required");
  if (link && kind !== "link") throw Error("Link payload requires link kind");
  if (prev?.link && link?.originalUrl !== prev.link.originalUrl) {
    throw Error("Original link identity cannot change");
  }
  if (link) {
    const refIds = [link.coverId, link.manualCoverId, ...(link.imageIds ?? [])].filter(
      (id): id is string => Boolean(id),
    );
    for (const refId of refIds) {
      if (!data.attachments[refId]) {
        throw Error("链接封面或图片附件缺失");
      }
    }
  }

  const versionId = globalThis.crypto.randomUUID();
  put("versions", versionId, {
    id: versionId,
    sourceId: a.id,
    title: a.title,
    text: a.text,
    ...(attachmentId ? { attachmentId } : {}),
    ...(file ? { file } : {}),
    ...(link ? { link } : {}),
    ...(prev?.citation ? { citation: prev.citation } : {}),
  });
  const rev = (s?.revision ?? 0) + 1;
  put("sources", a.id, { id: a.id, kind, revision: rev, versionId });
  revisions[`source:${a.id}`] = rev;
}

export function applyAnswerExcerpt(
  data: PersistedState,
  a: Extract<Command["action"], { type: "answer.excerpt" }>,
  check: CheckRevisionFn,
  put: PutEntityFn,
  revisions: Record<string, number>,
): void {
  const board = getEntity<Board>(data, "boards", a.placement.boardId);
  if (!board) throw Error("Board missing");
  if (getEntity(data, "sources", a.id)) throw Error("Source exists");
  if (getEntity(data, "placements", a.placement.id)) throw Error("Placement exists");
  check("board", a.placement.boardId);

  const versionId = globalThis.crypto.randomUUID();
  put("versions", versionId, {
    id: versionId,
    sourceId: a.id,
    title: a.title,
    text: a.citation.text,
    citation: a.citation,
  });
  put("sources", a.id, { id: a.id, kind: "citation", revision: 1, versionId });
  data.sourceBoardIds ??= {};
  data.sourceBoardIds[a.id] = a.placement.boardId;
  put("placements", a.placement.id, a.placement);

  const boardRev = board.revision + 1;
  put("boards", a.placement.boardId, { ...board, revision: boardRev });
  revisions[`board:${a.placement.boardId}`] = boardRev;
  revisions[`source:${a.id}`] = 1;
}

export function applyCardsCreate(
  data: PersistedState,
  a: Extract<Command["action"], { type: "cards.create" }>,
  check: CheckRevisionFn,
  put: PutEntityFn,
  revisions: Record<string, number>,
): void {
  const board = getEntity<Board>(data, "boards", a.boardId);
  if (!board) throw Error("Board missing");
  check("board", a.boardId);

  const seenSourceIds = new Set<string>();
  const seenPlacementIds = new Set<string>();
  for (const item of a.items) {
    if (seenSourceIds.has(item.id) || getEntity(data, "sources", item.id)) {
      throw Error(
        seenSourceIds.has(item.id) ? "Duplicate batch source id" : "Source exists",
      );
    }
    if (
      seenPlacementIds.has(item.placement.id) ||
      getEntity(data, "placements", item.placement.id)
    ) {
      throw Error(
        seenPlacementIds.has(item.placement.id)
          ? "Duplicate batch placement id"
          : "Placement exists",
      );
    }
    seenSourceIds.add(item.id);
    seenPlacementIds.add(item.placement.id);
  }

  const finalPlacements = new Map<string, Placement>(
    (data.snapshot.placements ?? [])
      .filter((p) => p.boardId === a.boardId)
      .map((p) => [p.id, p]),
  );
  const removedPlacements: Placement[] = [];
  const removedSet = new Set(a.removePlacements ?? []);
  for (const remId of removedSet) {
    const remPl = finalPlacements.get(remId);
    if (!remPl || remPl.boardId !== a.boardId) {
      throw Error("Placement missing/wrong board");
    }
    if (remPl.frame || remPl.subBoardId) {
      throw Error("Cannot replace frame or subboard placement");
    }
    removedPlacements.push(remPl);
    finalPlacements.delete(remId);
  }

  data.sourceBoardIds ??= {};
  for (const item of a.items) {
    const versionId = globalThis.crypto.randomUUID();
    put("versions", versionId, {
      id: versionId,
      sourceId: item.id,
      title: item.title,
      text: item.text,
    });
    put("sources", item.id, { id: item.id, kind: item.kind, revision: 1, versionId });
    data.sourceBoardIds[item.id] = a.boardId;
    put("placements", item.placement.id, item.placement);
    finalPlacements.set(item.placement.id, item.placement);
    revisions[`source:${item.id}`] = 1;
  }

  if (removedSet.size > 0) {
    for (const remId of removedSet) {
      for (const rel of data.snapshot.relations.filter(
        (r) => r.from === remId || r.to === remId,
      )) {
        put("relations", rel.id, null);
      }
      put("placements", remId, null);
    }
    const candidateOrphanSources = new Set<string>();
    for (const remPl of removedPlacements) {
      if (!remPl.frame && !remPl.subBoardId && remPl.sourceId) {
        candidateOrphanSources.add(remPl.sourceId);
      }
    }
    for (const sid of candidateOrphanSources) {
      if (data.sourceCustomDirs?.[sid] !== undefined) continue;
      const stillPlaced = data.snapshot.placements.some(
        (p) => !p.frame && !p.subBoardId && p.sourceId === sid,
      );
      if (stillPlaced) continue;
      const inTrash = (data.trashedPlacements ?? []).some(
        (t) => !t.placement.frame && !t.placement.subBoardId && t.placement.sourceId === sid,
      );
      if (inTrash) continue;
      if (getEntity(data, "sources", sid)) {
        put("sources", sid, null);
      }
    }
  }

  const activeRelations = data.snapshot.relations.filter(
    (r) => !removedSet.has(r.from) && !removedSet.has(r.to),
  );
  const batchPairs = new Set<string>();
  for (const e of a.relations ?? []) {
    const existingRel = getEntity<Relation>(data, "relations", e.id);
    if (existingRel && existingRel.boardId !== a.boardId) {
      throw Error("Cross-board relation");
    }
    const fromPl = finalPlacements.get(e.from);
    const toPl = finalPlacements.get(e.to);
    if (
      e.boardId !== a.boardId ||
      e.from === e.to ||
      !fromPl ||
      !toPl ||
      Boolean(fromPl.frame) ||
      Boolean(toPl.frame)
    ) {
      throw Error("Invalid endpoints");
    }
    const pairKey = `${e.from}->${e.to}`;
    if (
      batchPairs.has(pairKey) ||
      activeRelations.some(
        (r) => r.id !== e.id && r.boardId === a.boardId && r.from === e.from && r.to === e.to,
      )
    ) {
      throw Error("Duplicate relation");
    }
    batchPairs.add(pairKey);
    put("relations", e.id, e);
  }

  const boardRev = board.revision + 1;
  put("boards", a.boardId, { ...board, revision: boardRev });
  revisions[`board:${a.boardId}`] = boardRev;
}

export function applyCardsDuplicate(
  data: PersistedState,
  a: Extract<Command["action"], { type: "cards.duplicate" }>,
  check: CheckRevisionFn,
  put: PutEntityFn,
  revisions: Record<string, number>,
  patchLayout: (
    patch: Extract<Command["action"], { type: "layout.patch" }>,
    skipSourceCheck: ReadonlySet<string>,
  ) => { noOp: boolean; pureLayoutMove: boolean },
): { noOp: boolean; pureLayoutMove: boolean } {
  const board = getEntity<Board>(data, "boards", a.boardId);
  if (!board) throw Error("Board missing");
  check("board", a.boardId);

  const newlyCreated = new Set<string>();
  data.sourceBoardIds ??= {};
  for (const item of a.clonedSources) {
    if (newlyCreated.has(item.id) || getEntity(data, "sources", item.id)) {
      throw Error(
        newlyCreated.has(item.id) ? "Duplicate cloned source id" : "Source exists",
      );
    }
    const versionId = globalThis.crypto.randomUUID();
    put("versions", versionId, {
      id: versionId,
      sourceId: item.id,
      title: item.title,
      text: item.text,
    });
    put("sources", item.id, { id: item.id, kind: item.kind, revision: 1, versionId });
    data.sourceBoardIds[item.id] = a.boardId;
    revisions[`source:${item.id}`] = 1;
    newlyCreated.add(item.id);
  }
  return patchLayout(
    {
      type: "layout.patch",
      boardId: a.boardId,
      placements: a.placements,
      relations: a.relations,
    },
    newlyCreated,
  );
}
