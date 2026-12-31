// yj-patch: domain:cockpitSignals
import {
  countCockpitPlaceholders,
  type DigestProposal,
  type DigestStepUpdatePayload,
} from "./cockpitDigest.ts";
import {
  parseCockpitMarkdown,
  type CockpitActionItem,
  type CockpitKpiItem,
  type CockpitStepItem,
  type CockpitTrackItem,
} from "./cockpitMarkdown.ts";

export interface PendingKpiDrift {
  kpiLineIndex: number;
  label: string;
  currentValue: string;
  actualOpenCount: number;
  suggestedValue: string;
}

export interface MixedPlaceholdersInfo {
  placeholderCount: number;
  realCount: number;
  hasMix: boolean;
}

export interface StaleCockpitHint {
  staleDays: number;
  openHighCount: number;
  thresholdDays: number;
}

export const DEFAULT_STALE_ACTION_DAYS = 3;
const DAY_MS = 86_400_000;
const ACTION_STOPWORD_RE =
  /(?:待优化|待排查|待修复|待处理|待验收|待确认|跟进|优化|排查|修复|处理|验收|确认|补齐|更新|检查|核查|统一|左右|第|问题|一下|相关|以及|与|和)/g;
const FRAME_NUM_RE = /(\d+)\s*帧/g;
const VERSION_TOKEN_RE = /\bv(\d+(?:\.\d+)?)\b/gi;

const PENDING_KPI_LABEL_RE = /待处理|待办|未完成|open/i;
const RATIO_OR_UNIT_SKIP_RE = /\d\s*[/／%‰.]\s*\d|%/;
const FIRST_INT_RE = /\d+/;

function normalizeKey(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/[\p{P}\p{S}\s]+/gu, "");
}

function extractEntitySet(text: string, re: RegExp): Set<string> {
  const out = new Set<string>();
  const norm = text.normalize("NFKC").toLowerCase();
  for (const m of norm.matchAll(re)) out.add(m[1]);
  return out;
}

function setsDisjoint(a: Set<string>, b: Set<string>): boolean {
  if (a.size === 0 || b.size === 0) return false;
  for (const v of a) if (b.has(v)) return false;
  return true;
}

function stripActionStopwords(text: string): string {
  return normalizeKey(text.normalize("NFKC").replace(ACTION_STOPWORD_RE, ""));
}

function toBigrams(s: string): Set<string> {
  const out = new Set<string>();
  for (let i = 0; i <= s.length - 2; i++) out.add(s.slice(i, i + 2));
  return out;
}

/** Avoid colliding template siblings such as "导出蜂医 V5 整镜" vs "导出骇爪 V5 整镜". */
function hasDifferentSlotSubject(a: string, b: string): boolean {
  let prefix = 0;
  const minLen = Math.min(a.length, b.length);
  while (prefix < minLen && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < minLen - prefix && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) suffix++;
  const midA = a.slice(prefix, a.length - suffix);
  const midB = b.slice(prefix, b.length - suffix);
  return prefix >= 2 && suffix >= 2 && midA.length >= 2 && midB.length >= 2 && Math.abs(midA.length - midB.length) <= 1;
}

function isNearDuplicateAction(existingTitle: string, candidateTitle: string): boolean {
  if (setsDisjoint(extractEntitySet(existingTitle, FRAME_NUM_RE), extractEntitySet(candidateTitle, FRAME_NUM_RE))) {
    return false;
  }
  if (setsDisjoint(extractEntitySet(existingTitle, VERSION_TOKEN_RE), extractEntitySet(candidateTitle, VERSION_TOKEN_RE))) {
    return false;
  }
  const a = stripActionStopwords(existingTitle);
  const b = stripActionStopwords(candidateTitle);
  if (a.length < 6 || b.length < 6) return false;
  if (hasDifferentSlotSubject(a, b)) return false;
  const bgA = toBigrams(a);
  const bgB = toBigrams(b);
  let common = 0;
  for (const g of bgA) if (bgB.has(g)) common++;
  const dice = (2 * common) / (bgA.size + bgB.size);
  return common >= 4 && dice >= 0.42;
}

export function detectStaleCockpitActions(
  md: string,
  lastModifiedMs: number | null | undefined,
  nowMs: number = Date.now(),
  thresholdDays: number = DEFAULT_STALE_ACTION_DAYS,
): StaleCockpitHint | null {
  if (
    lastModifiedMs === null ||
    lastModifiedMs === undefined ||
    !Number.isFinite(lastModifiedMs) ||
    lastModifiedMs <= 0 ||
    lastModifiedMs > nowMs
  ) {
    return null;
  }
  const parsed = parseCockpitMarkdown(md);
  const openHighCount = parsed.actions.filter((a) => !a.done && (a.prio === "P0" || a.prio === "P1")).length;
  if (openHighCount === 0) return null;
  const staleDays = Math.floor((nowMs - lastModifiedMs) / DAY_MS);
  if (staleDays < thresholdDays) return null;
  return { staleDays, openHighCount, thresholdDays };
}

function findUniqueOrLine<T extends { lineIndex: number }>(
  items: readonly T[],
  keyOf: (item: T) => string,
  matchKey: string | undefined,
  lineIndex: number | undefined,
): T | null {
  if (matchKey) {
    const hits = items.filter((item) => keyOf(item) === matchKey);
    if (hits.length === 1) return hits[0];
    if (lineIndex !== undefined) return hits.find((h) => h.lineIndex === lineIndex) ?? null;
    return null;
  }
  if (lineIndex === undefined) return null;
  return items.find((item) => item.lineIndex === lineIndex) ?? null;
}

