import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as esbuild from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");

let tempDir;
let domain;
let vaultMod;
let layoutMod;

function createMemVaultPort() {
  const files = new Map();
  return {
    async exists(rel) {
      return files.has(rel);
    },
    async mkdir() {},
    async readText(rel) {
      return files.get(rel) ?? "";
    },
    async writeText(rel, content) {
      files.set(rel, content);
    },
    async readBinary() {
      return new Uint8Array();
    },
    async writeBinary() {},
    async remove(rel) {
      files.delete(rel);
    },
    async rename(from, to) {
      const content = files.get(from) ?? "";
      files.set(to, content);
      files.delete(from);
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
  tempDir = await mkdtemp(join(tmpdir(), "youjula-cockpit-test-"));
  const compiledDomain = join(tempDir, "domain.mjs");
  const compiledVault = join(tempDir, "vault.mjs");
  const compiledLayout = join(tempDir, "layout.mjs");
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
      entryPoints: [resolve(root, "src/modules/vault/index.ts")],
      bundle: true,
      platform: "node",
      format: "esm",
      target: "node22",
      outfile: compiledVault,
    }),
    esbuild.build({
      entryPoints: [resolve(root, "src/core/frontend/application/cockpitNodeLayout.ts")],
      bundle: true,
      platform: "node",
      format: "esm",
      target: "node22",
      outfile: compiledLayout,
    }),
  ]);
  domain = await import(pathToFileURL(compiledDomain).href);
  vaultMod = await import(pathToFileURL(compiledVault).href);
  layoutMod = await import(pathToFileURL(compiledLayout).href);
});

after(async () => {
  if (tempDir) await rm(tempDir, { recursive: true, force: true });
});

test("isCockpitFilePath matches *_项目态势.md across nested paths and ignores normal notes", () => {
  assert.equal(domain.isCockpitFilePath("_项目态势.md"), true);
  assert.equal(domain.isCockpitFilePath("Youjula Workbench/Agent产出/五福_项目态势.md"), true);
  assert.equal(domain.isCockpitFilePath("Agent产出\\工作台_项目态势.MD"), true);
  assert.equal(domain.isCockpitFilePath("Agent产出/架构图.md"), false);
  assert.equal(domain.isCockpitFilePath("Agent产出/五福_项目态势.txt"), false);
});

test("parseCockpitMarkdown parses both indented-step and compact-seg real project markdown", () => {
  const wufuMd = [
    "# 五福三角洲 · 动态福卡制作",
    "",
    "## 行动",
    "- [ ] [P0] 验收蜂医暖金 V3 181 帧整镜 | 第 66 帧已过",
    "- [x] [P1] 暖金背景通用化 | 背景可复用",
    "- [ ] 补写无优先级前缀条目",
    "",
    "## 推进项",
    "- 蜂医 | 3/4 | 差整镜成品",
    "  - [x] 原始 UE 调光",
    "  - [x] C4D 发布适配",
    "  - [x] 彩图与遮罩同渲",
    "  - [~] 整镜成品验收",
    "  > 已验收第 66 帧，彩色与 16 位 Mask 一次输出。 —— 虚空氛围背景系统升级 · 2026-12-19",
    "- 骇爪 | 1/4 (+1基础) | ok,mid,wait,wait | 等新动画交付",
    "",
    "## 管线",
    "C4D 发布 -> B 机校验 -> *调光台调优* -> 彩图+Mask 同渲 -> AE",
    "",
    "## 指标",
    "- 单帧均值 | 11.6 s | B 机近 20 帧",
    "- 档位底线 | 禁统套 G 超采 | warn",
  ].join("\n");

  const parsed = domain.parseCockpitMarkdown(wufuMd);
  assert.equal(parsed.hasStructuredContent, true);
  assert.equal(parsed.title, "五福三角洲 · 动态福卡制作");
  assert.equal(parsed.actions.length, 3);
  assert.deepEqual(parsed.actions[0], {
    lineIndex: 3,
    done: false,
    prio: "P0",
    title: "验收蜂医暖金 V3 181 帧整镜",
    note: "第 66 帧已过",
  });
  assert.equal(parsed.actions[1].done, true);
  assert.equal(parsed.actions[2].prio, "P1");

  assert.equal(parsed.tracks.length, 2);
  assert.deepEqual(parsed.tracks[0].segs, ["ok", "ok", "ok", "run"]);
  assert.equal(parsed.tracks[0].steps.length, 4);
  assert.equal(parsed.tracks[0].quote, "已验收第 66 帧，彩色与 16 位 Mask 一次输出。");
  assert.equal(parsed.tracks[0].quoteSource, "虚空氛围背景系统升级 · 2026-12-19");
  assert.deepEqual(parsed.tracks[1].segs, ["ok", "mid", "wait", "wait"]);

  assert.equal(parsed.pipe.length, 5);
  assert.equal(parsed.pipe[2].text, "调光台调优");
  assert.equal(parsed.pipe[2].active, true);

  assert.equal(parsed.kpis.length, 2);
  assert.equal(parsed.kpis[0].warn, false);
  assert.equal(parsed.kpis[1].warn, true);
  assert.equal(parsed.kpis[1].label, "档位底线");
  assert.equal(parsed.kpis[1].value, "禁统套 G 超采");

  const unstructured = domain.parseCockpitMarkdown("# 随笔\n\n这里只有普通段落文字。");
  assert.equal(unstructured.hasStructuredContent, false);
});

