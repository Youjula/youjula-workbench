import {
  basenameOfPath,
  detectLiveFrameFormat,
  getBoardBreadcrumbTitles,
  parseLiveFrameConfig,
  serializeLiveFrameConfig,
  singleLink,
  unavailableLinkPreview,
  type LinkMetadata,
  type Result,
  type Snapshot,
  type Source,
  type Version,
} from "../../core/domain.ts";
import { emptyPersisted, loadPersistedState } from "./board-migration.ts";
import { resolveViewStatePath } from "./view-state.ts";
import { cleanupEmptyDirectory } from "./board-delete.ts";
import { executeVaultCommand } from "./command-executor.ts";
import { findReusableVaultLinkPreview } from "./link-cache.ts";
import {
  LinkReadableSnapshotManager,
  type LinkReadableResolver,
} from "./link-readable-cache.ts";
import {
  extractEditableSourceFromMarkdown,
  syncSourceMarkdown,
} from "./markdown-codec.ts";
import { VaultPersistence, type VaultStoragePaths } from "./state-persistence.ts";
import { rollbackDiskMoves } from "./subboard-commands.ts";
import { emptyTrashEntries, restoreTrashedPlacement } from "./trash-store.ts";
import {
  cloneClean,
  decodeBase64,
  dirnamePosix,
  getEntity,
  normalizeRelPath,
  parseRequestJson,
  setEntity,
  type AttachmentMeta,
  type DiskMoveRecord,
  type LinkPreviewResolver,
  type PersistedState,
  type TrashEmptyResult,
  type TrashedPlacement,
  type VaultPort,
  type VaultStoreOptions,
} from "./vault-types.ts";

export {
  type LinkPreviewResolver,
  type TrashEmptyResult,
  type TrashedPlacement,
  type VaultPort,
  type VaultStoreOptions,
} from "./vault-types.ts";
export type { LinkReadableResolver } from "./link-readable-cache.ts";

/**
 * Vault-backed persistence & command engine implementing the workbench `/api/*` contract.
 * Keeps `state.json` private for revisions/undo/layouts while syncing readable
 * `.md` notes into per-board folders and local binary attachments.
 */
export class VaultStore {
  readonly baseDir: string;
  readonly statePath: string;
  readonly viewStatePath: string;
  readonly legacyStatePath?: string;
  notesRootDir: string;
  attachmentsDir: string;
  readonly token = crypto.randomUUID();

  private data: PersistedState = emptyPersisted();
  private loaded = false;
  private loadPromise: Promise<void> | null = null;
  private sourcePathToId = new Map<string, string>();
  private linkPreviewResolver?: LinkPreviewResolver;
  private pathInvalidator?: (path: string) => void;
  private internalRenames = new Set<string>();
  private internalWrites = new Map<string, { at: number; content: string }>();
  private ephemeralCommandCache = new Map<string, { fingerprint: string; result: Result }>();
  private inFlightBaseSnapshot: Snapshot | null = null;
  private commandQueue: Promise<unknown> = Promise.resolve();
  private mutationListeners = new Set<(info: { actionType: string; boardId?: string; sourceId?: string; prevText?: string; revision?: number; commandId?: string }) => void>();
  private readonly persistence: VaultPersistence;
  private readonly readableSnapshots: LinkReadableSnapshotManager;

  constructor(private readonly port: VaultPort, options?: string | VaultStoreOptions, linkPreviewResolver?: LinkPreviewResolver) {
    this.persistence = new VaultPersistence(port);
    this.readableSnapshots = new LinkReadableSnapshotManager(port, () => this.statePath);
    if (typeof options === "string" || options === undefined) {
      const baseDir = normalizeRelPath(options ?? "Youjula Workbench");
      this.baseDir = baseDir;
      this.statePath = `${baseDir}/state.json`;
      this.viewStatePath = resolveViewStatePath(this.statePath);
      this.notesRootDir = `${baseDir}/画板`;
      this.attachmentsDir = `${baseDir}/attachments`;
      this.linkPreviewResolver = linkPreviewResolver;
    } else {
      const rootDir = normalizeRelPath(options.notesRootDir ?? "Youjula Workbench/画板");
      this.baseDir = dirnamePosix(rootDir) || rootDir;
      this.statePath = normalizeRelPath(options.statePath ?? `${this.baseDir}/state.json`);
      this.viewStatePath = resolveViewStatePath(this.statePath, options.viewStatePath);
      this.legacyStatePath = options.legacyStatePath ? normalizeRelPath(options.legacyStatePath) : undefined;
      this.notesRootDir = rootDir;
      this.attachmentsDir = normalizeRelPath(options.attachmentsDir ?? `${this.baseDir}/attachments`);
      this.linkPreviewResolver = options.linkPreviewResolver ?? linkPreviewResolver;
    }
  }

