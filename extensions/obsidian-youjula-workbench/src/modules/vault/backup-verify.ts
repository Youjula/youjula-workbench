import { normalizeVaultRelPath, parseLiveFrameConfig } from "../../core/domain.ts";
import {
  BACKUP_FILES_PREFIX,
  BACKUP_MANIFEST_FILENAME,
  validateBackupManifestShape,
  type BackupManifest,
  type BackupManifestEntry,
  type BackupRoots,
} from "./backup-manifest.ts";
import { normalizeRelPath, sha256Hex, type PersistedState, type VaultPort } from "./vault-types.ts";

export interface VerifyWorkbenchBackupResult {
  manifest: BackupManifest;
  verifiedFiles: number;
  totalBytes: number;
  attachmentCount: number;
}

export interface VerifiedBackupBundle {
  manifest: BackupManifest;
  verifiedFiles: Array<{ entry: BackupManifestEntry; bytes: Uint8Array }>;
  attachmentCount: number;
}

const textDecoder = new TextDecoder("utf-8", { fatal: true });

export function parseValidatedState(rawText: string): PersistedState {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (err) {
    throw Error(
      `state.json JSON 解析失败：${err instanceof Error ? err.message : String(err)}`,
    );
  }
  const s = parsed as Partial<PersistedState> | null;
  if (
    !s ||
    s.schemaVersion !== 1 ||
    !s.snapshot ||
    !Array.isArray(s.snapshot.boards) ||
    !Array.isArray(s.snapshot.sources) ||
    !Array.isArray(s.snapshot.versions) ||
    !Array.isArray(s.snapshot.placements) ||
    !Array.isArray(s.snapshot.relations) ||
    !Array.isArray(s.snapshot.views)
  ) {
    throw Error("state.json 缺少必需的工作台快照结构");
  }
  return {
    ...(s as PersistedState),
    ledger: s.ledger ?? {},
    attachments: s.attachments ?? {},
    sourceNotePaths: s.sourceNotePaths ?? {},
  };
}

export function assertValidViewStateJson(rawText: string): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (err) {
    throw Error(
      `view-state.json JSON 解析失败：${err instanceof Error ? err.message : String(err)}`,
    );
  }
  const obj = parsed as { schemaVersion?: unknown; views?: unknown } | null;
  if (!obj || obj.schemaVersion !== 1 || !Array.isArray(obj.views)) {
    throw Error("view-state.json 格式无效");
  }
}

function collectReferencedAttachmentIds(state: PersistedState): Set<string> {
  const referenced = new Set<string>();
  for (const board of state.snapshot.boards) {
    if (typeof board.coverAttachmentId === "string" && board.coverAttachmentId) {
      referenced.add(board.coverAttachmentId);
    }
  }
  for (const ver of state.snapshot.versions) {
    if (typeof ver.attachmentId === "string" && ver.attachmentId) {
      referenced.add(ver.attachmentId);
    }
    if (ver.link) {
      if (typeof ver.link.coverId === "string" && ver.link.coverId) {
        referenced.add(ver.link.coverId);
      }
      if (typeof ver.link.manualCoverId === "string" && ver.link.manualCoverId) {
        referenced.add(ver.link.manualCoverId);
      }
      if (Array.isArray(ver.link.imageIds)) {
        for (const id of ver.link.imageIds) {
          if (typeof id === "string" && id) referenced.add(id);
        }
      }
    }
  }
  return referenced;
}

function auditAttachmentsIntegrity(
  state: PersistedState,
  roots: BackupRoots,
  verifiedByLowerPath: Map<string, { entry: BackupManifestEntry; bytes: Uint8Array }>,
): number {
  const entries = Object.entries(state.attachments ?? {});
  for (const [id, meta] of entries) {
    if (!meta || meta.id !== id || !/^[a-f0-9]{64}$/.test(id)) {
      throw Error(`state.attachments 包含非法附件记录：${id}`);
    }
    const expectedPath = normalizeRelPath(`${roots.attachmentsDir}/${id}.${meta.ext}`);
    const verified = verifiedByLowerPath.get(expectedPath.toLowerCase());
    if (!verified) {
      throw Error(`备份缺失附件实体文件：${expectedPath}`);
    }
    if (verified.entry.sha256 !== id) {
      throw Error(`附件内容哈希与 ID 不一致：${expectedPath}`);
    }
  }
  for (const refId of collectReferencedAttachmentIds(state)) {
    if (!state.attachments[refId]) {
      throw Error(`状态引用了未登记的附件 ID：${refId}`);
    }
  }
  return entries.length;
}

