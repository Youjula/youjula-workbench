import { runtimeTimers } from "../shared/index.ts";
import { uiText } from "../shared/index.ts";
import type { App, MarkdownRenderer, Component, Notice, TAbstractFile, TFile } from "obsidian";
import type { VaultStore } from "../modules/vault/index.ts";
import {
  emitHostVaultFileChange,
  getLiveSessionEntry,
  markLiveFileDeleted,
  recordExternalLiveFileContent,
  renameLiveSessionEntry,
  seedLiveFileBaseline,
} from "../shared/index.ts";

export interface ObsidianLiveRuntime {
  Component: typeof Component;
  MarkdownRenderer: typeof MarkdownRenderer;
  Notice: typeof Notice;
  TFile: typeof TFile;
  normalizePath: (path: string) => string;
  loadPdfJs?: () => Promise<unknown>;
}

const LIVE_EXT_RE = /\.(md|svg|html|htm|txt)$/i;
export const MAX_LIVE_SESSION_BYTES = 1_500_000;

export function isLiveWatchedExt(path: string): boolean {
  return LIVE_EXT_RE.test(path.trim());
}

export function normalizeRel(
  normalizePathFn: (path: string) => string,
  path: string,
): string {
  return normalizePathFn(path.trim().replaceAll("\\", "/")).replace(/^\/+/, "");
}

export function extOf(path: string): string {
  const dot = path.lastIndexOf(".");
  return dot >= 0 ? path.slice(dot + 1).toLowerCase() : "";
}

export function resolveVaultScope(app: App): string | null {
  const adapter = app.vault.adapter as { basePath?: unknown };
  return typeof adapter.basePath === "string" && adapter.basePath
    ? adapter.basePath
    : null;
}

export async function readVaultTextSafe(
  app: App,
  norm: string,
  TFileCtor: typeof TFile,
  maxBytes = 32 * 1024 * 1024,
): Promise<string | null> {
  if (!norm) return null;
  const af = app.vault.getAbstractFileByPath(norm);
  if (af instanceof TFileCtor) {
    if (af.stat.size > maxBytes) {
      throw Error(uiText("单附件上限 32 MiB；暂不支持超大文件"));
    }
    return app.vault.read(af);
  }
  if (await app.vault.adapter.exists(norm)) {
    const st = await app.vault.adapter.stat(norm).catch(() => null);
    if (st && st.type === "file" && st.size > maxBytes) {
      throw Error(uiText("单附件上限 32 MiB；暂不支持超大文件"));
    }
    return app.vault.adapter.read(norm);
  }
  return null;
}

interface WatchedBoardPath {
  vaultScope: string | null;
  path: string;
  stat: { mtime: number; size: number } | null;
}

const watchedLivePaths = new Map<string, WatchedBoardPath>();
const warmedLiveKeys = new Set<string>();
let watcherGeneration = 0;

function buildScopePathKey(vaultScope: string | null, normPath: string): string {
  return `${(vaultScope || "default").toLowerCase()}::${normPath.toLowerCase()}`;
}

export function registerBoardLivePath(
  vaultScope: string | null,
  normPath: string,
  stat: { mtime: number; size: number } | null,
): void {
  const key = buildScopePathKey(vaultScope, normPath);
  const prev = watchedLivePaths.get(key);
  if (!prev) {
    watchedLivePaths.set(key, { vaultScope, path: normPath, stat });
  } else if (stat) {
    prev.stat = stat;
  }
}

function migrateWatchedLivePath(
  vaultScope: string | null,
  oldNormPath: string,
  newNormPath: string,
): void {
  const oldKey = buildScopePathKey(vaultScope, oldNormPath);
  const newKey = buildScopePathKey(vaultScope, newNormPath);
  const prev = watchedLivePaths.get(oldKey);
  if (prev) {
    watchedLivePaths.delete(oldKey);
    if (newNormPath && isLiveWatchedExt(newNormPath)) {
      watchedLivePaths.set(newKey, { vaultScope, path: newNormPath, stat: prev.stat });
    }
  }
  if (warmedLiveKeys.has(oldKey)) {
    warmedLiveKeys.delete(oldKey);
    if (newNormPath && isLiveWatchedExt(newNormPath)) {
      warmedLiveKeys.add(newKey);
    }
  }
}