  private storagePaths(): VaultStoragePaths {
    return { statePath: this.statePath, viewStatePath: this.viewStatePath, notesRootDir: this.notesRootDir, attachmentsDir: this.attachmentsDir };
  }

  private rebuildSourcePathIndex(): void {
    this.sourcePathToId.clear();
    for (const [sourceId, relPath] of Object.entries(this.data.sourceNotePaths)) {
      if (!relPath) continue;
      this.sourcePathToId.set(normalizeRelPath(relPath).toLowerCase(), sourceId);
    }
  }

  private saveState(): Promise<void> {
    return this.persistence.saveState(this.data, this.storagePaths());
  }

  hasBoards(): boolean {
    return this.data.snapshot.boards.length > 0;
  }

  hasBoard(boardId: string): boolean {
    return this.data.snapshot.boards.some((b) => b.id === boardId);
  }

  getViewRevision(viewId: string): number {
    return this.data.snapshot.views.find((v) => v.id === viewId)?.revision ?? 0;
  }

  hasTrackedSourcePath(relPath: string): boolean {
    const key = normalizeRelPath(relPath).toLowerCase();
    return key.length > 0 && this.sourcePathToId.has(key);
  }

  getSourceIdByPath(relPath: string): string | null {
    const key = normalizeRelPath(relPath).toLowerCase();
    return key.length > 0 ? (this.sourcePathToId.get(key) ?? null) : null;
  }

  isLiveFrameSource(sourceId: string): boolean {
    return getEntity<Source>(this.data, "sources", sourceId)?.kind === "live-frame";
  }

  setLinkPreviewResolver(resolver: LinkPreviewResolver): void { this.linkPreviewResolver = resolver; }
  setLinkReadableResolver(resolver: LinkReadableResolver | undefined): void { this.readableSnapshots.setResolver(resolver); }
  setPathInvalidator(invalidator: (path: string) => void): void { this.pathInvalidator = invalidator; }
  dispose(): void { this.readableSnapshots.dispose(); }

  subscribeMutation(fn: (info: { actionType: string; boardId?: string; sourceId?: string; prevText?: string; revision?: number; commandId?: string }) => void): () => void {
    this.mutationListeners.add(fn);
    return () => { this.mutationListeners.delete(fn); };
  }

  private emitMutation(info: {
    actionType: string;
    boardId?: string;
    sourceId?: string;
    prevText?: string;
    revision?: number;
    commandId?: string;
  }): void {
    this.inFlightBaseSnapshot = null;
    for (const fn of [...this.mutationListeners]) {
      try {
        fn(info);
      } catch { console.warn("Youjula Workbench: a vault change listener failed", info.actionType); }
    }
  }

  private enqueueStoreMutation<T>(fn: () => Promise<T>, isolateSnapshot = false): Promise<T> {
    const step = async () => {
      if (!isolateSnapshot) return fn();
      await this.ensureLoaded();
      this.inFlightBaseSnapshot = structuredClone(this.data.snapshot);
      try { return await fn(); } finally { this.inFlightBaseSnapshot = null; }
    };
    const run = this.commandQueue.then(step, step);
    this.commandQueue = run.catch(() => {});
    return run;
  }

  async listTrash(): Promise<TrashedPlacement[]> {
    await this.ensureLoaded();
    return cloneClean(this.data.trashedPlacements ?? []);
  }

  async restoreTrash(
    trashId: string,
    fallbackBoardId?: string,
  ): Promise<{
    boardId: string;
    placementId: string;
    boardRevision: number;
    invalidatedCommandIds: string[];
  }> {
    return this.enqueueStoreMutation(async () => {
      const restored = restoreTrashedPlacement(this.data, trashId, fallbackBoardId);
      if (restored.sourceId && this.data.sourceCustomDirs?.[restored.sourceId] === undefined) {
        await this.syncSourceNote(restored.sourceId);
      }
      await this.saveState();
      this.emitMutation({ actionType: "trash.restore", boardId: restored.boardId });
      return { boardId: restored.boardId, placementId: restored.placementId, boardRevision: restored.boardRevision, invalidatedCommandIds: restored.invalidatedCommandIds };
    }, true);
  }

