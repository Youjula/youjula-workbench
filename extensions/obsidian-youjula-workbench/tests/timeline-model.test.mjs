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
let mod;
let serviceMod;
let tableMod;

class MockVaultFile {
  constructor(rawPath, mtime = 1000, size = 10) {
    this.path = String(rawPath || "")
      .replaceAll("\\", "/")
      .replace(/\/+/g, "/")
      .replace(/^\/+|\/+$/g, "");
    this.extension = this.path.split(".").pop() || "";
    this.stat = { mtime, size, ctime: mtime };
  }
}

before(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "youjula-timeline-test-"));
  const compiledPath = join(tempDir, "timeline-model.mjs");
  await esbuild.build({
    entryPoints: [resolve(root, "src/modules/timeline/model.ts")],
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    outfile: compiledPath,
  });
  mod = await import(pathToFileURL(compiledPath).href);

  // Bundles cleanly in pure Node without any `obsidian` mock plugin (host-agnostic verification)
  const serviceCompiledPath = join(tempDir, "timeline-service.mjs");
  await esbuild.build({
    entryPoints: [resolve(root, "src/modules/timeline/timeline-service.ts")],
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    outfile: serviceCompiledPath,
  });
  serviceMod = await import(pathToFileURL(serviceCompiledPath).href);

  const tableCompiledPath = join(tempDir, "timeline-table.mjs");
  await esbuild.build({
    entryPoints: [resolve(root, "src/modules/timeline/timeline-markdown-table.ts")],
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    outfile: tableCompiledPath,
  });
  tableMod = await import(pathToFileURL(tableCompiledPath).href);
});

