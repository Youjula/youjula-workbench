import type {
  DayHeatmapCell,
  MonthHeatmapData,
  TimelineEntry,
  TimelineFilter,
} from "./timeline-types.ts";

export function heatmapLevelForCount(count: number): 0 | 1 | 2 | 3 | 4 {
  if (count <= 0) return 0;
  if (count === 1) return 1;
  if (count <= 3) return 2;
  if (count <= 6) return 3;
  return 4;
}

export function buildMonthHeatmap(
  entries: TimelineEntry[],
  year: number,
  month: number,
): MonthHeatmapData {
  const daysInMonth = new Date(year, month, 0).getDate();
  const firstDayJs = new Date(year, month - 1, 1).getDay(); // 0=Sun..6=Sat
  const firstWeekdayOffset = (firstDayJs + 6) % 7; // Monday=0..Sunday=6
  const pad = (n: number) => String(n).padStart(2, "0");
  const monthPrefix = `${year}-${pad(month)}-`;

  const buckets = new Map<
    string,
    { count: number; morning: number; afternoon: number; evening: number }
  >();
  for (const e of entries) {
    if (!e.dateKey.startsWith(monthPrefix)) continue;
    let b = buckets.get(e.dateKey);
    if (!b) {
      b = { count: 0, morning: 0, afternoon: 0, evening: 0 };
      buckets.set(e.dateKey, b);
    }
    b.count++;
    b[e.period]++;
  }

  const days: DayHeatmapCell[] = [];
  for (let day = 1; day <= daysInMonth; day++) {
    const dateKey = `${monthPrefix}${pad(day)}`;
    const b = buckets.get(dateKey) ?? {
      count: 0,
      morning: 0,
      afternoon: 0,
      evening: 0,
    };
    days.push({
      day,
      dateKey,
      count: b.count,
      level: heatmapLevelForCount(b.count),
      morning: b.morning,
      afternoon: b.afternoon,
      evening: b.evening,
    });
  }

  return { year, month, firstWeekdayOffset, daysInMonth, days };
}

export function filterTimelineEntries(
  entries: TimelineEntry[],
  filter: TimelineFilter,
): TimelineEntry[] {
  const query = filter.search.trim().toLowerCase();
  const matched = entries.filter((e) => {
    if (filter.selectedDateKey && e.dateKey !== filter.selectedDateKey) return false;
    if (filter.selectedPeriod !== "all" && e.period !== filter.selectedPeriod) {
      return false;
    }
    if (filter.origin !== "all" && e.origin !== filter.origin) return false;
    if (filter.status !== "all" && e.status !== filter.status) return false;
    if (filter.pinnedOnly && !e.pinned) return false;
    if (
      filter.tag &&
      !e.tags.some((t) => t.toLowerCase() === filter.tag!.toLowerCase())
    ) {
      return false;
    }
    if (query) {
      const hay = [
        e.title,
        e.bodyMarkdown,
        e.boardTitle ?? "",
        e.location ?? "",
        e.siteName ?? "",
        e.tags.join(" "),
      ]
        .join("\n")
        .toLowerCase();
      if (!hay.includes(query)) return false;
    }
    return true;
  });

  return matched.sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    if (b.timestampMs !== a.timestampMs) return b.timestampMs - a.timestampMs;
    return b.path.localeCompare(a.path);
  });
}
