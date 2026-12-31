import { memo, useSyncExternalStore, useCallback, useMemo } from "react";
import {
  ArrowUpRight,
  BookOpen,
  ExternalLink,
  MapPin,
  Pin,
} from "lucide-react";
import { tr, getUiLanguage, subscribeUiLanguage, type TimelineDefaultView } from "../../shared/index.ts";
import type { TimelineEntry } from "./timeline-model.ts";
import type { TimelineService } from "./timeline-service.ts";
import {
  extractDisplayHost,
  nextStatus,
  timelineStatusLabel,
  renderSafeMarkdownBody,
} from "./timeline-inline-markdown.tsx";
import type { LightboxState } from "./TimelineLightbox.tsx";

export interface TimelineCardProps {
  entry: TimelineEntry;
  viewMode: TimelineDefaultView;
  isExpanded: boolean;
  activeTag: string | null;
  service: TimelineService;
  onOpenLightbox: (state: LightboxState) => void;
  onToggleExpand: (path: string) => void;
  onToggleTag: (tag: string) => void;
  onReload: () => Promise<void>;
}

export const TimelineCard = memo(function TimelineCard({
  entry,
  viewMode,
  isExpanded,
  activeTag,
  service,
  onOpenLightbox,
  onToggleExpand,
  onToggleTag,
  onReload,
}: TimelineCardProps) {
  useSyncExternalStore(subscribeUiLanguage, getUiLanguage, getUiLanguage);
  const resolvedImgs = useMemo(
    () =>
      entry.imagePaths
        .map((p) => ({ path: p, url: service.resolveImageSrc(p, entry.path) }))
        .filter((x): x is { path: string; url: string } => Boolean(x.url)),
    [entry.imagePaths, entry.path, service],
  );
  const lightboxUrls = useMemo(
    () => resolvedImgs.map((x) => x.url),
    [resolvedImgs],
  );
  const visibleTags = useMemo(() => entry.tags.slice(0, 3), [entry.tags]);
  const extraTagCount = Math.max(0, entry.tags.length - 3);
  const isLongBody = useMemo(
    () =>
      viewMode === "masonry" &&
      (entry.bodyMarkdown.length > 260 ||
        entry.bodyMarkdown.split("\n").length > 8),
    [viewMode, entry.bodyMarkdown],
  );
  const isMemoLead = !entry.title && !entry.sourceUrl;

  const handleOpenWiki = useCallback(
    (target: string, from: string) => {
      void service.openNote(target, from).catch(() => {});
    },
    [service],
  );

  const renderedBody = useMemo(
    () =>
      entry.bodyMarkdown
        ? renderSafeMarkdownBody(entry.bodyMarkdown, entry.path, handleOpenWiki)
        : null,
    [entry.bodyMarkdown, entry.path, handleOpenWiki],
  );

  // Trigger an immediate reload after frontmatter patch so UI status/pin updates reflect
  // without waiting for Obsidian's 250ms debounced vault.on("modify") event; TimelineService
  // coalesces concurrent reloads and preserves unchanged card references.
  const handleCycleStatus = useCallback(() => {
    void service
      .updateStatus(entry, nextStatus(entry.status))
      .then(() => onReload())
      .catch(() => {});
  }, [service, entry, onReload]);

  const handleOpenNote = useCallback(() => {
    void service.openNote(entry.path).catch(() => {});
  }, [service, entry.path]);

  const handleSendToCanvas = useCallback(() => {
    void service.sendToCanvas(entry).catch(() => {});
  }, [service, entry]);

  const handleTogglePinned = useCallback(() => {
    void service
      .togglePinned(entry)
      .then(() => onReload())
      .catch(() => {});
  }, [service, entry, onReload]);

  const handleExpandClick = useCallback(() => {
    onToggleExpand(entry.path);
  }, [onToggleExpand, entry.path]);

  const safeSourceUrl =
    entry.sourceUrl && /^https?:\/\//i.test(entry.sourceUrl.trim())
      ? entry.sourceUrl.trim()
      : "";

  const openLabel = tr("打开笔记", "Open note");
  const canvasLabel = tr("放到画布", "Add to canvas");
  const pinLabel = entry.pinned ? tr("取消置顶", "Unpin") : tr("置顶", "Pin");

  return (
    <article
      className={`yj-tl-card${entry.pinned ? " pinned" : ""}`}
      data-entry-path={entry.path}
      data-origin={entry.origin}
    >
      {/* Full-bleed edge-to-edge top media gallery */}
      {resolvedImgs.length > 0 && (
        <div
          className={`yj-tl-gallery ${resolvedImgs.length === 1 ? "cols-1" : "cols-2"}${viewMode === "masonry" ? " is-masonry" : ""}`}
        >
          {resolvedImgs.slice(0, 4).map((img, i) => (
            <button
              key={img.path}
              type="button"
              className="yj-tl-thumb"
              aria-label={(getUiLanguage() === "en" ? `Enlarge image ${i + 1}` : `放大查看图片 ${i + 1}`)}
              onClick={() =>
                onOpenLightbox({
                  title: entry.title || entry.dateKey,
                  urls: lightboxUrls,
                  index: i,
                })
              }
            >
              <img
                src={img.url}
                alt={`${entry.title || tr("动态图片", "Timeline image")} ${i + 1}`}
                loading="lazy"
                decoding="async"
              />
            </button>
          ))}
        </div>
      )}

      <div className="yj-tl-card-inner">
        <div className="yj-tl-meta">
          <div className="yj-tl-meta-left">
            <span className="yj-tl-time">{entry.timeText}</span>
            {entry.pinned && (
              <span className="yj-tl-pin-inline">
                <Pin size={11} strokeWidth={1.75} />
                {tr("置顶", "Pinned")}
              </span>
            )}
            {entry.location && (
              <span className="yj-tl-loc">
                <MapPin size={11} strokeWidth={1.75} />
                {entry.location}
              </span>
            )}
            <button
              type="button"
              className="yj-status-badge"
              data-status={entry.status}
              title={tr("点击切换状态", "Change status")}
              onClick={handleCycleStatus}
            >
              <span className="yj-status-dot" aria-hidden="true" />
              <span>{timelineStatusLabel(entry.status)}</span>
            </button>
          </div>
          <span className="yj-tl-source-crumb" title={entry.path}>
            {entry.origin === "board"
              ? (getUiLanguage() === "en" ? `Board / ${entry.boardTitle || "Workbench"}` : `画板 / ${entry.boardTitle || "工作台"}`)
              : tr("日常闪念", "Quick notes")}
          </span>
        </div>

        {entry.title && (
          <div className="yj-tl-title-row">
            <span className="yj-tl-title-anchor" aria-hidden="true" />
            <h3>{entry.title}</h3>
          </div>
        )}

        {renderedBody && (
          <>
            <div
              className={`yj-tl-body${isMemoLead ? " is-memo-lead" : ""}${isLongBody && !isExpanded ? " clamped" : ""}`}
            >
              {renderedBody}
            </div>
            {isLongBody && (
              <button
                type="button"
                className="yj-expand-btn"
                onClick={handleExpandClick}
              >
                {isExpanded ? tr("收起全文", "Show less") : tr("展开全文", "Read more")}
              </button>
            )}
          </>
        )}

        {/* Deduplicated Footer: domain/tags on left + hover actions & source CTA on right */}
        <div className="yj-tl-footer">
          <div className="yj-tl-footer-left">
            {entry.sourceUrl && (
              <span className="yj-tl-domain" title={entry.sourceUrl}>
                {entry.siteName || extractDisplayHost(entry.sourceUrl)}
              </span>
            )}
            {visibleTags.length > 0 && (
              <div className="yj-tl-tags">
                {visibleTags.map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    className={`yj-tag-pill${activeTag === tag ? " active" : ""}`}
                    onClick={() => onToggleTag(tag)}
                  >
                    #{tag}
                  </button>
                ))}
                {extraTagCount > 0 && (
                  <span className="yj-tag-pill">+{extraTagCount}</span>
                )}
              </div>
            )}
          </div>

          <div className="yj-tl-footer-right">
            <div className="yj-tl-actions">
              <button
                type="button"
                className="yj-act-btn"
                aria-label={openLabel}
                title={openLabel}
                onClick={handleOpenNote}
              >
                <BookOpen size={12} strokeWidth={1.75} />
                <span>{openLabel}</span>
              </button>
              <button
                type="button"
                className="yj-act-btn"
                aria-label={canvasLabel}
                title={canvasLabel}
                onClick={handleSendToCanvas}
              >
                <ExternalLink size={12} strokeWidth={1.75} />
                <span>{canvasLabel}</span>
              </button>
              <button
                type="button"
                className="yj-act-btn"
                aria-label={pinLabel}
                title={pinLabel}
                onClick={handleTogglePinned}
              >
                <Pin size={12} strokeWidth={1.75} />
                <span>{pinLabel}</span>
              </button>
            </div>
            {safeSourceUrl && (
              <a
                className="yj-btn-dark"
                href={safeSourceUrl}
                target="_blank"
                rel="noopener noreferrer"
                style={{ textDecoration: "none" }}
              >
                <span>{tr("查看原文", "View source")}</span>
                <ArrowUpRight size={12} strokeWidth={1.75} />
              </a>
            )}
          </div>
        </div>
      </div>
    </article>
  );
});
