import type {
  AiConsoleSettings,
  OpenAiPresetKey,
  OpenAiProfile,
} from "../../shared/index.ts";
import { detectOpenAiPresetId, OPENAI_PRESETS } from "./ai-presets.ts";

export interface SecretStorePort {
  getSecret(id: string): string | null;
  setSecret(id: string, secret: string): void;
}

export const HERMES_GW_SECRET_ID = "youjula-hermes-gw-token";
export const GEMINI_DECISION_SECRET_ID = "youjula-gemini-decisions";

const SECRET_ID_RE = /^[a-z0-9][a-z0-9-]*$/;

export function openAiSecretId(preset: OpenAiPresetKey): string {
  return `youjula-openai-${preset}`;
}

export function resolveSecretStore(app: unknown): SecretStorePort | null {
  if (!app || typeof app !== "object") return null;
  const candidate = (app as { secretStorage?: unknown }).secretStorage;
  if (!candidate || typeof candidate !== "object") return null;
  const s = candidate as { getSecret?: unknown; setSecret?: unknown };
  if (typeof s.getSecret !== "function" || typeof s.setSecret !== "function") {
    return null;
  }
  return candidate as SecretStorePort;
}

function safeGetSecret(store: SecretStorePort | null, id?: string): string {
  if (!store || !id || !SECRET_ID_RE.test(id)) return "";
  try {
    return (store.getSecret(id) ?? "").trim();
  } catch {
    return "";
  }
}

function safeSetSecret(
  store: SecretStorePort | null,
  id: string,
  value: string,
): boolean {
  if (!store || !SECRET_ID_RE.test(id)) return false;
  try {
    store.setSecret(id, value.trim());
    return true;
  } catch {
    return false;
  }
}

function resolveActivePreset(ai: AiConsoleSettings): OpenAiPresetKey {
  return ai.activeOpenAiPreset ?? detectOpenAiPresetId(ai.openaiBaseUrl);
}

function presetDefaults(preset: OpenAiPresetKey): { baseUrl: string; model: string } {
  const def = OPENAI_PRESETS.find((p) => p.id === preset);
  return {
    baseUrl: def?.baseUrl ?? "",
    model: def?.defaultModel ?? "",
  };
}

function cloneProfiles(
  profiles?: Partial<Record<OpenAiPresetKey, OpenAiProfile>>,
): Partial<Record<OpenAiPresetKey, OpenAiProfile>> {
  const out: Partial<Record<OpenAiPresetKey, OpenAiProfile>> = {};
  if (!profiles) return out;
  for (const [key, val] of Object.entries(profiles) as Array<[OpenAiPresetKey, OpenAiProfile | undefined]>) {
    if (!val) continue;
    out[key] = {
      baseUrl: val.baseUrl,
      model: val.model,
      ...(val.secretId ? { secretId: val.secretId } : {}),
    };
  }
  return out;
}

export function stripSecretsForPersist(ai: AiConsoleSettings): AiConsoleSettings {
  return {
    ...ai,
    hermesGatewayToken: "",
    openaiApiKey: "",
    geminiApiKey: "",
  };
}

// The reference is valid only for the value that was successfully written.
// Keep an unresolved reference on load if the store is temporarily locked.
function loadSecret(
  store: SecretStorePort | null,
  target: string,
  ref: string | undefined,
  plaintext: string,
) {
  const value = plaintext.trim();
  if (!value) return { value: safeGetSecret(store, ref), ref };
  return { value, ref: safeSetSecret(store, target, value) ? target : undefined };
}

export function hydrateAndMigrateAiSettings(
  rawAi: AiConsoleSettings,
  store: SecretStorePort | null,
): { settings: AiConsoleSettings; migratedPlaintext: boolean } {
  const activePreset = resolveActivePreset(rawAi);
  const profiles = cloneProfiles(rawAi.openaiProfiles);
  const gw = loadSecret(store, HERMES_GW_SECRET_ID, rawAi.hermesGatewaySecretId, rawAi.hermesGatewayToken);
  const gemini = loadSecret(store, GEMINI_DECISION_SECRET_ID, rawAi.geminiSecretId, rawAi.geminiApiKey);
  const openAi = loadSecret(
    store, openAiSecretId(activePreset), profiles[activePreset]?.secretId, rawAi.openaiApiKey,
  );
  profiles[activePreset] = {
    baseUrl: rawAi.openaiBaseUrl,
    model: rawAi.openaiModel,
    ...(openAi.ref ? { secretId: openAi.ref } : {}),
  };

  const settings: AiConsoleSettings = {
    ...rawAi,
    activeOpenAiPreset: activePreset,
    openaiProfiles: profiles,
    hermesGatewayToken: gw.value,
    geminiApiKey: gemini.value,
    openaiApiKey: openAi.value,
  };
  if (gw.ref) settings.hermesGatewaySecretId = gw.ref;
  else delete settings.hermesGatewaySecretId;
  if (gemini.ref) settings.geminiSecretId = gemini.ref;
  else delete settings.geminiSecretId;

  // The startup caller strips all three fields at once, so a partial migration
  // must wait for the next regular settings save.
  const hasPlaintext = Boolean(
    rawAi.hermesGatewayToken.trim() || rawAi.geminiApiKey.trim() || rawAi.openaiApiKey.trim(),
  );
  const pending = [gw, gemini, openAi].some(({ value, ref }) => value && !ref);
  return { settings, migratedPlaintext: hasPlaintext && !pending };
}

