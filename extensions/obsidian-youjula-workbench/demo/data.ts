import { demoLinkResolver } from "./link-previews.ts";
import {
  basenameOfPath, EXAMPLES, normalizeVaultRelPath, resolveAgentOutputDir, type Command,
} from "../src/core/domain.ts";
import { renderExampleCover } from "../src/modules/canvas/example-cover.ts";
import { TimelineService, type TimelineServiceDeps } from "../src/modules/timeline/index.ts";
import { dirnamePosix, trashNotesRootDir, VaultStore, type VaultPort } from "../src/modules/vault/index.ts";
import {
  createDetachedElement, DEFAULT_SETTINGS, detectRasterMime, emitHostVaultFileChange, getUiLanguage,
  tr, uiText, type HostLiveBridge,
} from "../src/shared/index.ts";

type DemoFile = {
  path: string;
  extension: string;
  stat: { mtime: number; size: number };
  content: string | Uint8Array;
  imageURL?: string;
};

// Keep the desktop store's JSON, Markdown and attachments in the same per-page filesystem.
class MemoryVault implements VaultPort {
  readonly files = new Map<string, DemoFile>();
  private folders = new Set<string>();

  async exists(path: string) {
    return this.files.has(path) || this.folders.has(path);
  }

  async mkdir(path: string) {
    for (let dir = path; dir && !this.folders.has(dir); dir = dirnamePosix(dir)) {
      this.folders.add(dir);
    }
  }

  async list(dir: string) {
    const inside = (path: string) => dirnamePosix(path) === dir;
    return { files: [...this.files.keys()].filter(inside), folders: [...this.folders].filter(inside) };
  }

  async rmdir(dir: string) {
    const { files, folders } = await this.list(dir);
    if (files.length || folders.length) throw Error(uiText("目录中仍有内容"));
    this.folders.delete(dir);
  }

  private file(path: string) {
    const file = this.files.get(path);
    if (!file) throw Error(uiText("找不到体验版文件"));
    return file;
  }

  async readText(path: string) {
    const { content } = this.file(path);
    return typeof content === "string" ? content : new TextDecoder().decode(content);
  }

  async readBinary(path: string) {
    const { content } = this.file(path);
    return typeof content === "string" ? new TextEncoder().encode(content) : content.slice();
  }

  private put(path: string, content: DemoFile["content"]) {
    const old = this.files.get(path);
    if (old?.imageURL) URL.revokeObjectURL(old.imageURL);
    const mtime = Math.max(Date.now(), (old?.stat.mtime ?? 0) + 1);
    const size = typeof content === "string" ? new TextEncoder().encode(content).length : content.length;
    const extension = path.split(".").pop()!.toLowerCase();
    this.files.set(path, { path, extension, stat: { mtime, size }, content });
  }

  async writeText(path: string, content: string) { this.put(path, content); }
  async writeBinary(path: string, content: Uint8Array) { this.put(path, content.slice()); }

  async remove(path: string) {
    const url = this.files.get(path)?.imageURL;
    if (url) URL.revokeObjectURL(url);
    this.files.delete(path);
  }

  async trash(path: string) { await this.remove(path); }

  async rename(from: string, to: string) {
    if (from === to) return;
    if (this.files.has(to)) throw Error(uiText("文件名已存在"));
    this.put(to, this.file(from).content);
    await this.remove(from);
  }

  image(path: string) {
    const file = this.files.get(path);
    if (!file || typeof file.content === "string") return "";
    if (file.imageURL) return file.imageURL;
    const type = detectRasterMime(file.content);
    if (!type) return "";
    file.imageURL = URL.createObjectURL(new Blob([file.content], { type }));
    return file.imageURL;
  }

  dispose() {
    for (const file of this.files.values()) if (file.imageURL) URL.revokeObjectURL(file.imageURL);
    this.files.clear();
    this.folders.clear();
  }
}

