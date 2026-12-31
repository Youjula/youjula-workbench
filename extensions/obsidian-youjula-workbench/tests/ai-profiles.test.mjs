import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as esbuild from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");

let tempDir;
let secretsMod;
let sharedMod;
let backupMod;

function createMemorySecretStore() {
  const map = new Map();
  return {
    map,
    getSecret(id) {
      return map.has(id) ? map.get(id) : null;
    },
    setSecret(id, secret) {
      assert.match(id, /^[a-z0-9][a-z0-9-]*$/);
      map.set(id, secret);
    },
  };
}

before(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "yj-ai-secrets-"));
  const bundle = async (entry, outName) => {
    const outfile = join(tempDir, outName);
    await esbuild.build({
      entryPoints: [resolve(root, entry)],
      outfile,
      bundle: true,
      format: "esm",
      platform: "node",
    });
    return import(pathToFileURL(outfile).href);
  };
  secretsMod = await bundle("src/modules/console/ai-profiles.ts", "ai-profiles.mjs");
  sharedMod = await bundle("src/shared/settings.ts", "settings.mjs");
  backupMod = await bundle("src/modules/vault/backup-manifest.ts", "backup-manifest.mjs");
});

after(async () => {
  if (tempDir) await rm(tempDir, { recursive: true, force: true });
});

test("legacy plaintext data.json secrets migrate cleanly into SecretStorage and strip from disk", () => {
  const store = createMemorySecretStore();
  const legacy = sharedMod.normalizeSettings({
    ai: {
      provider: "openai-compatible",
      openaiBaseUrl: "https://api.deepseek.com/v1",
      openaiApiKey: "sk-deepseek-legacy",
      openaiModel: "deepseek-flash",
      hermesGatewayToken: "gw-tok-legacy",
      geminiApiKey: "AIza-gemini-legacy",
    },
  }).ai;

  const { settings, migratedPlaintext } = secretsMod.hydrateAndMigrateAiSettings(legacy, store);
  assert.equal(migratedPlaintext, true);
  assert.equal(settings.activeOpenAiPreset, "deepseek");
  assert.equal(settings.openaiApiKey, "sk-deepseek-legacy");
  assert.equal(settings.hermesGatewayToken, "gw-tok-legacy");
  assert.equal(settings.geminiApiKey, "AIza-gemini-legacy");
  assert.equal(store.getSecret("youjula-openai-deepseek"), "sk-deepseek-legacy");
  assert.equal(store.getSecret("youjula-hermes-gw-token"), "gw-tok-legacy");
  assert.equal(store.getSecret("youjula-gemini-decisions"), "AIza-gemini-legacy");

  const stripped = secretsMod.stripSecretsForPersist(settings);
  assert.equal(stripped.openaiApiKey, "");
  assert.equal(stripped.hermesGatewayToken, "");
  assert.equal(stripped.geminiApiKey, "");
  assert.equal(stripped.openaiProfiles.deepseek.secretId, "youjula-openai-deepseek");

  // Reload from stripped data.json re-hydrates all secrets transparently
  const reloaded = secretsMod.hydrateAndMigrateAiSettings(
    sharedMod.normalizeSettings({ ai: stripped }).ai,
    store,
  );
  assert.equal(reloaded.migratedPlaintext, false);
  assert.equal(reloaded.settings.openaiApiKey, "sk-deepseek-legacy");
  assert.equal(reloaded.settings.hermesGatewayToken, "gw-tok-legacy");
  assert.equal(reloaded.settings.geminiApiKey, "AIza-gemini-legacy");
});

