import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as esbuild from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");

let tempDir;
let domain;

before(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "youjula-cockpit-signals-test-"));
  const compiledDomain = join(tempDir, "domain.mjs");
  await esbuild.build({
    entryPoints: [resolve(root, "src/core/domain.ts")],
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    outfile: compiledDomain,
  });
  domain = await import(pathToFileURL(compiledDomain).href);
});

after(async () => {
  if (tempDir) await rm(tempDir, { recursive: true, force: true });
});

test("detectPendingKpiDrift spots diverging integer KPIs and ignores ratios/percentages/warn lines", () => {
  const starter = domain.buildCockpitStarterTemplate("五福");
  assert.equal(domain.detectPendingKpiDrift(starter), null);

  const withExtraOpen = domain.addCockpitAction(starter, { title: "验收蜂医整镜", priority: "P0" });
  const drift = domain.detectPendingKpiDrift(withExtraOpen);
  assert.ok(drift);
  assert.equal(drift.label, "待处理项");
  assert.equal(drift.currentValue, "3 项");
  assert.equal(drift.actualOpenCount, 4);
  assert.equal(drift.suggestedValue, "4 项");

  const ratioMd = [
    "# 比例",
    "## 行动",
    "- [ ] [P0] 任务一",
    "## 指标",
    "- 待办占比 | 50% | 比例不误报",
    "- 未完成比 | 1/3 | 分数不误报",
    "- 待处理项 | 2 件 | warn",
  ].join("\n");
  assert.equal(domain.detectPendingKpiDrift(ratioMd), null);

  const openEn = [
    "# EN",
    "## 行动",
    "- [x] Done",
    "- [ ] One",
    "- [ ] Two",
    "## 指标",
    "- Open Tasks | 5 items | sync me",
  ].join("\n");
  const enDrift = domain.detectPendingKpiDrift(openEn);
  assert.ok(enDrift);
  assert.equal(enDrift.suggestedValue, "2 items");
});

test("detectMixedPlaceholders detects starter-only, mixed, and clean states", () => {
  const starter = domain.buildCockpitStarterTemplate("五福");
  assert.deepEqual(domain.detectMixedPlaceholders(starter), {
    placeholderCount: 5,
    realCount: 0,
    hasMix: false,
  });

  const mixed = domain.addCockpitAction(starter, { title: "补齐骇爪交接", priority: "P1" });
  assert.deepEqual(domain.detectMixedPlaceholders(mixed), {
    placeholderCount: 5,
    realCount: 1,
    hasMix: true,
  });

  const cleaned = domain.stripCockpitPlaceholders(mixed);
  assert.deepEqual(domain.detectMixedPlaceholders(cleaned.nextMd), {
    placeholderCount: 0,
    realCount: 1,
    hasMix: false,
  });
});

