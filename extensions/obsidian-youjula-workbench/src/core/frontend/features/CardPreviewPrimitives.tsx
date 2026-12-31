// yj-patch: uiLanguage:CardPreviewPrimitives
import { uiText } from "../../../shared/index.ts";
import { useEffect, useMemo, useState } from "react";
import {
  Braces,
  Check,
  Code2,
  FileText,
  FileType,
  Film,
  Headphones,
  Table2,
} from "lucide-react";
import {
  MAX_MICRO_PREVIEW_FILE_BYTES,
  buildDocumentMicroPreview,
  classifyDocumentFormat,
  formatByteSize,
  type DocumentFormatId,
  type DocumentFormatMeta,
  type DocumentMicroPreview,
} from "../../shared/domain/documentPreview";
import {
  parseChecklistMarkdown,
  summarizeChecklist,
} from "../../shared/domain/checklist";
import { markdownToRichHtml } from "../../shared/domain/noteRichText";
import { readAttachment } from "../application/attachmentReader";

const MAX_MICRO_CACHE_ENTRIES = 120;
const microPreviewCache = new Map<string, DocumentMicroPreview>();

function readMicroCache(cacheKey: string): DocumentMicroPreview | undefined {
  const hit = microPreviewCache.get(cacheKey);
  if (!hit) return undefined;
  microPreviewCache.delete(cacheKey);
  microPreviewCache.set(cacheKey, hit);
  return hit;
}

function writeMicroCache(
  cacheKey: string,
  preview: DocumentMicroPreview,
): void {
  if (microPreviewCache.has(cacheKey)) {
    microPreviewCache.delete(cacheKey);
  } else if (microPreviewCache.size >= MAX_MICRO_CACHE_ENTRIES) {
    const oldest = microPreviewCache.keys().next().value;
    if (oldest !== undefined) microPreviewCache.delete(oldest);
  }
  microPreviewCache.set(cacheKey, preview);
}

export function mediaFormatLabel(card: {
  kind: string;
  title?: string;
  file?: { mime?: string; name?: string };
}): string {
  const base = card.kind === "audio" ? uiText("音频") : uiText("视频");
  const mime = card.file?.mime ?? "";
  const name = card.file?.name ?? card.title ?? "";
  if (mime === "video/quicktime" || /\.mov$/i.test(name)) return `${base} · MOV`;
  if (mime === "video/mp4")
    return /\.m4v$/i.test(name) ? `${base} · M4V` : `${base} · MP4`;
  if (mime === "video/webm") return `${base} · WEBM`;
  if (mime === "video/ogg") return `${base} · OGV`;
  if (mime === "audio/mpeg") return `${base} · MP3`;
  if (mime === "audio/wav") return `${base} · WAV`;
  if (mime === "audio/flac") return `${base} · FLAC`;
  if (mime === "audio/aac") return `${base} · AAC`;
  if (mime === "audio/mp4") return `${base} · M4A`;
  if (mime === "audio/webm") return `${base} · WEBA`;
  if (mime === "audio/ogg") {
    return /\.opus$/i.test(name) ? `${base} · OPUS` : `${base} · OGG`;
  }
  return base;
}

export function DocumentFormatIcon({ id }: { id: DocumentFormatId }) {
  if (id === "csv" || id === "tsv") {
    return <Table2 size={12} strokeWidth={2.2} />;
  }
  if (id === "json") {
    return <Braces size={12} strokeWidth={2.2} />;
  }
  if (id === "yaml") {
    return <Code2 size={12} strokeWidth={2.2} />;
  }
  if (id === "md" || id === "txt") {
    return <FileText size={12} strokeWidth={2.2} />;
  }
  return <FileType size={12} strokeWidth={2.2} />;
}

