// yj-patch: domain:cockpitDecision
import type { DigestConfidence, DigestProposal, DigestSourceChunk } from "./cockpitDigest.ts";
import {
  parseCockpitMarkdown,
  type CockpitActionItem,
  type CockpitKpiItem,
  type CockpitPriority,
  type CockpitTrackItem,
} from "./cockpitMarkdown.ts";

export type DecisionCategory =
  | "action_add"
  | "action_done"
  | "track_progress"
  | "decision_quote"
  | "kpi_metric"
  | "ignore";

export interface DecisionCandidate {
  id: string;
  sourceLabel: string;
  verbatimLine: string;
  category: DecisionCategory;
  confidence: DigestConfidence;
  priorityHint?: CockpitPriority;
  score: number;
}

export type DecisionSkipReason =
  | "code_block"
  | "structure"
  | "too_short"
  | "boilerplate"
  | "duplicate"
  | "low_score"
  | "max_limit"
  | "model_ignore"
  | "no_metric_value";

export interface DecisionSkippedLine {
  text: string;
  reason: DecisionSkipReason;
  score?: number;
}

export interface DecisionExtractReport {
  candidates: string[];
  skipped: DecisionSkippedLine[];
}

export interface CockpitDecisionClassifier {
  classify(candidates: readonly string[], sourceLabel: string): Promise<DecisionCandidate[]>;
}

const MIN_CANDIDATE_LEN = 8;
const MAX_CANDIDATE_LEN = 180;
const MAX_DECISION_CANDIDATES = 10;
const MAX_SKIPPED_REPORT = 40;
const MAX_SKIP_TEXT_LEN = 90;
const MAX_TITLE_LEN = 22;
const MAX_KPI_LABEL_LEN = 20;
const MIN_QUOTE_KEY_LEN = 4;

const STARTER_TRACK_NAMES = new Set(["核心主线", "配套准备"]);
const PROSE_FENCE_LANGS = new Set(["markdown", "md", "text", "txt", "plaintext"]);
const SKIP_FENCE_LANGS = new Set([
  "js", "javascript", "mjs", "cjs", "ts", "tsx", "jsx", "json", "jsonl", "bash", "sh", "shell", "zsh",
  "powershell", "ps1", "pwsh", "py", "python", "css", "scss", "less", "html", "htm", "sql", "yaml", "yml",
  "diff", "patch", "xml", "svg", "go", "rust", "rs", "java", "kt", "c", "cc", "cpp", "h", "hpp", "cmd", "bat",
]);

