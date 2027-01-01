import { tr, getUiLanguage, type AiConsoleSettings, type AiProviderKind } from "../../shared/index.ts";
import { cliDisplayBasename, providerDisplayName } from "./error-redaction.ts";

export interface AiContextCard {
  placementId: string;
  sourceId: string;
  kind: string;
  title: string;
  text: string;
  url?: string;
  attachmentId?: string;
  imageDataUrl?: string;
  groupTitle?: string;
  wiredNeighbors?: string[];
}

export type AiScopeMode = "selected" | "board";

export type AiMessageContent =
  | string
  | Array<
      | { type: "text"; text: string }
      | {
          type: "image_url";
          image_url: { url: string; detail?: "low" | "high" | "auto" };
        }
    >;

export interface AiScopeSnapshot {
  boardId: string;
  scopeMode: AiScopeMode;
  cards: AiContextCard[];
  includedIds: string[];
  truncatedCount: number;
  totalChars: number;
  maxChars: number;
  imageCount: number;
  reusePersona: boolean;
  provider: AiProviderKind;
  destinationLabel: string;
}

export interface AiHistoryTurn {
  role: "user" | "assistant";
  content: string;
}

export interface AiChatRequest {
  question: string;
  scope: AiScopeSnapshot;
  history: AiHistoryTurn[];
  settings: AiConsoleSettings;
  signal?: AbortSignal;
  onDelta?: (delta: string, accumulated: string) => void;
  onReasoningDelta?: (delta: string, accumulated: string) => void;
  systemPromptOverride?: string;
  rawUserTurn?: boolean;
}

export interface AiChatResult {
  text: string;
  provider: AiProviderKind;
  model: string;
  latencyMs: number;
}

export interface AiProbeResult {
  ok: boolean;
  provider: AiProviderKind;
  latencyMs: number;
  detail: string;
  models?: string[];
}

/**
 * Freeze either selected canvas cards (plus 1-hop neighbors/@mentions) or
 * current-board cards under the user's max character budget.
 * Never traverses the rest of the Obsidian Vault.
 */
export function buildAiScopeSnapshot(
  boardId: string,
  selectedCards: AiContextCard[],
  settings: AiConsoleSettings,
  scopeMode: AiScopeMode = "selected",
): AiScopeSnapshot {
  const maxChars = settings.maxContextChars;
  const packed: AiContextCard[] = [];
  const includedIds: string[] = [];
  let totalChars = 0;
  let truncatedCount = 0;

  for (const card of selectedCards) {
    const cleanTitle = card.title.trim() || tr("未命名卡片", "Untitled card");
    const cleanText = card.text.trim();
    const entryLen = cleanTitle.length + cleanText.length + (card.url?.length ?? 0);
    if (totalChars + entryLen <= maxChars) {
      packed.push({ ...card, title: cleanTitle, text: cleanText });
      includedIds.push(card.placementId);
      totalChars += entryLen;
      continue;
    }

    const remaining = maxChars - totalChars - cleanTitle.length - 12;
    if (remaining >= 60 && packed.length === 0) {
      packed.push({
        ...card,
        title: cleanTitle,
        text: cleanText.slice(0, remaining),
      });
      includedIds.push(card.placementId);
      totalChars += cleanTitle.length + remaining;
    }
    truncatedCount += selectedCards.length - packed.length;
    break;
  }

  let destinationLabel = providerDisplayName(settings.provider);
  try {
    if (settings.provider === "hermes-gateway") {
      destinationLabel = `Hermes Gateway · ${new URL(settings.hermesGatewayUrl).host}`;
    } else if (settings.provider === "hermes-cli") {
      destinationLabel = `Hermes CLI · ${cliDisplayBasename(settings.hermesCliPath)}`;
    } else {
      destinationLabel = (getUiLanguage() === "en" ? `OpenAI-compatible · ${new URL(settings.openaiBaseUrl).host}` : `OpenAI 兼容 · ${new URL(settings.openaiBaseUrl).host}`);
    }
  } catch {
    // Incomplete provider URLs are common during editing. Keep the provider name only.
  }

  const imageCount = packed.filter((c) => Boolean(c.imageDataUrl)).length;

  return {
    boardId,
    scopeMode,
    cards: packed,
    includedIds,
    truncatedCount,
    totalChars,
    maxChars,
    imageCount,
    reusePersona: settings.reuseHermesPersona,
    provider: settings.provider,
    destinationLabel,
  };
}

