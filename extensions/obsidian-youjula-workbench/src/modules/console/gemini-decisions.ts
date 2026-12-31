import {
  classifyCandidatesRuleBasedWithReport,
  extractDecisionCandidatesWithReport,
  type CockpitDecisionClassifier,
  type CockpitPriority,
  type DecisionCandidate,
  type DecisionCategory,
  type DecisionSkippedLine,
  type DigestConfidence,
  type DigestSourceChunk,
} from "../../core/domain.ts";
import { tr, getUiLanguage, type AiConsoleSettings } from "../../shared/index.ts";
import {
  createDesktopHttpTransport,
  formatTransportError,
  sanitizeSecretError,
  type HttpTransport,
} from "./ai-provider.ts";

export const GEMINI_DECISIONS_ENDPOINT =
  "https://generativelanguage.googleapis.com/v1beta/decisions";
export const DEFAULT_GEMINI_DECISION_MODEL = "gemini-decision-2";

const MAX_REMOTE_CANDIDATES = 40;
const MAX_RETURNED_CANDIDATES = 10;
const MIN_CONFIDENCE_SCORE = 0.35;
const DEFAULT_DECISION_TIMEOUT_MS = 20_000;

const VALID_CATEGORIES = new Set<DecisionCategory>([
  "action_add",
  "action_done",
  "track_progress",
  "decision_quote",
  "kpi_metric",
  "ignore",
]);

const CATEGORY_CRITERIA: Record<DecisionCategory, string> = {
  action_add:
    "New concrete next step, TODO, open task, blocker, or follow-up that still needs to be done.",
  action_done:
    "Concrete work or milestone that is already finished, fixed, merged, passed verification, or shipped.",
  track_progress:
    "Status update on an ongoing workstream, phase, or milestone without being a final decision or closed TODO.",
  decision_quote:
    "Confirmed decision, design choice, scope boundary, rule, or red line agreed on.",
  kpi_metric:
    "Numeric metric, count, percentage, latency, price, quota, pass rate, or measurable target/result.",
  ignore:
    "Greeting, filler, meta-chatter, pure question without decision, code fragment, or unconfirmed speculation.",
};

const PRIO_P0_RE = /\bP0\b|紧急|阻塞|卡点|红线|底线|必须|立刻|马上|\b(?:urgent|blocker|critical)\b/i;
const PRIO_P1_RE = /\bP1\b|重点|优先|核心|验收|拍板|\b(?:important|high)\b/i;
const PRIO_P2_RE = /\bP2\b|后续|低优|顺便|有空|归档|\b(?:later|low)\b/i;

