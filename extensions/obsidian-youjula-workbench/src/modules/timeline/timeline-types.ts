import {
  dirnamePosix,
  formatMinuteTimestamp,
  normalizeRelPath as normalizePosix,
  relativePosixPath,
} from "../vault/index.ts";

export { dirnamePosix, formatMinuteTimestamp, normalizePosix, relativePosixPath };

export type EntryOrigin = "daily" | "board";
export type TimePeriod = "morning" | "afternoon" | "evening";
export type TimelineStatus = "待整理" | "整理中" | "仅供参考" | "已完成";

export const TIMELINE_STATUS_ORDER: TimelineStatus[] = [
  "待整理",
  "整理中",
  "仅供参考",
  "已完成",
];

export interface TimelineEntry {
  id: string;
  path: string;
  origin: EntryOrigin;
  kind: string;
  title: string;
  rawBody: string;
  bodyMarkdown: string;
  createdAt: string;
  updatedAt: string;
  timestampMs: number;
  dateKey: string;
  timeText: string;
  period: TimePeriod;
  status: TimelineStatus;
  pinned: boolean;
  location?: string;
  tags: string[];
  boardTitle?: string;
  sourceId?: string;
  sourceUrl?: string;
  siteName?: string;
  imagePaths: string[];
}

export interface TimelineFilter {
  selectedDateKey: string | null;
  selectedPeriod: TimePeriod | "all";
  origin: "all" | EntryOrigin;
  status: "all" | TimelineStatus;
  pinnedOnly: boolean;
  tag: string | null;
  search: string;
}

export interface DayHeatmapCell {
  day: number;
  dateKey: string;
  count: number;
  level: 0 | 1 | 2 | 3 | 4;
  morning: number;
  afternoon: number;
  evening: number;
}

export interface MonthHeatmapData {
  year: number;
  month: number;
  firstWeekdayOffset: number;
  daysInMonth: number;
  days: DayHeatmapCell[];
}

export interface DailyMemoDraft {
  title?: string;
  body: string;
  tags?: string[];
  pinned?: boolean;
  location?: string;
  created?: Date;
  imageRelPaths?: string[];
  sourceUrl?: string;
  siteName?: string;
}

export interface FrontmatterPatch {
  pinned?: boolean;
  status?: TimelineStatus;
  updated?: string;
}

const VALID_STATUSES = new Set<string>(TIMELINE_STATUS_ORDER);

export function basenameNoExt(p: string): string {
  const norm = normalizePosix(p);
  const name = norm.slice(norm.lastIndexOf("/") + 1);
  return name.endsWith(".md") ? name.slice(0, -3) : name;
}

export function classifyPeriod(hour: number): TimePeriod {
  if (hour >= 5 && hour < 12) return "morning";
  if (hour >= 12 && hour < 18) return "afternoon";
  return "evening";
}

export function formatDateKey(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function normalizeStatus(
  rawStatus: string | undefined,
  origin: EntryOrigin,
  kind: string,
): TimelineStatus {
  const s = (rawStatus ?? "").trim();
  if (s === "待审核") return "待整理";
  if (VALID_STATUSES.has(s)) return s as TimelineStatus;
  if (origin === "board" && kind === "link") return "仅供参考";
  return "待整理";
}

export function sanitizeNoteFilename(raw: string, fallback = "闪念"): string {
  const cleaned = Array.from(raw, (char) => char.charCodeAt(0) < 32 ? " " : char)
    .join("")
    .replace(/[<>:"/\\|?*]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 48);
  return cleaned || fallback;
}
