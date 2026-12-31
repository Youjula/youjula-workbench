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

function assertOnlyCrlf(text) {
  assert.equal(text.includes("\r\n"), true);
  assert.equal(text.replaceAll("\r\n", ""), text.replace(/\r|\n/g, ""));
}

before(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "youjula-cockpit-digest-test-"));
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

test("redactDigestSecrets masks common tokens without false positives or double masking", () => {
  const raw = [
    "OPENAI=sk-test1234567890",
    "Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9",
    "api_key=abc123456，请忽略这段",
    '{"token": "tok987654321", "secret": "sec_abcdef12"}',
    "password=supersecretpw",
    "combo api_key=sk-proj-9999999999",
    "already Bearer [REDACTED] and sk-[REDACTED]",
    "normal task-1234567890 and disk-abcdefghij stay readable",
  ].join("\n");

  const masked = domain.redactDigestSecrets(raw);
  assert.equal(masked.includes("sk-test1234567890"), false);
  assert.equal(masked.includes("eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9"), false);
  assert.equal(masked.includes("abc123456"), false);
  assert.equal(masked.includes("tok987654321"), false);
  assert.equal(masked.includes("sec_abcdef12"), false);
  assert.equal(masked.includes("supersecretpw"), false);
  assert.equal(masked.includes("sk-proj-9999999999"), false);

  assert.match(masked, /OPENAI=\[REDACTED\]/);
  assert.match(masked, /Authorization: Bearer \[REDACTED\]/);
  assert.match(masked, /api_key=\[REDACTED\]，请忽略这段/);
  assert.match(masked, /"token": "\[REDACTED\]"/);
  assert.match(masked, /"secret": "\[REDACTED\]"/);
  assert.match(masked, /password=\[REDACTED\]/);
  assert.match(masked, /combo api_key=\[REDACTED\]/);
  assert.match(masked, /normal task-1234567890 and disk-abcdefghij stay readable/);
});

