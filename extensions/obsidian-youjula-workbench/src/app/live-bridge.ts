import type { App, TFile } from "obsidian";
import { MAX_FILE_BYTES, normalizeVaultRelPath, resolveAgentOutputDir } from "../core/domain.ts";
import {
  trashNotesRootDir,
  type VaultStore,
} from "../modules/vault/index.ts";
import {
  commitLiveFileRevert,
  emitHostVaultFileChange,
  indexedFolderFiles,
  markLiveFileInternalWrite,
  uiText,
  type HostLiveBridge,
  type LiveFileEntry,
  type VaultFileScope,
} from "../shared/index.ts";
import {
  createVaultLiveWatcher,
  extOf,
  isLiveWatchedExt,
  normalizeRel,
  readVaultTextSafe,
  resolveVaultScope,
  warmBoardLiveFiles,
  type ObsidianLiveRuntime,
} from "./live-watcher.ts";
import {
  hasVaultDragPayload,
  resolveDroppedVaultFiles,
} from "./vault-drag-drop.ts";
import { extractPdfWithObsidianPdfJs } from "./obsidian-pdf-extract.ts";

export { createVaultLiveWatcher, isLiveWatchedExt, type ObsidianLiveRuntime };

function nameOf(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash >= 0 ? path.slice(slash + 1) : path;
}

function isSkippedSegment(rel: string): boolean {
  if (!rel) return false;
  for (const seg of rel.split("/")) {
    if (!seg) continue;
    const lower = seg.toLowerCase();
    if (seg.startsWith(".") || lower === "node_modules" || lower === "回收站") {
      return true;
    }
  }
  return false;
}

function normalizePrefixes(
  normalizePathFn: (path: string) => string,
  dirs: readonly string[],
): string[] {
  return dirs
    .map((d) => normalizeRel(normalizePathFn, d).toLowerCase())
    .filter(Boolean);
}

function matchesExcludedRoot(
  lower: string,
  excludedRoots: readonly string[],
): boolean {
  return excludedRoots.some((root) => lower === root || lower.startsWith(`${root}/`));
}

async function ensureParentFolders(app: App, relPath: string): Promise<void> {
  const slash = relPath.lastIndexOf("/");
  if (slash <= 0) return;
  const dir = relPath.slice(0, slash);
  const parts = dir.split("/").filter(Boolean);
  let cur = "";
  for (const part of parts) {
    cur = cur ? `${cur}/${part}` : part;
    if (!(await app.vault.adapter.exists(cur))) {
      try {
        await app.vault.createFolder(cur);
      } catch {
        try {
          await app.vault.adapter.mkdir(cur);
        } catch (error) {
          // A concurrent folder creator is harmless. Permission errors are not.
          if (!(await app.vault.adapter.exists(cur))) throw error;
        }
      }
    }
  }
}

