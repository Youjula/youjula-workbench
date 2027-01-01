import assert from "node:assert/strict";
import http from "node:http";
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as esbuild from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");

let tempDir;
let mod;
let panelMod;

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
  tempDir = await mkdtemp(join(tmpdir(), "youjula-ai-console-test-"));
  const out = join(tempDir, "bundle.mjs");
  await esbuild.build({
    stdin: {
      contents: `
        export * from ${JSON.stringify(resolve(root, "src/shared/index.ts"))};
        export * from ${JSON.stringify(resolve(root, "src/modules/console/model.ts"))};
      `,
      resolveDir: root,
      loader: "ts",
    },
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    outfile: out,
  });
  mod = await import(pathToFileURL(out).href);

  const panelOut = join(tempDir, "panel-utils.mjs");
  await esbuild.build({
    entryPoints: [resolve(root, "src/modules/console/console-panel-utils.ts")],
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    outfile: panelOut,
  });
  panelMod = await import(pathToFileURL(panelOut).href);
});

after(async () => {
  if (tempDir) {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("parseAnswerSegments produces structured segments with exact UTF-16 anchor slices", () => {
  const text = [
    "01 最小闭环：只把画布选中的卡片传入上下文，并在发送前展示范围预览。",
    "",
    "02 隐私边界：不遍历 Obsidian 整个 Vault，也不静默铺卡。",
    "",
    "03 摘录回流：手动摘录生成单张 AI 引用卡，并支持撤销。",
  ].join("\n");

  const segs = mod.parseAnswerSegments(text);
  assert.equal(segs.length, 3);
  assert.equal(segs[0].label, "01 最小闭环");
  assert.equal(segs[1].label, "02 隐私边界");
  assert.equal(segs[2].label, "03 摘录回流");

  for (const s of segs) {
    assert.ok(s.start >= 0 && s.end > s.start && s.end <= text.length);
    const sliced = text.slice(s.start, s.end);
    assert.ok(sliced.includes(s.text), `Slice mismatch for ${s.label}`);
  }
});

test("buildAiScopeSnapshot enforces maxContextChars strictly without leaking extra cards", () => {
  const base = mod.normalizeSettings({ ai: { maxContextChars: 6000 } }).ai;
  const scope = mod.buildAiScopeSnapshot(
    "board-1",
    [
      { placementId: "p1", sourceId: "s1", kind: "note", title: "卡片 A", text: "A".repeat(3500) },
      { placementId: "p2", sourceId: "s2", kind: "note", title: "卡片 B", text: "B".repeat(3500) },
      { placementId: "p3", sourceId: "s3", kind: "note", title: "卡片 C", text: "C".repeat(500) },
    ],
    base,
  );
  assert.deepEqual(scope.includedIds, ["p1"]);
  assert.equal(scope.truncatedCount, 2);
  assert.ok(scope.totalChars <= 6000);
});

test("DiscussionStore uses the host config directory unless explicitly overridden", () => {
  const port = { ...createDiskPort(join(tempDir, "vault-disc-config")), configDir: "meta/.custom" };
  assert.equal(new mod.DiscussionStore(port).getDirectoryPath(), "meta/.custom/plugins/youjula-workbench/discussions/");
  assert.equal(new mod.DiscussionStore(port, "custom/discussions").getDirectoryPath(), "custom/discussions/");
  delete port.configDir;
  assert.equal(new mod.DiscussionStore(port).getDirectoryPath(), ".obsidian/plugins/youjula-workbench/discussions/");
});

test("DiscussionStore isolates threads per board and rotates threadId on clearBoard", async () => {
  const vaultRoot = join(tempDir, "vault-disc");
  const store = new mod.DiscussionStore(createDiskPort(vaultRoot));

  const a1 = await store.loadBoard("board-alpha");
  a1.stagedPlacementIds = ["p-a"];
  a1.messages.push({
    id: "msg-1",
    role: "user",
    text: "Alpha question",
    createdAt: new Date().toISOString(),
  });
  await store.saveBoard(a1);

  const b1 = await store.loadBoard("board-beta");
  assert.equal(b1.messages.length, 0);

  const reloadedA = await store.loadBoard("board-alpha");
  assert.deepEqual(reloadedA.stagedPlacementIds, ["p-a"]);
  assert.equal(reloadedA.messages.length, 1);

  const clearedA = await store.clearBoard("board-alpha", reloadedA.stagedPlacementIds);
  assert.notEqual(clearedA.threadId, a1.threadId);
  assert.equal(clearedA.messages.length, 0);
  assert.deepEqual(clearedA.stagedPlacementIds, ["p-a"]);
});

test("AiProviderService connects to Hermes Gateway, honors R15 header, supports AbortController cancel, and reports unreachable ports honestly", async () => {
  const captured = [];
  let holdTimer = null;

  const server = http.createServer((req, res) => {
    if (req.url === "/health" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.url === "/v1/chat/completions" && req.method === "POST") {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8");
        const body = JSON.parse(raw);
        captured.push({ headers: req.headers, body });

        const lastUser = body.messages.at(-1)?.content ?? "";
        if (lastUser.includes("SLOW_ABORT_CASE")) {
          holdTimer = setTimeout(() => {
            if (!res.destroyed) {
              res.writeHead(200, { "Content-Type": "application/json" });
              res.end(JSON.stringify({ choices: [{ message: { content: "late" } }] }));
            }
          }, 5000);
          return;
        }

        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            model: "hermes-local",
            choices: [
              {
                message: {
                  content: "01 验证通过：Hermes Gateway 已收到受控上下文。\n\n02 边界确认：仅包含已选卡片。",
                },
              },
            ],
          }),
        );
      });
      return;
    }
    res.writeHead(404);
    res.end("not found");
  });

  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;

  try {
    const settings = mod.normalizeSettings({
      ai: {
        provider: "hermes-gateway",
        hermesGatewayUrl: `http://127.0.0.1:${port}/v1/chat/completions`,
        hermesGatewayToken: "secret_token_9876",
        reuseHermesPersona: true,
      },
    }).ai;

    const svc = new mod.AiProviderService();
    const probe = await svc.testConnection(settings);
    assert.equal(probe.ok, true);
    assert.match(probe.detail, /已连通 Hermes Gateway/);

    const scope = mod.buildAiScopeSnapshot(
      "board-1",
      [{ placementId: "p1", sourceId: "s1", kind: "note", title: "测试卡片", text: "卡片正文内容" }],
      settings,
    );
    const chatRes = await svc.sendChat({
      question: "总结这张卡片",
      scope,
      history: [],
      settings,
    });
    assert.equal(chatRes.model, "hermes-local");
    assert.match(chatRes.text, /Hermes Gateway 已收到受控上下文/);
    assert.equal(captured[0].headers.authorization, "Bearer secret_token_9876");
    assert.equal(captured[0].headers["x-youjula-reuse-persona"], "1");

    // AbortController cancels in-flight socket cleanly
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 80);
    await assert.rejects(
      () =>
        svc.sendChat({
          question: "SLOW_ABORT_CASE",
          scope,
          history: [],
          settings,
          signal: ac.signal,
        }),
      (err) => err?.name === "AbortError",
    );

    // Closed port reports honest unreachable failure without throwing
    const badSettings = {
      ...settings,
      hermesGatewayUrl: "http://127.0.0.1:1/v1/chat/completions",
    };
    const badProbe = await svc.testConnection(badSettings);
    assert.equal(badProbe.ok, false);
    assert.match(badProbe.detail, /连接不可达/);
    assert.ok(!badProbe.detail.includes("secret_token_9876"));

    // OpenAI missing key guard
    const oaiProbe = await svc.testConnection({
      ...settings,
      provider: "openai-compatible",
      openaiApiKey: "",
    });
    assert.equal(oaiProbe.ok, false);
    assert.match(oaiProbe.detail, /API Key/);
  } finally {
    if (holdTimer) clearTimeout(holdTimer);
    await new Promise((r) => server.close(r));
  }
});

