import {
  basenameOfPath,
  normalizeVaultRelPath,
  resolveAgentOutputDir,
} from "../../../extensions/obsidian-youjula-workbench/src/core/domain.ts";
import {
  AiProviderService,
  DiscussionStore,
  hydrateAndMigrateAiSettings,
  persistAiSecretsAndStrip,
  renderConsoleMarkdownHtml,
  stripSecretsForPersist,
  type HttpTransport,
  type SecretStorePort,
} from "../../../extensions/obsidian-youjula-workbench/src/modules/console/index.ts";
import {
  LinkPreviewService,
  createBuiltinPlatformResolvers,
  createLinkReadableFetcher,
  type HttpFetcher,
} from "../../../extensions/obsidian-youjula-workbench/src/modules/link-preview/index.ts";
import {
  TimelineService,
} from "../../../extensions/obsidian-youjula-workbench/src/modules/timeline/index.ts";

export interface DesktopIndexedFile {
  path: string;
  extension?: string;
  stat: { mtime: number; size: number };
}
import {
  LEGACY_STATE_PATH,
  VaultStore,
  dirnamePosix,
  trashNotesRootDir,
  type VaultPort,
} from "../../../extensions/obsidian-youjula-workbench/src/modules/vault/index.ts";
import {
  commitLiveFileRevert,
  createDetachedElement,
  DEFAULT_SETTINGS,
  emitHostVaultFileChange,
  markLiveFileInternalWrite,
  normalizeSettings,
  uiText,
  type HostLiveBridge,
  type IndexedFolder,
  type YoujulaWorkbenchSettings,
} from "../../../extensions/obsidian-youjula-workbench/src/shared/index.ts";
import type { DesktopApi, WorkspaceDescriptor } from "../shared/ipc-contract.ts";
import { encodeWorkspaceAssetUrl } from "./tauri-desktop-api.ts";

const INDEXED_EXTS = [
  "md",
  "txt",
  "html",
  "htm",
  "svg",
  "csv",
  "json",
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "avif",
  "bmp",
  "mp3",
  "wav",
  "ogg",
  "m4a",
  "mp4",
  "webm",
  "pdf",
];

export const DESKTOP_FILE_DRAG_MIME = "application/x-youjula-relpath";

function extOf(path: string): string {
  const dot = path.lastIndexOf(".");
  const slash = path.lastIndexOf("/");
  return dot > slash ? path.slice(dot + 1).toLowerCase() : "";
}

export class DesktopVaultIndex {
  private readonly byLower = new Map<string, DesktopIndexedFile>();

  seed(entries: Array<{ path: string; ext: string; mtime: number; size: number }>): void {
    this.byLower.clear();
    for (const item of entries) {
      const norm = normalizeVaultRelPath(item.path);
      if (!norm) continue;
      this.byLower.set(norm.toLowerCase(), {
        path: norm,
        extension: item.ext,
        stat: { mtime: item.mtime, size: item.size },
      });
    }
  }

  upsert(rawPath: string, size: number, mtime = Date.now()): DesktopIndexedFile {
    const norm = normalizeVaultRelPath(rawPath);
    const entry: DesktopIndexedFile = {
      path: norm,
      extension: extOf(norm),
      stat: { mtime, size },
    };
    this.byLower.set(norm.toLowerCase(), entry);
    return entry;
  }

  remove(rawPath: string): void {
    const norm = normalizeVaultRelPath(rawPath);
    if (norm) this.byLower.delete(norm.toLowerCase());
  }

  rename(fromRaw: string, toRaw: string): void {
    const normFrom = normalizeVaultRelPath(fromRaw);
    const normTo = normalizeVaultRelPath(toRaw);
    const prev = normFrom ? this.byLower.get(normFrom.toLowerCase()) : undefined;
    if (normFrom) this.byLower.delete(normFrom.toLowerCase());
    if (normTo) {
      this.byLower.set(normTo.toLowerCase(), {
        path: normTo,
        extension: extOf(normTo),
        stat: { mtime: Date.now(), size: prev?.stat.size ?? 0 },
      });
    }
  }

  getFile(rawPath: string): DesktopIndexedFile | null {
    const norm = normalizeVaultRelPath(rawPath);
    if (!norm) return null;
    return this.byLower.get(norm.toLowerCase()) ?? null;
  }