export function createObsidianLiveBridge(
  app: App,
  store: VaultStore,
  obs: ObsidianLiveRuntime,
): HostLiveBridge {
  const { Component, MarkdownRenderer, Notice, TFile, normalizePath } = obs;
  const isTFile = (af: unknown): af is TFile => af instanceof TFile;
  const vaultScope = resolveVaultScope(app);

  return {
    async readVaultText(path: string): Promise<string | null> {
      const norm = normalizeRel(normalizePath, path);
      return readVaultTextSafe(app, norm, TFile);
    },

    async readVaultBinary(path: string): Promise<Uint8Array | null> {
      const norm = normalizeRel(normalizePath, path);
      if (!norm) return null;
      const af = app.vault.getAbstractFileByPath(norm);
      if (isTFile(af)) {
        if (af.stat.size > MAX_FILE_BYTES) {
          throw Error(uiText("单附件上限 32 MiB；暂不支持超大文件"));
        }
        return new Uint8Array(await app.vault.readBinary(af));
      }
      if (await app.vault.adapter.exists(norm)) {
        const st = await app.vault.adapter.stat(norm).catch(() => null);
        if (st && st.type === "file" && st.size > MAX_FILE_BYTES) {
          throw Error(uiText("单附件上限 32 MiB；暂不支持超大文件"));
        }
        return new Uint8Array(await app.vault.adapter.readBinary(norm));
      }
      return null;
    },

    async statVaultFile(
      path: string,
    ): Promise<{ mtime: number; size: number } | null> {
      const norm = normalizeRel(normalizePath, path);
      if (!norm) return null;
      const st = await app.vault.adapter.stat(norm);
      if (!st || st.type !== "file") return null;
      return { mtime: st.mtime, size: st.size };
    },

    async writeVaultText(
      path: string,
      content: string,
      options?: { expectedContent?: string },
    ): Promise<void> {
      const norm = normalizeRel(normalizePath, path);
      if (!norm) throw Error(uiText("无效的文件路径"));
      if (options?.expectedContent !== undefined) {
        const currentDisk = await readVaultTextSafe(app, norm, TFile);
        if (currentDisk !== null && currentDisk !== options.expectedContent) {
          throw Error(uiText("原文件刚被外部更新，为防覆盖已暂停自动写入；请先复制你的改动再取消重开"));
        }
      }
      markLiveFileInternalWrite(vaultScope, norm, content);
      await ensureParentFolders(app, norm);
      const af = app.vault.getAbstractFileByPath(norm);
      if (isTFile(af)) {
        await app.vault.modify(af, content);
        commitLiveFileRevert(vaultScope, norm, content);
        return;
      }
      if (await app.vault.adapter.exists(norm)) {
        await app.vault.adapter.write(norm, content);
        commitLiveFileRevert(vaultScope, norm, content);
        emitHostVaultFileChange({ kind: "modify", path: norm });
        return;
      }
      const ext = extOf(norm);
      if (ext === "md" || ext === "svg") {
        await app.vault.create(norm, content);
      } else {
        await app.vault.adapter.write(norm, content);
      }
      commitLiveFileRevert(vaultScope, norm, content);
      emitHostVaultFileChange({ kind: "create", path: norm });
    },

    async openVaultFile(path: string): Promise<void> {
      const norm = normalizeRel(normalizePath, path);
      if (!norm) return;
      const af = app.vault.getAbstractFileByPath(norm);
      if (isTFile(af)) {
        const leaf = app.workspace.getLeaf("tab");
        await leaf.openFile(af);
        await app.workspace.revealLeaf(leaf);
        return;
      }
      if (await app.vault.adapter.exists(norm)) {
        const opener = (app as { openWithDefaultApp?: (p: string) => void })
          .openWithDefaultApp;
        if (typeof opener === "function") {
          opener.call(app, norm);
          return;
        }
        new Notice(uiText("文件位于 Vault：{}", norm));
        return;
      }
      new Notice(uiText("文件不存在或已移动：{}", norm));
    },

    async openLinkText(linktext: string, sourcePath: string): Promise<void> {
      const cleaned = linktext.trim();
      if (!cleaned) return;
      await app.workspace.openLinkText(
        cleaned,
        normalizeRel(normalizePath, sourcePath),
        true,
      );
    },

    async listVaultFiles(extensions: readonly string[], scope?: VaultFileScope): Promise<LiveFileEntry[]> {
      const allowed = new Set(extensions.map((e) => e.toLowerCase()));
      const map = new Map<string, LiveFileEntry>();
      const excludedRoots = normalizePrefixes(normalizePath, [
        store.notesRootDir,
        store.attachmentsDir,
        trashNotesRootDir(store.notesRootDir),
      ]);
      const isExcludedFile = (norm: string): boolean => {
        if (!norm) return true;
        const lower = norm.toLowerCase();
        return (
          isSkippedSegment(norm) ||
          matchesExcludedRoot(lower, excludedRoots) ||
          store.hasTrackedSourcePath(norm)
        );
      };

      // Background refreshes have a mandatory folder. Only the user-opened
      // file picker requests the vault index, including non-workbench files.
      const root = scope ? normalizeVaultRelPath(scope.directory) : "";
      const skipFolder = (path: string) =>
        isSkippedSegment(path) || matchesExcludedRoot(path.toLowerCase(), excludedRoots);
      if (scope && !root) return [];
      const indexed = scope
        ? indexedFolderFiles(app.vault.getFolderByPath(root), skipFolder)
        : app.vault.getFiles();
      const MAX_INDEXED = 2000;
      const MAX_ADAPTER_ADDED = 800;
      let indexedCount = 0;
      for (const file of indexed) {
        if (indexedCount >= MAX_INDEXED) break;
        if (!isTFile(file)) continue;
        const ext = file.extension.toLowerCase();
        const norm = normalizeRel(normalizePath, file.path);
        if (!allowed.has(ext) || isExcludedFile(norm)) continue;
        map.set(norm.toLowerCase(), {
          path: norm,
          name: file.name,
          ext,
          mtime: file.stat.mtime,
        });
        indexedCount++;
      }

      const adapterQueue: Array<{ key: string; norm: string; ext: string; checkExists?: boolean }> = [];
      const queuedKeys = new Set<string>();
      const rootPrefix = root.toLowerCase() + "/";
      const insideRoot = (path: string) =>
        !scope || normalizeVaultRelPath(path).toLowerCase().startsWith(rootPrefix);
      const walkAdapter = async (dir: string, depth: number): Promise<void> => {
        if (depth > 6 || adapterQueue.length >= MAX_ADAPTER_ADDED) return;
        let listed: { files: string[]; folders: string[] };
        try {
          listed = await app.vault.adapter.list(dir);
        } catch {
          return;
        }
        for (const f of listed.files) {
          if (adapterQueue.length >= MAX_ADAPTER_ADDED) break;
          const norm = normalizeRel(normalizePath, f);
          const ext = extOf(norm);
          if (!allowed.has(ext) || !insideRoot(norm) || isExcludedFile(norm)) continue;
          const key = norm.toLowerCase();
          if (map.has(key) || queuedKeys.has(key)) continue;
          queuedKeys.add(key);
          adapterQueue.push({ key, norm, ext });
        }
        for (const sub of listed.folders) {
          if (adapterQueue.length >= MAX_ADAPTER_ADDED) break;
          const normSub = normalizeRel(normalizePath, sub);
          if (!normSub || !insideRoot(normSub) || skipFolder(normSub)) continue;
          await walkAdapter(normSub, depth + 1);
        }
      };

      if (!skipFolder(root)) await walkAdapter(root, 0);
      // Older stashes used case-folded paths. Accept a link only when its entire
      // path matches, never a same-name note in another folder.
      for (const path of scope?.extraPaths ?? []) {
        const norm = normalizeVaultRelPath(path);
        const key = norm.toLowerCase();
        const ext = extOf(norm);
        if (!allowed.has(ext) || isExcludedFile(norm) || map.has(key) || queuedKeys.has(key)) continue;
        const file = app.vault.getFileByPath(norm) ?? app.metadataCache.getFirstLinkpathDest(norm, "");
        if (file && file.path.toLowerCase() === key) {
          map.set(key, { path: file.path, name: file.name, ext, mtime: file.stat.mtime });
        } else {
          queuedKeys.add(key);
          adapterQueue.push({ key, norm, ext, checkExists: true });
        }
      }
      for (let i = 0; i < adapterQueue.length; i += 16) {
        const chunk = adapterQueue.slice(i, i + 16);
        const stats = await Promise.all(
          chunk.map((item) => app.vault.adapter.stat(item.norm).catch(() => null)),
        );
        chunk.forEach((item, idx) => {
          if (item.checkExists && stats[idx]?.type !== "file") return;
          map.set(item.key, {
            path: item.norm,
            name: nameOf(item.norm),
            ext: item.ext,
            mtime: stats[idx]?.mtime ?? 0,
          });
        });
      }
      return [...map.values()].sort((a, b) => b.mtime - a.mtime);
    },

    getVaultBasePath(): string | null {
      return resolveVaultScope(app);
    },

    getAgentOutputDir(): string {
      return resolveAgentOutputDir(store.notesRootDir);
    },

    getSourceNotePath(sourceId: string): string | null {
      return store.getSourceNotePath(sourceId);
    },

    getAttachmentRelPath(attachmentId: string): string | null {
      return store.getAttachmentRelPath(attachmentId);
    },

    extractPdfContent(bytes, opts) {
      return extractPdfWithObsidianPdfJs(obs.loadPdfJs, bytes, opts);
    },

    getTrackedSourceIdByPath(path: string): string | null {
      const norm = normalizeRel(normalizePath, path);
      return norm ? store.getSourceIdByPath(norm) : null;
    },

    warmLiveFiles(paths: readonly string[]): void {
      warmBoardLiveFiles(app, TFile, normalizePath, vaultScope, paths);
    },

    hasVaultDragPayload(
      dataTransfer: DataTransfer | null,
      strict?: boolean,
    ): boolean {
      return hasVaultDragPayload(dataTransfer, app, strict);
    },

    async resolveDroppedVaultFiles(dataTransfer: DataTransfer | null) {
      return resolveDroppedVaultFiles(dataTransfer, app, store, { normalizePath });
    },

    async renderMarkdown(
      markdown: string,
      containerEl: HTMLElement,
      sourcePath: string,
    ): Promise<() => void> {
      const comp = new Component();
      comp.load();
      containerEl.empty();
      await MarkdownRenderer.render(
        app,
        markdown,
        containerEl,
        normalizeRel(normalizePath, sourcePath),
        comp,
      );
      return () => {
        comp.unload();
      };
    },
  };
}