test("console-c4-model projects attachment inventory, disambiguates duplicate citations, filters sources, and computes non-overlapping batch placements", () => {
  assert.equal(mod.formatByteSize(512), "512 B");
  assert.equal(mod.formatByteSize(1536), "1.5 KB");
  assert.equal(mod.formatByteSize(256424), "250 KB");
  assert.equal(mod.formatByteSize(2 * 1024 * 1024), "2.0 MB");

  const snapshot = {
    boards: [
      { id: "b1", title: "主画板", revision: 1 },
      { id: "b2", title: "参考板", revision: 1 },
    ],
    sources: [
      { id: "s1", kind: "link", revision: 2, versionId: "v1" },
      { id: "s2", kind: "citation", revision: 1, versionId: "v2" },
      { id: "s3", kind: "citation", revision: 1, versionId: "v3" },
      { id: "s4", kind: "image", revision: 1, versionId: "v4" },
      { id: "s5", kind: "checklist", revision: 1, versionId: "s5-v1" },
    ],
    versions: [
      {
        id: "v1",
        sourceId: "s1",
        title: "Obsidian API",
        text: "",
        link: {
          schemaVersion: 2,
          originalUrl: "https://github.com/obsidianmd/obsidian-api",
          title: "Obsidian API",
          siteName: "GitHub",
          description: "",
          status: "ready",
          imageIds: ["att1"],
        },
      },
      {
        id: "v2",
        sourceId: "s2",
        title: "AI 摘录 · 宿主架构一致",
        text: "01 第一段完全不同的摘录摘要",
      },
      {
        id: "v3",
        sourceId: "s3",
        title: "AI 摘录 · 宿主架构一致",
        text: "02 第二段区分用的摘录内容",
      },
      {
        id: "v4",
        sourceId: "s4",
        title: "gallery-1.png",
        text: "",
        attachmentId: "att2",
      },
      {
        id: "s5-v1",
        sourceId: "s5",
        title: "阶段待办清单",
        text: "- [x] 完成检查\n- [ ] 待补验收\n",
      },
    ],
    placements: [
      { id: "p1", boardId: "b1", sourceId: "s1", x: 100, y: 120, w: 320, h: 240 },
      { id: "p2", boardId: "b2", sourceId: "s4", x: 50, y: 50, w: 300, h: 200 },
    ],
    relations: [],
    views: [],
  };

  const assets = mod.buildAssetInventoryRows(
    [
      { id: "att1", name: "obsidian-api.png", size: 58653 },
      { id: "att2", name: "gallery-1.png", size: 254942 },
      { id: "att3", name: "orphan.pdf", size: 4096 },
    ],
    snapshot,
    "b1",
  );
  assert.equal(assets[0].activePlacementId, "p1");
  assert.equal(assets[0].totalRefs, 1);
  assert.equal(assets[0].isImage, true);
  assert.equal(assets[1].activePlacementId, null);
  assert.equal(assets[1].standaloneSourceId, "s4");
  assert.equal(assets[2].totalRefs, 0);
  assert.equal(assets[2].isImage, false);

  const boards = mod.buildBoardSummaryRows(snapshot, "b1");
  assert.equal(boards[0].cardCount, 1);
  assert.equal(boards[0].linkCount, 1);
  assert.equal(boards[0].isActive, true);

  const sources = mod.buildSharedSourceRows(snapshot, "b1");
  assert.notEqual(sources[1].meta, sources[2].meta);
  assert.equal(sources.find((s) => s.id === "s5")?.meta, "已完成 1/2 项");
  assert.equal(mod.filterSharedSourceRows(sources, "note", "阶段待办").length, 1);
  assert.equal(mod.filterSharedSourceRows(sources, "citation", "第二段").length, 1);
  assert.equal(mod.filterSharedSourceRows(sources, "media", "").length, 1);

  const batch = mod.computeBatchPlacements(
    "b1",
    [
      { id: "s2", kind: "citation" },
      { id: "s3", kind: "citation" },
      { id: "s4", kind: "image" },
      { id: "s5", kind: "checklist" },
    ],
    snapshot.placements,
  );
  assert.equal(batch.length, 4);
  const checklistBatch = batch.find((p) => p.sourceId === "s5");
  assert.deepEqual({ w: checklistBatch?.w, h: checklistBatch?.h }, { w: 300, h: 168 });
  for (let i = 0; i < batch.length; i++) {
    assert.ok(batch[i].x >= 100 + 320 + 28, "Batch placements must sit clear of existing board cards");
    for (let j = i + 1; j < batch.length; j++) {
      const a = batch[i];
      const b = batch[j];
      const sep = a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y;
      assert.equal(sep, true, "Batch placements must not overlap each other");
    }
  }

  const subSnap = {
    boards: [
      { id: "r1", title: "主画板", revision: 2 },
      { id: "sb1", title: "分镜板", revision: 1, parentBoardId: "r1", coverAttachmentId: "att-cover" },
      { id: "sb-orphan", title: "隐藏子板", revision: 0, parentBoardId: "r1" },
      { id: "r2", title: "次画板", revision: 0 },
    ],
    sources: [{ id: "src-1", kind: "note", revision: 1, versionId: "ver-1" }],
    versions: [{ id: "ver-1", sourceId: "src-1", title: "分镜草稿", text: "正文" }],
    placements: [
      { id: "pl-port", boardId: "r1", sourceId: "", subBoardId: "sb1", x: 100, y: 100, w: 204, h: 128 },
      { id: "pl-in", boardId: "sb1", sourceId: "src-1", x: 120, y: 120, w: 240, h: 160 },
    ],
    relations: [],
    views: [],
  };
  const coverAssets = mod.buildAssetInventoryRows(
    [{ id: "att-cover", name: "cover.webp", size: 8192 }],
    subSnap,
    "r1",
  );
  assert.equal(coverAssets[0].totalRefs, 1);
  assert.equal(coverAssets[0].activePlacementId, "pl-port");
  assert.deepEqual(coverAssets[0].linkedTitles, ["子画板封面 · 分镜板"]);

  const treeBoards = mod.buildBoardSummaryRows(subSnap, "r1");
  assert.deepEqual(
    treeBoards.map((b) => [b.id, b.depth, b.cardCount, b.subBoardCount, b.hasPortal]),
    [
      ["r1", 0, 0, 1, true],
      ["sb1", 1, 1, 0, true],
      ["sb-orphan", 1, 0, 0, false],
      ["r2", 0, 0, 0, true],
    ],
  );

  const visibleWithoutTrashed = mod.buildBoardSummaryRows(subSnap, "r1", [
    {
      boardId: "r1",
      placement: { id: "pl-del", boardId: "r1", sourceId: "", subBoardId: "sb-orphan" },
    },
  ]);
  assert.deepEqual(
    visibleWithoutTrashed.map((b) => b.id),
    ["r1", "sb1", "r2"],
  );
});

