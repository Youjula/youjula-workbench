import { resolveAgentOutputDir } from "../../core/domain.ts";
import { normalizeSettings, type YoujulaWorkbenchSettings } from "../../shared/index.ts";
import { trashNotesRootDir } from "./markdown-codec.ts";
import { DEFAULT_CONFIG_DIR, normalizeRelPath } from "./vault-types.ts";

export const BACKUP_MANIFEST_SCHEMA_VERSION = 1 as const;
export const BACKUP_MANIFEST_FORMAT = "youjula-workbench-backup" as const;
export const BACKUP_MANIFEST_FILENAME = "backup-manifest.json" as const;
export const BACKUP_FILES_PREFIX = "files" as const;

export type BackupEntryCategory =
  | "managed"
  | "plugin-data"
  | "tracked-note"
  | "live-frame-file";

export interface BackupManifestEntry {
  path: string;
  category: BackupEntryCategory;
  size: number;
  sha256: string;
}

export interface BackupRoots {
  notesRootDir: string;
  dailyNotesDir: string;
  attachmentsDir: string;
  trashNotesDir: string;
  agentOutputDir: string;
}

export interface BackupManifest {
  schemaVersion: 1;
  format: typeof BACKUP_MANIFEST_FORMAT;
  createdAt: string;
  pluginId: string;
  pluginVersion: string;
  configDir: string;
  roots: BackupRoots;
  dataJsonPresent: boolean;
  dataJsonSanitized: boolean;
  redactedFields: string[];
  stats: {
    fileCount: number;
    totalBytes: number;
  };
  entries: BackupManifestEntry[];
}

export interface SanitizeDataJsonResult {
  sanitizedText: string;
  parsedSettings: Partial<YoujulaWorkbenchSettings>;
  redactedFields: string[];
}

const WINDOWS_RESERVED_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i;
const WINDOWS_ILLEGAL_CHARS_RE = /[<>:"|?*]/;
const CONTROL_CHARS_RE = /[^\u0020-\uffff]/; // C0 controls only.
const SENSITIVE_KEY_RE =
  /token|secret|api[-_]?key|password|passwd|cookie|credential|oauth|authorization/i;
const AUTH_BOUNDARY_RE = /(?:^|[_-])auth(?:$|[_-])/i;
const AUTH_CAMEL_RE = /(?:^|[_-])auth(?=[A-Z])|Auth(?:$|[_-]|[A-Z])/;

function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY_RE.test(key) || AUTH_BOUNDARY_RE.test(key) || AUTH_CAMEL_RE.test(key);
}
const CLI_PATH_UNSAFE_RE = /[\\/~%:]/;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/;
const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;

export function assertSafePluginId(pluginId: string): string {
  if (typeof pluginId !== "string" || !PLUGIN_ID_RE.test(pluginId.trim())) {
    throw Error(`非法的插件 ID：${String(pluginId)}`);
  }
  return pluginId.trim();
}

export function assertSafeConfigDir(configDir: string): string {
  if (
    typeof configDir !== "string" ||
    !configDir.trim() ||
    configDir.includes("\\") ||
    CONTROL_CHARS_RE.test(configDir) ||
    /^[A-Za-z]:/.test(configDir) ||
    configDir.startsWith("/") ||
    configDir.endsWith("/")
  ) {
    throw Error(`非法的配置目录路径：${String(configDir)}`);
  }
  const segs = configDir.split("/");
  for (const seg of segs) {
    validateSegment(seg, configDir);
  }
  return configDir;
}

function validateSegment(seg: string, fullPath: string): void {
  if (!seg || seg === "." || seg === "..") {
    throw Error(`路径包含非法片段：${fullPath}`);
  }
  if (WINDOWS_ILLEGAL_CHARS_RE.test(seg) || CONTROL_CHARS_RE.test(seg)) {
    throw Error(`路径包含非法字符：${fullPath}`);
  }
  if (seg.endsWith(".") || seg.endsWith(" ")) {
    throw Error(`路径片段不可用点或空格结尾：${fullPath}`);
  }
  if (WINDOWS_RESERVED_RE.test(seg)) {
    throw Error(`路径包含 Windows 保留设备名：${fullPath}`);
  }
}

