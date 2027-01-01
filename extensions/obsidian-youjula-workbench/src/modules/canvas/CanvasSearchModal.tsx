import { uiText } from "../../shared/index.ts";
import { useEffect, useRef } from "react";
import {
  CheckSquare,
  Compass,
  CornerDownLeft,
  File,
  FileText,
  Image,
  Link2,
  Plus,
  Search,
  Sparkles,
  X,
} from "lucide-react";
import type { WorkspaceSearchFilter, WorkspaceSearchHit } from "../../core/index.ts";
import type { CanvasSearchController } from "./useCanvasSearch.ts";

function KindIcon({ kind }: { kind: string }) {
  if (kind === "link") return <Link2 size={15} />;
  if (kind === "checklist") return <CheckSquare size={15} />;
  if (kind === "live-frame") return <Compass size={15} />;
  if (kind === "image") return <Image size={15} />;
  if (kind === "document" || kind === "attachment" || kind === "video" || kind === "audio") {
    return <File size={15} />;
  }
  if (kind === "citation") return <Sparkles size={15} />;
  return <FileText size={15} />;
}

const FILTER_CHIPS: Array<{ id: WorkspaceSearchFilter; label: string }> = [
  { id: "all", get label() { return uiText("全部"); } },
  { id: "board", get label() { return uiText("当前板"); } },
  { id: "orphan", get label() { return uiText("未上板"); } },
  { id: "note", get label() { return uiText("便签/清单"); } },
  { id: "link", get label() { return uiText("链接"); } },
  { id: "media", get label() { return uiText("文档/媒体"); } },
];

