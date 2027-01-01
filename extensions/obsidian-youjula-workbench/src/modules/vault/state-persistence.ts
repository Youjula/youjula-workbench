import { runtimeTimers } from "../../shared/index.ts";
import { imageMime, MAX_FILE_BYTES, readableFile, type View } from "../../core/domain.ts";
import {
  dirnamePosix,
  MAX_PREVIEW_CACHE_BYTES,
  MAX_PREVIEW_CACHE_ENTRIES,
  MAX_PREVIEW_IMAGE_BYTES,
  MIME_TO_EXT,
  normalizeRelPath,
  sha256Hex,
  type AttachmentMeta,
  type PersistedState,
  type VaultPort,
} from "./vault-types.ts";
import { serializeStateWithoutViews, serializeViewState } from "./view-state.ts";

export async function ensureDir(
  port: VaultPort,
  dir: string,
  ensuredDirs?: Set<string>,
): Promise<void> {
  const norm = normalizeRelPath(dir);
  if (!norm) return;
  if (ensuredDirs?.has(norm)) return;
  const parts = norm.split("/").filter(Boolean);
  let cur = "";
  for (const part of parts) {
    cur = cur ? `${cur}/${part}` : part;
    if (ensuredDirs?.has(cur)) continue;
    if (!(await port.exists(cur))) {
      await port.mkdir(cur);
    }
    ensuredDirs?.add(cur);
  }
}

export interface VaultStoragePaths {
  statePath: string;
  viewStatePath: string;
  notesRootDir: string;
  attachmentsDir: string;
}

export class VaultPersistence {
  private activeSave: Promise<void> | null = null;
  private queuedSave: {
    data: PersistedState;
    paths: VaultStoragePaths;
    promise: Promise<void>;
    resolve: () => void;
    reject: (err: unknown) => void;
  } | null = null;
  private layoutSaveTimer: ReturnType<typeof setTimeout> | null = null;
  private layoutSaveDirty = false;
  private lastWrittenStatePayload: string | null = null;

  private activeViewSave: Promise<void> | null = null;
  private queuedViewSave: {
    payload: string;
    paths: VaultStoragePaths;
    promise: Promise<void>;
    resolve: () => void;
    reject: (err: unknown) => void;
  } | null = null;
  private viewSaveTimer: ReturnType<typeof setTimeout> | null = null;
  private viewSaveDirty = false;
  private lastWrittenViewPayload: string | null = null;

  private ensuredDirs = new Set<string>();
  private previewByteCache = new Map<
    string,
    { bytes: Uint8Array; meta: AttachmentMeta }
  >();
  private previewByteCacheSize = 0;

  constructor(private readonly port: VaultPort) {}

  resetWriteCaches(): void {
    this.lastWrittenStatePayload = null;
    this.lastWrittenViewPayload = null;
  }

  clearEnsuredDirs(): void {
    this.ensuredDirs.clear();
  }

  ensureDir(dir: string): Promise<void> {
    return ensureDir(this.port, dir, this.ensuredDirs);
  }

  clearPreviewByteCache(): void {
    this.previewByteCache.clear();
    this.previewByteCacheSize = 0;
  }

  private cachePreviewBytes(
    id: string,
    bytes: Uint8Array,
    meta: AttachmentMeta,
  ): void {
    const existing = this.previewByteCache.get(id);
    if (existing) {
      this.previewByteCacheSize -= existing.bytes.byteLength;
      this.previewByteCache.delete(id);
    }
    while (
      this.previewByteCache.size >= MAX_PREVIEW_CACHE_ENTRIES ||
      (this.previewByteCacheSize + bytes.byteLength > MAX_PREVIEW_CACHE_BYTES &&
        this.previewByteCache.size > 0)
    ) {
      const oldestKey = this.previewByteCache.keys().next().value;
      if (oldestKey === undefined) break;
      const oldestVal = this.previewByteCache.get(oldestKey);
      this.previewByteCache.delete(oldestKey);
      if (oldestVal) {
        this.previewByteCacheSize -= oldestVal.bytes.byteLength;
      }
    }
    this.previewByteCache.set(id, { bytes, meta });
    this.previewByteCacheSize += bytes.byteLength;
  }

  async ensureDirs(paths: VaultStoragePaths): Promise<void> {
    await ensureDir(this.port, dirnamePosix(paths.statePath), this.ensuredDirs);
    await ensureDir(this.port, paths.notesRootDir, this.ensuredDirs);
    await ensureDir(this.port, paths.attachmentsDir, this.ensuredDirs);
  }