export async function loadAndVerifyBackupContents(
  backupPort: VaultPort,
): Promise<VerifiedBackupBundle> {
  if (!(await backupPort.exists(BACKUP_MANIFEST_FILENAME))) {
    throw Error(`缺少备份清单：${BACKUP_MANIFEST_FILENAME}`);
  }
  const rawManifest = JSON.parse(
    await backupPort.readText(BACKUP_MANIFEST_FILENAME),
  ) as unknown;
  const manifest = validateBackupManifestShape(rawManifest);

  const verifiedFiles: Array<{ entry: BackupManifestEntry; bytes: Uint8Array }> = [];
  const byLowerPath = new Map<string, { entry: BackupManifestEntry; bytes: Uint8Array }>();
  for (const entry of manifest.entries) {
    const srcPath = `${BACKUP_FILES_PREFIX}/${entry.path}`;
    if (!(await backupPort.exists(srcPath))) {
      throw Error(`备份文件缺失：${srcPath}`);
    }
    const bytes = await backupPort.readBinary(srcPath);
    if (bytes.byteLength !== entry.size) {
      throw Error(
        `备份文件大小不匹配（${entry.path}）：期望 ${entry.size}，实际 ${bytes.byteLength}`,
      );
    }
    const actualSha = await sha256Hex(bytes);
    if (actualSha !== entry.sha256) {
      throw Error(
        `备份文件 SHA-256 校验失败（${entry.path}）：期望 ${entry.sha256}，实际 ${actualSha}`,
      );
    }
    const record = { entry, bytes };
    verifiedFiles.push(record);
    byLowerPath.set(entry.path.toLowerCase(), record);
  }

  const pluginDataDir = `${manifest.configDir}/plugins/${manifest.pluginId}`;
  const stateRecord = byLowerPath.get(`${pluginDataDir}/state.json`.toLowerCase());
  if (!stateRecord) {
    throw Error(`备份缺少核心状态文件：${pluginDataDir}/state.json`);
  }
  const state = parseValidatedState(textDecoder.decode(stateRecord.bytes));

  const viewRecord = byLowerPath.get(
    `${pluginDataDir}/view-state.json`.toLowerCase(),
  );
  if (viewRecord) {
    assertValidViewStateJson(textDecoder.decode(viewRecord.bytes));
  }

  const trackedNotePaths = new Set<string>();
  for (const rawNotePath of Object.values(state.sourceNotePaths ?? {})) {
    const norm = normalizeRelPath(rawNotePath ?? "").toLowerCase();
    if (norm) trackedNotePaths.add(norm);
  }
  const liveFramePaths = new Set<string>();
  for (const src of state.snapshot.sources) {
    if (src.kind !== "live-frame") continue;
    const ver = state.snapshot.versions.find((v) => v.id === src.versionId);
    const cfg = ver ? parseLiveFrameConfig(ver.text) : null;
    const norm = cfg?.path ? normalizeVaultRelPath(cfg.path).toLowerCase() : "";
    if (norm) liveFramePaths.add(norm);
  }
  for (const entry of manifest.entries) {
    const key = entry.path.toLowerCase();
    if (entry.category === "tracked-note" && !trackedNotePaths.has(key)) {
      throw Error(`tracked-note 条目未在 state.json 中引用：${entry.path}`);
    }
    if (entry.category === "live-frame-file" && !liveFramePaths.has(key)) {
      throw Error(`live-frame-file 条目未在 state.json 中引用：${entry.path}`);
    }
  }

  const attachmentCount = auditAttachmentsIntegrity(
    state,
    manifest.roots,
    byLowerPath,
  );
  return { manifest, verifiedFiles, attachmentCount };
}

export async function verifyWorkbenchBackup(
  backupPort: VaultPort,
): Promise<VerifyWorkbenchBackupResult> {
  const { manifest, verifiedFiles, attachmentCount } =
    await loadAndVerifyBackupContents(backupPort);
  return {
    manifest,
    verifiedFiles: verifiedFiles.length,
    totalBytes: manifest.stats.totalBytes,
    attachmentCount,
  };
}
