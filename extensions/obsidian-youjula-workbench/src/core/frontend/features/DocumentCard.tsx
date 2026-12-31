// yj-patch: uiLanguage:DocumentCard
import { uiText } from "../../../shared/index.ts";
// yj-patch: DocumentCard:editableTitle
// yj-patch: DocumentCard:microPreviewAndCompactCard
import { useState } from "react";
import type { Card } from "../../shared/domain/model";
import {
  classifyDocumentFormat,
  formatByteSize,
  type DocumentFormatMeta,
} from "../../shared/domain/documentPreview";
// yj-patch: DocumentCard:selectorDecouple
import { useWorkspaceHandle, useWorkspaceSelector } from "../application/context";
import { downloadAttachment } from "../application/attachmentReader";
import { EditableCardTitle } from "./EditableCardTitle";
import { useNodeExpansion } from "./NodeExpansion";
import {
  DocumentFormatIcon,
  DocumentMicroPreviewBody,
  useDocumentMicroPreview,
} from "./CardPreviewPrimitives";

export { DocumentReader } from "./DocumentReader";

function DocActionButton({
  label,
  primary = false,
  disabled = false,
  title,
  onTrigger,
}: {
  label: string;
  primary?: boolean;
  disabled?: boolean;
  title?: string;
  onTrigger: (triggerEl: HTMLElement) => void;
}) {
  return (
    <button
      type="button"
      title={title}
      disabled={disabled}
      className={`nodrag nopan yj-doc-btn${primary ? " is-primary" : ""}`}
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        onTrigger(e.currentTarget);
      }}
    >
      {label}
    </button>
  );
}

function CompactDocumentCard({
  card,
  fmt,
  sizeLabel,
  downloading,
  onExpand,
  onDownload,
}: {
  card: Card;
  fmt: DocumentFormatMeta;
  sizeLabel: string;
  downloading: boolean;
  onExpand: (triggerEl: HTMLElement) => void;
  onDownload: () => void;
}) {
  const shortKind = fmt.id === "pdf" ? "PDF" : fmt.subtitle;
  const metaText = [shortKind, sizeLabel].filter(Boolean).join(" · ");
  return (
    <div
      className="document-summary yj-doc-compact"
      title={fmt.canInlineModal ? uiText("双击展开预览") : uiText("双击直接下载原件")}
      onDoubleClick={(e) => {
        e.stopPropagation();
        if (fmt.canInlineModal) {
          onExpand(e.currentTarget);
        } else {
          onDownload();
        }
      }}
    >
      <div className={`yj-doc-tile yj-doc-tone-${fmt.tone}`}>{fmt.badge}</div>
      <div className="yj-doc-compact-info">
        <EditableCardTitle card={card} ariaLabel={uiText("文档标题")} />
        <div className="yj-doc-compact-meta">{metaText}</div>
      </div>
      <div className="yj-doc-btn-row">
        {fmt.canInlineModal ? (
          <>
            <DocActionButton label={uiText("预览")} primary onTrigger={onExpand} />
            <DocActionButton
              label={downloading ? uiText("下载中") : uiText("下载")}
              disabled={!card.attachmentId || downloading}
              onTrigger={() => onDownload()}
            />
          </>
        ) : (
          <DocActionButton
            label={downloading ? uiText("导出中…") : uiText("下载原件")}
            disabled={!card.attachmentId || downloading}
            onTrigger={() => onDownload()}
          />
        )}
      </div>
    </div>
  );
}

/** Canvas document card: renders live micro-previews for text/data files and compact strips for PDF/DOCX. */
export function DocumentCard({ card }: { card: Card }) {
  const w = useWorkspaceHandle();
  const token = useWorkspaceSelector((ws) => ws.token);
  const expand = useNodeExpansion();
  const [downloading, setDownloading] = useState(false);

  const fileName = card.file?.name ?? card.title;
  const sizeLabel = formatByteSize(card.file?.size);
  const fmt = classifyDocumentFormat(card.file?.mime, fileName);
  const isCompact = fmt.layoutMode === "compact";
  const {
    preview: activePreview,
    oversized,
    error: hasError,
  } = useDocumentMicroPreview({
    token,
    attachmentId: card.attachmentId,
    fmt,
    fileSize: card.file?.size,
    enabled: !isCompact,
  });

  const handleDownload = () => {
    if (!card.attachmentId || downloading) return;
    setDownloading(true);
    void downloadAttachment(w.token, card.attachmentId, fileName)
      .catch((e) => w.fail(e))
      .finally(() => setDownloading(false));
  };

  if (isCompact) {
    return (
      <div className="yj-doc-card">
        <CompactDocumentCard
          card={card}
          fmt={fmt}
          sizeLabel={sizeLabel}
          downloading={downloading}
          onExpand={(el) => expand(card.id, el)}
          onDownload={handleDownload}
        />
      </div>
    );
  }

  const caption = activePreview?.caption ?? fmt.subtitle;

  return (
    <div className="yj-doc-card">
      <header className="yj-doc-head">
        <div className="yj-doc-head-left">
          <span className={`yj-doc-pill yj-doc-tone-${fmt.tone}`}>
            <DocumentFormatIcon id={fmt.id} />
            <span>{fmt.badge}</span>
          </span>
          <EditableCardTitle card={card} ariaLabel={uiText("文档标题")} />
        </div>
        {sizeLabel && <span className="yj-doc-size">{sizeLabel}</span>}
      </header>
      <div
        className="document-summary yj-doc-preview"
        title={uiText("双击展开阅读")}
        onDoubleClick={(e) => {
          e.stopPropagation();
          expand(card.id, e.currentTarget);
        }}
      >
        <DocumentMicroPreviewBody
          preview={activePreview}
          oversized={oversized}
          sizeLabel={sizeLabel}
          error={hasError}
        />
      </div>
      <footer className="yj-doc-foot">
        <span className="yj-doc-caption">{caption}</span>
        <div className="yj-doc-btn-row">
          <DocActionButton
            label={uiText("展开")}
            onTrigger={(el) => expand(card.id, el)}
          />
          <DocActionButton
            label={downloading ? uiText("下载中") : uiText("下载")}
            disabled={!card.attachmentId || downloading}
            onTrigger={() => handleDownload()}
          />
        </div>
      </footer>
    </div>
  );
}