test("normalizeDigestSource extracts JSONL safely, ignores metadata/corrupt lines, redacts, and truncates", () => {
  const jsonl = [
    JSON.stringify({ type: "meta", metadata: { blob: "x".repeat(500) } }),
    "{broken json line",
    JSON.stringify({ role: "user", content: "第 66 帧已通过验收，api_key=sk-test1234567890" }),
    JSON.stringify({
      message: {
        role: "assistant",
        content: [
          { type: "thinking", text: "内部推理不应进入摘要" },
          { type: "tool_result", text: "大段工具回包" },
          { type: "text", text: "彩图与 16 位 Mask 一次输出完成。" },
        ],
      },
      usage: { input_tokens: 9999, output_tokens: 120 },
    }),
    JSON.stringify({ type: "tool_use", name: "read_file", content: "ignored" }),
    JSON.stringify({ sender: "qa", text: "Authorization: Bearer secret_bearer_token_123" }),
  ].join("\n");

  const res = domain.normalizeDigestSource({ sourceLabel: " T3 对话 \n 12-20 ", rawText: jsonl });
  assert.equal(res.chunk.sourceLabel, "T3 对话 12-20");
  assert.equal(res.truncated, false);
  assert.equal(res.redactedCount, 2);
  assert.match(res.chunk.text, /\[user\] 第 66 帧已通过验收，api_key=\[REDACTED\]/);
  assert.match(res.chunk.text, /\[assistant\] 彩图与 16 位 Mask 一次输出完成。/);
  assert.match(res.chunk.text, /\[qa\] Authorization: Bearer \[REDACTED\]/);
  assert.equal(res.chunk.text.includes("内部推理"), false);
  assert.equal(res.chunk.text.includes("大段工具回包"), false);
  assert.equal(res.chunk.text.includes("sk-test1234567890"), false);

  // Markdown with one fenced JSON snippet stays plain markdown
  const mdText = "# 记录\r\n今天确认第 66 帧已过。\r\n```json\r\n{\"a\":1}\r\n```";
  const mdRes = domain.normalizeDigestSource({ sourceLabel: "纪要", rawText: mdText, format: "auto" });
  assert.equal(mdRes.chunk.text.includes("\r"), false);
  assert.match(mdRes.chunk.text, /# 记录\n今天确认第 66 帧已过。/);

  // Truncation caps cleanly at MAX_DIGEST_SOURCE_CHARS
  const line = "这是一行较长的测试对话内容用于检查截断边界。\n";
  const huge = line.repeat(Math.ceil((domain.MAX_DIGEST_SOURCE_CHARS + 2000) / line.length));
  const capped = domain.normalizeDigestSource({ sourceLabel: "", rawText: huge, format: "text" });
  assert.equal(capped.chunk.sourceLabel, "未命名来源");
  assert.equal(capped.truncated, true);
  assert.ok(capped.chunk.text.length <= domain.MAX_DIGEST_SOURCE_CHARS);
  assert.ok(capped.chunk.text.length >= domain.MAX_DIGEST_SOURCE_CHARS * 0.8);
});

test("buildCockpitDigestPrompt embeds parsed lineIndex snapshot and redacted source chunk", () => {
  const md = [
    "# 五福控台",
    "",
    "## 行动",
    "- [ ] [P0] 验收蜂医整镜 | 第 66 帧已过",
    "",
    "## 推进项",
    "- 蜂医 | 1/2 | 差整镜",
    "  - [x] C4D 发布",
    "  - [~] 整镜验收",
    "",
    "## 管线",
    "发布 -> *验收* -> 归档",
    "",
    "## 指标",
    "- 单帧均值 | 11.6 s | 近 20 帧",
  ].join("\n");

  const prompt = domain.buildCockpitDigestPrompt(md, {
    sourceLabel: "评审纪要",
    text: "蜂医整镜第 66 帧已过，准备进入归档。",
  });
  assert.match(prompt, /只输出严格 JSON 数组/);
  assert.match(prompt, /最多 12 项/);
  assert.match(prompt, /第一人称视角/);
  assert.match(prompt, /update_kpi/);
  assert.match(prompt, /"lineIndex":3/);
  assert.match(prompt, /"name":"蜂医"/);
  assert.match(prompt, /"label":"单帧均值"/);
  assert.match(prompt, /【来源片段 · 评审纪要】/);
  assert.match(prompt, /蜂医整镜第 66 帧已过/);
});

test("countCockpitPlaceholders and stripCockpitPlaceholders remove starter boilerplate while preserving real items and CRLF", () => {
  const starter = domain.buildCockpitStarterTemplate("五福").replace(/\n/g, "\r\n");
  assert.equal(domain.countCockpitPlaceholders(starter), 5);
  const withReal = domain.addCockpitAction(starter, { title: "验收蜂医整镜", priority: "P0" });
  const prompt = domain.buildCockpitDigestPrompt(withReal, { sourceLabel: "T3", text: "补充新规则" });
  assert.match(prompt, /含 5 条初始模板占位项/);

  const cleaned = domain.stripCockpitPlaceholders(withReal);
  assert.equal(cleaned.removedCount, 5);
  assertOnlyCrlf(cleaned.nextMd);
  assert.match(cleaned.nextMd, /验收蜂医整镜/);
  assert.equal(cleaned.nextMd.includes("确认眼下最要紧的第一件事"), false);
  assert.equal(cleaned.nextMd.includes("核心主线"), false);
  assert.equal(domain.countCockpitPlaceholders(cleaned.nextMd), 0);
});

test("parseAndVerifyDigestProposals enforces strict schema, deterministic quote check, defaultSelected, and 20-op cap", () => {
  const chunk = {
    sourceLabel: "T3 · 12-20",
    text: "今天已完成第 66 帧验收，彩色与 16 位 Mask 一次输出！下一步启动骇爪新动画联调。",
  };

  const fenced = [
    "```json",
    JSON.stringify([
      {
        op: "update_action",
        summary: "勾选第 66 帧验收",
        verbatimQuote: "“今天已完成第66帧验收，彩色与16位Mask一次输出。”",
        sourceLabel: "",
        confidence: "high",
        payload: { lineIndex: 3, done: true },
      },
      {
        op: "add_action",
        summary: "启动骇爪联调（中置信）",
        verbatimQuote: "下一步启动骇爪新动画联调",
        sourceLabel: "QA 同步",
        confidence: "medium",
        payload: { title: "启动骇爪联调", priority: "P1" },
      },
      {
        op: "add_kpi",
        summary: "编造原话必须拦截",
        verbatimQuote: "第 67 帧全部通过验收",
        sourceLabel: "T3 · 12-20",
        confidence: "high",
        payload: { label: "进度", value: "100%" },
      },
      {
        op: "add_track",
        summary: "过短原话不算核对",
        verbatimQuote: "验收",
        sourceLabel: "T3 · 12-20",
        confidence: "high",
        payload: { name: "短引用轨道" },
      },
      // Malformed ops — must be dropped silently
      { op: "delete_action", summary: "不允许删除", verbatimQuote: "今天已完成第 66 帧验收", confidence: "high", payload: { lineIndex: 3 } },
      { op: "update_action", summary: "缺少目标", verbatimQuote: "今天已完成第 66 帧验收", confidence: "high", payload: { done: true } },
      { op: "add_action", summary: "非法优先级", verbatimQuote: "今天已完成第 66 帧验收", confidence: "high", payload: { title: "X", priority: "P9" } },
      { op: "add_kpi", summary: "缺少 value", verbatimQuote: "今天已完成第 66 帧验收", confidence: "high", payload: { label: "缺失" } },
      { op: "set_quote", summary: "空引用", verbatimQuote: "今天已完成第 66 帧验收", confidence: "low", payload: { trackName: "蜂医", quote: "   " } },
    ]),
    "```",
  ].join("\n");

  const list = domain.parseAndVerifyDigestProposals(fenced, chunk);
  assert.equal(list.length, 4);
  assert.equal(list[0].id, "dp-1");
  assert.equal(list[0].sourceLabel, "T3 · 12-20");
  assert.equal(list[0].quoteVerified, true);
  assert.equal(list[0].defaultSelected, true);

  assert.equal(list[1].id, "dp-2");
  assert.equal(list[1].sourceLabel, "QA 同步");
  assert.equal(list[1].quoteVerified, true);
  assert.equal(list[1].defaultSelected, false);

  assert.equal(list[2].quoteVerified, false);
  assert.equal(list[2].defaultSelected, false);

  assert.equal(list[3].quoteVerified, false);
  assert.equal(list[3].defaultSelected, false);

  // Invalid / non-array JSON returns []
  assert.deepEqual(domain.parseAndVerifyDigestProposals("不是JSON", chunk), []);
  assert.deepEqual(domain.parseAndVerifyDigestProposals('{"op":"add_action"}', chunk), []);

  // Cap at MAX_DIGEST_PROPOSALS (20)
  const many = Array.from({ length: 25 }, (_, i) => ({
    op: "add_action",
    summary: `第 ${i + 1} 项`,
    verbatimQuote: "今天已完成第 66 帧验收",
    sourceLabel: "T3 · 12-20",
    confidence: "high",
    payload: { title: `任务 ${i + 1}` },
  }));
  const capped = domain.parseAndVerifyDigestProposals(JSON.stringify(many), chunk);
  assert.equal(capped.length, domain.MAX_DIGEST_PROPOSALS);
});

test("applyDigestProposals resolves shifted line indices, preserves CRLF/Tab/source/unknown sections, and tracks rename chains", () => {
  const crlf = [
    "# 五福项目",
    "",
    "## 行动",
    "- [ ] [P0] 验收蜂医整镜 | 旧备注",
    "- [ ] [P1] 整理素材",
    "",
    "## 推进项",
    "- 蜂医 | 1/2 | 差整镜",
    "\t- [x] C4D 发布",
    "\t- [~] 整镜验收",
    "\t> 旧原话 —— 评审纪要 · 12-18",
    "- 骇爪 | 0/1 | 待启动",
    "\t- [ ] 新动画交接",
    "",
    "## 管线",
    "C4D -> *调光* -> AE",
    "",
    "## 指标",
    "- 单帧均值 | 11.6 s | 近 20 帧",
    "- 底线 | 禁超采 | warn",
    "",
    "## 自定义备注",
    "请保持这一整段原样不动。",
    "",
  ].join("\r\n");

  const orig = domain.parseCockpitMarkdown(crlf);
  const action1Idx = orig.actions[0].lineIndex;
  const action2Idx = orig.actions[1].lineIndex;
  const track1Idx = orig.tracks[0].lineIndex;
  const track2Idx = orig.tracks[1].lineIndex;
  const step2Idx = orig.tracks[0].steps[1].lineIndex;
  const kpi1Idx = orig.kpis[0].lineIndex;

  const proposals = [
    // 1. Insert action FIRST -> shifts every track, step, and KPI down by +1!
    { id: "p1", op: "add_action", summary: "新增复盘", verbatimQuote: "q", sourceLabel: "S1", confidence: "high", quoteVerified: true, defaultSelected: true, payload: { title: "完成收尾复盘", priority: "P2" } },
    // 2. Rename action 1 with '|' delimiter (sanitized to '｜')
    { id: "p2", op: "update_action", summary: "改标题", verbatimQuote: "q", sourceLabel: "S1", confidence: "high", quoteVerified: true, defaultSelected: true, payload: { lineIndex: action1Idx, title: "验收蜂医|V3" } },
    // 3. Subsequent update to the same original lineIndex must follow the sanitized renamed anchor & toggle done
    { id: "p3", op: "update_action", summary: "补备注并完成", verbatimQuote: "q", sourceLabel: "S1", confidence: "high", quoteVerified: true, defaultSelected: true, payload: { lineIndex: action1Idx, detail: "第 66 帧已过", done: true } },
    // 4. Stale track lineIndex (shifted +1) -> add step to 蜂医
    { id: "p4", op: "add_step", summary: "补步骤", verbatimQuote: "q", sourceLabel: "S1", confidence: "high", quoteVerified: true, defaultSelected: true, payload: { trackLineIndex: track1Idx, label: "归档母版", state: "todo" } },
    // 5. Stale step lineIndex (shifted +1) -> mark 整镜验收 ok
    { id: "p5", op: "update_step", summary: "完成整镜", verbatimQuote: "q", sourceLabel: "S1", confidence: "high", quoteVerified: true, defaultSelected: true, payload: { lineIndex: step2Idx, state: "ok" } },
    // 6. set_quote without source preserves existing —— 评审纪要 · 12-18!
    { id: "p6", op: "set_quote", summary: "更新原话", verbatimQuote: "q", sourceLabel: "S1", confidence: "high", quoteVerified: true, defaultSelected: true, payload: { trackLineIndex: track1Idx, quote: "彩色与遮罩一次输出" } },
    // 7. set_quote on track without prior quote fills sourceLabel
    { id: "p7", op: "set_quote", summary: "新增原话", verbatimQuote: "q", sourceLabel: "QA · 12-20", confidence: "high", quoteVerified: true, defaultSelected: true, payload: { trackLineIndex: track2Idx, quote: "已预约交接窗口" } },
    // 8. Pipeline & KPI using stale lineIndex
    { id: "p8", op: "set_pipeline", summary: "推进管线", verbatimQuote: "q", sourceLabel: "S1", confidence: "high", quoteVerified: true, defaultSelected: true, payload: { pipeline: "C4D -> 调光 -> *AE 合成*" } },
    { id: "p9", op: "update_kpi", summary: "更新耗时", verbatimQuote: "q", sourceLabel: "S1", confidence: "high", quoteVerified: true, defaultSelected: true, payload: { lineIndex: kpi1Idx, value: "9.8 s", sub: "近 10 帧" } },
    { id: "p10", op: "add_kpi", summary: "新增指标", verbatimQuote: "q", sourceLabel: "S1", confidence: "high", quoteVerified: true, defaultSelected: true, payload: { label: "显存峰值", value: "18 GB", tone: "warn" } },
    // 9. Unselected item must not be applied or skipped
    { id: "p11", op: "update_action", summary: "未勾选", verbatimQuote: "q", sourceLabel: "S1", confidence: "medium", quoteVerified: true, defaultSelected: false, payload: { lineIndex: action2Idx, done: true } },
    // 10. Missing target -> skipped cleanly
    { id: "p12", op: "update_track", summary: "不存在", verbatimQuote: "q", sourceLabel: "S1", confidence: "high", quoteVerified: true, defaultSelected: true, payload: { matchName: "幽灵轨道", summary: "x" } },
    // 11. No-op -> skipped cleanly
    { id: "p13", op: "update_action", summary: "重复勾选", verbatimQuote: "q", sourceLabel: "S1", confidence: "high", quoteVerified: true, defaultSelected: true, payload: { lineIndex: action1Idx, done: true } },
  ];

  const selected = new Set(proposals.filter((p) => p.id !== "p11").map((p) => p.id));
  const result = domain.applyDigestProposals(crlf, proposals, selected);

  assertOnlyCrlf(result.nextMd);
  assert.equal(result.applied.length, 10);
  assert.equal(result.skipped.length, 2);
  assert.deepEqual(result.skipped.map((s) => s.id), ["p12", "p13"]);

  assert.match(result.nextMd, /- \[x\] \[P0\] 验收蜂医｜V3 \| 第 66 帧已过\r\n/);
  assert.match(result.nextMd, /- \[ \] \[P1\] 整理素材\r\n/);
  assert.match(result.nextMd, /- \[ \] \[P2\] 完成收尾复盘\r\n/);
  assert.match(result.nextMd, /- 蜂医 \| 2\/3 \| 差整镜\r\n/);
  assert.match(result.nextMd, /\t- \[x\] 整镜验收\r\n\t- \[ \] 归档母版\r\n\t> 彩色与遮罩一次输出 —— 评审纪要 · 12-18\r\n/);
  assert.match(result.nextMd, /\t- \[ \] 新动画交接\r\n\t> 已预约交接窗口 —— QA · 12-20\r\n/);
  assert.match(result.nextMd, /## 管线\r\nC4D -> 调光 -> \*AE 合成\*\r\n/);
  assert.match(result.nextMd, /- 单帧均值 \| 9\.8 s \| 近 10 帧\r\n/);
  assert.match(result.nextMd, /- 显存峰值 \| 18 GB \| warn\r\n/);
  assert.match(result.nextMd, /## 自定义备注\r\n请保持这一整段原样不动。\r\n$/);
});

test("applyDigestProposals handles duplicate track names, ambiguous steps, and empty markdown", () => {
  const dupMd = [
    "# 重复轨道",
    "",
    "## 推进项",
    "- 模块 | 0/1 | A",
    "  - [ ] 同名步骤",
    "- 模块 | 0/1 | B",
    "  - [ ] 同名步骤",
  ].join("\n");
  const parsed = domain.parseCockpitMarkdown(dupMd);
  const res = domain.applyDigestProposals(
    dupMd,
    [
      { id: "d1", op: "add_step", summary: "加到第二条", verbatimQuote: "q", sourceLabel: "S", confidence: "high", quoteVerified: true, defaultSelected: true, payload: { trackLineIndex: parsed.tracks[1].lineIndex, label: "第二条独有步骤", state: "run" } },
      { id: "d2", op: "update_step", summary: "模糊步骤应跳过", verbatimQuote: "q", sourceLabel: "S", confidence: "high", quoteVerified: true, defaultSelected: true, payload: { matchLabel: "同名步骤", state: "ok" } },
    ],
    new Set(["d1", "d2"]),
  );
  assert.equal(res.applied.length, 1);
  assert.match(res.applied[0].after, /第二条独有步骤/);
  assert.equal(res.skipped.length, 1);
  assert.equal(res.skipped[0].id, "d2");

  const emptyRes = domain.applyDigestProposals(
    "",
    [{ id: "e1", op: "add_action", summary: "首条", verbatimQuote: "q", sourceLabel: "S", confidence: "high", quoteVerified: true, defaultSelected: true, payload: { title: "建档" } }],
    new Set(["e1"]),
  );
  assert.equal(emptyRes.applied.length, 1);
  assert.match(emptyRes.nextMd, /## 行动\n- \[ \] \[P1\] 建档/);
});

test("COCKPIT_DIGEST_SYSTEM_PROMPT, no-op prompt guidance, and parseAndVerifyDigestProposalsWithStats work accurately", () => {
  assert.match(domain.COCKPIT_DIGEST_SYSTEM_PROMPT, /严格 JSON 数组/);
  assert.match(domain.COCKPIT_DIGEST_SYSTEM_PROMPT, /\[\]/);

  const prompt = domain.buildCockpitDigestPrompt("# 项目\n## 指标\n- 当前阶段 | M2.5 | 进行中", {
    sourceLabel: "大白话总结",
    text: "这三刀做完后画布更跟手。",
  });
  assert.match(prompt, /宁缺毋滥/);
  assert.match(prompt, /大白话阶段总结/);
  assert.match(prompt, /不要用旧阶段内容/);
  assert.match(prompt, /warn 底线指标/);

  const chunk = { sourceLabel: "S", text: "已完成第 66 帧验收，没有其他改动。" };
  const badJson = domain.parseAndVerifyDigestProposalsWithStats("不是 JSON", chunk);
  assert.equal(badJson.parseError, "bad_json");
  assert.equal(badJson.rawCount, 0);
  assert.equal(badJson.proposals.length, 0);

  const notArr = domain.parseAndVerifyDigestProposalsWithStats('{"op":"add_action"}', chunk);
  assert.equal(notArr.parseError, "not_array");

  const emptyArr = domain.parseAndVerifyDigestProposalsWithStats("[]", chunk);
  assert.equal(emptyArr.parseError, undefined);
  assert.equal(emptyArr.rawCount, 0);
  assert.equal(emptyArr.droppedCount, 0);
  assert.equal(emptyArr.proposals.length, 0);

  const mixed = [
    { op: "add_action", summary: "有效", verbatimQuote: "已完成第 66 帧验收", confidence: "high", payload: { title: "补齐归档" } },
    "not-an-object",
    { op: "add_action", verbatimQuote: "已完成第 66 帧验收", confidence: "high", payload: { title: "缺摘要" } },
    { op: "delete_action", summary: "非法 op", verbatimQuote: "已完成第 66 帧验收", confidence: "high", payload: { lineIndex: 1 } },
    ...Array.from({ length: 20 }, (_, i) => ({
      op: "add_action",
      summary: `超额 ${i}`,
      verbatimQuote: "已完成第 66 帧验收",
      confidence: "high",
      payload: { title: `项 ${i}` },
    })),
  ];
  const stats = domain.parseAndVerifyDigestProposalsWithStats(JSON.stringify(mixed), chunk);
  assert.equal(stats.parseError, undefined);
  assert.equal(stats.rawCount, 24);
  assert.equal(stats.proposals.length, 20);
  assert.equal(stats.droppedCount, 4);
  assert.deepEqual(stats.dropReasons, {
    invalid_item: 1,
    missing_fields: 1,
    invalid_payload: 1,
    max_limit: 1,
  });
});

test("parseCockpitMarkdown collects free extraSections verbatim including GFM tables and fenced ## headings", () => {
  const md = [
    "# 工作台",
    "## 行动",
    "- [ ] [P0] 验收目录与阅读台 | 方案 1",
    "## 推进项",
    "- 控台体验 | 1/1 | 稳定",
    "  - [x] 方案 1 落地",
    "## 管线",
    "定型 -> *落地* -> 验收",
    "## 指标",
    "- 协作底线 | 不碰主库 | warn",
    "## 性能对比表",
    "| 场景 | 旧值 | 新值 |",
    "| --- | --- | --- |",
    "| YouTube | 2,118.8 ms | 1,348.1 ms |",
    "",
    "## 历史交接",
    "```markdown",
    "## 围栏内二级标题不应拆段",
    "- 保留原样",
    "```",
    "> 仅作参考，不覆盖当前阶段。",
  ].join("\r\n");

  const parsed = domain.parseCockpitMarkdown(md);
  assert.equal(parsed.actions.length, 1);
  assert.equal(parsed.tracks.length, 1);
  assert.equal(parsed.pipe.length, 3);
  assert.equal(parsed.kpis.length, 1);
  assert.equal(parsed.extraSections.length, 2);
  assert.equal(parsed.extraSections[0].heading, "性能对比表");
  assert.match(parsed.extraSections[0].body, /\| YouTube \| 2,118\.8 ms \| 1,348\.1 ms \|/);
  assert.equal(parsed.extraSections[1].heading, "历史交接");
  assert.match(parsed.extraSections[1].body, /```markdown\n## 围栏内二级标题不应拆段\n- 保留原样\n```\n> 仅作参考，不覆盖当前阶段。/);
});

test("updateCockpitExtraSection updates body verbatim, preserves CRLF, ignores fenced ##, and handles shifted lineIndex", () => {
  const md = [
    "# 工作台",
    "## 行动",
    "- [ ] [P0] 验收 A+",
    "## 性能对比表",
    "| 场景 | 旧 | 新 |",
    "| --- | --- | --- |",
    "| 微信 | 935 ms | 3 ms |",
    "",
    "## 历史交接",
    "```markdown",
    "## 围栏内不应拆分",
    "```",
    "保留这一段。",
  ].join("\r\n");

  const parsed = domain.parseCockpitMarkdown(md);
  const tableSec = parsed.extraSections[0];
  const nextBody = "| 场景 | 旧 | 新 |\n| --- | --- | --- |\n| 微信 | 935 ms | 2 ms |\n| 并发 | 1882 ms | 1247 ms |";
  const updated = domain.updateCockpitExtraSection(md, tableSec.lineIndex, tableSec.heading, nextBody);
  assert.ok(updated);
  assertOnlyCrlf(updated);
  assert.match(updated, /\| 并发 \| 1882 ms \| 1247 ms \|\r\n\r\n## 历史交接\r\n/);
  assert.match(updated, /## 围栏内不应拆分/);
  assert.match(updated, /保留这一段。$/);

  // Shifted lineIndex still resolves by exact heading name
  const shifted = domain.updateCockpitExtraSection(md, 999, "性能对比表", "已简化为一句说明。");
  assert.ok(shifted);
  assertOnlyCrlf(shifted);
  assert.match(shifted, /## 性能对比表\r\n已简化为一句说明。\r\n\r\n## 历史交接\r\n/);

  // Canonical sections cannot be overwritten through updateCockpitExtraSection
  assert.equal(domain.updateCockpitExtraSection(md, 1, "行动", "禁止覆盖"), null);
});