  async emptyTrash(options?: {
    trashOrphanNotes?: boolean;
    deleteSubBoards?: boolean;
  }): Promise<TrashEmptyResult> {
    return this.enqueueStoreMutation(async () => {
      const keptSourceIds = [
        ...new Set(
          (this.data.trashedPlacements ?? [])
            .filter((item) => !item.placement.frame && item.placement.sourceId)
            .map((item) => item.placement.sourceId),
        ),
      ];
      const res = await emptyTrashEntries(this.data, this.port, {
        trashOrphanNotes: options?.trashOrphanNotes === true,
        deleteSubBoards: options?.deleteSubBoards === true,
        notesRootDir: this.notesRootDir,
        onInvalidatePath: this.pathInvalidator,
        syncSourceMarkdown: (sid) => this.syncSourceNote(sid),
      });
      if (options?.trashOrphanNotes !== true) {
        for (const sid of keptSourceIds) {
          if (
            getEntity<Source>(this.data, "sources", sid) &&
            this.data.sourceCustomDirs?.[sid] === undefined
          ) {
            await this.syncSourceNote(sid);
          }
        }
      }
      this.rebuildSourcePathIndex();
      await this.saveState();
      if ((res.deletedBoardIds?.length ?? 0) > 0) {
        await this.persistence.saveViewState(this.data.snapshot.views, this.storagePaths());
      }
      if (
        res.clearedCount > 0 ||
        res.trashedVaultFiles > 0 ||
        (res.purgedCommandIds?.length ?? 0) > 0 ||
        (res.deletedBoardIds?.length ?? 0) > 0
      ) {
        this.emitMutation({ actionType: "trash.empty" });
      }
      return res;
    }, true);
  }

  updateDirectories(notesRootDir: string, attachmentsDir: string): void {
    this.notesRootDir = normalizeRelPath(notesRootDir);
    this.attachmentsDir = normalizeRelPath(attachmentsDir);
    this.persistence.clearPreviewByteCache();
    this.persistence.clearEnsuredDirs();
  }

  getSourceNotePath(sourceId: string): string | null {
    const tracked = this.data.sourceNotePaths[sourceId];
    if (tracked) return tracked;
    const source = getEntity<Source>(this.data, "sources", sourceId);
    if (source?.kind === "live-frame") {
      const version = getEntity<Version>(this.data, "versions", source.versionId);
      const cfg = version ? parseLiveFrameConfig(version.text) : null;
      return cfg?.path ?? null;
    }
    return null;
  }

  async ensureLoaded(): Promise<void> {
    if (this.loaded) return;
    await this.load();
  }

  getAllSourceNotePaths(): Record<string, string> {
    return { ...this.data.sourceNotePaths };
  }

  getSourceBoardTitle(sourceId: string): string | undefined {
    const boardId = this.data.sourceBoardIds?.[sourceId];
    if (!boardId) return undefined;
    const crumbs = getBoardBreadcrumbTitles(this.data.snapshot.boards, boardId);
    return crumbs.length ? crumbs.join(" / ") : undefined;
  }

  async ensureSourceNote(sourceId: string): Promise<string | null> {
    await this.ensureLoaded();
    const existing = this.data.sourceNotePaths[sourceId];
    if (existing && (await this.port.exists(existing))) {
      return existing;
    }
    const source = getEntity<Source>(this.data, "sources", sourceId);
    if (!source) return null;
    if (source.kind === "live-frame") {
      return this.getSourceNotePath(sourceId);
    }
    await this.syncSourceNote(sourceId);
    await this.saveState();
    return this.data.sourceNotePaths[sourceId] ?? null;
  }