async function seedBoards(store: VaultStore, initialKey?: string) {
  const id = () => crypto.randomUUID();
  async function commit(boardId: string, action: Command["action"]) {
    const result = await store.execute({
      commandId: id(), generation: 1, expected: { [`board:${boardId}`]: 0 }, action,
    });
    if (result.status !== "committed") throw Error(result.error || tr("创建示例画板失败", "Could not create example board"));
  }

  const initial = EXAMPLES.find(item => item.key === initialKey) ?? EXAMPLES[0];
  const english = getUiLanguage() === "en";
  const title = initial.title;
  const cover = await store.putAttachment(await renderExampleCover(initial.key), title + ".png");
  const exampleId = id();
  await commit(exampleId, {
    type: "board.create", id: exampleId, title: (english ? "Example · " : "示例 · ") + title,
    exampleCoverId: cover.id, exampleKey: initial.key,
    ...(english ? { exampleLanguage: "en" } : {}),
  });

  const boardId = id();
  await commit(boardId, { type: "board.create", id: boardId, title: english ? "Library · Moonwatching" : "资料库 · 月球观测" });
  const notes = english ? [
    ["Lunar eclipses and Moon phases", "Earth casts a shadow on the Moon during an eclipse. Phases change as more or less of the Moon’s sunlit half comes into view.\n\n**Recording tip** Keep your own shadow off the orange."],
    ["A week of Moon sketches", "Use the same window each day. Sketch the Moon’s shape and position above the roof.\n\n**Ask the audience** If you missed the Moon today, would you go out earlier or later tomorrow?"],
  ] : [
    ["月食和月相的区别", "月食时，地球的影子落在月球上。平时看到的月相变化，来自我们看见的月球亮面比例不同。\n\n**录音提示**　用橙子演示时，小心别让自己的影子挡住灯光。"],
    ["一周观测日记", "每天在同一扇窗前，画下月亮的形状和它相对屋顶的位置。\n\n**给听众的提问**　如果今天没看见月亮，明天你会提前出门，还是晚一点再看？"],
  ];
  await commit(boardId, {
    type: "cards.create", boardId,
    items: notes.map(([title, text], i) => {
      const sourceId = id();
      return {
        id: sourceId, kind: "note", title, text,
        placement: { id: id(), sourceId, boardId, x: i * 386, y: 0, w: 350, h: 224 },
      };
    }),
  });
}

type DemoOptions = Partial<Pick<TimelineServiceDeps, "notify" | "onActivateWorkbench" | "getTargetBoardId">> & { initialKey?: string };