  private clearLayoutSaveTimer(): void {
    if (this.layoutSaveTimer !== null) {
      runtimeTimers.clearTimeout(this.layoutSaveTimer);
      this.layoutSaveTimer = null;
    }
  }

  private clearViewSaveTimer(): void {
    if (this.viewSaveTimer !== null) {
      runtimeTimers.clearTimeout(this.viewSaveTimer);
      this.viewSaveTimer = null;
    }
  }

  scheduleLayoutSave(
    getData: () => PersistedState,
    getPaths: () => VaultStoragePaths,
  ): void {
    this.layoutSaveDirty = true;
    this.clearLayoutSaveTimer();
    this.layoutSaveTimer = runtimeTimers.setTimeout(() => {
      this.layoutSaveTimer = null;
      void this.saveState(getData(), getPaths()).catch(() => {});
    }, 350);
  }

  scheduleViewSave(
    getViews: () => readonly View[],
    getPaths: () => VaultStoragePaths,
  ): void {
    this.viewSaveDirty = true;
    this.clearViewSaveTimer();
    this.viewSaveTimer = runtimeTimers.setTimeout(() => {
      this.viewSaveTimer = null;
      void this.saveViewState(getViews(), getPaths()).catch(() => {});
    }, 350);
  }

  async flushPendingSave(
    getData: () => PersistedState,
    getPaths: () => VaultStoragePaths,
  ): Promise<void> {
    if (this.layoutSaveTimer !== null || this.layoutSaveDirty) {
      this.clearLayoutSaveTimer();
      await this.saveState(getData(), getPaths());
    }
    if (this.viewSaveTimer !== null || this.viewSaveDirty) {
      this.clearViewSaveTimer();
      await this.saveViewState(getData().snapshot.views, getPaths());
    }
    while (this.activeSave || this.queuedSave) {
      const pending = this.queuedSave?.promise ?? this.activeSave;
      await pending?.catch(() => {});
    }
    while (this.activeViewSave || this.queuedViewSave) {
      const pending = this.queuedViewSave?.promise ?? this.activeViewSave;
      await pending?.catch(() => {});
    }
  }

  private async writeStateSnapshot(
    data: PersistedState,
    paths: VaultStoragePaths,
  ): Promise<void> {
    const payload = serializeStateWithoutViews(data);
    if (payload === this.lastWrittenStatePayload) {
      this.layoutSaveDirty = false;
      return;
    }
    try {
      await this.ensureDirs(paths);
      // Write directly to statePath: Obsidian's DataAdapter.rename fails when the target
      // exists (and .obsidian hidden paths are unindexed), so remove+rename is unsafe.
      await this.port.writeText(paths.statePath, payload);
      this.lastWrittenStatePayload = payload;
      this.layoutSaveDirty = false;
    } catch (err) {
      this.ensuredDirs.clear();
      throw err;
    }
  }

  private async writeViewSnapshot(
    payload: string,
    paths: VaultStoragePaths,
  ): Promise<void> {
    if (payload === this.lastWrittenViewPayload) {
      this.viewSaveDirty = false;
      return;
    }
    try {
      await ensureDir(this.port, dirnamePosix(paths.viewStatePath), this.ensuredDirs);
      await this.port.writeText(paths.viewStatePath, payload);
      this.lastWrittenViewPayload = payload;
      this.viewSaveDirty = false;
    } catch (err) {
      this.ensuredDirs.clear();
      throw err;
    }
  }

  private onActiveSaveSettled(settledRun: Promise<void>): void {
    if (this.activeSave !== settledRun) return;
    const next = this.queuedSave;
    if (!next) {
      this.activeSave = null;
      return;
    }
    this.queuedSave = null;
    const nextRun = this.writeStateSnapshot(next.data, next.paths);
    this.activeSave = nextRun;
    void nextRun.then(
      () => {
        next.resolve();
        this.onActiveSaveSettled(nextRun);
      },
      (err) => {
        next.reject(err);
        this.onActiveSaveSettled(nextRun);
      },
    );
  }

  private onActiveViewSaveSettled(settledRun: Promise<void>): void {
    if (this.activeViewSave !== settledRun) return;
    const next = this.queuedViewSave;
    if (!next) {
      this.activeViewSave = null;
      return;
    }
    this.queuedViewSave = null;
    const nextRun = this.writeViewSnapshot(next.payload, next.paths);
    this.activeViewSave = nextRun;
    void nextRun.then(
      () => {
        next.resolve();
        this.onActiveViewSaveSettled(nextRun);
      },
      (err) => {
        next.reject(err);
        this.onActiveViewSaveSettled(nextRun);
      },
    );
  }