export function isPluginDataPath(
  relPath: string,
  configDir: string,
  pluginId: string,
): boolean {
  const norm = relPath.toLowerCase();
  const base = `${configDir.toLowerCase()}/${"plugins"}/${pluginId.toLowerCase()}`;
  if (
    norm === `${base}/state.json` ||
    norm === `${base}/view-state.json` ||
    norm === `${base}/data.json`
  ) {
    return true;
  }
  const discPrefix = `${base}/discussions/`;
  if (!norm.startsWith(discPrefix)) return false;
  const fileName = relPath.slice(discPrefix.length);
  return (
    fileName.length > 5 &&
    !fileName.includes("/") &&
    !fileName.startsWith(".") &&
    fileName.toLowerCase().endsWith(".json") &&
    !fileName.toLowerCase().endsWith(".corrupt.bak")
  );
}

export function assertSafeVaultRelPath(
  raw: string,
  opts: { configDir: string; pluginId: string; allowPluginData?: boolean },
): string {
  if (
    typeof raw !== "string" ||
    !raw ||
    raw.includes("\\") ||
    raw.startsWith("/") ||
    raw.endsWith("/") ||
    raw.includes("//") ||
    CONTROL_CHARS_RE.test(raw) ||
    /^[A-Za-z]:/.test(raw)
  ) {
    throw Error(`非法的 Vault 相对路径：${String(raw)}`);
  }
  const segs = raw.split("/");
  for (const seg of segs) {
    validateSegment(seg, raw);
  }
  const configDir = assertSafeConfigDir(opts.configDir);
  const pluginId = assertSafePluginId(opts.pluginId);
  const rawLower = raw.toLowerCase();
  const cfgLower = configDir.toLowerCase();
  const inHiddenRoot =
    segs[0].toLowerCase() === DEFAULT_CONFIG_DIR ||
    rawLower === cfgLower ||
    rawLower.startsWith(`${cfgLower}/`);
  if (inHiddenRoot) {
    if (!opts.allowPluginData || !isPluginDataPath(raw, configDir, pluginId)) {
      throw Error(`拒绝访问插件配置目录之外的隐藏路径：${raw}`);
    }
  }
  return raw;
}

export function resolveWorkbenchBackupRoots(
  savedSettings?: Partial<YoujulaWorkbenchSettings> | null,
  opts?: { configDir?: string; pluginId?: string },
): BackupRoots {
  const configDir = assertSafeConfigDir(opts?.configDir ?? DEFAULT_CONFIG_DIR);
  const pluginId = assertSafePluginId(opts?.pluginId ?? "youjula-workbench");
  const normalized = normalizeSettings(savedSettings);
  const check = (dir: string) =>
    assertSafeVaultRelPath(normalizeRelPath(dir), {
      configDir,
      pluginId,
      allowPluginData: false,
    });
  const notesRootDir = check(normalized.notesRootDir);
  const dailyNotesDir = check(normalized.dailyNotesDir);
  const attachmentsDir = check(normalized.attachmentsDir);
  const trashNotesDir = check(trashNotesRootDir(notesRootDir));
  const agentOutputDir = check(resolveAgentOutputDir(notesRootDir));
  return {
    notesRootDir,
    dailyNotesDir,
    attachmentsDir,
    trashNotesDir,
    agentOutputDir,
  };
}

function cloneSafeJson(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((item) => cloneSafeJson(item));
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") {
      continue;
    }
    if (val !== undefined) {
      out[key] = cloneSafeJson(val);
    }
  }
  return out;
}

function sanitizeUrlField(
  obj: Record<string, unknown>,
  key: string,
  dotPath: string,
  redacted: Set<string>,
): void {
  const raw = obj[key];
  if (typeof raw !== "string" || !raw.trim()) return;
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== "http:" && u.protocol !== "https:") {
      obj[key] = "";
      redacted.add(dotPath);
      return;
    }
    if (u.username || u.password || u.search || u.hash) {
      u.username = "";
      u.password = "";
      u.search = "";
      u.hash = "";
      obj[key] = u.toString();
      redacted.add(dotPath);
    }
  } catch {
    obj[key] = "";
    redacted.add(dotPath);
  }
}