export function buildAiMessages(
  request: AiChatRequest,
): Array<{ role: "system" | "user" | "assistant"; content: AiMessageContent }> {
  const personaRule = request.scope.reusePersona
    ? "允许结合你已知的用户个人背景与偏好回答，但不得越权扫描未传入的 Vault 文件。"
    : "仅依据下方显式传入的画布卡片与当前对话回答，不引用额外个人背景。";

  const cardsBlock =
    request.scope.cards.length > 0
      ? request.scope.cards
          .map((c, idx) => {
            const parts = [
              `[卡片 ${idx + 1}] ${c.title}（类型：${c.kind}）`,
              c.groupTitle ? `所属分组：${c.groupTitle}` : "",
              c.wiredNeighbors && c.wiredNeighbors.length > 0
                ? `连线关联：${c.wiredNeighbors.join("、")}`
                : "",
              c.url ? `链接：${c.url}` : "",
              c.imageDataUrl ? "图片附件：已随本条消息附上原图，请直接结合画面内容回答。" : "",
              c.text ? c.text : c.imageDataUrl ? "" : "（正文为空）",
            ].filter(Boolean);
            return parts.join("\n");
          })
          .join("\n\n---\n\n")
      : "（当前画板暂无内容卡片，请直接基于用户问题简要作答）";

  const systemPrompt = request.systemPromptOverride?.trim() || [
    "你是 Youjula 工作台里的研究与整理助手。回答清晰、直接、克制，默认使用简洁中文，自然对话即可；只有当用户明确要求分点、拆解清单或提炼要点时，才按清晰分点输出。",
    personaRule,
    "涉及具体卡片时顺带写明卡片名称；涉及附图时直接读取画面内容回答。",
    "能力边界：你不能直接改写磁盘文件或自动改动用户画布，但前端支持把你输出的 `yj-card` 代码块一键放到画布上。",
    "当用户明确要求把内容「加到画布 / 建卡片 / 拆成多张卡 / 存成便签或待办」时，不要回复“我没法写入画布”；请直接输出 1 到多个 ```yj-card 代码块（前端会渲染为结构化提案预览卡供用户一键落盘），不要再套外层 ```markdown 围栏：\n```yj-card\ntitle: 简短卡片标题\nkind: note\n---\n卡片正文（若是待办清单，将 kind 改为 checklist，正文每行使用 - [ ] 事项）\n```",
    "卡片排版铁律：便签正文必须使用标准 Markdown 层次（用 `###` 小节标题、`**加粗**` 锚点词、短列表或标准 GFM 表格呈现分镜表/对照表/参数表），禁止用纯文本 `【方括号】` 和竖线硬拼整段灰字墙；若有需要用户拍板勾选的「待确认 / 风险核对 / 执行待办」项，请单独拆成一张 `kind: checklist` 卡片，不要埋在长便签末尾。",
    "如果传入的卡片只是视频/网页的标题与几行简介、缺少字幕或正文，请如实说明缺少原内容，不要输出无意义的“请点开原链接看”提醒卡片。",
  ].join("\n");

  const recentHistory = request.history.slice(-6).map((h) => ({
    role: h.role,
    content: h.content,
  }));

  const scopeHeader =
    request.scope.scopeMode === "selected"
      ? "【当前画布已选上下文】"
      : "【当前画板卡片上下文（未单选 · 自动参阅本画板）】";

  const userTurn = request.rawUserTurn
    ? request.question.trim()
    : [
        scopeHeader,
        cardsBlock,
        "",
        "【用户问题】",
        request.question.trim(),
      ].join("\n");

  const imageParts = request.scope.cards
    .map((c) => c.imageDataUrl)
    .filter((url): url is string => Boolean(url))
    .map((url) => ({
      type: "image_url" as const,
      image_url: { url, detail: "auto" as const },
    }));

  const userContent: AiMessageContent =
    imageParts.length > 0
      ? [{ type: "text", text: userTurn }, ...imageParts]
      : userTurn;

  return [
    { role: "system", content: systemPrompt },
    ...recentHistory,
    { role: "user", content: userContent },
  ];
}

export function extractChatText(rawJson: string): { text: string; model?: string } {
  const parsed = JSON.parse(rawJson) as Record<string, unknown>;
  const model = typeof parsed.model === "string" ? parsed.model : undefined;
  const choices = parsed.choices;
  if (Array.isArray(choices) && choices.length > 0) {
    const first = choices[0] as Record<string, unknown>;
    const message = first.message as Record<string, unknown> | undefined;
    if (message) {
      if (typeof message.content === "string" && message.content.trim()) {
        return { text: message.content.trim(), model };
      }
      if (Array.isArray(message.content)) {
        const joined = message.content
          .map((part) =>
            part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string"
              ? (part as { text: string }).text
              : "",
          )
          .join("")
          .trim();
        if (joined) return { text: joined, model };
      }
    }
    if (typeof first.text === "string" && first.text.trim()) {
      return { text: first.text.trim(), model };
    }
  }
  for (const key of ["output_text", "reply", "response", "text", "content"]) {
    const val = parsed[key];
    if (typeof val === "string" && val.trim()) {
      return { text: val.trim(), model };
    }
  }
  throw Error(tr("模型返回格式不包含可识别的文本内容", "Unrecognized response. No text found."));
}
