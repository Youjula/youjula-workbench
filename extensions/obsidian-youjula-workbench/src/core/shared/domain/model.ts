import type { LinkMetadata } from "./links.ts";
import type { ExampleKey } from "./examples.ts";
import type { FileMetadata } from "./files.ts";
import type { Citation } from "./discussion.ts";
import {
  isSourcePlacement,
  subBoardStatsFrom,
  type SubBoardAccentId,
  type SubBoardCoverPresetId,
  type SubBoardCoverStyle,
  type SubBoardIconId,
  type SubBoardStats,
} from "./subboards.ts";
// yj-patch: model:subboardTypes
// yj-patch: uiLanguage:model
export const DEFAULT_CARD_TITLES = new Set([
  "",
  "新建便签",
  "新便签",
  "待办清单",
  "新待办",
  "未命名",
  "未命名便签",
  "未命名卡片",
  "New note",
  "Checklist",
  "Untitled card",
]);

export function isDefaultCardTitle(title: string | undefined | null): boolean {
  return DEFAULT_CARD_TITLES.has((title ?? "").trim());
}

export type Board = {
  id: string;
  title: string;
  revision: number;
  parentBoardId?: string;
  // yj-patch: model:exampleIdentity
  example?: ExampleKey;
  /** Existing examples have Chinese content. This records the template edition, never the UI preference. */
  exampleLanguage?: "en";
  icon?: SubBoardIconId;
  accent?: SubBoardAccentId;
  coverAttachmentId?: string;
  coverPreset?: SubBoardCoverPresetId;
  coverStyle?: SubBoardCoverStyle;
};
export type Source = {
  id: string;
  kind: string;
  revision: number;
  versionId: string;
};
export type Version = {
  citation?: Citation;
  id: string;
  sourceId: string;
  title: string;
  text: string;
  attachmentId?: string;
  file?: FileMetadata;
  link?: LinkMetadata;
};
// yj-patch: model:frameLayout
export type Placement = {
  id: string;
  boardId: string;
  // Empty only for a Frame or Sub-board portal: neither has a Source or Version identity.
  sourceId: string;
  frame?: { schemaVersion: 1; title: string; layout?: "free" | "column" };
  subBoardId?: string;
  frameId?: string;
  versionId?: string;
  x: number;
  y: number;
  w: number;
  h: number;
};
export type Relation = {
  id: string;
  boardId: string;
  from: string;
  to: string;
  fromPort: string;
  toPort: string;
};
export type Panel = {
  mode: "float" | "left" | "right";
  collapsed: boolean;
  x: number;
  y: number;
  w: number;
  h: number;
  ghost: boolean;
};
export type View = {
  id: string;
  boardId: string;
  revision: number;
  x: number;
  y: number;
  zoom: number;
  panel: Panel;
};
export type Snapshot = {
  boards: Board[];
  sources: Source[];
  versions: Version[];
  placements: Placement[];
  relations: Relation[];
  views: View[];
};
export type Card = Placement & {
  kind: string;
  title: string;
  text: string;
  sourceRevision: number;
  attachmentId?: string;
  resolvedVersionId?: string;
  file?: FileMetadata;
  link?: LinkMetadata;
  subBoardStats?: SubBoardStats;
};
// yj-patch: model:LayerCategory
export type LayerCategory =
  | "note"
  | "link"
  | "media"
  | "citation"
  | "frame"
  | "cast"
  | "subboard";

export const LAYER_CATEGORIES: readonly LayerCategory[] = [
  "note",
  "link",
  "media",
  "citation",
  "frame",
  "cast",
  "subboard",
];

export function defaultVisibleLayers(): Record<LayerCategory, boolean> {
  return {
    note: true,
    link: true,
    media: true,
    citation: true,
    frame: true,
    cast: true,
    subboard: true,
  };
}