  resolveLinkpath(linkpath: string, sourcePath?: string): DesktopIndexedFile | null {
    const cleaned = normalizeVaultRelPath(linkpath.split("#")[0].split("|")[0]);
    if (!cleaned) return null;
    const direct = this.getFile(cleaned) ?? this.getFile(`${cleaned}.md`);
    if (direct) return direct;
    if (sourcePath) {
      const parent = dirnamePosix(normalizeVaultRelPath(sourcePath));
      if (parent) {
        const relTry = this.getFile(`${parent}/${cleaned}`) ?? this.getFile(`${parent}/${cleaned}.md`);
        if (relTry) return relTry;
      }
    }
    const baseLower = basenameOfPath(cleaned).toLowerCase();
    const mdBaseLower = `${baseLower}.md`;
    for (const file of this.byLower.values()) {
      const nameLower = basenameOfPath(file.path).toLowerCase();
      if (nameLower === baseLower || nameLower === mdBaseLower) {
        return file;
      }
    }
    return null;
  }

  getFolder(rawDir: string): IndexedFolder | null {
    const norm = normalizeVaultRelPath(rawDir);
    if (!norm) return null;
    const prefix = `${norm.toLowerCase()}/`;
    const children: DesktopIndexedFile[] = [];
    for (const file of this.byLower.values()) {
      if (file.path.toLowerCase().startsWith(prefix)) {
        children.push(file);
      }
    }
    return { path: norm, children };
  }
}

export interface DesktopSecretStore extends SecretStorePort {
  flush(): Promise<void>;
}

export function createDesktopSecretStore(
  api: DesktopApi,
  initialSecrets: Record<string, string>,
): DesktopSecretStore {
  const cache = new Map<string, string>(Object.entries(initialSecrets));
  const pendingWrites = new Set<Promise<unknown>>();
  return {
    getSecret(id: string): string | null {
      return cache.get(id) ?? null;
    },
    setSecret(id: string, secret: string): void {
      const trimmed = secret.trim();
      if (trimmed) cache.set(id, trimmed);
      else cache.delete(id);
      const p = api.secretSet(id, trimmed).finally(() => {
        pendingWrites.delete(p);
      });
      pendingWrites.add(p);
    },
    async flush(): Promise<void> {
      if (pendingWrites.size > 0) {
        await Promise.all([...pendingWrites]);
      }
    },
  };
}

export function createDesktopHttpFetcher(api: DesktopApi): HttpFetcher {
  return async (url, opts) => {
    const headers: Record<string, string> = {};
    if (opts.accept) headers.Accept = opts.accept;
    if (opts.userAgent) headers["User-Agent"] = opts.userAgent;
    if (opts.referer) headers.Referer = opts.referer;
    if (opts.cookie) headers.Cookie = opts.cookie;
    const res = await api.httpFetch(url, {
      method: "GET",
      headers,
      timeoutMs: opts.timeoutMs,
      maxBytes: opts.maxBytes,
    });
    return {
      status: res.status,
      url: res.finalUrl,
      headers: res.headers,
      bytes: res.body,
    };
  };
}