after(async () => {
  if (tempDir) {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("parseMarkdownEntry parses Stage 2 board notes with card-end marker, status normalization, and encoded relative images", () => {
  const raw = [
    "---",
    'title: "多图视觉参考卡片"',
    'type: "link"',
    'board: "示例工作台 · 链接卡与画布"',
    'status: "待审核"',
    'source: "https://example.com/articles/demo"',
    'site: "Example"',
    'created: "2026-11-27 14:32"',
    'youjula_id: "src-link-multi"',
    "---",
    "",
    "# 多图视觉参考卡片",
    "",
    "Example · 作者",
    "",
    "这里是卡片简介内容。",
    "",
    "![封面](../../attachments/aaaa%20bbbb.png)",
    "![图片 2](../../attachments/cccc.png)",
    "",
    "[查看原文](<https://example.com/articles/demo>)",
    "",
    "<!-- youjula:card-end -->",
    "",
    "我的补充想法 [[WELCOME]] #灵感 #工作流",
    "",
  ].join("\n");

  const entry = mod.parseMarkdownEntry(
    "Youjula Workbench/画板/示例工作台/多图视觉参考卡片.md",
    raw,
    0,
    "board",
  );

  assert.equal(entry.origin, "board");
  assert.equal(entry.title, "多图视觉参考卡片");
  assert.equal(entry.status, "待整理");
  assert.equal(entry.dateKey, "2026-11-27");
  assert.equal(entry.timeText, "14:32");
  assert.equal(entry.period, "afternoon");
  assert.equal(entry.boardTitle, "示例工作台 · 链接卡与画布");
  assert.equal(entry.sourceId, "src-link-multi");
  assert.equal(entry.sourceUrl, "https://example.com/articles/demo");
  assert.deepEqual(entry.imagePaths, [
    "Youjula Workbench/attachments/aaaa bbbb.png",
    "Youjula Workbench/attachments/cccc.png",
  ]);
  assert.ok(!entry.bodyMarkdown.includes("<!-- youjula:card-end -->"));
  assert.ok(!entry.bodyMarkdown.includes("[查看原文]"));
  assert.match(entry.bodyMarkdown, /我的补充想法 \[\[WELCOME\]\]/);
  assert.deepEqual(entry.tags, ["灵感", "工作流"]);
});

test("buildDailyMemoPath generates human-readable monthly paths with clean collision suffixes", () => {
  const dt = new Date(2026, 10, 27, 9, 5, 0);
  const p1 = mod.buildDailyMemoPath(
    "Youjula Workbench/日常",
    dt,
    "早间构思",
    "第一行正文",
    [],
  );
  assert.equal(p1, "Youjula Workbench/日常/2026-11/2026-11-27 0905 早间构思.md");

  const p2 = mod.buildDailyMemoPath(
    "Youjula Workbench/日常",
    dt,
    "早间构思",
    "第一行正文",
    [p1],
  );
  assert.equal(p2, "Youjula Workbench/日常/2026-11/2026-11-27 0905 早间构思 (2).md");

  const pNoTitle = mod.buildDailyMemoPath(
    "Youjula Workbench/日常",
    dt,
    "",
    "   \n无标题从正文首行取名\n第二行",
    [],
  );
  assert.equal(
    pNoTitle,
    "Youjula Workbench/日常/2026-11/2026-11-27 0905 无标题从正文首行取名.md",
  );
});

test("patchEntryFrontmatter preserves custom YAML fields and body content while toggling pin/status", () => {
  const original = [
    "---",
    'type: "daily"',
    'title: "测试笔记"',
    'status: "待整理"',
    'custom_key: "keep-me"',
    'tags: ["阶段4A", "日记"]',
    'created: "2026-11-27 10:00"',
    'updated: "2026-11-27 10:00"',
    "---",
    "",
    "# 测试笔记",
    "",
    "正文与 [[WELCOME]] 原样保留。",
    "",
  ].join("\n");

  const pinned = mod.patchEntryFrontmatter(original, {
    pinned: true,
    status: "已完成",
    updated: "2026-11-27 15:00",
  });
  assert.match(pinned, /^pinned: true$/m);
  assert.match(pinned, /^status: "已完成"$/m);
  assert.match(pinned, /^custom_key: "keep-me"$/m);
  assert.match(pinned, /^tags: \["阶段4A", "日记"\]$/m);
  assert.match(pinned, /正文与 \[\[WELCOME\]\] 原样保留。/);

  const unpinned = mod.patchEntryFrontmatter(pinned, {
    pinned: false,
    updated: "2026-11-27 15:05",
  });
  assert.ok(!/^pinned:/m.test(unpinned));
  assert.match(unpinned, /^status: "已完成"$/m);
  assert.match(unpinned, /正文与 \[\[WELCOME\]\] 原样保留。/);
});

test("buildMonthHeatmap computes Monday-first offset, L0-L4 heatmap levels, and time period splits", () => {
  const entries = [
    // 2026-11-27: 1 morning + 2 afternoon + 1 evening => count 4 => level 3
    mod.parseMarkdownEntry("a/1.md", "---\ncreated: \"2026-11-27 08:10\"\n---\nA", 0, "daily"),
    mod.parseMarkdownEntry("a/2.md", "---\ncreated: \"2026-11-27 14:20\"\n---\nB", 0, "daily"),
    mod.parseMarkdownEntry("a/3.md", "---\ncreated: \"2026-11-27 16:00\"\n---\nC", 0, "daily"),
    mod.parseMarkdownEntry("a/4.md", "---\ncreated: \"2026-11-27 21:40\"\n---\nD", 0, "daily"),
    // 2026-11-26: 1 entry => level 1
    mod.parseMarkdownEntry("a/5.md", "---\ncreated: \"2026-11-26 10:00\"\n---\nE", 0, "daily"),
  ];

  // 2026-11-01 is Sunday => Monday-first offset is 6
  const hm = mod.buildMonthHeatmap(entries, 2026, 11);
  assert.equal(hm.firstWeekdayOffset, 6);
  assert.equal(hm.daysInMonth, 30);

  const d27 = hm.days.find((d) => d.dateKey === "2026-11-27");
  assert.deepEqual(d27, {
    day: 27,
    dateKey: "2026-11-27",
    count: 4,
    level: 3,
    morning: 1,
    afternoon: 2,
    evening: 1,
  });

  const d26 = hm.days.find((d) => d.dateKey === "2026-11-26");
  assert.equal(d26.level, 1);
  const d01 = hm.days.find((d) => d.dateKey === "2026-11-01");
  assert.equal(d01.level, 0);
});

test("filterTimelineEntries filters by date, period, origin, status, pinned, tag, search and sorts pinned first", () => {
  const e1 = mod.parseMarkdownEntry(
    "Youjula Workbench/日常/2026-11/2026-11-27 0900 早.md",
    "---\ntype: \"daily\"\npinned: true\nstatus: \"已完成\"\nlocation: \"书房\"\ncreated: \"2026-11-27 09:00\"\n---\n早间灵感 #阶段4A",
    0,
    "daily",
  );
  const e2 = mod.parseMarkdownEntry(
    "Youjula Workbench/画板/B/card.md",
    "---\ntype: \"link\"\nstatus: \"仅供参考\"\ncreated: \"2026-11-27 15:00\"\n---\n画板资料",
    0,
    "board",
  );
  const e3 = mod.parseMarkdownEntry(
    "Youjula Workbench/日常/2026-11/2026-11-26 2000 晚.md",
    "---\ntype: \"daily\"\nstatus: \"待整理\"\ncreated: \"2026-11-26 20:00\"\n---\n昨天记录",
    0,
    "daily",
  );

  const baseFilter = {
    selectedDateKey: null,
    selectedPeriod: "all",
    origin: "all",
    status: "all",
    pinnedOnly: false,
    tag: null,
    search: "",
  };

  const sortedAll = mod.filterTimelineEntries([e2, e3, e1], baseFilter);
  assert.deepEqual(
    sortedAll.map((x) => x.path),
    [e1.path, e2.path, e3.path],
  );

  assert.equal(
    mod.filterTimelineEntries([e1, e2, e3], { ...baseFilter, pinnedOnly: true }).length,
    1,
  );
  assert.equal(
    mod.filterTimelineEntries([e1, e2, e3], { ...baseFilter, origin: "board" }).length,
    1,
  );
  assert.equal(
    mod.filterTimelineEntries([e1, e2, e3], {
      ...baseFilter,
      selectedDateKey: "2026-11-27",
      selectedPeriod: "afternoon",
    })[0].path,
    e2.path,
  );
  assert.equal(
    mod.filterTimelineEntries([e1, e2, e3], { ...baseFilter, tag: "阶段4a" }).length,
    1,
  );
  assert.equal(
    mod.filterTimelineEntries([e1, e2, e3], { ...baseFilter, search: "书房" }).length,
    1,
  );
});

test("TimelineService caches parsed entries by mtime/size/origin, protects cacheEpoch against stale reads, avoids mutating cached boardTitle, and uses uncached read for frontmatter writes", async () => {
  const { TimelineService } = serviceMod;
  const files = new Map();
  const contents = new Map();
  let cachedReadCount = 0;
  let uncachedReadCount = 0;
  let boardTitleValue = "看板 A";
  let onCachedReadHook = null;

  const addMd = (path, raw, mtime = 1000) => {
    const f = new MockVaultFile(path, mtime, raw.length);
    files.set(f.path, f);
    contents.set(f.path, raw);
    return f;
  };

  addMd(
    "Youjula Workbench/日常/2026-11/2026-11-28 1000 闪念.md",
    "---\ntype: \"daily\"\nstatus: \"待整理\"\ncreated: \"2026-11-28 10:00\"\n---\n日常内容",
    1000,
  );
  addMd(
    "Youjula Workbench/画板/看板A/卡片.md",
    "---\ntype: \"note\"\nstatus: \"待整理\"\ncreated: \"2026-11-28 11:00\"\nyoujula_id: \"src-1\"\n---\n卡片内容",
    1000,
  );
  addMd("其他目录/无关笔记.md", "---\ntitle: \"无关\"\n---\n不应该进入时间轴", 1000);

  const app = {
    vault: {
      getFolderByPath: path => ({ path, children: [...files.values()].filter(f => f.path.startsWith(path + "/")) }),
      getAbstractFileByPath: (p) => files.get(p) ?? null,
      async cachedRead(f) {
        cachedReadCount++;
        if (onCachedReadHook) await onCachedReadHook(f);
        return contents.get(f.path);
      },
      async read(f) {
        uncachedReadCount++;
        return contents.get(f.path);
      },
      async modify(f, next) {
        contents.set(f.path, next);
        f.stat.mtime += 10;
        f.stat.size = next.length;
      },
      async create(p, next) {
        return addMd(p, next, Date.now());
      },
      async createFolder() {},
      adapter: { exists: async () => true, mkdir: async () => {} },
    },
    metadataCache: { getFirstLinkpathDest: () => null },
    workspace: { getLeaf: () => ({ openFile: async () => {} }), revealLeaf: () => {} },
  };

  const store = {
    ensureLoaded: async () => {},
    getAllSourceNotePaths: () => ({ "src-1": "Youjula Workbench/画板/看板A/卡片.md" }),
    getSourceBoardTitle: (sid) => (sid === "src-1" ? boardTitleValue : undefined),
  };

  const service = new TimelineService({
    app,
    store,
    getSettings: () => ({
      dailyNotesDir: "Youjula Workbench/日常",
      notesRootDir: "Youjula Workbench/画板",
      attachmentsDir: "Youjula Workbench/attachments",
    }),
    onActivateWorkbench: async () => {},
    onRefreshWorkbench: async () => {},
  });

  // 1) Initial load reads only the 2 relevant files via cachedRead (not read, not unrelated file)
  const first = await service.loadEntries();
  assert.equal(first.length, 2);
  assert.equal(cachedReadCount, 2);
  assert.equal(uncachedReadCount, 0);
  const boardEntry1 = first.find((e) => e.sourceId === "src-1");
  assert.equal(boardEntry1.boardTitle, "看板 A");

  // 2) Second load hits cache (0 extra reads) and reflects updated boardTitle without mutating cached entry
  boardTitleValue = "看板 B";
  const second = await service.loadEntries();
  assert.equal(cachedReadCount, 2);
  const boardEntry2 = second.find((e) => e.sourceId === "src-1");
  assert.equal(boardEntry2.boardTitle, "看板 B");
  assert.equal(boardEntry1.boardTitle, "看板 A");

  // 3) togglePinned uses uncached app.vault.read and synchronously invalidates path
  const dailyEntry = first.find((e) => e.origin === "daily");
  await service.togglePinned(dailyEntry);
  assert.equal(uncachedReadCount, 1);
  const third = await service.loadEntries();
  assert.equal(cachedReadCount, 3); // only the invalidated daily file re-read
  assert.equal(third.find((e) => e.path === dailyEntry.path).pinned, true);

  // 4) Deleted file is pruned from cache; re-adding it triggers a fresh cachedRead
  files.delete(dailyEntry.path);
  contents.delete(dailyEntry.path);
  const fourth = await service.loadEntries();
  assert.equal(fourth.length, 1);
  assert.equal(cachedReadCount, 3);
  addMd(dailyEntry.path, "---\ntype: \"daily\"\ncreated: \"2026-11-28 10:00\"\n---\n恢复", 1000);
  const fifth = await service.loadEntries();
  assert.equal(fifth.length, 2);
  assert.equal(cachedReadCount, 4);

  // 5) Invalidation during an in-flight loadEntries() prevents stale read from populating cache
  service.invalidateAll();
  const staleRaw = "---\ntype: \"daily\"\ncreated: \"2026-11-28 10:00\"\n---\n陈旧内容";
  const freshRaw = "---\ntype: \"daily\"\ncreated: \"2026-11-28 10:00\"\n---\n最新内容";
  const targetFile = files.get(dailyEntry.path);
  contents.set(dailyEntry.path, staleRaw);
  targetFile.stat.size = staleRaw.length;
  onCachedReadHook = async (f) => {
    if (f.path === dailyEntry.path) {
      // Simulate external write + invalidation while cachedRead is in flight
      contents.set(dailyEntry.path, freshRaw);
      service.invalidatePath(dailyEntry.path);
      onCachedReadHook = null;
    }
  };
  await service.loadEntries();
  const countBeforeCheck = cachedReadCount;
  const afterInFlight = await service.loadEntries();
  assert.equal(cachedReadCount, countBeforeCheck + 1); // path epoch invalidated only dailyEntry; unaffected boardEntry stayed cached!
  assert.match(afterInFlight.find((e) => e.path === dailyEntry.path).bodyMarkdown, /最新内容/);

  // 6) invalidateAll() during an in-flight loadEntries() bumps fullEpoch and discards all stale reads in the batch
  service.invalidateAll();
  contents.set(dailyEntry.path, staleRaw);
  targetFile.stat.size = staleRaw.length;
  onCachedReadHook = async (f) => {
    if (f.path === dailyEntry.path) {
      contents.set(dailyEntry.path, freshRaw);
      service.invalidateAll();
      onCachedReadHook = null;
    }
  };
  await service.loadEntries();
  const countBeforeAll = cachedReadCount;
  const afterFullInvalidation = await service.loadEntries();
  assert.equal(cachedReadCount, countBeforeAll + 2); // fullEpoch invalidated entire in-flight batch, so stale reads were NOT cached!
  assert.match(afterFullInvalidation.find((e) => e.path === dailyEntry.path).bodyMarkdown, /最新内容/);
});

test("timeline walks configured folders and resolves only tracked external notes, including with missing roots", async () => {
  const daily = new MockVaultFile("Notes/Day/entry.md");
  const card = new MockVaultFile("Notes/Topic/Review.MD");
  const outside = new MockVaultFile("Research/Reading.md");
  const dayFolder = { path: "Notes/Day", children: [daily] };
  const notes = { path: "Notes", children: [
    dayFolder, new MockVaultFile("Notes/attachment.png"),
    { path: "Notes/Topic", children: [card] },
    { path: "Notes/回收站", children: [new MockVaultFile("Notes/回收站/deleted.md")] },
  ] };
  const lookups = [];
  const reads = [];
  const settings = { dailyNotesDir: "Notes/Day", notesRootDir: "Notes" };
  const service = new serviceMod.TimelineService({
    app: { vault: {
      getMarkdownFiles() { assert.fail("no vault-wide lookup"); },
      getFolderByPath(path) {
        lookups.push(path);
        return path === notes.path ? notes : path === dayFolder.path ? dayFolder : null;
      },
      getAbstractFileByPath(path) {
        lookups.push(path);
        return path === outside.path ? outside : null;
      },
      async cachedRead(file) { reads.push(file.path); return "Sample"; },
    } },
    store: {
      async ensureLoaded() {},
      getAllSourceNotePaths: () => ({
        board: card.path, external: outside.path, deleted: "Notes/回收站/deleted.md",
        missing: "Research/Missing.md", other: "Research/Index.pdf",
      }),
    },
    getSettings: () => settings,
  });
  const results = await service.loadEntries();
  assert.deepEqual(results.map(e => [e.path, e.origin]), [
    [daily.path, "daily"], [card.path, "board"], [outside.path, "board"],
  ]);
  assert.deepEqual(reads, [daily.path, card.path, outside.path]);
  assert.deepEqual(lookups, ["Notes/Day", "Notes", outside.path, "Research/Missing.md"]);
  settings.dailyNotesDir = "/";
  settings.notesRootDir = "NotCreated";
  lookups.length = 0;
  assert.deepEqual((await service.loadEntries()).map(e => e.path), [outside.path]);
  assert.ok(!lookups.includes("/") && !lookups.includes(""));
});

test("renderDailyMemoMarkdown preserves sourceUrl & siteName as link type and round-trips cleanly", () => {
  const md = mod.renderDailyMemoMarkdown({
    title: "obsidian.md",
    body: "https://obsidian.md/plugins",
    tags: ["待整理"],
    created: new Date(2026, 11, 6, 5, 10, 0),
    sourceUrl: "https://obsidian.md/plugins",
    siteName: "obsidian.md",
  });
  const parsed = mod.parseMarkdownEntry(
    "Youjula Workbench/日常/2026-12/2026-12-06 0510 obsidian.md.md",
    md,
    Date.now(),
    "daily",
  );
  assert.equal(parsed.kind, "link");
  assert.equal(parsed.status, "待整理");
  assert.equal(parsed.sourceUrl, "https://obsidian.md/plugins");
  assert.equal(parsed.siteName, "obsidian.md");
});

test("parseMarkdownEntry restricts imagePaths to image extensions and strips non-image attachment markers safely", () => {
  const raw = [
    "---",
    'youjula_kind: "document"',
    'title: "sample.pdf"',
    'status: "待整理"',
    "---",
    "",
    "# sample.pdf",
    "",
    "![附件](../attachments/sample.pdf)",
    "![音频](../attachments/tone.wav)",
    "![封面](../../attachments/demo.ico)",
    "![[sub/diagram.avif]]",
    "![diagram](docs/spec.pdf)",
    "",
    "正文保留段落",
    "",
  ].join("\n");

  const entry = mod.parseMarkdownEntry(
    "Youjula Workbench/画板/示例/sample.pdf.md",
    raw,
    0,
    "board",
  );

  assert.deepEqual(entry.imagePaths, [
    "sub/diagram.avif",
    "Youjula Workbench/attachments/demo.ico",
  ]);
  assert.equal(entry.bodyMarkdown.includes("sample.pdf"), false);
  assert.equal(entry.bodyMarkdown.includes("tone.wav"), false);
  assert.match(entry.bodyMarkdown, /!\[diagram\]\(docs\/spec\.pdf\)/);
  assert.match(entry.bodyMarkdown, /正文保留段落/);
});

test("parseMarkdownEntry preserves titled attachment images and strips optional title quotes cleanly", () => {
  const raw = [
    "---",
    'youjula_kind: "note"',
    'title: "Titled Images"',
    "---",
    "",
    '![titled](attachments/img2.png "hover title")',
    "![single](attachments/img3.webp 'single title')",
    '![angled](<attachments/my img.png> "spaced title")',
    '![query](attachments/img4.jpg?w=200#center "query title")',
    '![ext](https://example.com/a.png "ext")',
    '![doc](attachments/spec.pdf "doc")',
    "",
    "保留文本",
  ].join("\n");

  const entry = mod.parseMarkdownEntry("notes/entry.md", raw, 0, "board");

  assert.deepEqual(entry.imagePaths, [
    "notes/attachments/img2.png",
    "notes/attachments/img3.webp",
    "notes/attachments/my img.png",
    "notes/attachments/img4.jpg",
  ]);
  assert.match(entry.bodyMarkdown, /!\[ext\]\(https:\/\/example\.com\/a\.png "ext"\)/);
  assert.equal(entry.bodyMarkdown.includes("img2.png"), false);
  assert.equal(entry.bodyMarkdown.includes("spec.pdf"), false);
  assert.match(entry.bodyMarkdown, /保留文本/);
});

test("parseMarkdownEntry handles parentheses inside image filenames, angle-bracket targets, and titles", () => {
  const raw = [
    "---",
    'youjula_kind: "note"',
    'title: "Paren Images"',
    "---",
    "",
    '![pt](attachments/pt.png "hover (v2)")',
    "![pf](attachments/photo_(1).png)",
    '![pft](attachments/photo_(2).png "title")',
    '![ang](<attachments/a (1).png> "title (x)")',
    '![doc](attachments/spec(1).pdf "pdf")',
    "![parenTitle](attachments/pt_paren.png (hover (v3)))",
    '![extParen](https://example.com/pic_(1).png "remote (v1)")',
    '![escaped](attachments/esc.png "say \\"hi\\" (v2)")',
    "",
    "保留正文",
  ].join("\n");

  const entry = mod.parseMarkdownEntry("notes/entry.md", raw, 0, "board");

  assert.deepEqual(entry.imagePaths, [
    "notes/attachments/pt.png",
    "notes/attachments/photo_(1).png",
    "notes/attachments/photo_(2).png",
    "notes/attachments/a (1).png",
    "notes/attachments/pt_paren.png",
    "notes/attachments/esc.png",
  ]);
  assert.equal(
    entry.bodyMarkdown,
    '![extParen](https://example.com/pic_(1).png "remote (v1)")\n\n保留正文',
  );

  const onlyLocal = mod.parseMarkdownEntry(
    "notes/entry.md",
    [
      '![pt](attachments/pt.png "hover (v2)")',
      "![pf](attachments/photo_(1).png)",
      '![ang](<attachments/a (1).png> "title (x)")',
      '![doc](attachments/spec(1).pdf "pdf")',
    ].join("\n"),
    0,
    "board",
  );
  assert.deepEqual(onlyLocal.imagePaths, [
    "notes/attachments/pt.png",
    "notes/attachments/photo_(1).png",
    "notes/attachments/a (1).png",
  ]);
  assert.equal(onlyLocal.bodyMarkdown, "");
});

test("parseMarkdownEntry ignores escaped or unclosed image syntax without swallowing subsequent valid images", () => {
  const raw = [
    "---",
    'youjula_kind: "note"',
    'title: "Edge Scanner"',
    "---",
    "",
    '![broken](attachments/broken.png "unclosed ![nested](attachments/ok1.png)',
    "\\![escaped](attachments/skip.png)",
    "![spaced](attachments/my photo (1).png)",
    "![multiA](attachments/a(1).png) 与 ![multiB](attachments/b_(2).png 't (2)')",
  ].join("\n");

  const entry = mod.parseMarkdownEntry("notes/edge.md", raw, 0, "board");

  assert.deepEqual(entry.imagePaths, [
    "notes/attachments/ok1.png",
    "notes/attachments/my photo (1).png",
    "notes/attachments/a(1).png",
    "notes/attachments/b_(2).png",
  ]);
  assert.match(entry.bodyMarkdown, /!\[broken\]\(attachments\/broken\.png "unclosed/);
  assert.match(entry.bodyMarkdown, /\\!\[escaped\]\(attachments\/skip\.png\)/);
  assert.match(entry.bodyMarkdown, /与/);
});

test("parseMarkdownEntry handles adversarial repeated unclosed image tokens in linear O(N) time without breaking valid images", () => {
  for (const [label, payload] of [
    ["bang-bracket", "![".repeat(30000)],
    ["open-paren", "![a](".repeat(30000)],
    ["paren-title", "![a](x (".repeat(30000)],
  ]) {
    const t0 = performance.now();
    const res = mod.parseMarkdownEntry("notes/stress.md", payload, 0, "board");
    const elapsedMs = performance.now() - t0;
    assert.deepEqual(res.imagePaths, []);
    assert.ok(
      elapsedMs < 200,
      `Expected O(N) < 200ms for ${label}, got ${elapsedMs.toFixed(1)}ms`,
    );
  }

  const nestedSameLine = mod.parseMarkdownEntry(
    "notes/nested.md",
    [
      "![ ![ok](attachments/a.png)",
      "![a]((![b](attachments/c.png)",
      '![quoted](attachments/q.png "hello (")',
    ].join("\n"),
    0,
    "board",
  );
  assert.deepEqual(nestedSameLine.imagePaths, [
    "notes/attachments/a.png",
    "notes/attachments/c.png",
    "notes/attachments/q.png",
  ]);
});

test("placeEntryOnBoard restores compact document size (340x100) for PDF and micro-preview size (340x224) for CSV", async () => {
  const { TimelineService } = serviceMod;
  const executed = [];
  const snap = {
    boards: [{ id: "b1", title: "主画板", revision: 1 }],
    sources: [
      { id: "src-pdf", kind: "document", revision: 1, versionId: "v-pdf" },
      { id: "src-csv", kind: "document", revision: 1, versionId: "v-csv" },
    ],
    versions: [
      {
        id: "v-pdf",
        sourceId: "src-pdf",
        title: "sample.pdf",
        text: "",
        attachmentId: "att-pdf",
        file: { schemaVersion: 1, name: "sample.pdf", mime: "application/pdf", size: 1024 },
      },
      {
        id: "v-csv",
        sourceId: "src-csv",
        title: "metrics.csv",
        text: "",
        attachmentId: "att-csv",
        file: { schemaVersion: 1, name: "metrics.csv", mime: "text/csv", size: 256 },
      },
    ],
    placements: [],
    relations: [],
    views: [],
  };
  const service = new TimelineService({
    app: {
      vault: {
        getFolderByPath: () => null,
        getAbstractFileByPath: () => null,
        cachedRead: async () => "",
        read: async () => "",
        getResourcePath: (f) => f.path,
      },
      metadataCache: { getFirstLinkpathDest: () => null },
      workspace: { getLeaf: () => ({ openFile: async () => {} }) },
    },
    store: {
      ensureLoaded: async () => {},
      hasBoards: () => true,
      snapshot: () => snap,
      execute: async (cmd) => {
        executed.push(cmd);
        return { status: "committed", revisions: { "board:b1": 2 } };
      },
      ensureSourceNote: async () => null,
      isLiveFrameSource: () => false,
    },
    getSettings: () => ({
      notesRootDir: "Youjula Workbench/画板",
      dailyNotesDir: "Youjula Workbench/日常",
    }),
    onActivateWorkbench: async () => {},
    onRefreshWorkbench: async () => {},
  });

  const baseEntry = {
    id: "e1",
    path: "Youjula Workbench/画板/主画板/sample.pdf.md",
    origin: "board",
    kind: "document",
    title: "sample.pdf",
    rawBody: "",
    bodyMarkdown: "",
    createdAt: "2026-12-06 10:00",
    updatedAt: "2026-12-06 10:00",
    timestampMs: 1000,
    dateKey: "2026-12-06",
    timeText: "10:00",
    period: "morning",
    status: "整理中",
    pinned: false,
    tags: [],
    imagePaths: [],
  };

  await service.placeEntryOnBoard({ ...baseEntry, sourceId: "src-pdf" }, "b1", 100, 120);
  await service.placeEntryOnBoard({ ...baseEntry, sourceId: "src-csv", title: "metrics.csv" }, "b1", 500, 120);

  assert.equal(executed.length, 2);
  const pdfPlaced = executed[0].action.placements[0];
  const csvPlaced = executed[1].action.placements[0];
  assert.deepEqual({ w: pdfPlaced.w, h: pdfPlaced.h }, { w: 340, h: 100 });
  assert.deepEqual({ w: csvPlaced.w, h: csvPlaced.h }, { w: 340, h: 224 });
});

test("parseMarkdownEntry processes thousands of unclosed quotes in linear time", () => {
  const raw = `---\nstatus: "待整理"\n---\n${`' "`.repeat(2500)}\n![ok](attachments/pic.png)`;
  const t0 = performance.now();
  const parsed = mod.parseMarkdownEntry("Daily/adv.md", raw, 1000, "daily");
  const elapsed = performance.now() - t0;
  assert.deepEqual(parsed.imagePaths, ["Daily/attachments/pic.png"]);
  assert.ok(elapsed < 60, `Expected <60ms linear quote scan, got ${elapsed.toFixed(1)}ms`);
});

test("splitMarkdownTableSegments renders GFM tables via canonical markdownToRichHtml while preserving wiki-link text, code fences, blockquotes, and escaping XSS", () => {
  const plain = "普通记录 [[WELCOME]] 和 | 非表格竖线";
  assert.deepEqual(tableMod.splitMarkdownTableSegments(plain), [
    { kind: "text", markdown: plain },
  ]);

  const md = [
    "前言 [[目标页|别名]]",
    "",
    "| 项目 | 数值 |",
    "| :--- | ---: |",
    "| <script>alert(1)</script> | 42 |",
    "| [点我](javascript:alert(1)) | 7 |",
    "",
    "```md",
    "| fenced | not-table |",
    "| --- | --- |",
    "```",
    "",
    "> | 引用表 | 值 |",
    "> | --- | --- |",
    "> | 行 | 1 |",
    "",
    "结尾 [[NEXT]]",
  ].join("\n");

  const segs = tableMod.splitMarkdownTableSegments(md);
  assert.equal(segs.length, 5);
  assert.equal(segs[0].kind, "text");
  assert.match(segs[0].markdown, /\[\[目标页\|别名\]\]/);
  assert.equal(segs[1].kind, "table");
  assert.match(segs[1].html, /class="yj-note-table-wrap"/);
  assert.match(segs[1].html, /class="yj-note-table"/);
  assert.match(segs[1].html, /class="yj-ta-right"/);
  assert.equal(segs[1].html.includes("<script>"), false);
  assert.match(segs[1].html, /&lt;script&gt;/);
  assert.equal(/<a\b/i.test(segs[1].html), false);
  assert.equal(/href\s*=\s*["']?\s*javascript:/i.test(segs[1].html), false);
  assert.equal(segs[2].kind, "text");
  assert.match(segs[2].markdown, /\| fenced \| not-table \|/);
  assert.equal(segs[3].kind, "blockquote");
  assert.equal(segs[4].kind, "text");
  assert.match(segs[4].markdown, /\[\[NEXT\]\]/);
  assert.match(tableMod.splitMarkdownTableSegments(segs[3].markdown)[0].html, /class="yj-note-table"/);
});
