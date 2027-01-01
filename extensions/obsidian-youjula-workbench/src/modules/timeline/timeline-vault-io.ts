import { tr, getUiLanguage, indexedFolderFiles, type IndexedFolder, type YoujulaWorkbenchSettings } from "../../shared/index.ts";
import { trashNotesRootDir, type VaultStore } from "../vault/index.ts";
import {
  buildDailyMemoPath,
  parseMarkdownEntry,
  patchEntryFrontmatter,
  relativePosixPath,
  renderDailyMemoMarkdown,
  type TimelineEntry,
  type TimelineStatus,
} from "./timeline-model.ts";

export function normalizeTimelinePath(raw: string): string {
  return String(raw || "")
    .replaceAll("\\", "/")
    .replace(/\/+/g, "/")
    .replace(/^\/+|\/+$/g, "");
}

export interface TimelineVaultFile {
  path: string;
  extension?: string;
  stat: { mtime: number; size: number; ctime?: number };
}

export interface TimelineHostLeaf {
  openFile(file: TimelineVaultFile): Promise<void>;
}

export interface TimelineHostApp {
  vault: {
    getFolderByPath(path: string): IndexedFolder | null;
    getAbstractFileByPath(path: string): unknown;
    createFolder?(path: string): Promise<unknown>;
    create(path: string, data: string): Promise<TimelineVaultFile>;
    cachedRead(file: TimelineVaultFile): Promise<string>;
    read(file: TimelineVaultFile): Promise<string>;
    modify(file: TimelineVaultFile, data: string): Promise<unknown>;
    getResourcePath(file: TimelineVaultFile): string;
    adapter?: {
      exists(path: string): Promise<boolean>;
      mkdir(path: string): Promise<void>;
    };
  };
  metadataCache: {
    getFirstLinkpathDest(linkpath: string, sourcePath: string): unknown;
  };
  workspace: {
    getLeaf(newLeaf?: "tab" | boolean): TimelineHostLeaf;
    revealLeaf?(leaf: TimelineHostLeaf): void;
  };
}

export function isTimelineVaultFile(x: unknown): x is TimelineVaultFile {
  if (!x || typeof x !== "object") return false;
  const candidate = x as Record<string, unknown>;
  if (Array.isArray(candidate.children)) return false;
  const stat = candidate.stat as Record<string, unknown> | undefined;
  return (
    typeof candidate.path === "string" &&
    Boolean(stat) &&
    typeof stat?.mtime === "number"
  );
}

export interface ComposerImageInput {
  name: string;
  bytes: Uint8Array;
}

export interface CreateDailyMemoInput {
  title: string;
  body: string;
  tags: string[];
  pinned: boolean;
  location: string;
  images: ComposerImageInput[];
  sourceUrl?: string;
  siteName?: string;
}

export interface TimelineServiceDeps {
  app: TimelineHostApp;
  store: VaultStore;
  getSettings: () => YoujulaWorkbenchSettings;
  /** Hosts with an active canvas can route sends explicitly. A missing target must not redirect a write. */
  getTargetBoardId?: () => string | undefined;
  onActivateWorkbench: () => Promise<void>;
  onRefreshWorkbench: () => Promise<void>;
  notify?: (message: string) => void;
}

export interface TimelineEntryCacheRecord {
  mtime: number;
  size: number;
  origin: TimelineEntry["origin"];
  entry: TimelineEntry;
}

export interface TimelineCacheEpoch {
  getFullEpoch: () => number;
  getPathEpoch: (normalizedLowerKey: string) => number;
  prunePathEpochs?: (activeKeys: ReadonlySet<string>) => void;
}

function normFolderPrefix(dir: string): string {
  const cleaned = normalizeTimelinePath(dir);
  return cleaned ? `${cleaned}/` : "";
}

function dirnamePosix(path: string): string {
  const norm = normalizeTimelinePath(path);
  const idx = norm.lastIndexOf("/");
  return idx >= 0 ? norm.slice(0, idx) : "";
}

async function ensureFolderTree(app: TimelineHostApp, folderPath: string): Promise<void> {
  const norm = normalizeTimelinePath(folderPath);
  if (!norm) return;
  const parts = norm.split("/").filter(Boolean);
  let cur = "";
  for (const seg of parts) {
    cur = cur ? `${cur}/${seg}` : seg;
    if (!app.vault.getAbstractFileByPath(cur)) {
      try {
        if (app.vault.createFolder) {
          await app.vault.createFolder(cur);
          continue;
        }
      } catch (error) {
        if (!app.vault.adapter) throw error;
      }
      if (app.vault.adapter && !(await app.vault.adapter.exists(cur))) {
        await app.vault.adapter.mkdir(cur);
      }
    }
  }
}

