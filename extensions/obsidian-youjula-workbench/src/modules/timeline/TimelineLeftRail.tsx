import { formatEntryCount } from "./timeline-inline-markdown.tsx";
import type { Dispatch, SetStateAction } from "react";
import { ChevronLeft, ChevronRight, Pin } from "lucide-react";
import { tr, getUiLanguage, type TimelineHeaderStyle } from "../../shared/index.ts";
import type {
  DayHeatmapCell,
  EntryOrigin,
  MonthHeatmapData,
  TimePeriod,
  TimelineFilter,
} from "./timeline-model.ts";

export interface TimelineLeftRailProps {
  entriesCount: number;
  calYear: number;
  calMonth: number;
  heatmap: MonthHeatmapData;
  activeSummaryCell: DayHeatmapCell;
  filter: TimelineFilter;
  originCounts: {
    all: number;
    daily: number;
    board: number;
    pinned: number;
  };
  topTags: Array<[string, number]>;
  headerStyle: TimelineHeaderStyle;
  onShiftMonth: (delta: number) => void;
  onJumpToToday: () => void;
  onUpdateFilter: Dispatch<SetStateAction<TimelineFilter>>;
  onToggleHeaderStyle: () => void;
}

export function TimelineLeftRail({
  entriesCount,
  calYear,
  calMonth,
  heatmap,
  activeSummaryCell,
  filter,
  originCounts,
  topTags,
  headerStyle,
  onShiftMonth,
  onJumpToToday,
  onUpdateFilter,
  onToggleHeaderStyle,
}: TimelineLeftRailProps) {
  return (
    <>
      <div className="yj-rail-brand">
        <span className="yj-tl-title-anchor" aria-hidden="true" />
        <div>
          <h1>{tr("Youjula 时间轴", "Youjula Timeline")}</h1>
          <div className="yj-tl-subtitle">
            {entriesCount} {tr("条 Vault 笔记与画板资料", entriesCount === 1 ? "vault entry" : "vault and board entries")}
          </div>
        </div>
      </div>

      {/* Frameless Scheme D Calendar Heatmap & 3-Period Strip */}
      <div className="yj-cal-block">
        <div className="yj-cal-head">
          <span className="yj-cal-month-title">
            {getUiLanguage() === "en" ? new Date(calYear, calMonth - 1, 1).toLocaleDateString("en-US", { month: "short", year: "numeric" }) : `${calYear} 年 ${calMonth} 月`}
          </span>
          <div className="yj-cal-nav">
            <button
              type="button"
              className="yj-icon-btn"
              aria-label={tr("上个月", "Previous month")}
              onClick={() => onShiftMonth(-1)}
            >
              <ChevronLeft size={14} />
            </button>
            <button
              type="button"
              className="yj-pill-btn"
              style={{ padding: "2px 8px", fontSize: 11 }}
              onClick={onJumpToToday}
            >
              {tr("今日", "Today")}
            </button>
            <button
              type="button"
              className="yj-icon-btn"
              aria-label={tr("下个月", "Next month")}
              onClick={() => onShiftMonth(1)}
            >
              <ChevronRight size={14} />
            </button>
          </div>
        </div>

        <div className="yj-cal-weekdays">
          <span>{tr("一", "Mo")}</span>
          <span>{tr("二", "Tu")}</span>
          <span>{tr("三", "We")}</span>
          <span>{tr("四", "Th")}</span>
          <span>{tr("五", "Fr")}</span>
          <span>{tr("六", "Sa")}</span>
          <span>{tr("日", "Su")}</span>
        </div>

        <div className="yj-cal-grid">
          {Array.from({ length: heatmap.firstWeekdayOffset }).map((_, idx) => (
            <div key={`e-${idx}`} className="yj-cal-day empty" />
          ))}
          {heatmap.days.map((cell) => {
            const isSelected = filter.selectedDateKey === cell.dateKey;
            return (
              <button
                key={cell.dateKey}
                type="button"
                className={`yj-cal-day${isSelected ? " selected" : ""}`}
                data-lv={cell.level}
                title={`${cell.dateKey} · ${formatEntryCount(cell.count)}`}
                onClick={() =>
                  onUpdateFilter((f) => ({
                    ...f,
                    selectedDateKey:
                      f.selectedDateKey === cell.dateKey ? null : cell.dateKey,
                    selectedPeriod: "all",
                  }))
                }
              >
                {cell.day}
              </button>
            );
          })}
        </div>

        <div className="yj-day-period-slot">
          <div className="yj-day-summary-head">
            <strong>{activeSummaryCell.dateKey}</strong>
            <span className="yj-day-summary-count">
              {activeSummaryCell.count > 0
                ? tr("共 ", "") + formatEntryCount(activeSummaryCell.count)
                : tr("暂无记录", "No entries")}
            </span>
          </div>
          <div className="yj-period-track">
            {activeSummaryCell.count === 0 ? (
              <div
                className="yj-period-seg"
                style={{ width: "100%", background: "var(--yj-heat-0)" }}
              />
            ) : (
              <>
                {activeSummaryCell.morning > 0 && (
                  <div
                    className="yj-period-seg"
                    style={{
                      flex: activeSummaryCell.morning,
                      background: "var(--yj-edge-start)",
                      opacity:
                        filter.selectedPeriod !== "all" &&
                        filter.selectedPeriod !== "morning"
                          ? 0.25
                          : 1,
                    }}
                  />
                )}
                {activeSummaryCell.afternoon > 0 && (
                  <div
                    className="yj-period-seg"
                    style={{
                      flex: activeSummaryCell.afternoon,
                      background: "var(--yj-edge-mid)",
                      opacity:
                        filter.selectedPeriod !== "all" &&
                        filter.selectedPeriod !== "afternoon"
                          ? 0.25
                          : 1,
                    }}
                  />
                )}
                {activeSummaryCell.evening > 0 && (
                  <div
                    className="yj-period-seg"
                    style={{
                      flex: activeSummaryCell.evening,
                      background: "var(--yj-edge-end)",
                      opacity:
                        filter.selectedPeriod !== "all" &&
                        filter.selectedPeriod !== "evening"
                          ? 0.25
                          : 1,
                    }}
                  />
                )}
              </>
            )}
          </div>
          <div className="yj-period-chips">
            {(
              [
                ["morning", tr("上午", "AM"), activeSummaryCell.morning, "var(--yj-edge-start)"],
                ["afternoon", tr("下午", "PM"), activeSummaryCell.afternoon, "var(--yj-edge-mid)"],
                ["evening", tr("夜晚", "Night"), activeSummaryCell.evening, "var(--yj-edge-end)"],
              ] as Array<[TimePeriod, string, number, string]>
            ).map(([periodKey, label, count, dotColor]) => (
              <button
                key={periodKey}
                type="button"
                className={`yj-period-chip${filter.selectedPeriod === periodKey ? " active" : ""}`}
                onClick={() =>
                  onUpdateFilter((f) => ({
                    ...f,
                    selectedPeriod:
                      f.selectedPeriod === periodKey ? "all" : periodKey,
                  }))
                }
              >
                <span
                  className="yj-period-dot"
                  style={{ background: dotColor }}
                />
                <span>
                  {label} {count}
                </span>
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Quiet Vertical Source & Pinned Nav */}
      <nav className="yj-rail-nav" aria-label={tr("来源导航", "Filter by source")}>
        {(
          [
            ["all", false, tr("全部记录", "All entries"), originCounts.all],
            ["daily", false, tr("日常闪念", "Quick notes"), originCounts.daily],
            ["board", false, tr("画板资料", "Board items"), originCounts.board],
            ["all", true, tr("置顶精选", "Pinned"), originCounts.pinned],
          ] as Array<["all" | EntryOrigin, boolean, string, number]>
        ).map(([originKey, pinOnly, label, count]) => {
          const isActive =
            filter.origin === originKey && filter.pinnedOnly === pinOnly;
          return (
            <button
              key={pinOnly ? "pinned" : originKey}
              type="button"
              className={`yj-rail-nav-item${isActive ? " active" : ""}`}
              onClick={() =>
                onUpdateFilter((f) => ({
                  ...f,
                  origin: originKey,
                  pinnedOnly: pinOnly,
                }))
              }
            >
              <span className="yj-rail-nav-label">
                {pinOnly ? <Pin size={12} strokeWidth={1.75} /> : null}
                <span>{label}</span>
              </span>
              <span className="yj-rail-nav-count">{count}</span>
            </button>
          );
        })}
      </nav>

      {/* Quiet Frameless Tag Cloud */}
      {topTags.length > 0 && (
        <div className="yj-rail-tags" aria-label={tr("常用标签", "Frequent tags")}>
          {topTags.map(([tag, count]) => (
            <button
              key={tag}
              type="button"
              className={`yj-rail-tag${filter.tag === tag ? " active" : ""}`}
              onClick={() =>
                onUpdateFilter((f) => ({
                  ...f,
                  tag: f.tag === tag ? null : tag,
                }))
              }
            >
              #{tag} ({count})
            </button>
          ))}
        </div>
      )}

      <div className="yj-rail-foot-links">
        <button
          type="button"
          className="yj-rail-tag"
          onClick={onToggleHeaderStyle}
        >
          {headerStyle === "banner" ? tr("收起雾光横幅", "Hide header banner") : tr("展开雾光横幅", "Show header banner")}
        </button>
      </div>
    </>
  );
}
