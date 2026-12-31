import { tr, getUiLanguage } from "../../shared/index.ts";
import {
  isDefaultCardTitle,
  isSourcePlacement,
  matchesFullTextQuery,
  parseLiveFrameConfig,
  summarizeChecklist,
  visibleBoardTreeItems,
  type Placement,
  type Snapshot,
  type TrashedPlacementRef,
  type Version,
} from "../../core/domain.ts";

export interface RawAttachmentItem {
  id: string;
  name: string;
  size: number;
  mime?: string;
}

export interface AssetInventoryRow {
  id: string;
  name: string;
  ext: string;
  size: number;
  sizeLabel: string;
  isImage: boolean;
  isVideo: boolean;
  totalRefs: number;
  activePlacementId: string | null;
  standaloneSourceId: string | null;
  linkedTitles: string[];
}

export interface BoardSummaryRow {
  id: string;
  title: string;
  revision: number;
  parentBoardId: string | null;
  depth: number;
  cardCount: number;
  linkCount: number;
  subBoardCount: number;
  hasPortal: boolean;
  isActive: boolean;
}

export type SharedSourceKindFilter =
  | "all"
  | "link"
  | "note"
  | "cast"
  | "citation"
  | "media";

export interface SharedSourceRow {
  id: string;
  kind: string;
  title: string;
  meta: string;
  searchText?: string;
  revision: number;
  activePlacementId: string | null;
  inBoard: boolean;
}

/** Format byte sizes cleanly for human reading (`B` / `KB` / `MB`). */
export function formatByteSize(bytes: number): string {
  const safe = Math.max(0, Number.isFinite(bytes) ? bytes : 0);
  if (safe < 1024) return `${Math.round(safe)} B`;
  const kb = safe / 1024;
  if (kb < 1024) {
    return kb < 10 ? `${kb.toFixed(1)} KB` : `${Math.round(kb)} KB`;
  }
  const mb = kb / 1024;
  return `${mb.toFixed(1)} MB`;
}

/** Check whether an attachment filename represents a previewable raster image. */
export function isImageAttachmentName(name: string): boolean {
  return /\.(png|jpe?g|webp|gif|avif|bmp|ico)$/i.test(name.trim());
}

/** Check whether an attachment filename represents a video asset. */
export function isVideoAttachmentName(name: string): boolean {
  return /\.(mp4|m4v|mov|webm|ogv)$/i.test(name.trim());
}

const MIME_EXT_LABEL: Record<string, string> = {
  "image/jpeg": "JPG",
  "image/png": "PNG",
  "image/webp": "WEBP",
  "image/gif": "GIF",
  "image/avif": "AVIF",
  "image/bmp": "BMP",
  "image/x-icon": "ICO",
  "video/mp4": "MP4",
  "video/quicktime": "MOV",
  "video/webm": "WEBM",
  "video/ogg": "OGV",
};

function attachmentExtension(name: string, mime?: string): string {
  const match = /\.([a-z0-9]{1,8})$/i.exec(name.trim());
  if (match) return match[1].toUpperCase();
  if (mime && MIME_EXT_LABEL[mime.toLowerCase()]) return MIME_EXT_LABEL[mime.toLowerCase()];
  return "FILE";
}

function collectVersionAttachmentIds(version: Version): string[] {
  const ids: string[] = [];
  if (version.attachmentId) ids.push(version.attachmentId);
  if (version.link?.coverId) ids.push(version.link.coverId);
  if (version.link?.manualCoverId) ids.push(version.link.manualCoverId);
  if (version.link?.imageIds?.length) {
    for (const imgId of version.link.imageIds) {
      if (imgId) ids.push(imgId);
    }
  }
  return [...new Set(ids)];
}