// Unreferenced plaintext needs a retry even on an unrelated settings save.
function persistSecret(
  store: SecretStorePort | null,
  target: string,
  ref: string | undefined,
  previous: string,
  value: string,
): string | undefined {
  if (value === previous.trim() && (ref || !value)) return ref;
  // On explicit clear, drop the reference even if the store is locked.
  return safeSetSecret(store, target, value) && value ? target : undefined;
}

/** Isolate vendor profiles and retain only the individual fallback values. */
export function persistAiSecretsAndStrip(
  prevAi: AiConsoleSettings,
  nextAi: AiConsoleSettings,
  store: SecretStorePort | null,
): { hydrated: AiConsoleSettings; persisted: AiConsoleSettings } {
  const prevPreset = resolveActivePreset(prevAi);
  let nextPreset = resolveActivePreset(nextAi);
  const switching = nextPreset !== prevPreset;

  const profiles = cloneProfiles(prevAi.openaiProfiles ?? nextAi.openaiProfiles);
  const nextGwToken = nextAi.hermesGatewayToken.trim();
  const gwSecretId = persistSecret(
    store, HERMES_GW_SECRET_ID, prevAi.hermesGatewaySecretId, prevAi.hermesGatewayToken, nextGwToken,
  );
  const nextGeminiKey = nextAi.geminiApiKey.trim();
  const geminiSecretId = persistSecret(
    store, GEMINI_DECISION_SECRET_ID, prevAi.geminiSecretId, prevAi.geminiApiKey, nextGeminiKey,
  );

  let nextBaseUrl = nextAi.openaiBaseUrl;
  let nextModel = nextAi.openaiModel;
  let nextOpenAiKey = nextAi.openaiApiKey.trim();
  const outgoingKey = switching ? prevAi.openaiApiKey.trim() : nextOpenAiKey;
  const prevSecretId = persistSecret(
    store, openAiSecretId(prevPreset), profiles[prevPreset]?.secretId, prevAi.openaiApiKey, outgoingKey,
  );
  profiles[prevPreset] = {
    baseUrl: switching ? prevAi.openaiBaseUrl : nextBaseUrl,
    model: switching ? prevAi.openaiModel : nextModel,
    ...(prevSecretId ? { secretId: prevSecretId } : {}),
  };
  if (switching && outgoingKey && !prevSecretId) {
    // There is only one fallback field. Keep the vendor until the pending key
    // can be stored or the user explicitly clears it.
    nextPreset = prevPreset;
    nextBaseUrl = prevAi.openaiBaseUrl;
    nextModel = prevAi.openaiModel;
    nextOpenAiKey = outgoingKey;
  } else if (switching) {
    const targetSaved = profiles[nextPreset] ?? presetDefaults(nextPreset);
    nextBaseUrl = targetSaved.baseUrl;
    nextModel = targetSaved.model;
    nextOpenAiKey = safeGetSecret(store, profiles[nextPreset]?.secretId);
    profiles[nextPreset] = targetSaved;
  }

  const hydrated: AiConsoleSettings = {
    ...nextAi,
    activeOpenAiPreset: nextPreset,
    openaiProfiles: profiles,
    hermesGatewayToken: nextGwToken,
    geminiApiKey: nextGeminiKey,
    openaiBaseUrl: nextBaseUrl,
    openaiModel: nextModel,
    openaiApiKey: nextOpenAiKey,
  };
  if (gwSecretId) hydrated.hermesGatewaySecretId = gwSecretId;
  else delete hydrated.hermesGatewaySecretId;
  if (geminiSecretId) hydrated.geminiSecretId = geminiSecretId;
  else delete hydrated.geminiSecretId;

  const persisted = {
    ...hydrated,
    hermesGatewayToken: gwSecretId ? "" : nextGwToken,
    geminiApiKey: geminiSecretId ? "" : nextGeminiKey,
    openaiApiKey: profiles[nextPreset]?.secretId ? "" : nextOpenAiKey,
  };
  return { hydrated, persisted };
}
