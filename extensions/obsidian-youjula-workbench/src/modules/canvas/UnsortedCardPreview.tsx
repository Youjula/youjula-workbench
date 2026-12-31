import { getUiLanguage, subscribeUiLanguage, uiText } from "../../shared/index.ts";
import { memo, useSyncExternalStore, useEffect, useMemo, useState } from "react";
import {
  FileCode2,
  FileText,
  Image as ImageIcon,
  Link2,
  ListTodo,
  Quote,
  UserRound,
} from "lucide-react";
import {
  classifyDocumentFormat,
  formatByteSize,
  summarizeChecklist,
} from "../../core/domain.ts";
import {
  ChecklistPreviewBody,
  DocumentFormatIcon,
  DocumentPreviewBody,
  MediaPreviewBody,
  NoteRichPreview,
} from "../../core/index.ts";
import {
  acquirePreviewObjectUrl,
  getCachedPreviewUrl,
  releasePreviewObjectUrl,
} from "../vault/index.ts";
import type { UnsortedCardViewModel } from "./unsorted-card-vm.ts";
import type { TimelineService } from "../timeline/index.ts";

function useCardThumbUrl(
  vm: UnsortedCardViewModel,
  entryPath: string,
  token: string,
  timelineService?: TimelineService,
): string | null {
  const needsImageThumb =
    vm.cardKind === "image" || vm.cardKind === "link" || vm.cardKind === "cast";

  const vaultSrc =
    needsImageThumb && vm.imagePath && timelineService
      ? timelineService.resolveImageSrc(vm.imagePath, entryPath)
      : null;

  const targetEndpoint =
    needsImageThumb && !vaultSrc
      ? vm.coverId && /^[a-f0-9]{64}$/.test(vm.coverId)
        ? `/api/link-covers/${vm.coverId}/preview`
        : vm.attachmentId
          ? `/api/attachments/${vm.attachmentId}/preview`
          : vm.imageIds[0]
            ? `/api/attachments/${vm.imageIds[0]}/preview`
            : ""
      : "";

  const [apiThumb, setApiThumb] = useState<string | null>(() =>
    targetEndpoint && token ? getCachedPreviewUrl(targetEndpoint) : null,
  );

  useEffect(() => {
    if (!targetEndpoint || !token) {
      setApiThumb(null);
      return;
    }
    const cached = getCachedPreviewUrl(targetEndpoint);
    setApiThumb(cached ?? null);
    let cancelled = false;
    let acquired = false;
    void acquirePreviewObjectUrl(targetEndpoint, token).then((objectUrl) => {
      if (cancelled) {
        if (objectUrl) releasePreviewObjectUrl(targetEndpoint);
        return;
      }
      if (objectUrl) acquired = true;
      setApiThumb(objectUrl);
    });
    return () => {
      cancelled = true;
      if (acquired) {
        releasePreviewObjectUrl(targetEndpoint);
      }
    };
  }, [targetEndpoint, token]);

  return needsImageThumb ? vaultSrc || apiThumb : null;
}

/**
 * Renders an unsorted item inside the `待整理` tray (and drag preview)
 * reusing core canvas card primitives and CSS tokens so tray & canvas stay isomorphic.
 */