  async saveState(
    data: PersistedState,
    paths: VaultStoragePaths,
  ): Promise<void> {
    this.clearLayoutSaveTimer();
    if (!this.activeSave) {
      const run = this.writeStateSnapshot(data, paths);
      this.activeSave = run;
      void run.then(
        () => this.onActiveSaveSettled(run),
        () => this.onActiveSaveSettled(run),
      );
      return run;
    }
    if (!this.queuedSave) {
      let resolve!: () => void;
      let reject!: (err: unknown) => void;
      const promise = new Promise<void>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      this.queuedSave = { data, paths, promise, resolve, reject };
    } else {
      this.queuedSave.data = data;
      this.queuedSave.paths = paths;
    }
    return this.queuedSave.promise;
  }

  async saveViewState(
    views: readonly View[],
    paths: VaultStoragePaths,
  ): Promise<void> {
    this.clearViewSaveTimer();
    const payload = serializeViewState(views);
    if (!this.activeViewSave) {
      const run = this.writeViewSnapshot(payload, paths);
      this.activeViewSave = run;
      void run.then(
        () => this.onActiveViewSaveSettled(run),
        () => this.onActiveViewSaveSettled(run),
      );
      return run;
    }
    if (!this.queuedViewSave) {
      let resolve!: () => void;
      let reject!: (err: unknown) => void;
      const promise = new Promise<void>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      this.queuedViewSave = { payload, paths, promise, resolve, reject };
    } else {
      this.queuedViewSave.payload = payload;
      this.queuedViewSave.paths = paths;
    }
    return this.queuedViewSave.promise;
  }

  async putPreviewImage(
    bytes: Uint8Array,
    name: string,
    putAttachmentFn: (bytes: Uint8Array, name: string) => Promise<AttachmentMeta>,
  ): Promise<AttachmentMeta> {
    if (!bytes.length || bytes.length > MAX_PREVIEW_IMAGE_BYTES) {
      throw Error("预览图大小无效（每张上限 2 MiB）");
    }
    if (!imageMime(bytes)) {
      throw Error("仅支持常见光栅预览图（PNG/JPEG/WebP/GIF/AVIF/BMP/ICO）");
    }
    return putAttachmentFn(bytes, name);
  }

  async putAttachment(
    bytes: Uint8Array,
    name: string,
    data: PersistedState,
    paths: VaultStoragePaths,
  ): Promise<AttachmentMeta> {
    if (!bytes.length || bytes.length > MAX_FILE_BYTES) {
      throw Error("附件大小无效（每份上限 32 MiB）");
    }
    const identified = readableFile(bytes, name);
    const mime = identified?.mime ?? imageMime(bytes);
    if (!mime) {
      throw Error("不支持的文件格式；仅支持常见图片、音视频及 PDF/文本/数据文档");
    }
    const id = await sha256Hex(bytes);
    const ext = MIME_TO_EXT[mime] ?? "bin";
    const filePath = `${paths.attachmentsDir}/${id}.${ext}`;
    if (!(await this.port.exists(filePath))) {
      await this.port.writeBinary(filePath, bytes);
    }
    const meta: AttachmentMeta = {
      id,
      name: name.slice(0, 200),
      mime,
      ext,
      size: bytes.length,
    };
    data.attachments[id] = meta;
    await this.saveState(data, paths);
    return meta;
  }

  async readAttachment(
    id: string,
    data: PersistedState,
    attachmentsDir: string,
  ): Promise<{ bytes: Uint8Array; meta: AttachmentMeta }> {
    if (!/^[a-f0-9]{64}$/.test(id)) throw Error("附件 ID 无效");
    const meta = data.attachments[id];
    if (!meta) throw Error("找不到对应附件元数据");
    const cached = this.previewByteCache.get(id);
    if (cached) {
      this.previewByteCache.delete(id);
      this.previewByteCache.set(id, cached);
      return cached;
    }
    const bytes = await this.port.readBinary(`${attachmentsDir}/${id}.${meta.ext}`);
    if (bytes.byteLength <= MAX_PREVIEW_IMAGE_BYTES) {
      this.cachePreviewBytes(id, bytes, meta);
    }
    return { bytes, meta };
  }

  listAttachments(data: PersistedState): { id: string; name: string; size: number; mime?: string }[] {
    return Object.values(data.attachments).map(({ id, name, size, mime }) => ({
      id,
      name,
      size,
      mime,
    }));
  }
}
