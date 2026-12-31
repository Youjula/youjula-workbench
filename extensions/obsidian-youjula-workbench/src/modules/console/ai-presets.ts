import { tr, getUiLanguage } from "../../shared/index.ts";
export type OpenAiPresetId =
  | "deepseek"
  | "openai"
  | "openrouter"
  | "ollama"
  | "lmstudio"
  | "custom";

export interface OpenAiPreset {
  id: OpenAiPresetId;
  label: string;
  baseUrl: string;
  defaultModel: string;
  requiresApiKey: boolean;
}

export const OPENAI_PRESETS: readonly OpenAiPreset[] = [
  {
    id: "deepseek",
    label: "DeepSeek",
    baseUrl: "https://api.deepseek.com/v1",
    defaultModel: "deepseek-chat",
    requiresApiKey: true,
  },
  {
    id: "openai",
    label: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-4o-mini",
    requiresApiKey: true,
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    defaultModel: "openai/gpt-4o-mini",
    requiresApiKey: true,
  },
  {
    id: "ollama",
    label: "Ollama",
    baseUrl: "http://127.0.0.1:11434/v1",
    defaultModel: "llama3.2",
    requiresApiKey: false,
  },
  {
    id: "lmstudio",
    label: "LM Studio",
    baseUrl: "http://127.0.0.1:1234/v1",
    defaultModel: "local-model",
    requiresApiKey: false,
  },
  {
    id: "custom",
    get label() { return tr("自定义", "Custom"); },
    baseUrl: "",
    defaultModel: "",
    requiresApiKey: false,
  },
];

export function isLoopbackUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return false;
    }
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    return (
      host === "localhost" ||
      host === "::1" ||
      host === "127.0.0.1" ||
      /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)
    );
  } catch {
    return false;
  }
}

export function detectOpenAiPresetId(baseUrl: string): OpenAiPresetId {
  try {
    const parsed = new URL(baseUrl.trim());
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    if (host === "api.deepseek.com") return "deepseek";
    if (host === "api.openai.com") return "openai";
    if (host === "openrouter.ai") return "openrouter";
    if (isLoopbackUrl(baseUrl) && parsed.port === "11434") return "ollama";
    if (isLoopbackUrl(baseUrl) && parsed.port === "1234") return "lmstudio";
    return "custom";
  } catch {
    return "custom";
  }
}

export function safeHostLabel(rawUrl: string, fallback = tr("地址未设置", "No URL set")): string {
  try {
    const parsed = new URL(rawUrl.trim());
    return parsed.host || fallback;
  } catch {
    return fallback;
  }
}

export const MAX_PARSED_MODELS = 500;

export function parseModelListResponse(rawJson: string): string[] {
  const parsed = JSON.parse(rawJson) as unknown;
  const rawItems: unknown[] = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === "object"
      ? Array.isArray((parsed as { data?: unknown }).data)
        ? ((parsed as { data: unknown[] }).data)
        : Array.isArray((parsed as { models?: unknown }).models)
          ? ((parsed as { models: unknown[] }).models)
          : []
      : [];

  const seen = new Set<string>();
  const models: string[] = [];
  for (const item of rawItems) {
    let candidate = "";
    if (typeof item === "string") {
      candidate = item.trim();
    } else if (item && typeof item === "object") {
      const obj = item as { id?: unknown; name?: unknown; model?: unknown };
      const raw =
        typeof obj.id === "string"
          ? obj.id
          : typeof obj.name === "string"
            ? obj.name
            : typeof obj.model === "string"
              ? obj.model
              : "";
      candidate = raw.trim();
    }
    if (candidate && !seen.has(candidate)) {
      seen.add(candidate);
      models.push(candidate);
      if (models.length >= MAX_PARSED_MODELS) break;
    }
  }
  return models;
}

export function tryParseModels(rawBody: string): string[] | undefined {
  try {
    return parseModelListResponse(rawBody);
  } catch {
    return undefined;
  }
}

export function formatModelsStatus(models: readonly string[]): string {
  if (models.length === 0) return tr("接口连通，未返回模型列表", "Connected. No models returned.");
  return models.length >= MAX_PARSED_MODELS
    ? (getUiLanguage() === "en" ? `Loaded ${models.length} models (limit reached)` : `已拉取 ${models.length} 个模型（已达上限）`)
    : (getUiLanguage() === "en" ? `Loaded ${models.length} models` : `已拉取 ${models.length} 个模型`);
}
