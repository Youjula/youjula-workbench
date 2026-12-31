import { normalizeLanguage, type LanguagePreference } from "./language.ts";
import type { CSSProperties } from "react";

export type TimelineHeaderStyle = "clean" | "banner";
export type TimelineDefaultView = "list" | "masonry";
export type AiProviderKind = "hermes-gateway" | "hermes-cli" | "openai-compatible";
export type AiDecisionProviderKind = "rule-based" | "gemini-decisions";
export type OpenAiPresetKey =
  | "deepseek"
  | "openai"
  | "openrouter"
  | "ollama"
  | "lmstudio"
  | "custom";

export interface OpenAiProfile {
  baseUrl: string;
  model: string;
  secretId?: string;
}
export type ConsoleDefaultDock = "right" | "float" | "left";
export type PaletteToolId =
  | "note"
  | "checklist"
  | "live-frame"
  | "link"
  | "column"
  | "subboard"
  | "frame"
  | "cast"
  | "media";

export const ALL_PALETTE_TOOL_IDS: readonly PaletteToolId[] = [
  "note",
  "checklist",
  "live-frame",
  "link",
  "column",
  "subboard",
  "frame",
  "cast",
  "media",
];

export const VISIBLE_PALETTE_TOOL_IDS: readonly PaletteToolId[] = [
  "note",
  "checklist",
  "live-frame",
  "link",
  "column",
  "subboard",
  "frame",
  "media",
];

export const AVAILABLE_PALETTE_TOOL_IDS_3A: readonly PaletteToolId[] = [
  "note",
  "link",
  "frame",
  "cast",
  "media",
];

export const DEFAULT_PINNED_PALETTE_TOOLS_3A: readonly PaletteToolId[] = [
  "note",
  "link",
  "frame",
  "media",
];

export const DEFAULT_PINNED_PALETTE_TOOLS_3B: readonly PaletteToolId[] = [
  "note",
  "checklist",
  "link",
  "column",
  "media",
];

export const DEFAULT_PINNED_PALETTE_TOOLS_4: readonly PaletteToolId[] = [
  "note",
  "checklist",
  "link",
  "column",
  "subboard",
  "media",
];

export const DEFAULT_PINNED_PALETTE_TOOLS_5: readonly PaletteToolId[] = [
  "note",
  "checklist",
  "live-frame",
  "link",
  "column",
  "subboard",
  "media",
];

export const DEFAULT_PINNED_PALETTE_TOOLS_6: readonly PaletteToolId[] = [
  "note",
  "checklist",
  "live-frame",
  "link",
  "column",
];

export interface AiConsoleSettings {
  provider: AiProviderKind;
  hermesGatewayUrl: string;
  hermesGatewayToken: string;
  hermesGatewayModel: string;
  hermesCliPath: string;
  openaiBaseUrl: string;
  openaiApiKey: string;
  openaiModel: string;
  activeOpenAiPreset?: OpenAiPresetKey;
  openaiProfiles?: Partial<Record<OpenAiPresetKey, OpenAiProfile>>;
  hermesGatewaySecretId?: string;
  geminiSecretId?: string;
  decisionProvider: AiDecisionProviderKind;
  geminiApiKey: string;
  geminiDecisionModel: string;
  reuseHermesPersona: boolean;
  maxContextChars: 6000 | 12000 | 24000;
  timeoutSec: 30 | 60 | 120;
  defaultDock: ConsoleDefaultDock;
}

export interface YoujulaWorkbenchSettings {
  language: LanguagePreference;
  notesRootDir: string;
  attachmentsDir: string;
  dailyNotesDir: string;
  accentHue: number;
  signatureGradient: boolean;
  timelineHeaderStyle: TimelineHeaderStyle;
  timelineDefaultView: TimelineDefaultView;
  pinnedPaletteTools?: PaletteToolId[];
  pinnedPaletteCustomized?: boolean;
  unsortedOrder?: string[];
  ai: AiConsoleSettings;
}

