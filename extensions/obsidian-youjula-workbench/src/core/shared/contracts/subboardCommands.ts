// yj-patch: contracts:subboardCommands
import type { Placement, Relation } from "../domain/model.ts";
import {
  SUBBOARD_ACCENTS,
  SUBBOARD_COVER_PRESETS,
  SUBBOARD_COVER_STYLES,
  SUBBOARD_ICONS,
  type SubBoardAccentId,
  type SubBoardCoverPresetId,
  type SubBoardCoverStyle,
  type SubBoardIconId,
} from "../domain/subboards.ts";

export type SubboardAction =
  | {
      type: "subboard.create";
      boardId: string;
      subBoard: {
        id: string;
        title: string;
        icon?: SubBoardIconId;
        accent?: SubBoardAccentId;
        coverAttachmentId?: string;
        coverPreset?: SubBoardCoverPresetId;
        coverStyle?: SubBoardCoverStyle;
      };
      placement: Placement;
    }
  | {
      type: "board.update";
      id: string;
      title?: string;
      icon?: SubBoardIconId;
      accent?: SubBoardAccentId;
      coverAttachmentId?: string | null;
      coverPreset?: SubBoardCoverPresetId | null;
      coverStyle?: SubBoardCoverStyle;
    }
  | {
      type: "subboard.pack";
      parentBoardId: string;
      subBoard: {
        id: string;
        title: string;
        icon?: SubBoardIconId;
        accent?: SubBoardAccentId;
      };
      portalPlacement: Placement;
      movePlacementIds: string[];
      packedPlacements: Placement[];
      movedRelations: Relation[];
      rewiredRelations: Relation[];
      removeRelationIds: string[];
      parentReflowPlacements?: Placement[];
    }
  | {
      type: "board.delete";
      boardId: string;
      trashOrphanNotes?: boolean;
    };

function assertInSet<T extends string>(
  value: unknown,
  allowed: readonly T[],
  label: string,
): asserts value is T {
  if (typeof value !== "string" || !(allowed as readonly string[]).includes(value)) {
    throw Error(`Invalid subboard ${label}`);
  }
}

export function validateSubboardPlacement(
  p: Placement,
  boardId: string,
  identifierFn: (v: unknown) => asserts v is string,
): void {
  if (
    p.sourceId !== "" ||
    p.frame !== undefined ||
    p.versionId !== undefined ||
    p.boardId !== boardId
  ) {
    throw Error("Invalid subboard portal placement");
  }
  identifierFn(p.subBoardId);
  if (p.subBoardId === boardId) {
    throw Error("Sub-board portal cannot reference its own board");
  }
}