export const UnsortedCardPreview = memo(function UnsortedCardPreview({
  vm,
  entryPath,
  token,
  timelineService,
  isGhost = false,
}: {
  vm: UnsortedCardViewModel;
  entryPath: string;
  token: string;
  timelineService?: TimelineService;
  isGhost?: boolean;
}) {
  useSyncExternalStore(subscribeUiLanguage, getUiLanguage, getUiLanguage);
  const thumbUrl = useCardThumbUrl(vm, entryPath, token, timelineService);
  const [imgError, setImgError] = useState(false);
  const [tinyDims, setTinyDims] = useState<{ w: number; h: number } | null>(null);

  useEffect(() => {
    setImgError(false);
    setTinyDims(null);
  }, [thumbUrl]);

  const checklistSummary = useMemo(
    () => (vm.cardKind === "checklist" ? summarizeChecklist(vm.bodyText) : null),
    [vm.cardKind, vm.bodyText],
  );

  const actions = null;

  if (vm.cardKind === "cast") {
    return (
      <div className="yj-uc-cast">
        <div className="yj-uc-cast-portrait">
          <UserRound size={30} strokeWidth={1.5} />
          {actions}
        </div>
        <div className="yj-uc-cast-copy">
          <span className="yj-uc-cast-badge">PROTAGONIST</span>
          <strong className="yj-uc-cast-title">{vm.title}</strong>
          {vm.bodyText && <p className="yj-uc-cast-desc">{vm.bodyText}</p>}
        </div>
      </div>
    );
  }

  if (vm.cardKind === "link") {
    return (
      <div className={`yj-uc-link ${vm.compactLink ? "compact" : ""}`}>
        {thumbUrl && !imgError && (
          <div className={`yj-uc-link-cover ${vm.compactLink ? "compact" : ""}`}>
            <img
              src={thumbUrl}
              alt=""
              draggable={false}
              onError={() => setImgError(true)}
            />
            {vm.compactLink && vm.imageCount > 1 && (
              <span className="yj-uc-img-count">{vm.imageCount} {uiText("图")}</span>
            )}
          </div>
        )}
        <div className="yj-uc-link-body">
          <div className="yj-uc-link-top">
            <div className="yj-uc-link-source">
              <Link2 size={12} />
              <span>{vm.domain}</span>
            </div>
            <div className="yj-uc-link-top-right">
              {vm.compactLink && (
                <span className="yj-uc-compact-badge">
                  {vm.imageCount > 1 ? uiText("{} 图 · 已简略", vm.imageCount) : uiText("已简略")}
                </span>
              )}
              {actions}
            </div>
          </div>
          <strong className="yj-uc-link-title">{vm.title}</strong>
          {!vm.compactLink && vm.description && (
            <p className="yj-uc-link-desc">{vm.description}</p>
          )}
          {!vm.compactLink && !isGhost && (
            <div className="yj-uc-link-foot">
              <span className="yj-uc-link-pill">{uiText("查看原文")}</span>
            </div>
          )}
        </div>
      </div>
    );
  }

  if (vm.cardKind === "document") {
    const resolvedName = vm.file?.name || vm.title;
    const fmt = classifyDocumentFormat(vm.file?.mime, resolvedName);
    const sizeLabel = formatByteSize(vm.file?.size);
    if (fmt.layoutMode === "compact") {
      return (
        <div className="yj-doc-card yj-uc-doc-card is-compact">
          <DocumentPreviewBody
            title={vm.title}
            fileName={vm.file?.name}
            fileSize={vm.file?.size}
            mime={vm.file?.mime}
            attachmentId={vm.attachmentId}
            token={token}
            fallbackText={vm.bodyText}
          />
          {actions && <div className="yj-uc-compact-actions">{actions}</div>}
        </div>
      );
    }
    return (
      <div className="yj-doc-card yj-uc-doc-card">
        <header className="yj-doc-head">
          <div className="yj-doc-head-left">
            <span className={`yj-doc-pill yj-doc-tone-${fmt.tone}`}>
              <DocumentFormatIcon id={fmt.id} />
              <span>{fmt.badge}</span>
            </span>
            <span className="yj-card-title-text">{vm.title}</span>
          </div>
          <div className="yj-uc-head-right">
            {sizeLabel && <span className="yj-doc-size">{sizeLabel}</span>}
            {actions}
          </div>
        </header>
        <DocumentPreviewBody
          title={vm.title}
          fileName={vm.file?.name}
          fileSize={vm.file?.size}
          mime={vm.file?.mime}
          attachmentId={vm.attachmentId}
          token={token}
          fallbackText={vm.bodyText}
        />
      </div>
    );
  }

  if (vm.cardKind === "audio" || vm.cardKind === "video") {
    return (
      <div className="yj-doc-card yj-uc-media-card">
        <MediaPreviewBody kind={vm.cardKind} title={vm.title} file={vm.file} />
        {actions && <div className="yj-uc-compact-actions">{actions}</div>}
      </div>
    );
  }

  if (vm.cardKind === "image") {
    const isCompactStage = Boolean(tinyDims || !thumbUrl || imgError);
    return (
      <div className="yj-uc-note image">
        <header className="yj-uc-head">
          <span className="yj-uc-head-title">
            <ImageIcon size={13} />
            <span>{vm.title}</span>
          </span>
          {actions && <span className="yj-uc-head-right">{actions}</span>}
        </header>
        <div className={`yj-uc-image-stage ${isCompactStage ? "is-compact-stage" : ""}`}>
          {thumbUrl && !imgError ? (
            <>
              <img
                src={thumbUrl}
                alt=""
                draggable={false}
                className={tinyDims ? "is-tiny-pixel" : undefined}
                onLoad={(e) => {
                  const img = e.currentTarget;
                  if (img.naturalWidth > 0 && img.naturalWidth <= 8 && img.naturalHeight <= 8) {
                    setTinyDims({ w: img.naturalWidth, h: img.naturalHeight });
                  } else {
                    setTinyDims(null);
                  }
                }}
                onError={() => setImgError(true)}
              />
              {tinyDims && (
                <span className="yj-uc-tiny-badge mono">
                  {tinyDims.w}×{tinyDims.h}
                </span>
              )}
            </>
          ) : (
            <div className="yj-uc-image-fallback">
              <ImageIcon size={18} />
              <span>{vm.file?.name || vm.title || uiText("图片预览")}</span>
            </div>
          )}
        </div>
      </div>
    );
  }

  if (vm.cardKind === "checklist") {
    return (
      <div className="yj-uc-note checklist">
        <header className="yj-uc-head">
          <span className="yj-uc-head-title">
            <ListTodo size={13} />
            <span>{vm.title}</span>
          </span>
          <span className="yj-uc-head-right">
            {checklistSummary && (
              <span className="yj-checklist-progress">
                {checklistSummary.done}/{checklistSummary.total}
              </span>
            )}
            {actions}
          </span>
        </header>
        <div className="yj-uc-checklist-wrap">
          <ChecklistPreviewBody text={vm.bodyText} maxItems={4} showProgressBar />
        </div>
      </div>
    );
  }

  if (vm.cardKind === "live-frame") {
    return (
      <div className="yj-uc-note live-frame">
        <header className="yj-uc-head">
          <span className="yj-uc-head-title">
            <FileCode2 size={13} />
            <span>{vm.title}</span>
          </span>
          {actions && <span className="yj-uc-head-right">{actions}</span>}
        </header>
        <div className="yj-uc-note-body">{vm.liveFramePath || vm.bodyText || uiText("嵌入文件")}</div>
      </div>
    );
  }

  const isCitation = vm.cardKind === "citation";
  return (
    <div className={`yj-uc-note ${isCitation ? "citation" : ""}`}>
      <header className="yj-uc-head">
        <span className="yj-uc-head-title">
          {isCitation ? <Quote size={13} /> : <FileText size={13} />}
          <span>{vm.title}</span>
        </span>
        {actions && <span className="yj-uc-head-right">{actions}</span>}
      </header>
      <div className="yj-uc-note-body is-rich">
        <NoteRichPreview markdown={vm.bodyText} />
      </div>
    </div>
  );
});