  async handleExternalRename(oldPath: string, newPath: string): Promise<boolean> {
    const normOld = normalizeRelPath(oldPath);
    const normNew = normalizeRelPath(newPath);
    const key = `${normOld}\0${normNew}`;
    if (this.internalRenames.delete(key)) {
      return false;
    }
    return this.enqueueStoreMutation(async () => {
      await this.ensureLoaded();
      const oldLower = normOld.toLowerCase();
      let changedTracked = false;
      const sourceId = this.sourcePathToId.get(oldLower);
      if (sourceId) {
        this.sourcePathToId.delete(oldLower);
        this.sourcePathToId.set(normNew.toLowerCase(), sourceId);
        this.data.sourceNotePaths[sourceId] = normNew;
        this.data.sourceCustomDirs ??= {};
        this.data.sourceCustomDirs[sourceId] = dirnamePosix(normNew);
        changedTracked = true;
      }

      const updatedLiveFrameIds: string[] = [];
      const oldBase = basenameOfPath(normOld);
      const newBase = basenameOfPath(normNew);
      for (const s of this.data.snapshot.sources) {
        if (s.kind !== "live-frame") continue;
        const ver = getEntity<Version>(this.data, "versions", s.versionId);
        const cfg = ver ? parseLiveFrameConfig(ver.text) : null;
        if (!cfg || cfg.path.toLowerCase() !== oldLower) continue;
        const nextVersionId = crypto.randomUUID();
        const nextTitle = ver!.title === oldBase ? newBase : ver!.title;
        setEntity(this.data, "versions", nextVersionId, {
          ...ver!,
          id: nextVersionId,
          title: nextTitle,
          text: serializeLiveFrameConfig({
            path: normNew,
            format: detectLiveFrameFormat(normNew),
            placeholder: cfg.placeholder,
            view: detectLiveFrameFormat(normNew) === "md" ? cfg.view : undefined,
          }),
        });
        setEntity(this.data, "sources", s.id, {
          ...s,
          revision: s.revision + 1,
          versionId: nextVersionId,
        });
        updatedLiveFrameIds.push(s.id);
      }

      if (!changedTracked && updatedLiveFrameIds.length === 0) return false;
      await this.saveState();
      for (const sid of updatedLiveFrameIds) {
        this.emitMutation({
          actionType: "source.external-sync",
          boardId: this.data.sourceBoardIds?.[sid],
          sourceId: sid,
        });
      }
      return true;
    }, true);
  }

  /**
   * Sync an external disk edit of a tracked Markdown note (`checklist` or `note`) back
   * into the authoritative store state while suppressing self-write echoes and keeping
   * the prior Version entity so users can undo/revert cleanly.
   */
  async syncExternalMarkdownModify(
    relPath: string,
    rawText?: string,
  ): Promise<boolean> {
    const norm = normalizeRelPath(relPath);
    if (!norm) return false;
    const lower = norm.toLowerCase();

    return this.enqueueStoreMutation(async () => {
      const effectiveRaw =
        typeof rawText === "string"
          ? rawText
          : (await this.port.exists(norm))
            ? await this.port.readText(norm)
            : null;
      if (effectiveRaw === null) return false;

      const recentWrite = this.internalWrites.get(lower);
      if (recentWrite) {
        if (Date.now() - recentWrite.at >= 5000) {
          this.internalWrites.delete(lower);
        } else if (
          recentWrite.content.replace(/\r\n/g, "\n") ===
          effectiveRaw.replace(/\r\n/g, "\n")
        ) {
          this.internalWrites.delete(lower);
          return false;
        } else {
          this.internalWrites.delete(lower);
        }
      }

      await this.ensureLoaded();
      const sourceId = this.sourcePathToId.get(lower);
      if (!sourceId) return false;
      const source = getEntity<Source>(this.data, "sources", sourceId);
      if (!source || (source.kind !== "checklist" && source.kind !== "note")) {
        return false;
      }
      const version = getEntity<Version>(this.data, "versions", source.versionId);
      if (!version) return false;

      const parsed = extractEditableSourceFromMarkdown(effectiveRaw, source.kind);
      const nextText = parsed.text;
      const prevText = version.text.replace(/\r\n/g, "\n").replace(/\n+$/, "");
      const nextTitle = parsed.title?.trim() ? parsed.title.trim() : version.title;
      if (nextText === prevText && nextTitle === version.title) {
        return false;
      }

      const versionId = crypto.randomUUID();
      setEntity(this.data, "versions", versionId, {
        ...cloneClean(version),
        id: versionId,
        title: nextTitle,
        text: nextText,
      });
      const nextRevision = source.revision + 1;
      setEntity(this.data, "sources", sourceId, {
        ...cloneClean(source),
        revision: nextRevision,
        versionId,
      });
      await this.saveState();
      this.emitMutation({
        actionType: "source.external-sync",
        boardId: this.data.sourceBoardIds?.[sourceId],
        sourceId,
        prevText: version.text,
        revision: nextRevision,
      });
      return true;
    }, true);
  }