export function validateSubboardAction<C extends { action: unknown }>(
  command: C,
  a: SubboardAction,
  identifierFn: (v: unknown) => asserts v is string,
  textFn: (v: unknown, max?: number) => asserts v is string,
  validateLayoutCommand: (synthetic: unknown) => void,
): void {
  if (a.type === "subboard.create") {
    identifierFn(a.boardId);
    if (!a.subBoard || typeof a.subBoard !== "object") {
      throw Error("Invalid subBoard payload");
    }
    identifierFn(a.subBoard.id);
    if (a.subBoard.id === a.boardId) throw Error("Sub-board ID cannot equal parent boardId");
    textFn(a.subBoard.title, 200);
    if (!a.subBoard.title.trim()) throw Error("Sub-board title required");
    if (a.subBoard.icon !== undefined) assertInSet(a.subBoard.icon, SUBBOARD_ICONS, "icon");
    if (a.subBoard.accent !== undefined) assertInSet(a.subBoard.accent, SUBBOARD_ACCENTS, "accent");
    if (a.subBoard.coverAttachmentId !== undefined) identifierFn(a.subBoard.coverAttachmentId);
    if (a.subBoard.coverPreset !== undefined) {
      assertInSet(a.subBoard.coverPreset, SUBBOARD_COVER_PRESETS, "coverPreset");
    }
    if (a.subBoard.coverStyle !== undefined) {
      assertInSet(a.subBoard.coverStyle, SUBBOARD_COVER_STYLES, "coverStyle");
    }
    if (!a.placement || a.placement.subBoardId !== a.subBoard.id) {
      throw Error("Portal placement must reference subBoard.id");
    }
    validateLayoutCommand({
      ...command,
      action: {
        type: "layout.patch",
        boardId: a.boardId,
        placements: [a.placement],
      },
    });
    return;
  }

  if (a.type === "board.update") {
    identifierFn(a.id);
    const hasField =
      a.title !== undefined ||
      a.icon !== undefined ||
      a.accent !== undefined ||
      a.coverAttachmentId !== undefined ||
      a.coverPreset !== undefined ||
      a.coverStyle !== undefined;
    if (!hasField) throw Error("Empty board update");
    if (a.title !== undefined) {
      textFn(a.title, 200);
      if (!a.title.trim()) throw Error("Board title required");
    }
    if (a.icon !== undefined) assertInSet(a.icon, SUBBOARD_ICONS, "icon");
    if (a.accent !== undefined) assertInSet(a.accent, SUBBOARD_ACCENTS, "accent");
    if (a.coverAttachmentId !== undefined && a.coverAttachmentId !== null) {
      identifierFn(a.coverAttachmentId);
    }
    if (a.coverPreset !== undefined && a.coverPreset !== null) {
      assertInSet(a.coverPreset, SUBBOARD_COVER_PRESETS, "coverPreset");
    }
    if (a.coverStyle !== undefined) {
      assertInSet(a.coverStyle, SUBBOARD_COVER_STYLES, "coverStyle");
    }
    return;
  }

  if (a.type === "board.delete") {
    identifierFn(a.boardId);
    if (
      a.trashOrphanNotes !== undefined &&
      typeof a.trashOrphanNotes !== "boolean"
    ) {
      throw Error("Invalid trashOrphanNotes flag");
    }
    return;
  }

  // a.type === "subboard.pack"
  identifierFn(a.parentBoardId);
  if (!a.subBoard || typeof a.subBoard !== "object") throw Error("Invalid subBoard payload");
  identifierFn(a.subBoard.id);
  if (a.subBoard.id === a.parentBoardId) throw Error("Sub-board ID cannot equal parentBoardId");
  textFn(a.subBoard.title, 200);
  if (!a.subBoard.title.trim()) throw Error("Sub-board title required");
  if (a.subBoard.icon !== undefined) assertInSet(a.subBoard.icon, SUBBOARD_ICONS, "icon");
  if (a.subBoard.accent !== undefined) assertInSet(a.subBoard.accent, SUBBOARD_ACCENTS, "accent");
  if (!a.portalPlacement || a.portalPlacement.subBoardId !== a.subBoard.id) {
    throw Error("Portal placement must reference subBoard.id");
  }
  if (
    !Array.isArray(a.movePlacementIds) ||
    !Array.isArray(a.packedPlacements) ||
    !Array.isArray(a.movedRelations) ||
    !Array.isArray(a.rewiredRelations) ||
    !Array.isArray(a.removeRelationIds) ||
    a.movePlacementIds.length < 1 ||
    a.movePlacementIds.length > 500 ||
    a.movePlacementIds.length !== a.packedPlacements.length
  ) {
    throw Error("Invalid pack placement selection");
  }
  const moveSet = new Set<string>();
  for (const pid of a.movePlacementIds) {
    identifierFn(pid);
    if (moveSet.has(pid)) throw Error("Duplicate movePlacementId");
    moveSet.add(pid);
  }
  for (const pl of a.packedPlacements) {
    if (!pl || !moveSet.has(pl.id)) {
      throw Error("packedPlacements must match movePlacementIds");
    }
  }
  validateLayoutCommand({
    ...command,
    action: {
      type: "layout.patch",
      boardId: a.parentBoardId,
      placements: [a.portalPlacement, ...(a.parentReflowPlacements ?? [])],
      relations: a.rewiredRelations,
      removePlacements: a.movePlacementIds,
      removeRelations: a.removeRelationIds,
    },
  });
  validateLayoutCommand({
    ...command,
    action: {
      type: "layout.patch",
      boardId: a.subBoard.id,
      placements: a.packedPlacements,
      relations: a.movedRelations,
    },
  });
}
