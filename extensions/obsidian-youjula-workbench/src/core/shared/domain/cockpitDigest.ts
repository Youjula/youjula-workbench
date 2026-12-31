// yj-patch: domain:cockpitDigest
import {
  addCockpitAction,
  addCockpitKpi,
  addCockpitStep,
  addCockpitTrack,
  deleteCockpitAction,
  deleteCockpitTrack,
  updateCockpitAction,
  updateCockpitKpi,
  updateCockpitPipeline,
  updateCockpitStep,
  updateCockpitTrack,
  upsertCockpitTrackQuote,
  type CockpitEditorStepState,
  type CockpitKpiTone,
} from "./cockpitEditor.ts";
import {
  parseCockpitMarkdown,
  parseQuoteWithSource,
  splitLinesPreserveEndings,
  toggleCockpitActionLine,
  type CockpitPriority,
  type CockpitStepItem,
  type CockpitTrackItem,
  type ParsedCockpit,
} from "./cockpitMarkdown.ts";

export const MAX_DIGEST_SOURCE_CHARS = 18000;
export const MAX_DIGEST_PROPOSALS = 20;

export type DigestSourceFormat = "auto" | "text" | "md" | "jsonl";
export interface DigestSourceInput { sourceLabel: string; rawText: string; format?: DigestSourceFormat; }
export interface DigestSourceChunk { sourceLabel: string; text: string; }
export interface DigestSourceResult { chunk: DigestSourceChunk; truncated: boolean; redactedCount: number; }
export type DigestProposalOp =
  | "add_action" | "update_action" | "add_track" | "update_track" | "add_step"
  | "update_step" | "set_quote" | "set_pipeline" | "add_kpi" | "update_kpi";
export type DigestConfidence = "high" | "medium" | "low";
export type DigestDropReason = "invalid_item" | "missing_fields" | "invalid_payload" | "max_limit";
export interface DigestParseResult { proposals: DigestProposal[]; rawCount: number; droppedCount: number; dropReasons: Partial<Record<DigestDropReason, number>>; parseError?: "bad_json" | "not_array"; }

export const COCKPIT_DIGEST_SYSTEM_PROMPT = [
  "你是项目态势控台（*_项目态势.md）的增量提炼器。",
  "只依据提供的「当前快照」与「来源片段」，输出严格 JSON 数组（不要输出解释、寒暄、Markdown 围栏或多余文字）。",
  "无明确状态变化时（如纯大白话总结、纯调研对比、历史旧交接、无新待办的发布回执），必须输出 []；禁止为了凑数编造待办、指标或重复推进项。",
  "每条 verbatimQuote 必须从来源片段逐字摘录，禁止改写或编造；不得用旧阶段内容回退「当前阶段」，不得随意覆盖已有 warn 底线指标。",
].join("\n");

export interface DigestActionAddPayload { title: string; detail?: string; priority?: CockpitPriority; }
export interface DigestActionUpdatePayload { lineIndex?: number; matchTitle?: string; title?: string; detail?: string; priority?: CockpitPriority; done?: boolean; }
export interface DigestTrackAddPayload { name: string; summary?: string; }
export interface DigestTrackUpdatePayload { lineIndex?: number; matchName?: string; name?: string; summary?: string; }
export interface DigestStepAddPayload { trackLineIndex?: number; trackName?: string; label: string; state?: CockpitEditorStepState; }
export interface DigestStepUpdatePayload { lineIndex?: number; trackName?: string; matchLabel?: string; label?: string; state?: CockpitEditorStepState; }
export interface DigestQuotePayload { trackLineIndex?: number; trackName?: string; quote: string; source?: string; }
export interface DigestPipelinePayload { pipeline: string; }
export interface DigestKpiAddPayload { label: string; value: string; sub?: string; tone?: CockpitKpiTone; }
export interface DigestKpiUpdatePayload { lineIndex?: number; matchLabel?: string; label?: string; value?: string; sub?: string; tone?: CockpitKpiTone; }

export type DigestProposalPayload =
  | DigestActionAddPayload | DigestActionUpdatePayload | DigestTrackAddPayload | DigestTrackUpdatePayload
  | DigestStepAddPayload | DigestStepUpdatePayload | DigestQuotePayload | DigestPipelinePayload
  | DigestKpiAddPayload | DigestKpiUpdatePayload;

export interface DigestProposalBase { id: string; summary: string; verbatimQuote: string; sourceLabel: string; confidence: DigestConfidence; quoteVerified: boolean; defaultSelected: boolean; }

