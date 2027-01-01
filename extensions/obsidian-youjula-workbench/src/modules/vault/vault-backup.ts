import { parseLiveFrameConfig } from "../../core/domain.ts";
import type { YoujulaWorkbenchSettings } from "../../shared/index.ts";
import {
  BACKUP_FILES_PREFIX,
  BACKUP_MANIFEST_FILENAME,
  BACKUP_MANIFEST_FORMAT,
  BACKUP_MANIFEST_SCHEMA_VERSION,
  assertSafeConfigDir,
  assertSafePluginId,
  assertSafeVaultRelPath,
  resolveWorkbenchBackupRoots,
  sanitizeDataJsonForBackup,
  type BackupEntryCategory,
  type BackupManifest,
  type BackupManifestEntry,
} from "./backup-manifest.ts";
import {
  assertValidViewStateJson,
  loadAndVerifyBackupContents,
  parseValidatedState,
  verifyWorkbenchBackup,
} from "./backup-verify.ts";
import {
  DEFAULT_CONFIG_DIR,
  LEGACY_STATE_PATH,
  dirnamePosix,
  normalizeRelPath,
  sha256Hex,
  type VaultPort,
} from "./vault-types.ts";

export interface ExportWorkbenchBackupOptions {
  configDir?: string;
  pluginId?: string;
  pluginVersion?: string;
  legacyStatePath?: string;
  sanitizeDataJson?: boolean;
  nowIso?: string;
}

export interface ExportWorkbenchBackupResult {
  manifest: BackupManifest;
  fileCount: number;
  totalBytes: number;
  redactedFields: string[];
  missingExternalFiles: string[];
}

export interface RestoreWorkbenchBackupOptions {
  overwriteManaged?: boolean;
  overwriteExternal?: boolean;
}

export interface RestoreWorkbenchBackupResult {
  manifest: BackupManifest;
  writtenFiles: string[];
  skippedIdentical: string[];
  skippedProtectedExternal: string[];
  totalBytesWritten: number;
}

const textEncoder = new TextEncoder();

async function ensureDirTree(
  port: VaultPort,
  dir: string,
  ensured: Set<string>,
): Promise<void> {
  const norm = normalizeRelPath(dir);
  if (!norm || ensured.has(norm)) return;
  const parts = norm.split("/").filter(Boolean);
  let cur = "";
  for (const part of parts) {
    cur = cur ? `${cur}/${part}` : part;
    if (ensured.has(cur)) continue;
    if (!(await port.exists(cur))) {
      await port.mkdir(cur);
    }
    ensured.add(cur);
  }
}

async function collectFilesRecursive(
  port: VaultPort,
  rootDir: string,
): Promise<string[]> {
  if (typeof port.list !== "function") {
    throw Error("当前 VaultPort 未实现 list()，无法枚举工作台目录进行备份");
  }
  if (!(await port.exists(rootDir))) return [];
  const out: string[] = [];
  const queue = [normalizeRelPath(rootDir)];
  const visitedDirs = new Set<string>();
  while (queue.length > 0) {
    const dir = queue.shift()!;
    const key = dir.toLowerCase();
    if (!dir || visitedDirs.has(key)) continue;
    visitedDirs.add(key);
    const listed = await port.list(dir);
    for (const filePath of listed.files ?? []) {
      const norm = normalizeRelPath(filePath);
      if (norm) out.push(norm);
    }
    for (const subDir of listed.folders ?? []) {
      const norm = normalizeRelPath(subDir);
      if (norm && !visitedDirs.has(norm.toLowerCase())) {
        queue.push(norm);
      }
    }
  }
  return out.sort();
}

async function bytesEqual(a: Uint8Array, b: Uint8Array): Promise<boolean> {
  if (a.byteLength !== b.byteLength) return false;
  return (await sha256Hex(a)) === (await sha256Hex(b));
}

function restoreWriteRank(
  entry: BackupManifestEntry,
  pluginDataDir: string,
): number {
  if (entry.category !== "plugin-data") return 0;
  const lower = entry.path.toLowerCase();
  const base = pluginDataDir.toLowerCase();
  if (lower === `${base}/data.json`) return 1;
  if (lower === `${base}/view-state.json`) return 2;
  if (lower === `${base}/state.json`) return 3;
  return 0;
}