/** Project raw Vault attachments into structured C4 gallery rows joined with placement references. */
export function buildAssetInventoryRows(
  items: RawAttachmentItem[],
  snapshot: Snapshot,
  activeBoardId: string,
): AssetInventoryRow[] {
  const versionById = new Map(snapshot.versions.map((v) => [v.id, v]));
  const latestVersionBySource = new Map<string, Version>();
  const standaloneSourceByAttachment = new Map<string, string>();
  const sourceKindByAttachment = new Map<string, string>();
  const versionAttachmentMap = new Map<string, string[]>();

  for (const s of snapshot.sources) {
    const v = versionById.get(s.versionId);
    if (!v) continue;
    latestVersionBySource.set(s.id, v);
    if (v.attachmentId && !standaloneSourceByAttachment.has(v.attachmentId)) {
      standaloneSourceByAttachment.set(v.attachmentId, s.id);
      sourceKindByAttachment.set(v.attachmentId, s.kind);
    }
  }

  for (const v of snapshot.versions) {
    versionAttachmentMap.set(v.id, collectVersionAttachmentIds(v));
  }

  const refCountByAtt = new Map<string, number>();
  const activePlacementByAtt = new Map<string, string>();
  const titlesByAtt = new Map<string, string[]>();

  for (const p of snapshot.placements) {
    if (p.frame) continue;
    const resolvedVersion = p.versionId
      ? versionById.get(p.versionId)
      : latestVersionBySource.get(p.sourceId);
    if (!resolvedVersion) continue;
    const attIds = versionAttachmentMap.get(resolvedVersion.id) ?? [];
    if (attIds.length === 0) continue;
    const cardTitle =
      resolvedVersion.link?.displayTitle ||
      resolvedVersion.title ||
      tr("未命名卡片", "Untitled card");
    for (const attId of attIds) {
      refCountByAtt.set(attId, (refCountByAtt.get(attId) ?? 0) + 1);
      if (p.boardId === activeBoardId && !activePlacementByAtt.has(attId)) {
        activePlacementByAtt.set(attId, p.id);
      }
      const list = titlesByAtt.get(attId) ?? [];
      if (list.length < 3 && !list.includes(cardTitle)) {
        list.push(cardTitle);
        titlesByAtt.set(attId, list);
      }
    }
  }

  for (const b of snapshot.boards) {
    const coverAttId = b.coverAttachmentId;
    if (!coverAttId) continue;
    refCountByAtt.set(coverAttId, (refCountByAtt.get(coverAttId) ?? 0) + 1);
    if (!activePlacementByAtt.has(coverAttId)) {
      const portal = snapshot.placements.find(
        (p) => p.boardId === activeBoardId && p.subBoardId === b.id,
      );
      if (portal) activePlacementByAtt.set(coverAttId, portal.id);
    }
    const list = titlesByAtt.get(coverAttId) ?? [];
    const coverTitle = (getUiLanguage() === "en" ? `Sub-board cover · ${b.title}` : `子画板封面 · ${b.title}`);
    if (list.length < 3 && !list.includes(coverTitle)) {
      list.push(coverTitle);
      titlesByAtt.set(coverAttId, list);
    }
  }

  return items.map((item) => {
    const linkedKind = sourceKindByAttachment.get(item.id);
    const mime = item.mime?.toLowerCase() ?? "";
    const isImage =
      isImageAttachmentName(item.name) ||
      mime.startsWith("image/") ||
      linkedKind === "image";
    const isVideo =
      !isImage &&
      (isVideoAttachmentName(item.name) ||
        mime.startsWith("video/") ||
        linkedKind === "video");
    return {
      id: item.id,
      name: item.name,
      ext: attachmentExtension(item.name, mime),
      size: item.size,
      sizeLabel: formatByteSize(item.size),
      isImage,
      isVideo,
      totalRefs: refCountByAtt.get(item.id) ?? 0,
      activePlacementId: activePlacementByAtt.get(item.id) ?? null,
      standaloneSourceId: standaloneSourceByAttachment.get(item.id) ?? null,
      linkedTitles: titlesByAtt.get(item.id) ?? [],
    };
  });
}

/** Build board summary cards showing card, link, & sub-board hierarchy counts without <select> truncation. */
export function buildBoardSummaryRows(
  snapshot: Snapshot,
  activeBoardId: string,
  trashedPlacements: readonly TrashedPlacementRef[] = [],
): BoardSummaryRow[] {
  const sourceKindById = new Map(snapshot.sources.map((s) => [s.id, s.kind]));
  const linkCountByBoard = new Map<string, number>();

  for (const p of snapshot.placements) {
    if (!isSourcePlacement(p)) continue;
    if (sourceKindById.get(p.sourceId) === "link") {
      linkCountByBoard.set(p.boardId, (linkCountByBoard.get(p.boardId) ?? 0) + 1);
    }
  }

  return visibleBoardTreeItems(snapshot.boards, snapshot.placements, trashedPlacements).map(
    (item) => ({
      id: item.board.id,
      title: item.board.title,
      revision: item.board.revision,
      parentBoardId: item.board.parentBoardId ?? null,
      depth: item.depth,
      cardCount: item.cardCount,
      linkCount: linkCountByBoard.get(item.board.id) ?? 0,
      subBoardCount: item.subBoardCount,
      hasPortal: item.hasPortal,
      isActive: item.board.id === activeBoardId,
    }),
  );
}

