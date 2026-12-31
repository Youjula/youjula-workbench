import { uiText } from "../../shared/index.ts";
import {
  classifyDocumentFormat,
  parseLiveFrameConfig,
  type DocumentLayoutMode,
} from "../../core/domain.ts";
import { replaceMarkdownImages, type TimelineEntry } from "../timeline/model.ts";

export interface UnsortedFileHint {
  name?: string;
  mime?: string;
  size?: number;
}

export type UnsortedCardKind =
  | "note"
  | "checklist"
  | "link"
  | "citation"
  | "cast"
  | "image"
  | "document"
  | "audio"
  | "video"
  | "live-frame"
  | "readonly-text";

export interface UnsortedSourceHint {
  id: string;
  kind: string;
  revision: number;
}

export interface UnsortedVersionHint {
  title?: string;
  text?: string;
  attachmentId?: string;
  file?: UnsortedFileHint;
  link?: {
    originalUrl?: string;
    siteName?: string;
    author?: string;
    displayTitle?: string;
    title?: string;
    description?: string;
    coverId?: string;
    manualCoverId?: string;
    imageIds?: string[];
    status?: string;
  };
}

export interface UnsortedCardViewModel {
  cardKind: UnsortedCardKind;
  title: string;
  bodyText: string;
  domain: string;
  author: string;
  description: string;
  originalUrl: string;
  coverId: string;
  imageIds: string[];
  imagePath: string;
  attachmentId: string;
  file?: UnsortedFileHint;
  layoutMode?: DocumentLayoutMode;
  liveFramePath?: string;
  compactLink: boolean;
  imageCount: number;
  versionLabel: string;
  dateTimeLabel: string;
}

export const KNOWN_UNSORTED_CARD_KINDS = new Set<UnsortedCardKind>([
  "note",
  "checklist",
  "link",
  "citation",
  "cast",
  "image",
  "document",
  "audio",
  "video",
  "live-frame",
  "readonly-text",
]);

/** Container/portal types that intentionally live only on canvas and are excluded from `待整理`. */
export const EXCLUDED_UNSORTED_KINDS = new Set<string>(["frame", "subboard"]);

const EXT_MIME_MAP: Record<string, string> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  csv: "text/csv",
  tsv: "text/tab-separated-values",
  json: "application/json",
  md: "text/markdown",
  markdown: "text/markdown",
  yaml: "text/yaml",
  yml: "text/yaml",
  txt: "text/plain",
  wav: "audio/wav",
  mp3: "audio/mpeg",
  flac: "audio/flac",
  aac: "audio/aac",
  m4a: "audio/mp4",
  ogg: "audio/ogg",
  mp4: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  gif: "image/gif",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  svg: "image/svg+xml",
};

