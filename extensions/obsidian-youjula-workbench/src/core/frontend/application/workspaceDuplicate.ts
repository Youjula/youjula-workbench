import { applyColumnReflow, COLUMN_LAYOUT, copyPositions } from "../../shared/domain/frames.ts";
import type { Card, Placement, Relation, Snapshot } from "../../shared/domain/model.ts";
import type { Action } from "../../shared/contracts/commands.ts";
import {
  captureCollection,
  formatCollectionPlainText,
  instantiateCollection,
  parseCollection,
  positionCollectionPlacements,
  type Collection,
} from "./collectionClipboard.ts";

export type DuplicateMode = "smart" | "reference";

export type DuplicateBuildContext = {
  state: Snapshot;
  boardId: string;
  workspaceId: string;
  gesturePlacements: Placement[];
  cards: readonly Card[];
  relations: readonly Relation[];
  readSourceText: (sourceId: string, fallback: string) => string;
  readSourceTitle: (sourceId: string, fallback: string) => string;
};

export function isClonableNoteKind(kind: string | undefined): kind is "note" | "checklist" {
  return kind === "note" || kind === "checklist";
}

function buildClonedSourcesForPlacements(
  placements: Placement[],
  state: Snapshot,
  readSourceText: (sourceId: string, fallback: string) => string,
  readSourceTitle: (sourceId: string, fallback: string) => string,
  mode: DuplicateMode,
  newId: () => string,
): {
  clonedSources: Array<{ id: string; kind: "note" | "checklist"; title: string; text: string }>;
  placements: Placement[];
} {
  if (mode === "reference") {
    return { clonedSources: [], placements };
  }
  const clonedSources: Array<{ id: string; kind: "note" | "checklist"; title: string; text: string }> = [];
  const nextPlacements = placements.map((p) => {
    if (p.frame || p.subBoardId) return p;
    const src = state.sources.find((s) => s.id === p.sourceId);
    if (!src || !isClonableNoteKind(src.kind)) return p;
    const ver = state.versions.find((v) => v.id === (p.versionId ?? src.versionId) && v.sourceId === src.id);
    const clonedId = newId();
    clonedSources.push({
      id: clonedId,
      kind: src.kind,
      title: readSourceTitle(src.id, ver?.title ?? "").slice(0, 200),
      text: readSourceText(src.id, ver?.text ?? ""),
    });
    const copy: Placement = { ...p, sourceId: clonedId };
    delete copy.versionId;
    return copy;
  });
  return { clonedSources, placements: nextPlacements };
}

export function buildCopySelectionPayload(
  ctx: DuplicateBuildContext,
  ids: string[],
): { plainText: string; json: string } | null {
  const value = captureCollection(ctx.state, ctx.boardId, ids, ctx.workspaceId);
  if (!value) return null;
  const json = JSON.stringify(value);
  parseCollection(json);
  const idSet = new Set(value.placements.map((p) => p.id));
  const selectedCards = ctx.cards.filter((c) => idSet.has(c.id));
  const plainText = formatCollectionPlainText(
    selectedCards,
    (card) => ctx.readSourceText(card.sourceId, card.text),
    (card) => ctx.readSourceTitle(card.sourceId, card.title),
  );
  return { plainText, json };
}