export async function exportWorkbenchBackup(
  sourcePort: VaultPort,
  backupPort: VaultPort,
  options?: ExportWorkbenchBackupOptions,
): Promise<ExportWorkbenchBackupResult> {
  const configDir = assertSafeConfigDir(options?.configDir ?? sourcePort.configDir ?? DEFAULT_CONFIG_DIR);
  const pluginId = assertSafePluginId(options?.pluginId ?? "youjula-workbench");
  const pluginVersion = (options?.pluginVersion ?? "1.0.0").trim() || "1.0.0";
  const sanitizeDataJson = options?.sanitizeDataJson !== false;
  const pluginDataDir = `${configDir}/plugins/${pluginId}`;
  const legacyStatePath = normalizeRelPath(
    options?.legacyStatePath ?? LEGACY_STATE_PATH,
  );

  let savedSettings: Partial<YoujulaWorkbenchSettings> | null = null;
  let dataJsonPresent = false;
  let dataJsonBytes: Uint8Array | null = null;
  let redactedFields: string[] = [];
  const dataJsonPath = `${pluginDataDir}/data.json`;
  if (await sourcePort.exists(dataJsonPath)) {
    dataJsonPresent = true;
    const rawDataJson = await sourcePort.readText(dataJsonPath);
    if (sanitizeDataJson) {
      const sanitized = sanitizeDataJsonForBackup(rawDataJson);
      savedSettings = sanitized.parsedSettings;
      dataJsonBytes = textEncoder.encode(sanitized.sanitizedText);
      redactedFields = sanitized.redactedFields;
    } else {
      const parsed = JSON.parse(rawDataJson) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw Error("data.json 根结构必须是 JSON 对象");
      }
      savedSettings = parsed;
      dataJsonBytes = textEncoder.encode(rawDataJson);
    }
  }

  const roots = resolveWorkbenchBackupRoots(savedSettings, { configDir, pluginId });
  const canonicalStatePath = `${pluginDataDir}/state.json`;
  let stateRaw: string;
  if (await sourcePort.exists(canonicalStatePath)) {
    stateRaw = await sourcePort.readText(canonicalStatePath);
  } else if (legacyStatePath && (await sourcePort.exists(legacyStatePath))) {
    stateRaw = await sourcePort.readText(legacyStatePath);
  } else {
    throw Error(`找不到工作台状态文件：${canonicalStatePath}`);
  }
  const parsedState = parseValidatedState(stateRaw);

  const collected = new Map<
    string,
    { path: string; category: BackupEntryCategory; bytes: Uint8Array }
  >();
  const addFile = (
    relPath: string,
    category: BackupEntryCategory,
    bytes: Uint8Array,
  ) => {
    const safePath = assertSafeVaultRelPath(normalizeRelPath(relPath), {
      configDir,
      pluginId,
      allowPluginData: category === "plugin-data",
    });
    const key = safePath.toLowerCase();
    const existing = collected.get(key);
    if (existing) {
      if (existing.path !== safePath) {
        throw Error(`备份检测到大小写冲突文件：${existing.path} 与 ${safePath}`);
      }
      return;
    }
    collected.set(key, { path: safePath, category, bytes });
  };

  addFile(canonicalStatePath, "plugin-data", textEncoder.encode(stateRaw));
  const viewStatePath = `${pluginDataDir}/view-state.json`;
  if (await sourcePort.exists(viewStatePath)) {
    const rawViewState = await sourcePort.readText(viewStatePath);
    assertValidViewStateJson(rawViewState);
    addFile(viewStatePath, "plugin-data", textEncoder.encode(rawViewState));
  }
  if (dataJsonPresent && dataJsonBytes) {
    addFile(dataJsonPath, "plugin-data", dataJsonBytes);
  }

  const discussionsDir = `${pluginDataDir}/discussions`;
  if ((await sourcePort.exists(discussionsDir)) && typeof sourcePort.list === "function") {
    const discListed = await sourcePort.list(discussionsDir);
    for (const filePath of [...(discListed.files ?? [])].sort()) {
      const norm = normalizeRelPath(filePath);
      const fileName = norm.slice(discussionsDir.length + 1);
      if (
        !norm.toLowerCase().startsWith(`${discussionsDir.toLowerCase()}/`) ||
        fileName.includes("/") ||
        fileName.startsWith(".") ||
        !fileName.toLowerCase().endsWith(".json") ||
        fileName.toLowerCase().endsWith(".corrupt.bak")
      ) {
        continue;
      }
      addFile(norm, "plugin-data", await sourcePort.readBinary(norm));
    }
  }

  for (const dir of [
    roots.notesRootDir,
    roots.dailyNotesDir,
    roots.attachmentsDir,
    roots.trashNotesDir,
    roots.agentOutputDir,
  ]) {
    for (const filePath of await collectFilesRecursive(sourcePort, dir)) {
      const lower = filePath.toLowerCase();
      if (
        lower.startsWith(`${configDir.toLowerCase()}/`) ||
        lower.startsWith(DEFAULT_CONFIG_DIR + "/") ||
        (legacyStatePath && lower === legacyStatePath.toLowerCase())
      ) {
        continue;
      }
      addFile(filePath, "managed", await sourcePort.readBinary(filePath));
    }
  }

  const missingExternalFiles: string[] = [];
  for (const rawNotePath of Object.values(parsedState.sourceNotePaths ?? {})) {
    const norm = normalizeRelPath(rawNotePath ?? "");
    if (!norm || collected.has(norm.toLowerCase())) continue;
    if (await sourcePort.exists(norm)) {
      addFile(norm, "tracked-note", await sourcePort.readBinary(norm));
    } else {
      missingExternalFiles.push(norm);
    }
  }

  const versionById = new Map(parsedState.snapshot.versions.map((v) => [v.id, v]));
  for (const src of parsedState.snapshot.sources) {
    if (src.kind !== "live-frame") continue;
    const ver = versionById.get(src.versionId);
    const cfg = ver ? parseLiveFrameConfig(ver.text) : null;
    if (!cfg?.path) {
      try {
        const rawObj = ver ? (JSON.parse(ver.text) as { path?: unknown }) : null;
        if (typeof rawObj?.path === "string" && rawObj.path.trim()) {
          missingExternalFiles.push(normalizeRelPath(rawObj.path));
        }
      } catch {
        // An invalid legacy frame has no recoverable external path to add to the report.
      }
      continue;
    }
    const norm = normalizeRelPath(cfg.path);
    if (!norm || collected.has(norm.toLowerCase())) continue;
    try {
      assertSafeVaultRelPath(norm, { configDir, pluginId, allowPluginData: false });
    } catch {
      missingExternalFiles.push(norm);
      continue;
    }
    if (await sourcePort.exists(norm)) {
      addFile(norm, "live-frame-file", await sourcePort.readBinary(norm));
    } else if (cfg.placeholder !== true) {
      missingExternalFiles.push(norm);
    }
  }

  const ensured = new Set<string>();
  const sortedItems = [...collected.values()].sort((a, b) =>
    a.path.localeCompare(b.path),
  );
  const manifestEntries: BackupManifestEntry[] = [];
  let totalBytes = 0;

  for (const item of sortedItems) {
    const destPath = `${BACKUP_FILES_PREFIX}/${item.path}`;
    await ensureDirTree(backupPort, dirnamePosix(destPath), ensured);
    await backupPort.writeBinary(destPath, item.bytes);
    const hash = await sha256Hex(item.bytes);
    totalBytes += item.bytes.byteLength;
    manifestEntries.push({
      path: item.path,
      category: item.category,
      size: item.bytes.byteLength,
      sha256: hash,
    });
  }

  const manifest: BackupManifest = {
    schemaVersion: BACKUP_MANIFEST_SCHEMA_VERSION,
    format: BACKUP_MANIFEST_FORMAT,
    createdAt: options?.nowIso ?? new Date().toISOString(),
    pluginId,
    pluginVersion,
    configDir,
    roots,
    dataJsonPresent,
    dataJsonSanitized: dataJsonPresent ? sanitizeDataJson : false,
    redactedFields,
    stats: {
      fileCount: manifestEntries.length,
      totalBytes,
    },
    entries: manifestEntries,
  };

  await backupPort.writeText(
    BACKUP_MANIFEST_FILENAME,
    JSON.stringify(manifest, null, 2) + "\n",
  );
  await verifyWorkbenchBackup(backupPort);

  return {
    manifest,
    fileCount: manifestEntries.length,
    totalBytes,
    redactedFields,
    missingExternalFiles: [...new Set(missingExternalFiles)].sort(),
  };
}