export async function loadTimelineEntries(
  deps: TimelineServiceDeps,
  entryCache: Map<string, TimelineEntryCacheRecord>,
  epoch: TimelineCacheEpoch,
  withDerivedBoardTitle: (entry: TimelineEntry) => TimelineEntry,
): Promise<TimelineEntry[]> {
  const { app, store, getSettings } = deps;
  await store.ensureLoaded();
  const settings = getSettings();

  const dailyPrefix = normFolderPrefix(settings.dailyNotesDir).toLowerCase();
  const boardPrefix = normFolderPrefix(settings.notesRootDir).toLowerCase();
  const trashPrefix = normFolderPrefix(trashNotesRootDir(settings.notesRootDir)).toLowerCase();
  const tracked = Object.values(store.getAllSourceNotePaths()).map(normalizeTimelinePath);
  const trackedBoardPaths = new Set(tracked.map((p) => p.toLowerCase()));
  const startFullEpoch = epoch.getFullEpoch();
  const collected: Array<TimelineEntry | undefined> = [];
  const activeKeys = new Set<string>();
  const misses: Array<{
    index: number;
    key: string;
    norm: string;
    file: TimelineVaultFile;
    origin: TimelineEntry["origin"];
    startPathEpoch: number;
  }> = [];

  // Walk just the configured subtrees. A note moved elsewhere stays in the
  // timeline by its own tracked path, without listing its new parent folder.
  function* candidates() {
    const roots = new Set([settings.dailyNotesDir, settings.notesRootDir].map(normalizeTimelinePath));
    const skip = (dir: string) => Boolean(trashPrefix && `${dir.toLowerCase()}/`.startsWith(trashPrefix));
    for (const path of roots) {
      if (!path || skip(path)) continue;
      yield* indexedFolderFiles(app.vault.getFolderByPath(path), skip);
    }
    for (const path of tracked) {
      if (!/\.md$/i.test(path) || activeKeys.has(path.toLowerCase()) || skip(path)) continue;
      yield app.vault.getAbstractFileByPath(path);
    }
  }

  for (const file of candidates()) {
    if (!isTimelineVaultFile(file) || !/\.md$/i.test(file.path)) continue;
    const norm = normalizeTimelinePath(file.path);
    const key = norm.toLowerCase();
    if (activeKeys.has(key)) continue;
    if (trashPrefix && key.startsWith(trashPrefix)) continue;

    const isDaily = dailyPrefix ? key.startsWith(dailyPrefix) : false;
    const isBoard =
      (boardPrefix ? key.startsWith(boardPrefix) : false) ||
      trackedBoardPaths.has(key);

    if (!isDaily && !isBoard) continue;
    activeKeys.add(key);

    const origin: TimelineEntry["origin"] = isBoard && !isDaily ? "board" : "daily";
    const cached = entryCache.get(key);
    if (
      cached &&
      cached.mtime === file.stat.mtime &&
      cached.size === file.stat.size &&
      cached.origin === origin &&
      cached.entry.path === norm
    ) {
      collected.push(withDerivedBoardTitle(cached.entry));
    } else {
      const index = collected.length;
      collected.push(undefined);
      misses.push({
        index,
        key,
        norm,
        file,
        origin,
        startPathEpoch: epoch.getPathEpoch(key),
      });
    }
  }

  for (const cachedKey of entryCache.keys()) {
    if (!activeKeys.has(cachedKey)) {
      entryCache.delete(cachedKey);
    }
  }
  epoch.prunePathEpochs?.(activeKeys);

  if (misses.length > 0) {
    const concurrency = Math.min(8, misses.length);
    let cursor = 0;
    const worker = async () => {
      while (cursor < misses.length) {
        const item = misses[cursor++];
        try {
          const raw = await app.vault.cachedRead(item.file);
          const parsed = parseMarkdownEntry(
            item.norm,
            raw,
            item.file.stat.mtime,
            item.origin,
          );
          if (
            epoch.getFullEpoch() === startFullEpoch &&
            epoch.getPathEpoch(item.key) === item.startPathEpoch
          ) {
            entryCache.set(item.key, {
              mtime: item.file.stat.mtime,
              size: item.file.stat.size,
              origin: item.origin,
              entry: parsed,
            });
          }
          collected[item.index] = withDerivedBoardTitle(parsed);
        } catch {
          // Skip unreadable transient files without crashing the feed.
        }
      }
    };
    await Promise.all(Array.from({ length: concurrency }, () => worker()));
  }

  return collected.filter((e): e is TimelineEntry => e !== undefined);
}

