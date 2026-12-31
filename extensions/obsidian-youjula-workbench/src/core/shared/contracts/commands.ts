import { validateLink, type LinkMetadata } from "../domain/links.ts";
import { EXAMPLES, type ExampleKey } from "../domain/examples.ts";
import { parseLiveFrameConfig } from "../domain/liveFrame.ts";
import type { Placement, Relation, View } from "../domain/model.ts";
import type { SourceExcerpt, Citation } from "../domain/discussion.ts";
import {
  validateSubboardAction,
  validateSubboardPlacement,
  type SubboardAction,
} from "./subboardCommands.ts";
// yj-patch: commands:subboardActions
export type { SubboardAction };
export type Action =
  | {
      type: "answer.excerpt";
      id: string;
      title: string;
      workspaceId: string;
      threadId: string;
      placement: Placement;
      citation: Extract<Citation, { kind: "ai-excerpt" }>;
    }
  | {
      type: "source.excerpt";
      id: string;
      title: string;
      placement: Placement;
      excerpt: SourceExcerpt;
    }
  // yj-patch: commands:exampleBoard
  | { type: "board.create"; id: string; title: string; exampleCoverId?: string; exampleKey?: ExampleKey; exampleLanguage?: "en" }
  | { type: "board.rename"; id: string; title: string }
  | {
      type: "source.create";
      id: string;
      kind: string;
      title: string;
      text: string;
      attachmentId?: string;
      link?: LinkMetadata;
    }
  | {
      type: "source.update";
      linkTarget?: { boardId: string; placementId: string };
      id: string;
      title: string;
      text: string;
      attachmentId?: string;
      link?: LinkMetadata;
    }
  // yj-patch: commands:trashReasonType
  | {
      type: "layout.patch";
      boardId: string;
      placements?: Placement[];
      relations?: Relation[];
      removePlacements?: string[];
      removeRelations?: string[];
      trashReason?: "delete" | "stash" | "ungroup" | "revert";
    }
  | { type: "view.set"; view: View }
  // yj-patch: commands:cardsCreateType
  // yj-patch: commands:cardsCreateRelationsAndLiveFrame
  | {
      type: "cards.create";
      boardId: string;
      items: Array<{
        id: string;
        kind: "note" | "checklist" | "live-frame";
        title: string;
        text: string;
        placement: Placement;
      }>;
      relations?: Relation[];
      removePlacements?: string[];
    }
  // yj-patch: commands:cardsDuplicate
  | {
      type: "cards.duplicate";
      boardId: string;
      clonedSources: Array<{
        id: string;
        kind: "note" | "checklist";
        title: string;
        text: string;
      }>;
      placements: Placement[];
      relations?: Relation[];
    }
  | SubboardAction
  | { type: "undo"; targetId: string };