// yj-patch: model:liveFrameLayer
export function resolveLayerCategory(kind: string): LayerCategory {
  if (kind === "subboard") return "subboard";
  if (kind === "frame") return "frame";
  if (kind === "cast") return "cast";
  if (kind === "link") return "link";
  if (kind === "citation") return "citation";
  if (kind === "live-frame") return "note";
  if (
    kind === "image" ||
    kind === "audio" ||
    kind === "video" ||
    kind === "document"
  ) {
    return "media";
  }
  return "note";
}

// yj-patch: model:projectNullGuard
export function project(state: Snapshot, boardId: string): Card[] {
  // yj-patch: model:projectIndexedStats
  // Index only what this board needs: one pass per table instead of full-table Maps, and
  // sub-board stats counted in a single placements pass instead of one scan per portal.
  const onBoard: Placement[] = [];
  const neededSources = new Set<string>();
  let portalIds: Set<string> | undefined;
  for (const p of state.placements) {
    if (p.boardId !== boardId) continue;
    onBoard.push(p);
    if (p.frame) continue;
    if (p.subBoardId) (portalIds ??= new Set()).add(p.subBoardId);
    else neededSources.add(p.sourceId);
  }
  // Same lookup semantics as before: titles use last-wins, stats use first-wins (`find`).
  const boards = new Map<string, Board>();
  const statsBoards = new Map<string, Board>();
  const statsCounts = new Map<string, { cards: number; subs: number }>();
  if (portalIds) {
    for (const b of state.boards) {
      boards.set(b.id, b);
      if (!statsBoards.has(b.id)) statsBoards.set(b.id, b);
    }
    for (const id of portalIds) statsCounts.set(id, { cards: 0, subs: 0 });
    for (const p of state.placements) {
      const c = statsCounts.get(p.boardId);
      if (!c) continue;
      if (isSourcePlacement(p)) c.cards++;
      else if (p.subBoardId) c.subs++;
    }
  }
  const sources = new Map<string, Source>();
  for (const s of state.sources) if (neededSources.has(s.id)) sources.set(s.id, s);
  const neededVersions = new Set<string>();
  for (const p of onBoard) {
    if (p.frame || p.subBoardId) continue;
    const s = sources.get(p.sourceId);
    if (s) neededVersions.add((p.versionId ?? s.versionId) as string);
  }
  const versions = new Map<string, Version>();
  for (const v of state.versions) if (neededVersions.has(v.id)) versions.set(v.id, v);
  const out: Card[] = [];
  for (const p of onBoard) {
    if (p.frame) {
      out.push({
        ...p,
        kind: "frame",
        title: p.frame.title,
        text: "",
        sourceRevision: 0,
      });
      continue;
    }
    if (p.subBoardId) {
      const child = boards.get(p.subBoardId);
      const counts = statsCounts.get(p.subBoardId)!;
      out.push({
        ...p,
        kind: "subboard",
        title: child?.title ?? "缺失子画板",
        text: "",
        sourceRevision: child?.revision ?? 0,
        subBoardStats: subBoardStatsFrom(
          statsBoards.get(p.subBoardId),
          counts.cards,
          counts.subs,
        ),
      });
      continue;
    }
    const s = sources.get(p.sourceId);
    if (!s) continue;
    const v = versions.get(p.versionId ?? s.versionId);
    if (!v) continue;
    out.push({
      ...p,
      kind: s.kind,
      title: v.title,
      text: v.text,
      attachmentId: v.attachmentId,
      resolvedVersionId: v.id,
      file: v.file,
      link: v.link,
      sourceRevision: s.revision,
    });
  }
  return out;
}
// yj-patch: model:defaultPanelCollapsed
export function defaultPanel(): Panel {
  return {
    mode: "right",
    collapsed: true,
    x: 1450,
    y: 80,
    w: 450,
    h: 800,
    ghost: false,
  };
}
export function emptySnapshot(): Snapshot {
  return {
    boards: [],
    sources: [],
    versions: [],
    placements: [],
    relations: [],
    views: [],
  };
}
