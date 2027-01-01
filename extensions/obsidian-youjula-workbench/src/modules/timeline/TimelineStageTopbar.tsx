import { timelineStatusLabel } from "./timeline-inline-markdown.tsx";
import {
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import {
  Calendar,
  Columns2,
  LayoutGrid,
  List,
  PanelLeftClose,
  PanelLeftOpen,
  RotateCcw,
  Search,
} from "lucide-react";
import { tr, type TimelineDefaultView } from "../../shared/index.ts";
import {
  TIMELINE_STATUS_ORDER,
  type TimelineFilter,
} from "./timeline-model.ts";

const SEARCH_DEBOUNCE_MS = 160;

export interface TimelineStageTopbarProps {
  sidebarOpen: boolean;
  viewMode: TimelineDefaultView;
  filter: TimelineFilter;
  hasActiveFilters: boolean;
  recentHeatCells: Array<[string, number]>;
  filterResetNonce?: number;
  onToggleSidebar: () => void;
  onOpenDrawer: () => void;
  onUpdateFilter: Dispatch<SetStateAction<TimelineFilter>>;
  onResetFilters: () => void;
  onChangeViewMode: (mode: TimelineDefaultView) => void;
  onOpenWorkbench: () => Promise<void>;
}

export function TimelineStageTopbar({
  sidebarOpen,
  viewMode,
  filter,
  hasActiveFilters,
  recentHeatCells,
  filterResetNonce,
  onToggleSidebar,
  onOpenDrawer,
  onUpdateFilter,
  onResetFilters,
  onChangeViewMode,
  onOpenWorkbench,
}: TimelineStageTopbarProps) {
  const [localSearch, setLocalSearch] = useState(filter.search);
  const debounceRef = useRef<(() => void) | null>(null);
  const lastCommittedRef = useRef(filter.search);

  const clearSearchTimer = () => {
    if (debounceRef.current !== null) {
      debounceRef.current();
      debounceRef.current = null;
    }
  };

  const commitSearch = (value: string) => {
    clearSearchTimer();
    lastCommittedRef.current = value;
    onUpdateFilter((f) => (f.search === value ? f : { ...f, search: value }));
  };

  useEffect(() => {
    if (filter.search !== lastCommittedRef.current) {
      clearSearchTimer();
      lastCommittedRef.current = filter.search;
      setLocalSearch(filter.search);
    }
  }, [filter.search]);

  useEffect(() => {
    if (filterResetNonce === undefined) return;
    clearSearchTimer();
    lastCommittedRef.current = "";
    setLocalSearch("");
  }, [filterResetNonce]);

  useEffect(() => clearSearchTimer, []);
  return (
    <>
      {/* Medium/Narrow Host or Collapsed Sidebar Compact Date Strip */}
      <div
        className={`yj-tl-compact-strip${!sidebarOpen ? " is-visible" : ""}`}
      >
        <button
          type="button"
          className="yj-pill-btn active"
          onClick={onOpenDrawer}
        >
          <Calendar size={13} strokeWidth={1.75} />
          <span>{tr("月历热力", "Calendar")}</span>
        </button>
        {recentHeatCells.map(([dateKey, count]) => (
          <button
            key={dateKey}
            type="button"
            className={`yj-pill-btn${filter.selectedDateKey === dateKey ? " active" : ""}`}
            onClick={() =>
              onUpdateFilter((f) => ({
                ...f,
                selectedDateKey: f.selectedDateKey === dateKey ? null : dateKey,
              }))
            }
          >
            {dateKey.slice(5)} ({count})
          </button>
        ))}
      </div>

      {/* Single Aligned Editorial Stage Topbar */}
      <div className="yj-stage-topbar">
        <div className="yj-stage-left">
          <button
            type="button"
            className="yj-icon-btn"
            aria-label={sidebarOpen ? tr("折叠左侧月历", "Hide calendar") : tr("展开左侧月历", "Show calendar")}
            title={sidebarOpen ? tr("折叠左侧月历", "Hide calendar") : tr("展开左侧月历", "Show calendar")}
            onClick={onToggleSidebar}
          >
            {sidebarOpen ? (
              <PanelLeftClose size={15} strokeWidth={1.75} />
            ) : (
              <PanelLeftOpen size={15} strokeWidth={1.75} />
            )}
          </button>

          <label className="yj-search-box" aria-label={tr("搜索时间轴", "Search timeline")}>
            <Search size={13} strokeWidth={1.75} />
            <input
              type="search"
              placeholder={tr("搜索笔记或标签…", "Search…")}
              title={tr("搜索笔记或标签", "Search notes or tags")}
              value={localSearch}
              onChange={(e) => {
                const next = e.target.value;
                setLocalSearch(next);
                if (!next) {
                  commitSearch("");
                  return;
                }
                clearSearchTimer();
                const view = e.currentTarget.ownerDocument.defaultView ?? window;
                const timer = view.setTimeout(() => {
                  debounceRef.current = null;
                  commitSearch(next);
                }, SEARCH_DEBOUNCE_MS);
                debounceRef.current = () => view.clearTimeout(timer);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  commitSearch(localSearch);
                }
              }}
            />
          </label>

          {TIMELINE_STATUS_ORDER.map((st) => (
            <button
              key={st}
              type="button"
              className={`yj-pill-btn${filter.status === st ? " active" : ""}`}
              onClick={() =>
                onUpdateFilter((f) => ({
                  ...f,
                  status: f.status === st ? "all" : st,
                }))
              }
            >
              {timelineStatusLabel(st, true)}
            </button>
          ))}

          {(hasActiveFilters || Boolean(localSearch)) && (
            <button
              type="button"
              className="yj-pill-btn"
              onClick={() => {
                clearSearchTimer();
                lastCommittedRef.current = "";
                setLocalSearch("");
                onResetFilters();
              }}
            >
              <RotateCcw size={12} strokeWidth={1.75} />
              <span>{tr("重置", "Reset")}</span>
            </button>
          )}
        </div>

        <div className="yj-stage-right">
          <div className="yj-seg-switch" role="tablist" aria-label={tr("浏览视图切换", "Timeline view")}>
            <button
              type="button"
              className={`yj-seg-btn${viewMode === "list" ? " active" : ""}`}
              data-view-mode="list"
              aria-label={tr("卷轴", "List")}
              title={tr("卷轴", "List")}
              onClick={() => onChangeViewMode("list")}
            >
              <List size={13} strokeWidth={1.75} />
              <span>{tr("卷轴", "List")}</span>
            </button>
            <button
              type="button"
              className={`yj-seg-btn${viewMode === "masonry" ? " active" : ""}`}
              data-view-mode="masonry"
              aria-label={tr("画廊", "Gallery")}
              title={tr("画廊", "Gallery")}
              onClick={() => onChangeViewMode("masonry")}
            >
              <Columns2 size={13} strokeWidth={1.75} />
              <span>{tr("画廊", "Gallery")}</span>
            </button>
          </div>

          <button
            type="button"
            className="yj-btn-secondary"
            title={tr("打开工作台画布", "Open the canvas")}
            aria-label={tr("打开工作台画布", "Open the canvas")}
            onClick={() => void onOpenWorkbench()}
          >
            <LayoutGrid size={13} strokeWidth={1.75} />
            <span>{tr("画布", "Canvas")}</span>
          </button>
        </div>
      </div>
    </>
  );
}