export type Command = {
  commandId: string;
  generation: number;
  expected: Record<string, number>;
  action: Action;
};
export type Result = {
  commandId: string;
  status: "committed" | "rejected";
  generation: number;
  revisions: Record<string, number>;
  error?: string;
};
export function identifier(value: unknown): asserts value is string {
  if (typeof value !== "string" || !/^[a-zA-Z0-9_-]{1,100}$/.test(value))
    throw Error("Invalid identifier");
}
export function text(value: unknown, max = 100000): asserts value is string {
  if (typeof value !== "string" || value.length > max)
    throw Error("Invalid text");
}
export function validateCommand(value: unknown): asserts value is Command {
  if (!value || typeof value !== "object") throw Error("Invalid command");
  const c = value as Command;
  identifier(c.commandId);
  if (!Number.isSafeInteger(c.generation) || c.generation < 0)
    throw Error("Invalid generation");
  if (
    !c.expected ||
    typeof c.expected !== "object" ||
    Array.isArray(c.expected)
  )
    throw Error("Invalid revisions");
  for (const [k, v] of Object.entries(c.expected))
    if (
      !/^(board|source|view):[a-zA-Z0-9_-]+$/.test(k) ||
      !Number.isSafeInteger(v) ||
      v < 0
    )
      throw Error("Invalid revision");
  const a = c.action;
  if (!a || typeof a !== "object") throw Error("Invalid action");
  switch (a.type) {
    case "answer.excerpt":
      identifier(a.id);
      identifier(a.workspaceId);
      identifier(a.threadId);
      text(a.title, 200);
      if (!a.citation || a.citation.kind !== "ai-excerpt")
        throw Error("ANSWER_CITATION_REQUIRED");
      identifier(a.citation.messageId);
      identifier(a.citation.snapshotId);
      identifier(a.citation.taskId);
      text(a.citation.text);
      if (
        !a.placement ||
        a.placement.sourceId !== a.id ||
        a.placement.frame ||
        a.placement.subBoardId ||
        a.placement.frameId ||
        a.placement.versionId
      )
        throw Error("INVALID_EXCERPT_PLACEMENT");
      validateCommand({
        ...c,
        action: {
          type: "layout.patch",
          boardId: a.placement.boardId,
          placements: [a.placement],
        },
      });
      break;
    case "source.excerpt":
      identifier(a.id);
      text(a.title, 200);
      if (!a.excerpt || a.excerpt.draft || a.excerpt.trust !== "untrusted")
        throw Error("SAVED_EXCERPT_REQUIRED");
      identifier(a.excerpt.sourceId);
      identifier(a.excerpt.versionId);
      text(a.excerpt.text);
      if (
        a.placement.sourceId !== a.id ||
        a.placement.frame ||
        a.placement.subBoardId ||
        a.placement.frameId ||
        a.placement.versionId
      )
        throw Error("INVALID_EXCERPT_PLACEMENT");
      validateCommand({
        ...c,
        action: {
          type: "layout.patch",
          boardId: a.placement.boardId,
          placements: [a.placement],
        },
      });
      break;
    case "board.create":
    case "board.rename":
      identifier(a.id);
      text(a.title, 200);
      // yj-patch: commands:exampleCoverValidation
      if (a.type === "board.create" && a.exampleCoverId !== undefined &&
          (typeof a.exampleCoverId !== "string" || !/^[a-f0-9]{64}$/.test(a.exampleCoverId))) {
        throw Error("Invalid example cover");
      }
      // yj-patch: commands:validateExampleKey
      if (a.type === "board.create" && a.exampleKey !== undefined &&
          (!a.exampleCoverId || !EXAMPLES.some(({ key }) => key === a.exampleKey))) {
        throw Error("Invalid example key or missing cover");
      }
      // yj-patch: commands:validateExampleLanguage
      if (a.type === "board.create" && a.exampleLanguage !== undefined &&
          (!a.exampleKey || a.exampleLanguage !== "en")) {
        throw Error("Invalid example language or missing key");
      }
      break;
    case "source.create":
      identifier(a.kind);
      identifier(a.id);
      text(a.title, 200);
      text(a.text);
      if (a.attachmentId) identifier(a.attachmentId);
      if (a.link !== undefined) validateLink(a.link);
      break;
    // yj-patch: commands:cardsCreateValidate
    case "cards.create": {
      identifier(a.boardId);
      if (!Array.isArray(a.items) || a.items.length < 1 || a.items.length > 20) {
        throw Error("Invalid cards.create batch size");
      }
      const seenSources = new Set<string>();
      const seenPlacements = new Set<string>();
      for (const item of a.items) {
        if (!item || typeof item !== "object") throw Error("Invalid card item");
        identifier(item.id);
        if (
          item.kind !== "note" &&
          item.kind !== "checklist" &&
          item.kind !== "live-frame"
        ) {
          throw Error("Invalid batch card kind");
        }
        text(item.title, 200);
        text(item.text);
        if (item.kind === "live-frame" && !parseLiveFrameConfig(item.text)) {
          throw Error("Invalid batch live-frame config");
        }
        if (
          !item.placement ||
          item.placement.boardId !== a.boardId ||
          item.placement.sourceId !== item.id ||
          item.placement.frame ||
          item.placement.subBoardId ||
          item.placement.frameId ||
          item.placement.versionId
        ) {
          throw Error("Invalid batch card placement");
        }
        if (seenSources.has(item.id) || seenPlacements.has(item.placement.id)) {
          throw Error("Duplicate batch card identity");
        }
        seenSources.add(item.id);
        seenPlacements.add(item.placement.id);
      }
      validateCommand({
        ...c,
        action: {
          type: "layout.patch",
          boardId: a.boardId,
          placements: a.items.map((item) => item.placement),
          relations: a.relations,
          removePlacements: a.removePlacements,
        },
      });
      break;
    }
    case "cards.duplicate": {
      identifier(a.boardId);
      if (!Array.isArray(a.clonedSources) || a.clonedSources.length > 500) {
        throw Error("Invalid clonedSources batch size");
      }
      if (!Array.isArray(a.placements) || a.placements.length < 1 || a.placements.length > 500) {
        throw Error("Invalid duplicate placements batch size");
      }
      const clonedIds = new Set<string>();
      for (const s of a.clonedSources) {
        if (!s || typeof s !== "object") throw Error("Invalid cloned source");
        identifier(s.id);
        if (s.kind !== "note" && s.kind !== "checklist") {
          throw Error("Invalid cloned source kind");
        }
        text(s.title, 200);
        text(s.text);
        if (clonedIds.has(s.id)) throw Error("Duplicate cloned source id");
        clonedIds.add(s.id);
      }
      for (const p of a.placements) {
        if (p?.subBoardId !== undefined) throw Error("Subboard portal cannot be duplicated");
      }
      validateCommand({
        ...c,
        action: {
          type: "layout.patch",
          boardId: a.boardId,
          placements: a.placements,
          relations: a.relations,
        },
      });
      const usedSources = new Set(
        a.placements.filter((p) => !p.frame).map((p) => p.sourceId),
      );
      for (const id of clonedIds) {
        if (!usedSources.has(id)) throw Error("Unused cloned source id");
      }
      break;
    }
    case "source.update":
      if (a.linkTarget) {
        identifier(a.linkTarget.boardId);
        identifier(a.linkTarget.placementId);
        if (!a.link) throw Error("Preview target requires metadata");
      }
      identifier(a.id);
      text(a.title, 200);
      text(a.text);
      if (a.attachmentId) identifier(a.attachmentId);
      if (a.link !== undefined) validateLink(a.link);
      break;
    case "layout.patch":
      identifier(a.boardId);
      for (const p of a.placements ?? []) {
        identifier(p.id);
        // yj-patch: commands:frameLayoutValidate
        if (p.frame !== undefined) {
          // yj-patch: commands:frameNoSubBoard
          if (
            !p.frame ||
            p.frame.schemaVersion !== 1 ||
            p.sourceId !== "" ||
            p.subBoardId !== undefined ||
            p.versionId !== undefined ||
            p.frameId !== undefined
          )
            throw Error("Invalid Frame: no source, subBoard, version or parent allowed");
          for (const k of Object.keys(p.frame)) {
            if (!["schemaVersion", "title", "layout"].includes(k))
              throw Error("Invalid Frame field");
          }
          if (
            p.frame.layout !== undefined &&
            p.frame.layout !== "free" &&
            p.frame.layout !== "column"
          )
            throw Error("Invalid Frame layout");
          text(p.frame.title, 200);
        } else if (p.subBoardId !== undefined) {
          validateSubboardPlacement(p, a.boardId, identifier);
        } else identifier(p.sourceId);
        if (p.frameId !== undefined) identifier(p.frameId);
        if (p.versionId) identifier(p.versionId);
        if (p.boardId !== a.boardId) throw Error("Wrong board");
        for (const n of [p.x, p.y, p.w, p.h])
          if (!Number.isFinite(n) || Math.abs(n) > 1000000)
            throw Error("Invalid geometry");
        if (p.w < 100 || p.h < 80) throw Error("Invalid size");
      }
      for (const e of a.relations ?? []) {
        identifier(e.id);
        identifier(e.from);
        identifier(e.to);
        text(e.fromPort, 120);
        text(e.toPort, 120);
        if (e.boardId !== a.boardId) throw Error("Wrong board");
      }
      // yj-patch: commands:trashReasonValidate
      if (
        a.trashReason !== undefined &&
        !["delete", "stash", "ungroup", "revert"].includes(a.trashReason)
      ) {
        throw Error("Invalid trash reason");
      }
      for (const id of [
        ...(a.removePlacements ?? []),
        ...(a.removeRelations ?? []),
      ])
        identifier(id);
      break;
    case "view.set": {
      const v = a.view;
      identifier(v.id);
      identifier(v.boardId);
      for (const n of [
        v.x,
        v.y,
        v.zoom,
        v.panel.x,
        v.panel.y,
        v.panel.w,
        v.panel.h,
      ])
        if (!Number.isFinite(n) || Math.abs(n) > 1000000)
          throw Error("Invalid view");
      if (
        v.zoom < 0.2 ||
        v.zoom > 2 ||
        v.panel.w < 160 ||
        v.panel.h < 48 ||
        !["float", "left", "right"].includes(v.panel.mode) ||
        typeof v.panel.collapsed !== "boolean" ||
        typeof v.panel.ghost !== "boolean"
      )
        throw Error("Invalid panel");
      break;
    }
    case "subboard.create":
    case "board.update":
    case "subboard.pack":
    case "board.delete":
      validateSubboardAction(c, a, identifier, text, (synthetic) =>
        validateCommand(synthetic),
      );
      break;
    case "undo":
      identifier(a.targetId);
      break;
    default:
      throw Error("Unsupported action");
  }
}
// yj-patch: commands:canonicalShapeCache
// Key order depends only on the (filtered) key sequence, so the localeCompare sort and the
// JSON-quoted key prefixes are computed once per object shape. Output is byte-identical.
const canonicalShapes = new Map<string, { order: number[]; prefixes: string[] }>();
function canonicalShape(entries: [string, unknown][]) {
  let shapeKey = "";
  for (const [k] of entries) shapeKey += k.length + ":" + k;
  let shape = canonicalShapes.get(shapeKey);
  if (!shape) {
    const order = entries
      .map((e, i) => [e[0], i] as const)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([, i]) => i);
    const prefixes = order.map((i, j) => (j ? "," : "") + JSON.stringify(entries[i][0]) + ":");
    shape = { order, prefixes };
    if (canonicalShapes.size >= 2048) canonicalShapes.clear();
    canonicalShapes.set(shapeKey, shape);
  }
  return shape;
}
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value && typeof value === "object") {
    const entries = Object.entries(value).filter(([, v]) => v !== undefined);
    const { order, prefixes } = canonicalShape(entries);
    let out = "{";
    for (let j = 0; j < order.length; j++) out += prefixes[j] + canonical(entries[order[j]][1]);
    return out + "}";
  }
  return JSON.stringify(value);
}