export function CanvasSearchModal({
  search,
}: {
  search: CanvasSearchController;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!search.searchOpen) return;
    const view = inputRef.current?.ownerDocument.defaultView ?? window;
    const raf = view.requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
    return () => view.cancelAnimationFrame(raf);
  }, [search.searchOpen]);

  useEffect(() => {
    if (!search.searchOpen) return;
    const activeEl = listRef.current?.querySelector<HTMLElement>(
      `[data-search-idx="${search.activeIndex}"]`,
    );
    activeEl?.scrollIntoView({ block: "nearest" });
  }, [search.activeIndex, search.searchOpen]);

  if (!search.searchOpen) return null;

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      search.closeSearch();
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (search.hits.length > 0) {
        search.setActiveIndex((search.activeIndex + 1) % search.hits.length);
      }
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      if (search.hits.length > 0) {
        search.setActiveIndex(
          (search.activeIndex - 1 + search.hits.length) % search.hits.length,
        );
      }
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      const hit = search.hits[search.activeIndex];
      if (hit) {
        void search.activateHit(hit, e.shiftKey);
      }
    }
  };

  const renderLocationBadge = (hit: WorkspaceSearchHit) => {
    const { doc } = hit;
    if (hit.isRelatedResurface) {
      const where = doc.isOrphan
        ? uiText("未上板")
        : doc.otherPlacements[0]?.boardTitle ?? uiText("历史画板");
      return (
        <span className="yj-gsearch-loc resurface">
          {uiText("关联旧卡 ·")} {where}
        </span>
      );
    }
    if (doc.activePlacement) {
      return <span className="yj-gsearch-loc current">{uiText("当前板")}</span>;
    }
    if (doc.isOrphan) {
      return <span className="yj-gsearch-loc orphan">{uiText("未上板")}</span>;
    }
    const targetBoard = doc.otherPlacements[0]?.boardTitle ?? uiText("其他画板");
    const extraCount =
      doc.otherPlacements.length > 1 ? ` +${doc.otherPlacements.length - 1}` : "";
    return (
      <span className="yj-gsearch-loc cross">
        {targetBoard}
        {extraCount}
      </span>
    );
  };

  return (
    <div
      className="yj-global-search-backdrop nodrag nopan nowheel"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) search.closeSearch();
      }}
    >
      <div
        className="yj-global-search"
        role="dialog"
        aria-modal="true"
        aria-label={uiText("全局搜索与跳转")}
        onKeyDown={handleKeyDown}
      >
        <div className="yj-gsearch-bar">
          <Search size={16} className="yj-gsearch-icon" />
          <input
            ref={inputRef}
            type="text"
            className="yj-global-search-input"
            placeholder={uiText("搜便签正文、待办子项、链接描述或未上板卡片…")}
            aria-label={uiText("搜索全部画板与卡片正文")}
            value={search.query}
            onChange={(e) => search.setQuery(e.target.value)}
          />
          {search.query && (
            <button
              type="button"
              className="yj-gsearch-clear"
              aria-label={uiText("清空搜索词")}
              onClick={() => {
                search.setQuery("");
                inputRef.current?.focus();
              }}
            >
              <X size={14} />
            </button>
          )}
          <button
            type="button"
            className="yj-gsearch-esc"
            aria-label={uiText("关闭搜索面板")}
            onClick={search.closeSearch}
          >
            Esc
          </button>
        </div>

        <div className="yj-gsearch-chips" role="tablist" aria-label={uiText("搜索范围过滤")}>
          {FILTER_CHIPS.map((chip) => {
            const active = search.filter === chip.id;
            const showOrphanCount = chip.id === "orphan" && search.orphanCount > 0;
            return (
              <button
                key={chip.id}
                type="button"
                role="tab"
                aria-selected={active}
                className={`yj-gsearch-chip ${active ? "active" : ""}`}
                onClick={() => {
                  search.setFilter(chip.id);
                  inputRef.current?.focus();
                }}
              >
                <span>{chip.label}</span>
                {showOrphanCount && (
                  <span className="yj-gsearch-chip-count">{search.orphanCount}</span>
                )}
              </button>
            );
          })}
        </div>

        <div className="yj-gsearch-list" ref={listRef} role="listbox">
          {search.hits.length === 0 ? (
            <div className="yj-gsearch-empty">
              {search.query.trim()
                ? uiText("没有匹配的卡片或附件，试试更短的关键词")
                : uiText("当前分类下暂无卡片")}
            </div>
          ) : (
            search.hits.map((hit, idx) => {
              const selected = idx === search.activeIndex;
              const { doc } = hit;
              const canTranscludeFromOther =
                !doc.activePlacement && !doc.isOrphan && doc.otherPlacements.length > 0;
              const primaryLabel = doc.activePlacement
                ? uiText("定位")
                : doc.isOrphan
                  ? uiText("放入此板")
                  : uiText("跳转");

              return (
                <div
                  key={doc.id}
                  data-search-idx={idx}
                  role="option"
                  aria-selected={selected}
                  className={`yj-gsearch-row ${selected ? "selected" : ""}`}
                  onMouseEnter={() => search.setActiveIndex(idx)}
                  onClick={() => void search.activateHit(hit, false)}
                >
                  <span className={`yj-gsearch-kind kind-${doc.kind}`}>
                    <KindIcon kind={doc.kind} />
                  </span>
                  <div className="yj-gsearch-main">
                    <div className="yj-gsearch-title-line">
                      <span className="yj-gsearch-title">{doc.title}</span>
                      {renderLocationBadge(hit)}
                    </div>
                    {hit.snippet && (
                      <div className="yj-gsearch-snippet">{hit.snippet}</div>
                    )}
                  </div>
                  <div className="yj-gsearch-actions">
                    {canTranscludeFromOther && (
                      <button
                        type="button"
                        className="yj-gsearch-act secondary"
                        title={uiText("不离开当前画板，直接建立单源引用 (Shift+Enter)")}
                        disabled={search.placingId === doc.id}
                        onClick={(e) => {
                          e.stopPropagation();
                          void search.activateHit(hit, true);
                        }}
                      >
                        <Plus size={12} />
                        <span>{uiText("引回此板")}</span>
                      </button>
                    )}
                    <span className="yj-gsearch-act primary">
                      <span>{primaryLabel}</span>
                      <CornerDownLeft size={12} />
                    </span>
                  </div>
                </div>
              );
            })
          )}
        </div>

        <div className="yj-gsearch-foot">
          <span>{uiText("↑↓ 选择")}</span>
          <span>{uiText("↵ 定位 / 跨板跳转")}</span>
          <span>{uiText("⇧↵ 引用到当前画板")}</span>
        </div>
      </div>
    </div>
  );
}