function stripPlainPreviewText(raw: string): string {
  return (raw || "")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/^\s*(?:#{1,6}\s+|[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|>\s+)/gm, "")
    .replace(/\*\*|__|`|\*/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function summarizeSourceMeta(kind: string, v: Version | undefined): string {
  if (!v) return kind;
  if (kind === "link") {
    const urlStr = v.link?.originalUrl;
    if (urlStr) {
      try {
        return new URL(urlStr).hostname || v.link?.siteName || tr("链接", "Link");
      } catch {}
    }
    return v.link?.siteName || tr("链接", "Link");
  }
  if (kind === "citation") {
    const citeText =
      v.citation?.kind === "ai-excerpt" ? v.citation.text : v.text;
    const raw = stripPlainPreviewText(citeText || "");
    if (raw) {
      return raw.length > 44 ? `${raw.slice(0, 44)}…` : raw;
    }
    return tr("AI 摘录", "AI excerpt");
  }
  if (kind === "checklist") {
    const summary = summarizeChecklist(v.text || "");
    return summary.total > 0
      ? (getUiLanguage() === "en" ? `${summary.done}/${summary.total} complete` : `已完成 ${summary.done}/${summary.total} 项`)
      : tr("待办清单 · 空", "Empty checklist");
  }
  if (kind === "live-frame") {
    const cfg = parseLiveFrameConfig(v.text || "");
    return cfg ? (getUiLanguage() === "en" ? `Embedded file · ${cfg.path}` : `嵌入文件 · ${cfg.path}`) : tr("嵌入文件", "Embedded file");
  }
  if (kind === "note" || kind === "cast" || kind === "readonly-text") {
    const raw = stripPlainPreviewText(v.text || "");
    if (raw) {
      return raw.length > 36 ? `${raw.slice(0, 36)}…` : raw;
    }
    return kind === "cast" ? tr("角色卡", "Character") : tr("便签", "Note");
  }
  if (v.file?.size) {
    return formatByteSize(v.file.size);
  }
  return kind === "image" ? tr("图片附件", "Image") : kind === "video" ? tr("视频附件", "Video") : tr("文件附件", "File");
}

function deriveSourceDisplay(
  kind: string,
  v: Version | undefined,
): { title: string; meta: string } {
  const rawTitle = v?.link?.displayTitle || v?.title || "";
  const defaultMeta = summarizeSourceMeta(kind, v);
  if (v?.link?.displayTitle || !isDefaultCardTitle(rawTitle)) {
    return { title: rawTitle || tr("未命名卡片", "Untitled card"), meta: defaultMeta };
  }
  if (kind === "checklist") {
    const summary = summarizeChecklist(v?.text || "");
    const lead = summary.items.find((it) => !it.checked) ?? summary.items[0];
    const leadText = lead ? stripPlainPreviewText(lead.text) : "";
    if (leadText) {
      const title = leadText.length > 26 ? `${leadText.slice(0, 26)}…` : leadText;
      return { title, meta: defaultMeta };
    }
    return { title: rawTitle || tr("待办清单", "Checklist"), meta: defaultMeta };
  }
  if (kind === "note" || kind === "readonly-text") {
    const plain = stripPlainPreviewText(v?.text || "");
    if (plain) {
      const title = plain.length > 26 ? `${plain.slice(0, 26)}…` : plain;
      const rest = plain.length > 26 ? plain.slice(26).replace(/^[\s，,。；;、：:]+/, "").trim() : "";
      const meta = rest
        ? `${tr("便签", "Note")} · ${rest.length > 28 ? `${rest.slice(0, 28)}…` : rest}`
        : tr("便签", "Note");
      return { title, meta };
    }
  }
  return { title: rawTitle || tr("未命名卡片", "Untitled card"), meta: defaultMeta };
}

/** Build shared source rows across all boards with active-board status and snippet disambiguation. */
export function buildSharedSourceRows(
  snapshot: Snapshot,
  activeBoardId: string,
): SharedSourceRow[] {
  const versionById = new Map(snapshot.versions.map((v) => [v.id, v]));
  const activePlacementBySource = new Map<string, string>();

  for (const p of snapshot.placements) {
    if (p.frame || p.boardId !== activeBoardId) continue;
    if (!activePlacementBySource.has(p.sourceId)) {
      activePlacementBySource.set(p.sourceId, p.id);
    }
  }

  return snapshot.sources.map((s) => {
    const v = versionById.get(s.versionId);
    const { title, meta } = deriveSourceDisplay(s.kind, v);
    const activePlacementId = activePlacementBySource.get(s.id) ?? null;
    const searchText = [
      title,
      meta,
      stripPlainPreviewText(v?.text || ""),
      v?.link?.description || "",
      v?.link?.originalUrl || "",
      v?.file?.name || "",
    ].join(" ");
    return {
      id: s.id,
      kind: s.kind,
      title,
      meta,
      searchText,
      revision: s.revision,
      activePlacementId,
      inBoard: activePlacementId !== null,
    };
  });
}

/** Filter shared source rows by kind chip and case-insensitive title/meta query. */
export function filterSharedSourceRows(
  rows: SharedSourceRow[],
  kindFilter: SharedSourceKindFilter,
  query: string,
): SharedSourceRow[] {
  const q = query.trim().toLowerCase();
  return rows.filter((row) => {
    if (kindFilter === "media") {
      if (!["image", "document", "audio", "video"].includes(row.kind)) {
        return false;
      }
    } else if (kindFilter === "note") {
      if (!["note", "checklist", "live-frame", "readonly-text"].includes(row.kind)) {
        return false;
      }
    } else if (kindFilter !== "all" && row.kind !== kindFilter) {
      return false;
    }
    if (q && !matchesFullTextQuery(row.searchText ?? `${row.title} ${row.meta}`, q)) {
      return false;
    }
    return true;
  });
}

function defaultCardDimensions(kind: string): { w: number; h: number } {
  if (kind === "live-frame") return { w: 440, h: 340 };
  if (kind === "cast") return { w: 350, h: 400 };
  if (kind === "link") return { w: 340, h: 320 };
  if (kind === "checklist") return { w: 300, h: 168 };
  if (kind === "image") return { w: 320, h: 260 };
  return { w: 320, h: 220 };
}

/** Compute non-overlapping placements on `boardId` in a tidy 3-column grid to the right of existing cards. */
export function computeBatchPlacements(
  boardId: string,
  sources: Array<{ id: string; kind: string }>,
  existingPlacements: Placement[],
  generateId: () => string = () => globalThis.crypto.randomUUID(),
): Placement[] {
  const boardItems = existingPlacements.filter(
    (p) => p.boardId === boardId && !p.frame,
  );
  const gap = 28;
  const maxRight = boardItems.reduce((m, p) => Math.max(m, p.x + p.w), 120);
  const minTop = boardItems.reduce(
    (m, p) => Math.min(m, p.y),
    boardItems.length > 0 ? Number.POSITIVE_INFINITY : 140,
  );
  const baseX = boardItems.length > 0 ? Math.round(maxRight + gap) : 140;
  const baseY = Number.isFinite(minTop) ? Math.round(minTop) : 140;

  const occupied: Array<{ x: number; y: number; w: number; h: number }> =
    boardItems.map((p) => ({ x: p.x, y: p.y, w: p.w, h: p.h }));

  const overlaps = (cx: number, cy: number, cw: number, ch: number) =>
    occupied.some(
      (p) =>
        !(
          cx + cw + gap <= p.x ||
          cx >= p.x + p.w + gap ||
          cy + ch + gap <= p.y ||
          cy >= p.y + p.h + gap
        ),
    );

  const created: Placement[] = [];
  const totalSlots = Math.max(12, sources.length * 4);
  for (const src of sources) {
    const { w, h } = defaultCardDimensions(src.kind);
    let placed: { x: number; y: number } | null = null;
    for (let slot = 0; slot < totalSlots; slot++) {
      const col = slot % 3;
      const row = Math.floor(slot / 3);
      const cx = baseX + col * (350 + gap);
      const cy = baseY + row * (400 + gap);
      if (!overlaps(cx, cy, w, h)) {
        placed = { x: cx, y: cy };
        break;
      }
    }
    const pos = placed ?? {
      x: baseX + (created.length % 3) * (350 + gap),
      y: baseY + Math.floor(created.length / 3) * (400 + gap),
    };
    occupied.push({ x: pos.x, y: pos.y, w, h });
    created.push({
      id: generateId(),
      boardId,
      sourceId: src.id,
      x: pos.x,
      y: pos.y,
      w,
      h,
    });
  }

  return created;
}
