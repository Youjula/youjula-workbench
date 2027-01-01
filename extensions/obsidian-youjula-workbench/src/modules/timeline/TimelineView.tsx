import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { X } from "lucide-react";
import {
  tr,
  getUiLanguage,
  subscribeUiLanguage,
  computeSurfaceThemeStyle,
  type TimelineDefaultView,
  type TimelineHeaderStyle,
  type YoujulaWorkbenchSettings,
} from "../../shared/index.ts";
import {
  buildMonthHeatmap,
  filterTimelineEntries,
  formatDateKey,
  type TimelineEntry,
  type TimelineFilter,
} from "./timeline-model.ts";
import type { TimelineService } from "./timeline-service.ts";
import { TimelineLeftRail } from "./TimelineLeftRail.tsx";
import { TimelineStageTopbar } from "./TimelineStageTopbar.tsx";
import { TimelineComposer } from "./TimelineComposer.tsx";
import { TimelineFeed } from "./TimelineFeed.tsx";
import { TimelineLightbox, type LightboxState } from "./TimelineLightbox.tsx";

export interface TimelineAppProps {
  service: TimelineService;
  settings: YoujulaWorkbenchSettings;
  refreshSignal: number;
  quickCaptureFocusSignal: number;
  onUpdateSettings: (next: YoujulaWorkbenchSettings) => Promise<void>;
  onOpenWorkbench: () => Promise<void>;
  onRegisterEscapeHandler?: (handler: () => boolean) => void;
}

const EMPTY_FILTER: TimelineFilter = {
  selectedDateKey: null,
  selectedPeriod: "all",
  origin: "all",
  status: "all",
  pinnedOnly: false,
  tag: null,
  search: "",
};

function computeMasonryCols(width: number, sidebarOpen: boolean): 1 | 2 | 3 {
  if (width < 640) return 1;
  if (width >= 1220 || (!sidebarOpen && width >= 980)) {
    return 3;
  }
  return 2;
}