  get workspaceId(): string {
    return this.data.workspaceId;
  }

  snapshot(): Snapshot {
    return structuredClone(this.inFlightBaseSnapshot ?? this.data.snapshot);
  }

  async ensureDirs(): Promise<void> {
    await this.persistence.ensureDirs(this.storagePaths());
  }

  private async performLoad(): Promise<void> {
    await loadPersistedState({
      port: this.port,
      statePath: this.statePath,
      viewStatePath: this.viewStatePath,
      legacyStatePath: this.legacyStatePath,
      ensureDirs: () => this.ensureDirs(),
      setData: (next) => {
        this.data = next;
        this.rebuildSourcePathIndex();
      },
      saveState: () => this.saveState(),
      saveViewState: () =>
        this.persistence.saveViewState(this.data.snapshot.views, this.storagePaths()),
      resetWriteCaches: () => this.persistence.resetWriteCaches(),
      onInvalidatePath: this.pathInvalidator,
    });
    this.loaded = true;
  }

  async load(): Promise<void> {
    if (this.loadPromise) {
      return this.loadPromise;
    }
    const run = this.performLoad().finally(() => {
      if (this.loadPromise === run) {
        this.loadPromise = null;
      }
    });
    this.loadPromise = run;
    return run;
  }

  async reload(): Promise<void> {
    return this.enqueueStoreMutation(async () => {
      if (this.loadPromise) {
        await this.loadPromise.catch(() => {});
      }
      await this.flushPendingSave();
      this.persistence.clearPreviewByteCache();
      this.persistence.clearEnsuredDirs();
      this.loaded = false;
      await this.load();
    });
  }

  async flushPendingSave(): Promise<void> {
    await this.persistence.flushPendingSave(
      () => this.data,
      () => this.storagePaths(),
    );
  }

  async putPreviewImage(bytes: Uint8Array, name: string): Promise<AttachmentMeta> {
    return this.persistence.putPreviewImage(bytes, name, (b, n) =>
      this.putAttachment(b, n),
    );
  }

  async putAttachment(bytes: Uint8Array, name: string): Promise<AttachmentMeta> {
    return this.enqueueStoreMutation(async () => {
      await this.ensureLoaded();
      return this.persistence.putAttachment(bytes, name, this.data, this.storagePaths());
    });
  }

  async readAttachment(id: string): Promise<{ bytes: Uint8Array; meta: AttachmentMeta }> {
    await this.ensureLoaded();
    return this.persistence.readAttachment(id, this.data, this.attachmentsDir);
  }
  getAttachmentRelPath(id: string): string | null { const m = this.data.attachments[id]; return m ? `${this.attachmentsDir}/${m.id}.${m.ext}` : null; }

  listAttachments(): { id: string; name: string; size: number; mime?: string }[] {
    return this.persistence.listAttachments(this.data);
  }

  commandStatus(id: string): Result | null {
    return this.data.ledger[id]?.result ?? this.ephemeralCommandCache.get(id)?.result ?? null;
  }

  private async syncSourceNote(
    sourceId: string,
    onDiskMove?: (move: DiskMoveRecord) => void,
  ): Promise<void> {
    try {
      await syncSourceMarkdown(
        {
          port: this.port,
          data: this.data,
          notesRootDir: this.notesRootDir,
          attachmentsDir: this.attachmentsDir,
          internalRenames: this.internalRenames,
          ensureDir: (dir) => this.persistence.ensureDir(dir),
          sourcePathToId: this.sourcePathToId,
          onInvalidatePath: this.pathInvalidator,
          onDiskMove,
          onInternalWrite: (writtenPath, content) => {
            const key = normalizeRelPath(writtenPath).toLowerCase();
            if (key) this.internalWrites.set(key, { at: Date.now(), content });
          },
        },
        sourceId,
      );
    } catch (err) {
      this.persistence.clearEnsuredDirs();
      throw err;
    }
  }