test("toggleCockpitActionLine and toggleCockpitStepLine preserve exact CRLF endings and sync N/M score", () => {
  const crlf = [
    "# 演示项目",
    "",
    "## 行动",
    "- [ ] [P0] 第一件事 | 备注保持原样",
    "- [ ] [P1] 第二件事",
    "",
    "## 推进项",
    "- 蜂医 | 1/2 | 差一步",
    "  - [x] 第一步",
    "  - [~] 第二步",
    "",
  ].join("\r\n");

  const afterAction = domain.toggleCockpitActionLine(crlf, 3);
  assert.ok(afterAction);
  assert.equal(afterAction.includes("\r\n"), true);
  assert.equal(afterAction.replaceAll("\r\n", ""), afterAction.replace(/\r|\n/g, ""));
  assert.match(afterAction, /- \[x\] \[P0\] 第一件事 \| 备注保持原样\r\n- \[ \] \[P1\] 第二件事/);

  const backAction = domain.toggleCockpitActionLine(afterAction, 3);
  assert.equal(backAction, crlf);

  const afterStep = domain.toggleCockpitStepLine(crlf, 9);
  assert.ok(afterStep);
  assert.match(afterStep, /- 蜂医 \| 2\/2 \| 差一步\r\n/);
  assert.match(afterStep, /  - \[x\] 第二步\r\n/);
  assert.equal(afterStep.includes("\r\n"), true);

  const uncheckStep = domain.toggleCockpitStepLine(afterStep, 9);
  assert.ok(uncheckStep);
  assert.match(uncheckStep, /- 蜂医 \| 1\/2 \| 差一步\r\n/);
  assert.match(uncheckStep, /  - \[ \] 第二步\r\n/);
});

test("cockpitMarkdown supports single-Tab indentation and column-scoped (+N基础) score sync", () => {
  const tabMd = [
    "# Tab 缩进测试",
    "",
    "## 推进项",
    "- 骇爪 | 1/3 (+1基础) | 备注含 1/3 不得误改",
    "\t- [x] 原始 UE 调光",
    "\t- [-] C4D 发布适配",
    "\t- [ ] 新动画验收",
    "\t> Tab 缩进的原话出处 —— 实测记录 · 2026-12-19",
  ].join("\n");

  const parsed = domain.parseCockpitMarkdown(tabMd);
  assert.equal(parsed.tracks.length, 1);
  assert.equal(parsed.tracks[0].steps.length, 3);
  assert.deepEqual(parsed.tracks[0].segs, ["ok", "mid", "wait"]);
  assert.equal(parsed.tracks[0].quote, "Tab 缩进的原话出处");
  assert.equal(parsed.tracks[0].quoteSource, "实测记录 · 2026-12-19");

  // Checking off [-] step updates score from 1/3 (+1基础) -> 2/3 AND leaves col 3 "1/3" untouched
  const toggled = domain.toggleCockpitStepLine(tabMd, 5);
  assert.ok(toggled);
  assert.match(toggled, /- 骇爪 \| 2\/3 \| 备注含 1\/3 不得误改/);
  assert.match(toggled, /\t- \[x\] C4D 发布适配/);
});