export function isWatchedLivePath(
  vaultScope: string | null,
  normPath: string,
): boolean {
  return watchedLivePaths.has(buildScopePathKey(vaultScope, normPath));
}

export function warmBoardLiveFiles(
  app: App,
  TFileCtor: typeof TFile,
  normalizePathFn: (path: string) => string,
  vaultScope: string | null,
  paths: readonly string[],
): void {
  const gen = watcherGeneration;
  for (const raw of paths) {
    const norm = normalizeRel(normalizePathFn, raw);
    if (!norm || !isLiveWatchedExt(norm)) continue;
    registerBoardLivePath(vaultScope, norm, null);
    const warmKey = buildScopePathKey(vaultScope, norm);
    if (warmedLiveKeys.has(warmKey)) continue;
    warmedLiveKeys.add(warmKey);
    void (async () => {
      const st = await app.vault.adapter.stat(norm).catch(() => null);
      if (gen !== watcherGeneration) return;
      const statSnap =
        st && st.type === "file" ? { mtime: st.mtime, size: st.size } : null;
      registerBoardLivePath(vaultScope, norm, statSnap);
      if (!statSnap || statSnap.size > MAX_LIVE_SESSION_BYTES) return;
      if (getLiveSessionEntry(vaultScope, norm)) return;
      const text = await readVaultTextSafe(app, norm, TFileCtor);
      if (gen !== watcherGeneration) return;
      if (text !== null) {
        seedLiveFileBaseline(vaultScope, norm, text);
      }
    })();
  }
}