  async execute(raw: unknown): Promise<Result> {
    const cmdObj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : null;
    const rawAction = cmdObj?.action && typeof cmdObj.action === "object" ? (cmdObj.action as Record<string, unknown>) : null;
    const isViewSet = rawAction?.type === "view.set";
    return this.enqueueStoreMutation(async () => {
      if (isViewSet) await this.ensureLoaded();
      const cmdId = typeof cmdObj?.commandId === "string" ? cmdObj.commandId : "";
      const wasAlreadyCached = cmdId ? Boolean(this.data.ledger[cmdId] || this.ephemeralCommandCache.has(cmdId)) : false;

      let res: Result;
      try {
      res = await executeVaultCommand(
        {
          data: this.data,
          notesRootDir: this.notesRootDir,
          ephemeralCommandCache: this.ephemeralCommandCache,
          scheduleLayoutSave: () => this.persistence.scheduleLayoutSave(() => this.data, () => this.storagePaths()),
          scheduleViewSave: () => this.persistence.scheduleViewSave(() => this.data.snapshot.views, () => this.storagePaths()),
          saveViewState: () => this.persistence.saveViewState(this.data.snapshot.views, this.storagePaths()),
          syncSourceMarkdown: (sourceId, onDiskMove) => this.syncSourceNote(sourceId, onDiskMove),
          rollbackDiskMoves: (moves) => rollbackDiskMoves(this.port, this.internalRenames, moves),
          trashNoteFile: async (notePath) => {
            if (await this.port.exists(notePath)) {
              await (this.port.trash ? this.port.trash(notePath) : this.port.remove(notePath));
              this.pathInvalidator?.(notePath);
            }
          },
          cleanupEmptyDir: (dir) => cleanupEmptyDirectory(this.port, dir),
          saveState: () => this.saveState(),
        },
        raw,
      );
      } catch (err) { this.rebuildSourcePathIndex(); throw err; }

      if (res.status === "rejected") {
        this.rebuildSourcePathIndex();
      } else if (res.status === "committed" && !wasAlreadyCached && !(cmdId && this.ephemeralCommandCache.has(cmdId))) {
        const actionType = typeof rawAction?.type === "string" ? rawAction.type : "";
        if (actionType && actionType !== "view.set") {
          let boardId: string | undefined;
          if (typeof rawAction?.boardId === "string") boardId = rawAction.boardId;
          else if (typeof rawAction?.parentBoardId === "string") boardId = rawAction.parentBoardId;
          else if ((actionType === "board.create" || actionType === "board.rename" || actionType === "board.update") && typeof rawAction?.id === "string") {
            boardId = rawAction.id;
          } else if (actionType === "answer.excerpt" && rawAction?.placement && typeof rawAction.placement === "object" && typeof (rawAction.placement as Record<string, unknown>).boardId === "string") {
            boardId = (rawAction.placement as Record<string, unknown>).boardId as string;
          } else if (actionType === "source.create" || actionType === "source.update") {
            const lt = rawAction?.linkTarget as { boardId?: unknown } | undefined;
            boardId = typeof lt?.boardId === "string" ? lt.boardId : typeof rawAction?.id === "string" ? this.data.sourceBoardIds?.[rawAction.id] : undefined;
          } else {
            const revBoardKey = Object.keys(res.revisions).find((k) => k.startsWith("board:"));
            if (revBoardKey) boardId = revBoardKey.slice("board:".length);
          }
          this.emitMutation({ actionType, ...(boardId ? { boardId } : {}), ...(cmdId ? { commandId: cmdId } : {}) });
        }
      }
      return res;
    }, !isViewSet);
  }

  /** Direct in-process session payload matching `GET /api/session`. */
  async getSessionInfo(): Promise<{
    token: string;
    instanceId: string;
    workspaceId: string;
    dataDir: string;
    pid: number;
  }> {
    await this.ensureLoaded();
    return {
      token: this.token,
      instanceId: "obsidian-vault",
      workspaceId: this.data.workspaceId,
      dataDir: this.baseDir,
      pid: 0,
    };
  }

  /** Direct in-process command lookup matching `GET /api/commands/:id`. */
  async getCommandResult(id: string): Promise<Result | null> {
    await this.ensureLoaded();
    const res = this.commandStatus(id);
    return res ? cloneClean(res) : null;
  }

  /** Direct in-process command execution matching `POST /api/commands` without JSON round-trips. */
  async executeCommandDirect(
    command: unknown,
  ): Promise<{ status: number; payload: unknown }> {
    try {
      const result = await this.execute(command);
      return { status: 200, payload: cloneClean(result) };
    } catch (err) {
      return {
        status: 400,
        payload: { error: err instanceof Error ? err.message : String(err) },
      };
    }
  }