test("switching OpenAI presets isolates baseUrl, model, and API key per vendor without overwriting", () => {
  const store = createMemorySecretStore();
  let current = sharedMod.normalizeSettings({
    ai: { provider: "openai-compatible" },
  }).ai;

  // Save DeepSeek key & custom model
  let step = secretsMod.persistAiSecretsAndStrip(
    current,
    { ...current, openaiApiKey: "sk-ds-111", openaiModel: "deepseek-reasoner" },
    store,
  );
  current = step.hydrated;
  assert.equal(step.persisted.openaiApiKey, "");
  assert.equal(store.getSecret("youjula-openai-deepseek"), "sk-ds-111");

  // Switch to OpenRouter -> key MUST be empty, URL/model swap to OpenRouter defaults
  step = secretsMod.persistAiSecretsAndStrip(
    current,
    { ...current, activeOpenAiPreset: "openrouter" },
    store,
  );
  current = step.hydrated;
  assert.equal(current.openaiBaseUrl, "https://openrouter.ai/api/v1");
  assert.equal(current.openaiModel, "openai/gpt-4o-mini");
  assert.equal(current.openaiApiKey, "");
  assert.equal(step.persisted.openaiApiKey, "");

  // Save OpenRouter key & custom model
  step = secretsMod.persistAiSecretsAndStrip(
    current,
    { ...current, openaiApiKey: "sk-or-222", openaiModel: "anthropic/claude-3.7-sonnet" },
    store,
  );
  current = step.hydrated;
  assert.equal(store.getSecret("youjula-openai-openrouter"), "sk-or-222");
  assert.equal(store.getSecret("youjula-openai-deepseek"), "sk-ds-111");

  // Switch to custom -> allows blank baseUrl & blank model
  step = secretsMod.persistAiSecretsAndStrip(
    current,
    { ...current, activeOpenAiPreset: "custom" },
    store,
  );
  current = sharedMod.normalizeSettings({ ai: step.hydrated }).ai;
  assert.equal(current.activeOpenAiPreset, "custom");
  assert.equal(current.openaiBaseUrl, "");
  assert.equal(current.openaiModel, "");
  assert.equal(current.openaiApiKey, "");

  // Switch back to DeepSeek -> restores deepseek key + deepseek-reasoner!
  step = secretsMod.persistAiSecretsAndStrip(
    current,
    { ...current, activeOpenAiPreset: "deepseek" },
    store,
  );
  current = step.hydrated;
  assert.equal(current.openaiBaseUrl, "https://api.deepseek.com/v1");
  assert.equal(current.openaiModel, "deepseek-reasoner");
  assert.equal(current.openaiApiKey, "sk-ds-111");

  // Switch back to OpenRouter -> restores openrouter key + claude model!
  step = secretsMod.persistAiSecretsAndStrip(
    current,
    { ...current, activeOpenAiPreset: "openrouter" },
    store,
  );
  current = step.hydrated;
  assert.equal(current.openaiModel, "anthropic/claude-3.7-sonnet");
  assert.equal(current.openaiApiKey, "sk-or-222");
});

test("failing SecretStorage falls back safely without losing plaintext keys", () => {
  const brokenStore = {
    getSecret() {
      throw Error("locked");
    },
    setSecret() {
      throw Error("locked");
    },
  };
  const legacy = sharedMod.normalizeSettings({
    ai: {
      provider: "openai-compatible",
      openaiApiKey: "sk-keep-me",
    },
  }).ai;
  const res = secretsMod.hydrateAndMigrateAiSettings(legacy, brokenStore);
  assert.equal(res.migratedPlaintext, false);
  assert.equal(res.settings.openaiApiKey, "sk-keep-me");
});

test("partial migration retries only the unresolved key and never copies other keys to disk", () => {
  const store = createMemorySecretStore();
  const locked = {
    ...store,
    setSecret(id, value) {
      if (id === secretsMod.GEMINI_DECISION_SECRET_ID) throw Error("locked");
      store.setSecret(id, value);
    },
  };
  const legacy = sharedMod.normalizeSettings({
    ai: {
      hermesGatewayToken: "gateway",
      geminiApiKey: "new-value",
      geminiSecretId: secretsMod.GEMINI_DECISION_SECRET_ID,
      openaiApiKey: "vendor",
    },
  }).ai;
  store.setSecret(legacy.geminiSecretId, "stale");
  const migrated = secretsMod.hydrateAndMigrateAiSettings(legacy, locked);
  assert.equal(migrated.migratedPlaintext, false);
  let current = migrated.settings;
  for (const storage of [locked, null]) {
    const step = secretsMod.persistAiSecretsAndStrip(current, { ...current, timeoutSec: 60 }, storage);
    assert.equal(step.persisted.geminiApiKey, "new-value");
    assert.equal(step.persisted.geminiSecretId, undefined);
    assert.equal(step.persisted.hermesGatewayToken, "");
    assert.equal(step.persisted.openaiApiKey, "");
    current = step.hydrated;
  }
  const repaired = secretsMod.persistAiSecretsAndStrip(current, current, store);
  assert.equal(repaired.persisted.geminiApiKey, "");
  const reload = secretsMod.hydrateAndMigrateAiSettings(repaired.persisted, store).settings;
  assert.equal(reload.geminiApiKey, "new-value");
  assert.equal(reload.hermesGatewayToken, "gateway");
  assert.equal(reload.openaiApiKey, "vendor");
});