const CODE_FENCE_RE = /^\s*(```|~~~)\s*([A-Za-z0-9_+#-]*)/;
const HEADING_OR_RULE_RE = /^\s*(?:#{1,6}\s+.*|[-*_]{3,}|\|[\s:-]+\|[\s|:-]*)$/;
const TABLE_ROW_RE = /^\s*\|.*\|\s*$/;
const NOISE_LINE_RE =
  /^\s*(?:\[(?:tool|tool_use|tool_result|system|meta|usage|debug)[^\]]*\]|\{.*\}|at\s+\S+\s+\(.*:\d+|Command exited\b|Traceback\b|\$\s+\S+|https?:\/\/\S+$)/i;
const BOILERPLATE_RE =
  /^(?:你好|您好|嗨|早安|晚安|谢谢|感谢|辛苦了|收到|好的|没问题|明白了|了解|可以的|嗯嗯|哈哈|hello|hi|hey|thanks|thank\s+you|ok(?:ay)?|got\s+it|sure|sounds\s+good|已为您|请问还有|我可以帮你|有什么可以帮)[！!。.,，~\s]*$/i;
const CONVERSATIONAL_NOISE_RE =
  /(?:下面这段可以直接复制|可以直接复制到新会话|如果要看[^\n]{0,40}告诉我|如需[^\n]{0,30}(?:请|告诉我|随时)|告诉我即可|觉得顺手了告诉我|打开[^\n]{0,30}查看)/;
const LEADING_DECOR_RE = /^(?:[-*+]\s+|\d+[.)、]\s+|>\s*|\[[^\]]{1,24}\]\s+)+/;
const CHECKBOX_DONE_RE = /[-*]\s+\[[xX]\]/;
const CHECKBOX_OPEN_RE = /[-*]\s+\[\s\]/;

const DECISION_RE = /决定|拍板|确认|定下|约定|底线|红线|(?<!顺序)规则(?!快筛)|\b(?:decided|confirmed|agreed|decision|rule)\b/i;
const DONE_RE = /已完成|已通过|验收通过|已上线|已修复|已同步|已合入|已落地|已全部落地|已过审|搞定|完成|\b(?:done|completed|passed|shipped|fixed|merged|resolved)\b/i;
const STRONG_DONE_RE = /已完成|已通过|验收通过|已上线|已修复|已同步|已合入|已落地|已全部落地|已过审|已搞定|\b(?:completed|passed|shipped|fixed|merged|resolved)\b/i;
const ACTION_RE = /下一步|待办|需要|记得|阻塞|卡点|排查|补齐|安排|计划|待确认|修复|处理|补充|更新|联调|\b(?:todo|next\s*step|blocker|blocked|follow\s*up|action|need\s+to|must)\b/i;
const METRIC_NUM = "\\d{1,3}(?:,\\d{3})*(?:\\.\\d+)?|\\d+(?:\\.\\d+)?";
const METRIC_VALUE_RE = new RegExp(
  `\\$\\d+(?:\\.\\d+)?\\s*/\\s*\\d*[A-Za-z]+|(?<![A-Za-z0-9])(?:${METRIC_NUM})\\s*/\\s*(?:${METRIC_NUM})(?![A-Za-z0-9])|(?<![A-Za-z0-9])(?:${METRIC_NUM})\\s*(?:%|ms|秒|帧|项|条|GB|MB|KB|B|s)(?![A-Za-z0-9])`,
  "i",
);
const METRIC_CUE_RE = new RegExp(`占比|均值|耗时|总数|进度|${METRIC_VALUE_RE.source}`, "i");
const TRACK_RE = /推进|阶段|里程碑|验收|发布|归档|重构|上线|\b(?:milestone|phase|progress|review|launch)\b/i;
const HEDGE_RE = /可能|也许|或者|假设|如果|大概|暂不确定|maybe|perhaps|might/i;
const RESOLVED_POSTMORTEM_RE =
  /已修复|已改为|已上移|已解决|已闭环|已补回归|此前漏掉|此前导致|早先[^\n]{0,16}出现|偶发退出|（已[^）]{0,16}(?:修复|解决|改为|上移|补齐)）|违反[^\n]{0,24}（已/;
const UNRESOLVED_CUE_RE = /待修复|尚未修复|未解决|仍需修复|待排查/;
const NOT_DONE_CAVEAT_RE =
  /以下[^\n]{0,16}(?:时间|数据|数值|结果)为|实测值|需在|需要在|待验证|待确认|待处理|尚未|未完成|未提交|还没|仍然|仍需|体验|说明[：:]/;

const PRIO_P0_RE = /\bP0\b|紧急|阻塞|卡点|红线|底线|必须|立刻|马上|\b(?:urgent|blocker|critical)\b/i;
const PRIO_P1_RE = /\bP1\b|重点|优先|核心|验收|拍板|\b(?:important|high)\b/i;
const PRIO_P2_RE = /\bP2\b|后续|低优|顺便|有空|归档|\b(?:later|low)\b/i;

const AI_PHRASING_RE = /(?:请|向|由|供|建议|麻烦|让)?(?:用户|您)(?:确认|拍板|决定|选择|审核|反馈|核对)?/g;
const LEADING_FILLER_RE = /^(?:(?:对了|其实|顺便|决定|拍板|确认|定下|规则|下一步|待办|todo|已完成|我们|这里|今天|目前|需要|请|记得|先|把|将)[:：\s,，]*|对[:：\s,，]+)+/i;
const SENTENCE_SPLIT_RE = /[^。！？；!?]+[。！？；!?]?/g;
const WARN_CUE_RE = /底线|红线|风险|阻塞|警示|warn/i;
const PURE_SYMBOL_RE = /^[\p{P}\p{S}\s]+$/u;

const normalizeKey = (text: string): string =>
  text.normalize("NFKC").toLowerCase().replace(/[\p{P}\p{S}\s]+/gu, "");
const singleLine = (text: string): string => text.replace(/\s*[\r\n]+\s*/g, " ").trim();
const stripInlineNoise = (text: string): string =>
  singleLine(text)
    .replace(/^【(?:陛下|用户|提示|说明|注)】\s*/g, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\*\*|__|\*|`/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
const splitLongLine = (line: string): string[] => {
  const clean = line.trim();
  return clean.length <= MAX_CANDIDATE_LEN
    ? [clean]
    : (clean.match(SENTENCE_SPLIT_RE) ?? []).map((p) => p.trim()).filter(Boolean);
};

const pushSkip = (skipped: DecisionSkippedLine[], text: string, reason: DecisionSkipReason, score?: number): void => {
  if (skipped.length >= MAX_SKIPPED_REPORT) return;
  const clean = stripInlineNoise(text).slice(0, MAX_SKIP_TEXT_LEN);
  if (!clean) return;
  skipped.push(score === undefined ? { text: clean, reason } : { text: clean, reason, score });
};

export function extractDecisionCandidatesWithReport(chunk: DigestSourceChunk): DecisionExtractReport {
  const rawLines = (chunk.text ?? "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  const seen = new Set<string>();
  const out: string[] = [];
  const skipped: DecisionSkippedLine[] = [];
  let inFence = false, fenceSkip = false, fenceChar = "";

  for (const rawLine of rawLines) {
    const fm = CODE_FENCE_RE.exec(rawLine);
    if (fm) {
      if (!inFence) {
        const lang = (fm[2] ?? "").toLowerCase();
        inFence = true;
        fenceChar = fm[1][0];
        fenceSkip = !PROSE_FENCE_LANGS.has(lang) && (SKIP_FENCE_LANGS.has(lang) || lang === "");
      } else if (fm[1][0] === fenceChar && rawLine.trim().replace(/[`~]/g, "") === "") {
        inFence = false;
        fenceSkip = false;
      }
      continue;
    }
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    if (inFence && fenceSkip) {
      pushSkip(skipped, trimmed, "code_block");
      continue;
    }
    if (HEADING_OR_RULE_RE.test(trimmed) || TABLE_ROW_RE.test(trimmed) || NOISE_LINE_RE.test(trimmed)) {
      pushSkip(skipped, trimmed, "structure");
      continue;
    }

    for (const piece of splitLongLine(trimmed)) {
      if (piece.length < MIN_CANDIDATE_LEN || piece.length > MAX_CANDIDATE_LEN) {
        if (piece.length < MIN_CANDIDATE_LEN) pushSkip(skipped, piece, "too_short");
        continue;
      }
      const body = stripInlineNoise(piece.replace(LEADING_DECOR_RE, ""));
      if (body.length < MIN_CANDIDATE_LEN) { pushSkip(skipped, piece, "too_short"); continue; }
      if (BOILERPLATE_RE.test(body) || CONVERSATIONAL_NOISE_RE.test(body)) { pushSkip(skipped, piece, "boilerplate"); continue; }
      const key = normalizeKey(body);
      if (key.length < MIN_QUOTE_KEY_LEN) { pushSkip(skipped, piece, "too_short"); continue; }
      if (seen.has(key)) { pushSkip(skipped, piece, "duplicate"); continue; }
      seen.add(key);
      out.push(piece);
    }
  }
  return { candidates: out, skipped };
}

export function extractDecisionCandidates(chunk: DigestSourceChunk): string[] {
  return extractDecisionCandidatesWithReport(chunk).candidates;
}

const detectPriority = (text: string): CockpitPriority | undefined =>
  PRIO_P0_RE.test(text) ? "P0" : PRIO_P1_RE.test(text) ? "P1" : PRIO_P2_RE.test(text) ? "P2" : undefined;

function scoreCandidate(line: string): { category: DecisionCategory; score: number; priorityHint?: CockpitPriority } {
  const clean = stripInlineNoise(line);
  const cueText = line.replace(/`[^`]*`/g, " ");
  const isPostmortem = RESOLVED_POSTMORTEM_RE.test(clean) && !UNRESOLVED_CUE_RE.test(clean);
  const priorityHint = isPostmortem ? undefined : detectPriority(cueText);

  const isCaveat = NOT_DONE_CAVEAT_RE.test(clean);
  const scores: Record<Exclude<DecisionCategory, "ignore">, number> = {
    action_add: isPostmortem ? 0 : (CHECKBOX_OPEN_RE.test(line) ? 0.65 : 0) + (ACTION_RE.test(cueText) ? 0.5 : 0),
    action_done: isCaveat ? 0 : (CHECKBOX_DONE_RE.test(line) ? 0.65 : 0) + (DONE_RE.test(clean) ? 0.52 : 0) + (isPostmortem ? 0.35 : 0),
    track_progress: TRACK_RE.test(clean) ? 0.44 : 0,
    decision_quote: !isPostmortem && DECISION_RE.test(cueText) ? 0.58 : 0,
    kpi_metric: METRIC_CUE_RE.test(clean) ? 0.52 : 0,
  };
  if (/[:：|=]/.test(clean) && METRIC_VALUE_RE.test(clean)) scores.kpi_metric += 0.2;
  if (METRIC_VALUE_RE.test(clean)) scores.kpi_metric += 0.16;
  if (!isPostmortem && /下一步|待办|阻塞|卡点|\btodo\b|\bblocker\b/i.test(cueText)) scores.action_add += 0.28;
  if (!isPostmortem && /拍板|定下|底线|红线|决定|\bdecided\b|\bagreed\b/i.test(cueText)) scores.decision_quote += 0.22;
  if (!isCaveat && /已通过|验收通过|已完成|已上线|已修复|已合入|已全部落地|已过审/.test(clean) && !/下一步|待办|需要/.test(cueText)) scores.action_done += 0.28;
  if (priorityHint === "P0") { scores.action_add += scores.action_add > 0 ? 0.18 : 0.1; if (scores.decision_quote > 0) scores.decision_quote += 0.12; }
  if (priorityHint) scores.action_add += 0.08;
  let bestCat: DecisionCategory = "ignore", bestScore = 0;
  for (const [cat, raw] of Object.entries(scores) as Array<[Exclude<DecisionCategory, "ignore">, number]>) if (raw > bestScore) { bestScore = raw; bestCat = cat; }
  if (HEDGE_RE.test(clean)) bestScore -= 0.18;
  const clamped = Math.max(0, Math.min(1, Math.round(bestScore * 100) / 100));
  return clamped < 0.35 ? { category: "ignore", score: clamped, priorityHint } : { category: bestCat, score: clamped, priorityHint };
}

const scoreToConfidence = (score: number): DigestConfidence =>
  score >= 0.78 ? "high" : score >= 0.5 ? "medium" : "low";

export function classifyCandidatesRuleBasedWithReport(chunk: DigestSourceChunk): {
  candidates: DecisionCandidate[];
  skipped: DecisionSkippedLine[];
} {
  const sourceLabel = singleLine(chunk.sourceLabel ?? "") || "未命名来源";
  const extracted = extractDecisionCandidatesWithReport(chunk);
  const skipped = [...extracted.skipped];
  const scored: DecisionCandidate[] = [];
  for (const verbatimLine of extracted.candidates) {
    const res = scoreCandidate(verbatimLine);
    if (res.category === "ignore") {
      pushSkip(skipped, verbatimLine, "low_score", res.score);
      continue;
    }
    scored.push({
      id: "",
      sourceLabel,
      verbatimLine,
      category: res.category,
      confidence: scoreToConfidence(res.score),
      ...(res.priorityHint ? { priorityHint: res.priorityHint } : {}),
      score: res.score,
    });
  }
  scored.sort((a, b) => b.score - a.score);
  for (const extra of scored.slice(MAX_DECISION_CANDIDATES)) {
    pushSkip(skipped, extra.verbatimLine, "max_limit", extra.score);
  }
  return {
    candidates: scored.slice(0, MAX_DECISION_CANDIDATES).map((item, idx) => ({ ...item, id: `dc-${idx + 1}` })),
    skipped,
  };
}

export function classifyCandidatesRuleBased(chunk: DigestSourceChunk): DecisionCandidate[] {
  return classifyCandidatesRuleBasedWithReport(chunk).candidates;
}

const stripPrefixes = (line: string): string =>
  stripInlineNoise(singleLine(line).replace(LEADING_DECOR_RE, "").replace(/^\[[ xX]\]\s*/, "").replace(/^\[P[012]\]\s*/i, ""));

function toShortTitle(line: string, maxLen = MAX_TITLE_LEN): string {
  let cleaned = line;
  for (let i = 0; i < 3; i++) {
    const next = stripPrefixes(cleaned)
      .replace(AI_PHRASING_RE, "")
      .replace(LEADING_FILLER_RE, "")
      .replace(/^\[[ xX]\]\s*/, "")
      .replace(/^\[P[012]\]\s*/i, "")
      .replace(/[。.!！]+$/g, "")
      .trim();
    if (next === cleaned) break;
    cleaned = next;
  }
  if (!cleaned) cleaned = stripPrefixes(line).replace(AI_PHRASING_RE, "").trim() || "推进项";
  if (cleaned.length <= maxLen) return cleaned;
  const clause = /^([^，,；;：:。]+)[，,；;：:。]/.exec(cleaned)?.[1]?.trim();
  if (clause && clause.length >= 6 && clause.length <= maxLen) return clause;
  return `${cleaned.slice(0, maxLen - 1)}…`;
}

function overlapScore(needle: string, haystack: string): number {
  const a = normalizeKey(needle), b = normalizeKey(haystack);
  if (a.length < 2 || b.length < 2) return 0;
  if (b.includes(a) || a.includes(b)) return Math.min(a.length, b.length) + 10;
  let hits = 0;
  for (let i = 0; i <= a.length - 2; i++) if (b.includes(a.slice(i, i + 2))) hits++;
  return hits;
}

function bestMatch<T>(items: readonly T[], textOf: (item: T) => string, line: string, minScore = 3): T | null {
  let best: T | null = null, bestScore = minScore - 1;
  for (const item of items) {
    const score = overlapScore(textOf(item), line);
    if (score > bestScore) { bestScore = score; best = item; }
  }
  return best;
}

const isStarterPlaceholderTrack = (t: CockpitTrackItem): boolean =>
  STARTER_TRACK_NAMES.has(t.name.trim()) && (!t.quoteSource || t.quoteSource.includes("初始模板"));

function pickTrackForQuote(tracks: readonly CockpitTrackItem[], line: string): CockpitTrackItem | null {
  const realTracks = tracks.filter((t) => !isStarterPlaceholderTrack(t));
  if (realTracks.length === 0) return null;
  return bestMatch(realTracks, (t) => t.name, line, 2) ?? realTracks[0];
}

function extractMetricPair(line: string): { label: string; value: string } | null {
  const clean = stripPrefixes(line);
  const kv = /^([^：:|＝=]{2,24}?)\s*[：:|＝=]\s*(.+)$/.exec(clean);
  if (kv) {
    const label = kv[1].trim();
    const rhs = kv[2].trim();
    if (!label || !rhs || PURE_SYMBOL_RE.test(label) || label.length < 2) return null;
    const valMatch = METRIC_VALUE_RE.exec(rhs);
    if (!valMatch) return null;
    return { label: label.slice(0, MAX_KPI_LABEL_LEN).trim(), value: valMatch[0].trim() };
  }
  const valMatch = METRIC_VALUE_RE.exec(clean);
  if (!valMatch) return null;
  const before = clean.slice(0, valMatch.index).replace(LEADING_FILLER_RE, "").replace(/[，,；;：:]+$/g, "").trim();
  const label = before.slice(0, MAX_KPI_LABEL_LEN).trim();
  if (!label || label.length < 2 || PURE_SYMBOL_RE.test(label)) return null;
  return { label, value: valMatch[0].trim() };
}

function canAutoCompleteAction(action: CockpitActionItem, rawLine: string): boolean {
  const clean = stripInlineNoise(rawLine);
  if (NOT_DONE_CAVEAT_RE.test(clean)) return false;
  if (!CHECKBOX_DONE_RE.test(rawLine) && !STRONG_DONE_RE.test(clean)) return false;
  const a = normalizeKey(action.title), b = normalizeKey(clean);
  if (a.length < 4 || b.length < 4) return false;
  if (b.includes(a)) return true;
  let hits = 0;
  for (let i = 0; i <= a.length - 2; i++) if (b.includes(a.slice(i, i + 2))) hits++;
  return hits >= 3 && hits / (a.length - 1) >= 0.72;
}

const verifyAgainstSource = (verbatimLine: string, sourceChunk?: DigestSourceChunk): boolean => {
  const q = normalizeKey(verbatimLine);
  return q.length >= MIN_QUOTE_KEY_LEN && (!sourceChunk || normalizeKey(sourceChunk.text).includes(q));
};

const findMatchingKpi = (kpis: readonly CockpitKpiItem[], label: string, line: string): CockpitKpiItem | null =>
  kpis.find((k) => normalizeKey(k.label) === normalizeKey(label)) ?? bestMatch(kpis, (k) => k.label, line, 3);

export function decisionCandidatesToProposals(
  candidates: readonly DecisionCandidate[],
  currentMd: string,
  sourceChunk?: DigestSourceChunk,
): DigestProposal[] {
  const parsed = parseCockpitMarkdown(currentMd);
  const proposals: DigestProposal[] = [];
  const bestQuoteByTrack = new Map<string, { idx: number; score: number }>();

  for (const c of candidates) {
    if (c.category === "ignore") continue;
    const detail = singleLine(c.verbatimLine);
    const title = toShortTitle(detail);
    const quoteVerified = verifyAgainstSource(c.verbatimLine, sourceChunk);
    const base = { id: "", verbatimQuote: c.verbatimLine, sourceLabel: c.sourceLabel, confidence: c.confidence, quoteVerified, defaultSelected: quoteVerified && c.confidence === "high" };

    if (c.category === "action_add") {
      const actionDetail = stripPrefixes(detail) || detail;
      proposals.push({ ...base, op: "add_action", summary: title, payload: { title, detail: actionDetail, priority: c.priorityHint ?? "P1" } });
    } else if (c.category === "action_done") {
      const action = parsed.actions.find((a) => !a.done && canAutoCompleteAction(a, c.verbatimLine));
      if (action) {
        proposals.push({ ...base, op: "update_action", summary: `完成：${title}`, payload: { lineIndex: action.lineIndex, matchTitle: action.title, done: true } });
      } else {
        const track = pickTrackForQuote(parsed.tracks, detail);
        proposals.push(track
          ? { ...base, op: "add_step", summary: `记为完成：${title}`, payload: { trackLineIndex: track.lineIndex, trackName: track.name, label: title, state: "ok" } }
          : { ...base, op: "add_track", summary: `已完成：${title}`, payload: { name: title, summary: detail } });
      }
    } else if (c.category === "decision_quote") {
      const track = pickTrackForQuote(parsed.tracks, detail);
      if (!track) {
        proposals.push({ ...base, op: "add_track", summary: `记录决策：${title}`, payload: { name: title, summary: detail } });
      } else {
        const prev = bestQuoteByTrack.get(track.name);
        const prop: DigestProposal = { ...base, op: "set_quote", summary: `决策：${title}`, payload: { trackLineIndex: track.lineIndex, trackName: track.name, quote: detail, source: c.sourceLabel } };
        if (!prev) {
          bestQuoteByTrack.set(track.name, { idx: proposals.length, score: c.score });
          proposals.push(prop);
        } else if (c.score > prev.score) {
          proposals[prev.idx] = prop;
          bestQuoteByTrack.set(track.name, { idx: prev.idx, score: c.score });
        }
      }
    } else if (c.category === "track_progress") {
      const track = bestMatch(parsed.tracks, (t) => t.name, detail, 3);
      proposals.push(track
        ? { ...base, op: "update_track", summary: `更新进度：${title}`, payload: { lineIndex: track.lineIndex, matchName: track.name, summary: title } }
        : { ...base, op: "add_track", summary: `新增推进：${title}`, payload: { name: title, summary: detail } });
    } else if (c.category === "kpi_metric") {
      const pair = extractMetricPair(detail);
      if (!pair) continue;
      const existing = findMatchingKpi(parsed.kpis, pair.label, detail);
      const tone = WARN_CUE_RE.test(detail) ? "warn" : undefined;
      const normTitle = normalizeKey(title);
      const sub = normTitle && normTitle !== normalizeKey(pair.label + pair.value) && normTitle !== normalizeKey(pair.label) ? title : undefined;
      proposals.push(existing
        ? { ...base, op: "update_kpi", summary: `更新指标：${existing.label} → ${pair.value}`, payload: { lineIndex: existing.lineIndex, matchLabel: existing.label, value: pair.value, ...(sub ? { sub } : {}), ...(tone ? { tone } : {}) } }
        : { ...base, op: "add_kpi", summary: `记录指标：${pair.label} ${pair.value}`, payload: { label: pair.label, value: pair.value, ...(sub ? { sub } : {}), ...(tone ? { tone } : {}) } });
    }
  }
  return proposals.map((p, idx) => ({ ...p, id: `jd-${idx + 1}` }));
}