export type DigestProposal =
  | (DigestProposalBase & { op: "add_action"; payload: DigestActionAddPayload })
  | (DigestProposalBase & { op: "update_action"; payload: DigestActionUpdatePayload })
  | (DigestProposalBase & { op: "add_track"; payload: DigestTrackAddPayload })
  | (DigestProposalBase & { op: "update_track"; payload: DigestTrackUpdatePayload })
  | (DigestProposalBase & { op: "add_step"; payload: DigestStepAddPayload })
  | (DigestProposalBase & { op: "update_step"; payload: DigestStepUpdatePayload })
  | (DigestProposalBase & { op: "set_quote"; payload: DigestQuotePayload })
  | (DigestProposalBase & { op: "set_pipeline"; payload: DigestPipelinePayload })
  | (DigestProposalBase & { op: "add_kpi"; payload: DigestKpiAddPayload })
  | (DigestProposalBase & { op: "update_kpi"; payload: DigestKpiUpdatePayload });

export interface DigestApplyItem { id: string; summary: string; before?: string; after?: string; }
export interface DigestSkipItem { id: string; reason: string; }
export interface DigestApplyResult { nextMd: string; applied: DigestApplyItem[]; skipped: DigestSkipItem[]; }

const MIN_VERIFIED_QUOTE_LEN = 4;
const BEARER_RE = /\b(Bearer\s+)(?!\[REDACTED\])[A-Za-z0-9._~+/=-]{8,}/gi;
const TOKEN_PREFIX_RE =
  /(?<![A-Za-z0-9])(sk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[A-Za-z0-9_-]{20,})/g;
