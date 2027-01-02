import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as esbuild from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");

let tempDir;
let pasteMod;
let storeMod;
let hostRuntimeMod;
let bridgeMod;
let dropHelpersMod;
let uploadMod;

function createDiskPort(vaultRoot) {
  const full = (rel) => resolve(vaultRoot, rel);
  return {
    async exists(rel) {
      try {
        await stat(full(rel));
        return true;
      } catch {
        return false;
      }
    },
    async mkdir(rel) {
      await mkdir(full(rel), { recursive: true });
    },
    async readText(rel) {
      return await readFile(full(rel), "utf8");
    },
    async writeText(rel, content) {
      const target = full(rel);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, content, "utf8");
    },
    async readBinary(rel) {
      return new Uint8Array(await readFile(full(rel)));
    },
    async writeBinary(rel, data) {
      const target = full(rel);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, data);
    },
    async remove(rel) {
      await rm(full(rel), { force: true });
    },
  };
}

before(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "youjula-canvas-a3-test-"));
  const compiledPaste = join(tempDir, "canvas-paste.mjs");
  const compiledStore = join(tempDir, "vault-store.mjs");
  const compiledRuntime = join(tempDir, "host-runtime.mjs");
  const compiledBridge = join(tempDir, "app-bridge.mjs");
  const compiledDropHelpers = join(tempDir, "drop-helpers.mjs");
  const compiledUpload = join(tempDir, "upload.mjs");
  const stubPlugin = {
    name: "stub-obsidian-and-views",
    setup(build) {
      build.onResolve({ filter: /^obsidian$/ }, () => ({
        path: "obsidian",
        namespace: "stub-obsidian",
      }));
      build.onLoad({ filter: /.*/, namespace: "stub-obsidian" }, () => ({
        contents: `
          export class Plugin {}
          export class TFile {}
          export class PluginSettingTab {}
          export class Setting {}
          export async function requestUrl() { throw new Error("stub requestUrl"); }
          export function normalizePath(p) { return String(p).replace(/\\\\/g, "/").replace(/\\/+/g, "/").replace(/^\\/+|\\/+$/g, ""); }
        `,
        loader: "js",
      }));
      build.onResolve({ filter: /ObsidianWorkbench\.tsx$/ }, () => ({
        path: "obsidian-workbench-stub",
        namespace: "stub-workbench",
      }));
      build.onLoad({ filter: /.*/, namespace: "stub-workbench" }, () => ({
        contents: `export function ObsidianWorkbench() { return null; }`,
        loader: "js",
      }));
    },
  };
  await Promise.all([
    esbuild.build({
      entryPoints: [resolve(root, "src/modules/canvas/model.ts")],
      bundle: true,
      platform: "node",
      format: "esm",
      target: "node22",
      outfile: compiledPaste,
    }),
    esbuild.build({
      entryPoints: [resolve(root, "src/modules/vault/index.ts")],
      bundle: true,
      platform: "node",
      format: "esm",
      target: "node22",
      outfile: compiledStore,
    }),
    esbuild.build({
      entryPoints: [resolve(root, "src/shared/index.ts")],
      bundle: true,
      platform: "node",
      format: "esm",
      target: "node22",
      outfile: compiledRuntime,
    }),
    esbuild.build({
      stdin: {
        contents: `export { ObsidianWorkspace, PASTE_PROTECTED_SELECTOR } from ${JSON.stringify(resolve(root, "src/app/index.ts"))};`,
        resolveDir: root,
        loader: "ts",
      },
      bundle: true,
      platform: "node",
      format: "esm",
      target: "node22",
      jsx: "automatic",
      plugins: [stubPlugin],
      outfile: compiledBridge,
    }),
    esbuild.build({
      entryPoints: [resolve(root, "src/modules/canvas/unsorted-drop-helpers.ts")],
      bundle: true,
      platform: "node",
      format: "esm",
      target: "node22",
      outfile: compiledDropHelpers,
    }),
    esbuild.build({
      entryPoints: [resolve(root, "src/core/frontend/application/upload.ts")],
      bundle: true,
      platform: "node",
      format: "esm",
      target: "node22",
      outfile: compiledUpload,
    }),
  ]);
  pasteMod = await import(pathToFileURL(compiledPaste).href);
  storeMod = await import(pathToFileURL(compiledStore).href);
  hostRuntimeMod = await import(pathToFileURL(compiledRuntime).href);
  bridgeMod = await import(pathToFileURL(compiledBridge).href);
  dropHelpersMod = await import(pathToFileURL(compiledDropHelpers).href);
  uploadMod = await import(pathToFileURL(compiledUpload).href);
});