export const DEFAULT_AI_SETTINGS: AiConsoleSettings = {
  provider: "hermes-gateway",
  hermesGatewayUrl: "http://127.0.0.1:8642/v1/chat/completions",
  hermesGatewayToken: "",
  hermesGatewayModel: "",
  hermesCliPath: "hermes",
  openaiBaseUrl: "https://api.deepseek.com/v1",
  openaiApiKey: "",
  openaiModel: "deepseek-chat",
  decisionProvider: "rule-based",
  geminiApiKey: "",
  geminiDecisionModel: "gemini-decision-2",
  reuseHermesPersona: true,
  maxContextChars: 12000,
  timeoutSec: 60,
  defaultDock: "right",
};

export const DEFAULT_SETTINGS: YoujulaWorkbenchSettings = {
  language: "auto",
  notesRootDir: "Youjula Workbench/画板",
  attachmentsDir: "Youjula Workbench/attachments",
  dailyNotesDir: "Youjula Workbench/日常",
  accentHue: 243,
  signatureGradient: true,
  timelineHeaderStyle: "clean",
  timelineDefaultView: "list",
  pinnedPaletteTools: [...DEFAULT_PINNED_PALETTE_TOOLS_6],
  pinnedPaletteCustomized: false,
  unsortedOrder: [],
  ai: { ...DEFAULT_AI_SETTINGS },
};

export function normalizeDirSetting(raw: string, fallback: string): string {
  const cleaned = raw
    .trim()
    .replaceAll("\\", "/")
    .replace(/\/+/g, "/")
    .replace(/^\/+|\/+$/g, "");
  return cleaned || fallback;
}

export function normalizeHue(raw: unknown, fallback = DEFAULT_SETTINGS.accentHue): number {
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(n)) return fallback;
  const rounded = Math.round(n);
  return Math.max(0, Math.min(360, rounded));
}

const VALID_OPENAI_PRESET_KEYS = new Set<OpenAiPresetKey>([
  "deepseek",
  "openai",
  "openrouter",
  "ollama",
  "lmstudio",
  "custom",
]);