const KV_SECRET_RE =
  /(?<![A-Za-z0-9_])((?:["'])?(?:api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|client[_-]?secret|token|secret|password)(?:["'])?\s*[:=]\s*)(["']?)(?!\[REDACTED\])([^\s"',;}\]\u3000-\u303f\uff00-\uffef\u4e00-\u9fff]{6,})\2/gi;
const SKIP_JSONL_TYPES = new Set(["meta", "usage", "tool_result", "tool_use", "system_event"]);
const JSONL_CHAT_KEYS = ["role", "message", "content", "text", "body", "sender", "author", "payload"] as const;
const VALID_PRIOS = new Set<string>(["P0", "P1", "P2"]);
const VALID_STEP_STATES = new Set<string>(["ok", "mid", "run", "wait", "todo"]);
const VALID_KPI_TONES = new Set<string>(["neutral", "warn"]);
const VALID_CONFIDENCES = new Set<string>(["high", "medium", "low"]);

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const optTrim = (v: unknown): string | undefined => (typeof v === "string" ? v.trim() : undefined);
const optNonEmpty = (v: unknown): string | undefined => optTrim(v) || undefined;
const optLineIndex = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : undefined;
const optEnum = <T extends string>(v: unknown, allowed: ReadonlySet<string>): T | undefined =>
  typeof v === "string" && allowed.has(v) ? (v as T) : undefined;
const singleLine = (s: string): string => s.replace(/\s*[\r\n]+\s*/g, " ").trim();
const lineTextAt = (md: string, idx: number): string | undefined =>
  splitLinesPreserveEndings(md)[idx]?.text.trim();
const formatPipe = (parsed: ParsedCockpit): string =>
  parsed.pipe.map((s) => (s.active ? `*${s.text}*` : s.text)).join(" -> ");
const formatTrackQuote = (t: CockpitTrackItem): string | undefined =>
  t.quote ? `${t.quote}${t.quoteSource ? ` —— ${t.quoteSource}` : ""}` : undefined;

function redactWithCount(text: string): { text: string; redactedCount: number } {
  let redactedCount = 0;
  let out = text.replace(BEARER_RE, (_, prefix: string) => { redactedCount++; return `${prefix}[REDACTED]`; });
  out = out.replace(TOKEN_PREFIX_RE, () => { redactedCount++; return "[REDACTED]"; });
  out = out.replace(KV_SECRET_RE, (_, prefix: string, q: string) => { redactedCount++; return `${prefix}${q}[REDACTED]${q}`; });
  return { text: out, redactedCount };
}

export function redactDigestSecrets(text: string): string {
  return redactWithCount(text ?? "").text;
}

function extractTextContent(val: unknown): string {
  if (typeof val === "string") return val.trim();
  if (!Array.isArray(val)) return "";
  return val.flatMap((item) => {
    if (typeof item === "string") return item.trim() ? [item.trim()] : [];
    if (!isRecord(item)) return [];
    const t = typeof item.type === "string" ? item.type.toLowerCase() : "";
    if (t === "thinking" || t === "reasoning" || t === "tool_result" || t === "tool_use" || t === "image") return [];
    return typeof item.text === "string" && item.text.trim() ? [item.text.trim()] : [];
  }).join("\n").trim();
}

function extractJsonlLine(obj: Record<string, unknown>): string | null {
  if (SKIP_JSONL_TYPES.has(typeof obj.type === "string" ? obj.type.toLowerCase() : "")) return null;
  const inner = isRecord(obj.message) ? obj.message : isRecord(obj.payload) ? obj.payload : obj;
  const rawRole = inner.role ?? inner.sender ?? inner.author ?? obj.role ?? obj.sender ?? obj.author;
  const role = typeof rawRole === "string" && rawRole.trim().length > 0 && rawRole.trim().length <= 32 ? rawRole.trim() : "";
  const content = extractTextContent(inner.content ?? inner.text ?? inner.body ?? obj.text ?? obj.content);
  return content ? (role ? `[${role}] ${content}` : content) : null;
}

function tryParseObject(line: string): Record<string, unknown> | null {
  if (!line.startsWith("{")) return null;
  try { const parsed: unknown = JSON.parse(line); return isRecord(parsed) ? parsed : null; } catch { return null; }
}

function looksLikeJsonl(lines: string[]): boolean {
  const nonEmpty = lines.map((l) => l.trim()).filter(Boolean);
  if (!nonEmpty.length) return false;
  let objStart = 0, parsedCount = 0, singleChatLike = false;
  for (const line of nonEmpty) {
    if (line.startsWith("{")) objStart++;
    const obj = tryParseObject(line);
    if (obj) { parsedCount++; if (JSONL_CHAT_KEYS.some((k) => k in obj)) singleChatLike = true; }
  }
  return nonEmpty.length === 1 ? parsedCount === 1 && singleChatLike : parsedCount >= 1 && objStart / nonEmpty.length >= 0.6;
}

export function normalizeDigestSource(input: DigestSourceInput): DigestSourceResult {
  const sourceLabel = singleLine(input.sourceLabel ?? "") || "未命名来源";
  const normalizedEol = (input.rawText ?? "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = normalizedEol.split("\n");
  const useJsonl = (input.format ?? "auto") === "jsonl" || ((input.format ?? "auto") === "auto" && looksLikeJsonl(lines));
  const extracted = useJsonl
    ? lines.map((raw) => { const obj = tryParseObject(raw.trim()); return obj ? extractJsonlLine(obj) : null; }).filter((s): s is string => s !== null).join("\n")
    : normalizedEol.trim();
  const { text: redacted, redactedCount } = redactWithCount(extracted);
  if (redacted.length <= MAX_DIGEST_SOURCE_CHARS) return { chunk: { sourceLabel, text: redacted }, truncated: false, redactedCount };
  const head = redacted.slice(0, MAX_DIGEST_SOURCE_CHARS);
  const nl = head.lastIndexOf("\n");
  return { chunk: { sourceLabel, text: nl >= MAX_DIGEST_SOURCE_CHARS * 0.8 ? head.slice(0, nl) : head }, truncated: true, redactedCount };
}

const PLACEHOLDER_ACTION_TITLES = new Set([
  "确认眼下最要紧的第一件事",
  "补齐下一阶段要做的配套项",
  "后续顺次推进事项",
]);
const PLACEHOLDER_TRACK_NAMES = new Set(["核心主线", "配套准备"]);

export function countCockpitPlaceholders(currentMd: string): number {
  const parsed = parseCockpitMarkdown(currentMd);
  const actions = parsed.actions.filter((a) => !a.done && PLACEHOLDER_ACTION_TITLES.has(a.title.trim())).length;
  const tracks = parsed.tracks.filter((t) => PLACEHOLDER_TRACK_NAMES.has(t.name.trim()) && (!t.quoteSource || t.quoteSource.includes("初始模板"))).length;
  return actions + tracks;
}

export function stripCockpitPlaceholders(currentMd: string): { nextMd: string; removedCount: number } {
  const parsed = parseCockpitMarkdown(currentMd);
  const ops: Array<{ lineIndex: number; kind: "action" | "track" }> = [
    ...parsed.actions
      .filter((a) => !a.done && PLACEHOLDER_ACTION_TITLES.has(a.title.trim()))
      .map((a) => ({ lineIndex: a.lineIndex, kind: "action" as const })),
    ...parsed.tracks
      .filter((t) => PLACEHOLDER_TRACK_NAMES.has(t.name.trim()) && (!t.quoteSource || t.quoteSource.includes("初始模板")))
      .map((t) => ({ lineIndex: t.lineIndex, kind: "track" as const })),
  ].sort((a, b) => b.lineIndex - a.lineIndex);
  let nextMd = currentMd;
  let removedCount = 0;
  for (const op of ops) {
    const updated = op.kind === "action" ? deleteCockpitAction(nextMd, op.lineIndex) : deleteCockpitTrack(nextMd, op.lineIndex);
    if (updated !== null && updated !== nextMd) {
      nextMd = updated;
      removedCount++;
    }
  }
  return { nextMd, removedCount };
}

export function buildCockpitDigestPrompt(currentMd: string, chunk: DigestSourceChunk): string {
  const parsed = parseCockpitMarkdown(currentMd);
  const label = singleLine(chunk.sourceLabel) || "未命名来源";
  const placeholderCount = countCockpitPlaceholders(currentMd);
  const snapshot = {
    title: parsed.title,
    actions: parsed.actions.map((a) => ({ lineIndex: a.lineIndex, done: a.done, prio: a.prio, title: a.title, note: a.note })),
    tracks: parsed.tracks.map((t) => ({
      lineIndex: t.lineIndex, name: t.name, score: t.score, note: t.note,
      steps: t.steps.map((s) => ({ lineIndex: s.lineIndex, state: s.state, label: s.label })),
      quote: t.quote, quoteSource: t.quoteSource,
    })),
    pipe: parsed.pipe,
    kpis: parsed.kpis.map((k) => ({ lineIndex: k.lineIndex, label: k.label, value: k.value, sub: k.sub, warn: k.warn })),
  };
  return [
    "你是项目态势控台（*_项目态势.md）的增量提炼助手。仅根据下方「来源片段」，提炼相对于「当前快照」确有依据的增量变更提案。",
    "硬性要求：",
    "1. 只输出严格 JSON 数组（不要输出任何解释文字），最多 12 项；无明确状态变化时必须输出 []。",
    "2. 宁缺毋滥：大白话阶段总结、纯调研对比、历史旧交接、无新待办的发布回执，不要为了填满 4 个区块而硬造假待办、假指标或重复推进项；不要用旧阶段内容把「当前阶段」往回改，不要随意改写已有 warn 底线指标。只有确有新增待办、真实进度变化或明确新决定时才提议。",
    "3. 每项格式：{ op, summary, verbatimQuote, sourceLabel, confidence, payload }。",
    `4. verbatimQuote 必须从来源片段原样逐字摘录（禁止改写或编造）；sourceLabel 填写「${label}」；confidence 取 \"high\" | \"medium\" | \"low\"。`,
    "5. 精炼与视角：用用户本人第一人称视角写短标题（建议 18 字以内，禁止「向用户确认」「请用户拍板」等 AI 口吻）；约束/验收标准放 detail 字段。行动清单只保留最要紧的 3～5 件（优先合并同类项），不要拆成零碎条目；推进项 summary 尽量简短。",
    "6. 允许的 op 与 payload：add_action { title, detail?, priority?: \"P0\"|\"P1\"|\"P2\" } | update_action { lineIndex?, matchTitle?, title?, detail?, priority?, done?: boolean } | add_track { name, summary? } | update_track { lineIndex?, matchName?, name?, summary? } | add_step { trackLineIndex?, trackName?, label, state?: \"ok\"|\"mid\"|\"run\"|\"wait\"|\"todo\" } | update_step { lineIndex?, trackName?, matchLabel?, label?, state? } | set_quote { trackLineIndex?, trackName?, quote, source? } | set_pipeline { pipeline } | add_kpi { label, value, sub?, tone?: \"neutral\"|\"warn\" } | update_kpi { lineIndex?, matchLabel?, label?, value?, sub?, tone?: \"neutral\"|\"warn\" }。",
    "7. 仅在确有新增/完成行动或阶段变化时，才同步提议 `update_kpi` 更新「待处理项」或「当前阶段」；有新流程阶段时才提议 `set_pipeline`。",
    placeholderCount > 0
      ? `8. 当前快照含 ${placeholderCount} 条初始模板占位项（如「确认眼下最要紧的第一件事」「核心主线」「配套准备」），切勿基于它们编造更新或重复照抄；系统会单独提供一键清理模板占位。`
      : "8. 修改已有项时尽量同时填 lineIndex 和原标题/名称/标签（matchTitle / matchName / matchLabel / trackName）。",
    "",
    "【当前快照】",
    JSON.stringify(snapshot),
    "",
    `【来源片段 · ${label}】`,
    chunk.text,
  ].join("\n");
}

function stripJsonFence(raw: string): string {
  const trimmed = raw.trim();
  const fenced = /^```(?:json)?\s*\r?\n?([\s\S]*?)\r?\n?```$/i.exec(trimmed);
  return (fenced ? fenced[1] : trimmed).trim();
}

function normalizeForQuoteCheck(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/[\p{P}\p{S}\s]+/gu, "");
}

function isQuoteVerified(verbatimQuote: string, sourceText: string): boolean {
  const q = normalizeForQuoteCheck(verbatimQuote);
  return q.length >= MIN_VERIFIED_QUOTE_LEN && normalizeForQuoteCheck(sourceText).includes(q);
}

function cleanObj(entries: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(entries)) if (v !== undefined) out[k] = v;
  return out;
}

function parseOpPayload(op: DigestProposalOp, p: Record<string, unknown>): DigestProposalPayload | null {
  const badEnum = (v: unknown, set: ReadonlySet<string>) => v !== undefined && !optEnum(v, set);
  const badOptText = (v: unknown) => v !== undefined && !optNonEmpty(v);
  switch (op) {
    case "add_action": {
      const title = optNonEmpty(p.title);
      if (!title || badEnum(p.priority, VALID_PRIOS)) return null;
      return cleanObj({ title, detail: optTrim(p.detail), priority: optEnum<CockpitPriority>(p.priority, VALID_PRIOS) }) as unknown as DigestActionAddPayload;
    }
    case "update_action": {
      const lineIndex = optLineIndex(p.lineIndex), matchTitle = optNonEmpty(p.matchTitle);
      const title = optNonEmpty(p.title), detail = optTrim(p.detail), priority = optEnum<CockpitPriority>(p.priority, VALID_PRIOS);
      if ((!matchTitle && lineIndex === undefined) || badOptText(p.title) || badEnum(p.priority, VALID_PRIOS)) return null;
      if (p.done !== undefined && typeof p.done !== "boolean") return null;
      if (title === undefined && detail === undefined && priority === undefined && p.done === undefined) return null;
      return cleanObj({ lineIndex, matchTitle, title, detail, priority, done: p.done }) as unknown as DigestActionUpdatePayload;
    }
    case "add_track": {
      const name = optNonEmpty(p.name);
      return name ? (cleanObj({ name, summary: optTrim(p.summary) }) as unknown as DigestTrackAddPayload) : null;
    }
    case "update_track": {
      const lineIndex = optLineIndex(p.lineIndex), matchName = optNonEmpty(p.matchName);
      const name = optNonEmpty(p.name), summary = optTrim(p.summary);
      if ((!matchName && lineIndex === undefined) || badOptText(p.name) || (name === undefined && summary === undefined)) return null;
      return cleanObj({ lineIndex, matchName, name, summary }) as unknown as DigestTrackUpdatePayload;
    }
    case "add_step": {
      const trackLineIndex = optLineIndex(p.trackLineIndex), trackName = optNonEmpty(p.trackName), label = optNonEmpty(p.label);
      if ((!trackName && trackLineIndex === undefined) || !label || badEnum(p.state, VALID_STEP_STATES)) return null;
      return cleanObj({ trackLineIndex, trackName, label, state: optEnum<CockpitEditorStepState>(p.state, VALID_STEP_STATES) }) as unknown as DigestStepAddPayload;
    }
    case "update_step": {
      const lineIndex = optLineIndex(p.lineIndex), trackName = optNonEmpty(p.trackName), matchLabel = optNonEmpty(p.matchLabel);
      const label = optNonEmpty(p.label), state = optEnum<CockpitEditorStepState>(p.state, VALID_STEP_STATES);
      if ((!matchLabel && lineIndex === undefined) || badOptText(p.label) || badEnum(p.state, VALID_STEP_STATES) || (label === undefined && state === undefined)) return null;
      return cleanObj({ lineIndex, trackName, matchLabel, label, state }) as unknown as DigestStepUpdatePayload;
    }
    case "set_quote": {
      const trackLineIndex = optLineIndex(p.trackLineIndex), trackName = optNonEmpty(p.trackName), quote = optNonEmpty(p.quote);
      return (!trackName && trackLineIndex === undefined) || !quote
        ? null
        : (cleanObj({ trackLineIndex, trackName, quote, source: optTrim(p.source) }) as unknown as DigestQuotePayload);
    }
    case "set_pipeline": {
      const pipeline = optNonEmpty(p.pipeline);
      return pipeline ? { pipeline } : null;
    }
    case "add_kpi": {
      const label = optNonEmpty(p.label), value = optNonEmpty(p.value);
      if (!label || !value || badEnum(p.tone, VALID_KPI_TONES)) return null;
      return cleanObj({ label, value, sub: optTrim(p.sub), tone: optEnum<CockpitKpiTone>(p.tone, VALID_KPI_TONES) }) as unknown as DigestKpiAddPayload;
    }
    case "update_kpi": {
      const lineIndex = optLineIndex(p.lineIndex), matchLabel = optNonEmpty(p.matchLabel);
      const label = optNonEmpty(p.label), value = optNonEmpty(p.value), sub = optTrim(p.sub), tone = optEnum<CockpitKpiTone>(p.tone, VALID_KPI_TONES);
      if ((!matchLabel && lineIndex === undefined) || badOptText(p.label) || badOptText(p.value) || badEnum(p.tone, VALID_KPI_TONES)) return null;
      if (label === undefined && value === undefined && sub === undefined && tone === undefined) return null;
      return cleanObj({ lineIndex, matchLabel, label, value, sub, tone }) as unknown as DigestKpiUpdatePayload;
    }
    default:
      return null;
  }
}

export function parseAndVerifyDigestProposalsWithStats(rawAiOutput: string, chunk: DigestSourceChunk): DigestParseResult {
  let parsed: unknown;
  try { parsed = JSON.parse(stripJsonFence(rawAiOutput ?? "")); } catch {
    return { proposals: [], rawCount: 0, droppedCount: 0, dropReasons: {}, parseError: "bad_json" };
  }
  if (!Array.isArray(parsed)) {
    return { proposals: [], rawCount: 0, droppedCount: 0, dropReasons: {}, parseError: "not_array" };
  }
  const results: DigestProposal[] = [];
  const dropReasons: Partial<Record<DigestDropReason, number>> = {};
  let droppedCount = 0;
  const drop = (reason: DigestDropReason) => { droppedCount++; dropReasons[reason] = (dropReasons[reason] ?? 0) + 1; };
  for (const item of parsed) {
    if (results.length >= MAX_DIGEST_PROPOSALS) { drop("max_limit"); continue; }
    if (!isRecord(item) || !isRecord(item.payload)) { drop("invalid_item"); continue; }
    const summary = optNonEmpty(item.summary), confidence = optEnum<DigestConfidence>(item.confidence, VALID_CONFIDENCES);
    const verbatimQuote = typeof item.verbatimQuote === "string" ? item.verbatimQuote.trim() : undefined;
    if (!summary || verbatimQuote === undefined || !confidence) { drop("missing_fields"); continue; }
    const op = item.op as DigestProposalOp, payload = parseOpPayload(op, item.payload);
    if (!payload) { drop("invalid_payload"); continue; }
    const quoteVerified = isQuoteVerified(verbatimQuote, chunk.text);
    results.push({ id: `dp-${results.length + 1}`, op, summary: singleLine(summary), verbatimQuote, sourceLabel: singleLine(optNonEmpty(item.sourceLabel) ?? chunk.sourceLabel), confidence, quoteVerified, defaultSelected: quoteVerified && confidence === "high", payload } as DigestProposal);
  }
  return { proposals: results, rawCount: parsed.length, droppedCount, dropReasons };
}

export function parseAndVerifyDigestProposals(rawAiOutput: string, chunk: DigestSourceChunk): DigestProposal[] {
  return parseAndVerifyDigestProposalsWithStats(rawAiOutput, chunk).proposals;
}

interface DigestAnchors { actions: Map<number, string>; tracks: Map<number, string>; steps: Map<number, { trackName: string; label: string }>; kpis: Map<number, string>; }
const rekey = (map: Map<number, string>, oldVal: string, nextVal: string | undefined): void => { if (nextVal) for (const [k, v] of map) if (v === oldVal) map.set(k, nextVal); };

function pickByAnchor<T extends { lineIndex: number }>(items: readonly T[], keyOf: (item: T) => string, matchKey: string | undefined, lineIndex: number | undefined, anchorMap: ReadonlyMap<number, string>): T | null {
  if (matchKey) {
    const hits = items.filter((item) => keyOf(item) === matchKey);
    return hits.length === 1 ? hits[0] : (lineIndex !== undefined ? hits.find((h) => h.lineIndex === lineIndex) ?? null : null);
  }
  if (lineIndex === undefined) return null;
  const anchor = anchorMap.get(lineIndex);
  if (anchor !== undefined) {
    const hits = items.filter((item) => keyOf(item) === anchor);
    return hits.length === 1 ? hits[0] : hits.find((h) => h.lineIndex === lineIndex) ?? null;
  }
  return items.find((item) => item.lineIndex === lineIndex) ?? null;
}

function pickStep(tracks: readonly CockpitTrackItem[], opts: DigestStepUpdatePayload, stepAnchors: DigestAnchors["steps"]): { track: CockpitTrackItem; step: CockpitStepItem } | null {
  const anchor = opts.lineIndex !== undefined ? stepAnchors.get(opts.lineIndex) : undefined;
  const scopeTrack = opts.trackName ?? anchor?.trackName;
  const targetLabel = opts.matchLabel ?? anchor?.label;
  const candidateTracks = scopeTrack ? tracks.filter((t) => t.name === scopeTrack) : tracks;
  if (targetLabel) {
    const hits = candidateTracks.flatMap((track) => track.steps.filter((s) => s.label === targetLabel).map((step) => ({ track, step })));
    return hits.length === 1 ? hits[0] : (opts.lineIndex !== undefined ? hits.find((h) => h.step.lineIndex === opts.lineIndex) ?? null : null);
  }
  if (opts.lineIndex === undefined || anchor) return null;
  for (const track of candidateTracks) {
    const step = track.steps.find((s) => s.lineIndex === opts.lineIndex);
    if (step) return { track, step };
  }
  return null;
}

type StepOutcome = { status: "applied"; nextMd: string; before?: string; after?: string } | { status: "skip"; reason: string };

function applySingleProposal(nextMd: string, p: DigestProposal, anchors: DigestAnchors): StepOutcome {
  const live = parseCockpitMarkdown(nextMd);
  const notFound = (): StepOutcome => ({ status: "skip", reason: "未找到对应目标行，可能已被修改或删除" });
  const fail = (): StepOutcome => ({ status: "skip", reason: "无法应用该变更" });
  const finish = (updated: string | null, before?: string, after?: string): StepOutcome =>
    updated === null ? fail() : updated === nextMd ? { status: "skip", reason: "内容无变化" } : { status: "applied", nextMd: updated, before, after };
  const lastLine = (updated: string | null, pick: (d: ParsedCockpit) => number | undefined) => {
    const idx = updated ? pick(parseCockpitMarkdown(updated)) : undefined;
    return updated && idx !== undefined ? lineTextAt(updated, idx) : undefined;
  };
  switch (p.op) {
    case "add_action": { const u = addCockpitAction(nextMd, p.payload); return finish(u, undefined, lastLine(u, (d) => d.actions.at(-1)?.lineIndex)); }
    case "update_action": {
      const target = pickByAnchor(live.actions, (a) => a.title, p.payload.matchTitle, p.payload.lineIndex, anchors.actions);
      if (!target) return notFound();
      let cur: string | null = nextMd;
      if (p.payload.title !== undefined || p.payload.detail !== undefined || p.payload.priority !== undefined) {
        cur = updateCockpitAction(cur, target.lineIndex, p.payload);
        if (cur === null) return fail();
      }
      if (p.payload.done !== undefined && target.done !== p.payload.done) cur = toggleCockpitActionLine(cur, target.lineIndex);
      if (cur && cur !== nextMd && p.payload.title) rekey(anchors.actions, target.title, parseCockpitMarkdown(cur).actions.find((a) => a.lineIndex === target.lineIndex)?.title);
      return finish(cur, lineTextAt(nextMd, target.lineIndex), cur ? lineTextAt(cur, target.lineIndex) : undefined);
    }
    case "add_track": { const u = addCockpitTrack(nextMd, p.payload); return finish(u, undefined, lastLine(u, (d) => d.tracks.at(-1)?.lineIndex)); }
    case "update_track": {
      const target = pickByAnchor(live.tracks, (t) => t.name, p.payload.matchName, p.payload.lineIndex, anchors.tracks);
      if (!target) return notFound();
      const u = updateCockpitTrack(nextMd, target.lineIndex, p.payload);
      if (u && u !== nextMd && p.payload.name) {
        const nextName = parseCockpitMarkdown(u).tracks.find((t) => t.lineIndex === target.lineIndex)?.name;
        rekey(anchors.tracks, target.name, nextName);
        if (nextName) for (const [k, v] of anchors.steps) if (v.trackName === target.name) anchors.steps.set(k, { ...v, trackName: nextName });
      }
      return finish(u, lineTextAt(nextMd, target.lineIndex), u ? lineTextAt(u, target.lineIndex) : undefined);
    }
    case "add_step": {
      const track = pickByAnchor(live.tracks, (t) => t.name, p.payload.trackName, p.payload.trackLineIndex, anchors.tracks);
      if (!track) return notFound();
      const u = addCockpitStep(nextMd, track.lineIndex, p.payload);
      return finish(u, undefined, lastLine(u, (d) => d.tracks.find((t) => t.lineIndex === track.lineIndex)?.steps.at(-1)?.lineIndex));
    }
    case "update_step": {
      const hit = pickStep(live.tracks, p.payload, anchors.steps);
      if (!hit) return notFound();
      const u = updateCockpitStep(nextMd, hit.step.lineIndex, p.payload);
      if (u && u !== nextMd && p.payload.label) {
        const nextLabel = parseCockpitMarkdown(u).tracks.find((t) => t.lineIndex === hit.track.lineIndex)?.steps.find((s) => s.lineIndex === hit.step.lineIndex)?.label;
        if (nextLabel) for (const [k, v] of anchors.steps) if (v.trackName === hit.track.name && v.label === hit.step.label) anchors.steps.set(k, { trackName: hit.track.name, label: nextLabel });
      }
      return finish(u, lineTextAt(nextMd, hit.step.lineIndex), u ? lineTextAt(u, hit.step.lineIndex) : undefined);
    }
    case "set_quote": {
      const track = pickByAnchor(live.tracks, (t) => t.name, p.payload.trackName, p.payload.trackLineIndex, anchors.tracks);
      if (!track) return notFound();
      const parsedInput = parseQuoteWithSource(p.payload.quote);
      const formatted = p.payload.source ? `${parsedInput.quote} —— ${p.payload.source}` : parsedInput.source || track.quoteSource || !p.sourceLabel ? p.payload.quote : `${parsedInput.quote} —— ${p.sourceLabel}`;
      const u = upsertCockpitTrackQuote(nextMd, track.lineIndex, formatted);
      const nextTrack = u ? parseCockpitMarkdown(u).tracks.find((t) => t.lineIndex === track.lineIndex) : undefined;
      return finish(u, formatTrackQuote(track), nextTrack ? formatTrackQuote(nextTrack) : undefined);
    }
    case "set_pipeline": {
      const u = updateCockpitPipeline(nextMd, p.payload.pipeline);
      return finish(u, live.pipe.length > 0 ? formatPipe(live) : undefined, u ? formatPipe(parseCockpitMarkdown(u)) : undefined);
    }
    case "add_kpi": { const u = addCockpitKpi(nextMd, p.payload); return finish(u, undefined, lastLine(u, (d) => d.kpis.at(-1)?.lineIndex)); }
    case "update_kpi": {
      const target = pickByAnchor(live.kpis, (k) => k.label, p.payload.matchLabel, p.payload.lineIndex, anchors.kpis);
      if (!target) return notFound();
      const u = updateCockpitKpi(nextMd, target.lineIndex, p.payload);
      if (u && u !== nextMd && p.payload.label) rekey(anchors.kpis, target.label, parseCockpitMarkdown(u).kpis.find((k) => k.lineIndex === target.lineIndex)?.label);
      return finish(u, lineTextAt(nextMd, target.lineIndex), u ? lineTextAt(u, target.lineIndex) : undefined);
    }
  }
}

export function applyDigestProposals(currentMd: string, proposals: readonly DigestProposal[], selectedIds: ReadonlySet<string>): DigestApplyResult {
  const initial = parseCockpitMarkdown(currentMd);
  const anchors: DigestAnchors = { actions: new Map(initial.actions.map((a) => [a.lineIndex, a.title])), tracks: new Map(initial.tracks.map((t) => [t.lineIndex, t.name])), steps: new Map(), kpis: new Map(initial.kpis.map((k) => [k.lineIndex, k.label])) };
  for (const t of initial.tracks) for (const s of t.steps) anchors.steps.set(s.lineIndex, { trackName: t.name, label: s.label });
  let nextMd = currentMd;
  const applied: DigestApplyItem[] = [], skipped: DigestSkipItem[] = [];
  for (const p of proposals) {
    if (!selectedIds.has(p.id)) continue;
    const outcome = applySingleProposal(nextMd, p, anchors);
    if (outcome.status === "skip") skipped.push({ id: p.id, reason: outcome.reason });
    else { nextMd = outcome.nextMd; applied.push({ id: p.id, summary: p.summary, before: outcome.before, after: outcome.after }); }
  }
  return { nextMd, applied, skipped };
}