test("detectProposalConflicts flags duplicates, done reversals, warn overwrites, and quote replacements", () => {
  const md = [
    "# 冲突测试",
    "## 行动",
    "- [ ] [P0] 验收蜂医整镜 | 旧备注",
    "- [x] [P1] 整理材质球",
    "## 推进项",
    "- 蜂医 | 1/2 | 进行中",
    "  - [x] C4D 发布",
    "  - [ ] 整镜验收",
    "  > 旧决策原话 —— 评审会 · 12-18",
    "## 指标",
    "- 协作底线 | 不改白板 | warn",
    "- 单帧均值 | 11.6 s | 近 20 帧",
  ].join("\n");

  const parsed = domain.parseCockpitMarkdown(md);
  const proposals = [
    { id: "c1", op: "add_action", summary: "重复不同优先级", verbatimQuote: "q", sourceLabel: "S", confidence: "high", quoteVerified: true, defaultSelected: true, payload: { title: "验收蜂医整镜", priority: "P2" } },
    { id: "c2", op: "add_action", summary: "重复已完成", verbatimQuote: "q", sourceLabel: "S", confidence: "high", quoteVerified: true, defaultSelected: true, payload: { title: "整理材质球", priority: "P1" } },
    { id: "c3", op: "update_action", summary: "回退完成状态", verbatimQuote: "q", sourceLabel: "S", confidence: "high", quoteVerified: true, defaultSelected: true, payload: { lineIndex: parsed.actions[1].lineIndex, done: false } },
    { id: "c4", op: "update_step", summary: "回退步骤", verbatimQuote: "q", sourceLabel: "S", confidence: "high", quoteVerified: true, defaultSelected: true, payload: { lineIndex: parsed.tracks[0].steps[0].lineIndex, state: "run" } },
    { id: "c5", op: "update_kpi", summary: "改写警示基线", verbatimQuote: "q", sourceLabel: "S", confidence: "high", quoteVerified: true, defaultSelected: true, payload: { matchLabel: "协作底线", value: "随便改" } },
    { id: "c6", op: "set_quote", summary: "替换原话", verbatimQuote: "q", sourceLabel: "S", confidence: "high", quoteVerified: true, defaultSelected: true, payload: { trackName: "蜂医", quote: "另一条完全不同的原话" } },
    { id: "c7", op: "add_action", summary: "全新待办", verbatimQuote: "q", sourceLabel: "S", confidence: "high", quoteVerified: true, defaultSelected: true, payload: { title: "启动骇爪联调", priority: "P1" } },
    { id: "c8", op: "update_kpi", summary: "更新普通指标", verbatimQuote: "q", sourceLabel: "S", confidence: "high", quoteVerified: true, defaultSelected: true, payload: { matchLabel: "单帧均值", value: "9.8 s" } },
  ];

  const conflicts = domain.detectProposalConflicts(md, proposals);
  assert.match(conflicts.c1, /P0.*P2/);
  assert.match(conflicts.c2, /已完成/);
  assert.match(conflicts.c3, /改回未完成/);
  assert.match(conflicts.c4, /步骤改回未完成/);
  assert.match(conflicts.c5, /warn/);
  assert.match(conflicts.c6, /替换已有原话/);
  assert.equal(conflicts.c7, undefined);
  assert.equal(conflicts.c8, undefined);
});

test("extractDecisionCandidates slices verbatim lines cleanly and drops fences, noise, greetings, and duplicates", () => {
  const chunk = {
    sourceLabel: "T3 · 12-20",
    text: [
      "# 会议纪要",
      "你好",
      "谢谢！",
      "```json",
      "{\"secret\": \"ignore inside fence\"}",
      "```",
      "[tool_use] read_file something",
      "{\"type\":\"meta\",\"id\":1}",
      "https://example.com/only-url",
      "- [P0] 决定本周只改蜂医主镜头，禁止扩散改动。",
      "- [P0] 决定本周只改蜂医主镜头，禁止扩散改动。",
      "太短",
      "今天已完成第 66 帧验收，彩图与遮罩一次输出。",
    ].join("\n"),
  };

  const lines = domain.extractDecisionCandidates(chunk);
  assert.equal(lines.length, 2);
  assert.ok(lines.every((l) => chunk.text.includes(l)));
  assert.equal(lines.some((l) => l.includes("ignore inside fence")), false);
  assert.equal(lines.some((l) => l.includes("tool_use")), false);
  assert.equal(lines.some((l) => l.includes("example.com")), false);
});