export async function createTimelineDailyMemo(
  deps: TimelineServiceDeps,
  input: CreateDailyMemoInput,
  invalidatePath: (path: string) => void,
): Promise<TimelineEntry> {
  const { app, store, getSettings } = deps;
  await store.ensureLoaded();
  const settings = getSettings();
  const title = input.title.trim();
  const body = input.body.trim();

  if (!title && !body && input.images.length === 0) {
    throw Error(tr("请输入文字内容或附加图片后再存入 Vault", "Add text or an image before saving."));
  }

  const savedAttachments: Array<{ id: string; ext: string }> = [];
  for (const img of input.images) {
    const meta = await store.putAttachment(img.bytes, img.name);
    savedAttachments.push({ id: meta.id, ext: meta.ext });
  }

  const now = new Date();
  const baseCandidate = normalizeTimelinePath(
    buildDailyMemoPath(settings.dailyNotesDir, now, title, body),
  );
  const stem = baseCandidate.slice(0, -3);
  let targetPath = baseCandidate;
  let suffix = 2;
  while (app.vault.getAbstractFileByPath(targetPath) != null) {
    targetPath = `${stem} (${suffix}).md`;
    suffix++;
  }
  const noteDir = dirnamePosix(targetPath);
  await ensureFolderTree(app, noteDir);

  const imageRelPaths = savedAttachments.map((att) =>
    relativePosixPath(noteDir, `${settings.attachmentsDir}/${att.id}.${att.ext}`),
  );
  const markdown = renderDailyMemoMarkdown({
    title,
    body,
    tags: input.tags,
    pinned: input.pinned,
    location: input.location,
    created: now,
    imageRelPaths,
    sourceUrl: input.sourceUrl,
    siteName: input.siteName,
  });

  const createdFile = await app.vault.create(normalizeTimelinePath(targetPath), markdown);
  invalidatePath(createdFile.path);
  return parseMarkdownEntry(
    createdFile.path,
    markdown,
    createdFile.stat.mtime,
    "daily",
  );
}

export async function patchTimelineNoteFrontmatter(
  app: TimelineHostApp,
  path: string,
  patch: { pinned?: boolean; status?: TimelineStatus },
  invalidatePath: (path: string) => void,
): Promise<void> {
  const norm = normalizeTimelinePath(path);
  if (!norm.toLowerCase().endsWith(".md")) {
    throw Error((getUiLanguage() === "en" ? `Only Markdown files support frontmatter. Skipped ${norm}` : `拒绝修改非 Markdown 文件的 frontmatter：${norm}`));
  }
  const file = app.vault.getAbstractFileByPath(norm);
  if (!isTimelineVaultFile(file)) {
    throw Error((getUiLanguage() === "en" ? `Note not found · ${norm}` : `找不到笔记文件：${norm}`));
  }
  const raw = await app.vault.read(file);
  const next = patchEntryFrontmatter(raw, patch);
  await app.vault.modify(file, next);
  invalidatePath(norm);
}

export function resolveTimelineImageSrc(
  app: TimelineHostApp,
  imagePath: string,
  notePath: string,
): string | null {
  const norm = normalizeTimelinePath(imagePath);
  const direct = app.vault.getAbstractFileByPath(norm);
  if (isTimelineVaultFile(direct)) {
    return app.vault.getResourcePath(direct);
  }
  const resolved = app.metadataCache.getFirstLinkpathDest(imagePath, notePath);
  if (isTimelineVaultFile(resolved)) {
    return app.vault.getResourcePath(resolved);
  }
  return null;
}

export async function openTimelineNote(
  app: TimelineHostApp,
  pathOrLink: string,
  fromNotePath = "",
  notify?: (message: string) => void,
): Promise<void> {
  const cleaned = pathOrLink.trim();
  if (!cleaned) return;
  const norm = normalizeTimelinePath(cleaned);
  let target = app.vault.getAbstractFileByPath(norm);
  if (!isTimelineVaultFile(target) && !norm.endsWith(".md")) {
    target = app.vault.getAbstractFileByPath(`${norm}.md`);
  }
  if (!isTimelineVaultFile(target)) {
    target = app.metadataCache.getFirstLinkpathDest(cleaned, fromNotePath);
  }
  if (!isTimelineVaultFile(target)) {
    notify?.((getUiLanguage() === "en" ? `No matching note for ${cleaned}` : `未找到对应笔记：${cleaned}`));
    return;
  }
  const leaf = app.workspace.getLeaf("tab");
  await leaf.openFile(target);
  app.workspace.revealLeaf?.(leaf);
}
