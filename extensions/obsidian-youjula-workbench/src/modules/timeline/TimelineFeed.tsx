import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RotateCcw } from "lucide-react";
import { tr, type TimelineDefaultView } from "../../shared/index.ts";
import type { TimelineEntry } from "./timeline-model.ts";
import type { TimelineService } from "./timeline-service.ts";
import { formatDateHeadingParts, formatEntryCount } from "./timeline-inline-markdown.tsx";
import { TimelineCard } from "./TimelineCard.tsx";
import type { LightboxState } from "./TimelineLightbox.tsx";

const FEED_PAGE_SIZE = 50;

export interface TimelineFeedProps {
  loading: boolean;
  loadError: string;
  filteredEntries: TimelineEntry[];
  filterKey: string;
  hasActiveFilters: boolean;
  viewMode: TimelineDefaultView;
  masonryCols: 1 | 2 | 3;
  expandedCards: Record<string, boolean>;
  activeTag: string | null;
  service: TimelineService;
  onReload: () => Promise<void>;
  onResetFilters: () => void;
  onOpenLightbox: (state: LightboxState) => void;
  onToggleExpand: (path: string) => void;
  onToggleTag: (tag: string) => void;
}

export function TimelineFeed({
  loading,
  loadError,
  filteredEntries,
  filterKey,
  hasActiveFilters,
  viewMode,
  masonryCols,
  expandedCards,
  activeTag,
  service,
  onReload,
  onResetFilters,
  onOpenLightbox,
  onToggleExpand,
  onToggleTag,
}: TimelineFeedProps) {
  const [visibleCount, setVisibleCount] = useState(FEED_PAGE_SIZE);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const totalCountRef = useRef(filteredEntries.length);
  totalCountRef.current = filteredEntries.length;

  useEffect(() => {
    setVisibleCount(FEED_PAGE_SIZE);
  }, [filterKey]);

  const visibleEntries = useMemo(
    () => filteredEntries.slice(0, visibleCount),
    [filteredEntries, visibleCount],
  );
  const hasMore = visibleEntries.length < filteredEntries.length;
  const hasError = Boolean(loadError);

  useEffect(() => {
    if (!hasMore) return;
    const el = sentinelRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const scrollRoot = el.closest(".youjula-timeline-root");
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries.some((item) => item.isIntersecting)) {
          setVisibleCount((prev) => {
            const total = totalCountRef.current;
            if (prev >= total) return prev;
            return Math.min(total, prev + FEED_PAGE_SIZE);
          });
        }
      },
      {
        root: scrollRoot instanceof Element ? scrollRoot : null,
        rootMargin: "400px 0px",
      },
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, [hasMore, loading, hasError, viewMode, filterKey]);

  const groupedByDate = useMemo(() => {
    const groups: Array<{ dateKey: string; items: TimelineEntry[] }> = [];
    const byKey = new Map<string, TimelineEntry[]>();
    for (const item of visibleEntries) {
      let arr = byKey.get(item.dateKey);
      if (!arr) {
        arr = [];
        byKey.set(item.dateKey, arr);
        groups.push({ dateKey: item.dateKey, items: arr });
      }
      arr.push(item);
    }
    return groups;
  }, [visibleEntries]);

  const handleOpenLightbox = useCallback(
    (state: LightboxState) => {
      onOpenLightbox(state);
    },
    [onOpenLightbox],
  );

  const handleToggleExpand = useCallback(
    (path: string) => {
      onToggleExpand(path);
    },
    [onToggleExpand],
  );

  const handleToggleTag = useCallback(
    (tag: string) => {
      onToggleTag(tag);
    },
    [onToggleTag],
  );

  const handleReload = useCallback(() => onReload(), [onReload]);

  const renderCard = (entry: TimelineEntry) => {
    const cardActiveTag =
      activeTag && entry.tags.slice(0, 3).includes(activeTag)
        ? activeTag
        : null;
    return (
      <TimelineCard
        key={entry.path}
        entry={entry}
        viewMode={viewMode}
        isExpanded={Boolean(expandedCards[entry.path])}
        activeTag={cardActiveTag}
        service={service}
        onOpenLightbox={handleOpenLightbox}
        onToggleExpand={handleToggleExpand}
        onToggleTag={handleToggleTag}
        onReload={handleReload}
      />
    );
  };

  if (loading) {
    return <div className="yj-empty-state">{tr("正在读取 Vault 时间轴资料…", "Loading your timeline…")}</div>;
  }
  if (loadError) {
    return (
      <div className="yj-empty-state">
        {tr("读取时间轴失败：", "Couldn’t load the timeline. ")}{loadError}
        <div style={{ marginTop: 10 }}>
          <button
            type="button"
            className="yj-btn-secondary"
            onClick={() => void handleReload()}
          >
            {tr("重新加载", "Reload")}
          </button>
        </div>
      </div>
    );
  }
  if (filteredEntries.length === 0) {
    return (
      <div className="yj-empty-state">
        <p style={{ margin: "0 0 10px" }}>
          {tr("当前筛选条件下暂无时间轴内容，可以在上方直接记录第一条闪念。", "No entries match these filters. Add a quick note above.")}
        </p>
        {hasActiveFilters && (
          <button
            type="button"
            className="yj-btn-secondary"
            onClick={onResetFilters}
          >
            <RotateCcw size={13} strokeWidth={1.75} />
            <span>{tr("清空所有筛选", "Clear filters")}</span>
          </button>
        )}
      </div>
    );
  }

  const sentinelNode = hasMore ? (
    <div ref={sentinelRef} className="yj-feed-sentinel">
      {tr("已加载", "Loaded")} {visibleEntries.length} / {filteredEntries.length} {tr("条，向下滚动继续加载", "entries. Scroll for more.")}
    </div>
  ) : null;

  if (viewMode === "masonry") {
    const cols: TimelineEntry[][] = Array.from(
      { length: masonryCols },
      () => [],
    );
    visibleEntries.forEach((item, idx) => {
      cols[idx % masonryCols].push(item);
    });
    return (
      <>
        <div className="yj-feed masonry" data-cols={masonryCols}>
          {cols.map((col, idx) => (
            <div key={idx} className="yj-masonry-col">
              {col.map(renderCard)}
            </div>
          ))}
        </div>
        {sentinelNode}
      </>
    );
  }

  return (
    <>
      {groupedByDate.map((group) => {
        const parts = formatDateHeadingParts(group.dateKey);
        return (
          <section key={group.dateKey} className="yj-date-group">
            <div className="yj-date-heading">
              <span className="yj-date-day-num">{parts.dayNum}</span>
              <span className="yj-date-meta">
                {parts.subLabel} · {formatEntryCount(group.items.length, "条记录")}
              </span>
            </div>
            <div className="yj-feed list">
              {group.items.map((item) => (
                <div key={item.path} className="yj-spine-item">
                  <span
                    className="yj-spine-node"
                    data-period={item.period}
                    aria-hidden="true"
                  />
                  {renderCard(item)}
                </div>
              ))}
            </div>
          </section>
        );
      })}
      {sentinelNode}
    </>
  );
}
