/**
 * Pure domain parser, writer, heatmap builder, and filter helpers for Stage 4A Timeline.
 * Kept runtime-free (no `obsidian` imports) so all edge cases run under `node --test`.
 */

export {
  TIMELINE_STATUS_ORDER,
  classifyPeriod,
  formatDateKey,
  formatMinuteTimestamp,
  normalizeStatus,
  relativePosixPath,
  sanitizeNoteFilename,
  type DailyMemoDraft,
  type DayHeatmapCell,
  type EntryOrigin,
  type FrontmatterPatch,
  type MonthHeatmapData,
  type TimePeriod,
  type TimelineEntry,
  type TimelineFilter,
  type TimelineStatus,
} from "./timeline-types.ts";
export {
  buildDailyMemoPath,
  parseMarkdownEntry,
  patchEntryFrontmatter,
  renderDailyMemoMarkdown,
} from "./timeline-markdown.ts";
export {
  buildMonthHeatmap,
  filterTimelineEntries,
  heatmapLevelForCount,
} from "./timeline-queries.ts";
