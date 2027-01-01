export {
  VaultStore,
  type LinkPreviewResolver,
  type TrashEmptyResult,
  type TrashedPlacement,
  type VaultPort,
  type VaultStoreOptions,
} from "./vault-store.ts";
export { ensureStarterBoard } from "./starter-board.ts";
export {
  extractEditableSourceFromMarkdown,
  isSourceInTrash,
  trashNotesRootDir,
} from "./markdown-codec.ts";
export {
  acquirePreviewObjectUrl,
  clearPreviewUrlCache,
  getCachedPreviewUrl,
  loadPreviewObjectUrl,
  releasePreviewObjectUrl,
} from "./preview-cache.ts";
export {
  BACKUP_FILES_PREFIX,
  BACKUP_MANIFEST_FILENAME,
  BACKUP_MANIFEST_FORMAT,
  BACKUP_MANIFEST_SCHEMA_VERSION,
  assertSafeVaultRelPath,
  resolveWorkbenchBackupRoots,
  sanitizeDataJsonForBackup,
  validateBackupManifestShape,
  type BackupEntryCategory,
  type BackupManifest,
  type BackupManifestEntry,
  type BackupRoots,
  type SanitizeDataJsonResult,
} from "./backup-manifest.ts";
export {
  verifyWorkbenchBackup,
  type VerifyWorkbenchBackupResult,
} from "./backup-verify.ts";
export {
  exportWorkbenchBackup,
  restoreWorkbenchBackup,
  type ExportWorkbenchBackupOptions,
  type ExportWorkbenchBackupResult,
  type RestoreWorkbenchBackupOptions,
  type RestoreWorkbenchBackupResult,
} from "./vault-backup.ts";
export {
  DEFAULT_CONFIG_DIR,
  LEGACY_STATE_PATH,
  dirnamePosix,
  formatMinuteTimestamp,
  normalizeRelPath,
  relativePosixPath,
} from "./vault-types.ts";