function stripLinkMarkdownNoise(raw: string): string {
  return replaceMarkdownImages(raw, () => " ")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(
      (line) =>
        line.length > 0 &&
        !/^(?:原链接|来源|作者|链接)[:：]/.test(line) &&
        !/^https?:\/\/\S+$/.test(line),
    )
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

function safeUrlHostname(rawUrl: string): string {
  if (!rawUrl) return "";
  try {
    return new URL(rawUrl).hostname.replace(/^www\./i, "");
  } catch {
    return "";
  }
}

function inferAttachmentNameFromEntry(entry: TimelineEntry, title: string): string {
  let matchedName = "";
  replaceMarkdownImages(entry.rawBody || "", ({ full, target }) => {
    if (!matchedName) {
      const clean = target.trim().replace(/\\/g, "/");
      const base = clean.split("/").pop();
      if (base && /\.[a-z0-9]{1,8}$/i.test(base)) {
        matchedName = base;
      }
    }
    return full;
  });
  if (matchedName) return matchedName;
  if (/\.[a-z0-9]{1,8}$/i.test(title)) return title;
  const pathBase = entry.path.split("/").pop() || "";
  if (pathBase && !/\.md$/i.test(pathBase) && /\.[a-z0-9]{1,8}$/i.test(pathBase)) {
    return pathBase;
  }
  return "";
}

function resolveUnsortedFileMeta(
  entry: TimelineEntry,
  version: UnsortedVersionHint | null | undefined,
  title: string,
): UnsortedFileHint | undefined {
  const name = version?.file?.name || inferAttachmentNameFromEntry(entry, title);
  const extMatch = /\.([a-z0-9]{1,8})$/i.exec(name);
  const inferredMime = extMatch ? EXT_MIME_MAP[extMatch[1].toLowerCase()] : undefined;
  const mime = version?.file?.mime || inferredMime || "";
  const size = version?.file?.size ?? 0;
  if (!name && !mime && !size) return undefined;
  return { name: name || title || uiText("附件"), mime, size };
}

/**
 * Build a canvas-fidelity card view model for an item in the `待整理` tray.
 * Long or multi-image link cards automatically switch to `compactLink` mode.
 */
export function buildUnsortedCardViewModel(
  entry: TimelineEntry,
  source?: UnsortedSourceHint | null,
  version?: UnsortedVersionHint | null,
  dateTimeLabel = "",
): UnsortedCardViewModel {
  let cardKind: UnsortedCardKind = "note";
  if (source?.kind && KNOWN_UNSORTED_CARD_KINDS.has(source.kind as UnsortedCardKind)) {
    cardKind = source.kind as UnsortedCardKind;
  } else if (entry.sourceUrl || entry.kind === "link") {
    cardKind = "link";
  } else if (KNOWN_UNSORTED_CARD_KINDS.has(entry.kind as UnsortedCardKind)) {
    cardKind = entry.kind as UnsortedCardKind;
  }

  const linkMeta = version?.link;
  const originalUrl = linkMeta?.originalUrl || entry.sourceUrl || "";
  const domain =
    linkMeta?.siteName ||
    entry.siteName ||
    safeUrlHostname(originalUrl) ||
    uiText("网页链接");
  const author = linkMeta?.author?.trim() || "";

  const title =
    cardKind === "link"
      ? (
          linkMeta?.displayTitle ||
          (version?.title && version.title !== linkMeta?.title
            ? version.title
            : linkMeta?.title) ||
          entry.title ||
          domain
        ).trim()
      : (version?.title || entry.title || uiText("未命名卡片")).trim();

  const bodyText = (
    version?.text ??
    entry.bodyMarkdown ??
    entry.rawBody ??
    ""
  ).trim();
  const description =
    cardKind === "link"
      ? (linkMeta?.description || "").trim() ||
        stripLinkMarkdownNoise(entry.bodyMarkdown || "")
      : "";

  const coverId = linkMeta?.manualCoverId || linkMeta?.coverId || "";
  const imageIds = linkMeta?.imageIds ?? [];
  const imagePath = entry.imagePaths[0] ?? "";
  const attachmentId = version?.attachmentId ?? "";
  const file = resolveUnsortedFileMeta(entry, version, title);
  const layoutMode =
    cardKind === "document"
      ? classifyDocumentFormat(file?.mime, file?.name || title).layoutMode
      : undefined;
  const liveFramePath =
    cardKind === "live-frame" ? parseLiveFrameConfig(bodyText)?.path : undefined;
  const imageCount = Math.max(
    entry.imagePaths.length,
    imageIds.length,
    coverId ? 1 : 0,
  );

  const compactLink =
    cardKind === "link" &&
    (description.length > 70 || imageCount > 1 || title.length > 48);

  return {
    cardKind,
    title,
    bodyText,
    domain,
    author,
    description,
    originalUrl,
    coverId,
    imageIds,
    imagePath,
    attachmentId,
    ...(file ? { file } : {}),
    ...(layoutMode ? { layoutMode } : {}),
    ...(liveFramePath ? { liveFramePath } : {}),
    compactLink,
    imageCount,
    versionLabel: source ? uiText("v{} · 共享原件", source.revision) : uiText("Vault 笔记"),
    dateTimeLabel,
  };
}
