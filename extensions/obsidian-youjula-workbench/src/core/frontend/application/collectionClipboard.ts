// yj-patch: uiLanguage:collectionClipboard
import { uiText } from "../../../shared/index.ts";
import type {
  Card,
  Snapshot,
  Placement,
  Relation,
} from "../../shared/domain/model.ts";
export const COLLECTION_MARKER = "youjula-workbench/collection";
export const COLLECTION_MIME = "application/x-youjula-collection";
export const MAX_COLLECTION_NODES = 500;
export const MAX_COLLECTION_EDGES = 2000;
export const MAX_COLLECTION_CHARS = 1024 * 1024;
let copiedMemoryBuffer: { plainText: string; json: string } | null = null;
export function storeCopiedCollection(plainText: string, json: string): void {
  copiedMemoryBuffer = { plainText, json };
}
export function clearCopiedCollection(): void {
  copiedMemoryBuffer = null;
}
export function readCollectionFromClipboard(
  clipboardData: Pick<DataTransfer, "getData"> | null | undefined,
  textPlain: string,
): string | null {
  const custom = clipboardData?.getData(COLLECTION_MIME) ?? "";
  if (custom) return custom;
  if (
    clipboardData &&
    copiedMemoryBuffer &&
    copiedMemoryBuffer.json &&
    copiedMemoryBuffer.plainText === textPlain
  ) {
    return copiedMemoryBuffer.json;
  }
  if (textPlain.includes(COLLECTION_MARKER)) return textPlain;
  return null;
}
export function formatCollectionPlainText(
  cards: readonly Card[],
  readBody: (card: Card) => string,
  readTitle?: (card: Card) => string,
): string {
  const parts: string[] = [];
  for (const card of cards) {
    if (card.frame || card.subBoardId) continue;
    const title = (readTitle?.(card) ?? card.title ?? "").trim();
    if (card.kind === "link") {
      const url = card.link?.originalUrl?.trim();
      if (url) parts.push(url);
      else if (title) parts.push(title);
      continue;
    }
    if (card.kind === "note" || card.kind === "checklist" || card.kind === "citation" || card.kind === "readonly-text") {
      const body = readBody(card).trim();
      if (body) parts.push(body);
      else if (title) parts.push(title);
      continue;
    }
    const label = card.file?.name?.trim() || title;
    if (label) parts.push(label);
  }
  return parts.join("\n\n");
}
export function positionCollectionPlacements(
  placements: Placement[],
  targetPoint?: { x: number; y: number },
  fallbackOffset = { x: 40, y: 40 },
): Placement[] {
  if (!placements.length) return placements;
  if (!targetPoint) {
    return placements.map((p) => ({
      ...p,
      x: Math.round(p.x + fallbackOffset.x),
      y: Math.round(p.y + fallbackOffset.y),
    }));
  }
  const topLevel = placements.filter((p) => !p.frameId);
  const basis = topLevel.length ? topLevel : placements;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of basis) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x + p.w);
    maxY = Math.max(maxY, p.y + p.h);
  }
  const dx = Math.round(targetPoint.x - (minX + maxX) / 2);
  const dy = Math.round(targetPoint.y - (minY + maxY) / 2);
  return placements.map((p) => ({
    ...p,
    x: Math.round(p.x + dx),
    y: Math.round(p.y + dy),
  }));
}
export type Collection = {
  marker: typeof COLLECTION_MARKER;
  format: 1;
  workspaceId: string;
  boardId: string;
  placements: Placement[];
  relations: Relation[];
};
// yj-patch: collectionClipboard:skipSubboards
export function captureCollection(
  state: Snapshot,
  boardId: string,
  ids: string[],
  workspaceId: string,
): Collection | null {
  const selected = new Set(ids);
  for (const p of state.placements)
    if (p.boardId === boardId && !p.subBoardId && p.frameId && selected.has(p.frameId))
      selected.add(p.id);
  const placements = state.placements.filter(
    (p) => p.boardId === boardId && selected.has(p.id) && !p.subBoardId,
  );
  if (!placements.length) return null;
  const included = new Set(placements.map((p) => p.id));
  return structuredClone({
    marker: COLLECTION_MARKER,
    format: 1,
    workspaceId,
    boardId,
    placements: placements.map((p) => ({
      ...p,
      frameId: p.frameId && included.has(p.frameId) ? p.frameId : undefined,
    })),
    relations: state.relations.filter(
      (e) =>
        e.boardId === boardId && included.has(e.from) && included.has(e.to),
    ),
  });
}
function invalid(): never {
  throw Error(uiText("节点集合格式无效或超过容量限制，未粘贴"));
}
function record(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}
function text(v: unknown) {
  return typeof v === "string" && v.length > 0 && v.length <= 256;
}
function keys(v: Record<string, unknown>, allowed: string[]) {
  if (Object.keys(v).some((k) => !allowed.includes(k))) invalid();
}
export function parseCollection(textValue: string): Collection | null {
  const recognized = textValue.includes(COLLECTION_MARKER);
  if (textValue.length > MAX_COLLECTION_CHARS) {
    if (recognized) invalid();
    return null;
  }
  let v: unknown;
  try {
    v = JSON.parse(textValue);
  } catch {
    if (recognized) invalid();
    return null;
  }
  if (!record(v) || v.marker !== COLLECTION_MARKER) {
    if (recognized) invalid();
    return null;
  }
  keys(v, [
    "marker",
    "format",
    "workspaceId",
    "boardId",
    "placements",
    "relations",
  ]);
  if (
    v.format !== 1 ||
    !text(v.workspaceId) ||
    !text(v.boardId) ||
    !Array.isArray(v.placements) ||
    !Array.isArray(v.relations) ||
    !v.placements.length ||
    v.placements.length > MAX_COLLECTION_NODES ||
    v.relations.length > MAX_COLLECTION_EDGES
  )
    invalid();
  const ids = new Set<string>();
  for (const p of v.placements) {
    if (!record(p)) invalid();
    keys(p, [
      "id",
      "boardId",
      "sourceId",
      "versionId",
      "frame",
      "frameId",
      "x",
      "y",
      "w",
      "h",
    ]);
    if (
      !text(p.id) ||
      ids.has(p.id as string) ||
      p.boardId !== v.boardId ||
      ![p.x, p.y, p.w, p.h].every(
        (n) =>
          typeof n === "number" &&
          Number.isFinite(n) &&
          Math.abs(n) <= 10000000,
      ) ||
      (p.w as number) <= 0 ||
      (p.h as number) <= 0
    )
      invalid();
    ids.add(p.id as string);
    // yj-patch: collectionClipboard:frameLayout
    if (p.frame !== undefined) {
      if (!record(p.frame)) invalid();
      keys(p.frame, ["schemaVersion", "title", "layout"]);
      if (
        p.frame.schemaVersion !== 1 ||
        typeof p.frame.title !== "string" ||
        p.frame.title.length > 256 ||
        (p.frame.layout !== undefined &&
          p.frame.layout !== "free" &&
          p.frame.layout !== "column") ||
        p.sourceId !== "" ||
        p.frameId !== undefined ||
        p.versionId !== undefined
      )
        invalid();
    } else if (
      !text(p.sourceId) ||
      (p.versionId !== undefined && !text(p.versionId))
    )
      invalid();
  }
  for (const p of v.placements)
    if (
      p.frameId !== undefined &&
      (!text(p.frameId) ||
        !v.placements.some((f) => f.id === p.frameId && f.frame))
    )
      invalid();
  for (const e of v.relations) {
    if (!record(e)) invalid();
    keys(e, ["id", "boardId", "from", "to", "fromPort", "toPort"]);
    if (
      !text(e.id) ||
      ids.has(e.id as string) ||
      e.boardId !== v.boardId ||
      !ids.has(e.from as string) ||
      !ids.has(e.to as string) ||
      !text(e.fromPort) ||
      !text(e.toPort)
    )
      invalid();
    if (
      !v.placements.some((p) => p.id === e.from && !p.frame) ||
      !v.placements.some((p) => p.id === e.to && !p.frame)
    )
      invalid();
    ids.add(e.id as string);
  }
  return v as Collection;
}
export function instantiateCollection(
  value: Collection,
  state: Snapshot,
  boardId: string,
  workspaceId: string,
  offset = { x: 40, y: 40 },
  newId = () => crypto.randomUUID(),
) {
  const v = parseCollection(JSON.stringify(value))!;
  if (!workspaceId || v.workspaceId !== workspaceId)
    throw Error(uiText("跨工作区引用暂不支持，请使用受控导入"));
  if (!state.boards.some((b) => b.id === boardId))
    throw Error(uiText("目标主题不存在"));
  for (const p of v.placements)
    if (!p.frame) {
      const source = state.sources.find((s) => s.id === p.sourceId);
      if (
        !source ||
        !state.versions.some(
          (ver) =>
            ver.id === (p.versionId ?? source.versionId) &&
            ver.sourceId === source.id,
        )
      )
        throw Error(uiText("原件或引用版本缺失，未粘贴"));
    }
  const mapping = new Map(v.placements.map((p) => [p.id, newId()]));
  const placements = v.placements.map((p) => ({
    ...p,
    id: mapping.get(p.id)!,
    boardId,
    frameId: p.frameId ? mapping.get(p.frameId) : undefined,
    x: p.x + offset.x,
    y: p.y + offset.y,
  }));
  const relations = v.relations.map((e) => ({
    ...e,
    id: newId(),
    boardId,
    from: mapping.get(e.from)!,
    to: mapping.get(e.to)!,
  }));
  parseCollection(JSON.stringify({ ...v, boardId, placements, relations }));
  return { placements, relations };
}