function redactAllStrings(
  node: unknown,
  prefix: string,
  redacted: Set<string>,
): void {
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) {
      const item: unknown = node[i];
      const dotPath = `${prefix}[${i}]`;
      if (typeof item === "string") {
        if (item.length > 0) {
          node[i] = "";
          redacted.add(dotPath);
        }
      } else if (item && typeof item === "object") {
        redactAllStrings(item, dotPath, redacted);
      }
    }
    return;
  }
  if (!node || typeof node !== "object") return;
  const obj = node as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    const val = obj[key];
    const dotPath = prefix ? `${prefix}.${key}` : key;
    if (typeof val === "string") {
      if (val.length > 0) {
        obj[key] = "";
        redacted.add(dotPath);
      }
    } else if (val && typeof val === "object") {
      redactAllStrings(val, dotPath, redacted);
    }
  }
}

function redactSensitiveKeys(
  node: unknown,
  prefix: string,
  redacted: Set<string>,
): void {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    node.forEach((item, idx) => redactSensitiveKeys(item, `${prefix}[${idx}]`, redacted));
    return;
  }
  const obj = node as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    const val = obj[key];
    const dotPath = prefix ? `${prefix}.${key}` : key;
    if (isSensitiveKey(key)) {
      if (typeof val === "string") {
        if (val.length > 0) {
          obj[key] = "";
          redacted.add(dotPath);
        }
      } else if (val && typeof val === "object") {
        redactAllStrings(val, dotPath, redacted);
      }
      continue;
    }
    if (val && typeof val === "object") {
      redactSensitiveKeys(val, dotPath, redacted);
    }
  }
}