function detectPriorityHint(line: string): CockpitPriority | undefined {
  const cueText = line.replace(/`[^`]*`/g, " ");
  if (PRIO_P0_RE.test(cueText)) return "P0";
  if (PRIO_P1_RE.test(cueText)) return "P1";
  if (PRIO_P2_RE.test(cueText)) return "P2";
  return undefined;
}

function scoreToConfidence(score: number): DigestConfidence {
  return score >= 0.78 ? "high" : score >= 0.5 ? "medium" : "low";
}

function clamp01(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.max(0, Math.min(1, value));
}

function sanitizeModelName(raw?: string): string {
  const trimmed = (raw ?? "").trim();
  return trimmed || DEFAULT_GEMINI_DECISION_MODEL;
}

export interface GeminiDecisionsUsage {
  totalInputTokens: number;
  totalOutputTokens: number;
}

export interface GeminiDecisionsProbeResult {
  ok: boolean;
  model: string;
  latencyMs: number;
  detail: string;
  usage?: GeminiDecisionsUsage;
}

export interface GeminiDecisionsCallOptions {
  apiKey: string;
  model?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  httpTransport?: HttpTransport;
}

export interface CockpitFastExtractResult {
  candidates: DecisionCandidate[];
  skipped?: DecisionSkippedLine[];
  mode: "gemini" | "rule";
  modelLabel: string;
  fallbackReason?: string;
  usage?: GeminiDecisionsUsage;
}

export function buildGeminiDecisionsRequestBody(
  candidates: readonly string[],
  model = DEFAULT_GEMINI_DECISION_MODEL,
  contextText?: string,
): Record<string, unknown> {
  const sliced = candidates.slice(0, MAX_REMOTE_CANDIDATES);
  const input =
    contextText && contextText.trim()
      ? contextText.trim()
      : sliced.map((line, i) => `[${i}] ${line}`).join("\n");
  const questions: Record<string, unknown> = {};
  for (let i = 0; i < sliced.length; i++) {
    questions[`q_${i}`] = {
      type: "choice",
      instructions:
        `Classify candidate sentence [${i}] strictly based on the input context:\n` +
        `"""${sliced[i]}"""\n` +
        `Choose the single best project-cockpit category (pick "ignore" for chatter or unconfirmed speculation).`,
      criteria: CATEGORY_CRITERIA,
    };
  }
  return { model: sanitizeModelName(model), input, questions };
}

function parseUsage(raw: unknown): GeminiDecisionsUsage | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const u = raw as Record<string, unknown>;
  const totalInputTokens =
    typeof u.total_input_tokens === "number" && Number.isFinite(u.total_input_tokens)
      ? u.total_input_tokens
      : 0;
  const totalOutputTokens =
    typeof u.total_output_tokens === "number" && Number.isFinite(u.total_output_tokens)
      ? u.total_output_tokens
      : 0;
  return { totalInputTokens, totalOutputTokens };
}

export function parseGeminiDecisionsResponse(
  rawJson: string,
  candidates: readonly string[],
  sourceLabel: string,
  onSkip?: (entry: DecisionSkippedLine) => void,
): { candidates: DecisionCandidate[]; usage?: GeminiDecisionsUsage } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw Error(tr("Gemini Decisions 返回了无效 JSON", "Gemini Decisions returned invalid JSON"));
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw Error(tr("Gemini Decisions 返回结构异常", "Unexpected Gemini Decisions response"));
  }
  const obj = parsed as Record<string, unknown>;
  const answers = obj.answers;
  if (!answers || typeof answers !== "object" || Array.isArray(answers)) {
    throw Error(tr("Gemini Decisions 缺少 answers 字段", "The Gemini Decisions response lacks an answers field"));
  }
  const answerMap = answers as Record<string, unknown>;
  const safeSource = sourceLabel.replace(/\s*[\r\n]+\s*/g, " ").trim() || tr("未命名来源", "Untitled source");
  const scored: DecisionCandidate[] = [];

  for (let i = 0; i < Math.min(candidates.length, MAX_REMOTE_CANDIDATES); i++) {
    const entry = answerMap[`q_${i}`];
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const ans = entry as Record<string, unknown>;
    if (ans.type !== "choice" || typeof ans.choice !== "string") continue;
    const category = ans.choice as DecisionCategory;
    if (!VALID_CATEGORIES.has(category) || category === "ignore") {
      if (category === "ignore" && onSkip) {
        onSkip({ text: candidates[i].slice(0, 90), reason: "model_ignore" });
      }
      continue;
    }

    const probs =
      ans.probabilities && typeof ans.probabilities === "object" && !Array.isArray(ans.probabilities)
        ? (ans.probabilities as Record<string, unknown>)
        : null;
    const rawScore = clamp01(ans.confidence) ?? (probs ? clamp01(probs[category]) : null) ?? 0;
    const score = Math.round(rawScore * 100) / 100;
    if (score < MIN_CONFIDENCE_SCORE) {
      onSkip?.({ text: candidates[i].slice(0, 90), reason: "low_score", score });
      continue;
    }

    // Preserve the exact local verbatim line so remote output can never alter source provenance.
    const verbatimLine = candidates[i];
    const priorityHint = category === "action_add" || category === "decision_quote"
      ? detectPriorityHint(verbatimLine)
      : undefined;

    scored.push({
      id: "",
      sourceLabel: safeSource,
      verbatimLine,
      category,
      confidence: scoreToConfidence(score),
      ...(priorityHint ? { priorityHint } : {}),
      score,
    });
  }

  const sorted = scored.sort((a, b) => b.score - a.score);
  if (onSkip) {
    for (const extra of sorted.slice(MAX_RETURNED_CANDIDATES)) {
      onSkip({ text: extra.verbatimLine.slice(0, 90), reason: "max_limit", score: extra.score });
    }
  }
  return {
    candidates: sorted
      .slice(0, MAX_RETURNED_CANDIDATES)
      .map((item, idx) => ({ ...item, id: `dc-${idx + 1}` })),
    usage: parseUsage(obj.usage),
  };
}

function formatHttpError(status: number, body: string, apiKey: string): string {
  const cleanSnippet = sanitizeSecretError(body, [apiKey]).replace(/\s+/g, " ").trim().slice(0, 140);
  if (status === 401 || status === 403) {
    return (getUiLanguage() === "en" ? `Gemini authentication failed (HTTP ${status}). Check your API key.` : `Gemini 鉴权失败 (HTTP ${status}) · 请核对 API Key`);
  }
  if (status === 429) {
    return (getUiLanguage() === "en" ? `Gemini quota or rate limit reached (HTTP 429). Check your prepaid balance.${cleanSnippet ? ` · ${cleanSnippet}` : ""}` : `Gemini 额度或限频受限 (HTTP 429) · 若使用 Prepay 请确认余额 > $0${cleanSnippet ? `：${cleanSnippet}` : ""}`);
  }
  if (status === 404) {
    return tr("Gemini 模型或接口不存在 (HTTP 404) · 请核对模型名", "Gemini model or endpoint not found (HTTP 404). Check the model name.");
  }
  return (getUiLanguage() === "en" ? `Gemini Decisions request failed (HTTP ${status})${cleanSnippet ? ` · ${cleanSnippet}` : ""}` : `Gemini Decisions 请求失败 (HTTP ${status})${cleanSnippet ? `：${cleanSnippet}` : ""}`);
}

async function callGeminiDecisions(
  candidates: readonly string[],
  sourceLabel: string,
  options: GeminiDecisionsCallOptions,
  contextText?: string,
  onSkip?: (entry: DecisionSkippedLine) => void,
): Promise<{ candidates: DecisionCandidate[]; usage?: GeminiDecisionsUsage }> {
  const apiKey = options.apiKey.trim();
  if (!apiKey) throw Error(tr("未填写 Gemini API Key", "Enter a Gemini API key"));
  const sliced = candidates.slice(0, MAX_REMOTE_CANDIDATES);
  if (sliced.length === 0) return { candidates: [] };

  const model = sanitizeModelName(options.model);
  const http = options.httpTransport ?? createDesktopHttpTransport();
  const timeoutMs = Math.max(3000, Math.min(options.timeoutMs ?? DEFAULT_DECISION_TIMEOUT_MS, 60_000));
  const payload = buildGeminiDecisionsRequestBody(sliced, model, contextText);

  try {
    const res = await http({
      url: GEMINI_DECISIONS_ENDPOINT,
      method: "POST",
      headers: {
        "x-goog-api-key": apiKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
      timeoutMs,
      signal: options.signal,
    });
    if (res.status < 200 || res.status >= 300) {
      throw Error(formatHttpError(res.status, res.body, apiKey));
    }
    return parseGeminiDecisionsResponse(res.body, sliced, sourceLabel, onSkip);
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") throw err;
    throw Error(sanitizeSecretError(formatTransportError(err), [apiKey]));
  }
}

export function createGeminiDecisionsClassifier(
  options: GeminiDecisionsCallOptions & { contextText?: string },
): CockpitDecisionClassifier {
  return {
    async classify(candidates, sourceLabel) {
      const res = await callGeminiDecisions(candidates, sourceLabel, options, options.contextText);
      return res.candidates;
    },
  };
}

export async function probeGeminiDecisions(
  options: GeminiDecisionsCallOptions,
): Promise<GeminiDecisionsProbeResult> {
  const model = sanitizeModelName(options.model);
  const start = Date.now();
  try {
    const res = await callGeminiDecisions(
      ["明天需要修复登录超时问题"],
      "probe",
      options,
    );
    const latencyMs = Math.max(1, Date.now() - start);
    const tokenInfo = res.usage
      ? (getUiLanguage() === "en" ? ` · ${res.usage.totalInputTokens} input / ${res.usage.totalOutputTokens} output` : ` · 输入 ${res.usage.totalInputTokens} / 输出 ${res.usage.totalOutputTokens}`)
      : "";
    return {
      ok: true,
      model,
      latencyMs,
      detail: (getUiLanguage() === "en" ? `Connected (${latencyMs}ms${tokenInfo})` : `连接正常 (${latencyMs}ms${tokenInfo})`),
      usage: res.usage,
    };
  } catch (err) {
    const latencyMs = Math.max(1, Date.now() - start);
    return {
      ok: false,
      model,
      latencyMs,
      detail: sanitizeSecretError(formatTransportError(err), [options.apiKey]),
    };
  }
}

export async function resolveCockpitFastExtract(
  chunk: DigestSourceChunk,
  aiSettings: Pick<
    AiConsoleSettings,
    "decisionProvider" | "geminiApiKey" | "geminiDecisionModel" | "timeoutSec"
  >,
  options?: { signal?: AbortSignal; httpTransport?: HttpTransport },
): Promise<CockpitFastExtractResult> {
  const apiKey = aiSettings.geminiApiKey.trim();
  const model = sanitizeModelName(aiSettings.geminiDecisionModel);
  if (aiSettings.decisionProvider !== "gemini-decisions") {
    const report = classifyCandidatesRuleBasedWithReport(chunk);
    return {
      candidates: report.candidates,
      skipped: report.skipped,
      mode: "rule",
      modelLabel: tr("本地规则 · 零联网", "Local rules · Offline"),
    };
  }
  if (!apiKey) {
    const report = classifyCandidatesRuleBasedWithReport(chunk);
    return {
      candidates: report.candidates,
      skipped: report.skipped,
      mode: "rule",
      modelLabel: tr("本地规则（已自动回退）", "Using local rules as a fallback"),
      fallbackReason: tr("尚未填写 Gemini API Key", "Missing Gemini API key"),
    };
  }

  const extracted = extractDecisionCandidatesWithReport(chunk);
  const sliced = extracted.candidates.slice(0, MAX_REMOTE_CANDIDATES);
  const skipped: DecisionSkippedLine[] = [...extracted.skipped];
  for (const extra of extracted.candidates.slice(MAX_REMOTE_CANDIDATES)) {
    if (skipped.length >= 40) break;
    skipped.push({ text: extra.slice(0, 90), reason: "max_limit" });
  }
  if (sliced.length === 0) {
    return { candidates: [], skipped, mode: "gemini", modelLabel: (getUiLanguage() === "en" ? `${model} · 0 output tokens` : `${model} · 0 输出`) };
  }

  try {
    const res = await callGeminiDecisions(
      sliced,
      chunk.sourceLabel,
      {
        apiKey,
        model,
        timeoutMs: Math.min(aiSettings.timeoutSec * 1000, 30_000),
        signal: options?.signal,
        httpTransport: options?.httpTransport,
      },
      chunk.text,
      (entry) => {
        if (skipped.length < 40) skipped.push(entry);
      },
    );
    return {
      candidates: res.candidates,
      skipped,
      mode: "gemini",
      modelLabel: (getUiLanguage() === "en" ? `${model} · 0 output tokens` : `${model} · 0 输出`),
      usage: res.usage,
    };
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") throw err;
    const reason = sanitizeSecretError(formatTransportError(err), [apiKey]);
    const fallback = classifyCandidatesRuleBasedWithReport(chunk);
    return {
      candidates: fallback.candidates,
      skipped: fallback.skipped,
      mode: "rule",
      modelLabel: tr("本地规则（已自动回退）", "Using local rules as a fallback"),
      fallbackReason: reason,
    };
  }
}
