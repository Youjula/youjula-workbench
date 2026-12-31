import { uiText } from "../../shared/index.ts";
import {
  classifyDocumentFormat,
  parseLiveFrameConfig,
  type Card,
  type Relation,
} from "../../core/domain.ts";
import {
  KNOWN_UNSORTED_CARD_KINDS,
  type UnsortedCardKind,
  type UnsortedCardViewModel,
} from "./unsorted-card-vm.ts";
import type { ActiveDragSession, DragPreviewState, TrayDragFeedback } from "./canvas-types.ts";
import { computeCachedTrayInsertSlot, type CachedDragBounds } from "./unsorted-drop-helpers.ts";

function safeUrlHostname(rawUrl: string): string {
  if (!rawUrl) return "";
  try {
    return new URL(rawUrl).hostname.replace(/^www\./i, "");
  } catch {
    return "";
  }
}

function escapeAttrValue(value: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
    return CSS.escape(value);
  }
  return value.replace(/["\\]/g, "\\$&");
}

/** Build an isomorphic UnsortedCardViewModel from a live canvas Card for DragGhost preview. */
export function buildCanvasCardDragVm(card: Card): UnsortedCardViewModel {
  const cardKind: UnsortedCardKind = KNOWN_UNSORTED_CARD_KINDS.has(
    card.kind as UnsortedCardKind,
  )
    ? (card.kind as UnsortedCardKind)
    : "note";
  const linkMeta = card.link;
  const originalUrl = linkMeta?.originalUrl || "";
  const domain =
    linkMeta?.siteName || safeUrlHostname(originalUrl) || uiText("网页链接");
  const title =
    cardKind === "link"
      ? (linkMeta?.displayTitle || linkMeta?.title || card.title || domain).trim()
      : (card.title || card.file?.name || uiText("未命名卡片")).trim();
  const bodyText = (card.text || "").trim();
  const description =
    cardKind === "link" ? (linkMeta?.description || "").trim() : "";
  const coverId = linkMeta?.manualCoverId || linkMeta?.coverId || "";
  const imageIds = linkMeta?.imageIds ?? [];
  const imageCount = Math.max(imageIds.length, coverId ? 1 : 0);
  const compactLink =
    cardKind === "link" &&
    (description.length > 70 || imageCount > 1 || title.length > 48);
  const layoutMode =
    cardKind === "document"
      ? classifyDocumentFormat(card.file?.mime, card.file?.name || title).layoutMode
      : undefined;
  const liveFramePath =
    cardKind === "live-frame" ? parseLiveFrameConfig(bodyText)?.path : undefined;

  return {
    cardKind,
    title,
    bodyText,
    domain,
    author: linkMeta?.author?.trim() || "",
    description,
    originalUrl,
    coverId,
    imageIds,
    imagePath: "",
    attachmentId: card.attachmentId ?? "",
    ...(card.file ? { file: card.file } : {}),
    ...(layoutMode ? { layoutMode } : {}),
    ...(liveFramePath ? { liveFramePath } : {}),
    compactLink,
    imageCount,
    versionLabel: "",
    dateTimeLabel: "",
  };
}

/** Hide or restore the live React Flow node(s) and connected SVG edges while hovering the tray. */
export function syncHiddenCanvasDragElements(
  regionEl: HTMLElement | null,
  cardIds: string | readonly string[] | null,
  relations: readonly Relation[],
  hidden: boolean,
): void {
  if (!regionEl) return;
  for (const el of regionEl.querySelectorAll<HTMLElement>(
    ".react-flow__node.yj-drag-hidden-over-tray, .react-flow__edge.yj-drag-hidden-over-tray",
  )) {
    el.classList.remove("yj-drag-hidden-over-tray");
  }
  if (!hidden || !cardIds) return;
  const ids = typeof cardIds === "string" ? [cardIds] : cardIds;
  if (!ids.length) return;
  const idSet = new Set(ids);

  for (const id of ids) {
    const nodeEl = regionEl.querySelector<HTMLElement>(
      `.react-flow__node[data-id="${escapeAttrValue(id)}"]`,
    );
    nodeEl?.classList.add("yj-drag-hidden-over-tray");
  }

  for (const rel of relations) {
    if (!idSet.has(rel.from) && !idSet.has(rel.to)) continue;
    const edgeEl = regionEl.querySelector<Element>(
      `.react-flow__edge[data-id="${escapeAttrValue(rel.id)}"]`,
    );
    edgeEl?.classList.add("yj-drag-hidden-over-tray");
  }
}

export function buildCanvasDragPreview(ds: ActiveDragSession): DragPreviewState {
  const count = ds.canvasCard?.selectedIds?.length ?? 1;
  return {
    source: "canvas",
    title: count > 1 ? uiText("已选 {} 张卡片", count) : ds.title,
    excerpt: count > 1 ? uiText("松手一并收进待整理") : ds.excerpt,
    barKind: ds.barKind,
    overUnsorted: true,
    mode: "place",
    unsortedVm: ds.unsortedVm,
    multiCount: count > 1 ? count : undefined,
  };
}

export function computeAutoScrollFeedback(
  ds: ActiveDragSession,
  bounds: CachedDragBounds | null,
  clientY: number,
): TrayDragFeedback | null {
  if (ds.source === "unsorted") {
    const draggedId = ds.unsortedAiItem?.id ?? ds.unsortedEntry?.id;
    return {
      mode: "reorder",
      group: "entry",
      draggedId,
      insertIndex: computeCachedTrayInsertSlot(bounds, clientY, "entry"),
    };
  }
  if (ds.source === "canvas" && ds.canvasCard && !(ds.canvasCard.isSubBoard && !ds.canvasCard.isMultiSelect)) {
    return {
      mode: "incoming",
      group: "entry",
      insertIndex: computeCachedTrayInsertSlot(bounds, clientY, "entry"),
      incomingTitle: ds.canvasCard.title,
      overPill: false,
    };
  }
  return null;
}
