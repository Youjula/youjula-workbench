import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as esbuild from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");

let tempDir;
let domainMod;
let sharedMod;
let vaultMod;
let pasteMod;
let consoleUtilsMod;
let timelineIoMod;
let vaultDragDropMod;

function createDiskVaultPort(vaultRoot) {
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
    async rename(from, to) {
      const src = full(from);
      const dst = full(to);
      await mkdir(dirname(dst), { recursive: true });
      const content = await readFile(src, "utf8");
      await writeFile(dst, content, "utf8");
      await rm(src, { force: true });
    },
  };
}

function cmd(action, expected = {}) {
  return {
    commandId: globalThis.crypto.randomUUID(),
    generation: 1,
    expected,
    action,
  };
}

before(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "youjula-live-frame-test-"));
  const compiledDomain = join(tempDir, "domain.mjs");
  const compiledShared = join(tempDir, "shared.mjs");
  const compiledVault = join(tempDir, "vault.mjs");
  const compiledPaste = join(tempDir, "paste.mjs");
  const compiledConsoleUtils = join(tempDir, "console-utils.mjs");
  const compiledTimelineIo = join(tempDir, "timeline-io.mjs");
  const compiledVaultDragDrop = join(tempDir, "vault-drag-drop.mjs");
  const obsidianStubPath = join(tempDir, "obsidian-stub.mjs");
  await writeFile(
    obsidianStubPath,
    [
      "export class App {}",
      "export class Notice {}",
      "export class TFile {}",
      "export function normalizePath(p) { return String(p ?? '').replaceAll('\\\\', '/').replace(/^\\/+|\\/+$/g, ''); }",
      "export class Component { load() {} unload() {} }",
      "export const MarkdownRenderer = { async render() {} };",
    ].join("\n"),
    "utf8",
  );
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
      entryPoints: [resolve(root, "src/shared/index.ts")],
      bundle: true,
      platform: "node",
      format: "esm",
      target: "node22",
      outfile: compiledShared,
    }),
    esbuild.build({
      entryPoints: [resolve(root, "src/modules/vault/index.ts")],
      bundle: true,
      platform: "node",
      format: "esm",
      target: "node22",
      outfile: compiledVault,
    }),
    esbuild.build({
      entryPoints: [resolve(root, "src/modules/canvas/canvas-paste.ts")],
      bundle: true,
      platform: "node",
      format: "esm",
      target: "node22",
      outfile: compiledPaste,
    }),
    esbuild.build({
      entryPoints: [resolve(root, "src/modules/console/console-panel-utils.ts")],
      bundle: true,
      platform: "node",
      format: "esm",
      target: "node22",
      outfile: compiledConsoleUtils,
    }),
    esbuild.build({
      entryPoints: [resolve(root, "src/modules/timeline/timeline-vault-io.ts")],
      bundle: true,
      platform: "node",
      format: "esm",
      target: "node22",
      alias: { obsidian: obsidianStubPath },
      outfile: compiledTimelineIo,
    }),
    esbuild.build({
      entryPoints: [resolve(root, "src/app/vault-drag-drop.ts")],
      bundle: true,
      platform: "node",
      format: "esm",
      target: "node22",
      alias: { obsidian: obsidianStubPath },
      outfile: compiledVaultDragDrop,
    }),
  ]);
  domainMod = await import(pathToFileURL(compiledDomain).href);
  sharedMod = await import(pathToFileURL(compiledShared).href);
  vaultMod = await import(pathToFileURL(compiledVault).href);
  pasteMod = await import(pathToFileURL(compiledPaste).href);
  consoleUtilsMod = await import(pathToFileURL(compiledConsoleUtils).href);
  timelineIoMod = await import(pathToFileURL(compiledTimelineIo).href);
  vaultDragDropMod = await import(pathToFileURL(compiledVaultDragDrop).href);
});