  /** Handle workbench `/api/*` requests directly in-process via Vault storage. */
  async handleFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    await this.ensureLoaded();
    const rawUrl =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const url = new URL(rawUrl, "http://obsidian.local");
    const path = url.pathname;
    const method = (init?.method ?? "GET").toUpperCase();

    const json = (payload: unknown, status = 200) =>
      new Response(JSON.stringify(payload), {
        status,
        headers: { "Content-Type": "application/json" },
      });

    try {
      if (path === "/api/session" && method === "GET") {
        return json(await this.getSessionInfo());
      }
      if (path === "/api/state" && method === "GET") {
        return json(this.snapshot());
      }
      if (path === "/api/commands" && method === "POST") {
        return json(await this.execute(parseRequestJson(init?.body)));
      }
      if (path.startsWith("/api/commands/") && method === "GET") {
        const id = path.slice("/api/commands/".length);
        return json(this.commandStatus(id));
      }
      if (path === "/api/attachments" && method === "GET") {
        return json(this.listAttachments());
      }
      if (path === "/api/attachments" && method === "POST") {
        const body = parseRequestJson(init?.body) as {
          base64?: string;
          name?: string;
        };
        if (typeof body.base64 !== "string" || typeof body.name !== "string") {
          return json({ error: "附件参数无效" }, 400);
        }
        const meta = await this.putAttachment(decodeBase64(body.base64), body.name);
        return json({ id: meta.id, name: meta.name, size: meta.size });
      }
      const cover =
        /^\/api\/(?:link-covers|attachments)\/([a-f0-9]{64})\/(?:preview|download)$/.exec(
          path,
        );
      if (cover && method === "GET") {
        const { bytes, meta } = await this.readAttachment(cover[1]);
        return new Response(bytes, {
          status: 200,
          headers: { "Content-Type": meta.mime },
        });
      }
      if (path === "/api/link-preview" && method === "POST") {
        const body = parseRequestJson(init?.body) as { url?: string; force?: boolean };
        const valid = body.url ? singleLink(body.url) : null;
        if (!valid) return json({ error: "无效链接" }, 400);
        if (this.linkPreviewResolver) {
          const preview = body.force === true
            ? await this.linkPreviewResolver(valid, { force: true })
            : (findReusableVaultLinkPreview(this.data.snapshot, this.data.attachments, valid) ?? await this.linkPreviewResolver(valid, undefined));
          if (preview.status === "ready") this.readableSnapshots.warmInBackground(preview.resolvedUrl || valid);
          return json(preview);
        }
        const link: LinkMetadata = {
          ...unavailableLinkPreview(valid),
          reason: "离线模式：原网址已保存，可点击「修改标题 / 修改简介 / 本地封面」补充卡片内容",
        };
        return json(link);
      }
      if (path === "/api/link-readable" && method === "POST") {
        const body = parseRequestJson(init?.body) as { url?: string; force?: boolean };
        const valid = body.url ? singleLink(body.url) : null;
        if (!valid) return json({ error: "无效链接" }, 400);
        return json((await this.readableSnapshots.getOrFetch(valid, body.force === true, init?.signal ?? undefined)) ?? { url: valid, markdown: "", cached: false });
      }
      if (path === "/api/trash" && method === "GET") {
        return json(await this.listTrash());
      }
      if (path === "/api/trash/restore" && method === "POST") {
        const body = parseRequestJson(init?.body) as {
          trashId?: string;
          fallbackBoardId?: string;
        };
        if (typeof body.trashId !== "string" || !body.trashId) {
          return json({ error: "缺少垃圾桶条目 ID" }, 400);
        }
        return json(await this.restoreTrash(body.trashId, body.fallbackBoardId));
      }
      if (path === "/api/trash/empty" && method === "POST") {
        const body = parseRequestJson(init?.body) as {
          trashOrphanNotes?: boolean;
          deleteSubBoards?: boolean;
        };
        return json(
          await this.emptyTrash({
            trashOrphanNotes: body?.trashOrphanNotes === true,
            deleteSubBoards: body?.deleteSubBoards === true,
          }),
        );
      }
      return json({ error: `未接入端点: ${method} ${path}` }, 404);
    } catch (err) {
      return json(
        { error: err instanceof Error ? err.message : String(err) },
        400,
      );
    }
  }
}