export async function createDemoData({ onActivateWorkbench, notify, getTargetBoardId, initialKey }: DemoOptions = {}) {
  const port = new MemoryVault();
  const store = new VaultStore(port, { statePath: ".demo/state.json" });
  store.setLinkPreviewResolver(demoLinkResolver(store));
  await seedBoards(store, initialKey);
  const outputDir = resolveAgentOutputDir(store.notesRootDir);
  const hiddenDirs = [store.notesRootDir, store.attachmentsDir, trashNotesRootDir(store.notesRootDir)];
  const lookup = (path: string) => port.files.get(normalizeVaultRelPath(path));
  const resolve = (path: string) => lookup(path) ?? lookup(`${path}.md`);
  const openVaultFile = async (path: string) => {
    const file = resolve(path);
    if (!file || file.extension !== "md" || typeof file.content !== "string") {
      notify?.(uiText("体验版仅支持下载当前画板和时间轴中的 Markdown 文件"));
      return;
    }
    const link = createDetachedElement(window.document, "a");
    const url = URL.createObjectURL(new Blob([file.content], { type: "text/markdown;charset=utf-8" }));
    link.href = url;
    link.download = basenameOfPath(file.path);
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const timeline = new TimelineService({
    store,
    getSettings: () => DEFAULT_SETTINGS,
    getTargetBoardId,
    notify,
    onActivateWorkbench: onActivateWorkbench ?? (async () => {}),
    // AppBridge already refreshes the workspace after a store mutation.
    onRefreshWorkbench: async () => {},
    app: {
      vault: {
        adapter: port,
        getFolderByPath: (path) => ({
          path, children: [...port.files.values()].filter((file) => file.path.startsWith(path + "/")),
        }),
        getAbstractFileByPath: lookup,
        create: async (path, text) => {
          await port.writeText(path, text);
          return port.files.get(path)!;
        },
        cachedRead: (file) => port.readText(file.path),
        read: (file) => port.readText(file.path),
        modify: (file, text) => port.writeText(file.path, text),
        getResourcePath: (file) => port.image(file.path),
      },
      metadataCache: { getFirstLinkpathDest: resolve },
      workspace: { getLeaf: () => ({ openFile: (file) => openVaultFile(file.path) }) },
    },
  });
  store.setPathInvalidator((path) => timeline.invalidatePath(path));
  for (const [title, body] of [
    [uiText("留一段操场的声音"), uiText("放学铃响后，再录十秒钟。让球场的声音慢慢淡出，接上小满的来信。")],
    [uiText("月亮也有作息表吗？"), uiText("下期找几位听众，互换一周的月亮观察日记。看看大家都是几点发现月亮的。")],
  ]) {
    await timeline.createDailyMemo({ title, body, tags: [uiText("月球来信")], pinned: false, location: "", images: [] });
  }

  const liveBridge: HostLiveBridge = {
    readVaultText: async (path) => lookup(path) ? port.readText(normalizeVaultRelPath(path)) : null,
    readVaultBinary: async (path) => lookup(path) ? port.readBinary(normalizeVaultRelPath(path)) : null,
    statVaultFile: async (path) => lookup(path)?.stat ?? null,
    async writeVaultText(raw, content, options) {
      const path = normalizeVaultRelPath(raw);
      if (!/\.(md|txt)$/i.test(path)) throw Error(uiText("体验版仅支持写入 Markdown 和文本"));
      await port.mkdir(dirnamePosix(path));
      const previous = lookup(path);
      if (options?.expectedContent !== undefined && previous?.content !== options.expectedContent) {
        throw Error(uiText("文件已更新，请重新打开后再编辑"));
      }
      await port.writeText(path, content);
      timeline.invalidatePath(path);
      if (store.hasTrackedSourcePath(path)) await store.syncExternalMarkdownModify(path, content);
      emitHostVaultFileChange({ kind: previous ? "modify" : "create", path });
    },
    openVaultFile,
    openLinkText: openVaultFile,
    listVaultFiles: async (extensions, scope) => {
      const dir = scope && normalizeVaultRelPath(scope.directory).toLowerCase();
      if (scope && !dir) return [];
      const extra = new Set(scope?.extraPaths?.map(path => normalizeVaultRelPath(path).toLowerCase()));
      return [...port.files.values()]
        .filter(({ path, extension }) => extensions.includes(extension) && !path.startsWith(".")
          && (!scope || path.toLowerCase().startsWith(dir + "/") || extra.has(path.toLowerCase()))
          && !hiddenDirs.some((root) => path.startsWith(root + "/"))
          && !store.hasTrackedSourcePath(path))
        .map(({ path, extension, stat }) => ({ path, ext: extension, name: basenameOfPath(path), mtime: stat.mtime }))
        .sort((a, b) => b.mtime - a.mtime);
    },
    getVaultBasePath: () => null,
    getAgentOutputDir: () => outputDir,
    getSourceNotePath: (id) => store.getSourceNotePath(id),
    getAttachmentRelPath: (id) => store.getAttachmentRelPath(id),
    getTrackedSourceIdByPath: (path) => store.getSourceIdByPath(path),
    async renderMarkdown(text, container) {
      const block = createDetachedElement(container.ownerDocument, "div");
      block.className = "yj-demo-plain-markdown";
      block.textContent = text;
      container.replaceChildren(block);
      return () => block.remove();
    },
  };
  return { store, timeline, liveBridge, port };
}