test("classifyCandidatesRuleBased and decisionCandidatesToProposals emit quote-verified concise first-person proposals", () => {
  const raw = [
    "你好！",
    "[P0] 决定保持单源 Markdown 驱动，绝不新建散落 HTML。",
    "下一步待办：补齐骇爪新动画联调排期并请用户确认验收窗口，另外记录镜头边界与渲染预设参数。",
    "蜂医整镜第 66 帧已通过验收，彩色与 16 位 Mask 一次输出。",
    "单帧均值：11.6 s",
    "已完成比例 5/9",
    "里程碑阶段进入归档复验。",
    "阻塞：需要排查显存峰值异常。",
    "TODO: update release notes before Friday launch.",
    "规则：底线是不改自由白板。",
    "确认下周二启动下一批镜头。",
    "进度 70% 已达成。",
    "额外补充一条 P2 后续整理素材。",
  ].join("\n");

  const chunk = domain.normalizeDigestSource({ sourceLabel: "T3 · 12-20", rawText: raw }).chunk;
  const candidates = domain.classifyCandidatesRuleBased(chunk);
  assert.ok(candidates.length > 0);
  assert.ok(candidates.length <= 10);
  for (const c of candidates) {
    assert.ok(chunk.text.includes(c.verbatimLine), `expected verbatimLine in chunk: ${c.verbatimLine}`);
    assert.ok(c.score >= 0.35 && c.score <= 1);
    assert.notEqual(c.category, "ignore");
  }

  const categories = new Set(candidates.map((c) => c.category));
  assert.ok(categories.has("action_add"));
  assert.ok(categories.has("action_done"));
  assert.ok(categories.has("decision_quote"));
  assert.ok(categories.has("kpi_metric"));

  const currentMd = [
    "# 五福控台",
    "## 行动",
    "- [ ] [P0] 验收蜂医整镜 | 等待第 66 帧",
    "## 推进项",
    "- 蜂医 | 1/2 | 差整镜",
    "  - [x] C4D 发布",
    "  - [~] 整镜验收",
    "## 指标",
    "- 单帧均值 | 14.2 s | 旧值",
  ].join("\n");

  const proposals = domain.decisionCandidatesToProposals(candidates, currentMd, chunk);
  assert.ok(proposals.length > 0 && proposals.length <= candidates.length);
  const quoteTracks = proposals.filter((p) => p.op === "set_quote").map((p) => p.payload.trackName);
  assert.equal(quoteTracks.length, new Set(quoteTracks).size, "expected at most 1 set_quote per track");
  for (const p of proposals) {
    assert.equal(p.quoteVerified, true, `expected verified quote for ${p.summary}`);
    assert.equal(/向用户确认|请用户拍板|请用户确认/.test(p.summary), false);
    if (p.op === "add_action") {
      assert.ok(p.payload.title.length <= 22, `title too long: ${p.payload.title}`);
      assert.equal(/向用户确认|请用户拍板|请用户确认/.test(p.payload.title), false);
      assert.ok(p.payload.detail && p.payload.detail.length > 0);
    }
  }
  const doneProp = proposals.find((p) => p.op === "update_action" && p.payload.done === true);
  assert.ok(doneProp, "expected done candidate to match open action");

  // Applying all verified proposals keeps valid markdown structure
  const selected = new Set(proposals.map((p) => p.id));
  const applied = domain.applyDigestProposals(currentMd, proposals, selected);
  assert.ok(applied.applied.length > 0);
});

test("toShortTitle strips nested [P0] after filler so duplicate conflicts trigger and KPI omits redundant sub", () => {
  const md = [
    "# 贴图复核",
    "## 行动",
    "- [ ] [P1] 复核场景贴图打包大小 | 旧备注",
    "## 指标",
    "- 待处理项 | 1 项 | 可直接勾选同步",
  ].join("\n");
  const chunk = domain.normalizeDigestSource({
    sourceLabel: "T3-1220",
    rawText: "下一步待办：[P0] 复核场景贴图打包大小\n评审通过：5/9",
  }).chunk;

  const candidates = domain.classifyCandidatesRuleBased(chunk);
  const proposals = domain.decisionCandidatesToProposals(candidates, md, chunk);
  const dup = proposals.find((p) => p.op === "add_action");
  assert.ok(dup, "expected add_action proposal");
  assert.equal(dup.payload.title, "复核场景贴图打包大小");
  assert.equal(dup.payload.priority, "P0");

  const conflicts = domain.detectProposalConflicts(md, proposals);
  assert.match(conflicts[dup.id] ?? "", /P1.*P0/);

  const kpi = proposals.find((p) => p.op === "add_kpi");
  assert.ok(kpi, "expected add_kpi proposal");
  assert.equal(kpi.payload.label, "评审通过");
  assert.equal(kpi.payload.value, "5/9");
  assert.equal(kpi.payload.sub, undefined);
});

