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
  tempDir = await mkdtemp(join(tmpdir(), "youjula-note-rich-test-"));
  const out = join(tempDir, "domain.mjs");
  await esbuild.build({
    entryPoints: [resolve(root, "src/core/domain.ts")],
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    outfile: out,
  });
  domain = await import(pathToFileURL(out).href);
});

after(async () => {
  if (tempDir) {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("markdownToRichHtml converts standard Markdown, Obsidian ==highlight==, custom colors, and task lists accurately", () => {
  assert.equal(domain.markdownToRichHtml(""), "");
  assert.equal(domain.markdownToRichHtml("   \n "), "");

  const md = [
    "# 一级标题",
    "## 二级标题",
    "### 三级标题",
    "",
    "正文含 **粗体**、*斜体*、<u>下划线</u>、~~删除线~~、`行内代码` 与 ==默认高亮==。",
    "",
    '<span style="color:#dc2626">红色文字</span> 与 <mark style="background-color:#bbf7d0">绿色高亮</mark> 和 [安全链接](https://example.com/docs)',
    "",
    "> 引用段落",
    "",
    "- 无序项一",
    "  - 嵌套子项",
    "",
    "1. 有序一",
    "2. 有序二",
    "",
    "- [ ] 未完成任务",
    "- [x] 已完成任务",
    "",
    "---",
    "",
    "```ts",
    "const x = '<script>';",
    "```",
  ].join("\n");

  const html = domain.markdownToRichHtml(md);
  assert.match(html, /<h1>一级标题<\/h1>/);
  assert.match(html, /<h2>二级标题<\/h2>/);
  assert.match(html, /<h3>三级标题<\/h3>/);
  assert.match(html, /<strong>粗体<\/strong>/);
  assert.match(html, /<em>斜体<\/em>/);
  assert.match(html, /<u>下划线<\/u>/);
  assert.match(html, /<s>删除线<\/s>/);
  assert.match(html, /<code>行内代码<\/code>/);
  assert.match(
    html,
    /<mark data-color="#fef08a" style="background-color: #fef08a">默认高亮<\/mark>/,
  );
  assert.match(html, /<span style="color: #dc2626">红色文字<\/span>/);
  assert.match(
    html,
    /<mark data-color="#bbf7d0" style="background-color: #bbf7d0">绿色高亮<\/mark>/,
  );
  assert.match(
    html,
    /<a href="https:\/\/example\.com\/docs" target="_blank" rel="noopener noreferrer">安全链接<\/a>/,
  );
  assert.match(html, /<blockquote><p>引用段落<\/p><\/blockquote>/);
  assert.match(html, /<ul><li><p>无序项一<\/p><ul><li><p>嵌套子项<\/p><\/li><\/ul><\/li><\/ul>/);
  assert.match(html, /<ol><li><p>有序一<\/p><\/li><li><p>有序二<\/p><\/li><\/ol>/);
  assert.match(html, /<ul data-type="taskList">/);
  assert.match(html, /data-checked="false"/);
  assert.match(html, /data-checked="true"/);
  assert.match(html, /<hr>/);
  assert.match(html, /<pre><code class="language-ts">const x = &#39;&lt;script&gt;&#39;;<\/code><\/pre>/);
});

test("markdownToRichHtml neutralizes all XSS payloads, bad protocols, and unsafe inline styles", () => {
  const dirtyInputs = [
    '<script>alert(1)</script>',
    '<img src="x" onerror="alert(1)">',
    '<svg onload="alert(1)"></svg>',
    '<a href="javascript:alert(1)">bad</a>',
    "[恶意链接](javascript:alert(1))",
    "[数据链接](data:text/html,<script>alert(1)</script>)",
    '<span style="color:red;background:url(javascript:alert(1))">unsafe style</span>',
    '<span onclick="alert(1)" style="color:#dc2626">extra attr</span>',
    '<mark style="background-color:expression(alert(1))">unsafe mark</mark>',
  ];

  for (const input of dirtyInputs) {
    const out = domain.markdownToRichHtml(input);
    assert.equal(/<script/i.test(out), false, `Must escape script: ${out}`);
    assert.equal(/<img/i.test(out), false, `Must escape img: ${out}`);
    assert.equal(/<svg/i.test(out), false, `Must escape svg: ${out}`);
    assert.equal(/<[a-z][^>]*\son[a-z]+\s*=/i.test(out), false, `Must strip unescaped event handlers: ${out}`);
    assert.equal(/<a\s+[^>]*href\s*=\s*"(?:javascript|data):/i.test(out), false, `Must reject dangerous href: ${out}`);
    assert.equal(/expression\(/i.test(out) && /style="/i.test(out), false, `Must reject unsafe style: ${out}`);
  }

  assert.equal(domain.isSafeRichColor("#f0a"), "#ff00aa");
  assert.equal(domain.isSafeRichColor("rgb(220, 38, 38)"), "#dc2626");
  assert.equal(domain.isSafeRichColor("red; background:url(x)"), null);
  assert.equal(domain.isSafeRichHref("//evil.example"), null);
  assert.equal(domain.isSafeRichHref("javascript:void(0)"), null);
  assert.equal(domain.isSafeRichHref("https://obsidian.md"), "https://obsidian.md");
});

test("tiptapDocToMarkdown serializes rich AST deterministically with ==highlight== and color spans", () => {
  const emptyMd = domain.tiptapDocToMarkdown({
    type: "doc",
    content: [{ type: "paragraph" }],
  });
  assert.equal(emptyMd, "");

  const doc = {
    type: "doc",
    content: [
      { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "阶段总结" }] },
      {
        type: "paragraph",
        content: [
          { type: "text", text: "高亮与" },
          {
            type: "text",
            text: "重点红字",
            marks: [
              { type: "bold" },
              { type: "highlight", attrs: { color: "#fef08a" } },
              { type: "textStyle", attrs: { color: "#dc2626" } },
            ],
          },
          { type: "hardBreak" },
          {
            type: "text",
            text: "绿色背景",
            marks: [{ type: "highlight", attrs: { color: "#bbf7d0" } }],
          },
          { type: "text", text: " " },
          {
            type: "text",
            text: "文档",
            marks: [{ type: "link", attrs: { href: "https://obsidian.md" } }],
          },
        ],
      },
      {
        type: "taskList",
        content: [
          {
            type: "taskItem",
            attrs: { checked: false },
            content: [{ type: "paragraph", content: [{ type: "text", text: "待核对" }] }],
          },
          {
            type: "taskItem",
            attrs: { checked: true },
            content: [{ type: "paragraph", content: [{ type: "text", text: "已确认" }] }],
          },
        ],
      },
      {
        type: "blockquote",
        content: [{ type: "paragraph", content: [{ type: "text", text: "只保留标准语法" }] }],
      },
    ],
  };

  const md = domain.tiptapDocToMarkdown(doc);
  assert.equal(
    md,
    [
      "## 阶段总结",
      "",
      '高亮与<span style="color:#dc2626">==**重点红字**==</span>\n<mark style="background-color:#bbf7d0">绿色背景</mark> [文档](https://obsidian.md)',
      "",
      "- [ ] 待核对",
      "- [x] 已确认",
      "",
      "> 只保留标准语法",
    ].join("\n"),
  );

  // Confirm round-trip HTML contains key rich marks back cleanly
  const roundTripHtml = domain.markdownToRichHtml(md);
  assert.match(roundTripHtml, /<h2>阶段总结<\/h2>/);
  assert.match(roundTripHtml, /<span style="color: #dc2626"><mark data-color="#fef08a"/);
  assert.match(roundTripHtml, /<strong>重点红字<\/strong>/);
  assert.match(roundTripHtml, /<mark data-color="#bbf7d0"/);
  assert.match(roundTripHtml, /<a href="https:\/\/obsidian\.md"/);
});

test("noteRichText handles tricky backtick fences, ***bold-italic***, and whitespace ==highlights== without hanging", () => {
  // Reproducer for triple-backtick lines with special chars or inline fences at line start
  const tricky = [
    "```c++",
    "int main() { return 0; }",
    "```",
    "",
    '```ts title="demo"',
    "const ok = true;",
    "```",
    "",
    "```inline-span``` 段落后文",
  ].join("\n");
  const trickyHtml = domain.markdownToRichHtml(tricky);
  assert.match(trickyHtml, /<pre><code class="language-c">int main\(\) \{ return 0; \}<\/code><\/pre>/);
  assert.match(trickyHtml, /<pre><code class="language-ts">const ok = true;<\/code><\/pre>/);
  assert.match(trickyHtml, /<p><code>inline-span<\/code> 段落后文<\/p>/);

  // ***bold+italic*** and space-padded == highlight == round-trip fidelity
  const combinedDoc = {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          {
            type: "text",
            text: "加粗斜体",
            marks: [{ type: "bold" }, { type: "italic" }],
          },
          { type: "text", text: " 与 " },
          {
            type: "text",
            text: " 带空格高亮 ",
            marks: [{ type: "highlight", attrs: { color: "#fef08a" } }],
          },
        ],
      },
    ],
  };
  const serialized = domain.tiptapDocToMarkdown(combinedDoc);
  assert.equal(serialized, "***加粗斜体*** 与 == 带空格高亮 ==");
  const reHtml = domain.markdownToRichHtml(serialized);
  assert.match(reHtml, /<strong><em>加粗斜体<\/em><\/strong>/);
  assert.match(reHtml, /<mark data-color="#fef08a" style="background-color: #fef08a"> 带空格高亮 <\/mark>/);
});

test("markdownToRichHtml caps deep blockquote and inline tag recursion without RangeError", () => {
  const deepQuote = `${"> ".repeat(5000)}deep-quote`;
  const deepTags = `${"<u>".repeat(5000)}deep-tag${"</u>".repeat(5000)}`;

  const quoteHtml = domain.markdownToRichHtml(deepQuote);
  const tagHtml = domain.markdownToRichHtml(deepTags);

  assert.match(quoteHtml, /deep-quote/);
  assert.match(quoteHtml, /<blockquote>/);
  assert.match(tagHtml, /deep-tag/);
  assert.match(tagHtml, /<u>/);
});

test("markdownToRichHtml processes adversarial unclosed links and nested inline tags in linear time", () => {
  const unclosedLinks = "[a](".repeat(10000);
  const unclosedSpans = '<span style="color:#dc2626">'.repeat(2000) + "tail";
  const balancedSpans =
    '<span style="color:#dc2626">'.repeat(2000) + "x" + "</span>".repeat(2000);

  const t0 = performance.now();
  const outLinks = domain.markdownToRichHtml(unclosedLinks);
  const outUnclosedSpans = domain.markdownToRichHtml(unclosedSpans);
  const outBalancedSpans = domain.markdownToRichHtml(balancedSpans);
  const elapsed = performance.now() - t0;

  assert.ok(outLinks.includes("[a]("));
  assert.ok(outUnclosedSpans.includes("tail"));
  assert.ok(outBalancedSpans.includes("x"));
  assert.ok(elapsed < 120, `Expected linear runtime <120ms, got ${elapsed.toFixed(1)}ms`);
});

test("markdownToRichHtml renders GFM pipe tables cleanly without inline align styles and neutralizes table XSS", () => {
  const md = [
    "紧跟上段文字",
    "| 角色 | 进度 | 耗时 | 备注 |",
    "| :--- | :---: | ---: | --- |",
    "| **蜂医** | `7/8` | 11.6 s | 含转义 \\| 与 `a | b` |",
    "| 骇爪 | 1/8 | <script>alert(1)</script> | [安全链接](https://obsidian.md) |",
  ].join("\n");

  assert.equal(domain.hasMarkdownTable(md), true);
  assert.equal(
    domain.hasMarkdownTable("> | 列 A | 列 B |\n> | --- | --- |\n> | 1 | 2 |"),
    true,
  );
  assert.equal(
    domain.hasMarkdownTable("```md\n| a | b |\n| --- | --- |\n| 1 | 2 |\n```"),
    false,
  );

  const html = domain.markdownToRichHtml(md);
  assert.match(html, /<p>紧跟上段文字<\/p><div class="yj-note-table-wrap"><table class="yj-note-table">/);
  assert.match(html, /<th class="yj-ta-left">角色<\/th>/);
  assert.match(html, /<th class="yj-ta-center">进度<\/th>/);
  assert.match(html, /<th class="yj-ta-right">耗时<\/th>/);
  assert.match(html, /<th>备注<\/th>/);
  assert.match(html, /<strong>蜂医<\/strong>/);
  assert.match(html, /含转义 \| 与 <code>a \| b<\/code>/);
  assert.equal(/<script/i.test(html), false);
  assert.equal(/style="text-align/i.test(html), false);

  const advPipes = `${"| a ".repeat(100)}\n${"| --- ".repeat(100)}\n`.repeat(10);
  const t0 = performance.now();
  domain.markdownToRichHtml(advPipes);
  assert.ok(performance.now() - t0 < 100);
});