after(async () => {
  if (tempDir) {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("liveFrame config codec validates relative paths and detects formats cleanly", () => {
  assert.equal(domainMod.normalizeVaultRelPath("Agent产出\\workflow.md"), "Agent产出/workflow.md");
  assert.equal(domainMod.normalizeVaultRelPath("../secrets.md"), "");
  assert.equal(domainMod.normalizeVaultRelPath("C:\\Windows\\win.ini"), "");
  assert.equal(domainMod.normalizeVaultRelPath("//server/share/a.md"), "");

  assert.equal(domainMod.detectLiveFrameFormat("a/b/arch.SVG"), "svg");
  assert.equal(domainMod.detectLiveFrameFormat("demo.HTML"), "html");
  assert.equal(domainMod.detectLiveFrameFormat("log.txt"), "txt");
  assert.equal(domainMod.detectLiveFrameFormat("workflow.md"), "md");

  const encoded = domainMod.serializeLiveFrameConfig({ path: "Agent产出\\diagram.svg" });
  const parsed = domainMod.parseLiveFrameConfig(encoded);
  assert.deepEqual(parsed, {
    schemaVersion: 1,
    path: "Agent产出/diagram.svg",
    format: "svg",
  });
  assert.deepEqual(domainMod.parseLiveFrameConfig("notes/plan.md"), {
    schemaVersion: 1,
    path: "notes/plan.md",
    format: "md",
  });
  assert.equal(domainMod.parseLiveFrameConfig("{\"schemaVersion\":1,\"path\":\"../bad.md\"}"), null);
});

test("extractEditableSourceFromMarkdown parses both Youjula notes and plain external TODO.md files", () => {
  const managed = [
    "---",
    'title: "TODO"',
    'type: "checklist"',
    "---",
    "",
    "# TODO",
    "",
    "- [x] 完成搭建",
    "- [ ] 运行验证",
    "",
    "<!-- youjula:card-end -->",
    "",
    "下方个人备注不回灌卡片",
    "",
  ].join("\n");
  assert.deepEqual(vaultMod.extractEditableSourceFromMarkdown(managed, "checklist"), {
    title: "TODO",
    text: "- [x] 完成搭建\n- [ ] 运行验证",
  });

  const plainExternal = "# Sprint\n\n- [ ] Item A\n- [x] Item B\n";
  assert.deepEqual(vaultMod.extractEditableSourceFromMarkdown(plainExternal, "checklist"), {
    title: "Sprint",
    text: "- [ ] Item A\n- [x] Item B",
  });

  const unmanagedPlainNote = "# Section 1\n\nBody paragraph stays intact.";
  assert.deepEqual(vaultMod.extractEditableSourceFromMarkdown(unmanagedPlainNote, "note"), {
    text: "# Section 1\n\nBody paragraph stays intact.",
  });
});

test("buildAgentCopyPrompt includes selected live-frame/checklist, 1-hop relation neighbors, resolveCardText drafts, and abs paths for note/link", () => {
  const cards = [
    {
      id: "p1",
      boardId: "b1",
      sourceId: "s1",
      x: 0,
      y: 0,
      w: 440,
      h: 340,
      kind: "live-frame",
      title: "workflow.md",
      text: domainMod.serializeLiveFrameConfig({ path: "Agent产出/workflow.md" }),
      sourceRevision: 1,
    },
    {
      id: "p2",
      boardId: "b1",
      sourceId: "s2",
      x: 500,
      y: 0,
      w: 300,
      h: 200,
      kind: "checklist",
      title: "TODO",
      text: "- [x] init\n- [ ] implement feature\n- [ ] verify host",
      sourceRevision: 1,
    },
    {
      id: "p3",
      boardId: "b1",
      sourceId: "s3",
      x: 0,
      y: 400,
      w: 300,
      h: 200,
      kind: "note",
      title: "背景需求",
      text: "旧草稿内容",
      sourceRevision: 1,
    },
  ];
  const relations = [
    { id: "r1", boardId: "b1", from: "p3", to: "p1", fromPort: "out", toPort: "in" },
  ];
  const pathMap = {
    s2: "Youjula Workbench/画板/工作区/TODO.md",
    s3: "Youjula Workbench/画板/工作区/背景需求.md",
  };
  const prompt = domainMod.buildAgentCopyPrompt({
    boardTitle: "开发看板",
    selectedCards: [cards[0], cards[1]],
    allBoardCards: cards,
    relations,
    resolveNotePath: (c) =>
      c.kind === "live-frame"
        ? domainMod.parseLiveFrameConfig(c.text)?.path ?? null
        : (pathMap[c.sourceId] ?? null),
    resolveCardText: (c) =>
      c.id === "p3" ? "实时未保存草稿内容" : c.text,
    vaultBasePath: "G:\\Vault",
  });

  assert.equal(prompt.neighborCount, 1);
  assert.match(prompt.summary, /2 张卡片/);
  assert.match(prompt.summary, /1 条关联/);
  assert.match(prompt.text, /## 工作台上下文 · 开发看板/);
  assert.match(prompt.text, /G:\\Vault\\Agent产出\\workflow\.md/);
  assert.match(prompt.text, /G:\\Vault\\Youjula Workbench\\画板\\工作区\\背景需求\.md/);
  assert.match(prompt.text, /实时未保存草稿内容/);
  assert.match(prompt.text, /- \[ \] implement feature/);
  assert.doesNotMatch(prompt.text, /- \[x\] init/);
  assert.match(prompt.text, /### 关联上下文/);
  assert.match(prompt.text, /背景需求/);
  assert.match(prompt.text, /\[便签\]/);
  assert.match(prompt.text, /### 同步约定/);
  assert.match(prompt.text, /<!-- youjula:card-end -->/);
});

test("dispatchBoardPaste uses 60% majority checkbox threshold and passes kind to callback", () => {
  const created = [];
  const notices = [];
  const ws = {
    pasteCollection: () => {},
    fail: (e) => {
      throw e;
    },
    captureImport: (x, y) => ({ boardId: "b1", boardRevision: 0, x, y, imageOnly: false }),
    importFiles: () => {},
    importLink: () => {},
    createCard: (kind, x, y, title, text) => created.push({ kind, x, y, title, text }),
  };

  const res = pasteMod.dispatchBoardPaste({
    text: "# 发布清单\n- [ ] 跑通四门禁\n- [x] 验证真机截图",
    files: [],
    point: { x: 400, y: 300 },
    workspace: ws,
    noteOffset: { x: -150, y: -100 },
    onPlainTextCreated: (title, kind) => notices.push({ title, kind }),
  });
  assert.equal(res.kind, "checklist");
  assert.equal(created[0].kind, "checklist");
  assert.equal(created[0].title, "发布清单");
  assert.deepEqual(notices[0], { title: "发布清单", kind: "checklist" });
  assert.match(created[0].text, /- \[ \] 跑通四门禁/);

  const articleRes = pasteMod.dispatchBoardPaste({
    text: [
      "# 长文设计说明",
      "第一段正文内容。",
      "第二段背景解释。",
      "第三段方案分析。",
      "第四段兼容说明。",
      "第五段回滚说明。",
      "- [ ] 零星待办 1",
      "- [ ] 零星待办 2",
    ].join("\n"),
    files: [],
    point: { x: 500, y: 300 },
    workspace: ws,
    noteOffset: { x: -150, y: -100 },
    onPlainTextCreated: (title, kind) => notices.push({ title, kind }),
  });
  assert.equal(articleRes.kind, "note");
  assert.equal(created[1].kind, "note");
  assert.deepEqual(notices[1], { title: "长文设计说明", kind: "note" });
});

test("cardToContext hides raw live-frame JSON and patchTimelineNoteFrontmatter rejects non-markdown files", async () => {
  const ctx = consoleUtilsMod.cardToContext({
    id: "lf-1",
    boardId: "b1",
    sourceId: "s-lf",
    x: 0,
    y: 0,
    w: 440,
    h: 340,
    kind: "live-frame",
    title: "architecture.svg",
    text: domainMod.serializeLiveFrameConfig({ path: "Agent产出/architecture.svg", format: "svg" }),
    sourceRevision: 1,
  });
  assert.equal(ctx.text, "[嵌入文件: Agent产出/architecture.svg]");
  assert.doesNotMatch(ctx.text, /schemaVersion/);

  let modifiedCalled = false;
  await assert.rejects(
    () =>
      timelineIoMod.patchTimelineNoteFrontmatter(
        {
          vault: {
            getAbstractFileByPath: () => null,
            read: async () => "",
            modify: async () => {
              modifiedCalled = true;
            },
          },
        },
        "Agent产出/architecture.svg",
        { status: "待整理" },
        () => {},
      ),
    /非 Markdown/,
  );
  assert.equal(modifiedCalled, false);
});

test("VaultStore skips wrapper notes for live-frame, syncs external TODO.md edits with echo guard, and tracks renames", async () => {
  const vaultRoot = join(tempDir, "vault-store-live");
  const port = createDiskVaultPort(vaultRoot);
  const store = new vaultMod.VaultStore(port, {
    statePath: ".obsidian/plugins/youjula-workbench/state.json",
    notesRootDir: "Youjula Workbench/画板",
    attachmentsDir: "Youjula Workbench/attachments",
  });

  const mutations = [];
  store.subscribeMutation((m) => mutations.push(m));

  await store.execute(cmd({ type: "board.create", id: "b1", title: "实验画板" }));

  const lfId = "live-src-1";
  const lfPath = "Agent产出/workflow.md";
  await store.execute(
    cmd({
      type: "source.create",
      id: lfId,
      kind: "live-frame",
      title: "workflow.md",
      text: domainMod.serializeLiveFrameConfig({ path: lfPath }),
    }),
  );
  assert.equal(store.getSourceNotePath(lfId), lfPath);
  assert.equal(await store.ensureSourceNote(lfId), lfPath);
  assert.equal(
    existsSync(join(vaultRoot, "Youjula Workbench/画板/workflow.md")),
    false,
    "live-frame must not duplicate a wrapper note under notesRootDir",
  );

  // Rename of external file updates live-frame bound path & title
  const renamed = await store.handleExternalRename(lfPath, "Agent产出/workflow-v2.md");
  assert.equal(renamed, true);
  assert.equal(store.getSourceNotePath(lfId), "Agent产出/workflow-v2.md");
  const snapAfterRename = store.snapshot();
  const lfVer = snapAfterRename.versions.find(
    (v) => v.id === snapAfterRename.sources.find((s) => s.id === lfId)?.versionId,
  );
  assert.equal(lfVer?.title, "workflow-v2.md");

  // Create checklist card placed on board -> external disk edit syncs cleanly with echo guard
  const todoId = "todo-src-1";
  await store.execute(
    cmd({
      type: "source.create",
      id: todoId,
      kind: "checklist",
      title: "TODO",
      text: "- [ ] 第一步\n- [ ] 第二步",
    }),
  );
  await store.execute(
    cmd(
      {
        type: "layout.patch",
        boardId: "b1",
        placements: [
          { id: "pl-todo", boardId: "b1", sourceId: todoId, x: 40, y: 40, w: 300, h: 168 },
        ],
      },
      { "board:b1": 0, [`source:${todoId}`]: 1 },
    ),
  );

  assert.equal(store.isLiveFrameSource(lfId), true);
  assert.equal(store.isLiveFrameSource(todoId), false);

  const todoPath = store.getSourceNotePath(todoId);
  assert.ok(todoPath && existsSync(join(vaultRoot, todoPath)));
  const ownRaw = await readFile(join(vaultRoot, todoPath), "utf8");

  // Self-echo should be suppressed cleanly without bumping revision
  const revBeforeEcho = store.snapshot().sources.find((s) => s.id === todoId)?.revision;
  const echoResult = await store.syncExternalMarkdownModify(todoPath, ownRaw);
  assert.equal(echoResult, false);
  assert.equal(store.snapshot().sources.find((s) => s.id === todoId)?.revision, revBeforeEcho);

  // Fast external modification immediately after internal save (different content within 5s) must STILL sync!
  const fastExternalRaw = ownRaw.replace("- [ ] 第一步", "- [x] 第一步");
  const fastSynced = await store.syncExternalMarkdownModify(todoPath, fastExternalRaw);
  assert.equal(fastSynced, true);
  const fastExtMutation = mutations.findLast((m) => m.actionType === "source.external-sync");
  assert.equal(fastExtMutation?.sourceId, todoId);
  assert.equal(fastExtMutation?.prevText, "- [ ] 第一步\n- [ ] 第二步");

  // Subsequent external Agent modification updates source revision & preserves old version for undo
  const agentUpdatedRaw = fastExternalRaw.replace("- [ ] 第二步", "- [ ] 第二步\n- [ ] 第三步");
  const synced = await store.syncExternalMarkdownModify(todoPath, agentUpdatedRaw);
  assert.equal(synced, true);
  const snapAfterExt = store.snapshot();
  const todoSrc = snapAfterExt.sources.find((s) => s.id === todoId);
  const todoVer = snapAfterExt.versions.find((v) => v.id === todoSrc?.versionId);
  assert.equal(todoSrc?.revision, revBeforeEcho + 2);
  assert.equal(todoVer?.text, "- [x] 第一步\n- [ ] 第二步\n- [ ] 第三步");
  const lastExtMutation = mutations.findLast((m) => m.actionType === "source.external-sync");
  assert.equal(lastExtMutation?.sourceId, todoId);
  assert.equal(lastExtMutation?.prevText, "- [x] 第一步\n- [ ] 第二步");

  // Internal write followed by authoritative read inside enqueueStoreMutation (no rawText arg)
  // suppresses own echo and syncs external disk edits cleanly.
  await store.execute(
    cmd(
      {
        type: "source.update",
        id: todoId,
        title: "TODO",
        text: "- [x] 第一步\n- [ ] 第二步\n- [ ] 第三步",
      },
      { [`source:${todoId}`]: revBeforeEcho + 2 },
    ),
  );
  assert.equal(await store.syncExternalMarkdownModify(todoPath), false);
  const diskAfterSave = await readFile(join(vaultRoot, todoPath), "utf8");
  const directExternalRaw = diskAfterSave.replace("- [ ] 第二步", "- [x] 第二步");
  await port.writeText(todoPath, directExternalRaw);
  assert.equal(await store.syncExternalMarkdownModify(todoPath), true);
  assert.equal(
    store.snapshot().versions.find(
      (v) => v.id === store.snapshot().sources.find((s) => s.id === todoId)?.versionId,
    )?.text,
    "- [x] 第一步\n- [x] 第二步\n- [ ] 第三步",
  );

  await store.flushPendingSave();
});

test("computeChecklistHeight accounts for optional syncStrip height and clamps to max", () => {
  const emptyBase = domainMod.computeChecklistHeight("");
  const emptyWithSync = domainMod.computeChecklistHeight("", { syncStrip: true });
  assert.equal(emptyWithSync - emptyBase, domainMod.CHECKLIST_HEIGHT.syncStrip);

  const threeItems = "- [ ] 第一项\n- [ ] 第二项\n- [ ] 第三项";
  assert.equal(
    domainMod.computeChecklistHeight(threeItems, { syncStrip: true }) -
      domainMod.computeChecklistHeight(threeItems),
    domainMod.CHECKLIST_HEIGHT.syncStrip,
  );

  const manyItems = Array.from({ length: 20 }, (_, i) => `- [ ] 第${i}项`).join("\n");
  assert.equal(
    domainMod.computeChecklistHeight(manyItems, { syncStrip: true }),
    domainMod.CHECKLIST_HEIGHT.max,
  );
});

test("live-session-store retains unacknowledged prevSnapshot across back-to-back writes, suppresses self-echo, and handles revert/rename", () => {
  sharedMod.clearLiveSessionStore();
  const scope = "G:\\Vault";
  const path = "Youjula Workbench/Agent产出/flow.md";

  sharedMod.seedLiveFileBaseline(scope, path, "v0");
  const baseline = sharedMod.getLiveSessionEntry(scope, path);
  assert.equal(baseline?.unacknowledged, false);
  assert.equal(baseline?.prevSnapshot, null);
  assert.equal(baseline?.lastContent, "v0");

  // Back-to-back external writes before user clicks "收到" must keep original "v0" as prevSnapshot
  assert.equal(sharedMod.recordExternalLiveFileContent(scope, path, "v1"), true);
  assert.equal(sharedMod.recordExternalLiveFileContent(scope, path, "v2"), true);
  const afterSecond = sharedMod.getLiveSessionEntry(scope, path);
  assert.equal(afterSecond?.unacknowledged, true);
  assert.equal(afterSecond?.lastContent, "v2");
  assert.equal(afterSecond?.prevSnapshot, "v0");

  // External revert back to exact prevSnapshot auto-clears the pending strip
  assert.equal(sharedMod.recordExternalLiveFileContent(scope, path, "v0"), true);
  const revertedExternally = sharedMod.getLiveSessionEntry(scope, path);
  assert.equal(revertedExternally?.unacknowledged, false);
  assert.equal(revertedExternally?.prevSnapshot, null);

  // New external write marks unacknowledged, then acknowledge clears & promotes baseline
  sharedMod.recordExternalLiveFileContent(scope, path, "v3");
  assert.equal(sharedMod.getLiveSessionEntry(scope, path)?.prevSnapshot, "v0");
  assert.equal(sharedMod.acknowledgeLiveFileUpdate(scope, path), true);
  const acked = sharedMod.getLiveSessionEntry(scope, path);
  assert.equal(acked?.unacknowledged, false);
  assert.equal(acked?.prevSnapshot, null);
  assert.equal(acked?.lastContent, "v3");

  // Self-echo suppression within 5s for identical content; genuinely different content still records
  sharedMod.markLiveFileInternalWrite(scope, path, "v3-echo");
  assert.equal(sharedMod.recordExternalLiveFileContent(scope, path, "v3-echo"), false);
  assert.equal(sharedMod.recordExternalLiveFileContent(scope, path, "v4"), true);
  const afterExt = sharedMod.getLiveSessionEntry(scope, path);
  assert.equal(afterExt?.unacknowledged, true);
  assert.equal(afterExt?.prevSnapshot, "v3");

  // Rename migrates entry & preserves unacknowledged state
  const movedPath = "Youjula Workbench/Agent产出/flow-v2.md";
  sharedMod.renameLiveSessionEntry(scope, path, movedPath);
  assert.equal(sharedMod.getLiveSessionEntry(scope, path), null);
  const movedEntry = sharedMod.getLiveSessionEntry(scope, movedPath);
  assert.equal(movedEntry?.unacknowledged, true);
  assert.equal(movedEntry?.prevSnapshot, "v3");

  sharedMod.clearLiveSessionStore();
});

test("placeholder live-frame config roundtrips cleanly and buildAgentCopyPrompt distinguishes pending placeholder paths", () => {
  const encoded = domainMod.serializeLiveFrameConfig({
    path: "Youjula Workbench/Agent产出/draft.svg",
    format: "svg",
    placeholder: true,
  });
  const parsed = domainMod.parseLiveFrameConfig(encoded);
  assert.deepEqual(parsed, {
    schemaVersion: 1,
    path: "Youjula Workbench/Agent产出/draft.svg",
    format: "svg",
    placeholder: true,
  });

  const placeholderCard = {
    id: "ph-1",
    boardId: "b1",
    sourceId: "s-ph",
    x: 0,
    y: 0,
    w: 440,
    h: 340,
    kind: "live-frame",
    title: "draft.svg",
    text: encoded,
    sourceRevision: 1,
  };

  const pendingPrompt = domainMod.buildAgentCopyPrompt({
    boardTitle: "原型",
    selectedCards: [placeholderCard],
    allBoardCards: [placeholderCard],
    relations: [],
    resolveNotePath: () => null,
    fileExists: () => false,
    agentOutputDir: "Youjula Workbench/Agent产出",
  });
  assert.match(pendingPrompt.text, /\[待生成嵌入文件 · SVG\]/);
  assert.match(pendingPrompt.text, /新建并写入/);
  assert.match(pendingPrompt.text, /Youjula Workbench\/Agent产出/);

  const existingPrompt = domainMod.buildAgentCopyPrompt({
    boardTitle: "原型",
    selectedCards: [placeholderCard],
    allBoardCards: [placeholderCard],
    relations: [],
    resolveNotePath: () => null,
    fileExists: () => true,
    agentOutputDir: "Youjula Workbench/Agent产出",
  });
  assert.match(existingPrompt.text, /\[嵌入文件 · SVG\]/);
  assert.doesNotMatch(existingPrompt.text, /待生成嵌入文件/);
});

test("extractObsidianVaultRelPaths parses encoded obsidian URIs and filters mismatched vaults", () => {
  const raw = [
    "# comment",
    "obsidian://open?vault=test-vault&file=Youjula%20Workbench%2FAgent%E4%BA%A7%E5%87%BA%2Farch.svg",
    "obsidian://open?vault=other-vault&file=secret.md",
    "obsidian://open?vault=test-vault&file=../escape.md",
    "obsidian://open?vault=test-vault&file=notes%2F%E9%9C%80%E6%B1%82",
    "obsidian://open?vault=test-vault&file=Youjula%20Workbench%2FAgent%E4%BA%A7%E5%87%BA%2Farch.svg",
  ].join("\n");

  assert.deepEqual(domainMod.extractObsidianVaultRelPaths(raw, "test-vault"), [
    "Youjula Workbench/Agent产出/arch.svg",
    "notes/需求",
  ]);
  assert.deepEqual(domainMod.extractObsidianVaultRelPaths("just plain text", "test-vault"), []);
});

test("filterUnmountedAiOutputFiles deduplicates across all boards and preserves isSessionNew priority", () => {
  const agentDir = "Youjula Workbench/Agent产出";
  const files = [
    { path: `${agentDir}/old-unmounted.svg`, name: "old-unmounted.svg", ext: "svg", mtime: 200 },
    { path: `${agentDir}/on-board-b.md`, name: "on-board-b.md", ext: "md", mtime: 500 },
    { path: `${agentDir}/session-new.html`, name: "session-new.html", ext: "html", mtime: 300 },
    { path: "OtherDir/ignore.svg", name: "ignore.svg", ext: "svg", mtime: 900 },
  ];
  const placements = [
    { id: "p-b2", boardId: "board-2", sourceId: "s-lf-b2" },
    { id: "p-frame", boardId: "board-2", frame: { layout: "group" }, sourceId: "s-frame" },
  ];
  const sourceById = new Map([
    ["s-lf-b2", { kind: "live-frame", versionId: "v-b2" }],
    ["s-lf-trashed", { kind: "live-frame", versionId: "v-trashed" }],
  ]);
  const versionById = new Map([
    ["v-b2", { text: domainMod.serializeLiveFrameConfig({ path: `${agentDir}/on-board-b.md` }) }],
    ["v-trashed", { text: domainMod.serializeLiveFrameConfig({ path: `${agentDir}/old-unmounted.svg` }) }],
  ]);
  const sessionNew = new Set([`${agentDir.toLowerCase()}/session-new.html`]);

  const items = pasteMod.filterUnmountedAiOutputFiles(
    files,
    agentDir,
    placements,
    sourceById,
    versionById,
    sessionNew,
  );
  assert.deepEqual(
    items.map((x) => ({ path: x.path, isSessionNew: x.isSessionNew })),
    [
      { path: `${agentDir}/session-new.html`, isSessionNew: true },
      { path: `${agentDir}/old-unmounted.svg`, isSessionNew: false },
    ],
  );
});

test("collectAgentContextGraph gathers selected non-frame targets and 1-hop non-frame neighbors", () => {
  const cards = [
    { id: "c1", boardId: "b1", sourceId: "s1", x: 0, y: 0, w: 300, h: 200, kind: "checklist", title: "T", text: "", sourceRevision: 1 },
    { id: "c2", boardId: "b1", sourceId: "s2", x: 400, y: 0, w: 300, h: 200, kind: "live-frame", title: "L", text: "", sourceRevision: 1 },
    { id: "c3", boardId: "b1", sourceId: "s3", x: 800, y: 0, w: 300, h: 200, kind: "note", title: "2hop", text: "", sourceRevision: 1 },
    { id: "f1", boardId: "b1", sourceId: "", x: 0, y: 0, w: 500, h: 400, kind: "frame", title: "G", text: "", frame: { layout: "group" }, sourceRevision: 1 },
  ];
  const relations = [
    { id: "r1", boardId: "b1", from: "c1", to: "c2", fromPort: "r", toPort: "l" },
    { id: "r2", boardId: "b1", from: "c2", to: "c3", fromPort: "r", toPort: "l" },
    { id: "r3", boardId: "b1", from: "c1", to: "f1", fromPort: "b", toPort: "t" },
  ];
  const graph = domainMod.collectAgentContextGraph({
    selectedIds: ["c1", "f1"],
    allBoardCards: cards,
    relations,
  });
  assert.deepEqual(graph.targetIds, ["c1"]);
  assert.deepEqual(graph.neighborIds, ["c2"]);
  assert.deepEqual(graph.relationIds, ["r1"]);
});

test("VaultStore.handleExternalRename preserves live-frame placeholder flag", async () => {
  const vaultRoot = join(tempDir, "vault-store-placeholder-rename");
  const port = createDiskVaultPort(vaultRoot);
  const store = new vaultMod.VaultStore(port, {
    statePath: ".obsidian/plugins/youjula-workbench/state.json",
    notesRootDir: "Youjula Workbench/画板",
    attachmentsDir: "Youjula Workbench/attachments",
  });
  await store.execute(cmd({ type: "board.create", id: "b1", title: "占位重命名" }));
  const srcId = "live-ph-1";
  const oldPath = "Youjula Workbench/Agent产出/pending-arch.svg";
  const newPath = "Youjula Workbench/Agent产出/renamed-arch.svg";
  await store.execute(
    cmd({
      type: "source.create",
      id: srcId,
      kind: "live-frame",
      title: "pending-arch.svg",
      text: domainMod.serializeLiveFrameConfig({ path: oldPath, placeholder: true }),
    }),
  );

  const renamed = await store.handleExternalRename(oldPath, newPath);
  assert.equal(renamed, true);
  assert.equal(store.getSourceNotePath(srcId), newPath);
  const snap = store.snapshot();
  const src = snap.sources.find((s) => s.id === srcId);
  const ver = snap.versions.find((v) => v.id === src?.versionId);
  const cfg = domainMod.parseLiveFrameConfig(ver?.text ?? "");
  assert.equal(cfg?.path, newPath);
  assert.equal(cfg?.placeholder, true);
});

test("vault-drag-drop handles strict hasVaultDragPayload and resolves safe vault files with extensionless .md & trackedSourceId", async () => {
  const existingFiles = new Set([
    ".obsidian/plugins/youjula-workbench/state.json",
    "Youjula Workbench/attachments/pic.png",
    "Youjula Workbench/画板/回收站/old.md",
    "Youjula Workbench/Agent产出/arch.svg",
    "notes/需求.md",
    "notes/已跟踪笔记.md",
  ]);
  const appMock = {
    dragManager: { draggable: null },
    vault: {
      getName: () => "test-vault",
      adapter: {
        stat: async (p) => (existingFiles.has(p) ? { type: "file", mtime: 1000, size: 64 } : null),
      },
    },
  };
  const makeDt = (types, data = {}) => ({
    types,
    getData: (k) => data[k] ?? "",
  });

  // Strict vs non-strict payload checks
  assert.equal(vaultDragDropMod.hasVaultDragPayload(null, appMock, true), false);
  assert.equal(
    vaultDragDropMod.hasVaultDragPayload(makeDt(["application/x-youjula-chat-note", "text/plain"]), appMock, false),
    false,
  );
  assert.equal(
    vaultDragDropMod.hasVaultDragPayload(makeDt(["Files", "text/uri-list"]), appMock, false),
    false,
  );
  assert.equal(
    vaultDragDropMod.hasVaultDragPayload(makeDt(["text/plain"], { "text/plain": "plain sentence" }), appMock, false),
    true,
  );
  assert.equal(
    vaultDragDropMod.hasVaultDragPayload(makeDt(["text/plain"], { "text/plain": "plain sentence" }), appMock, true),
    false,
  );
  assert.equal(
    vaultDragDropMod.hasVaultDragPayload(
      makeDt(["text/uri-list"], { "text/uri-list": "obsidian://open?vault=test-vault&file=notes%2F%E9%9C%80%E6%B1%82" }),
      appMock,
      true,
    ),
    true,
  );
  appMock.dragManager.draggable = { type: "file", file: { path: "notes/需求.md" } };
  assert.equal(vaultDragDropMod.hasVaultDragPayload(makeDt(["text/plain"]), appMock, true), true);

  // resolveDroppedVaultFiles filtering, traversal rejection, extensionless .md, and trackedSourceId lookup
  appMock.dragManager.draggable = {
    type: "files",
    files: [
      { path: ".obsidian/plugins/youjula-workbench/state.json" },
      { path: "Youjula Workbench/attachments/pic.png" },
      { path: "Youjula Workbench/画板/回收站/old.md" },
      { path: "../outside-vault.md" },
      { path: "notes/已跟踪笔记.md" },
    ],
  };
  const dtDrop = makeDt(["text/uri-list"], {
    "text/uri-list": [
      "obsidian://open?vault=test-vault&file=notes%2F%E9%9C%80%E6%B1%82",
      "obsidian://open?vault=test-vault&file=Youjula%20Workbench%2FAgent%E4%BA%A7%E5%87%BA%2Farch.svg",
    ].join("\n"),
  });
  const storeMock = {
    attachmentsDir: "Youjula Workbench/attachments",
    notesRootDir: "Youjula Workbench/画板",
    getSourceIdByPath: (rel) => (rel === "notes/已跟踪笔记.md" ? "tracked-src-1" : null),
  };
  const normalizePath = (p) => String(p ?? "").replaceAll("\\", "/").replace(/^\/+|\/+$/g, "");
  const resolved = await vaultDragDropMod.resolveDroppedVaultFiles(dtDrop, appMock, storeMock, { normalizePath });
  assert.deepEqual(resolved, [
    { path: "notes/已跟踪笔记.md", ext: "md", trackedSourceId: "tracked-src-1", size: 64 },
    { path: "notes/需求.md", ext: "md", trackedSourceId: null, size: 64 },
    { path: "Youjula Workbench/Agent产出/arch.svg", ext: "svg", trackedSourceId: null, size: 64 },
  ]);
});

test("universal imageMime, readableFile, VaultStore.putAttachment, and vault-drag-drop accept new media & data formats safely", async () => {
  const enc = new TextEncoder();

  // GIF89a: valid 1x1 + trailer passes; 10-byte / 0x0 stub rejected
  const gifBytes = new Uint8Array(14);
  gifBytes.set(enc.encode("GIF89a"), 0);
  gifBytes[6] = 1;
  gifBytes[8] = 1;
  gifBytes[13] = 0x3b;
  assert.equal(domainMod.imageMime(gifBytes), "image/gif");

  const truncatedGif = new Uint8Array(10);
  truncatedGif.set(enc.encode("GIF89a\x01\x00\x01\x00"), 0);
  assert.equal(domainMod.imageMime(truncatedGif), null);

  // Oversized PNG header detected prior to decode (10000x5000 = 50MP > 40MP)
  const hugePng = new Uint8Array(24);
  hugePng.set([137, 80, 78, 71, 13, 10, 26, 10], 0);
  hugePng.set([73, 72, 68, 82], 12);
  new DataView(hugePng.buffer).setUint32(16, 10000, false);
  new DataView(hugePng.buffer).setUint32(20, 5000, false);
  assert.deepEqual(sharedMod.readRasterDimensions(hugePng), { width: 10000, height: 5000 });

  // AVIF (major brand & compatible brand under mif1)
  const avifMajor = new Uint8Array(24);
  avifMajor.set([0, 0, 0, 24], 0);
  avifMajor.set(enc.encode("ftypavif"), 4);
  assert.equal(domainMod.imageMime(avifMajor), "image/avif");

  const avifCompat = new Uint8Array(28);
  avifCompat.set([0, 0, 0, 28], 0);
  avifCompat.set(enc.encode("ftypmif1"), 4);
  avifCompat.set([0, 0, 0, 0], 12);
  avifCompat.set(enc.encode("miafavif"), 16);
  assert.equal(domainMod.imageMime(avifCompat), "image/avif");

  // BMP valid DIB header vs fake text "BM...."
  const bmpValid = new Uint8Array(30);
  bmpValid[0] = 0x42;
  bmpValid[1] = 0x4d;
  bmpValid[14] = 40;
  assert.equal(domainMod.imageMime(bmpValid), "image/bmp");

  const bmpFakeText = enc.encode("BM not actually a bitmap header at all!!");
  assert.equal(domainMod.imageMime(bmpFakeText), null);

  // ICO
  const icoBytes = new Uint8Array(24);
  icoBytes.set([0, 0, 1, 0, 1, 0], 0);
  assert.equal(domainMod.imageMime(icoBytes), "image/x-icon");

  // SVG & HTML MUST remain excluded from raster imageMime
  assert.equal(domainMod.imageMime(enc.encode("<svg xmlns='http://www.w3.org/2000/svg'></svg>")), null);
  assert.equal(domainMod.imageMime(enc.encode("<!doctype html><html></html>")), null);

  // MOV / MP3 MPEG-2 / ADTS AAC / OPUS / OGV / PDF padded EOF / JSON / CSV / YAML
  const movBytes = new Uint8Array(24);
  movBytes.set([0, 0, 0, 24], 0);
  movBytes.set(enc.encode("ftypqt  "), 4);
  assert.deepEqual(domainMod.readableFile(movBytes, "clip.mov"), {
    kind: "video",
    mime: "video/quicktime",
  });

  const mpeg2Mp3 = new Uint8Array([0xff, 0xf3, 0x40, 0x00, 0x00, 0x00]);
  assert.deepEqual(domainMod.readableFile(mpeg2Mp3, "voice.mp3"), {
    kind: "audio",
    mime: "audio/mpeg",
  });

  const adtsAac = new Uint8Array([0xff, 0xf1, 0x50, 0x80, 0x00, 0x00]);
  assert.deepEqual(domainMod.readableFile(adtsAac, "voice.aac"), {
    kind: "audio",
    mime: "audio/aac",
  });

  const opusBytes = new Uint8Array(40);
  opusBytes.set(enc.encode("OggS"), 0);
  opusBytes.set(enc.encode("OpusHead"), 28);
  assert.deepEqual(domainMod.readableFile(opusBytes, "note.opus"), {
    kind: "audio",
    mime: "audio/ogg",
  });

  const ogvBytes = new Uint8Array(40);
  ogvBytes.set(enc.encode("OggS"), 0);
  ogvBytes.set(enc.encode("theora"), 28);
  assert.deepEqual(domainMod.readableFile(ogvBytes, "demo.ogv"), {
    kind: "video",
    mime: "video/ogg",
  });

  const pdfBytes = new Uint8Array(2200);
  pdfBytes.set(enc.encode("%PDF-1.7\n1 0 obj\n"), 0);
  pdfBytes.set(enc.encode("\n%%EOF\n"), 200);
  assert.deepEqual(domainMod.readableFile(pdfBytes, "spec.pdf"), {
    kind: "document",
    mime: "application/pdf",
  });

  // Markdown file mentioning %PDF-1.7 and %%EOF must remain text/markdown
  const mdMentioningPdf = enc.encode("%PDF-1.7\n# 说明文档\n结尾示例 %%EOF\n");
  assert.deepEqual(domainMod.readableFile(mdMentioningPdf, "notes.md"), {
    kind: "document",
    mime: "text/markdown",
  });
  // Non-zero-offset %PDF signature must not be treated as PDF
  const offsetPdf = enc.encode("preamble %PDF-1.7\n%%EOF\n");
  assert.equal(domainMod.readableFile(offsetPdf, "weird.bin"), null);

  assert.deepEqual(domainMod.readableFile(enc.encode('{"ok":true}\n'), "cfg.json"), {
    kind: "document",
    mime: "application/json",
  });
  assert.deepEqual(domainMod.readableFile(enc.encode("a,b\n1,2\n"), "data.csv"), {
    kind: "document",
    mime: "text/csv",
  });
  assert.deepEqual(domainMod.readableFile(enc.encode("key: val\n"), "cfg.yaml"), {
    kind: "document",
    mime: "text/plain",
  });

  // 32 MiB ceiling check
  assert.equal(domainMod.MAX_FILE_BYTES, 32 * 1024 * 1024);
  const overMax = new Uint8Array(domainMod.MAX_FILE_BYTES + 1);
  assert.throws(() => domainMod.readableFile(overMax, "huge.mp4"), /32 MiB/);

  // VaultStore.putAttachment persists new MIME extensions accurately
  const vaultRoot = join(tempDir, "vault-store-universal-media");
  const port = createDiskVaultPort(vaultRoot);
  const store = new vaultMod.VaultStore(port, {
    statePath: ".obsidian/plugins/youjula-workbench/state.json",
    notesRootDir: "Youjula Workbench/画板",
    attachmentsDir: "Youjula Workbench/attachments",
  });
  const gifMeta = await store.putAttachment(gifBytes, "anim.gif");
  assert.equal(gifMeta.mime, "image/gif");
  assert.equal(gifMeta.ext, "gif");
  const movMeta = await store.putAttachment(movBytes, "clip.mov");
  assert.equal(movMeta.mime, "video/quicktime");
  assert.equal(movMeta.ext, "mov");
  const jsonMeta = await store.putAttachment(enc.encode('{"k":1}'), "cfg.json");
  assert.equal(jsonMeta.mime, "application/json");
  assert.equal(jsonMeta.ext, "json");

  // vault-drag-drop extension allowlist
  for (const p of [
    "a/anim.gif",
    "a/img.avif",
    "a/clip.mov",
    "a/track.mp3",
    "a/voice.opus",
    "a/doc.pdf",
    "a/data.csv",
    "a/meta.json",
  ]) {
    assert.equal(vaultDragDropMod.isSupportedVaultDropExt(p), true, `Expected drop support for ${p}`);
  }
  for (const bad of ["a/bin.exe", "a/pkg.zip"]) {
    assert.equal(vaultDragDropMod.isSupportedVaultDropExt(bad), false, `Expected drop reject for ${bad}`);
  }

  // Sub-board custom cover accepts .ico (image/x-icon) matching IMAGE_FILE_ACCEPT
  const icoCoverMeta = await store.putAttachment(icoBytes, "favicon.ico");
  assert.equal(icoCoverMeta.mime, "image/x-icon");
  await store.execute(cmd({ type: "board.create", id: "b-ico", title: "图标封面" }));
  await store.execute(
    cmd(
      { type: "board.update", id: "b-ico", coverAttachmentId: icoCoverMeta.id },
      { "board:b-ico": 0 },
    ),
  );
  assert.equal(
    store.snapshot().boards.find((b) => b.id === "b-ico")?.coverAttachmentId,
    icoCoverMeta.id,
  );
});

test("buildAgentCopyPrompt omits writable Vault path and overwrite steps for historical snapshot cards", () => {
  const snapshotCard = {
    id: "snap-1",
    boardId: "b1",
    sourceId: "s-note-1",
    versionId: "v-hist-1",
    x: 0,
    y: 0,
    w: 320,
    h: 220,
    kind: "note",
    title: "旧版笔记",
    text: "快照正文内容",
    sourceRevision: 1,
  };
  const prompt = domainMod.buildAgentCopyPrompt({
    boardTitle: "历史预览",
    selectedCards: [snapshotCard],
    allBoardCards: [snapshotCard],
    relations: [],
    resolveNotePath: () => "Youjula Workbench/画板/历史预览/旧版笔记.md",
    vaultBasePath: "G:\\Vault",
    agentOutputDir: "Youjula Workbench/Agent产出",
  });
  assert.match(prompt.text, /历史快照（只读）/);
  assert.doesNotMatch(prompt.text, /Vault 路径:/);
  assert.doesNotMatch(prompt.text, /本机绝对路径:/);
  assert.doesNotMatch(prompt.text, /直接覆盖写入/);
});

test("documentPreview classifies formats, computes adaptive sizes, and builds bounded micro-previews", () => {
  // Layout classification & default sizes
  for (const [mime, name] of [
    ["text/csv", "metrics.csv"],
    ["text/csv", "table.tsv"],
    ["application/json", "config.json"],
    ["text/markdown", "notes.md"],
    ["text/plain", "deploy.yaml"],
    ["text/plain", "readme.txt"],
  ]) {
    const meta = domainMod.classifyDocumentFormat(mime, name);
    assert.equal(meta.layoutMode, "micro-preview", `Expected micro-preview for ${name}`);
    assert.deepEqual(domainMod.defaultDocumentPlacementSize(mime, name), { w: 340, h: 224 });
  }

  const pdfMeta = domainMod.classifyDocumentFormat("application/pdf", "spec.pdf");
  assert.equal(pdfMeta.layoutMode, "compact");
  assert.equal(pdfMeta.canInlineModal, true);
  assert.deepEqual(domainMod.defaultDocumentPlacementSize("application/pdf", "spec.pdf"), {
    w: 340,
    h: 100,
  });

  const docxMime = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  const docxMeta = domainMod.classifyDocumentFormat(docxMime, "contract.docx");
  assert.equal(docxMeta.layoutMode, "compact");
  assert.equal(docxMeta.canInlineModal, false);
  assert.deepEqual(domainMod.defaultDocumentPlacementSize(docxMime, "contract.docx"), {
    w: 340,
    h: 100,
  });

  // CSV micro-preview: 5 total rows x 6 cols -> capped to 3 columns & 3 data rows
  const csvSample = [
    "格式,类别,画布默认态,弹窗行为,上限,备注",
    "MP4,视频,卡内可播,全屏,32MiB,a",
    "MP3,音频,原生音频条,倍速,32MiB,b",
    "CSV,数据,微缩实景,网格,32MiB,c",
    "PDF,文档,紧凑名片,阅读器,32MiB,d",
  ].join("\n");
  const csvPrev = domainMod.buildDocumentMicroPreview("csv", csvSample);
  assert.equal(csvPrev.kind, "table");
  assert.deepEqual(csvPrev.headers, ["格式", "类别", "画布默认态"]);
  assert.equal(csvPrev.rows.length, 3);
  assert.equal(csvPrev.rows[0].length, 3);
  assert.equal(csvPrev.caption, "5 行 × 6 列 · 摘要实景");

  // JSON valid vs malformed fallback
  const validJsonPrev = domainMod.buildDocumentMicroPreview(
    "json",
    '{"workbench":"Youjula","limits":{"maxMiB":32},"video":["mp4"]}',
  );
  assert.equal(validJsonPrev.kind, "code");
  assert.equal(validJsonPrev.caption, "结构化配置 · 已自动缩进");
  assert.equal(validJsonPrev.lines.length, 4);

  const badJsonPrev = domainMod.buildDocumentMicroPreview("json", "\n{ broken json\nline2");
  assert.equal(badJsonPrev.kind, "code");
  assert.equal(badJsonPrev.caption, "JSON 文本 · 前 4 行摘要");
  assert.equal(badJsonPrev.lines[0], "{ broken json");

  // Markdown frontmatter strip + block extraction
  const mdSample = [
    "---",
    "title: hidden-meta",
    "tag: test",
    "---",
    "",
    "# 通用媒体与文档归档说明",
    "> 作为附件拖入以只读归档保存",
    "- 支持 **PNG** 与 `WebP` 图片",
    "普通补充正文",
  ].join("\n");
  const mdPrev = domainMod.buildDocumentMicroPreview("md", mdSample);
  assert.equal(mdPrev.kind, "markdown");
  assert.equal(mdPrev.caption, "只读文档归档");
  assert.deepEqual(mdPrev.blocks, [
    { kind: "title", text: "通用媒体与文档归档说明" },
    { kind: "quote", text: "作为附件拖入以只读归档保存" },
    { kind: "bullet", text: "• 支持 PNG 与 WebP 图片" },
    { kind: "text", text: "普通补充正文" },
  ]);

  // YAML / TXT skips leading blanks & limits to 4 lines
  const yamlPrev = domainMod.buildDocumentMicroPreview(
    "yaml",
    "\n\nruntime: obsidian\nstorage:\n  max_mib: 32\n  lru_mib: 64\nextra: ignored\n",
  );
  assert.equal(yamlPrev.kind, "code");
  assert.equal(yamlPrev.caption, "YAML 配置 · 前 4 行摘要");
  assert.deepEqual(yamlPrev.lines, [
    "runtime: obsidian",
    "storage:",
    "  max_mib: 32",
    "  lru_mib: 64",
  ]);

  // Empty & byte formatter
  assert.equal(domainMod.buildDocumentMicroPreview("txt", "   \n  ").kind, "empty");
  assert.equal(domainMod.formatByteSize(907), "907 B");
  assert.equal(domainMod.formatByteSize(1536), "1.5 KB");
});