test("cockpitDecision keeps starter placeholder cleanup safe and does not truncate words starting with 对", () => {
  const starterMd = domain.buildCockpitStarterTemplate("示例控台");
  const chunk = domain.normalizeDigestSource({
    sourceLabel: "T3-live",
    rawText: [
      "对了，设置页折叠栏被压扁那个 bug 已经修好并通过验收了。",
      "对比表渲染方案已经拍板定下，统一复用核心渲染器。",
    ].join("\n"),
  }).chunk;

  const candidates = domain.classifyCandidatesRuleBased(chunk);
  const proposals = domain.decisionCandidatesToProposals(candidates, starterMd, chunk);
  assert.ok(proposals.length >= 2);
  for (const p of proposals) {
    assert.equal(p.summary.includes("：了，"), false, `Unexpected leading char truncation: ${p.summary}`);
    assert.equal(/：比表/.test(p.summary), false, `Unexpected truncation of 对比表: ${p.summary}`);
    assert.notEqual(p.op, "add_step", "Should not anchor onto starter placeholder track");
    assert.notEqual(p.op, "set_quote", "Should not anchor onto starter placeholder track");
  }

  const cleaned = domain.stripCockpitPlaceholders(starterMd);
  const selected = new Set(proposals.map((p) => p.id));
  const applied = domain.applyDigestProposals(cleaned.nextMd, proposals, selected);
  assert.equal(applied.skipped.length, 0, `Unexpected skipped proposals: ${JSON.stringify(applied.skipped)}`);
  assert.equal(applied.applied.length, proposals.length);
});

test("cockpitDecision handles prose fences, skips tables/chat closings, parses comma/currency KPIs, blocks false done, dedups quotes, and classifies fixed bugs", () => {
  const sample = [
    "【陛下】下面这段可以直接复制到新会话里，已经把背景、红线、当前卡点和第一步都写进去了。",
    "```markdown",
    "- [P1] 决定：保留单源 Markdown 真相源。",
    "```",
    "```json",
    '{"secret": "skip-json-fence"}',
    "```",
    "| 场景 | 旧耗时 | 新耗时 | 说明 |",
    "| --- | --- | --- | --- |",
    "| **YouTube** | 2,118.8 ms | **1,348.1 ms** | 快 36.4% |",
    "- **Jev（TypeSafe AI）**：延迟 ~70–500 ms，输入 `$0.042 / 1M` token。",
    "- **Gemini Decisions API**：输入 `$0.10 / 1M` token，输出 `$0`。",
    "- **5 项门禁与同步**：",
    "- `npm test`：**312 / 312 通过，0 失败**",
    "- 批量并发耗时：2,118.8 ms",
    "以下网络时间为本地 Node 脚本单次实测值；粘贴已通过单元测试，UI 实际体感需在 `test-vault` 窗口体验。",
    "1. `toShortTitle` 此前漏掉 `下一步待办：` 后紧跟的 `[P0]`，导致同名冲突检测被绕过（已改为循环剥离并补回归单测）；",
    "2. `CockpitBody.tsx` 有两个 `useMemo` 放在了早退 `return` 之后，违反 React Hook 顺序规则（已上移修复）。",
    "决定：控台只放当前阶段与眼前三件事。",
    "确认：老交接不覆盖当前阶段，底线不变。",
    "如果要看其中哪一块的底层原理，或者直接继续推进下一步改造，告诉我即可。",
  ].join("\n");

  const chunk = domain.normalizeDigestSource({ sourceLabel: "评测样本", rawText: sample }).chunk;
  const extracted = domain.extractDecisionCandidates(chunk);
  assert.ok(extracted.some((l) => l.includes("保留单源 Markdown")), "keeps markdown fence prose");
  assert.equal(extracted.some((l) => l.includes("skip-json-fence")), false, "skips json fence");
  assert.equal(extracted.some((l) => l.includes("YouTube")), false, "skips pipe table rows");
  assert.equal(extracted.some((l) => l.includes("下面这段可以直接复制")), false, "skips copy intro");
  assert.equal(extracted.some((l) => l.includes("告诉我即可")), false, "skips closing prompt");

  const md = [
    "# 工作台",
    "## 行动",
    "- [ ] [P0] 在 test-vault 验证 C1 控台与提炼流程 | 同步后重载测试库",
    "## 推进项",
    "- 控台体验 | 2/3 | 验证中",
    "  - [x] M1 原地编辑",
  ].join("\n");

  const candidates = domain.classifyCandidatesRuleBased(chunk);
  const proposals = domain.decisionCandidatesToProposals(candidates, md, chunk);

  // Zero false P0 add_action from fixed postmortem lines or chat greetings
  const p0Adds = proposals.filter((p) => p.op === "add_action" && p.payload.priority === "P0");
  assert.equal(p0Adds.length, 0, `unexpected P0 add_action: ${JSON.stringify(p0Adds)}`);
  assert.equal(proposals.some((p) => p.summary.includes("【陛下】")), false);
  assert.equal(proposals.some((p) => p.op === "update_action" && p.payload.done === true), false, "disclaimer must not check off test-vault action");

  // Comma-separated ms and currency rate metrics stay intact, blank-label heading dropped
  const kpis = proposals.filter((p) => p.op === "add_kpi");
  assert.equal(kpis.some((k) => k.payload.label.replace(/\s+/g, "") === "" || k.payload.label.includes("**")), false);
  const batchKpi = kpis.find((k) => k.payload.label.includes("批量并发耗时"));
  assert.equal(batchKpi?.payload.value, "2,118.8 ms");
  const geminiKpi = kpis.find((k) => k.payload.label.includes("Gemini"));
  assert.equal(geminiKpi?.payload.value, "$0.10 / 1M");
  const npmTestKpi = kpis.find((k) => k.payload.label.includes("npm test"));
  assert.equal(npmTestKpi?.payload.value, "312 / 312");

  // At most 1 set_quote per target track
  const quotesForTrack = proposals.filter((p) => p.op === "set_quote" && p.payload.trackName === "控台体验");
  assert.ok(quotesForTrack.length <= 1, `expected deduped set_quote, got ${quotesForTrack.length}`);

  // Branch name version overlap & SHA-256 hex substrings must not trigger false done or fake KPIs
  const hexMd = "# 工作台\n## 行动\n- [ ] [P2] 发布 v1.0.2 | 收尾\n";
  const hexChunk = domain.normalizeDigestSource({
    sourceLabel: "校验",
    rawText: "- **已完成 M2 提交**：`8d27589`（分支 `feat/v1.0.2-link-speed`）。\n- 已同步：`styles.css=555ad65b3e77`。",
  }).chunk;
  const hexProps = domain.decisionCandidatesToProposals(domain.classifyCandidatesRuleBased(hexChunk), hexMd, hexChunk);
  assert.equal(hexProps.some((p) => p.op === "update_action" && p.payload.done === true), false);
  assert.equal(hexProps.some((p) => p.op === "add_kpi" && /65b/i.test(p.payload.value)), false);
});