function normalizeOpenAiProfiles(
  raw: unknown,
): Partial<Record<OpenAiPresetKey, OpenAiProfile>> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const src = raw as Record<string, unknown>;
  const out: Partial<Record<OpenAiPresetKey, OpenAiProfile>> = {};
  for (const key of VALID_OPENAI_PRESET_KEYS) {
    const entry = src[key];
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const obj = entry as Record<string, unknown>;
    const baseUrl = typeof obj.baseUrl === "string" ? obj.baseUrl.trim() : "";
    const model = typeof obj.model === "string" ? obj.model.trim() : "";
    const secretId = typeof obj.secretId === "string" ? obj.secretId.trim() : "";
    out[key] = {
      baseUrl,
      model,
      ...(secretId ? { secretId } : {}),
    };
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function normalizeAiSettings(
  saved?: Partial<AiConsoleSettings> | null,
): AiConsoleSettings {
  const provider: AiProviderKind =
    saved?.provider === "hermes-cli" || saved?.provider === "openai-compatible"
      ? saved.provider
      : "hermes-gateway";
  const maxContextChars: 6000 | 12000 | 24000 =
    saved?.maxContextChars === 6000 || saved?.maxContextChars === 24000
      ? saved.maxContextChars
      : 12000;
  const timeoutSec: 30 | 60 | 120 =
    saved?.timeoutSec === 30 || saved?.timeoutSec === 120
      ? saved.timeoutSec
      : 60;
  const defaultDock: ConsoleDefaultDock =
    saved?.defaultDock === "left" || saved?.defaultDock === "float"
      ? saved.defaultDock
      : "right";

  const strOr = (v: unknown, fb: string) =>
    typeof v === "string" && v.trim() ? v.trim() : fb;
  const activeOpenAiPreset =
    typeof saved?.activeOpenAiPreset === "string" &&
    VALID_OPENAI_PRESET_KEYS.has(saved.activeOpenAiPreset as OpenAiPresetKey)
      ? (saved.activeOpenAiPreset as OpenAiPresetKey)
      : undefined;
  const isCustomPreset = activeOpenAiPreset === "custom";
  const openaiProfiles = normalizeOpenAiProfiles(saved?.openaiProfiles);
  const hermesGatewaySecretId =
    typeof saved?.hermesGatewaySecretId === "string" && saved.hermesGatewaySecretId.trim()
      ? saved.hermesGatewaySecretId.trim()
      : undefined;
  const geminiSecretId =
    typeof saved?.geminiSecretId === "string" && saved.geminiSecretId.trim()
      ? saved.geminiSecretId.trim()
      : undefined;

  return {
    provider,
    hermesGatewayUrl: strOr(
      saved?.hermesGatewayUrl,
      DEFAULT_AI_SETTINGS.hermesGatewayUrl,
    ),
    hermesGatewayToken:
      typeof saved?.hermesGatewayToken === "string"
        ? saved.hermesGatewayToken.trim()
        : "",
    hermesGatewayModel:
      typeof saved?.hermesGatewayModel === "string"
        ? saved.hermesGatewayModel.trim()
        : "",
    hermesCliPath: strOr(saved?.hermesCliPath, DEFAULT_AI_SETTINGS.hermesCliPath),
    openaiBaseUrl: isCustomPreset && typeof saved?.openaiBaseUrl === "string"
      ? saved.openaiBaseUrl.trim()
      : strOr(saved?.openaiBaseUrl, DEFAULT_AI_SETTINGS.openaiBaseUrl),
    openaiApiKey:
      typeof saved?.openaiApiKey === "string" ? saved.openaiApiKey.trim() : "",
    openaiModel: isCustomPreset && typeof saved?.openaiModel === "string"
      ? saved.openaiModel.trim()
      : strOr(saved?.openaiModel, DEFAULT_AI_SETTINGS.openaiModel),
    ...(activeOpenAiPreset ? { activeOpenAiPreset } : {}),
    ...(openaiProfiles ? { openaiProfiles } : {}),
    ...(hermesGatewaySecretId ? { hermesGatewaySecretId } : {}),
    ...(geminiSecretId ? { geminiSecretId } : {}),
    decisionProvider:
      saved?.decisionProvider === "gemini-decisions"
        ? "gemini-decisions"
        : "rule-based",
    geminiApiKey:
      typeof saved?.geminiApiKey === "string" ? saved.geminiApiKey.trim() : "",
    geminiDecisionModel: strOr(
      saved?.geminiDecisionModel,
      DEFAULT_AI_SETTINGS.geminiDecisionModel,
    ),
    reuseHermesPersona:
      typeof saved?.reuseHermesPersona === "boolean"
        ? saved.reuseHermesPersona
        : DEFAULT_AI_SETTINGS.reuseHermesPersona,
    maxContextChars,
    timeoutSec,
    defaultDock,
  };
}

const VALID_PALETTE_TOOL_SET = new Set<string>(ALL_PALETTE_TOOL_IDS);

export function normalizePinnedPaletteTools(
  raw: unknown,
  customized?: boolean,
  allowed: readonly PaletteToolId[] = VISIBLE_PALETTE_TOOL_IDS,
  fallback: readonly PaletteToolId[] = DEFAULT_PINNED_PALETTE_TOOLS_6,
): PaletteToolId[] {
  const allowedSet = new Set<PaletteToolId>(allowed);
  const safeFallback = fallback.filter((id) => allowedSet.has(id));
  const resolvedFallback =
    safeFallback.length > 0 ? safeFallback : [allowed[0] ?? "note"];
  if (customized !== true || !Array.isArray(raw)) {
    return [...resolvedFallback];
  }
  const seen = new Set<PaletteToolId>();
  const out: PaletteToolId[] = [];
  for (const item of raw) {
    if (
      typeof item === "string" &&
      VALID_PALETTE_TOOL_SET.has(item) &&
      allowedSet.has(item as PaletteToolId)
    ) {
      const id = item as PaletteToolId;
      if (!seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
    }
  }
  return out.length > 0 ? out : [resolvedFallback[0]];
}

export function normalizeUnsortedOrder(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const cleaned = item.trim();
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    out.push(cleaned);
    if (out.length >= 300) break;
  }
  return out;
}

export function normalizeSettings(
  saved?: Partial<YoujulaWorkbenchSettings> | null,
): YoujulaWorkbenchSettings {
  const pinnedPaletteCustomized = saved?.pinnedPaletteCustomized === true;
  return {
    language: normalizeLanguage(saved?.language),
    notesRootDir: normalizeDirSetting(
      saved?.notesRootDir ?? DEFAULT_SETTINGS.notesRootDir,
      DEFAULT_SETTINGS.notesRootDir,
    ),
    attachmentsDir: normalizeDirSetting(
      saved?.attachmentsDir ?? DEFAULT_SETTINGS.attachmentsDir,
      DEFAULT_SETTINGS.attachmentsDir,
    ),
    dailyNotesDir: normalizeDirSetting(
      saved?.dailyNotesDir ?? DEFAULT_SETTINGS.dailyNotesDir,
      DEFAULT_SETTINGS.dailyNotesDir,
    ),
    accentHue: normalizeHue(saved?.accentHue, DEFAULT_SETTINGS.accentHue),
    signatureGradient:
      typeof saved?.signatureGradient === "boolean"
        ? saved.signatureGradient
        : DEFAULT_SETTINGS.signatureGradient,
    timelineHeaderStyle:
      saved?.timelineHeaderStyle === "banner" ? "banner" : "clean",
    timelineDefaultView:
      saved?.timelineDefaultView === "masonry" ? "masonry" : "list",
    pinnedPaletteTools: normalizePinnedPaletteTools(
      saved?.pinnedPaletteTools,
      pinnedPaletteCustomized,
    ),
    pinnedPaletteCustomized,
    unsortedOrder: normalizeUnsortedOrder(saved?.unsortedOrder),
    ai: normalizeAiSettings(saved?.ai),
  };
}

/**
 * Compute inline CSS custom properties matching DESIGN.md v1.0 so Canvas and
 * Timeline views stay visually synchronized under both light/dark modes and custom hues.
 */
export function computeSurfaceThemeStyle(
  settings: YoujulaWorkbenchSettings,
  isDark: boolean,
): CSSProperties {
  const h = normalizeHue(settings.accentHue);
  const vars: Record<string, string> = {
    "--yj-hue": String(h),
  };

  if (h !== 243) {
    const midH = (h + 44) % 360;
    const endH = (h + 88) % 360;
    const accent = isDark ? `hsl(${h} 84% 74%)` : `hsl(${h} 75% 52%)`;
    const strong = isDark ? `hsl(${h} 86% 80%)` : `hsl(${h} 72% 44%)`;
    vars["--yj-accent"] = accent;
    vars["--yj-accent-strong"] = strong;
    vars["--accent"] = accent;
    if (settings.signatureGradient) {
      vars["--yj-edge-start"] = isDark ? `hsl(${h} 86% 74%)` : `hsl(${h} 84% 66%)`;
      vars["--yj-edge-mid"] = isDark ? `hsl(${midH} 86% 73%)` : `hsl(${midH} 84% 63%)`;
      vars["--yj-edge-end"] = isDark ? `hsl(${endH} 86% 72%)` : `hsl(${endH} 82% 60%)`;
      vars["--edge-start"] = vars["--yj-edge-start"];
      vars["--edge-end"] = vars["--yj-edge-end"];
    }
  } else if (isDark) {
    vars["--accent"] = "#818cf8";
  }

  return vars as CSSProperties;
}