export function buildDuplicateAction(
  ctx: DuplicateBuildContext,
  ids: string[],
  options: {
    offset?: { x: number; y: number };
    inPlace?: boolean;
    mode?: DuplicateMode;
    newId?: () => string;
  } = {},
): {
  action: Action | null;
  newPlacementIds: string[];
  hasClonedSources: boolean;
  placements: Placement[];
  relations: Relation[];
} | null {
  const offset = options.offset ?? { x: 40, y: 40 };
  const inPlace = options.inPlace ?? true;
  const mode = options.mode ?? "smart";
  const newId = options.newId ?? (() => crypto.randomUUID());

  const collection = captureCollection(ctx.state, ctx.boardId, ids, ctx.workspaceId);
  if (!collection) return null;

  const boardPlacements = ctx.gesturePlacements.filter((p) => p.boardId === ctx.boardId);
  const frameById = new Map(
    boardPlacements.filter((p) => p.frame).map((p) => [p.id, p]),
  );
  const mapping = new Map(collection.placements.map((p) => [p.id, newId()]));

  const basePositions = inPlace
    ? boardPlacements
        .filter((p) => mapping.has(p.id))
        .map((p) => {
          const parentMovedWithSelection = Boolean(p.frameId && mapping.has(p.frameId));
          const parentFrame = p.frameId ? frameById.get(p.frameId) : undefined;
          const stayInColumn =
            !p.frame && !parentMovedWithSelection && parentFrame?.frame?.layout === "column";
          return {
            ...p,
            x: stayInColumn ? p.x : p.x + offset.x,
            y: stayInColumn ? p.y + 1 : p.y + offset.y,
          };
        })
    : copyPositions(boardPlacements, ids, offset).filter((p) => mapping.has(p.id));

  const mappedPlacements: Placement[] = basePositions.map((p) => {
    const nextFrameId = p.frameId
      ? (mapping.get(p.frameId) ?? (inPlace || !p.frame ? p.frameId : undefined))
      : undefined;
    const copy: Placement = {
      ...p,
      id: mapping.get(p.id)!,
    };
    if (nextFrameId) copy.frameId = nextFrameId;
    else delete copy.frameId;
    return copy;
  });

  const mappedRelations: Relation[] = ctx.relations
    .filter((e) => mapping.has(e.from) && mapping.has(e.to))
    .map((e) => ({
      ...e,
      id: newId(),
      from: mapping.get(e.from)!,
      to: mapping.get(e.to)!,
    }));

  if (!mappedPlacements.length) return null;

  const { clonedSources, placements: finalCopied } = buildClonedSourcesForPlacements(
    mappedPlacements,
    ctx.state,
    ctx.readSourceText,
    ctx.readSourceTitle,
    mode,
    newId,
  );
  const reflowed = applyColumnReflow(boardPlacements, finalCopied);
  const newPlacementIds = finalCopied.map((p) => p.id);

  if (clonedSources.length > 0) {
    return {
      action: {
        type: "cards.duplicate",
        boardId: ctx.boardId,
        clonedSources,
        placements: reflowed,
        ...(mappedRelations.length ? { relations: mappedRelations } : {}),
      },
      newPlacementIds,
      hasClonedSources: true,
      placements: reflowed,
      relations: mappedRelations,
    };
  }
  return {
    action: null,
    newPlacementIds,
    hasClonedSources: false,
    placements: reflowed,
    relations: mappedRelations,
  };
}

export function buildPastePlan(
  ctx: DuplicateBuildContext,
  value: Collection,
  targetPoint?: { x: number; y: number },
  activeColumnId?: string,
  newId: () => `${string}-${string}-${string}-${string}-${string}` = () =>
    crypto.randomUUID(),
): {
  action: Action | null;
  newPlacementIds: string[];
  hasClonedSources: boolean;
  placements: Placement[];
  relations: Relation[];
} {
  const { placements: rawPlacements, relations } = instantiateCollection(
    value,
    ctx.state,
    ctx.boardId,
    ctx.workspaceId,
    { x: 0, y: 0 },
    newId,
  );
  const boardPlacements = ctx.gesturePlacements.filter((p) => p.boardId === ctx.boardId);
  const activeCol = activeColumnId
    ? boardPlacements.find((p) => p.id === activeColumnId && p.frame?.layout === "column")
    : undefined;
  const canPasteIntoColumn =
    Boolean(activeCol) &&
    rawPlacements.every((p) => !p.frame && !p.subBoardId && !p.frameId);

  let positioned: Placement[];
  if (canPasteIntoColumn && activeCol) {
    const existingMembers = boardPlacements.filter(
      (p) => !p.frame && p.frameId === activeCol.id,
    );
    const baseBottom = existingMembers.reduce(
      (maxY, m) => Math.max(maxY, m.y + m.h),
      activeCol.y + COLUMN_LAYOUT.topPadding,
    );
    positioned = rawPlacements.map((p, idx) => ({
      ...p,
      frameId: activeCol.id,
      x: activeCol.x + COLUMN_LAYOUT.padX,
      y: baseBottom + COLUMN_LAYOUT.gap + idx * 2,
    }));
  } else {
    positioned = positionCollectionPlacements(rawPlacements, targetPoint, { x: 40, y: 40 });
  }

  const { clonedSources, placements: finalCopied } = buildClonedSourcesForPlacements(
    positioned,
    ctx.state,
    ctx.readSourceText,
    ctx.readSourceTitle,
    "smart",
    newId,
  );
  const reflowed = applyColumnReflow(boardPlacements, finalCopied);
  const newPlacementIds = finalCopied.map((p) => p.id);
  if (clonedSources.length > 0) {
    return {
      action: {
        type: "cards.duplicate",
        boardId: ctx.boardId,
        clonedSources,
        placements: reflowed,
        ...(relations.length ? { relations } : {}),
      },
      newPlacementIds,
      hasClonedSources: true,
      placements: reflowed,
      relations,
    };
  }
  return {
    action: null,
    newPlacementIds,
    hasClonedSources: false,
    placements: reflowed,
    relations,
  };
}