test("failed updates never revive old secrets after an explicit clear while storage is locked", () => {
  const store = createMemorySecretStore();
  const locked = { ...store, setSecret() { throw Error("locked"); } };
  const legacy = sharedMod.normalizeSettings({
    ai: { hermesGatewayToken: "old-gw", geminiApiKey: "old-gemini", openaiApiKey: "old-vendor" },
  }).ai;
  const { settings } = secretsMod.hydrateAndMigrateAiSettings(legacy, store);
  const changed = secretsMod.persistAiSecretsAndStrip(settings, { ...settings, hermesGatewayToken: "new-gw" }, locked);
  assert.equal(changed.persisted.hermesGatewayToken, "new-gw");
  assert.equal(changed.persisted.hermesGatewaySecretId, undefined);
  assert.equal(changed.persisted.openaiApiKey, "");
  assert.equal(changed.persisted.geminiApiKey, "");
  const cleared = secretsMod.persistAiSecretsAndStrip(
    changed.hydrated, { ...changed.hydrated, hermesGatewayToken: "", geminiApiKey: "", openaiApiKey: "" }, locked,
  );
  const reload = secretsMod.hydrateAndMigrateAiSettings(cleared.persisted, store).settings;
  assert.equal(reload.hermesGatewayToken, "");
  assert.equal(reload.geminiApiKey, "");
  assert.equal(reload.openaiApiKey, "");
});

test("an unresolved OpenAI key stays with its vendor until a switch can safely persist it", () => {
  const store = createMemorySecretStore();
  const legacy = sharedMod.normalizeSettings({ ai: { openaiApiKey: "vendor-a" } }).ai;
  const { settings } = secretsMod.hydrateAndMigrateAiSettings(legacy, null);
  const next = { ...settings, activeOpenAiPreset: "openrouter" };
  const pending = secretsMod.persistAiSecretsAndStrip(settings, next, null);
  assert.equal(pending.persisted.activeOpenAiPreset, "deepseek");
  assert.equal(pending.persisted.openaiApiKey, "vendor-a");
  const switched = secretsMod.persistAiSecretsAndStrip(pending.hydrated, next, store);
  assert.equal(switched.hydrated.activeOpenAiPreset, "openrouter");
  assert.equal(switched.hydrated.openaiApiKey, "");
  assert.equal(switched.persisted.openaiApiKey, "");
  assert.equal(store.getSecret("youjula-openai-deepseek"), "vendor-a");
  assert.equal(store.getSecret("youjula-openai-openrouter"), null);
});

test("backup sanitizer redacts secretIds and embedded credentials inside openaiProfiles", () => {
  const raw = JSON.stringify({
    ai: {
      activeOpenAiPreset: "deepseek",
      hermesGatewaySecretId: "youjula-hermes-gw-token",
      geminiSecretId: "youjula-gemini-decisions",
      openaiProfiles: {
        deepseek: {
          baseUrl: "https://u:p@api.deepseek.com/v1?api_key=leak",
          model: "deepseek-reasoner",
          secretId: "youjula-openai-deepseek",
        },
      },
    },
  });
  const san = backupMod.sanitizeDataJsonForBackup(raw);
  const parsed = JSON.parse(san.sanitizedText);
  assert.equal(parsed.ai.hermesGatewaySecretId, "");
  assert.equal(parsed.ai.geminiSecretId, "");
  assert.equal(parsed.ai.openaiProfiles.deepseek.secretId, "");
  assert.equal(parsed.ai.openaiProfiles.deepseek.baseUrl, "https://api.deepseek.com/v1");
  assert.ok(san.redactedFields.includes("ai.openaiProfiles.deepseek.baseUrl"));
});