test("ai-presets, loopback keyless fetchModels, SSE UTF-8 streaming and JSON fallback", async () => {
  assert.equal(mod.DEFAULT_AI_SETTINGS.hermesCliPath, "hermes");
  assert.equal(mod.isLoopbackUrl("http://127.0.0.1:11434/v1"), true);
  assert.equal(mod.isLoopbackUrl("http://localhost:1234/v1"), true);
  assert.equal(mod.isLoopbackUrl("https://api.deepseek.com/v1"), false);
  assert.equal(mod.isLoopbackUrl("file://localhost/etc/passwd"), false);
  assert.equal(mod.detectOpenAiPresetId("https://api.deepseek.com/v1"), "deepseek");
  assert.equal(mod.detectOpenAiPresetId("http://127.0.0.1:11434/v1"), "ollama");
  assert.equal(mod.detectOpenAiPresetId("http://127.0.0.1:1234/v1"), "lmstudio");
  assert.equal(mod.safeHostLabel("not-a-valid-url", "fallback-host"), "fallback-host");
  assert.equal(mod.safeHostLabel("http://127.0.0.1:8405/v1/chat/completions"), "127.0.0.1:8405");
  assert.deepEqual(
    mod.parseModelListResponse(JSON.stringify({ models: [{ name: "qwen2.5:14b" }, { model: "llama3.2" }] })),
    ["qwen2.5:14b", "llama3.2"],
  );

  const authHeadersSeen = [];
  const server = http.createServer((req, res) => {
    if (req.url === "/v1/models" && req.method === "GET") {
      authHeadersSeen.push(req.headers.authorization ?? null);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "qwen-plus" }, { id: "deepseek-chat" }] }));
      return;
    }
    if (req.url === "/v1/chat/completions" && req.method === "POST") {
      authHeadersSeen.push(req.headers.authorization ?? null);
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        assert.equal(body.stream, true);
        if (String(body.messages.at(-1)?.content).includes("JSON_FALLBACK")) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ model: "json-fb", choices: [{ message: { content: "回退 JSON 回复" } }] }));
          return;
        }
        res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8" });
        const frame1 = Buffer.from('data: {"model":"sse-m1","choices":[{"delta":{"content":"流式"}}]}\n\n', "utf8");
        const multiByte = Buffer.from("中文分段", "utf8");
        const splitAt = 4; // Deliberately split inside UTF-8 multi-byte sequence!
        const frame2Head = Buffer.concat([
          Buffer.from('data: {"choices":[{"delta":{"content":"', "utf8"),
          multiByte.subarray(0, splitAt),
        ]);
        const frame2Tail = Buffer.concat([
          multiByte.subarray(splitAt),
          Buffer.from('"}}]}\n\ndata: [DONE]\n\n', "utf8"),
        ]);
        res.write(frame1);
        res.write(frame2Head);
        setTimeout(() => {
          res.write(frame2Tail);
          res.end();
        }, 20);
      });
      return;
    }
    res.writeHead(404);
    res.end("not found");
  });

  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;

  try {
    const loopbackSettings = mod.normalizeSettings({
      ai: {
        provider: "openai-compatible",
        openaiBaseUrl: `http://127.0.0.1:${port}/v1`,
        openaiApiKey: "",
        openaiModel: "local-test",
      },
    }).ai;

    const svc = new mod.AiProviderService();
    const probe = await svc.testConnection(loopbackSettings);
    assert.equal(probe.ok, true);
    const modelsRes = await svc.fetchModels(loopbackSettings);
    assert.equal(modelsRes.ok, true);
    assert.deepEqual(modelsRes.models, ["qwen-plus", "deepseek-chat"]);

    const deltas = [];
    const scope = mod.buildAiScopeSnapshot("board-1", [], loopbackSettings);
    const sseResult = await svc.sendChat({
      question: "请流式输出",
      scope,
      history: [],
      settings: loopbackSettings,
      onDelta: (_d, full) => deltas.push(full),
    });
    assert.equal(sseResult.model, "sse-m1");
    assert.equal(sseResult.text, "流式中文分段");
    assert.ok(deltas.length >= 2);
    assert.equal(deltas.at(-1), "流式中文分段");

    const fbResult = await svc.sendChat({
      question: "JSON_FALLBACK",
      scope,
      history: [],
      settings: loopbackSettings,
    });
    assert.equal(fbResult.text, "回退 JSON 回复");
    assert.ok(authHeadersSeen.every((h) => h === null), "Loopback keyless mode must omit Authorization header");
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test("DiscussionStore migrates v1 losslessly to v2 threads and isolates per-thread staged cards", async () => {
  const vaultRoot = join(tempDir, "vault-disc-v2");
  const disk = createDiskPort(vaultRoot);
  const store = new mod.DiscussionStore(disk);
  const v1Path = store.getPathForBoard("board-legacy");
  await disk.writeText(
    v1Path,
    JSON.stringify({
      schemaVersion: 1,
      boardId: "board-legacy",
      threadId: "thread-v1-orig",
      stagedPlacementIds: ["p1", "p2"],
      messages: [
        { id: "m1", role: "user", text: "第一条历史提问关于架构边界", createdAt: "2026-11-29T10:00:00Z" },
      ],
      updatedAt: "2026-11-29T10:05:00Z",
    }),
  );

  const migrated = await store.loadBoard("board-legacy");
  assert.equal(migrated.schemaVersion, 2);
  assert.equal(migrated.activeThreadId, "thread-v1-orig");
  assert.equal(migrated.threads.length, 1);
  assert.deepEqual(migrated.stagedPlacementIds, ["p1", "p2"]);
  assert.equal(migrated.messages.length, 1);

  const created = await store.createThread("board-legacy", ["p1", "p2"], "新分支讨论");
  assert.equal(created.threads.length, 2);
  assert.deepEqual(created.stagedPlacementIds, ["p1", "p2"]);
  assert.equal(created.messages.length, 0);

  // Edit staged cards in thread 2 independently of thread 1
  created.stagedPlacementIds = ["p3"];
  await store.saveBoard(created);

  const switchedBack = await store.switchThread("board-legacy", "thread-v1-orig");
  assert.deepEqual(switchedBack.stagedPlacementIds, ["p1", "p2"]);
  assert.equal(switchedBack.messages.length, 1);

  const renamed = await store.renameThread("board-legacy", "thread-v1-orig", "重构核对");
  assert.equal(renamed.threads.find((t) => t.id === "thread-v1-orig")?.title, "重构核对");

  // Overlapping serialized mutations preserve both updates without lost-write race
  const [raceRename, raceCreate, raceAppend] = await Promise.all([
    store.renameThread("board-legacy", "thread-v1-orig", "并发改名"),
    store.createThread("board-legacy", ["p1"], "并发新建"),
    store.appendMessage("board-legacy", "thread-v1-orig", {
      id: "msg-race",
      role: "assistant",
      text: "并发追加答复",
      createdAt: "2026-11-29T10:10:00Z",
    }),
  ]);
  assert.ok(raceRename && raceCreate && raceAppend);
  const afterRace = await store.loadBoard("board-legacy");
  assert.equal(afterRace.threads.find((t) => t.id === "thread-v1-orig")?.title, "并发改名");
  assert.equal(
    afterRace.threads.find((t) => t.id === "thread-v1-orig")?.messages.some((m) => m.id === "msg-race"),
    true,
  );
  assert.equal(afterRace.threads.length, 3);

  const afterDel1 = await store.deleteThread("board-legacy", created.activeThreadId);
  assert.equal(afterDel1.threads.length, 2);
  await store.deleteThread("board-legacy", afterDel1.threads[0].id);
  const afterDelLast = await store.deleteThread("board-legacy", "thread-v1-orig");
  assert.equal(afterDelLast.threads.length, 1);
  assert.equal(afterDelLast.messages.length, 0);

  const cli = mod.createDesktopCliRunner();
  await assert.rejects(() =>
    cli({ commandPath: "hermes;whoami", args: ["--version"], timeoutMs: 1000 }),
  );
  await assert.rejects(() =>
    cli({ commandPath: "C:\\a&b\\hermes.cmd", args: ["--version"], timeoutMs: 1000 }),
  );
});

test("console-export avoids leaking unselected middle segments and places split cards without overlap", () => {
  const raw = [
    "01 第一段：保留结论。",
    "",
    "02 第二段：不应该被带入。",
    "",
    "03 第三段：结尾建议。",
  ].join("\n");
  const segs = mod.parseAnswerSegments(raw);
  assert.equal(segs.length, 3);
  const nonContiguous = [segs[0], segs[2]];

  const merged = mod.buildMergedNoteCard(nonContiguous, ["源卡A"], "OpenAI 兼容");
  assert.ok(merged.text.includes("保留结论"));
  assert.ok(merged.text.includes("结尾建议"));
  assert.equal(merged.text.includes("不应该被带入"), false);
  assert.ok(merged.text.includes("来源卡片：[[源卡A]]"));

  const split = mod.buildSplitNoteCards(nonContiguous, ["源卡A", "源卡B"], "OpenAI 兼容");
  assert.equal(split.length, 2);
  assert.equal(split[0].text.includes("不应该被带入"), false);
  assert.ok(split[1].text.includes("来源卡片：[[源卡A]] [[源卡B]]"));

  const citation = mod.buildCitationExcerpt(nonContiguous, raw, ["源卡A"], "OpenAI 兼容");
  assert.equal(citation.citationText.includes("不应该被带入"), false);

  const placements = mod.computeMultiCardPlacements(
    "b1",
    ["s1", "s2", "s3"],
    [{ id: "anchor-1", boardId: "b1", sourceId: "sa", x: 100, y: 100, w: 320, h: 220 }],
    ["anchor-1"],
  );
  assert.equal(placements.length, 3);
  for (let i = 0; i < placements.length; i++) {
    for (let j = i + 1; j < placements.length; j++) {
      const a = placements[i];
      const b = placements[j];
      const sep = a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y;
      assert.equal(sep, true);
    }
  }
});

test("Hermes Gateway v0.23 auth probe, model omission on default, and Hermes CLI quiet oneshot flags", async () => {
  assert.equal(
    mod.DEFAULT_AI_SETTINGS.hermesGatewayUrl,
    "http://127.0.0.1:8642/v1/chat/completions",
  );

  const chatBodies = [];
  const server = http.createServer((req, res) => {
    if (req.url === "/health" && req.method === "GET") {
      // Real Hermes Gateway /health is unauthenticated even when API_SERVER_KEY is set.
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "ok", platform: "hermes-agent", version: "0.23.4" }));
      return;
    }
    if (req.headers.authorization !== "Bearer gw_secret_123") {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Invalid gateway API key" } }));
      return;
    }
    if (req.url === "/v1/models" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ object: "list", data: [{ id: "hermes-agent" }] }));
      return;
    }
    if (req.url === "/v1/chat/completions" && req.method === "POST") {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        chatBodies.push(body);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            model: body.model ?? "hermes-agent",
            choices: [{ message: { content: "网关回复已收到" } }],
          }),
        );
      });
      return;
    }
    res.writeHead(404);
    res.end("not found");
  });

  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;

  try {
    const cliCalls = [];
    const svc = new mod.AiProviderService({
      cliRunner: async (req) => {
        cliCalls.push(req);
        return { exitCode: 0, stdout: "CLI 安静单轮回复", stderr: "" };
      },
    });

    const unauthSettings = mod.normalizeSettings({
      ai: {
        provider: "hermes-gateway",
        hermesGatewayUrl: `http://127.0.0.1:${port}/v1/chat/completions`,
        hermesGatewayToken: "",
        hermesGatewayModel: "",
      },
    }).ai;

    const unauthProbe = await svc.testConnection(unauthSettings);
    assert.equal(unauthProbe.ok, false);
    assert.match(unauthProbe.detail, /鉴权失败.*401/);

    const authSettings = {
      ...unauthSettings,
      hermesGatewayToken: "gw_secret_123",
    };
    const authProbe = await svc.testConnection(authSettings);
    assert.equal(authProbe.ok, true);
    assert.match(authProbe.detail, /已连通 Hermes Gateway/);

    const scope = mod.buildAiScopeSnapshot("board-1", [], authSettings);
    const blankModelRes = await svc.sendChat({
      question: "继承默认模型",
      scope,
      history: [],
      settings: authSettings,
    });
    assert.equal(blankModelRes.model, "hermes-agent");
    assert.equal("model" in chatBodies[0], false);

    const explicitModelRes = await svc.sendChat({
      question: "指定模型",
      scope,
      history: [],
      settings: { ...authSettings, hermesGatewayModel: "custom-alias" },
    });
    assert.equal(explicitModelRes.model, "custom-alias");
    assert.equal(chatBodies[1].model, "custom-alias");

    const cliSettings = mod.normalizeSettings({
      ai: { provider: "hermes-cli", hermesCliPath: "hermes" },
    }).ai;
    const cliRes = await svc.sendChat({
      question: "测试 CLI 参数",
      scope,
      history: [],
      settings: cliSettings,
    });
    assert.equal(cliRes.text, "CLI 安静单轮回复");
    assert.equal(cliCalls.length, 1);
    assert.deepEqual(cliCalls[0].args, ["chat", "--query-file", "-", "--oneshot", "--quiet"]);
    assert.ok((cliCalls[0].stdinText ?? "").includes("测试 CLI 参数"));
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test("auto board scope, multimodal image messages, and CLI flattening work together", async () => {
  const settings = mod.normalizeSettings({
    ai: { provider: "hermes-cli", hermesCliPath: "hermes" },
  }).ai;

  const textCard = {
    placementId: "p-note",
    sourceId: "s-note",
    kind: "note",
    title: "设计笔记",
    text: "采用零切换交互设计。",
  };
  const imgCard = {
    placementId: "p-img",
    sourceId: "s-img",
    kind: "image",
    title: "架构截图.png",
    text: "",
    attachmentId: "a".repeat(64),
    imageDataUrl: "data:image/png;base64,iVBORw0KGgo=",
  };

  const boardScope = mod.buildAiScopeSnapshot("board-1", [textCard], settings, "board");
  assert.equal(boardScope.scopeMode, "board");
  assert.equal(boardScope.imageCount, 0);

  const textMessages = mod.buildAiMessages({
    question: "帮我总结画板",
    scope: boardScope,
    history: [],
    settings,
  });
  assert.equal(typeof textMessages.at(-1).content, "string");
  assert.match(textMessages.at(-1).content, /自动参阅本画板/);
  assert.equal(textMessages[0].content.includes("01 标题：内容"), false);

  const visionScope = mod.buildAiScopeSnapshot(
    "board-1",
    [textCard, imgCard],
    settings,
    "selected",
  );
  assert.equal(visionScope.scopeMode, "selected");
  assert.equal(visionScope.imageCount, 1);

  const visionMessages = mod.buildAiMessages({
    question: "图里写了什么？",
    scope: visionScope,
    history: [],
    settings,
  });
  const userContent = visionMessages.at(-1).content;
  assert.ok(Array.isArray(userContent));
  assert.equal(userContent[0].type, "text");
  assert.match(userContent[0].text, /已随本条消息附上原图/);
  assert.deepEqual(userContent[1], {
    type: "image_url",
    image_url: { url: "data:image/png;base64,iVBORw0KGgo=", detail: "auto" },
  });

  const cliCalls = [];
  const svc = new mod.AiProviderService({
    cliRunner: async (req) => {
      cliCalls.push(req);
      return { exitCode: 0, stdout: "收到文字上下文", stderr: "" };
    },
  });
  await svc.sendChat({
    question: "图里写了什么？",
    scope: visionScope,
    history: [],
    settings,
  });
  assert.equal(cliCalls.length, 1);
  assert.equal(cliCalls[0].stdinText.includes("[object Object]"), false);
  assert.match(cliCalls[0].stdinText, /附带 1 张画布图片/);
  assert.match(cliCalls[0].stdinText, /图里写了什么？/);
});

test("DiscussionStore serves warm reads from in-memory cache, isolates defensive clones, memoizes dir checks, and writes compact JSON", async () => {
  const vaultRoot = join(tempDir, "vault-disc-cache");
  const disk = createDiskPort(vaultRoot);
  let existsCount = 0;
  let readCount = 0;
  const countingDisk = {
    ...disk,
    async exists(rel) {
      existsCount++;
      return disk.exists(rel);
    },
    async readText(rel) {
      readCount++;
      return disk.readText(rel);
    },
  };
  const store = new mod.DiscussionStore(countingDisk);
  const first = await store.loadBoard("board-cache");
  first.stagedPlacementIds = ["p1"];
  first.messages.push({
    id: "m-cache-1",
    role: "user",
    text: "测试缓存与紧凑 JSON",
    createdAt: new Date().toISOString(),
  });
  await store.saveBoard(first);
  const existsAfterFirstSave = existsCount;
  const readAfterFirstSave = readCount;

  // Consecutive loadBoard hits memory cache (zero readText) and defends against caller mutation
  const cachedRead = await store.loadBoard("board-cache");
  assert.equal(readCount, readAfterFirstSave);
  cachedRead.stagedPlacementIds.push("mutated-in-caller");
  const secondCachedRead = await store.loadBoard("board-cache");
  assert.deepEqual(secondCachedRead.stagedPlacementIds, ["p1"]);

  // Second save skips directory exists() round-trips and writes compact JSON without newlines
  secondCachedRead.stagedPlacementIds = ["p1", "p2"];
  await store.saveBoard(secondCachedRead);
  assert.equal(existsCount, existsAfterFirstSave, "Cached dir must skip redundant exists() checks");
  const rawDisk = await disk.readText(store.getPathForBoard("board-cache"));
  assert.equal(rawDisk.includes("\n"), false, "Persisted discussion JSON should be compact");
});

test("renderConsoleMarkdownHtml renders GFM structures safely and neutralizes XSS payloads", () => {
  const md = [
    "# 标题一",
    "",
    "| 栏目 | 状态 |",
    "| :--- | ---: |",
    "| 构建 | 正常 |",
    "",
    "```ts",
    "const x = '<script>alert(1)</script>';",
    "```",
    "",
    "[安全链接](https://example.com/docs) 与 [恶意链接](javascript:alert(1))",
    "",
    "<script>alert(1)</script>",
    '<img src="x" onerror="alert(1)">',
  ].join("\n");

  const html = mod.renderConsoleMarkdownHtml(md);
  assert.match(html, /<h1>标题一<\/h1>/);
  assert.match(
    html,
    /<table><thead><tr><th style="text-align:left">栏目<\/th><th style="text-align:right">状态<\/th><\/tr><\/thead><tbody>/,
  );
  assert.match(html, /<pre><code class="language-ts">/);
  assert.match(html, /href="https:\/\/example\.com\/docs"/);
  assert.equal(html.includes("<script>"), false);
  assert.equal(html.includes("<img "), false);
  assert.equal(html.includes("javascript:"), false);
});

test("SseStreamAccumulator drops lines exceeding MAX_SSE_LINE_CHARS without breaking subsequent events", () => {
  const deltas = [];
  const acc = new mod.SseStreamAccumulator((delta) => deltas.push(delta));
  const oversized = `data: {"padding":"${"x".repeat(mod.MAX_SSE_LINE_CHARS + 128)}"}`;
  acc.push(oversized);
  acc.push('\ndata: {"choices":[{"delta":{"content":"ok"}}]}\n\n');
  acc.flush();

  assert.equal(acc.text, "ok");
  assert.deepEqual(deltas, ["ok"]);
});

test("DiscussionStore isolates non-ASCII boardIds, filters malformed messages, and backs up corrupt JSON", async () => {
  const vaultRoot = join(tempDir, "vault-disc-adversarial");
  const disk = createDiskPort(vaultRoot);
  const store = new mod.DiscussionStore(disk);

  assert.notEqual(store.getPathForBoard("板A"), store.getPathForBoard("板B"));
  const boardA = await store.loadBoard("板A");
  boardA.messages.push({ id: "m1", role: "user", text: "来自板A", createdAt: new Date().toISOString() });
  await store.saveBoard(boardA);

  const boardB = await store.loadBoard("板B");
  assert.equal(boardB.messages.length, 0);

  // Corrupt JSON triggers .corrupt.bak preservation without losing disk raw content
  const corruptPath = store.getPathForBoard("board-corrupt");
  const badPayload = "{not-valid-json!!!";
  await disk.writeText(corruptPath, badPayload);
  const recovered = await store.loadBoard("board-corrupt");
  assert.equal(recovered.messages.length, 0);
  assert.equal(await disk.exists(`${corruptPath}.corrupt.bak`), true);
  assert.equal(await disk.readText(`${corruptPath}.corrupt.bak`), badPayload);

  // Malformed message elements inside valid thread are stripped safely
  const messyPath = store.getPathForBoard("board-messy");
  await disk.writeText(
    messyPath,
    JSON.stringify({
      schemaVersion: 2,
      boardId: "board-messy",
      activeThreadId: "t1",
      threads: [
        {
          id: "t1",
          title: "",
          stagedPlacementIds: [],
          messages: [null, { role: "user" }, { id: "ok", role: "user", text: "正常问题", createdAt: "2026-01-01" }],
        },
      ],
    }),
  );
  const messy = await store.loadBoard("board-messy");
  assert.equal(messy.messages.length, 1);
  assert.equal(messy.threads[0].title, "正常问题");
});

test("renderConsoleMarkdownHtml handles adversarial unclosed delimiters in linear time", () => {
  const t0 = performance.now();
  const out = mod.renderConsoleMarkdownHtml(
    "[a](".repeat(8000) + " " + "`k ".repeat(8000) + " " + "**b ".repeat(8000),
  );
  const elapsed = performance.now() - t0;
  assert.ok(out.includes("[a]("));
  assert.ok(elapsed < 80, `Expected <80ms linear markdown parse, got ${elapsed.toFixed(1)}ms`);
});

test("clampPanel keeps float Console clear of the left palette/trash rail without escaping narrow panes", () => {
  const prevWin = globalThis.window;
  try {
    globalThis.window = { innerWidth: 1440, innerHeight: 900 };
    assert.equal(panelMod.LEFT_DOCK_SAFE_MARGIN, 84);
    const wide = panelMod.clampPanel({
      mode: "float",
      collapsed: false,
      x: 0,
      y: 80,
      w: 450,
      h: 700,
      ghost: false,
    });
    assert.equal(wide.x, 84);
    const docked = panelMod.clampPanel({
      mode: "left",
      collapsed: false,
      x: 0,
      y: 0,
      w: 450,
      h: 700,
      ghost: false,
    });
    assert.equal(docked.x, 0);

    globalThis.window = { innerWidth: 400, innerHeight: 600 };
    const narrow = panelMod.clampPanel({
      mode: "float",
      collapsed: false,
      x: 0,
      y: 0,
      w: 340,
      h: 500,
      ghost: false,
    });
    assert.equal(narrow.x, 60);
    assert.ok(narrow.x + narrow.w <= 400);
  } finally {
    globalThis.window = prevWin;
  }
});

test("model discovery handles /v1beta/openai, HTML/401/404 errors, 500-model cap, single-trip probe models, and blank model guard", async () => {
  const seenUrls = [];
  let nextResp = { status: 200, body: JSON.stringify({ data: [{ id: "deepseek-flash" }, { id: "deepseek-reasoner" }] }) };
  const svc = new mod.AiProviderService({
    httpTransport: async (req) => {
      seenUrls.push(req.url);
      return nextResp;
    },
  });

  const baseAi = mod.normalizeSettings({
    ai: {
      provider: "openai-compatible",
      openaiBaseUrl: "https://generativelanguage.googleapis.com/v1beta/openai/",
      openaiApiKey: "test-key-123456",
      openaiModel: "gemini-2.5-flash",
    },
  }).ai;

  const probe = await svc.testConnection(baseAi);
  assert.equal(probe.ok, true);
  assert.deepEqual(probe.models, ["deepseek-flash", "deepseek-reasoner"]);
  assert.equal(seenUrls.at(-1), "https://generativelanguage.googleapis.com/v1beta/openai/models");

  nextResp = { status: 200, body: JSON.stringify({ data: [{ id: "m1" }] }) };
  await svc.fetchModels({ ...baseAi, openaiBaseUrl: "https://example.com/openai?api-version=2025-01-01" });
  assert.equal(seenUrls.at(-1), "https://example.com/openai/models?api-version=2025-01-01");

  const badUrlRes = await svc.fetchModels({ ...baseAi, openaiBaseUrl: "file:///etc/passwd" });
  assert.equal(badUrlRes.ok, false);
  assert.match(badUrlRes.detail, /http|https/);

  nextResp = { status: 401, body: "unauthorized" };
  const unauthProbe = await svc.testConnection(baseAi);
  assert.equal(unauthProbe.ok, false);
  assert.match(unauthProbe.detail, /鉴权失败.*401/);

  nextResp = { status: 404, body: "not found" };
  const notFoundRes = await svc.fetchModels(baseAi);
  assert.equal(notFoundRes.ok, false);
  assert.match(notFoundRes.detail, /404.*Base URL/);

  nextResp = { status: 200, body: "<!doctype html><html>login</html>" };
  const htmlRes = await svc.fetchModels(baseAi);
  assert.equal(htmlRes.ok, false);
  assert.match(htmlRes.detail, /JSON/);

  const bigList = Array.from({ length: 520 }, (_, i) => ({ id: `model-${i}` }));
  assert.equal(mod.parseModelListResponse(JSON.stringify({ data: bigList })).length, 500);

  const scope = mod.buildAiScopeSnapshot("board-1", [], baseAi);
  await assert.rejects(
    () =>
      svc.sendChat({
        question: "hi",
        scope,
        history: [],
        settings: { ...baseAi, openaiModel: "   " },
      }),
    /模型名称/,
  );
});

test("Scheme A: derived source titles strip HTML, media gallery detects video/extensionless images, and media sizing preserves aspect ratio", async () => {
  const snap = {
    boards: [{ id: "b1", title: "主画板", revision: 1 }],
    sources: [
      { id: "n-def", kind: "note", revision: 1, versionId: "v-n-def" },
      { id: "n-cus", kind: "note", revision: 2, versionId: "v-n-cus" },
      { id: "c-def", kind: "checklist", revision: 3, versionId: "v-c-def" },
      { id: "v-1", kind: "video", revision: 1, versionId: "v-vid" },
    ],
    versions: [
      {
        id: "v-n-def",
        sourceId: "n-def",
        title: "新建便签",
        text: '<span style="color:#0f1419">基于所附参考图，生成三格人物设定参考图并保持光影统一，背景维持纯灰。</span>',
      },
      {
        id: "v-n-cus",
        sourceId: "n-cus",
        title: "111",
        text: "<b>加粗正文</b> 保留自定义标题",
      },
      {
        id: "v-c-def",
        sourceId: "c-def",
        title: "待办清单",
        text: "- [x] 暖金整镜归档\n- [ ] 核查 50 帧脸部过渡\n",
      },
      {
        id: "v-vid",
        sourceId: "v-1",
        title: "clip.mp4",
        text: "",
        attachmentId: "att-vid",
      },
    ],
    placements: [],
    relations: [],
    views: [],
  };

  const rows = mod.buildSharedSourceRows(snap, "b1");
  const nDef = rows.find((r) => r.id === "n-def");
  assert.equal(nDef?.title, "基于所附参考图，生成三格人物设定参考图并保持光影统一…");
  assert.equal(nDef?.meta.includes("<span"), false);
  assert.match(nDef?.meta ?? "", /^便签 · /);

  const nCus = rows.find((r) => r.id === "n-cus");
  assert.equal(nCus?.title, "111");
  assert.equal(nCus?.meta, "加粗正文 保留自定义标题");

  const cDef = rows.find((r) => r.id === "c-def");
  assert.equal(cDef?.title, "核查 50 帧脸部过渡");
  assert.equal(cDef?.meta, "已完成 1/2 项");

  const assets = mod.buildAssetInventoryRows(
    [
      { id: "att-noext", name: "HNbbRkfXsAAbALQ", size: 12000, mime: "image/jpeg" },
      { id: "att-vid", name: "疾风_背景.mp4", size: 204800, mime: "video/mp4" },
      { id: "att-pdf", name: "spec.pdf", size: 512, mime: "application/pdf" },
    ],
    snap,
    "b1",
  );
  assert.equal(assets[0].isImage, true);
  assert.equal(assets[0].isVideo, false);
  assert.equal(assets[0].ext, "JPG");
  assert.equal(assets[1].isImage, false);
  assert.equal(assets[1].isVideo, true);
  assert.equal(assets[1].ext, "MP4");
  assert.equal(assets[2].isImage, false);
  assert.equal(assets[2].isVideo, false);

  const filesOut = join(tempDir, "files-helper.mjs");
  await esbuild.build({
    entryPoints: [resolve(root, "src/core/shared/domain/files.ts")],
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    outfile: filesOut,
  });
  const {
    computeEqualHeightMediaPlacements,
    computeMediaPlacementSize,
    fitMediaBox,
    projectDiagonalMediaResize,
    scaleMediaToHeight,
    MEDIA_MIN_WIDTH,
    MEDIA_MIN_HEIGHT,
  } = await import(pathToFileURL(filesOut).href);

  const vWide = computeMediaPlacementSize("video", 1920, 1080);
  const vTall = computeMediaPlacementSize("video", 1080, 1920);
  assert.ok(vWide.w > vWide.h && Math.abs(vWide.w / vWide.h - 16 / 9) < 0.03);
  assert.ok(vTall.h > vTall.w && Math.abs(vTall.h / vTall.w - 16 / 9) < 0.03);
  assert.ok(vTall.w >= MEDIA_MIN_WIDTH && vTall.h >= MEDIA_MIN_HEIGHT);
  const iSquare = computeMediaPlacementSize("image", 1000, 1000);
  assert.equal(iSquare.w, iSquare.h);
  const iExtreme = computeMediaPlacementSize("image", 4000, 200);
  assert.ok(iExtreme.w >= MEDIA_MIN_WIDTH && iExtreme.h >= MEDIA_MIN_HEIGHT);
  assert.deepEqual(computeMediaPlacementSize("video", undefined, undefined), { w: 320, h: 200 });
  assert.deepEqual(computeMediaPlacementSize("image", 0, 100), { w: 300, h: 240 });

  assert.deepEqual(fitMediaBox(500, 400, 1080, 1920), { w: 225, h: 400 });
  assert.deepEqual(fitMediaBox(300, 400, 1920, 1080), { w: 300, h: 169 });
  assert.deepEqual(fitMediaBox(225, 400, 1080, 1920), { w: 225, h: 400 });
  assert.ok(fitMediaBox(300, 200, 4000, 200).h >= MEDIA_MIN_HEIGHT);

  // Scheme 3+: diagonal projection locks ratio from all 4 corners and anchors opposite corner
  const startBox = { x: 100, y: 80, w: 225, h: 400 };
  const se = projectDiagonalMediaResize(startBox, "se", 45, 80);
  assert.equal(se.x, 100);
  assert.equal(se.y, 80);
  assert.ok(se.w > startBox.w && Math.abs(se.w / se.h - 225 / 400) < 0.001);
  const nw = projectDiagonalMediaResize(startBox, "nw", -45, -80);
  assert.ok(Math.abs((nw.x + nw.w) - (startBox.x + startBox.w)) < 0.01);
  assert.ok(Math.abs((nw.y + nw.h) - (startBox.y + startBox.h)) < 0.01);
  assert.ok(Math.abs(nw.w / nw.h - 225 / 400) < 0.001);
  const clamped = projectDiagonalMediaResize(startBox, "se", -900, -900);
  assert.ok(clamped.w >= MEDIA_MIN_WIDTH && clamped.h >= MEDIA_MIN_HEIGHT);

  // Height presets & multi-select equal height keep exact ratios and origins
  const sPreset = scaleMediaToHeight(1080, 1920, 320);
  assert.deepEqual(sPreset, { w: 180, h: 320 });
  const aligned = computeEqualHeightMediaPlacements(
    [
      { id: "m1", x: 10, y: 20, w: 180, h: 320 },
      { id: "m2", x: 240, y: 30, w: 400, h: 225 },
      { id: "m3", x: 680, y: 40, w: 280, h: 210 },
    ],
    new Map([
      ["m1", { w: 1080, h: 1920 }],
      ["m2", { w: 1920, h: 1080 }],
      ["m3", { w: 1200, h: 900 }],
    ]),
  );
  assert.deepEqual(
    aligned.map((m) => ({ x: m.x, w: m.w, h: m.h })),
    [
      { x: 10, w: 180, h: 320 },
      { x: 240, w: 400, h: 225 },
      { x: 680, w: 300, h: 225 },
    ],
  );
});

test("parseProposedCardDraft, extractSmartNoteTitle, and sticky thread context resolution", () => {
  const yjNote = [
    "```yj-card",
    "title: 6 组提示词",
    "kind: note",
    "---",
    "## 复述目标",
    "```text",
    "restate in your own words",
    "```",
    "```",
    "可以直接拖动编辑。",
  ].join("\n");
  const noteDraft = mod.parseProposedCardDraft(yjNote);
  assert.equal(noteDraft?.isProposal, true);
  assert.equal(noteDraft?.kind, "note");
  assert.equal(noteDraft?.title, "6 组提示词");
  assert.ok(noteDraft?.body.includes("```text\nrestate in your own words\n```"));
  assert.equal(noteDraft?.body.includes("可以直接拖动编辑"), false);

  const yjTodo = "```yj-card\ntitle: 上线检查\nkind: checklist\n---\n- [ ] 核对哈希\n- [ ] 重载插件\n```";
  const todoDraft = mod.parseProposedCardDraft(yjTodo);
  assert.equal(todoDraft?.isProposal, true);
  assert.equal(todoDraft?.kind, "checklist");
  assert.equal(todoDraft?.title, "上线检查");
  const todoExport = mod.buildExportCardFromMessage(yjTodo, ["源卡A"], "OpenAI 兼容");
  assert.equal(todoExport.kind, "checklist");
  assert.equal(todoExport.text, "- [ ] 核对哈希\n- [ ] 重载插件");
  const noteExport = mod.buildExportCardFromMessage(yjNote, ["源卡A"], "OpenAI 兼容");
  assert.ok(noteExport.text.includes("来源卡片：[[源卡A]]"));

  const refusalWrapped = [
    "我没法替你写入画布——不能自动创建或修改卡片。下面这份可以直接复制：",
    "```markdown",
    "## 📋 6 组提示词清单",
    "```text",
    "keep calm",
    "```",
    "```",
  ].join("\n");
  const unwrapped = mod.parseProposedCardDraft(refusalWrapped);
  assert.equal(unwrapped?.isProposal, false);
  assert.equal(unwrapped?.title, "6 组提示词清单");
  assert.ok(unwrapped?.body.includes("keep calm"));
  assert.equal(unwrapped?.body.includes("我没法替你写入画布"), false);

  assert.equal(
    mod.extractSmartNoteTitle("【陛下】已通过下载视频并核对关键帧。\n\n## 📋 6 组提示词清单\n正文"),
    "6 组提示词清单",
  );
  assert.equal(mod.extractSmartNoteTitle("三条可执行要点：\n\n正文"), "三条可执行要点");

  const cards = [
    { id: "c1", sourceId: "s1", boardId: "b", kind: "note", title: "卡1", text: "一", x: 0, y: 0, w: 100, h: 100 },
    { id: "c2", sourceId: "s2", boardId: "b", kind: "note", title: "卡2", text: "二", x: 0, y: 0, w: 100, h: 100 },
    { id: "c3", sourceId: "s3", boardId: "b", kind: "note", title: "卡3", text: "三", x: 0, y: 0, w: 100, h: 100 },
  ];
  const relations = [{ id: "r1", boardId: "b", from: "c2", to: "c3", fromPort: "out", toPort: "in" }];
  const history = [{ sources: [{ placementId: "c1" }, { placementId: "c2" }, { placementId: "deleted" }] }];

  assert.deepEqual(panelMod.resolveStickyThreadCardIds(cards, history), ["c1", "c2"]);
  const sticky = panelMod.resolveThreadContextCards(cards, relations, [], "追问第 2 条", history);
  assert.equal(sticky.scopeMode, "selected");
  assert.deepEqual(sticky.cards.map((c) => c.placementId), ["c1", "c2"]);

  const explicit = panelMod.resolveThreadContextCards(cards, relations, [], "看 @卡3", history);
  assert.equal(explicit.scopeMode, "selected");
  assert.ok(explicit.cards.some((c) => c.placementId === "c3"));

  const freshBoard = panelMod.resolveThreadContextCards(cards, relations, [], "概述全部", []);
  assert.equal(freshBoard.scopeMode, "board");
  assert.equal(freshBoard.cards.length, 3);
});

test("Stage 1: SseStreamAccumulator captures reasoning_content separately, parseAllProposedCardDrafts unpacks multi-blocks, and splitPlainMarkdownIntoCards classifies note + checklist", () => {
  const reasoningChunks = [];
  const answerChunks = [];
  const sse = new mod.SseStreamAccumulator(
    (d) => answerChunks.push(d),
    (r) => reasoningChunks.push(r),
  );
  sse.push('data: {"model":"deepseek-r1","choices":[{"delta":{"reasoning_content":"先检查结构"}}]}\n');
  sse.push('data: {"choices":[{"delta":{"reasoning":"与连线"}}]}\n');
  sse.push('data: {"choices":[{"delta":{"content":"最终结论"}}]}\n');
  sse.push("data: [DONE]\n");
  sse.flush();
  assert.equal(sse.reasoning, "先检查结构与连线");
  assert.equal(sse.text, "最终结论");
  assert.deepEqual(reasoningChunks, ["先检查结构", "与连线"]);
  assert.deepEqual(answerChunks, ["最终结论"]);

  const multiYj = [
    "```yj-card",
    "title: 核心策略",
    "kind: note",
    "---",
    "开头 3 秒直接给反直觉结论。",
    "```",
    "",
    "```yj-card",
    "title: 拍摄检查表",
    "kind: checklist",
    "---",
    "- [ ] 删掉寒暄",
    "- [x] 补三组对比图",
    "```",
  ].join("\n");
  const drafts = mod.parseAllProposedCardDrafts(multiYj);
  assert.equal(drafts.length, 2);
  assert.equal(drafts[0].kind, "note");
  assert.equal(drafts[0].title, "核心策略");
  assert.equal(drafts[1].kind, "checklist");
  assert.equal(drafts[1].title, "拍摄检查表");

  const plainMd = [
    "## 视觉结论",
    "磨砂条保持 30px 单色细图标，展开后去双层紫边。",
    "",
    "## 落地检查清单",
    "- [ ] 核对亮色对比度",
    "- [ ] 核对暗色悬浮阴影",
    "- [ ] 跑通单步 Ctrl+Z",
  ].join("\n");
  const split = mod.splitPlainMarkdownIntoCards(plainMd);
  assert.equal(split.length, 2);
  assert.deepEqual(
    split.map((s) => ({ title: s.title, kind: s.kind })),
    [
      { title: "视觉结论", kind: "note" },
      { title: "落地检查清单", kind: "checklist" },
    ],
  );
  assert.equal(mod.splitPlainMarkdownIntoCards("只有一段短文字").length, 0);
});

test("Stage 2: splitReplyProseAndProposals strips raw yj-card fences, resolveBoardContextCards expands Group Frame selection with topology, and overlayLiveCardDrafts reads unsaved drafts", () => {
  const mixedReply = [
    "已按爆款素材组帮你拆成两张卡片提案：",
    "",
    "```yj-card",
    "title: 前三秒钩子结论",
    "kind: note",
    "---",
    "砍掉开场自我介绍，首句直接给反直觉数据。",
    "```",
    "",
    "```yj-card",
    "title: 剪辑核对清单",
    "kind: checklist",
    "---",
    "- [ ] 0-3s 放对比结果",
    "- [ ] 结尾单一口令",
    "```",
    "",
    "确认无误后点下方按钮即可一键放到画布。",
  ].join("\n");
  const separated = mod.splitReplyProseAndProposals(mixedReply);
  assert.equal(separated.proposals.length, 2);
  assert.equal(separated.proposals[0].title, "前三秒钩子结论");
  assert.equal(separated.proposals[1].kind, "checklist");
  assert.equal(separated.prose.includes("yj-card"), false);
  assert.match(separated.prose, /已按爆款素材组帮你拆成两张卡片提案/);
  assert.match(separated.prose, /确认无误后点下方按钮即可一键放到画布/);

  const rawCards = [
    { id: "fr-1", boardId: "b1", sourceId: "", kind: "note", title: "爆款素材组", text: "", frame: { layout: "free" } },
    { id: "c-1", boardId: "b1", sourceId: "s-1", kind: "note", title: "钩子笔记", text: "旧磁盘正文", frameId: "fr-1" },
    { id: "c-2", boardId: "b1", sourceId: "s-2", kind: "checklist", title: "拍摄清单", text: "- [ ] 补镜头", frameId: "fr-1" },
    { id: "c-3", boardId: "b1", sourceId: "s-3", kind: "note", title: "外部参考", text: "独立卡片" },
  ];
  const relations = [{ id: "r-1", boardId: "b1", from: "c-1", to: "c-3", fromPort: "out", toPort: "in" }];
  const liveCards = panelMod.overlayLiveCardDrafts(rawCards, {
    readBody: (c) => (c.sourceId === "s-1" ? "未失焦实时新草稿" : undefined),
    readTitle: (c) => (c.sourceId === "s-2" ? "实时改名清单" : undefined),
  });
  const groupResolved = panelMod.resolveBoardContextCards(liveCards, relations, ["fr-1"]);
  assert.equal(groupResolved.scopeMode, "selected");
  assert.deepEqual(groupResolved.primaryTitles, ["钩子笔记", "实时改名清单"]);
  // 2 group members + 1 wired 1-hop neighbor (c-3)
  assert.equal(groupResolved.cards.length, 3);
  assert.equal(groupResolved.cards[0].text, "未失焦实时新草稿");
  assert.equal(groupResolved.cards[0].groupTitle, "爆款素材组");
  assert.deepEqual(groupResolved.cards[0].wiredNeighbors, ["→ 外部参考"]);

  const settings = mod.normalizeSettings({}).ai;
  const scope = mod.buildAiScopeSnapshot("b1", groupResolved.cards, settings, "selected");
  const msgs = mod.buildAiMessages({ question: "汇总本组", scope, history: [], settings });
  const userTurnText = String(msgs.at(-1).content);
  assert.match(userTurnText, /所属分组：爆款素材组/);
  assert.match(userTurnText, /连线关联：→ 外部参考/);
  assert.match(userTurnText, /未失焦实时新草稿/);

  // Console system prompt must enforce clean Markdown hierarchy + split checklist for pending decisions
  const sysText = String(msgs[0].content);
  assert.match(sysText, /卡片排版铁律/);
  assert.match(sysText, /GFM 表格/);
  assert.match(sysText, /kind: checklist/);

  // Batch multi-card export must lay out 3 proposals strictly left-to-right with adaptive sizeHints
  const existing = [
    { id: "p-pdf", sourceId: "s-pdf", boardId: "b1", x: 100, y: 120, w: 340, h: 100 },
    { id: "p-live", sourceId: "s-live", boardId: "b1", x: 480, y: 120, w: 420, h: 300 },
  ];
  const batch = mod.computeMultiCardPlacements(
    "b1",
    ["s1", "s2", "s3"],
    existing,
    ["p-pdf"],
    [{ w: 360, h: 280 }, { w: 440, h: 360 }, { w: 340, h: 180 }],
  );
  assert.equal(batch.length, 3);
  assert.equal(batch[0].w, 360);
  assert.equal(batch[1].w, 440);
  assert.equal(batch[2].w, 340);
  assert.ok(batch[0].x >= 480 + 420 + 28, `Expected batch[0] right of existing cards, got x=${batch[0].x}`);
  assert.ok(batch[0].x < batch[1].x && batch[1].x < batch[2].x, "Expected strictly left-to-right reading order");
  assert.equal(batch[0].y, batch[1].y);
  assert.equal(batch[1].y, batch[2].y);
});