function findStepTarget(
  tracks: readonly CockpitTrackItem[],
  opts: DigestStepUpdatePayload,
): CockpitStepItem | null {
  const scope = opts.trackName ? tracks.filter((t) => t.name === opts.trackName) : tracks;
  if (opts.matchLabel) {
    const hits = scope.flatMap((t) => t.steps.filter((s) => s.label === opts.matchLabel));
    if (hits.length === 1) return hits[0];
    if (opts.lineIndex !== undefined) return hits.find((s) => s.lineIndex === opts.lineIndex) ?? null;
    return null;
  }
  if (opts.lineIndex === undefined) return null;
  for (const track of scope) {
    const hit = track.steps.find((s) => s.lineIndex === opts.lineIndex);
    if (hit) return hit;
  }
  return null;
}

export function detectPendingKpiDrift(md: string): PendingKpiDrift | null {
  const parsed = parseCockpitMarkdown(md);
  const actualOpenCount = parsed.actions.filter((a) => !a.done).length;
  for (const kpi of parsed.kpis) {
    if (kpi.warn) continue;
    if (!PENDING_KPI_LABEL_RE.test(kpi.label)) continue;
    const rawVal = kpi.value.trim();
    if (!rawVal || RATIO_OR_UNIT_SKIP_RE.test(rawVal)) continue;
    const m = FIRST_INT_RE.exec(rawVal);
    if (!m) continue;
    const currentCount = Number.parseInt(m[0], 10);
    if (!Number.isFinite(currentCount) || currentCount === actualOpenCount) continue;
    return {
      kpiLineIndex: kpi.lineIndex,
      label: kpi.label,
      currentValue: kpi.value,
      actualOpenCount,
      suggestedValue: rawVal.replace(FIRST_INT_RE, String(actualOpenCount)),
    };
  }
  return null;
}

export function detectMixedPlaceholders(md: string): MixedPlaceholdersInfo {
  const parsed = parseCockpitMarkdown(md);
  const placeholderCount = countCockpitPlaceholders(md);
  const totalCoreItems = parsed.actions.length + parsed.tracks.length;
  const realCount = Math.max(0, totalCoreItems - placeholderCount);
  return {
    placeholderCount,
    realCount,
    hasMix: placeholderCount > 0 && realCount > 0,
  };
}

function actionAddConflict(actions: readonly CockpitActionItem[], title: string, priority?: string): string | null {
  const norm = normalizeKey(title);
  if (!norm) return null;
  const dup = actions.find((a) => normalizeKey(a.title) === norm);
  if (dup) {
    if (dup.done) return "已有同名已完成行动";
    if (priority && dup.prio !== priority) {
      return `已有同名行动（当前 ${dup.prio}，提案 ${priority}）`;
    }
    return "已有同名待办";
  }
  const near = actions.find((a) => isNearDuplicateAction(a.title, title));
  if (!near) return null;
  return near.done ? `与已完成项「${near.title}」相近` : `可能与现有「${near.title}」重复`;
}

function kpiUpdateConflict(target: CockpitKpiItem, value?: string, label?: string, tone?: string): string | null {
  if (!target.warn) return null;
  const changesValue = value !== undefined && value.trim() !== target.value.trim();
  const changesLabel = label !== undefined && label.trim() !== target.label.trim();
  if (changesValue || changesLabel || tone === "neutral") {
    return "会覆盖底线警示（warn）指标";
  }
  return null;
}

export function detectProposalConflicts(
  currentMd: string,
  proposals: readonly DigestProposal[],
): Record<string, string> {
  const parsed = parseCockpitMarkdown(currentMd);
  const conflicts: Record<string, string> = {};

  for (const p of proposals) {
    let reason: string | null = null;
    switch (p.op) {
      case "add_action":
        reason = actionAddConflict(parsed.actions, p.payload.title, p.payload.priority);
        break;
      case "update_action": {
        const target = findUniqueOrLine(parsed.actions, (a) => a.title, p.payload.matchTitle, p.payload.lineIndex);
        if (target && target.done && p.payload.done === false) {
          reason = "会把已完成项改回未完成";
        }
        break;
      }
      case "add_track": {
        const norm = normalizeKey(p.payload.name);
        if (norm && parsed.tracks.some((t) => normalizeKey(t.name) === norm)) {
          reason = "已有同名推进项";
        }
        break;
      }
      case "update_step": {
        const target = findStepTarget(parsed.tracks, p.payload);
        if (target && target.state === "ok" && p.payload.state && p.payload.state !== "ok") {
          reason = "会把已完成步骤改回未完成";
        }
        break;
      }
      case "set_quote": {
        const track = findUniqueOrLine(parsed.tracks, (t) => t.name, p.payload.trackName, p.payload.trackLineIndex);
        if (
          track &&
          track.quote.trim() &&
          !track.quoteSource.includes("初始模板") &&
          normalizeKey(track.quote) !== normalizeKey(p.payload.quote)
        ) {
          reason = "会替换已有原话";
        }
        break;
      }
      case "add_kpi": {
        const norm = normalizeKey(p.payload.label);
        const dup = norm ? parsed.kpis.find((k) => normalizeKey(k.label) === norm) : undefined;
        if (dup) {
          reason = dup.warn ? "与已有底线警示（warn）指标同名" : "已有同名指标";
        }
        break;
      }
      case "update_kpi": {
        const target = findUniqueOrLine(parsed.kpis, (k) => k.label, p.payload.matchLabel, p.payload.lineIndex);
        if (target) {
          reason = kpiUpdateConflict(target, p.payload.value, p.payload.label, p.payload.tone);
        }
        break;
      }
      default:
        break;
    }
    if (reason) conflicts[p.id] = reason;
  }

  return conflicts;
}