after(async () => {
  if (tempDir) {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("parsePastedPlainText extracts clean heading + body and ignores blank input", () => {
  assert.equal(pasteMod.parsePastedPlainText("   \n\t  "), null);

  const single = pasteMod.parsePastedPlainText("一条简单灵感便签");
  assert.deepEqual(single, {
    title: "一条简单灵感便签",
    text: "一条简单灵感便签",
  });

  const md = pasteMod.parsePastedPlainText("# 阶段 4C 想法\n第一行正文\n第二行正文");
  assert.deepEqual(md, {
    title: "阶段 4C 想法",
    text: "第一行正文\n第二行正文",
  });

  const headingWithBody = pasteMod.parsePastedPlainText("设计观察\n左翼减负后画布更透亮");
  assert.deepEqual(headingWithBody, {
    title: "设计观察",
    text: "左翼减负后画布更透亮",
  });

  const inlinePreamble = pasteMod.parsePastedPlainText(
    "【陛下】已通过下载视频、读取音轨并核对高清关键帧，提取出这条抖音视频里的全部 6 组提示词。视频来源：Leon 聊AI ## 📋 6 组提示词清单 ### 1. 妄想",
  );
  assert.equal(inlinePreamble?.title, "6 组提示词清单");
});

test("detectThinVideoLinkCard flags stub video links and leaves rich notes/links alone", () => {
  const stub = pasteMod.detectThinVideoLinkCard({
    kind: "link",
    title: "马斯克团队土豆姐的6句提示词",
    text: "快100倍、删一半代码 #我在抖音学ai #聊聊ai行业",
    link: {
      originalUrl: "https://www.douyin.com/video/123456",
      displayTitle: "马斯克团队土豆姐的6句提示词",
      description: "6招提示词简介",
    },
  });
  assert.ok(stub);
  assert.equal(pasteMod.shouldBlockThinVideoAction("任意指令", "提炼要点"), true);
  assert.equal(pasteMod.shouldBlockThinVideoAction("起个分类标签", "AI 整理"), false);
  assert.ok(pasteMod.buildExternalExtractPrompt([stub]).includes("https://www.douyin.com/video/123456"));

  const rich = pasteMod.detectThinVideoLinkCard({
    kind: "link",
    title: "长字幕视频",
    text: "这是一段完整的逐字稿内容。".repeat(20),
    link: { originalUrl: "https://www.bilibili.com/video/BV1xx411c7mD" },
  });
  assert.equal(rich, null);

  const nonVideo = pasteMod.detectThinVideoLinkCard({
    kind: "link",
    title: "官方文档",
    text: "简短摘要",
    link: { originalUrl: "https://example.com/docs" },
  });
  assert.equal(nonVideo, null);
});

test("computeFlowDropPoint converts pointer coords accurately under pan and zoom", () => {
  assert.deepEqual(
    pasteMod.computeFlowDropPoint(
      520,
      340,
      { left: 100, top: 40 },
      { x: 20, y: 50, zoom: 0.5 },
    ),
    { x: 800, y: 500 },
  );

  assert.deepEqual(
    pasteMod.computeFlowDropPoint(
      300,
      200,
      { left: 100, top: 100 },
      { x: -100, y: 0, zoom: 2 },
    ),
    { x: 150, y: 50 },
  );
});

test("filterUnsortedEntries excludes active board placements and sorts newest first", () => {
  const mk = (overrides) => ({
    id: "e1",
    path: "a.md",
    origin: "daily",
    kind: "note",
    title: "默认",
    rawBody: "",
    bodyMarkdown: "",
    createdAt: "2026-11-28 10:00",
    updatedAt: "2026-11-28 10:00",
    timestampMs: 100,
    dateKey: "2026-11-28",
    timeText: "10:00",
    period: "morning",
    status: "待整理",
    pinned: false,
    tags: [],
    imagePaths: [],
    ...overrides,
  });

  const entries = [
    mk({ id: "placed", sourceId: "src-on-board", status: "待整理", timestampMs: 900 }),
    mk({ id: "done-daily", origin: "daily", status: "已完成", timestampMs: 800 }),
    mk({ id: "in-progress-daily", origin: "daily", status: "整理中", timestampMs: 750 }),
    mk({ id: "board-unsorted", origin: "board", sourceId: "src-off", status: "待整理", timestampMs: 300 }),
    mk({ id: "daily-link", origin: "daily", kind: "link", sourceUrl: "https://obsidian.md", status: "待整理", timestampMs: 500 }),
    mk({ id: "daily-note", origin: "daily", kind: "note", status: "待整理", timestampMs: 700 }),
  ];

  const placedSet = new Set(["src-on-board"]);
  const all = pasteMod.filterUnsortedEntries(entries, placedSet, "all");
  assert.deepEqual(
    all.map((e) => e.id),
    ["daily-note", "daily-link", "board-unsorted"],
  );

  assert.deepEqual(
    pasteMod.filterUnsortedEntries(entries, placedSet, "link").map((e) => e.id),
    ["daily-link"],
  );
  assert.deepEqual(
    pasteMod.filterUnsortedEntries(entries, placedSet, "note").map((e) => e.id),
    ["daily-note", "board-unsorted"],
  );
});

test("VaultStore removing placement for stashing preserves .md note and undo restores placement", async () => {
  const vaultDir = join(tempDir, "stash-vault");
  const store = new storeMod.VaultStore(createDiskPort(vaultDir), {
    statePath: ".obsidian/plugins/youjula-workbench/state.json",
    notesRootDir: "Youjula Workbench/画板",
    attachmentsDir: "Youjula Workbench/attachments",
  });
  await store.ensureLoaded();

  const bRes = await store.execute({
    commandId: "cmd-b",
    generation: 1,
    expected: {},
    action: { type: "board.create", id: "board-1", title: "测试画板" },
  });
  assert.equal(bRes.status, "committed");

  const sRes = await store.execute({
    commandId: "cmd-s",
    generation: 1,
    expected: {},
    action: {
      type: "source.create",
      id: "src-1",
      kind: "note",
      title: "可收纳卡片",
      text: "拖回待整理后笔记仍在。",
    },
  });
  assert.equal(sRes.status, "committed");

  const pRes = await store.execute({
    commandId: "cmd-p",
    generation: 1,
    expected: { "board:board-1": 0, "source:src-1": 1 },
    action: {
      type: "layout.patch",
      boardId: "board-1",
      placements: [
        { id: "pl-1", boardId: "board-1", sourceId: "src-1", x: 120, y: 140, w: 300, h: 200 },
      ],
    },
  });
  assert.equal(pRes.status, "committed");

  const notePath = await store.ensureSourceNote("src-1");
  assert.ok(notePath);
  await stat(join(vaultDir, notePath));

  const rmRes = await store.execute({
    commandId: "cmd-rm",
    generation: 1,
    expected: { "board:board-1": pRes.revisions["board:board-1"] },
    action: {
      type: "layout.patch",
      boardId: "board-1",
      removePlacements: ["pl-1"],
    },
  });
  assert.equal(rmRes.status, "committed");
  assert.equal(store.snapshot().placements.length, 0);

  // Markdown file on disk MUST remain intact.
  const diskText = await readFile(join(vaultDir, notePath), "utf8");
  assert.match(diskText, /拖回待整理后笔记仍在/);

  // Undo restores placement cleanly.
  const undoRes = await store.execute({
    commandId: "cmd-undo",
    generation: 1,
    expected: { "board:board-1": rmRes.revisions["board:board-1"] },
    action: { type: "undo", targetId: "cmd-rm" },
  });
  assert.equal(undoRes.status, "committed");
  assert.equal(store.snapshot().placements.length, 1);
  assert.equal(store.snapshot().placements[0].id, "pl-1");
});

test("buildUnsortedCardViewModel preserves canvas card types and auto-compacts long links", () => {
  const mkEntry = (overrides) => ({
    id: "e-vm",
    path: "Youjula Workbench/画板/示例/demo.md",
    origin: "board",
    kind: "note",
    title: "默认标题",
    rawBody: "",
    bodyMarkdown: "第一行正文\n第二行正文",
    createdAt: "2026-11-28 23:00",
    updatedAt: "2026-11-28 23:00",
    timestampMs: 1000,
    dateKey: "2026-11-28",
    timeText: "23:00",
    period: "evening",
    status: "待整理",
    pinned: false,
    tags: [],
    imagePaths: [],
    ...overrides,
  });

  const noteVm = pasteMod.buildUnsortedCardViewModel(
    mkEntry({ title: "完整便签卡", bodyMarkdown: "第一段\n\n第二段保留换行" }),
    { id: "src-1", kind: "note", revision: 3 },
    { title: "完整便签卡", text: "第一段\n\n第二段保留换行" },
    "23:00",
  );
  assert.equal(noteVm.cardKind, "note");
  assert.equal(noteVm.bodyText, "第一段\n\n第二段保留换行");
  assert.equal(noteVm.versionLabel, "v3 · 共享原件");
  assert.equal(noteVm.compactLink, false);

  const citationVm = pasteMod.buildUnsortedCardViewModel(
    mkEntry({ kind: "citation", title: "AI 摘录 · 架构" }),
    { id: "src-2", kind: "citation", revision: 1 },
    { title: "AI 摘录 · 架构", text: "01 宿主架构一致" },
    "23:05",
  );
  assert.equal(citationVm.cardKind, "citation");
  assert.equal(citationVm.bodyText, "01 宿主架构一致");

  const castVm = pasteMod.buildUnsortedCardViewModel(
    mkEntry({ title: "Protagonist" }),
    { id: "src-3", kind: "cast", revision: 2 },
    { title: "Protagonist", text: "主角定位说明" },
    "23:06",
  );
  assert.equal(castVm.cardKind, "cast");

  const shortLinkVm = pasteMod.buildUnsortedCardViewModel(
    mkEntry({
      kind: "link",
      sourceUrl: "https://obsidian.md",
      title: "Obsidian 官网",
      bodyMarkdown: "简洁双链知识库。",
    }),
    { id: "src-link-short", kind: "link", revision: 1 },
    {
      title: "Obsidian 官网",
      link: {
        originalUrl: "https://obsidian.md",
        siteName: "obsidian.md",
        displayTitle: "Obsidian 官网",
        description: "简洁双链知识库。",
        imageIds: ["att-1"],
      },
    },
    "23:10",
  );
  assert.equal(shortLinkVm.cardKind, "link");
  assert.equal(shortLinkVm.compactLink, false);

  const longLinkVm = pasteMod.buildUnsortedCardViewModel(
    mkEntry({
      kind: "link",
      sourceUrl: "https://github.com/obsidianmd/obsidian-api",
      title: "GitHub - obsidianmd/obsidian-api",
    }),
    { id: "src-link-long", kind: "link", revision: 2 },
    {
      title: "GitHub - obsidianmd/obsidian-api",
      link: {
        originalUrl: "https://github.com/obsidianmd/obsidian-api",
        siteName: "GitHub",
        displayTitle: "GitHub - obsidianmd/obsidian-api",
        description:
          "这是一段非常长的网页摘要内容，用于验证当链接卡片简介超过七十个字时会自动折叠为仅保留主标题与站点的精简形态。",
        imageIds: ["att-1", "att-2"],
      },
    },
    "23:12",
  );
  assert.equal(longLinkVm.cardKind, "link");
  assert.equal(longLinkVm.compactLink, true);
  assert.equal(longLinkVm.imageCount, 2);
});

test("host-runtime emitHostResize delivers to active subscribers and isolates listener errors", () => {
  const calls = [];
  const unsub1 = hostRuntimeMod.subscribeHostResize(() => calls.push("a"));
  const unsubBad = hostRuntimeMod.subscribeHostResize(() => {
    throw new Error("boom");
  });
  const unsub2 = hostRuntimeMod.subscribeHostResize(() => calls.push("b"));

  hostRuntimeMod.emitHostResize();
  assert.deepEqual(calls, ["a", "b"]);

  unsub1();
  unsubBad();
  hostRuntimeMod.emitHostResize();
  assert.deepEqual(calls, ["a", "b", "b"]);
  unsub2();
});

test("ObsidianWorkspace caches cards/gesturePlacements references and fast-paths api() against VaultStore", async () => {
  const vaultDir = join(tempDir, "workspace-cache-vault");
  const store = new storeMod.VaultStore(createDiskPort(vaultDir), {
    statePath: ".obsidian/plugins/youjula-workbench/state.json",
    notesRootDir: "Youjula Workbench/画板",
    attachmentsDir: "Youjula Workbench/attachments",
  });
  await store.ensureLoaded();

  const workspace = new bridgeMod.ObsidianWorkspace(store);
  const session = await workspace.api("session");
  assert.equal(session.workspaceId, store.workspaceId);

  const bRes = await workspace.api("commands", {
    commandId: "cmd-ws-board",
    generation: 1,
    expected: {},
    action: { type: "board.create", id: "board-ws", title: "缓存测试画板" },
  });
  assert.equal(bRes.status, "committed");

  const lookedUp = await workspace.api("commands/cmd-ws-board");
  assert.equal(lookedUp?.status, "committed");
  assert.equal(await workspace.api("commands/non-existent-id"), null);

  await assert.rejects(
    () => workspace.api("commands", { invalid: true }),
    /Error|Command|expected|action/i,
  );

  // Fallback endpoint still routes to VaultStore.handleFetch
  const attachments = await workspace.api("attachments");
  assert.deepEqual(attachments, []);

  // Create a source & placement, refresh workspace, verify reference caching
  await workspace.api("commands", {
    commandId: "cmd-ws-src",
    generation: 1,
    expected: {},
    action: {
      type: "source.create",
      id: "src-ws-1",
      kind: "note",
      title: "缓存卡",
      text: "正文",
    },
  });
  await workspace.api("commands", {
    commandId: "cmd-ws-pl",
    generation: 1,
    expected: { "board:board-ws": 0, "source:src-ws-1": 1 },
    action: {
      type: "layout.patch",
      boardId: "board-ws",
      placements: [
        { id: "pl-ws-1", boardId: "board-ws", sourceId: "src-ws-1", x: 10, y: 20, w: 300, h: 200 },
      ],
    },
  });

  await workspace.refresh();
  workspace.switchBoard("board-ws");

  const gp1 = workspace.gesturePlacements;
  const gp2 = workspace.gesturePlacements;
  assert.equal(gp1, gp2);

  const cards1 = workspace.cards;
  const cards2 = workspace.cards;
  assert.equal(cards1, cards2);
  assert.equal(cards1.length, 1);
  assert.equal(cards1[0].id, "pl-ws-1");

  // Mutating geometryGeneration invalidates both caches
  workspace.geometryGeneration++;
  const gp3 = workspace.gesturePlacements;
  const cards3 = workspace.cards;
  assert.notEqual(gp3, gp1);
  assert.notEqual(cards3, cards1);
  assert.equal(workspace.cards, cards3);

  // Switching board invalidates cards cache
  workspace.switchBoard("other-board");
  const cardsOther = workspace.cards;
  assert.notEqual(cardsOther, cards3);
  assert.equal(cardsOther.length, 0);

  // ViewportHost contract members
  assert.equal(typeof workspace.previewViewportSilent, "function");
  assert.equal(typeof workspace.subscribeViewport, "function");
  assert.equal(typeof workspace.viewportSyncNonce, "number");
});

test("hasPendingLinkAutoSize tracks newly imported links until cancelled and Canvas.tsx gates virtualization & versionId memo", async () => {
  const linkImportPath = resolve(
    root,
    "src/core/domain.ts",
  );
  const compiledLinkImport = join(tempDir, "link-import.mjs");
  await esbuild.build({
    entryPoints: [linkImportPath],
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    outfile: compiledLinkImport,
  });
  const linkImportMod = await import(pathToFileURL(compiledLinkImport).href);

  const w = {
    active: "board-1",
    gestureEpoch: 0,
    state: { boards: [], sources: [], versions: [], placements: [], relations: [], views: [] },
    writable: true,
    busy: false,
    error: "",
    rejectedDrafts: [],
    drafts: new Map(),
    async api() {
      return null;
    },
    async run(action, _expected, _history, committed) {
      const revisions =
        action.type === "source.create"
          ? { [`source:${action.id}`]: 1 }
          : { [`board:${action.boardId}`]: 1 };
      const res = { commandId: "cmd", generation: 1, status: "committed", revisions };
      committed?.(res);
      return res;
    },
    fail(err) {
      this.error = String(err);
    },
    notify() {},
  };

  const job = new linkImportMod.LinkImport("https://obsidian.md", {
    boardId: "board-1",
    boardRevision: 0,
    x: 1610,
    y: 36,
  });
  assert.equal(linkImportMod.hasPendingLinkAutoSize(w, [{ id: job.placementId }]), false);

  await job.resume(w);
  assert.equal(job.done, true);
  assert.equal(linkImportMod.hasPendingLinkAutoSize(w, [{ id: job.placementId }]), true);
  assert.equal(linkImportMod.hasPendingLinkAutoSize(w, [{ id: "other-card" }]), false);

  linkImportMod.cancelLinkAutoSize(w, job.placementId);
  assert.equal(linkImportMod.hasPendingLinkAutoSize(w, [{ id: job.placementId }]), false);

  const canvasSource = await readFile(
    resolve(root, "src/core/frontend/adapters/reactflow/Canvas.tsx"),
    "utf8",
  );
  assert.match(canvasSource, /display\.length > 180/);
  assert.match(canvasSource, /hasPendingLinkAutoSize\(w, display\)/);
  assert.match(canvasSource, /prev\.data\.card\.versionId === next\.data\.card\.versionId/);
});

test("normalizePinnedPaletteTools deduplicates, enforces min-1 & allowlist, and preserves upgrade path", () => {
  assert.deepEqual(
    hostRuntimeMod.normalizePinnedPaletteTools(
      ["checklist", "link", "link", "bogus", "frame"],
      true,
      hostRuntimeMod.AVAILABLE_PALETTE_TOOL_IDS_3A,
      hostRuntimeMod.DEFAULT_PINNED_PALETTE_TOOLS_3A,
    ),
    ["link", "frame"],
  );
  assert.deepEqual(
    hostRuntimeMod.normalizePinnedPaletteTools(["invalid"], true),
    ["note"],
  );
  // Uncustomized老用户自动切换新默认值（即使设置文件曾被全量回写）
  assert.deepEqual(
    hostRuntimeMod.normalizePinnedPaletteTools(
      ["note", "link", "frame", "media"],
      false,
      hostRuntimeMod.VISIBLE_PALETTE_TOOL_IDS,
      ["note", "checklist", "link", "column", "media"],
    ),
    ["note", "checklist", "link", "column", "media"],
  );
  // Customized用户保持自选顺序
  assert.deepEqual(
    hostRuntimeMod.normalizePinnedPaletteTools(
      ["frame", "note"],
      true,
      hostRuntimeMod.VISIBLE_PALETTE_TOOL_IDS,
      ["note", "checklist", "link", "column", "media"],
    ),
    ["frame", "note"],
  );
  // 隐藏的 legacy cast 工具不再出现在默认可见工具集
  assert.equal(hostRuntimeMod.VISIBLE_PALETTE_TOOL_IDS.includes("cast"), false);
  assert.deepEqual(
    hostRuntimeMod.normalizePinnedPaletteTools(["cast", "note"], true),
    ["note"],
  );
  assert.deepEqual(
    hostRuntimeMod.DEFAULT_PINNED_PALETTE_TOOLS_3B,
    ["note", "checklist", "link", "column", "media"],
  );
  assert.deepEqual(
    hostRuntimeMod.DEFAULT_PINNED_PALETTE_TOOLS_4,
    ["note", "checklist", "link", "column", "subboard", "media"],
  );
  assert.deepEqual(
    hostRuntimeMod.DEFAULT_PINNED_PALETTE_TOOLS_5,
    ["note", "checklist", "live-frame", "link", "column", "subboard", "media"],
  );
  assert.deepEqual(
    hostRuntimeMod.DEFAULT_PINNED_PALETTE_TOOLS_6,
    ["note", "checklist", "live-frame", "link", "column"],
  );
  assert.deepEqual(
    hostRuntimeMod.DEFAULT_SETTINGS.pinnedPaletteTools,
    hostRuntimeMod.DEFAULT_PINNED_PALETTE_TOOLS_6,
  );
  assert.deepEqual(
    hostRuntimeMod.normalizePinnedPaletteTools(undefined, false),
    hostRuntimeMod.DEFAULT_PINNED_PALETTE_TOOLS_6,
  );
  assert.deepEqual(
    hostRuntimeMod.normalizePinnedPaletteTools(["subboard", "note"], true),
    ["subboard", "note"],
  );
  assert.deepEqual(
    hostRuntimeMod.normalizeUnsortedOrder(["  a.md  ", "", "b.md", "a.md"]),
    ["a.md", "b.md"],
  );
});

test("resolveLayerCategory maps all card kinds into 6 content layers and project() guards missing sources", async () => {
  const compiledDomain = join(tempDir, "domain-layers.mjs");
  await esbuild.build({
    entryPoints: [resolve(root, "src/core/domain.ts")],
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    outfile: compiledDomain,
  });
  const domainMod = await import(pathToFileURL(compiledDomain).href);

  assert.equal(domainMod.resolveLayerCategory("note"), "note");
  assert.equal(domainMod.resolveLayerCategory("readonly-text"), "note");
  assert.equal(domainMod.resolveLayerCategory("checklist"), "note");
  assert.equal(domainMod.resolveLayerCategory("link"), "link");
  assert.equal(domainMod.resolveLayerCategory("image"), "media");
  assert.equal(domainMod.resolveLayerCategory("audio"), "media");
  assert.equal(domainMod.resolveLayerCategory("video"), "media");
  assert.equal(domainMod.resolveLayerCategory("document"), "media");
  assert.equal(domainMod.resolveLayerCategory("citation"), "citation");
  assert.equal(domainMod.resolveLayerCategory("frame"), "frame");
  assert.equal(domainMod.resolveLayerCategory("cast"), "cast");

  const projected = domainMod.project(
    {
      boards: [{ id: "b1", title: "板", revision: 1 }],
      sources: [{ id: "s1", kind: "note", revision: 1, versionId: "v1" }],
      versions: [{ id: "v1", sourceId: "s1", title: "正常卡", text: "正文" }],
      placements: [
        { id: "p-ok", boardId: "b1", sourceId: "s1", x: 0, y: 0, w: 200, h: 140 },
        { id: "p-orphan", boardId: "b1", sourceId: "missing-source", x: 50, y: 50, w: 200, h: 140 },
      ],
      relations: [],
      views: [],
    },
    "b1",
  );
  assert.deepEqual(
    projected.map((c) => c.id),
    ["p-ok"],
  );
});

test("ObsidianWorkspace undo() stays unblocked after trash/restore and trash/empty with orphan purge", async () => {
  const vaultDir = join(tempDir, "workspace-trash-undo-vault");
  const store = new storeMod.VaultStore(createDiskPort(vaultDir), {
    statePath: ".obsidian/plugins/youjula-workbench/state.json",
    notesRootDir: "Youjula Workbench/画板",
    attachmentsDir: "Youjula Workbench/attachments",
  });
  await store.ensureLoaded();

  const workspace = new bridgeMod.ObsidianWorkspace(store);
  workspace.token = store.token;
  workspace.workspaceId = store.workspaceId;
  await workspace.api("commands", {
    commandId: "cmd-tu-board",
    generation: 1,
    expected: {},
    action: { type: "board.create", id: "board-tu", title: "撤销保护画板" },
  });
  await workspace.refresh();
  workspace.writable = true;
  assert.equal(workspace.openBoard("board-tu"), true);

  await workspace.createCard("note", 40, 40, "卡片A", "正文A");
  await workspace.createCard("note", 380, 40, "卡片B", "正文B");
  const cardA = workspace.cards.find((c) => c.title === "卡片A");
  const cardB = workspace.cards.find((c) => c.title === "卡片B");
  assert.ok(cardA && cardB, `Expected cardA & cardB; error=${workspace.error}`);

  await workspace.remove([cardA.id], [], { trashReason: "delete" });
  await workspace.remove([cardB.id], [], { trashReason: "delete" });
  const trashList = await workspace.api("trash");
  const trashEntryA = trashList.find((item) => item.placement.id === cardA.id);
  assert.ok(trashEntryA);

  // Restoring card A prunes its delete/create commands from history; Ctrl+Z undoes card B cleanly!
  await workspace.api("trash/restore", {
    trashId: trashEntryA.trashId,
    fallbackBoardId: "board-tu",
  });
  await workspace.undo(false);
  assert.equal(workspace.rejectedDrafts.length, 0);
  assert.equal(workspace.canNavigate(), true);
  assert.equal(
    workspace.cards.some((c) => c.id === cardB.id),
    true,
    "Undo after restoring another card from Trash should undo card B without rejecting",
  );

  // Deleting card A again and emptying with orphan purge prunes purged command IDs cleanly
  await workspace.remove([cardA.id], [], { trashReason: "delete" });
  const emptyRes = await workspace.api("trash/empty", { trashOrphanNotes: true });
  assert.ok((emptyRes.purgedCommandIds?.length ?? 0) > 0);
  assert.equal(workspace.history.some((id) => emptyRes.purgedCommandIds.includes(id)), false);

  await workspace.undo(false);
  assert.equal(workspace.rejectedDrafts.length, 0);
  assert.equal(workspace.canNavigate(), true);
});

test("Checklist markdown parser and Column stack reflow behave deterministically across contracts", async () => {
  const compiledDomain = join(tempDir, "domain-3b.mjs");
  const compiledContracts = join(tempDir, "contracts-3b.mjs");
  const compiledClip = join(tempDir, "clip-3b.mjs");
  await Promise.all([
    esbuild.build({
      entryPoints: [resolve(root, "src/core/domain.ts")],
      bundle: true,
      platform: "node",
      format: "esm",
      target: "node22",
      outfile: compiledDomain,
    }),
    esbuild.build({
      entryPoints: [resolve(root, "src/core/shared/contracts/commands.ts")],
      bundle: true,
      platform: "node",
      format: "esm",
      target: "node22",
      outfile: compiledContracts,
    }),
    esbuild.build({
      entryPoints: [resolve(root, "src/core/frontend/application/collectionClipboard.ts")],
      bundle: true,
      platform: "node",
      format: "esm",
      target: "node22",
      outfile: compiledClip,
    }),
  ]);
  const domainMod = await import(pathToFileURL(compiledDomain).href);
  const contractsMod = await import(pathToFileURL(compiledContracts).href);
  const clipMod = await import(pathToFileURL(compiledClip).href);

  const md = "说明行\n- [ ] 第一项\n* [X] 第二项\n保留末尾";
  const parsed = domainMod.parseChecklistMarkdown(md);
  assert.equal(parsed.length, 4);
  assert.deepEqual(
    parsed.map((l) => l.type),
    ["note", "item", "item", "note"],
  );
  assert.equal(parsed[1].checked, false);
  assert.equal(parsed[2].checked, true);
  assert.equal(
    domainMod.serializeChecklistMarkdown(parsed),
    "说明行\n- [ ] 第一项\n- [x] 第二项\n保留末尾",
  );
  assert.deepEqual(domainMod.summarizeChecklist(md), {
    total: 2,
    done: 1,
    items: [
      { checked: false, text: "第一项" },
      { checked: true, text: "第二项" },
    ],
  });

  const colA = {
    id: "col-a",
    boardId: "b",
    sourceId: "",
    frame: { schemaVersion: 1, title: "A列", layout: "column" },
    x: 100,
    y: 100,
    w: 360,
    h: 420,
  };
  const colB = {
    id: "col-b",
    boardId: "b",
    sourceId: "",
    frame: { schemaVersion: 1, title: "B列", layout: "column" },
    x: 600,
    y: 100,
    w: 360,
    h: 220,
  };
  const m1 = { id: "m1", boardId: "b", sourceId: "s1", frameId: "col-a", x: 10, y: 300, w: 200, h: 120 };
  const m2 = { id: "m2", boardId: "b", sourceId: "s2", frameId: "col-a", x: 50, y: 120, w: 250, h: 150 };
  const stacked = domainMod.computeColumnStackLayout(colA, [m1, m2]);
  assert.deepEqual(
    stacked.members.map((m) => ({ id: m.id, x: m.x, y: m.y, w: m.w })),
    [
      { id: "m2", x: 114, y: 156, w: 332 },
      { id: "m1", x: 114, y: 314, w: 332 },
    ],
  );
  assert.equal(stacked.column.h, 56 + 150 + 8 + 120 + 16);

  // Moving m2 from col-a to col-b reflows both col-a and col-b
  const movedDelta = domainMod.applyColumnReflow(
    [stacked.column, colB, ...stacked.members],
    [{ ...stacked.members[0], frameId: "col-b", x: 620, y: 160 }],
  );
  const movedColA = movedDelta.find((p) => p.id === "col-a");
  const movedColB = movedDelta.find((p) => p.id === "col-b");
  assert.equal(movedColA?.h, 220);
  assert.equal(movedColB?.h, 222);

  // computeChecklistHeight tight content fitting & clamping
  assert.equal(domainMod.computeChecklistHeight(""), 148);
  assert.equal(domainMod.computeChecklistHeight("- [ ] "), 149);
  assert.equal(domainMod.computeChecklistHeight("- [ ] A\n- [ ] B"), 187);
  assert.equal(domainMod.computeChecklistHeight("- [ ] A\n- [ ] B\n- [ ] C"), 225);
  assert.equal(
    domainMod.computeChecklistHeight(
      Array.from({ length: 20 }, (_, i) => `- [ ] 第${i}项`).join("\n"),
    ),
    520,
  );

  // columnWidthBounds, columnHeightBounds & bounded resizeColumnWithMembers
  assert.deepEqual(domainMod.columnWidthBounds([]), { minWidth: 280, maxWidth: 680 });
  assert.deepEqual(domainMod.columnWidthBounds([260]), { minWidth: 288, maxWidth: 680 });
  assert.deepEqual(domainMod.columnHeightBounds([]), { minHeight: 220, maxHeight: 560 });

  const widthOnlyResize = domainMod.resizeColumnWithMembers(
    stacked.column,
    stacked.members,
    { x: stacked.column.x, y: stacked.column.y, w: 500, h: stacked.column.h },
  );
  assert.deepEqual(
    widthOnlyResize.members.map((m) => ({ id: m.id, w: m.w, h: m.h })),
    [
      { id: "m2", w: 472, h: 150 },
      { id: "m1", w: 472, h: 120 },
    ],
  );
  assert.equal(widthOnlyResize.column.h, stacked.column.h);

  const tallerResize = domainMod.resizeColumnWithMembers(
    stacked.column,
    stacked.members,
    { x: stacked.column.x, y: stacked.column.y, w: 480, h: 620 },
  );
  // chromeH = 56 + 16 + 8 = 80 -> targetSumH = 540 (2x of 270 -> m2: 300, m1: 240)
  assert.deepEqual(
    tallerResize.members.map((m) => ({ id: m.id, w: m.w, h: m.h })),
    [
      { id: "m2", w: 452, h: 300 },
      { id: "m1", w: 452, h: 240 },
    ],
  );
  assert.equal(tallerResize.column.h, 620);

  const shrinkWithFloors = domainMod.resizeColumnWithMembers(
    stacked.column,
    stacked.members,
    { x: stacked.column.x, y: stacked.column.y, w: 360, h: 320 },
    { minHeights: { m2: 140, m1: 80 } },
  );
  assert.ok(shrinkWithFloors.members[0].h >= 140);
  assert.ok(shrinkWithFloors.members[1].h >= 80);
  assert.equal(
    shrinkWithFloors.members[0].h + shrinkWithFloors.members[1].h,
    240,
  );
  assert.equal(shrinkWithFloors.column.h, 320);

  // FixedHeights (link + checklist) stay intact while flexible members scale and column width clamps [280, 680]
  const fixedAndFlexResize = domainMod.resizeColumnWithMembers(
    stacked.column,
    stacked.members,
    { x: stacked.column.x, y: stacked.column.y, w: 900, h: 900 },
    {
      minWidth: 288,
      maxWidth: 680,
      minHeights: { m1: 100 },
      maxHeights: { m1: 560 },
      fixedHeights: { m2: 310 },
    },
  );
  assert.equal(fixedAndFlexResize.column.w, 680);
  assert.equal(fixedAndFlexResize.members[0].w, 652);
  assert.equal(fixedAndFlexResize.members[0].h, 310);
  assert.equal(fixedAndFlexResize.members[1].h, 510);
  assert.equal(fixedAndFlexResize.column.h, 56 + 310 + 8 + 510 + 16);

  const emptyColTooSmall = domainMod.resizeColumnWithMembers(
    colB,
    [],
    { x: colB.x, y: colB.y, w: 180, h: 150 },
  );
  assert.equal(emptyColTooSmall.column.w, 280);
  assert.equal(emptyColTooSmall.column.h, 220);

  const emptyColTooBig = domainMod.resizeColumnWithMembers(
    colB,
    [],
    { x: colB.x, y: colB.y, w: 800, h: 900 },
  );
  assert.equal(emptyColTooBig.column.w, 680);
  assert.equal(emptyColTooBig.column.h, 560);

  // Contracts and clipboard allow layout: "column" | "free" and reject invalid keys/values
  assert.doesNotThrow(() =>
    contractsMod.validateCommand({
      commandId: "cmd-good-layout",
      generation: 1,
      expected: {},
      action: {
        type: "layout.patch",
        boardId: "b",
        placements: [
          {
            id: "f1",
            boardId: "b",
            sourceId: "",
            frame: { schemaVersion: 1, title: "栏", layout: "column" },
            x: 0,
            y: 0,
            w: 360,
            h: 220,
          },
        ],
      },
    }),
  );
  assert.throws(
    () =>
      contractsMod.validateCommand({
        commandId: "cmd-bad-layout",
        generation: 1,
        expected: {},
        action: {
          type: "layout.patch",
          boardId: "b",
          placements: [
            {
              id: "f1",
              boardId: "b",
              sourceId: "",
              frame: { schemaVersion: 1, title: "X", layout: "grid" },
              x: 0,
              y: 0,
              w: 300,
              h: 300,
            },
          ],
        },
      }),
    /Invalid Frame layout/,
  );
  assert.throws(
    () =>
      contractsMod.validateCommand({
        commandId: "cmd-bad-frame-key",
        generation: 1,
        expected: {},
        action: {
          type: "layout.patch",
          boardId: "b",
          placements: [
            {
              id: "f1",
              boardId: "b",
              sourceId: "",
              frame: { schemaVersion: 1, title: "X", layout: "free", extraKey: 1 },
              x: 0,
              y: 0,
              w: 300,
              h: 300,
            },
          ],
        },
      }),
    /Invalid Frame field/,
  );

  const captured = clipMod.captureCollection(
    { boards: [], sources: [], versions: [], placements: [colA], relations: [], views: [] },
    "b",
    ["col-a"],
    "ws",
  );
  assert.ok(captured);
  const okClip = clipMod.parseCollection(JSON.stringify(captured));
  assert.equal(okClip?.placements[0].frame?.layout, "column");
  assert.throws(
    () =>
      clipMod.parseCollection(
        JSON.stringify({
          marker: clipMod.COLLECTION_MARKER,
          format: 1,
          workspaceId: "ws",
          boardId: "b",
          placements: [
            { ...colA, frame: { schemaVersion: 1, title: "坏", layout: "grid" } },
          ],
          relations: [],
        }),
      ),
    /节点集合格式无效/,
  );
});

test("ObsidianWorkspace supports checklist flush+title and column auto-stacking with 1-step Undo", async () => {
  const vaultDir = join(tempDir, "workspace-3b-vault");
  const port = createDiskPort(vaultDir);
  const store = new storeMod.VaultStore(port, {
    statePath: ".obsidian/plugins/youjula-workbench/state.json",
    notesRootDir: "Youjula Workbench/画板",
    attachmentsDir: "Youjula Workbench/attachments",
  });
  await store.ensureLoaded();

  const workspace = new bridgeMod.ObsidianWorkspace(store);
  workspace.token = store.token;
  workspace.workspaceId = store.workspaceId;
  await workspace.api("commands", {
    commandId: "cmd-3b-board",
    generation: 1,
    expected: {},
    action: { type: "board.create", id: "board-3b", title: "Phase3B验证" },
  });
  await workspace.refresh();
  workspace.writable = true;
  assert.equal(workspace.openBoard("board-3b"), true);

  await workspace.createFrame(80, 80, "column");
  const col = workspace.cards.find((c) => c.frame?.layout === "column");
  assert.ok(col, "Expected created column frame");

  await workspace.createCard("checklist", 94, 136, "发布清单", "- [ ] 初始化", {
    frameId: col.id,
  });
  await workspace.createCard("note", 94, 400, "补充备注", "紧跟清单", {
    frameId: col.id,
  });

  const colAfterAdd = workspace.cards.find((c) => c.id === col.id);
  const checklistCard = workspace.cards.find((c) => c.kind === "checklist");
  const noteCard = workspace.cards.find((c) => c.title === "补充备注");
  assert.ok(colAfterAdd && checklistCard && noteCard);
  assert.equal(checklistCard.frameId, col.id);
  assert.equal(noteCard.frameId, col.id);
  assert.equal(checklistCard.w, 332);
  assert.equal(checklistCard.h, 149);
  assert.equal(noteCard.w, 332);
  assert.equal(noteCard.y, checklistCard.y + checklistCard.h + 8);
  assert.equal(colAfterAdd.h, 56 + 149 + 8 + 200 + 16);

  // Edit checklist body + title cleanly before flush() -> body flushes before title
  workspace.edit(checklistCard, "- [x] 初始化完成");
  workspace.editTitle(checklistCard, "发布清单 v2");
  await workspace.flush();
  assert.equal(workspace.error, "");
  const updatedChecklist = workspace.cards.find((c) => c.id === checklistCard.id);
  assert.equal(updatedChecklist?.title, "发布清单 v2");
  assert.equal(updatedChecklist?.text, "- [x] 初始化完成");

  const mdPath = store.getSourceNotePath(checklistCard.sourceId);
  assert.ok(mdPath);
  const diskMd = await port.readText(mdPath);
  assert.match(diskMd, /# 发布清单 v2/);
  assert.match(diskMd, /- \[x\] 初始化完成/);

  // Remove 2nd card shrinks column (56 + 149 + 16 = 221); 1-step Undo restores both 2nd card and taller column height
  await workspace.remove([noteCard.id], [], { trashReason: "delete" });
  const colAfterRemove = workspace.cards.find((c) => c.id === col.id);
  assert.equal(colAfterRemove?.h, 56 + 149 + 16);

  await workspace.undo(false);
  assert.equal(workspace.cards.some((c) => c.id === noteCard.id), true);
  assert.equal(workspace.cards.find((c) => c.id === col.id)?.h, 56 + 149 + 8 + 200 + 16);

  // Clean sequential Undo across title rename + body edit on checklist card (zero Undo target changed rejection)
  await workspace.undo(false);
  assert.equal(workspace.error, "");
  assert.equal(workspace.rejectedDrafts.length, 0);
  assert.equal(workspace.cards.find((c) => c.id === checklistCard.id)?.title, "发布清单");
  assert.equal(workspace.cards.find((c) => c.id === checklistCard.id)?.text, "- [x] 初始化完成");

  await workspace.undo(false);
  assert.equal(workspace.error, "");
  assert.equal(workspace.rejectedDrafts.length, 0);
  assert.equal(workspace.canNavigate(), true);
  assert.equal(workspace.cards.find((c) => c.id === checklistCard.id)?.text, "- [ ] 初始化");

  // buildUnsortedCardViewModel recognizes checklist entries
  const vm = pasteMod.buildUnsortedCardViewModel({
    id: "unsorted-cl-1",
    path: "tmp/cl.md",
    origin: "daily",
    kind: "checklist",
    title: "线索清单",
    rawBody: "- [x] A\n- [ ] B",
    bodyMarkdown: "- [x] A\n- [ ] B",
    createdAt: "2026-11-29 10:00",
    updatedAt: "2026-11-29 10:00",
    timestampMs: 1,
    dateKey: "2026-11-29",
    timeText: "10:00",
    period: "morning",
    status: "待整理",
    pinned: false,
    tags: [],
    imagePaths: [],
  });
  assert.equal(vm.cardKind, "checklist");
});

test("ObsidianWorkspace cards.create passes expected board revision on non-zero revisions with 1-step Undo/Redo", async () => {
  const vaultDir = join(tempDir, "workspace-cards-create-vault");
  const port = createDiskPort(vaultDir);
  const store = new storeMod.VaultStore(port, {
    statePath: ".obsidian/plugins/youjula-workbench/state.json",
    notesRootDir: "Youjula Workbench/画板",
    attachmentsDir: "Youjula Workbench/attachments",
  });
  await store.ensureLoaded();

  const workspace = new bridgeMod.ObsidianWorkspace(store);
  workspace.token = store.token;
  workspace.workspaceId = store.workspaceId;
  await workspace.api("commands", {
    commandId: "cmd-cc-board",
    generation: 1,
    expected: {},
    action: { type: "board.create", id: "board-cc", title: "CardsCreate验证" },
  });
  await workspace.refresh();
  workspace.writable = true;
  assert.equal(workspace.openBoard("board-cc"), true);

  // Advance board revision past 0 before testing cards.create
  await workspace.createCard("note", 100, 100, "先导卡片", "推进画板版本号");
  const revBefore = workspace.state.boards.find((b) => b.id === "board-cc")?.revision ?? 0;
  assert.ok(revBefore > 0, `Expected non-zero board revision before cards.create, got ${revBefore}`);

  const s1 = "src-cc-1";
  const s2 = "src-cc-2";
  const p1 = "plc-cc-1";
  const p2 = "plc-cc-2";
  const res = await workspace.run(
    {
      type: "cards.create",
      boardId: "board-cc",
      items: [
        {
          id: s1,
          kind: "note",
          title: "AI 要点一",
          text: "第一段摘录正文",
          placement: { id: p1, boardId: "board-cc", sourceId: s1, x: 460, y: 100, w: 320, h: 200 },
        },
        {
          id: s2,
          kind: "note",
          title: "AI 要点二",
          text: "第二段摘录正文",
          placement: { id: p2, boardId: "board-cc", sourceId: s2, x: 460, y: 324, w: 320, h: 200 },
        },
      ],
    },
    undefined,
    true,
  );
  assert.equal(res?.status, "committed");
  assert.equal(workspace.error, "");
  assert.equal(workspace.cards.find((c) => c.id === p1)?.title, "AI 要点一");
  assert.equal(workspace.cards.find((c) => c.id === p2)?.text, "第二段摘录正文");

  await workspace.undo(false);
  assert.equal(workspace.error, "");
  assert.equal(workspace.cards.some((c) => c.id === p1 || c.id === p2), false);

  await workspace.undo(true);
  assert.equal(workspace.error, "");
  assert.equal(workspace.cards.some((c) => c.id === p1), true);
  assert.equal(workspace.cards.some((c) => c.id === p2), true);

  // relations reference caching, peekTitleDraft zero-allocation guard, and coalesced saveView
  const rel1 = workspace.relations;
  const rel2 = workspace.relations;
  assert.equal(rel1, rel2);

  workspace.titleDrafts.clear();
  const p1Card = workspace.cards.find((c) => c.id === p1);
  assert.ok(p1Card);
  const peeked = workspace.peekTitleDraft(p1Card);
  assert.equal(peeked.value, "AI 要点一");
  assert.equal(peeked.dirty, false);
  assert.equal(workspace.titleDrafts.size, 0, "peekTitleDraft must not allocate TitleDraft entries");

  workspace.previewViewportSilent({ x: 120, y: 240, zoom: 0.9 });
  workspace.previewViewportSilent({ x: 180, y: 310, zoom: 1.15 });
  await workspace.saveView();
  await store.flushPendingSave();
  assert.equal(workspace.view.x, 180);
  assert.equal(workspace.view.y, 310);
  assert.equal(workspace.view.zoom, 1.15);
  assert.equal(store.getViewRevision(workspace.view.id) >= 1, true);
});

test("multi-leaf host runtime survives closing sibling leaf, pruned-ledger undo stays navigable, and uploadAttachment writes directly", async () => {
  const leaf1 = { contains(el) { return el === leaf1; } };
  const leaf2 = { contains(el) { return el === leaf2; } };
  const opened = [];
  const unreg1 = hostRuntimeMod.registerHostRuntime(
    leaf1,
    async () => new Response(JSON.stringify({ leaf: 1 }), { status: 200 }),
    async (id) => { opened.push(`1:${id}`); },
  );
  const unreg2 = hostRuntimeMod.registerHostRuntime(
    leaf2,
    async () => new Response(JSON.stringify({ leaf: 2 }), { status: 200 }),
    async (id) => { opened.push(`2:${id}`); },
  );
  try {
    hostRuntimeMod.activateHostRuntime(leaf1);
    assert.equal((await (await hostRuntimeMod.hostFetch("/api/ping")).json()).leaf, 1);
    unreg1();
    assert.equal((await (await hostRuntimeMod.hostFetch("/api/ping")).json()).leaf, 2);
    await hostRuntimeMod.hostOpenSourceNote("src-2");
    assert.deepEqual(opened, ["2:src-2"]);
  } finally {
    unreg1();
    unreg2();
  }

  const vaultDir = join(tempDir, "workspace-phase2-regression");
  const port = createDiskPort(vaultDir);
  const store = new storeMod.VaultStore(port, {
    statePath: ".obsidian/plugins/youjula-workbench/state.json",
    notesRootDir: "Youjula Workbench/画板",
    attachmentsDir: "Youjula Workbench/attachments",
  });
  await store.ensureLoaded();
  const workspace = new bridgeMod.ObsidianWorkspace(store);
  workspace.token = store.token;
  workspace.workspaceId = store.workspaceId;
  await workspace.api("commands", {
    commandId: "cmd-reg-board",
    generation: 1,
    expected: {},
    action: { type: "board.create", id: "board-reg", title: "Phase2回归" },
  });
  await workspace.refresh();
  workspace.writable = true;
  assert.equal(workspace.openBoard("board-reg"), true);

  // Attempting to undo an evicted command must drop the stale ID without locking navigation
  workspace.history.push("evicted-missing-command-id");
  await workspace.undo(false);
  assert.equal(workspace.history.includes("evicted-missing-command-id"), false);
  assert.equal(workspace.rejectedDrafts.length, 0);
  assert.equal(workspace.canNavigate(), true);

  // Direct attachment upload stores bytes in VaultStore without base64 JSON round-trip
  const pngBytes = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  ]);
  const uploaded = await workspace.uploadAttachment(pngBytes, "direct.png");
  assert.match(uploaded.id, /^[a-f0-9]{64}$/);
  assert.equal(
    store.listAttachments().some((a) => a.id === uploaded.id && a.name === "direct.png"),
    true,
  );

  // Universal card title rename works across note & image cards, preserves attachments, and renames .md files
  await workspace.createCard("note", 80, 80, "旧便签名称", "便签正文内容");
  const createdNoteCard = workspace.cards.find((c) => c.title === "旧便签名称");
  assert.ok(createdNoteCard);
  const oldNotePath = store.getSourceNotePath(createdNoteCard.sourceId);
  assert.ok(oldNotePath);
  workspace.editTitle(createdNoteCard, "新便签名称");
  assert.equal(await workspace.saveTitle(createdNoteCard), true);
  assert.equal(
    workspace.cards.find((c) => c.id === createdNoteCard.id)?.title,
    "新便签名称",
  );
  const renamedNotePath = store.getSourceNotePath(createdNoteCard.sourceId);
  assert.ok(renamedNotePath && renamedNotePath.includes("新便签名称.md"));
  assert.equal(await port.exists(oldNotePath), false);
  assert.equal(await port.exists(renamedNotePath), true);

  const imgSourceId = "src-rename-img";
  const imgPlacementId = "plc-rename-img";
  await workspace.run({
    type: "source.create",
    id: imgSourceId,
    kind: "image",
    title: "原始图片名.png",
    text: "图片描述",
    attachmentId: uploaded.id,
  });
  await workspace.run({
    type: "layout.patch",
    boardId: "board-reg",
    placements: [
      {
        id: imgPlacementId,
        boardId: "board-reg",
        sourceId: imgSourceId,
        x: 420,
        y: 80,
        w: 320,
        h: 220,
      },
    ],
  });
  const imgCard = workspace.cards.find((c) => c.id === imgPlacementId);
  assert.ok(imgCard);
  const oldImgNotePath = store.getSourceNotePath(imgSourceId);
  workspace.editTitle(imgCard, "重命名图片卡片");
  assert.equal(await workspace.saveTitle(imgCard), true);
  const updatedImgCard = workspace.cards.find((c) => c.id === imgPlacementId);
  assert.equal(updatedImgCard?.title, "重命名图片卡片");
  assert.equal(updatedImgCard?.attachmentId, uploaded.id);
  const newImgNotePath = store.getSourceNotePath(imgSourceId);
  assert.ok(newImgNotePath && newImgNotePath.includes("重命名图片卡片.md"));
  assert.equal(await port.exists(oldImgNotePath), false);
  assert.equal(await port.exists(newImgNotePath), true);

  await store.flushPendingSave();
});

test("dispatchBoardPaste enforces collection > files > sharedLink > plainText priority and PASTE_PROTECTED_SELECTOR covers live overlay panels", () => {
  const calls = [];
  const ws = {
    pasteCollection: (t) => calls.push(["collection", t]),
    fail: (e) => calls.push(["fail", String(e)]),
    captureImport: (x, y) => ({ boardId: "b1", boardRevision: 0, x, y, imageOnly: false }),
    importFiles: (files, target) => calls.push(["files", files.length, target?.x, target?.y]),
    importLink: (url, target) => calls.push(["link", url, target?.x, target?.y]),
    createCard: (kind, x, y, title, text) => calls.push(["note", kind, x, y, title, text]),
  };

  assert.equal(
    pasteMod.dispatchBoardPaste({
      text: "https://example.com/a",
      files: [{ name: "a.png" }],
      point: { x: 400, y: 300 },
      workspace: ws,
    }).kind,
    "files",
  );
  assert.equal(
    pasteMod.dispatchBoardPaste({
      text: "分享一个链接 https://example.com/post 看看",
      files: [],
      point: { x: 400, y: 300 },
      workspace: ws,
    }).kind,
    "link",
  );
  const createdTitles = [];
  assert.equal(
    pasteMod.dispatchBoardPaste({
      text: "# 灵感想法\n第二行内容",
      files: [],
      point: { x: 400, y: 300 },
      workspace: ws,
      noteOffset: { x: -150, y: -100 },
      onPlainTextCreated: (t) => createdTitles.push(t),
    }).kind,
    "note",
  );
  assert.deepEqual(createdTitles, ["灵感想法"]);
  assert.deepEqual(calls, [
    ["files", 1, 400, 300],
    ["link", "https://example.com/post", 400, 300],
    ["note", "note", 250, 200, "灵感想法", "第二行内容"],
  ]);

  assert.match(bridgeMod.PASTE_PROTECTED_SELECTOR, /\.yj-cmd-console/);
  assert.match(bridgeMod.PASTE_PROTECTED_SELECTOR, /\[data-yj-popover\]/);
  assert.match(bridgeMod.PASTE_PROTECTED_SELECTOR, /\.yj-inline-ai-popover/);
  assert.match(bridgeMod.PASTE_PROTECTED_SELECTOR, /\.yj-library-pop/);
  assert.equal(/\.yj-console-panel/.test(bridgeMod.PASTE_PROTECTED_SELECTOR), false);
});

test("defaultPreferences and loadPreferences default to snap=false and path=CURVE while honoring saved values", async () => {
  const compiledPrefs = resolve(tempDir, "canvas-prefs.mjs");
  await esbuild.build({
    entryPoints: [resolve(root, "src/core/domain.ts")],
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    outfile: compiledPrefs,
  });
  const prefsMod = await import(pathToFileURL(compiledPrefs).href);
  assert.deepEqual(prefsMod.defaultPreferences, {
    grid: true,
    snap: false,
    path: "CURVE",
    stroke: "SOLID",
  });
  assert.deepEqual(prefsMod.loadPreferences({ getItem: () => null }), {
    grid: true,
    snap: false,
    path: "CURVE",
    stroke: "SOLID",
  });
  assert.deepEqual(prefsMod.loadPreferences({ getItem: () => "{}" }), {
    grid: true,
    snap: false,
    path: "CURVE",
    stroke: "SOLID",
  });
  assert.deepEqual(
    prefsMod.loadPreferences({
      getItem: () =>
        JSON.stringify({
          snap: true,
          path: "ROUNDED_STEP",
          grid: false,
          stroke: "DASHED",
        }),
    }),
    {
      grid: false,
      snap: true,
      path: "ROUNDED_STEP",
      stroke: "DASHED",
    },
  );
});

test("unsorted-order helpers handle normalization, custom sort with unranked top, reorder, insert, slot hit, and stagger", () => {
  assert.equal(
    pasteMod.normalizeUnsortedOrderKey("ai-output:Youjula Workbench\\Agent产出\\Flow.svg"),
    "ai-output:youjula workbench/agent产出/flow.svg",
  );

  const items = [{ id: "newest.md" }, { id: "a.md" }, { id: "b.md" }, { id: "c.md" }];
  assert.deepEqual(
    pasteMod.sortWithCustomOrder(items, ["c.md", "a.md", "b.md"]).map((i) => i.id),
    ["newest.md", "c.md", "a.md", "b.md"],
  );

  // Move "c.md" (index 2) above "a.md" (index 0) while preserving hidden "hidden.md"
  assert.deepEqual(
    pasteMod.reorderUnsortedList(["a.md", "b.md", "c.md"], ["a.md", "hidden.md", "b.md", "c.md"], "c.md", 0),
    ["c.md", "a.md", "b.md", "hidden.md"],
  );
  // Move "a.md" (index 0) after "b.md" (insertBeforeIndex 2)
  assert.deepEqual(
    pasteMod.reorderUnsortedList(["a.md", "b.md", "c.md"], [], "a.md", 2),
    ["b.md", "a.md", "c.md"],
  );
  // Dropping on self or immediate next slot is a no-op
  assert.deepEqual(
    pasteMod.reorderUnsortedList(["a.md", "b.md"], ["b.md", "a.md"], "a.md", 1),
    ["b.md", "a.md"],
  );

  // Insert stashed card at top (null -> 0) and middle slot, deduplicating prior presence
  assert.deepEqual(
    pasteMod.insertIntoUnsortedOrder(["a.md", "b.md"], ["hidden.md"], "Youjula\\New.md", null),
    ["youjula/new.md", "a.md", "b.md", "hidden.md"],
  );
  assert.deepEqual(
    pasteMod.insertIntoUnsortedOrder(["a.md", "b.md", "c.md"], [], "c.md", 1),
    ["a.md", "c.md", "b.md"],
  );

  // List midpoint slot math
  const rects = [
    { top: 100, height: 60 },
    { top: 168, height: 80 },
  ];
  assert.equal(pasteMod.computeListInsertionIndex(rects, 110), 0);
  assert.equal(pasteMod.computeListInsertionIndex(rects, 150), 1);
  assert.equal(pasteMod.computeListInsertionIndex(rects, 230), 2);
  assert.equal(pasteMod.computeListInsertionIndex([], 120), 0);

  // Staggered quick-place ignores frame placements and cascades on collision
  assert.deepEqual(
    pasteMod.computeStaggeredDropPoint(100, 100, [{ x: 100, y: 100, frame: { title: "F" } }]),
    { x: 100, y: 100 },
  );
  assert.deepEqual(
    pasteMod.computeStaggeredDropPoint(100, 100, [
      { x: 100, y: 100 },
      { x: 128, y: 128 },
    ]),
    { x: 156, y: 156 },
  );
});

test("buildUnsortedCardViewModel supports audio/video/live-frame/readonly-text/document metadata and computeCoexistentFloatPanel shifts float Console cleanly", () => {
  const mkEntry = (overrides) => ({
    id: "e-m2",
    path: "Youjula Workbench/画板/示例/item.md",
    origin: "board",
    kind: "note",
    title: "item",
    rawBody: "",
    bodyMarkdown: "",
    createdAt: "2026-12-06 12:00",
    updatedAt: "2026-12-06 12:00",
    timestampMs: 1000,
    dateKey: "2026-12-06",
    timeText: "12:00",
    period: "noon",
    status: "待整理",
    pinned: false,
    tags: [],
    imagePaths: [],
    ...overrides,
  });

  const audioVm = pasteMod.buildUnsortedCardViewModel(
    mkEntry({ kind: "audio", title: "tone.wav" }),
    { id: "src-aud", kind: "audio", revision: 1 },
    {
      title: "tone.wav",
      attachmentId: "att-wav",
      file: { schemaVersion: 1, name: "tone.wav", mime: "audio/wav", size: 4096 },
    },
  );
  assert.equal(audioVm.cardKind, "audio");
  assert.equal(audioVm.file?.name, "tone.wav");
  assert.equal(audioVm.file?.mime, "audio/wav");

  const videoVm = pasteMod.buildUnsortedCardViewModel(
    mkEntry({ kind: "video", title: "clip.mp4", rawBody: "![附件](../attachments/clip.mp4)" }),
    null,
    null,
  );
  assert.equal(videoVm.cardKind, "video");
  assert.equal(videoVm.file?.name, "clip.mp4");
  assert.equal(videoVm.file?.mime, "video/mp4");

  const pdfVm = pasteMod.buildUnsortedCardViewModel(
    mkEntry({ kind: "document", title: "sample.pdf" }),
    { id: "src-pdf", kind: "document", revision: 2 },
    {
      title: "sample.pdf",
      attachmentId: "att-pdf",
      file: { schemaVersion: 1, name: "sample.pdf", mime: "application/pdf", size: 20480 },
    },
  );
  assert.equal(pdfVm.cardKind, "document");
  assert.equal(pdfVm.layoutMode, "compact");

  const csvVm = pasteMod.buildUnsortedCardViewModel(
    mkEntry({ kind: "document", title: "metrics.csv" }),
    { id: "src-csv", kind: "document", revision: 1 },
    {
      title: "metrics.csv",
      attachmentId: "att-csv",
      file: { schemaVersion: 1, name: "metrics.csv", mime: "text/csv", size: 512 },
    },
  );
  assert.equal(csvVm.cardKind, "document");
  assert.equal(csvVm.layoutMode, "micro-preview");

  const liveVm = pasteMod.buildUnsortedCardViewModel(
    mkEntry({ kind: "live-frame", title: "outline.md" }),
    { id: "src-live", kind: "live-frame", revision: 1 },
    { title: "outline.md", text: JSON.stringify({ schemaVersion: 1, path: "notes/outline.md" }) },
  );
  assert.equal(liveVm.cardKind, "live-frame");
  assert.equal(liveVm.liveFramePath, "notes/outline.md");

  const readonlyVm = pasteMod.buildUnsortedCardViewModel(
    mkEntry({ kind: "readonly-text", title: "readonly" }),
    { id: "src-ro", kind: "readonly-text", revision: 1 },
    { title: "readonly", text: "只读归档正文" },
  );
  assert.equal(readonlyVm.cardKind, "readonly-text");

  const csvParensVm = pasteMod.buildUnsortedCardViewModel(
    mkEntry({
      kind: "document",
      title: "Q4 Metrics",
      rawBody: "![附件](attachments/metrics_(1).csv)",
    }),
    { id: "src-csv-parens", kind: "document", revision: 1 },
    { title: "Q4 Metrics", text: "" },
  );
  assert.equal(csvParensVm.cardKind, "document");
  assert.equal(csvParensVm.file?.name, "metrics_(1).csv");
  assert.equal(csvParensVm.file?.mime, "text/csv");
  assert.equal(csvParensVm.layoutMode, "micro-preview");

  const linkParensVm = pasteMod.buildUnsortedCardViewModel(
    mkEntry({
      kind: "link",
      sourceUrl: "https://example.com/post",
      title: "带括号图片链接",
      bodyMarkdown: "![封面](attachments/cover_(1).png)\n这是干净描述",
    }),
    null,
    null,
  );
  assert.equal(linkParensVm.description, "这是干净描述");

  // R4.2 smart left shift for float Console + persistent tray
  const floatOverlapping = { mode: "float", collapsed: false, x: 990, y: 80, w: 450, h: 700, ghost: false };
  const shifted = pasteMod.computeCoexistentFloatPanel(floatOverlapping, true, 1440);
  assert.equal(shifted?.x, 1440 - pasteMod.UNSORTED_LANE_WIDTH - 450); // 1440 - 384 - 450 = 606
  assert.equal(pasteMod.computeCoexistentFloatPanel({ ...floatOverlapping, x: 200 }, true, 1440), null);
  assert.equal(pasteMod.computeCoexistentFloatPanel(floatOverlapping, true, 700), null);
  assert.equal(pasteMod.computeCoexistentFloatPanel(floatOverlapping, false, 1440), null);
  assert.equal(pasteMod.computeCoexistentFloatPanel({ ...floatOverlapping, mode: "right" }, true, 1440), null);
  // Keep shifted float Console clear of the 12px..72px left palette & trash rail when viewport permits.
  assert.equal(pasteMod.LEFT_DOCK_SAFE_MARGIN, 84);
  const narrowShift = pasteMod.computeCoexistentFloatPanel({ ...floatOverlapping, x: 400 }, true, 860);
  assert.equal(narrowShift?.x, 84);
});

test("ObsidianWorkspace emptyTrash with deleteSubBoards=false and trashOrphanNotes=false advances trashGeneration and notifies", async () => {
  const vaultDir = join(tempDir, "workspace-empty-trash-notify");
  const store = new storeMod.VaultStore(createDiskPort(vaultDir), {
    statePath: ".obsidian/plugins/youjula-workbench/state.json",
    notesRootDir: "Youjula Workbench/画板",
    attachmentsDir: "Youjula Workbench/attachments",
  });
  await store.ensureLoaded();

  const workspace = new bridgeMod.ObsidianWorkspace(store);
  workspace.token = store.token;
  workspace.workspaceId = store.workspaceId;
  await workspace.api("commands", {
    commandId: "cmd-etn-board",
    generation: 1,
    expected: {},
    action: { type: "board.create", id: "board-etn", title: "回收站通知测试" },
  });
  await workspace.refresh();
  workspace.writable = true;
  assert.equal(workspace.openBoard("board-etn"), true);

  await workspace.createCard("note", 40, 40, "待清空卡片", "正文");
  const card = workspace.cards.find((c) => c.title === "待清空卡片");
  assert.ok(card);
  await workspace.remove([card.id], [], { trashReason: "delete" });

  const genBefore = workspace.trashGeneration;
  let notified = 0;
  const unsub = workspace.subscribe(() => {
    notified++;
  });
  try {
    const res = await workspace.emptyTrash({
      trashOrphanNotes: false,
      deleteSubBoards: false,
    });
    assert.equal(res.clearedCount, 1);
    assert.ok(workspace.trashGeneration > genBefore);
    assert.ok(notified >= 1);
  } finally {
    unsub();
  }
});

test("computeCachedTrayInsertSlot computes scroll-compensated insertion slots without DOM queries", () => {
  const entryRects = [
    { top: 100, bottom: 200, height: 100 },
    { top: 212, bottom: 312, height: 100 },
    { top: 324, bottom: 424, height: 100 },
  ];
  const bounds = {
    cRect: {},
    trayEl: null,
    trayRect: null,
    listEl: { scrollTop: 100 },
    listRect: null,
    scrollTopAtCapture: 100,
    entryCardRects: entryRects,
    aiCardRects: [],
    mRect: null,
  };
  assert.equal(dropHelpersMod.computeCachedTrayInsertSlot(bounds, 130, "entry"), 0);
  assert.equal(dropHelpersMod.computeCachedTrayInsertSlot(bounds, 240, "entry"), 1);
  // After scrolling down 120px, cursor at y=130 hits card 1 (was at 212..312 -> now 92..192)
  bounds.listEl.scrollTop = 220;
  assert.equal(dropHelpersMod.computeCachedTrayInsertSlot(bounds, 130, "entry"), 1);
  assert.equal(dropHelpersMod.computeCachedTrayInsertSlot(bounds, 240, "entry"), 2);
});

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createUploadPortHarness(boardId = "board-u1") {
  const calls = { upload: 0, run: [] };
  const w = {
    state: {
      boards: [{ id: boardId, title: "U1", revision: 0 }],
      sources: [],
      versions: [],
      placements: [],
      relations: [],
      views: [],
    },
    writable: true,
    busy: false,
    error: "",
    rejectedDrafts: [],
    async api() {
      return { id: "att-api-1" };
    },
    async uploadAttachment() {
      calls.upload++;
      return { id: `att-${calls.upload}` };
    },
    async run(action, _expected, _history, committed) {
      calls.run.push(action.type);
      if (action.type === "source.create") {
        const res = {
          commandId: "cmd-src",
          status: "committed",
          generation: 1,
          revisions: { [`source:${action.id}`]: 1 },
        };
        w.state.sources.push({
          id: action.id,
          kind: action.kind,
          revision: 1,
          versionId: "ver-1",
        });
        committed?.(res);
        return res;
      }
      if (action.type === "layout.patch") {
        const res = {
          commandId: "cmd-lay",
          status: "committed",
          generation: 2,
          revisions: { [`board:${action.boardId}`]: 1 },
        };
        if (action.placements) w.state.placements.push(...action.placements);
        committed?.(res);
        return res;
      }
      return null;
    },
    fail(err) {
      this.error = String(err);
    },
    notify() {},
  };
  return { w, calls };
}

test("Upload.resume serializes concurrent resumes on the same UploadPort and releases lock in finally", async () => {
  const { w, calls } = createUploadPortHarness("board-u1");
  const gate = createDeferred();
  w.uploadAttachment = async () => {
    calls.upload++;
    await gate.promise;
    return { id: `att-${calls.upload}` };
  };

  const f1 = new File(["hello-1"], "one.txt", { type: "text/plain" });
  const f2 = new File(["hello-2"], "two.txt", { type: "text/plain" });
  const u1 = new uploadMod.Upload(f1, "board-u1", 0);
  const u2 = new uploadMod.Upload(f2, "board-u1", 0);

  const p1 = u1.resume(w);
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(u1.running, true);

  // Re-entrant call on same Upload and concurrent call on second Upload both reject non-blockingly.
  await u1.resume(w);
  await u2.resume(w);
  assert.equal(u2.running, false);
  assert.match(u2.error, /已有另一附件上传正在进行/);

  gate.resolve();
  await p1;
  assert.equal(u1.done, true);
  assert.equal(u1.running, false);
  assert.equal(calls.upload, 1);

  // Lock released cleanly: second upload can now proceed.
  await u2.resume(w);
  assert.equal(u2.done, true);
  assert.equal(u2.error, "");
  assert.equal(calls.upload, 2);
});

test("Upload.resume stops cleanly when write lock is lost or board disappears mid-await", async () => {
  // Case 1: writable becomes false while awaiting uploadAttachment
  {
    const { w, calls } = createUploadPortHarness("board-u2");
    const gate = createDeferred();
    w.uploadAttachment = async () => {
      calls.upload++;
      await gate.promise;
      return { id: "att-lost-lock" };
    };
    const u = new uploadMod.Upload(new File(["abc"], "note.txt"), "board-u2", 0);
    const pending = u.resume(w);
    await new Promise((r) => setTimeout(r, 15));
    w.writable = false;
    gate.resolve();
    await pending;
    assert.equal(u.done, false);
    assert.equal(u.running, false);
    assert.match(u.error, /只读/);
    assert.deepEqual(calls.run, []);
  }

  // Case 2: board is removed while awaiting source.create
  {
    const { w, calls } = createUploadPortHarness("board-u3");
    const origRun = w.run.bind(w);
    w.run = async (action, expected, history, committed) => {
      const res = await origRun(action, expected, history, committed);
      if (action.type === "source.create") {
        w.state.boards = [];
      }
      return res;
    };
    const u = new uploadMod.Upload(new File(["xyz"], "note2.txt"), "board-u3", 0);
    await u.resume(w);
    assert.equal(u.done, false);
    assert.match(u.error, /原主题已不存在/);
    assert.deepEqual(calls.run, ["source.create"]);
  }
});

test("Upload.resume short-circuits already committed source/placement and handles rejected result", async () => {
  const { w, calls } = createUploadPortHarness("board-u4");
  const u = new uploadMod.Upload(new File(["dup"], "dup.txt"), "board-u4", 0);
  u.attachmentId = "att-pre";
  w.state.sources.push({
    id: u.sourceId,
    kind: "citation",
    revision: 3,
    versionId: "ver-pre",
  });
  w.state.placements.push({
    id: u.placementId,
    boardId: "board-u4",
    sourceId: u.sourceId,
    x: 10,
    y: 10,
    w: 300,
    h: 200,
  });

  await u.resume(w);
  assert.equal(u.done, true);
  assert.equal(u.sourceConfirmed, true);
  assert.equal(u.sourceRevision, 3);
  assert.deepEqual(calls.run, []);

  // Rejected non-null status must not mark done and must preserve blocked flag.
  const h2 = createUploadPortHarness("board-u4");
  const u2 = new uploadMod.Upload(new File(["rej"], "rej.txt"), "board-u4", 0);
  h2.w.run = async (action) => {
    if (action.type === "source.create") {
      h2.w.rejectedDrafts.push({
        commandId: "c-rej",
        generation: 1,
        expected: {},
        action,
      });
      return {
        commandId: "c-rej",
        status: "rejected",
        generation: 1,
        revisions: {},
        error: "CONFLICT",
      };
    }
    return null;
  };
  await u2.resume(h2.w);
  assert.equal(u2.done, false);
  assert.equal(u2.blocked, true);
  assert.match(u2.error, /对账/);

  // ConsoleAssetsRecovery UI guard check
  const recoverySrc = await readFile(
    resolve(root, "src/modules/console/ConsoleAssetsRecovery.tsx"),
    "utf8",
  );
  assert.match(recoverySrc, /!w\.writable \|\|\s*w\.uploads\.some/);
});

function createMockPaneDom(id, width, height, rect) {
  const children = new Set();
  const root = {
    id,
    clientWidth: width,
    clientHeight: height,
    getBoundingClientRect() {
      return rect;
    },
    contains(el) {
      return el === root || children.has(el);
    },
    closest(sel) {
      return sel === ".youjula-workbench-root" ? root : null;
    },
    querySelector() {
      return null;
    },
  };
  const child = {
    id: `${id}-child`,
    closest(sel) {
      return sel === ".youjula-workbench-root" ? root : null;
    },
  };
  children.add(child);
  const contentEl = {
    id: `${id}-content`,
    clientWidth: width,
    clientHeight: height,
    getBoundingClientRect() {
      return rect;
    },
    closest() {
      return null;
    },
    contains(el) {
      return el === contentEl || el === root || children.has(el);
    },
    querySelector(sel) {
      return sel === ".youjula-workbench-root" ? root : null;
    },
  };
  return { root, child, contentEl };
}

test("multi-pane host geometry isolates sibling panes on Frame-0 and post-mount, and ObsidianWorkspace.getHostRoot anchors initial fit", async () => {
  const hasOwnWindow = Object.prototype.hasOwnProperty.call(globalThis, "window");
  const prevWindow = globalThis.window;
  const hasOwnDoc = Object.prototype.hasOwnProperty.call(globalThis, "document");
  const prevDoc = globalThis.document;
  const bodyStub = { id: "mock-body" };
  globalThis.window = { innerWidth: 1600, innerHeight: 1000 };
  globalThis.document = { body: bodyStub };

  const paneA = createMockPaneDom("pane-A", 900, 700, {
    left: 0,
    top: 0,
    right: 900,
    bottom: 700,
  });
  const paneB = createMockPaneDom("pane-B", 420, 600, {
    left: 920,
    top: 50,
    right: 1340,
    bottom: 650,
  });

  const fetched = [];
  const unregA = hostRuntimeMod.registerHostRuntime(paneA.root, async () => {
    fetched.push("A");
    return new Response("A");
  });
  hostRuntimeMod.activateHostRuntime(paneA.root);

  let unregB = () => {};
  try {
    // Frame 0: paneB is not registered yet and paneA is activeBinding.
    // Anchored calls from paneB (via childB or contentEl) must NOT leak paneA.
    assert.equal(hostRuntimeMod.hostViewportWidth(paneB.child), 420);
    assert.equal(hostRuntimeMod.hostViewportHeight(paneB.child), 600);
    assert.equal(hostRuntimeMod.hostClientLeft(paneB.child), 920);
    assert.equal(hostRuntimeMod.hostClientRight(paneB.child), 1340);
    assert.equal(hostRuntimeMod.hostClientTop(paneB.child), 50);
    assert.equal(hostRuntimeMod.hostClientBottom(paneB.child), 650);
    assert.equal(hostRuntimeMod.hostPortalRoot(paneB.child), paneB.root);
    assert.equal(hostRuntimeMod.hostViewportWidth(paneB.contentEl), 420);
    assert.equal(hostRuntimeMod.hostPortalRoot(paneB.contentEl), paneB.root);

    await assert.rejects(hostRuntimeMod.hostFetch("/api/ping", undefined, paneB.child), /not connected/);
    assert.deepEqual(fetched, []);

    // Post-mount: register paneB, then focus paneA again -> paneB stays isolated.
    unregB = hostRuntimeMod.registerHostRuntime(paneB.root, async () => {
      fetched.push("B");
      return new Response("B");
    });
    hostRuntimeMod.activateHostRuntime(paneA.root);

    assert.equal(hostRuntimeMod.hostViewportWidth(), 900);
    assert.equal(hostRuntimeMod.hostViewportWidth(paneB.child), 420);
    assert.equal(hostRuntimeMod.hostViewportHeight(paneB.child), 600);
    assert.equal(hostRuntimeMod.hostPortalRoot(paneB.child), paneB.root);
    await hostRuntimeMod.hostFetch("/api/ping", undefined, paneB.child);
    assert.deepEqual(fetched, ["B"]);

    // Plain object without .closest (mock compat) still resolves its registered binding.
    const plainLeaf = { contains(el) { return el === plainLeaf; } };
    const unregPlain = hostRuntimeMod.registerHostRuntime(plainLeaf, async () => {
      fetched.push("plain");
      return new Response("P");
    });
    try {
      await hostRuntimeMod.hostFetch("/api/ping", undefined, plainLeaf);
      assert.deepEqual(fetched, ["B", "plain"]);
    } finally {
      unregPlain();
    }

    // ObsidianWorkspace.getHostRoot drives initial switchBoard fit per pane even when another pane is activeBinding.
    const vaultRoot = join(tempDir, "vault-multipane");
    const disk = createDiskPort(vaultRoot);
    const store = new storeMod.VaultStore(disk, {
      statePath: ".obsidian/plugins/youjula-workbench/state.json",
      notesRootDir: "Youjula Workbench/画板",
      attachmentsDir: "Youjula Workbench/attachments",
    });
    await store.ensureLoaded();

    const wsA = new bridgeMod.ObsidianWorkspace(store);
    const wsB = new bridgeMod.ObsidianWorkspace(store);
    wsA.token = store.token;
    wsA.workspaceId = store.workspaceId;
    wsB.token = store.token;
    wsB.workspaceId = store.workspaceId;
    wsA.writable = true;
    wsB.writable = true;
    wsA.setHostRootGetter(() => paneA.root);
    wsB.setHostRootGetter(() => paneB.root);
    assert.equal(wsB.getHostRoot(), paneB.root);

    const createRes = await wsA.api("commands", {
      commandId: "cmd-mp-board",
      generation: 1,
      expected: {},
      action: { type: "board.create", id: "board-mp", title: "分栏视口隔离" },
    });
    assert.equal(createRes.status, "committed");
    await wsA.refresh();
    assert.equal(wsA.openBoard("board-mp"), true);
    await wsA.createCard("note", 0, 0, "A", "a");
    await wsA.createCard("note", 700, 0, "B", "b");
    await Promise.all([wsA.refresh(), wsB.refresh()]);
    hostRuntimeMod.activateHostRuntime(paneA.root);
    wsA.switchBoard("board-mp");
    wsB.switchBoard("board-mp");
    assert.ok(
      wsB.view.zoom < wsA.view.zoom,
      `Expected narrower pane B zoom (${wsB.view.zoom}) < wider active pane A zoom (${wsA.view.zoom})`,
    );
    unregB();
    await assert.rejects(hostRuntimeMod.hostFetch("/api/ping", undefined, paneB.child), /not connected/);
    assert.deepEqual(fetched, ["B", "plain"]);
  } finally {
    unregB();
    unregA();
    if (hasOwnWindow) globalThis.window = prevWindow;
    else delete globalThis.window;
    if (hasOwnDoc) globalThis.document = prevDoc;
    else delete globalThis.document;
  }
});

test("Stage 1: dispatchBoardPaste unpacks yj-card batches, exposes Markdown splitDrafts, and cards.create atomically commits/undoes relations, live-frame slots & removePlacements", async () => {
  const batchCalls = [];
  const singleCalls = [];
  const metaEvents = [];
  const mockWs = {
    pasteCollection: () => {},
    fail: (e) => {
      throw e;
    },
    captureImport: (x, y) => ({ x, y }),
    importFiles: () => {},
    importLink: () => {},
    createCard: (...args) => singleCalls.push(args),
    createBatchCards: (items) => batchCalls.push(items),
  };

  const twoYj = [
    "```yj-card\ntitle: 卡一\nkind: note\n---\n第一张正文\n```",
    "```yj-card\ntitle: 清单一\nkind: checklist\n---\n- [ ] 第一项\n- [ ] 第二项\n```",
  ].join("\n\n");
  const resBatch = pasteMod.dispatchBoardPaste({
    text: twoYj,
    files: [],
    point: { x: 300, y: 200 },
    workspace: mockWs,
    noteOffset: { x: 0, y: 0 },
    onPlainTextCreated: (title, kind, meta) => metaEvents.push({ title, kind, meta }),
  });
  assert.equal(resBatch.handled, true);
  assert.equal(batchCalls.length, 1);
  assert.equal(batchCalls[0].length, 2);
  assert.equal(batchCalls[0][1].kind, "checklist");
  assert.equal(metaEvents[0].meta?.batchCount, 2);

  const twoSecMd = "## 第一节\n说明文字\n\n## 待办节\n- [ ] 检查 A\n- [ ] 检查 B";
  const resSplit = pasteMod.dispatchBoardPaste({
    text: twoSecMd,
    files: [],
    point: { x: 300, y: 200 },
    workspace: mockWs,
    noteOffset: { x: 0, y: 0 },
    onPlainTextCreated: (title, kind, meta) => metaEvents.push({ title, kind, meta }),
  });
  assert.equal(resSplit.handled, true);
  assert.equal(singleCalls.length, 1);
  assert.equal(metaEvents[1].meta?.splitDrafts?.length, 2);

  // Verify atomic 1-step Undo for cards.create with live-frame vellum slot + relation + removePlacements
  const aiTakesBundle = resolve(tempDir, "ai-takes-stage1.mjs");
  await esbuild.build({
    entryPoints: [resolve(root, "src/core/frontend/application/aiTakes.ts")],
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    outfile: aiTakesBundle,
  });
  const takesMod = await import(pathToFileURL(aiTakesBundle).href);
  takesMod.recordAiTake({
    sourceId: "src-take-1",
    v1Title: "原标题",
    v1Text: "原始手稿第一版",
    v2Title: "原标题",
    v2Text: "AI 精修第二版",
  });
  // Consecutive AI rewrite preserves original v1 manuscript
  takesMod.recordAiTake({
    sourceId: "src-take-1",
    v1Title: "原标题",
    v1Text: "AI 精修第二版",
    v2Title: "原标题",
    v2Text: "AI 再精修第三版",
  });
  const activeV2 = takesMod.getActiveAiTake("src-take-1", "AI 再精修第三版");
  assert.equal(activeV2?.v1Text, "原始手稿第一版");
  assert.equal(activeV2?.active, "v2");
  const activeV1 = takesMod.getActiveAiTake("src-take-1", "原始手稿第一版");
  assert.equal(activeV1?.active, "v1");

  // Title-only rewrite toggles cleanly between v2 and v1 without getting stuck
  takesMod.recordAiTake({
    sourceId: "src-take-title",
    v1Title: "旧标题",
    v1Text: "同一份正文",
    v2Title: "AI 提炼新标题",
    v2Text: "同一份正文",
  });
  assert.equal(
    takesMod.getActiveAiTake("src-take-title", "同一份正文", "AI 提炼新标题")?.active,
    "v2",
  );
  takesMod.markAiTakeActive("src-take-title", "v1");
  assert.equal(
    takesMod.getActiveAiTake("src-take-title", "同一份正文", "旧标题")?.active,
    "v1",
  );

  // Window-level paste path (workspace.run without createBatchCards) commits multi-yj-card and registers split deterministically
  const runActions = [];
  const splitCommits = [];
  const runOnlyWs = {
    active: "b-win",
    selected: [],
    selectedRelations: [],
    pasteCollection: () => {},
    fail: (e) => {
      throw e;
    },
    captureImport: (x, y) => ({ x, y }),
    importFiles: () => {},
    importLink: () => {},
    createCard: () => {
      throw Error("Should use atomic workspace.run instead of loop createCard");
    },
    run: async (action, _exp, _hist, onCommitted) => {
      runActions.push(action);
      onCommitted?.();
      return { status: "committed" };
    },
  };
  pasteMod.dispatchBoardPaste({
    text: twoYj,
    files: [],
    point: { x: 100, y: 100 },
    workspace: runOnlyWs,
    noteOffset: { x: 0, y: 0 },
  });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(runActions.length, 1);
  assert.equal(runActions[0].type, "cards.create");
  assert.equal(runActions[0].items.length, 2);

  pasteMod.dispatchBoardPaste({
    text: twoSecMd,
    files: [],
    point: { x: 100, y: 100 },
    workspace: runOnlyWs,
    noteOffset: { x: 0, y: 0 },
    onSplitCandidateCommitted: (sid, body, drafts) =>
      splitCommits.push({ sid, body, count: drafts.length }),
  });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(runActions.length, 2);
  assert.equal(splitCommits.length, 1);
  assert.equal(splitCommits[0].sid, runActions[1].items[0].id);
  assert.equal(splitCommits[0].count, 2);

  const vaultDir = join(tempDir, "stage1-atomic-cards-create");
  const diskPort = createDiskPort(vaultDir);
  const store = new storeMod.VaultStore(diskPort, {
    statePath: ".obsidian/plugins/youjula-workbench/state.json",
    notesRootDir: "Youjula Workbench/画板",
    attachmentsDir: "Youjula Workbench/attachments",
  });
  await store.ensureLoaded();
  await store.execute({
    commandId: "cmd-b1",
    generation: 1,
    expected: {},
    action: { type: "board.create", id: "b1", title: "原子建卡测试" },
  });
  await store.execute({
    commandId: "cmd-seed",
    generation: 2,
    expected: { "board:b1": 0 },
    action: {
      type: "cards.create",
      boardId: "b1",
      items: [
        {
          id: "s-orig",
          kind: "note",
          title: "源卡",
          text: "源正文",
          placement: { id: "p-orig", sourceId: "s-orig", boardId: "b1", x: 40, y: 40, w: 280, h: 180 },
        },
        {
          id: "s-pasted",
          kind: "note",
          title: "待拆合并便签",
          text: twoSecMd,
          placement: { id: "p-pasted", sourceId: "s-pasted", boardId: "b1", x: 40, y: 260, w: 304, h: 210 },
        },
      ],
      relations: [
        { id: "rel-pasted", boardId: "b1", from: "p-orig", to: "p-pasted", fromPort: "out", toPort: "in" },
      ],
    },
  });

  // Spawn vellum live-frame slot + relation in 1 atomic command, then undo in 1 step
  const slotRes = await store.execute({
    commandId: "cmd-vellum-slot",
    generation: 3,
    expected: { "board:b1": 1 },
    action: {
      type: "cards.create",
      boardId: "b1",
      items: [
        {
          id: "s-vellum",
          kind: "live-frame",
          title: "回传槽.md",
          text: JSON.stringify({
            schemaVersion: 1,
            path: "Youjula Workbench/Agent产出/回传槽.md",
            format: "md",
            placeholder: true,
          }),
          placement: { id: "p-vellum", sourceId: "s-vellum", boardId: "b1", x: 360, y: 40, w: 288, h: 154 },
        },
      ],
      relations: [
        { id: "rel-vellum", boardId: "b1", from: "p-orig", to: "p-vellum", fromPort: "out", toPort: "in" },
      ],
    },
  });
  assert.equal(slotRes.status, "committed");
  assert.equal(store.snapshot().placements.length, 3);
  assert.equal(store.snapshot().relations.length, 2);

  const undoSlot = await store.execute({
    commandId: "cmd-undo-vellum",
    generation: 4,
    expected: { "board:b1": 2, "source:s-vellum": 1 },
    action: { type: "undo", targetId: "cmd-vellum-slot" },
  });
  assert.equal(undoSlot.status, "committed");
  assert.equal(store.snapshot().placements.length, 2);
  assert.equal(store.snapshot().relations.length, 1);

  // Verify removePlacements cleans up orphan Source & disk .md file, removes incident relation, and undoes/redoes cleanly
  const pastedMdRel = store.getSourceNotePath("s-pasted");
  assert.ok(pastedMdRel && (await diskPort.exists(pastedMdRel)), "Merged pasted .md should exist before split");

  const splitReplaceRes = await store.execute({
    commandId: "cmd-split-replace",
    generation: 5,
    expected: { "board:b1": 3 },
    action: {
      type: "cards.create",
      boardId: "b1",
      removePlacements: ["p-pasted"],
      items: [
        {
          id: "s-sp-1",
          kind: "note",
          title: "第一节",
          text: "说明文字",
          placement: { id: "p-sp-1", sourceId: "s-sp-1", boardId: "b1", x: 40, y: 260, w: 304, h: 210 },
        },
        {
          id: "s-sp-2",
          kind: "checklist",
          title: "待办节",
          text: "- [ ] 检查 A\n- [ ] 检查 B",
          placement: { id: "p-sp-2", sourceId: "s-sp-2", boardId: "b1", x: 368, y: 260, w: 304, h: 180 },
        },
      ],
    },
  });
  assert.equal(splitReplaceRes.status, "committed");
  assert.equal(store.snapshot().sources.some((s) => s.id === "s-pasted"), false, "Orphan source must be cleaned up");
  assert.equal(await diskPort.exists(pastedMdRel), false, "Orphan merged .md file must be removed from disk");
  assert.equal(store.snapshot().relations.length, 0, "Incident relation to replaced placement must be removed");

  // Single-step Undo restores old Source, old Placement, incident Relation, AND board-subfolder .md file!
  const undoSplit = await store.execute({
    commandId: "cmd-undo-split",
    generation: 6,
    expected: { "board:b1": 4, "source:s-sp-1": 1, "source:s-sp-2": 1 },
    action: { type: "undo", targetId: "cmd-split-replace" },
  });
  assert.equal(undoSplit.status, "committed");
  assert.equal(store.snapshot().sources.some((s) => s.id === "s-pasted"), true);
  assert.equal(store.snapshot().placements.some((p) => p.id === "p-pasted"), true);
  assert.equal(store.snapshot().relations.some((r) => r.id === "rel-pasted"), true);
  const restoredMdRel = store.getSourceNotePath("s-pasted");
  assert.equal(restoredMdRel, pastedMdRel, "Restored .md must return to exact board subfolder");
  assert.equal(await diskPort.exists(restoredMdRel), true);

  // Reject replacing a frame container placement
  await store.execute({
    commandId: "cmd-add-frame",
    generation: 7,
    expected: { "board:b1": 5 },
    action: {
      type: "layout.patch",
      boardId: "b1",
      placements: [
        {
          id: "p-frame",
          sourceId: "",
          boardId: "b1",
          frame: { schemaVersion: 1, title: "分组", layout: "free" },
          x: 20,
          y: 20,
          w: 400,
          h: 300,
        },
      ],
    },
  });
  const badFrameRes = await store.execute({
    commandId: "cmd-bad-replace-frame",
    generation: 8,
    expected: { "board:b1": 6 },
    action: {
      type: "cards.create",
      boardId: "b1",
      removePlacements: ["p-frame"],
      items: [
        {
          id: "s-bad",
          kind: "note",
          title: "非法",
          text: "正文",
          placement: { id: "p-bad", sourceId: "s-bad", boardId: "b1", x: 500, y: 40, w: 280, h: 180 },
        },
      ],
    },
  });
  assert.equal(badFrameRes.status, "rejected");
  assert.match(badFrameRes.error ?? "", /Cannot replace frame or subboard placement/);
});