export function TimelineApp({
  service,
  settings,
  refreshSignal,
  quickCaptureFocusSignal,
  onUpdateSettings,
  onOpenWorkbench,
  onRegisterEscapeHandler,
}: TimelineAppProps) {
  const language = useSyncExternalStore(subscribeUiLanguage, getUiLanguage, getUiLanguage);
  const [entries, setEntries] = useState<TimelineEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [isDark, setIsDark] = useState(false);

  const [viewMode, setViewMode] = useState<TimelineDefaultView>(
    settings.timelineDefaultView,
  );
  const [headerStyle, setHeaderStyle] = useState<TimelineHeaderStyle>(
    settings.timelineHeaderStyle,
  );
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [masonryCols, setMasonryCols] = useState<1 | 2 | 3>(2);
  const [filterResetNonce, setFilterResetNonce] = useState(0);

  const now = useMemo(() => new Date(), []);
  const [calYear, setCalYear] = useState(now.getFullYear());
  const [calMonth, setCalMonth] = useState(now.getMonth() + 1);
  const [filter, setFilter] = useState<TimelineFilter>(EMPTY_FILTER);
  const [expandedCards, setExpandedCards] = useState<Record<string, boolean>>({});
  const [lightbox, setLightbox] = useState<LightboxState | null>(null);

  const rootRef = useRef<HTMLDivElement>(null);
  const containerWidthRef = useRef(1100);
  const sidebarOpenRef = useRef(sidebarOpen);
  sidebarOpenRef.current = sidebarOpen;
  const lightboxOpenRef = useRef(false);
  lightboxOpenRef.current = Boolean(lightbox);
  const loadSeqRef = useRef(0);

  useEffect(() => {
    return () => {
      loadSeqRef.current += 1;
    };
  }, []);

  useEffect(() => {
    onRegisterEscapeHandler?.(() => {
      if (!lightboxOpenRef.current) return false;
      setLightbox(null);
      return true;
    });
  }, [onRegisterEscapeHandler]);

  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const initialW = el.clientWidth || 1100;
    containerWidthRef.current = initialW;
    setMasonryCols((prev) => {
      const next = computeMasonryCols(initialW, sidebarOpenRef.current);
      return prev === next ? prev : next;
    });
    const obs = new ResizeObserver((items) => {
      for (const item of items) {
        if (item.contentRect.width > 0) {
          const w = Math.round(item.contentRect.width);
          containerWidthRef.current = w;
          const next = computeMasonryCols(w, sidebarOpenRef.current);
          setMasonryCols((prev) => (prev === next ? prev : next));
        }
      }
    });
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  useEffect(() => {
    setMasonryCols((prev) => {
      const next = computeMasonryCols(containerWidthRef.current, sidebarOpen);
      return prev === next ? prev : next;
    });
  }, [sidebarOpen]);

  useEffect(() => {
    setViewMode(settings.timelineDefaultView);
  }, [settings.timelineDefaultView]);

  useEffect(() => {
    setHeaderStyle(settings.timelineHeaderStyle);
  }, [settings.timelineHeaderStyle]);

  useLayoutEffect(() => {
    const body = rootRef.current?.ownerDocument.body;
    if (!body) return;
    const readTheme = () => setIsDark(body.classList.contains("theme-dark"));
    readTheme();
    const obs = new MutationObserver(readTheme);
    obs.observe(body, { attributes: true, attributeFilter: ["class"] });
    return () => obs.disconnect();
  }, []);

  const reloadEntries = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    setLoadError("");
    try {
      const list = await service.loadEntries();
      if (seq !== loadSeqRef.current) return;
      setLoadError("");
      setEntries(list);
    } catch (err) {
      if (seq !== loadSeqRef.current) return;
      setLoadError(err instanceof Error ? err.message : String(err));
    } finally {
      if (seq === loadSeqRef.current) {
        setLoading(false);
      }
    }
  }, [service]);

  useEffect(() => {
    void reloadEntries();
  }, [reloadEntries, refreshSignal]);

  const heatmap = useMemo(
    () => buildMonthHeatmap(entries, calYear, calMonth),
    [entries, calYear, calMonth],
  );

  const activeSummaryCell = useMemo(() => {
    const targetKey = filter.selectedDateKey ?? formatDateKey(new Date());
    const found = heatmap.days.find((d) => d.dateKey === targetKey);
    if (found) return found;
    const dayEntries = entries.filter((e) => e.dateKey === targetKey);
    return {
      day: Number(targetKey.slice(8, 10)) || 1,
      dateKey: targetKey,
      count: dayEntries.length,
      level: 0 as const,
      morning: dayEntries.filter((e) => e.period === "morning").length,
      afternoon: dayEntries.filter((e) => e.period === "afternoon").length,
      evening: dayEntries.filter((e) => e.period === "evening").length,
    };
  }, [entries, filter.selectedDateKey, heatmap.days]);

  const originCounts = useMemo(
    () => ({
      all: entries.length,
      daily: entries.filter((e) => e.origin === "daily").length,
      board: entries.filter((e) => e.origin === "board").length,
      pinned: entries.filter((e) => e.pinned).length,
    }),
    [entries],
  );

  const topTags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const e of entries) {
      for (const t of e.tags) {
        counts.set(t, (counts.get(t) ?? 0) + 1);
      }
    }
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 10);
  }, [entries]);

  const filteredEntries = useMemo(
    () => filterTimelineEntries(entries, filter),
    [entries, filter],
  );

  const recentHeatCells = useMemo(() => {
    const todayKey = formatDateKey(new Date());
    const todayEntries = entries.filter((e) => e.dateKey <= todayKey);
    const seen = new Map<string, number>();
    for (const e of todayEntries) {
      seen.set(e.dateKey, (seen.get(e.dateKey) ?? 0) + 1);
    }
    return [...seen.entries()]
      .sort((a, b) => b[0].localeCompare(a[0]))
      .slice(0, 7);
  }, [entries]);

  const shiftMonth = (delta: number) => {
    const dt = new Date(calYear, calMonth - 1 + delta, 1);
    setCalYear(dt.getFullYear());
    setCalMonth(dt.getMonth() + 1);
  };

  const jumpToToday = () => {
    const d = new Date();
    setCalYear(d.getFullYear());
    setCalMonth(d.getMonth() + 1);
    const key = formatDateKey(d);
    setFilter((f) => ({
      ...f,
      selectedDateKey: f.selectedDateKey === key ? null : key,
      selectedPeriod: "all",
    }));
  };

  const toggleHeaderStyle = () => {
    const next: TimelineHeaderStyle =
      headerStyle === "clean" ? "banner" : "clean";
    setHeaderStyle(next);
    void onUpdateSettings({ ...settings, timelineHeaderStyle: next });
  };

  const toggleCardExpand = useCallback((path: string) => {
    setExpandedCards((prev) => ({
      ...prev,
      [path]: !prev[path],
    }));
  }, []);

  const toggleCardTag = useCallback((tag: string) => {
    setFilter((f) => ({
      ...f,
      tag: f.tag === tag ? null : tag,
    }));
  }, []);

  const resetFilters = useCallback(() => {
    setFilter(EMPTY_FILTER);
    setFilterResetNonce((n) => n + 1);
  }, []);

  const feedFilterKey = useMemo(
    () =>
      [
        filter.selectedDateKey ?? "",
        filter.selectedPeriod,
        filter.origin,
        filter.status,
        filter.pinnedOnly ? "1" : "0",
        filter.tag ?? "",
        filter.search,
        viewMode,
      ].join("\0"),
    [filter, viewMode],
  );

  const hasActiveFilters =
    Boolean(filter.selectedDateKey) ||
    filter.selectedPeriod !== "all" ||
    filter.origin !== "all" ||
    filter.status !== "all" ||
    filter.pinnedOnly ||
    Boolean(filter.tag) ||
    Boolean(filter.search);

  const leftRailProps = {
    entriesCount: entries.length,
    calYear,
    calMonth,
    heatmap,
    activeSummaryCell,
    filter,
    originCounts,
    topTags,
    headerStyle,
    onShiftMonth: shiftMonth,
    onJumpToToday: jumpToToday,
    onUpdateFilter: setFilter,
    onToggleHeaderStyle: toggleHeaderStyle,
  };

  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      className="youjula-timeline-root youjula-surface"
      lang={language === "en" ? "en" : "zh-CN"}
      data-gradient={settings.signatureGradient ? "on" : "off"}
      style={computeSurfaceThemeStyle(settings, isDark)}
    >
      {/* Optional Mist Banner (only when settings.timelineHeaderStyle === "banner") */}
      {headerStyle === "banner" && (
        <header
          className={`yj-tl-header-banner${viewMode === "masonry" ? " is-masonry" : ""}`}
        >
          <div className="yj-tl-header-banner-inner">
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <span className="yj-tl-title-anchor" aria-hidden="true" />
              <div>
                <strong style={{ fontSize: 15 }}>{tr("Youjula 时间轴", "Youjula Timeline")}</strong>
                <div className="yj-tl-subtitle" style={{ marginTop: 1 }}>
                  {tr("Vault 日常与画板流归档视图", "Daily notes and board items")}
                </div>
              </div>
            </div>
            <button
              type="button"
              className="yj-pill-btn"
              onClick={() => {
                setHeaderStyle("clean");
                void onUpdateSettings({ ...settings, timelineHeaderStyle: "clean" });
              }}
            >
              {tr("收起横幅", "Hide banner")}
            </button>
          </div>
        </header>
      )}

      {/* Design 02 Unified Journal Shell (Frameless Left Rail + Editorial Stage) */}
      <div
        className={`yj-tl-shell${viewMode === "masonry" ? " mode-masonry" : ""}${sidebarOpen ? "" : " sidebar-collapsed"}`}
      >
        {sidebarOpen && (
          <aside className="yj-tl-sidebar">
            <TimelineLeftRail {...leftRailProps} />
          </aside>
        )}

        <main className={`yj-tl-main view-${viewMode}`}>
          <TimelineStageTopbar
            sidebarOpen={sidebarOpen}
            viewMode={viewMode}
            filter={filter}
            hasActiveFilters={hasActiveFilters}
            recentHeatCells={recentHeatCells}
            filterResetNonce={filterResetNonce}
            onToggleSidebar={() => setSidebarOpen((v) => !v)}
            onOpenDrawer={() => setDrawerOpen(true)}
            onUpdateFilter={setFilter}
            onResetFilters={resetFilters}
            onChangeViewMode={setViewMode}
            onOpenWorkbench={onOpenWorkbench}
          />

          {/* Collapsible Quiet Writing Sheet (capped at 740px) */}
          <TimelineComposer
            service={service}
            quickCaptureFocusSignal={quickCaptureFocusSignal}
            onMemoCreated={async (created) => {
              setEntries((prev) => [
                created,
                ...prev.filter((x) => x.path !== created.path),
              ]);
              await reloadEntries();
            }}
          />

          {/* Feed */}
          <TimelineFeed
            loading={loading}
            loadError={loadError}
            filteredEntries={filteredEntries}
            filterKey={feedFilterKey}
            hasActiveFilters={hasActiveFilters}
            viewMode={viewMode}
            masonryCols={masonryCols}
            expandedCards={expandedCards}
            activeTag={filter.tag}
            service={service}
            onReload={reloadEntries}
            onResetFilters={resetFilters}
            onOpenLightbox={setLightbox}
            onToggleExpand={toggleCardExpand}
            onToggleTag={toggleCardTag}
          />
        </main>
      </div>

      {/* Narrow Screen Calendar Drawer */}
      {drawerOpen && (
        <div
          className="yj-tl-drawer-backdrop"
          onClick={(e) => {
            if (e.target === e.currentTarget) setDrawerOpen(false);
          }}
        >
          <div className="yj-tl-drawer-panel">
            <div style={{ display: "flex", justifyContent: "flex-end" }}>
              <button
                type="button"
                className="yj-btn-secondary"
                onClick={() => setDrawerOpen(false)}
              >
                <X size={13} />
                <span>{tr("关闭月历", "Close calendar")}</span>
              </button>
            </div>
            <TimelineLeftRail {...leftRailProps} />
          </div>
        </div>
      )}

      {/* Image Lightbox */}
      <TimelineLightbox lightbox={lightbox} setLightbox={setLightbox} />
    </div>
  );
}