test("cockpitDecision reports exact skip reasons for pre-filtering, low scores, and cap", () => {
  const chunk = domain.normalizeDigestSource({
    sourceLabel: "原因报告",
    rawText: [
      "你好！",
      "下面这段可以直接复制到新会话里，方便你接续。",
      "太短",
      "| 列 | 值 |",
      "```json",
      '{"secret": 1}',
      "```",
      "今天天气不错我们随便聊两句无关的内容。",
      "- [P0] 决定保持单源 Markdown 驱动。",
      "- [P0] 决定保持单源 Markdown 驱动。",
      ...Array.from({ length: 12 }, (_, i) => `- [ ] 待办事项编号 ${i + 1} 需要尽快处理。`),
    ].join("\n"),
  }).chunk;

  const report = domain.classifyCandidatesRuleBasedWithReport(chunk);
  assert.equal(report.candidates.length, 10);
  const reasons = new Set(report.skipped.map((s) => s.reason));
  assert.ok(reasons.has("boilerplate"));
  assert.ok(reasons.has("too_short"));
  assert.ok(reasons.has("structure"));
  assert.ok(reasons.has("code_block"));
  assert.ok(reasons.has("duplicate"));
  assert.ok(reasons.has("low_score"));
  assert.ok(reasons.has("max_limit"));
});