export function DocumentMicroPreviewBody({
  preview,
  oversized,
  sizeLabel,
  error,
}: {
  preview?: DocumentMicroPreview;
  oversized: boolean;
  sizeLabel: string;
  error?: boolean;
}) {
  if (oversized) {
    return (
      <p className="yj-doc-preview-note">
        {uiText("文件较大")}{sizeLabel ? `（${sizeLabel}）` : ""}{uiText("，双击或点击「展开」按需阅读")}
      </p>
    );
  }
  if (error) {
    return (
      <p className="yj-doc-preview-note">
        {uiText("摘要暂未载入，双击或点击「展开」查看详情")}
      </p>
    );
  }
  if (!preview) {
    return <p className="yj-doc-preview-note">{uiText("摘要加载中…")}</p>;
  }
  if (preview.kind === "empty") {
    return <p className="yj-doc-preview-note">{preview.message}</p>;
  }
  if (preview.kind === "table") {
    return (
      <table className="yj-doc-mini-table">
        <thead>
          <tr>
            {preview.headers.map((header, idx) => (
              <th key={idx}>{header}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {preview.rows.map((cells, rowIdx) => (
            <tr key={rowIdx}>
              {cells.map((cell, colIdx) => (
                <td key={colIdx}>{cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    );
  }
  if (preview.kind === "markdown") {
    return (
      <div className="yj-doc-mini-md">
        {preview.blocks.map((block, idx) => (
          <div key={idx} className={`yj-doc-mini-md-${block.kind}`}>
            {block.text}
          </div>
        ))}
      </div>
    );
  }
  return <pre className="yj-doc-mini-code">{preview.lines.join("\n")}</pre>;
}

export function useDocumentMicroPreview({
  token,
  attachmentId,
  fmt,
  fileSize,
  enabled = true,
}: {
  token: string;
  attachmentId?: string;
  fmt: DocumentFormatMeta;
  fileSize?: number;
  enabled?: boolean;
}) {
  const isCompact = fmt.layoutMode === "compact";
  const oversized = Boolean(
    fileSize && fileSize > MAX_MICRO_PREVIEW_FILE_BYTES,
  );
  const cacheKey = attachmentId ? `${attachmentId}:${fmt.id}` : "";
  const cachedPreview =
    enabled && !isCompact && !oversized && cacheKey
      ? readMicroCache(cacheKey)
      : undefined;

  const [loadState, setLoadState] = useState<{
    key: string;
    preview?: DocumentMicroPreview;
    error?: boolean;
  }>({ key: "" });

  useEffect(() => {
    if (
      !enabled ||
      isCompact ||
      oversized ||
      !cacheKey ||
      !attachmentId ||
      !token ||
      cachedPreview
    ) {
      return;
    }
    const controller = new AbortController();
    let alive = true;
    void (async () => {
      try {
        const bytes = await readAttachment(
          token,
          attachmentId,
          controller.signal,
        );
        if (!alive) return;
        if (bytes.length > MAX_MICRO_PREVIEW_FILE_BYTES) {
          const bigPreview: DocumentMicroPreview = {
            kind: "empty",
            message: uiText("文件较大，双击或点击「展开」按需阅读"),
            caption: fmt.subtitle,
          };
          writeMicroCache(cacheKey, bigPreview);
          setLoadState({ key: cacheKey, preview: bigPreview });
          return;
        }
        const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        const built = buildDocumentMicroPreview(fmt.id, text);
        writeMicroCache(cacheKey, built);
        if (alive) setLoadState({ key: cacheKey, preview: built });
      } catch {
        if (alive && !controller.signal.aborted) {
          setLoadState({ key: cacheKey, error: true });
        }
      }
    })();
    return () => {
      alive = false;
      controller.abort();
    };
  }, [
    enabled,
    isCompact,
    oversized,
    cacheKey,
    attachmentId,
    cachedPreview,
    fmt.id,
    fmt.subtitle,
    token,
  ]);

  const preview =
    cachedPreview ?? (loadState.key === cacheKey ? loadState.preview : undefined);
  const error =
    !preview && loadState.key === cacheKey && Boolean(loadState.error);

  return { preview, oversized, error };
}

/** Shared isomorphic document preview body for Tray/Ghost cards without WorkspaceContext. */
export function DocumentPreviewBody({
  title,
  fileName,
  fileSize,
  mime,
  attachmentId,
  token,
  fallbackText,
}: {
  title: string;
  fileName?: string;
  fileSize?: number;
  mime?: string;
  attachmentId?: string;
  token: string;
  fallbackText?: string;
}) {
  const resolvedName = fileName || title;
  const fmt = classifyDocumentFormat(mime, resolvedName);
  const sizeLabel = formatByteSize(fileSize);
  const { preview, oversized, error } = useDocumentMicroPreview({
    token,
    attachmentId,
    fmt,
    fileSize,
    enabled: Boolean(attachmentId && token),
  });

  if (fmt.layoutMode === "compact") {
    const shortKind = fmt.id === "pdf" ? "PDF" : fmt.subtitle;
    const metaText = [shortKind, sizeLabel].filter(Boolean).join(" · ");
    return (
      <div className="document-summary yj-doc-compact">
        <div className={`yj-doc-tile yj-doc-tone-${fmt.tone}`}>{fmt.badge}</div>
        <div className="yj-doc-compact-info">
          <span className="yj-card-title-text">{title || resolvedName}</span>
          <div className="yj-doc-compact-meta">{metaText}</div>
        </div>
      </div>
    );
  }

  if (!attachmentId) {
    return (
      <div className="document-summary yj-doc-preview">
        <p className="yj-doc-preview-note">{fallbackText || fmt.subtitle}</p>
      </div>
    );
  }

  return (
    <div className="document-summary yj-doc-preview">
      <DocumentMicroPreviewBody
        preview={preview}
        oversized={oversized}
        sizeLabel={sizeLabel}
        error={error}
      />
    </div>
  );
}

/** Shared isomorphic checklist preview using canvas checklist tokens and rows. */
export function ChecklistPreviewBody({
  text,
  maxItems = 4,
  showProgressBar = true,
}: {
  text: string;
  maxItems?: number;
  showProgressBar?: boolean;
}) {
  const summary = useMemo(() => summarizeChecklist(text), [text]);
  const items = useMemo(
    () =>
      parseChecklistMarkdown(text)
        .filter((line): line is Extract<typeof line, { type: "item" }> => line.type === "item")
        .slice(0, maxItems),
    [text, maxItems],
  );
  const progressPct =
    summary.total > 0 ? Math.round((summary.done / summary.total) * 100) : 0;

  return (
    <div className="yj-checklist-card">
      {showProgressBar && (
        <div className="yj-checklist-bar" aria-hidden="true">
          <div
            className="yj-checklist-bar-fill"
            style={{ width: `${progressPct}%` }}
          />
        </div>
      )}
      <div className="yj-checklist-rows">
        {items.length > 0 ? (
          items.map((item, idx) => (
            <div
              key={`${item.id}-${idx}`}
              className={`yj-checklist-row ${item.checked ? "is-done" : ""}`}
            >
              <span
                className={`yj-checklist-box ${item.checked ? "checked" : ""}`}
                aria-hidden="true"
              >
                {item.checked && <Check size={11} strokeWidth={2.5} />}
              </span>
              <span className="yj-checklist-item-text">
                {item.text || uiText("无内容")}
              </span>
            </div>
          ))
        ) : (
          <div className="yj-checklist-empty">{uiText("暂无待办条目")}</div>
        )}
        {summary.total > items.length && (
          <div className="yj-checklist-note-line">
            {uiText("还有")} {summary.total - items.length} {uiText("项…")}
          </div>
        )}
      </div>
    </div>
  );
}

/** Shared memoized rich-text preview for Note cards & Unsorted previews. */
export function NoteRichPreview({
  markdown,
  placeholder = uiText("双击写下想法…"),
  className,
}: {
  markdown: string;
  placeholder?: string;
  className?: string;
}) {
  const html = useMemo(
    () => (markdown.trim() ? markdownToRichHtml(markdown) : ""),
    [markdown],
  );
  if (!html) {
    return <span className="yj-note-placeholder">{placeholder}</span>;
  }
  return (
    <div
      className={className ? `yj-note-rich-view ${className}` : "yj-note-rich-view"}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

/** Shared compact media preview body for audio/video cards in Tray/Ghost without media element churn. */
export function MediaPreviewBody({
  kind,
  title,
  file,
}: {
  kind: "audio" | "video" | string;
  title?: string;
  file?: { mime?: string; name?: string; size?: number };
}) {
  const label = mediaFormatLabel({ kind, title, file });
  const sizeLabel = formatByteSize(file?.size);
  const name = file?.name || title || uiText("媒体文件");
  const isAudio = kind === "audio";
  return (
    <div className="yj-doc-compact">
      <div className={`yj-doc-tile ${isAudio ? "yj-doc-tone-md" : "yj-doc-tone-yaml"}`}>
        {isAudio ? <Headphones size={18} strokeWidth={1.9} /> : <Film size={18} strokeWidth={1.9} />}
      </div>
      <div className="yj-doc-compact-info">
        <span className="yj-card-title-text">{name}</span>
        <div className="yj-doc-compact-meta">
          {[label, sizeLabel].filter(Boolean).join(" · ")}
        </div>
      </div>
    </div>
  );
}