test("liveFrame config auto-detects *_项目态势.md, supports explicit document view, and injects cockpit AI prompt contract", () => {
  const autoEncoded = domain.serializeLiveFrameConfig({
    path: "Youjula Workbench/Agent产出/五福_项目态势.md",
  });
  assert.deepEqual(domain.parseLiveFrameConfig(autoEncoded), {
    schemaVersion: 1,
    path: "Youjula Workbench/Agent产出/五福_项目态势.md",
    format: "md",
    view: "cockpit",
  });

  const explicitDoc = domain.serializeLiveFrameConfig({
    path: "Youjula Workbench/Agent产出/五福_项目态势.md",
    view: "document",
  });
  assert.deepEqual(domain.parseLiveFrameConfig(explicitDoc), {
    schemaVersion: 1,
    path: "Youjula Workbench/Agent产出/五福_项目态势.md",
    format: "md",
    view: "document",
  });

  // Non-md format strips cockpit view cleanly
  const nonMd = domain.parseLiveFrameConfig(
    JSON.stringify({ schemaVersion: 1, path: "Agent产出/a.txt", format: "txt", view: "cockpit" }),
  );
  assert.deepEqual(nonMd, { schemaVersion: 1, path: "Agent产出/a.txt", format: "txt" });

  const cockpitCard = {
    id: "ck-1",
    boardId: "b1",
    sourceId: "s1",
    x: 0,
    y: 0,
    w: 868,
    h: 620,
    kind: "live-frame",
    title: "五福 · 项目控台",
    text: autoEncoded,
    sourceRevision: 1,
  };
  const prompt = domain.buildAgentCopyPrompt({
    boardTitle: "五福制作",
    selectedCards: [cockpitCard],
    allBoardCards: [cockpitCard],
    relations: [],
    resolveNotePath: () => null,
    vaultBasePath: "G:\\Vault",
    agentOutputDir: "Youjula Workbench/Agent产出",
  });
  assert.match(prompt.text, /\[项目控台 · MD\]/);
  assert.match(prompt.text, /## 行动/);
  assert.match(prompt.text, /## 推进项/);
  assert.match(prompt.text, /不生成 HTML/);
});

test("VaultStore.handleExternalRename preserves view=cockpit on .md rename and drops it on non-.md rename", async () => {
  const port = createMemVaultPort();
  const store = new vaultMod.VaultStore(port, {
    statePath: ".obsidian/plugins/youjula-workbench/state.json",
    notesRootDir: "Youjula Workbench/画板",
    attachmentsDir: "Youjula Workbench/attachments",
  });
  await store.execute(cmd({ type: "board.create", id: "b1", title: "测试" }));

  const oldPath = "Youjula Workbench/Agent产出/五福_项目态势.md";
  const renamedMd = "Youjula Workbench/Agent产出/五福新名.md";
  const renamedTxt = "Youjula Workbench/Agent产出/五福归档.txt";
  await store.execute(
    cmd({
      type: "source.create",
      id: "src-ck",
      kind: "live-frame",
      title: "五福_项目态势.md",
      text: domain.serializeLiveFrameConfig({ path: oldPath, view: "cockpit" }),
    }),
  );

  assert.equal(await store.handleExternalRename(oldPath, renamedMd), true);
  let snap = store.snapshot();
  let ver = snap.versions.find((v) => v.id === snap.sources.find((s) => s.id === "src-ck")?.versionId);
  assert.deepEqual(domain.parseLiveFrameConfig(ver?.text ?? ""), {
    schemaVersion: 1,
    path: renamedMd,
    format: "md",
    view: "cockpit",
  });

  assert.equal(await store.handleExternalRename(renamedMd, renamedTxt), true);
  snap = store.snapshot();
  ver = snap.versions.find((v) => v.id === snap.sources.find((s) => s.id === "src-ck")?.versionId);
  assert.deepEqual(domain.parseLiveFrameConfig(ver?.text ?? ""), {
    schemaVersion: 1,
    path: renamedTxt,
    format: "txt",
  });
  await store.flushPendingSave();
});

test("cockpitNodeLayout enables auto-height and horizontal-only resize only for top-level cockpit cards", async () => {
  const cockpitText = domain.serializeLiveFrameConfig({
    path: "Youjula Workbench/Agent产出/五福_项目态势.md",
    view: "cockpit",
  });
  assert.deepEqual(layoutMod.defaultCardPlacementSize("live-frame", cockpitText), {
    w: 868,
    h: 620,
  });
  assert.deepEqual(
    layoutMod.defaultCardPlacementSize(
      "live-frame",
      domain.serializeLiveFrameConfig({ path: "Youjula Workbench/Agent产出/flow.md" }),
    ),
    { w: 440, h: 340 },
  );

  const topCard = {
    id: "c1",
    boardId: "b1",
    sourceId: "s1",
    x: 40,
    y: 72,
    w: 868,
    h: 620,
    kind: "live-frame",
    title: "项目控台",
    text: cockpitText,
    sourceRevision: 1,
  };
  const dims = layoutMod.resolveCardNodeDimensions(topCard, {
    width: 868,
    height: undefined,
    measured: { width: 868, height: 940 },
  });
  assert.equal(dims.height, undefined);
  assert.deepEqual(dims.style, { width: 868, height: "auto" });
  assert.deepEqual(dims.measured, { width: 868, height: 940 });
  assert.equal(
    layoutMod.resolveVisibleCardHeight({
      height: undefined,
      measured: { height: 940 },
      data: { card: topCard },
    }),
    940,
  );

  const topRz = layoutMod.resolveCardResizeConfig(topCard, { minWidth: 300, minHeight: 220 });
  assert.equal(topRz.position, "bottom-right");
  assert.equal(topRz.resizeDirection, "horizontal");
  assert.equal(topRz.nextHeight(620, 999), 620);

  // Inside a Frame/Column -> falls back to fixed height + standard resize to prevent column overlap
  const framedCard = { ...topCard, frameId: "frame-1" };
  const framedDims = layoutMod.resolveCardNodeDimensions(framedCard);
  assert.equal(framedDims.height, 620);
  assert.deepEqual(framedDims.style, { width: 868, height: 620 });
  const framedRz = layoutMod.resolveCardResizeConfig(framedCard, { minWidth: 300, minHeight: 220 });
  assert.equal(framedRz.position, "bottom-right");
  assert.equal(framedRz.resizeDirection, undefined);
  assert.equal(framedRz.nextHeight(620, 700), 700);

  // Free image/video lock aspect ratio on resize; framed media do not
  const freeVideo = { id: "vid-1", kind: "video", resolvedVersionId: "v1", attachmentId: "a1", w: 500, h: 400, text: "" };
  const freeVideoRz = layoutMod.resolveCardResizeConfig(freeVideo, { minWidth: 180, minHeight: 120 });
  assert.equal(freeVideoRz.keepAspectRatio, true);
  assert.equal(freeVideoRz.minWidth, 180);
  assert.equal(freeVideoRz.minHeight, 120);
  assert.equal(layoutMod.resolveCardResizeConfig({ ...freeVideo, frameId: "col-1" }, { minWidth: 180, minHeight: 120 }).keepAspectRatio, undefined);

  const aspectEntry = join(tempDir, "layout-with-aspect.ts");
  await writeFile(
    aspectEntry,
    [
      `export * from ${JSON.stringify(resolve(root, "src/core/frontend/application/cockpitNodeLayout.ts"))};`,
      `export * from ${JSON.stringify(resolve(root, "src/core/frontend/application/mediaAspect.ts"))};`,
    ].join("\n"),
    "utf8",
  );
  const aspectOut = join(tempDir, "layout-with-aspect.mjs");
  await esbuild.build({
    entryPoints: [aspectEntry],
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    outfile: aspectOut,
  });
  const combined = await import(pathToFileURL(aspectOut).href);
  combined.setMediaAspect("vid-1", combined.mediaCardSignature(freeVideo), 1080, 1920);
  const fittedDims = combined.resolveCardNodeDimensions(freeVideo);
  assert.deepEqual(fittedDims.style, { width: 225, height: 400 });
  assert.equal(freeVideo.w, 500);
});

function assertOnlyCrlf(text) {
  assert.equal(text.includes("\r\n"), true);
  assert.equal(text.replaceAll("\r\n", ""), text.replace(/\r|\n/g, ""));
}

test("cockpitEditor actions CRUD preserves CRLF, comments, unknown sections, and sanitizes delimiters", () => {
  const crlf = [
    "# 演示项目",
    "",
    "<!-- 保留注释 -->",
    "## 行动",
    "- [x] [P0] 旧核心 | 旧备注",
    "* [ ] 无优先级事项",
    "",
    "## 自定义备注",
    "不要改动这段内容。",
    "",
  ].join("\r\n");

  const updated = domain.updateCockpitAction(crlf, 4, {
    title: "新核心|含竖线\r\n换行",
    detail: "新备注|同样安全",
    priority: "P2",
  });
  assert.ok(updated);
  assertOnlyCrlf(updated);
  assert.match(updated, /- \[x\] \[P2\] 新核心｜含竖线 换行 \| 新备注｜同样安全\r\n/);
  assert.match(updated, /<!-- 保留注释 -->/);
  assert.match(updated, /不要改动这段内容。/);

  const clearedDetail = domain.updateCockpitAction(updated, 4, { detail: "" });
  assert.ok(clearedDetail);
  assert.match(clearedDetail, /- \[x\] \[P2\] 新核心｜含竖线 换行\r\n/);

  // Keeping omitted priority untouched on title-only edit
  const noPrioEdit = domain.updateCockpitAction(clearedDetail, 5, { title: "保留无优先级" });
  assert.ok(noPrioEdit);
  assert.match(noPrioEdit, /\* \[ \] 保留无优先级\r\n/);

  const added = domain.addCockpitAction(noPrioEdit, {
    title: "追加事项",
    detail: "说明",
    priority: "P0",
  });
  assert.ok(added);
  assertOnlyCrlf(added);
  assert.match(added, /\* \[ \] 保留无优先级\r\n- \[ \] \[P0\] 追加事项 \| 说明\r\n\r\n## 自定义备注/);

  const parsed = domain.parseCockpitMarkdown(added);
  assert.equal(parsed.actions.length, 3);
  assert.equal(parsed.actions[2].prio, "P0");
  assert.equal(parsed.actions[2].title, "追加事项");

  const deleted = domain.deleteCockpitAction(added, 5);
  assert.ok(deleted);
  assertOnlyCrlf(deleted);
  assert.equal(domain.parseCockpitMarkdown(deleted).actions.length, 2);
  assert.match(deleted, /## 自定义备注\r\n不要改动这段内容。/);

  // Reject empty title & out-of-section line index
  assert.equal(domain.updateCockpitAction(crlf, 4, { title: "  \r\n " }), null);
  assert.equal(domain.addCockpitAction(crlf, { title: "   " }), null);
  assert.equal(domain.deleteCockpitAction(crlf, 8), null);
});

test("cockpitEditor inserts missing sections canonically and handles no-trailing-EOL files", () => {
  const onlyKpi = "# 项目\r\n\r\n## 指标\r\n- 阶段 | 进行中";
  const withAction = domain.addCockpitAction(onlyKpi, { title: "首项", priority: "P0" });
  assert.ok(withAction);
  assertOnlyCrlf(withAction);
  assert.equal(withAction.endsWith("\r\n"), false);
  assert.ok(withAction.indexOf("## 行动") < withAction.indexOf("## 指标"));

  const withPipe = domain.updateCockpitPipeline(withAction, "设计 -> *开发* -> 验收");
  assert.ok(withPipe);
  assert.ok(withPipe.indexOf("## 管线") > withPipe.indexOf("## 行动"));
  assert.ok(withPipe.indexOf("## 管线") < withPipe.indexOf("## 指标"));

  const emptyDoc = domain.addCockpitTrack("", { name: "主线", summary: "1/2 初版" });
  assert.ok(emptyDoc);
  const parsedEmpty = domain.parseCockpitMarkdown(emptyDoc);
  assert.equal(parsedEmpty.tracks.length, 1);
  assert.equal(parsedEmpty.tracks[0].name, "主线");
  assert.equal(parsedEmpty.tracks[0].note, "1/2 初版");
});

test("cockpitEditor tracks, steps, and quotes preserve Tab indent, sync score/segs, and avoid corrupting compact tracks", () => {
  const tabCrlf = [
    "# Tab 控台",
    "",
    "## 推进项",
    "- 蜂医 | 1/2 (+1基础) | ok,mid | 差一步",
    "\t- [x] 第一步",
    "\t- [-] 第二步",
    "",
    "\t> 原话 —— 出处A",
    "",
    "- 骇爪 | 1/4 (+1基础) | ok,mid,wait,wait | 等新动画",
    "",
  ].join("\r\n");

  const trackUpdated = domain.updateCockpitTrack(tabCrlf, 3, {
    name: "蜂医V2|新",
    summary: "只剩验收",
  });
  assert.ok(trackUpdated);
  assertOnlyCrlf(trackUpdated);
  assert.match(trackUpdated, /- 蜂医V2｜新 \| 1\/2 \(\+1基础\) \| ok,mid \| 只剩验收\r\n/);

  const stepAdded = domain.addCockpitStep(trackUpdated, 3, { label: "第三步", state: "todo" });
  assert.ok(stepAdded);
  assertOnlyCrlf(stepAdded);
  assert.match(stepAdded, /- 蜂医V2｜新 \| 1\/3 \(\+1基础\) \| ok,mid,wait \| 只剩验收\r\n/);
  assert.match(stepAdded, /\t- \[-\] 第二步\r\n\t- \[ \] 第三步\r\n\r\n\t> 原话 —— 出处A/);

  const stepUpdated = domain.updateCockpitStep(stepAdded, 5, { label: "第二步已过", state: "ok" });
  assert.ok(stepUpdated);
  assert.match(stepUpdated, /- 蜂医V2｜新 \| 2\/3 \| ok,ok,wait \| 只剩验收\r\n/);
  assert.match(stepUpdated, /\t- \[x\] 第二步已过\r\n/);

  const quoteUpdated = domain.upsertCockpitTrackQuote(stepUpdated, 3, "新原话\r\n补充 —— 出处B");
  assert.ok(quoteUpdated);
  assert.match(quoteUpdated, /\t> 新原话 补充 —— 出处B\r\n/);

  // Updating quote text without trailing separator MUST preserve existing source suffix
  const quoteTextOnly = domain.upsertCockpitTrackQuote(quoteUpdated, 3, "只改原话正文");
  assert.ok(quoteTextOnly);
  assertOnlyCrlf(quoteTextOnly);
  assert.match(quoteTextOnly, /\t> 只改原话正文 —— 出处B\r\n/);
  const parsedQuoteTextOnly = domain.parseCockpitMarkdown(quoteTextOnly);
  assert.equal(parsedQuoteTextOnly.tracks[0].quote, "只改原话正文");
  assert.equal(parsedQuoteTextOnly.tracks[0].quoteSource, "出处B");

  // Multi-line quote editing without separator preserves trailing source from the last line
  const multiQuoteMd = [
    "# 多行原话",
    "",
    "## 推进项",
    "- 轨道 | 0/1 | 说明",
    "\t- [ ] 步骤",
    "\t> 第一行",
    "\t> 第二行 —— 美术评审纪要 12-18",
    "",
  ].join("\r\n");
  const multiEdited = domain.upsertCockpitTrackQuote(multiQuoteMd, 3, "合并改写");
  assert.ok(multiEdited);
  assertOnlyCrlf(multiEdited);
  assert.match(multiEdited, /\t> 合并改写 —— 美术评审纪要 12-18\r\n/);
  assert.equal(multiEdited.includes("第二行"), false);

  const quoteRemoved = domain.upsertCockpitTrackQuote(quoteTextOnly, 3, "   ");
  assert.ok(quoteRemoved);
  assert.equal(quoteRemoved.includes("新原话"), false);
  // Idempotent no-op when quote already absent
  assert.equal(domain.upsertCockpitTrackQuote(quoteRemoved, 3, ""), quoteRemoved);

  const stepDeleted = domain.deleteCockpitStep(quoteRemoved, 6);
  assert.ok(stepDeleted);
  assert.match(stepDeleted, /- 蜂医V2｜新 \| 2\/2 \| ok,ok \| 只剩验收\r\n/);

  // Compact-only track explicit segs must NOT be overwritten when first child step is added
  const parsedBeforeCompact = domain.parseCockpitMarkdown(stepDeleted);
  const compactIdx = parsedBeforeCompact.tracks[1].lineIndex;
  const compactWithStep = domain.addCockpitStep(stepDeleted, compactIdx, { label: "新子项", state: "run" });
  assert.ok(compactWithStep);
  assert.match(compactWithStep, /- 骇爪 \| 1\/4 \(\+1基础\) \| ok,mid,wait,wait \| 等新动画\r\n\t- \[~\] 新子项/);

  // Delete entire first track including blank-separated child lines; leave separator before 骇爪
  const afterDeleteTrack = domain.deleteCockpitTrack(compactWithStep, 3);
  assert.ok(afterDeleteTrack);
  assertOnlyCrlf(afterDeleteTrack);
  assert.equal(afterDeleteTrack.includes("蜂医V2"), false);
  assert.equal(afterDeleteTrack.includes("第一步"), false);
  assert.match(afterDeleteTrack, /## 推进项\r\n\r\n- 骇爪/);
  // Reject deleting an indented step index as a track
  assert.equal(domain.deleteCockpitTrack(tabCrlf, 4), null);

  // Add quote to track without children inherits \t style
  const compactTrackIdx = domain.parseCockpitMarkdown(afterDeleteTrack).tracks[0].lineIndex;
  const compactWithQuote = domain.upsertCockpitTrackQuote(afterDeleteTrack, compactTrackIdx, "核验记录 —— 实测");
  assert.ok(compactWithQuote);
  assert.match(compactWithQuote, /\t- \[~\] 新子项\r\n\t> 核验记录 —— 实测/);

  // Preserving unusual [>] marker on label-only step update
  const arrowMd = "## 推进项\n- A | 0/1 | 简\n  - [>] 旧标签\n";
  const arrowLabelOnly = domain.updateCockpitStep(arrowMd, 2, { label: "新标签" });
  assert.equal(arrowLabelOnly, "## 推进项\n- A | 0/1 | 简\n  - [>] 新标签\n");
});

test("cockpitEditor pipeline & KPIs CRUD handle warn/neutral transitions, lineIndex, and CRLF", () => {
  const md = [
    "# 指标测试",
    "",
    "## 管线",
    "发布 -> *验证* -> 归档",
    "",
    "## 指标",
    "- 耗时 | 12 s | 均值",
    "- 底线 | 禁超采 | warn",
    "",
  ].join("\r\n");

  const parsed = domain.parseCockpitMarkdown(md);
  assert.equal(parsed.kpis[0].lineIndex, 6);
  assert.equal(parsed.kpis[1].lineIndex, 7);

  const pipeUpdated = domain.updateCockpitPipeline(md, "A -> *B*\r\n -> C");
  assert.ok(pipeUpdated);
  assertOnlyCrlf(pipeUpdated);
  assert.match(pipeUpdated, /## 管线\r\nA -> \*B\* -> C\r\n/);

  const warnToNeutral = domain.updateCockpitKpi(pipeUpdated, 7, { tone: "neutral" });
  assert.ok(warnToNeutral);
  assert.match(warnToNeutral, /- 底线 \| 禁超采\r\n/);
  assert.equal(warnToNeutral.includes("warn"), false);

  const kpiUpdated = domain.updateCockpitKpi(warnToNeutral, 6, {
    label: "单帧|耗时",
    value: "11 s",
    sub: "近20帧",
    tone: "neutral",
  });
  assert.ok(kpiUpdated);
  assert.match(kpiUpdated, /- 单帧｜耗时 \| 11 s \| 近20帧\r\n/);

  const kpiAdded = domain.addCockpitKpi(kpiUpdated, {
    label: "风险",
    value: "留意显存",
    tone: "warn",
  });
  assert.ok(kpiAdded);
  assertOnlyCrlf(kpiAdded);
  assert.match(kpiAdded, /- 风险 \| 留意显存 \| warn\r\n/);

  const kpiDeleted = domain.deleteCockpitKpi(kpiAdded, 6);
  assert.ok(kpiDeleted);
  assert.equal(domain.parseCockpitMarkdown(kpiDeleted).kpis.length, 2);

  const pipeCleared = domain.updateCockpitPipeline(kpiDeleted, "   ");
  assert.ok(pipeCleared);
  assert.equal(domain.parseCockpitMarkdown(pipeCleared).pipe.length, 0);

  // Reject empty label / value & wrong section
  assert.equal(domain.updateCockpitKpi(md, 6, { label: "" }), null);
  assert.equal(domain.addCockpitKpi(md, { label: "项", value: " " }), null);
  assert.equal(domain.deleteCockpitKpi(md, 3), null);
});