export function createDesktopAiTransport(api: DesktopApi): HttpTransport {
  return async (req) => {
    if (req.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const requestId = crypto.randomUUID();
    const unsubChunk = req.onChunk
      ? api.onAiHttpChunk((ev) => {
          if (ev.requestId === requestId) {
            req.onChunk?.(ev.chunkText, { status: ev.status, contentType: ev.contentType });
          }
        })
      : () => {};
    const onAbort = () => {
      void api.aiHttpAbort(requestId);
    };
    req.signal?.addEventListener("abort", onAbort, { once: true });
    try {
      return await api.aiHttpStart(requestId, {
        url: req.url,
        method: req.method,
        headers: req.headers,
        body: req.body,
        timeoutMs: req.timeoutMs,
        stream: Boolean(req.onChunk),
      });
    } finally {
      req.signal?.removeEventListener("abort", onAbort);
      unsubChunk();
    }
  };
}

export interface DesktopWorkspaceSession {
  descriptor: WorkspaceDescriptor;
  port: VaultPort;
  index: DesktopVaultIndex;
  store: VaultStore;
  timeline: TimelineService;
  aiService: AiProviderService;
  discussionStore: DiscussionStore;
  liveBridge: HostLiveBridge;
  initialSettings: YoujulaWorkbenchSettings;
  saveSettings(next: YoujulaWorkbenchSettings): Promise<YoujulaWorkbenchSettings>;
  handleExternalFileChange(kind: "create" | "modify" | "delete", relPath: string): Promise<void>;
  dispose(): void;
}

export async function createDesktopWorkspaceSession(opts: {
  api: DesktopApi;
  descriptor: WorkspaceDescriptor;
  secrets: Record<string, string>;
  getSettings: () => YoujulaWorkbenchSettings;
  getTargetBoardId: () => string | undefined;
  notify: (msg: string) => void;
  onActivateWorkbench: () => Promise<void>;
  onOpenNoteModal: (relPath: string) => Promise<void>;
  onTimelineInvalidated: () => void;
}): Promise<DesktopWorkspaceSession> {
  const { api, descriptor } = opts;
  const wsToken = descriptor.sessionToken;
  let disposed = false;
  const assertAlive = () => {
    if (disposed) throw new Error("Workspace session is already closed.");
  };
  const index = new DesktopVaultIndex();
  const pluginDataDir = `${descriptor.configDir}/plugins/youjula-workbench`;
  const dataJsonPath = `${pluginDataDir}/data.json`;
  const statePath = `${pluginDataDir}/state.json`;
  const discussionsDir = `${pluginDataDir}/discussions`;
  const secretStore = createDesktopSecretStore(api, opts.secrets);

  const port: VaultPort = {
    get configDir() {
      return descriptor.configDir;
    },
    exists: (path) => api.fsExists(path, wsToken),
    mkdir: async (path) => {
      assertAlive();
      await api.fsMkdir(path, wsToken);
    },
    readText: (path) => api.fsReadText(path, wsToken),
    writeText: async (path, content) => {
      assertAlive();
      await api.fsWriteText(path, content, wsToken);
      if (!path.startsWith(".")) {
        index.upsert(path, new TextEncoder().encode(content).byteLength);
      }
    },
    readBinary: (path) => api.fsReadBinary(path, wsToken),
    writeBinary: async (path, data) => {
      assertAlive();
      await api.fsWriteBinary(path, data, wsToken);
      if (!path.startsWith(".")) {
        index.upsert(path, data.byteLength);
      }
    },
    remove: async (path) => {
      assertAlive();
      await api.fsRemove(path, wsToken);
      index.remove(path);
    },
    trash: async (path) => {
      assertAlive();
      await api.fsTrash(path, wsToken);
      index.remove(path);
    },
    rename: async (from, to) => {
      assertAlive();
      await api.fsRename(from, to, wsToken);
      index.rename(from, to);
    },
    list: (dir) => api.fsList(dir, wsToken),
    rmdir: async (dir) => {
      assertAlive();
      await api.fsRmdir(dir, wsToken);
    },
  };

  let rawSavedSettings: Partial<YoujulaWorkbenchSettings> | null = null;
  if (await port.exists(dataJsonPath)) {
    try {
      rawSavedSettings = JSON.parse(await port.readText(dataJsonPath)) as Partial<YoujulaWorkbenchSettings>;
    } catch {
      rawSavedSettings = null;
    }
  }
  const normalizedBase = normalizeSettings(rawSavedSettings ?? DEFAULT_SETTINGS);
  const migratedAi = hydrateAndMigrateAiSettings(normalizedBase.ai, secretStore);
  let currentSettings: YoujulaWorkbenchSettings = {
    ...normalizedBase,
    ai: migratedAi.settings,
  };
  if (migratedAi.migratedPlaintext || !(await port.exists(dataJsonPath))) {
    await port.writeText(
      dataJsonPath,
      JSON.stringify({ ...currentSettings, ai: stripSecretsForPersist(currentSettings.ai) }, null, 2) + "\n",
    );
  }

  const allFiles = await api.fsListRecursive(INDEXED_EXTS, undefined, wsToken);
  index.seed(allFiles);

  const store = new VaultStore(port, {
    statePath,
    legacyStatePath: LEGACY_STATE_PATH,
    notesRootDir: currentSettings.notesRootDir,
    attachmentsDir: currentSettings.attachmentsDir,
  });

  const httpFetcher = createDesktopHttpFetcher(api);
  const ipcHostCheck = async (hostname: string, checkOpts?: { signal?: AbortSignal; timeoutMs?: number }) => {
    if (checkOpts?.signal?.aborted) throw Error("Aborted");
    await api.assertPublicHost(hostname, checkOpts?.timeoutMs);
  };
  const previewService = new LinkPreviewService({
    fetcher: httpFetcher,
    hostCheck: ipcHostCheck,
    store,
    platforms: createBuiltinPlatformResolvers(),
    timeoutMs: 30000,
    maxConcurrent: 6,
    maxQueueSize: 32,
  });
  store.setLinkPreviewResolver((url, previewOpts) => previewService.preview(url, previewOpts));
  store.setLinkReadableResolver(
    createLinkReadableFetcher({ fetcher: httpFetcher, hostCheck: ipcHostCheck }),
  );

  const aiService = new AiProviderService({
    httpTransport: createDesktopAiTransport(api),
  });
  const discussionStore = new DiscussionStore(port, discussionsDir);

  const openVaultFile = async (rawPath: string) => {
    const norm = normalizeVaultRelPath(rawPath);
    if (!norm) return;
    const resolved = index.resolveLinkpath(norm) ?? (await port.exists(norm) ? { path: norm } : null);
    const target = resolved?.path ?? norm;
    if (/\.(md|txt|csv|json)$/i.test(target)) {
      await opts.onOpenNoteModal(target);
      return;
    }
    await api.openInDefaultApp(target);
  };

  const timeline = new TimelineService({
    store,
    getSettings: opts.getSettings,
    getTargetBoardId: opts.getTargetBoardId,
    notify: opts.notify,
    onActivateWorkbench: opts.onActivateWorkbench,
    onRefreshWorkbench: async () => {},
    app: {
      vault: {
        adapter: port,
        getFolderByPath: (dir) => index.getFolder(dir),
        getAbstractFileByPath: (path) => index.getFile(path),
        createFolder: (dir) => port.mkdir(dir),
        create: async (path, text) => {
          await port.writeText(path, text);
          return index.getFile(path) ?? index.upsert(path, new TextEncoder().encode(text).byteLength);
        },
        cachedRead: (file) => port.readText(file.path),
        read: (file) => port.readText(file.path),
        modify: async (file, text) => {
          await port.writeText(file.path, text);
        },
        getResourcePath: (file) => encodeWorkspaceAssetUrl(file.path, file.stat.mtime),
      },
      metadataCache: {
        getFirstLinkpathDest: (linkpath, sourcePath) => index.resolveLinkpath(linkpath, sourcePath),
      },
      workspace: {
        getLeaf: () => ({
          openFile: (file) => openVaultFile(file.path),
        }),
      },
    },
  });

  store.setPathInvalidator((path) => {
    timeline.invalidatePath(path);
    opts.onTimelineInvalidated();
  });

  const vaultScope = `desktop:${descriptor.path.toLowerCase()}`;
  const liveBridge: HostLiveBridge = {
    readVaultText: async (raw) => {
      const norm = normalizeVaultRelPath(raw);
      if (!norm || !(await port.exists(norm))) return null;
      return await port.readText(norm);
    },
    readVaultBinary: async (raw) => {
      const norm = normalizeVaultRelPath(raw);
      if (!norm || !(await port.exists(norm))) return null;
      return await port.readBinary(norm);
    },
    statVaultFile: async (raw) => {
      const norm = normalizeVaultRelPath(raw);
      if (!norm) return null;
      const st = await api.fsStat(norm);
      return st?.type === "file" ? { mtime: st.mtime, size: st.size } : null;
    },
    writeVaultText: async (raw, content, writeOpts) => {
      const norm = normalizeVaultRelPath(raw);
      if (!norm) throw Error(uiText("无效的文件路径"));
      const existed = await port.exists(norm);
      if (writeOpts?.expectedContent !== undefined && existed) {
        const disk = await port.readText(norm);
        if (disk !== writeOpts.expectedContent) {
          throw Error(uiText("原文件刚被外部更新，为防覆盖已暂停自动写入；请先复制你的改动再取消重开"));
        }
      }
      markLiveFileInternalWrite(vaultScope, norm, content);
      await port.writeText(norm, content);
      commitLiveFileRevert(vaultScope, norm, content);
      timeline.invalidatePath(norm);
      opts.onTimelineInvalidated();
      if (store.hasTrackedSourcePath(norm)) {
        await store.syncExternalMarkdownModify(norm, content);
      }
      emitHostVaultFileChange({ kind: existed ? "modify" : "create", path: norm });
    },
    openVaultFile,
    openLinkText: async (linktext, sourcePath) => {
      const hit = index.resolveLinkpath(linktext, sourcePath);
      if (hit) {
        await openVaultFile(hit.path);
        return;
      }
      await openVaultFile(linktext);
    },
    listVaultFiles: async (extensions, scope) => {
      const curSettings = opts.getSettings();
      const hiddenRoots = [
        curSettings.notesRootDir,
        curSettings.attachmentsDir,
        trashNotesRootDir(curSettings.notesRootDir),
      ].map((d) => normalizeVaultRelPath(d).toLowerCase());
      const listed = await api.fsListRecursive(extensions, scope, wsToken);
      return listed
        .filter((entry) => {
          const lower = entry.path.toLowerCase();
          if (hiddenRoots.some((root) => root && (lower === root || lower.startsWith(`${root}/`)))) {
            return false;
          }
          return !store.hasTrackedSourcePath(entry.path);
        })
        .map(({ path, ext, name, mtime }) => ({ path, ext, name, mtime }));
    },
    getVaultBasePath: () => descriptor.path,
    getAgentOutputDir: () => resolveAgentOutputDir(opts.getSettings().notesRootDir),
    getSourceNotePath: (id) => store.getSourceNotePath(id),
    getAttachmentRelPath: (id) => store.getAttachmentRelPath(id),
    getTrackedSourceIdByPath: (path) => store.getSourceIdByPath(path),
    hasVaultDragPayload: (dt) => {
      if (!dt) return false;
      const types = Array.from(dt.types ?? []);
      return types.includes(DESKTOP_FILE_DRAG_MIME);
    },
    resolveDroppedVaultFiles: async (dt) => {
      if (!dt) return [];
      const raw = dt.getData(DESKTOP_FILE_DRAG_MIME);
      if (!raw) return [];
      const lines = raw
        .split("\n")
        .map((s) => normalizeVaultRelPath(s.trim()))
        .filter(Boolean);
      const out = [];
      for (const rel of lines) {
        const st = await api.fsStat(rel, wsToken);
        if (!st || st.type !== "file") continue;
        out.push({
          path: rel,
          ext: extOf(rel),
          trackedSourceId: store.getSourceIdByPath(rel),
          size: st.size,
        });
      }
      return out;
    },
    renderMarkdown: async (md, container) => {
      const doc = container.ownerDocument;
      const wrapper = createDetachedElement(doc, "div");
      wrapper.className = "yj-cn-md yj-desktop-rendered-md";
      const parser = new doc.defaultView!.DOMParser();
      const parsed = parser.parseFromString(renderConsoleMarkdownHtml(md), "text/html");
      while (parsed.body.firstChild) {
        wrapper.appendChild(doc.adoptNode(parsed.body.firstChild));
      }
      container.replaceChildren(wrapper);
      return () => wrapper.remove();
    },
  };

  const saveSettings = async (next: YoujulaWorkbenchSettings): Promise<YoujulaWorkbenchSettings> => {
    const normalized = normalizeSettings(next);
    let baseAi = currentSettings.ai;
    if (
      normalized.ai.activeOpenAiPreset &&
      normalized.ai.activeOpenAiPreset !== baseAi.activeOpenAiPreset
    ) {
      const switched = persistAiSecretsAndStrip(
        baseAi,
        {
          ...baseAi,
          provider: normalized.ai.provider,
          activeOpenAiPreset: normalized.ai.activeOpenAiPreset,
        },
        secretStore,
      );
      baseAi = switched.hydrated;
    }
    const persistedAi = persistAiSecretsAndStrip(
      baseAi,
      {
        ...normalized.ai,
        openaiProfiles: baseAi.openaiProfiles ?? normalized.ai.openaiProfiles,
      },
      secretStore,
    );
    await secretStore.flush();
    const runtimeNext: YoujulaWorkbenchSettings = {
      ...normalized,
      ai: persistedAi.hydrated,
    };
    currentSettings = runtimeNext;
    store.notesRootDir = runtimeNext.notesRootDir;
    store.attachmentsDir = runtimeNext.attachmentsDir;
    await port.writeText(
      dataJsonPath,
      JSON.stringify({ ...runtimeNext, ai: persistedAi.persisted }, null, 2) + "\n",
    );
    return runtimeNext;
  };

  const handleExternalFileChange = async (
    kind: "create" | "modify" | "delete",
    relPath: string,
  ): Promise<void> => {
    if (disposed) return;
    const norm = normalizeVaultRelPath(relPath);
    if (!norm) return;
    if (kind === "delete") {
      index.remove(norm);
      timeline.invalidatePath(norm);
      opts.onTimelineInvalidated();
      emitHostVaultFileChange({ kind: "delete", path: norm });
      return;
    }
    const st = await api.fsStat(norm, wsToken);
    if (!st || st.type !== "file") return;
    index.upsert(norm, st.size, st.mtime);
    if (/\.md$/i.test(norm) && store.hasTrackedSourcePath(norm)) {
      try {
        const text = await port.readText(norm);
        await store.syncExternalMarkdownModify(norm, text);
      } catch {
        // Ignore transient external write lock.
      }
    }
    timeline.invalidatePath(norm);
    opts.onTimelineInvalidated();
    emitHostVaultFileChange({ kind, path: norm });
  };

  return {
    descriptor,
    port,
    index,
    store,
    timeline,
    aiService,
    discussionStore,
    liveBridge,
    initialSettings: currentSettings,
    saveSettings,
    handleExternalFileChange,
    dispose: () => {
      disposed = true;
      store.dispose();
    },
  };
}