export function sanitizeDataJsonForBackup(rawText: string): SanitizeDataJsonResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (err) {
    throw Error(
      `data.json 格式损坏，拒绝原样备份：${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw Error("data.json 根结构必须是 JSON 对象");
  }
  const cloned = cloneSafeJson(parsed) as Record<string, unknown>;
  const redacted = new Set<string>();

  if (cloned.ai && typeof cloned.ai === "object" && !Array.isArray(cloned.ai)) {
    const ai = cloned.ai as Record<string, unknown>;
    for (const key of ["hermesGatewayToken", "openaiApiKey", "geminiApiKey"] as const) {
      if (typeof ai[key] === "string" && ai[key].length > 0) {
        ai[key] = "";
        redacted.add(`ai.${key}`);
      }
    }
    if (
      typeof ai.hermesCliPath === "string" &&
      CLI_PATH_UNSAFE_RE.test(ai.hermesCliPath)
    ) {
      ai.hermesCliPath = "hermes";
      redacted.add("ai.hermesCliPath");
    }
    sanitizeUrlField(ai, "hermesGatewayUrl", "ai.hermesGatewayUrl", redacted);
    sanitizeUrlField(ai, "openaiBaseUrl", "ai.openaiBaseUrl", redacted);
    if (ai.openaiProfiles && typeof ai.openaiProfiles === "object" && !Array.isArray(ai.openaiProfiles)) {
      const profiles = ai.openaiProfiles as Record<string, unknown>;
      for (const [presetKey, entry] of Object.entries(profiles)) {
        if (entry && typeof entry === "object" && !Array.isArray(entry)) {
          sanitizeUrlField(
            entry as Record<string, unknown>,
            "baseUrl",
            `ai.openaiProfiles.${presetKey}.baseUrl`,
            redacted,
          );
        }
      }
    }
  }

  redactSensitiveKeys(cloned, "", redacted);

  return {
    sanitizedText: JSON.stringify(cloned, null, 2) + "\n",
    parsedSettings: cloned,
    redactedFields: [...redacted].sort(),
  };
}

export function validateBackupManifestShape(raw: unknown): BackupManifest {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw Error("backup-manifest.json 必须是 JSON 对象");
  }
  const m = raw as Partial<BackupManifest>;
  if (m.schemaVersion !== BACKUP_MANIFEST_SCHEMA_VERSION) {
    throw Error(`不支持的备份清单版本：${String(m.schemaVersion)}`);
  }
  if (m.format !== BACKUP_MANIFEST_FORMAT) {
    throw Error(`未知的备份清单格式：${String(m.format)}`);
  }
  const pluginId = assertSafePluginId(m.pluginId ?? "");
  const configDir = assertSafeConfigDir(m.configDir ?? "");
  if (typeof m.pluginVersion !== "string" || !m.pluginVersion.trim()) {
    throw Error("backup-manifest.json 缺少 pluginVersion");
  }
  if (typeof m.createdAt !== "string" || !m.createdAt.trim()) {
    throw Error("backup-manifest.json 缺少 createdAt");
  }
  if (!m.roots || typeof m.roots !== "object") {
    throw Error("backup-manifest.json 缺少 roots");
  }
  const rootKeys: Array<keyof BackupRoots> = [
    "notesRootDir",
    "dailyNotesDir",
    "attachmentsDir",
    "trashNotesDir",
    "agentOutputDir",
  ];
  const checkedRoots = {} as BackupRoots;
  for (const rk of rootKeys) {
    checkedRoots[rk] = assertSafeVaultRelPath(m.roots[rk], {
      configDir,
      pluginId,
      allowPluginData: false,
    });
  }
  if (!Array.isArray(m.entries)) {
    throw Error("backup-manifest.json 缺少 entries 数组");
  }
  const managedRootsLower = rootKeys.map((rk) => checkedRoots[rk].toLowerCase());
  const isUnderManagedRoot = (lowerPath: string): boolean =>
    managedRootsLower.some((r) => lowerPath === r || lowerPath.startsWith(`${r}/`));
  const seenLower = new Set<string>();
  const validatedEntries: BackupManifestEntry[] = [];
  let totalBytes = 0;
  for (const item of m.entries) {
    if (!item || typeof item !== "object") {
      throw Error("backup-manifest.json 存在非法条目");
    }
    const safePath = assertSafeVaultRelPath(item.path, {
      configDir,
      pluginId,
      allowPluginData: true,
    });
    const lower = safePath.toLowerCase();
    if (seenLower.has(lower)) {
      throw Error(`backup-manifest.json 包含大小写重复路径：${safePath}`);
    }
    seenLower.add(lower);
    const pluginPath = isPluginDataPath(safePath, configDir, pluginId);
    if (item.category === "plugin-data" && !pluginPath) {
      throw Error(`非插件路径不可标为 plugin-data：${safePath}`);
    }
    if (item.category !== "plugin-data" && pluginPath) {
      throw Error(`插件路径必须标为 plugin-data：${safePath}`);
    }
    if (
      item.category !== "managed" &&
      item.category !== "plugin-data" &&
      item.category !== "tracked-note" &&
      item.category !== "live-frame-file"
    ) {
      throw Error(`未知的条目类别：${String(item.category)}`);
    }
    if (item.category === "managed" && !isUnderManagedRoot(lower)) {
      throw Error(`受管条目路径超出工作台根目录范围：${safePath}`);
    }
    if (!Number.isSafeInteger(item.size) || item.size < 0) {
      throw Error(`非法的条目大小：${safePath}`);
    }
    if (typeof item.sha256 !== "string" || !SHA256_HEX_RE.test(item.sha256)) {
      throw Error(`非法的 SHA-256 摘要：${safePath}`);
    }
    totalBytes += item.size;
    validatedEntries.push({
      path: safePath,
      category: item.category,
      size: item.size,
      sha256: item.sha256,
    });
  }
  if (
    !m.stats ||
    m.stats.fileCount !== validatedEntries.length ||
    m.stats.totalBytes !== totalBytes
  ) {
    throw Error("backup-manifest.json stats 与条目明细不一致");
  }
  return {
    schemaVersion: 1,
    format: BACKUP_MANIFEST_FORMAT,
    createdAt: m.createdAt,
    pluginId,
    pluginVersion: m.pluginVersion,
    configDir,
    roots: checkedRoots,
    dataJsonPresent: Boolean(m.dataJsonPresent),
    dataJsonSanitized: Boolean(m.dataJsonSanitized),
    redactedFields: Array.isArray(m.redactedFields)
      ? m.redactedFields.filter((x): x is string => typeof x === "string")
      : [],
    stats: {
      fileCount: validatedEntries.length,
      totalBytes,
    },
    entries: validatedEntries,
  };
}