export function createVaultLiveWatcher(
  app: App,
  store: VaultStore,
  obs: Pick<ObsidianLiveRuntime, "TFile" | "normalizePath">,
) {
  const { TFile, normalizePath } = obs;
  const modifyTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const sessionSyncTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const vaultScope = resolveVaultScope(app);
  let disposed = false;

  const syncLiveFileNow = async (relPath: string): Promise<void> => {
    if (disposed) return;
    const norm = normalizeRel(normalizePath, relPath);
    if (!norm || !isLiveWatchedExt(norm)) return;
    if (!isWatchedLivePath(vaultScope, norm) && !getLiveSessionEntry(vaultScope, norm)) {
      return;
    }
    const st = await app.vault.adapter.stat(norm).catch(() => null);
    if (disposed) return;
    if (!st || st.type !== "file") {
      markLiveFileDeleted(vaultScope, norm);
      return;
    }
    registerBoardLivePath(vaultScope, norm, { mtime: st.mtime, size: st.size });
    if (st.size > MAX_LIVE_SESSION_BYTES) return;
    const text = await readVaultTextSafe(app, norm, TFile);
    if (disposed || text === null) return;
    recordExternalLiveFileContent(vaultScope, norm, text);
  };

  const scheduleSessionSync = (relPath: string): void => {
    const norm = normalizeRel(normalizePath, relPath);
    if (!norm) return;
    const key = norm.toLowerCase();
    const prev = sessionSyncTimers.get(key);
    if (prev) runtimeTimers.clearTimeout(prev);
    const timer = runtimeTimers.setTimeout(() => {
      sessionSyncTimers.delete(key);
      void syncLiveFileNow(norm);
    }, 150);
    sessionSyncTimers.set(key, timer);
  };

  const pollWatchedFiles = async (): Promise<void> => {
    if (disposed) return;
    if (typeof activeDocument !== "undefined" && activeDocument.hidden) return;
    for (const entry of [...watchedLivePaths.values()]) {
      if (disposed) return;
      if (entry.vaultScope !== vaultScope) continue;
      const ext = extOf(entry.path);
      const needsPoll =
        ext === "html" || ext === "htm" || ext === "txt" || entry.stat === null;
      if (!needsPoll) continue;
      const st = await app.vault.adapter.stat(entry.path).catch(() => null);
      if (disposed) return;
      const nextStat =
        st && st.type === "file" ? { mtime: st.mtime, size: st.size } : null;
      if (!nextStat) {
        if (entry.stat !== null) {
          entry.stat = null;
          markLiveFileDeleted(vaultScope, entry.path);
          emitHostVaultFileChange({ kind: "delete", path: entry.path });
        }
        continue;
      }
      if (
        !entry.stat ||
        entry.stat.mtime !== nextStat.mtime ||
        entry.stat.size !== nextStat.size
      ) {
        const wasMissing = entry.stat === null;
        entry.stat = nextStat;
        await syncLiveFileNow(entry.path);
        emitHostVaultFileChange({
          kind: wasMissing ? "create" : "modify",
          path: entry.path,
        });
      }
    }
  };

  const onWindowFocus = (): void => {
    for (const entry of watchedLivePaths.values()) {
      if (entry.vaultScope === vaultScope) {
        scheduleSessionSync(entry.path);
      }
    }
  };
  if (typeof window !== "undefined") {
    window.addEventListener("focus", onWindowFocus);
  }
  const pollTimer = runtimeTimers.setInterval(() => {
    void pollWatchedFiles();
  }, 2500);

  const clearTimersForKey = (key: string): void => {
    const prevTimer = modifyTimers.get(key);
    if (prevTimer) {
      runtimeTimers.clearTimeout(prevTimer);
      modifyTimers.delete(key);
    }
    const prevSync = sessionSyncTimers.get(key);
    if (prevSync) {
      runtimeTimers.clearTimeout(prevSync);
      sessionSyncTimers.delete(key);
    }
  };

  return {
    handleCreate(file: TAbstractFile): void {
      if (file instanceof TFile && isLiveWatchedExt(file.path)) {
        scheduleSessionSync(file.path);
        emitHostVaultFileChange({ kind: "create", path: file.path });
      }
    },

    handleModify(file: TAbstractFile): void {
      if (!(file instanceof TFile) || !isLiveWatchedExt(file.path)) return;
      scheduleSessionSync(file.path);
      emitHostVaultFileChange({ kind: "modify", path: file.path });
      if (file.extension.toLowerCase() !== "md") return;
      const key = normalizeRel(normalizePath, file.path).toLowerCase();
      const prevTimer = modifyTimers.get(key);
      if (prevTimer) runtimeTimers.clearTimeout(prevTimer);
      const timer = runtimeTimers.setTimeout(() => {
        modifyTimers.delete(key);
        void store.syncExternalMarkdownModify(file.path).catch(() => {});
      }, 180);
      modifyTimers.set(key, timer);
    },

    handleDelete(file: TAbstractFile): void {
      if (file instanceof TFile && isLiveWatchedExt(file.path)) {
        clearTimersForKey(normalizeRel(normalizePath, file.path).toLowerCase());
        markLiveFileDeleted(vaultScope, file.path);
        emitHostVaultFileChange({ kind: "delete", path: file.path });
      }
    },

    handleRename(file: TAbstractFile, oldPath: string): void {
      if (!(file instanceof TFile)) return;
      if (isLiveWatchedExt(file.path) || isLiveWatchedExt(oldPath)) {
        const oldNorm = normalizeRel(normalizePath, oldPath);
        const newNorm = normalizeRel(normalizePath, file.path);
        clearTimersForKey(oldNorm.toLowerCase());
        migrateWatchedLivePath(vaultScope, oldNorm, newNorm);
        renameLiveSessionEntry(vaultScope, oldPath, file.path);
        emitHostVaultFileChange({
          kind: "rename",
          path: file.path,
          oldPath,
        });
      }
    },

    dispose(): void {
      disposed = true;
      watcherGeneration += 1;
      runtimeTimers.clearInterval(pollTimer);
      if (typeof window !== "undefined") {
        window.removeEventListener("focus", onWindowFocus);
      }
      for (const timer of modifyTimers.values()) runtimeTimers.clearTimeout(timer);
      for (const timer of sessionSyncTimers.values()) runtimeTimers.clearTimeout(timer);
      modifyTimers.clear();
      sessionSyncTimers.clear();
      watchedLivePaths.clear();
      warmedLiveKeys.clear();
    },
  };
}