test("detectProposalConflicts catches near-duplicate actions while respecting frame, version, and subject boundaries", () => {
  const md = [
    "# 五福控台",
    "## 行动",
    "- [ ] [P0] 跟进蜂医 V5 材质统一与 50 帧脸部过渡 | 正在排查",
    "- [ ] [P1] 导出蜂医 V5 整镜成片",
    "- [x] [P1] 补齐威龙 111F 单帧预览图",
  ].join("\n");

  const proposals = [
    { id: "d1", op: "add_action", summary: "同帧重叠", verbatimQuote: "q", sourceLabel: "S", confidence: "high", quoteVerified: true, defaultSelected: true, payload: { title: "待优化蜂医 V5 第 50 帧左右脸部灯光", priority: "P1" } },
    { id: "d2", op: "add_action", summary: "不同帧号", verbatimQuote: "q", sourceLabel: "S", confidence: "high", quoteVerified: true, defaultSelected: true, payload: { title: "待排查蜂医 V5 第 28 帧皮肤材质", priority: "P0" } },
    { id: "d3", op: "add_action", summary: "不同版本号", verbatimQuote: "q", sourceLabel: "S", confidence: "high", quoteVerified: true, defaultSelected: true, payload: { title: "跟进蜂医 V4 材质统一与 50 帧脸部过渡", priority: "P1" } },
    { id: "d4", op: "add_action", summary: "不同角色槽位", verbatimQuote: "q", sourceLabel: "S", confidence: "high", quoteVerified: true, defaultSelected: true, payload: { title: "导出骇爪 V5 整镜成片", priority: "P1" } },
    { id: "d5", op: "add_action", summary: "短标题", verbatimQuote: "q", sourceLabel: "S", confidence: "high", quoteVerified: true, defaultSelected: true, payload: { title: "蜂医", priority: "P1" } },
    { id: "d6", op: "add_action", summary: "相近已完成项", verbatimQuote: "q", sourceLabel: "S", confidence: "high", quoteVerified: true, defaultSelected: true, payload: { title: "确认补齐威龙 111F 单帧预览", priority: "P1" } },
  ];

  const conflicts = domain.detectProposalConflicts(md, proposals);
  assert.match(conflicts.d1 ?? "", /重复/);
  assert.equal(conflicts.d2, undefined);
  assert.equal(conflicts.d3, undefined);
  assert.equal(conflicts.d4, undefined);
  assert.equal(conflicts.d5, undefined);
  assert.match(conflicts.d6 ?? "", /已完成项/);
});

test("detectStaleCockpitActions respects thresholdDays, priority scope, and invalid timestamps", () => {
  const day = 86_400_000;
  const now = 1_800_000_000_000;
  const highMd = "# 项目\n## 行动\n- [ ] [P0] 核心阻塞\n- [ ] [P2] 顺手项\n";
  const lowOnlyMd = "# 项目\n## 行动\n- [ ] [P2] 顺手项\n- [x] [P0] 已完成\n";

  assert.equal(domain.detectStaleCockpitActions(highMd, null, now, 3), null);
  assert.equal(domain.detectStaleCockpitActions(highMd, 0, now, 3), null);
  assert.equal(domain.detectStaleCockpitActions(highMd, now + day, now, 3), null);
  assert.equal(domain.detectStaleCockpitActions(highMd, now - 2 * day, now, 3), null);
  assert.equal(domain.detectStaleCockpitActions(lowOnlyMd, now - 5 * day, now, 3), null);
  assert.deepEqual(domain.detectStaleCockpitActions(highMd, now - 4 * day, now, 3), {
    staleDays: 4,
    openHighCount: 1,
    thresholdDays: 3,
  });
});

test("decisionCandidatesToProposals strips leading markdown checkbox and priority prefix from add_action detail while keeping verbatimQuote", () => {
  const md = "# 五福控台\n## 行动\n- [ ] [P0] 已有主线待办 | 备注\n";
  const line = "- [ ] [P0] 待排查蜂医 V5 第 28 帧皮肤材质与 V04 不一致，需统一最新使用的模型与材质版本。";
  const lineBold = "- [ ] [P1] **待优化** 蜂医 V5 第 50 帧左右脸部灯光过渡。";
  const chunk = domain.normalizeDigestSource({
    sourceLabel: "回执",
    rawText: `${line}\n${lineBold}`,
  }).chunk;

  const proposals = domain.decisionCandidatesToProposals(domain.classifyCandidatesRuleBased(chunk), md, chunk);
  const p0 = proposals.find((p) => p.op === "add_action" && p.payload.priority === "P0");
  const p1 = proposals.find((p) => p.op === "add_action" && p.payload.priority === "P1");
  assert.ok(p0 && p1, "expected P0 and P1 add_action proposals");
  assert.equal(p0.quoteVerified, true);
  assert.equal(p0.verbatimQuote, line);
  assert.equal(p0.payload.detail, "待排查蜂医 V5 第 28 帧皮肤材质与 V04 不一致，需统一最新使用的模型与材质版本。");
  assert.equal(p1.verbatimQuote, lineBold);
  assert.equal(p1.payload.detail, "待优化 蜂医 V5 第 50 帧左右脸部灯光过渡。");
});