export async function restoreWorkbenchBackup(
  backupPort: VaultPort,
  targetPort: VaultPort,
  options?: RestoreWorkbenchBackupOptions,
): Promise<RestoreWorkbenchBackupResult> {
  const { manifest, verifiedFiles } = await loadAndVerifyBackupContents(backupPort);
  const pluginDataDir = `${manifest.configDir}/plugins/${manifest.pluginId}`;
  const overwriteManaged = options?.overwriteManaged === true;
  const overwriteExternal = options?.overwriteExternal === true;

  const toWrite: Array<{
    entry: BackupManifestEntry;
    bytes: Uint8Array;
    existed: boolean;
    prevBytes?: Uint8Array;
  }> = [];
  const skippedIdentical: string[] = [];
  const skippedProtectedExternal: string[] = [];
  const managedConflicts: string[] = [];

  for (const item of verifiedFiles) {
    const exists = await targetPort.exists(item.entry.path);
    let prevBytes: Uint8Array | undefined;
    if (exists) {
      prevBytes = await targetPort.readBinary(item.entry.path);
      if (await bytesEqual(prevBytes, item.bytes)) {
        skippedIdentical.push(item.entry.path);
        continue;
      }
      if (
        item.entry.category === "tracked-note" ||
        item.entry.category === "live-frame-file"
      ) {
        if (!overwriteExternal) {
          skippedProtectedExternal.push(item.entry.path);
          continue;
        }
      } else if (!overwriteManaged) {
        managedConflicts.push(item.entry.path);
        continue;
      }
    }
    toWrite.push({ ...item, existed: exists, prevBytes });
  }

  if (managedConflicts.length > 0) {
    throw Error(
      `目标库存在 ${managedConflicts.length} 个已冲突的受管文件，拒绝覆盖（示例：${managedConflicts.slice(0, 3).join(", ")}）`,
    );
  }

  toWrite.sort(
    (a, b) =>
      restoreWriteRank(a.entry, pluginDataDir) -
        restoreWriteRank(b.entry, pluginDataDir) ||
      a.entry.path.localeCompare(b.entry.path),
  );

  const ensured = new Set<string>();
  const createdPaths: string[] = [];
  const overwrittenEntries: Array<{ path: string; bytes: Uint8Array }> = [];
  const writtenFiles: string[] = [];
  let totalBytesWritten = 0;

  try {
    for (const item of toWrite) {
      await ensureDirTree(targetPort, dirnamePosix(item.entry.path), ensured);
      await targetPort.writeBinary(item.entry.path, item.bytes);
      if (!item.existed) {
        createdPaths.push(item.entry.path);
      } else if (item.prevBytes) {
        overwrittenEntries.push({ path: item.entry.path, bytes: item.prevBytes });
      }
      writtenFiles.push(item.entry.path);
      totalBytesWritten += item.bytes.byteLength;
    }

    for (const item of toWrite) {
      const readBack = await targetPort.readBinary(item.entry.path);
      const actualSha = await sha256Hex(readBack);
      if (readBack.byteLength !== item.entry.size || actualSha !== item.entry.sha256) {
        throw Error(`恢复后回读校验失败：${item.entry.path}`);
      }
    }
  } catch (err) {
    for (let i = overwrittenEntries.length - 1; i >= 0; i--) {
      const prev = overwrittenEntries[i];
      await targetPort.writeBinary(prev.path, prev.bytes).catch(() => {});
    }
    for (let i = createdPaths.length - 1; i >= 0; i--) {
      await targetPort.remove(createdPaths[i]).catch(() => {});
    }
    throw err;
  }

  return {
    manifest,
    writtenFiles,
    skippedIdentical,
    skippedProtectedExternal,
    totalBytesWritten,
  };
}
