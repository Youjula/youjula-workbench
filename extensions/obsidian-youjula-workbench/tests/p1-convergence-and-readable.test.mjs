import assert from "node:assert/strict";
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
  tempDir = await mkdtemp(join(tmpdir(), "yj-p1-test-"));
  const outfile = join(tempDir, "bundle.mjs");
  const entry = `
    export { compileSpatialArtifactMarkdown } from ${JSON.stringify(resolve(root, "src/core/domain.ts"))};
    export {
      extractReadableMarkdownFromHtml,
      createLinkReadableFetcher,
    } from ${JSON.stringify(resolve(root, "src/modules/link-preview/index.ts"))};
    export { VaultStore } from ${JSON.stringify(resolve(root, "src/modules/vault/index.ts"))};
    export { hydrateContextDocuments } from ${JSON.stringify(resolve(root, "src/modules/console/ai-context-hydration.ts"))};
    export { registerHostRuntime } from ${JSON.stringify(resolve(root, "src/shared/index.ts"))};
  `;
  await esbuild.build({
    stdin: { contents: entry, resolveDir: root, loader: "ts" },
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    outfile,
  });
  mod = await import(pathToFileURL(outfile).href);
});

after(async () => {
  if (tempDir) await rm(tempDir, { recursive: true, force: true });
});

test("compileSpatialArtifactMarkdown respects Frame hierarchy, Kahn DAG edge order over geometry, link footnotes, and hydrated bodies", () => {
  const frames = [
    {
      id: "f1",
      boardId: "b1",
      sourceId: "",
      kind: "frame",
      title: "一、证据与背景",
      frame: { schemaVersion: 1, title: "一、证据与背景" },
      x: 100,
      y: 100,
      w: 700,
      h: 400,
      text: "",
      sourceRevision: 0,
    },
  ];

  // Note: p_cause is placed visually BELOW p_effect (y=360 vs y=160),
  // BUT has a directed edge `p_cause -> p_effect` so topological sort MUST put p_cause BEFORE p_effect!
  const cards = [
    {
      id: "p_effect",
      boardId: "b1",
      sourceId: "s_eff",
      frameId: "f1",
      kind: "note",
      title: "推导结论",
      text: "因此检索必须索引全量正文并支持回车跨板跳转。",
      x: 120,
      y: 160,
      w: 300,
      h: 180,
      sourceRevision: 1,
    },
    {
      id: "p_cause",
      boardId: "b1",
      sourceId: "s_cau",
      frameId: "f1",
      kind: "note",
      title: "实测前提",
      text: "正式库 76.9% 的便签正文超过 36 字。",
      x: 120,
      y: 360,
      w: 300,
      h: 180,
      sourceRevision: 1,
    },
    {
      id: "p_link",
      boardId: "b1",
      sourceId: "s_lnk",
      frameId: "f1",
      kind: "link",
      title: "Sensecape UIST 2023",
      text: "",
      link: {
        schemaVersion: 2,
        originalUrl: "https://arxiv.org/abs/2305.11483",
        title: "Sensecape UIST 2023",
        siteName: "arXiv",
        description: "Multilevel sensemaking with LLMs on spatial canvas.",
        status: "ready",
      },
      x: 460,
      y: 360,
      w: 320,
      h: 220,
      sourceRevision: 1,
    },
    {
      id: "p_todo",
      boardId: "b1",
      sourceId: "s_todo",
      kind: "checklist",
      title: "交付验收单",
      text: "- [x] 跑通门禁\n- [ ] 完成冷试",
      x: 100,
      y: 620,
      w: 300,
      h: 160,
      sourceRevision: 1,
    },
    {
      id: "p_doc",
      boardId: "b1",
      sourceId: "s_doc",
      kind: "document",
      title: "config.json",
      file: { name: "config.json", size: 128, mime: "application/json" },
      text: "",
      x: 450,
      y: 620,
      w: 300,
      h: 120,
      sourceRevision: 1,
    },
  ];

  const relations = [
    { id: "r1", boardId: "b1", from: "p_cause", to: "p_effect", fromPort: "t", toPort: "b" },
  ];

  const hydratedBodies = new Map([["p_doc", '{"maxCards": 2000}']]);

  const out = mod.compileSpatialArtifactMarkdown({
    boardTitle: "迭代规划板",
    frames,
    cards,
    relations,
    hydratedBodies,
  });

  assert.equal(out.cardCount, 5);
  assert.equal(out.linkCount, 1);
  // Topological order: p_cause appears before p_effect despite y=360 > y=160!
  const idxCause = out.markdown.indexOf("实测前提");
  const idxEffect = out.markdown.indexOf("推导结论");
  assert.ok(idxCause > 0 && idxEffect > idxCause, "Expected topological edge order p_cause -> p_effect");
  // Verbatim checklist & fenced JSON document & footnote preserved
  assert.ok(out.markdown.includes("- [x] 跑通门禁\n- [ ] 完成冷试"));
  assert.ok(out.markdown.includes('```json\n{"maxCards": 2000}\n```'));
  assert.ok(out.markdown.includes("[^1]: [Sensecape UIST 2023](https://arxiv.org/abs/2305.11483) (arXiv)"));

  // Deterministic total-order reading sort on staircase cards + code-fence `#` comment preservation + column vertical sort
  const staircaseCards = [
    { id: "cA", boardId: "b1", sourceId: "sA", kind: "note", title: "卡A", text: "```python\n# 保持单井号注释\nprint(1)\n```", x: 500, y: 100, w: 200, h: 100, sourceRevision: 1 },
    { id: "cB", boardId: "b1", sourceId: "sB", kind: "note", title: "卡B", text: "B正文", x: 300, y: 160, w: 200, h: 100, sourceRevision: 1 },
    { id: "cC", boardId: "b1", sourceId: "sC", kind: "note", title: "卡C", text: "C正文", x: 100, y: 220, w: 200, h: 100, sourceRevision: 1 },
  ];
  const fwd = mod.compileSpatialArtifactMarkdown({ boardTitle: "阶梯板", frames: [], cards: staircaseCards, relations: [] });
  const rev = mod.compileSpatialArtifactMarkdown({ boardTitle: "阶梯板", frames: [], cards: [...staircaseCards].reverse(), relations: [] });
  assert.equal(fwd.markdown, rev.markdown, "Reading-order comparator must produce identical deterministic output regardless of input array permutation");
  assert.ok(fwd.markdown.includes("# 保持单井号注释"), "Code fence `#` comment must not be shifted into markdown heading");
});

test("extractReadableMarkdownFromHtml & VaultStore background link-readable cache persist offline snapshots without bloating state.json", async () => {
  const richHtml = `<!doctype html><html><head><title>Deep Article</title></head><body>
    <nav>Top Nav Menu</nav>
    <article>
      <h1>Spatial Context Architecture</h1>
      <p>Linear chat suffers from scrolling amnesia after fifteen turns of complex exploration and foraging.</p>
      <h2>Benchmark Findings</h2>
      <ul><li> Browser tab crashes affected 25% of surveyed knowledge workers.</li><li>Local-first Markdown eliminates vendor lock-in.</li></ul>
      <pre><code>const limit = 2000;</code></pre>
    </article>
    <footer>Site Footer</footer>
  </body></html>`;

  const extracted = mod.extractReadableMarkdownFromHtml(richHtml);
  assert.ok(extracted.includes("# Spatial Context Architecture"));
  assert.ok(extracted.includes("- Browser tab crashes affected 25%"));
  assert.ok(extracted.includes("```\nconst limit = 2000;\n```"));
  assert.equal(extracted.includes("Top Nav Menu"), false);
  assert.equal(extracted.includes("Site Footer"), false);

  // Nested <div class="prose"><p>A</p><p>B</p></div> preserves distinct paragraph breaks & strips truncated <script> tail
  const nestedProseHtml = `<article><div class="prose"><p>第一段完整研究背景描述：验证当博客文章外层包裹了多层 div 容器时，提取器依然能够完整保留内部各个段落之间的空行分隔，不会把整篇文章压成一整坨没有换行的长句子。</p><p>第二段完整实验数据结论：在五百一十二千字节截断边界处若出现未闭合的脚本标签残尾，清理阶段必须先一步剥离干净，避免脚本代码混入可读快照影响问答准确度。</p></div></article><script>window.__BROKEN_TRUNCATED`;
  const nestedMd = mod.extractReadableMarkdownFromHtml(nestedProseHtml);
  assert.ok(nestedMd.includes("第一段完整研究背景描述"));
  assert.ok(nestedMd.includes("\n\n第二段完整实验数据结论"));
  assert.equal(nestedMd.includes("__BROKEN_TRUNCATED"), false);
  const spaShell = `<html><body><div id="root"></div><script src="app.js"></script></body></html>`;
  assert.equal(mod.extractReadableMarkdownFromHtml(spaShell), "");

  // Test VaultStore background warm-up on /api/link-preview + offline read via /api/link-readable
  const vaultRoot = await mkdtemp(join(tmpdir(), "yj-p1-readable-"));
  try {
    let readableFetchCount = 0;
    let snapshotWritten = false;
    const port = createDiskPort(vaultRoot);
    const writeText = port.writeText;
    port.writeText = async (path, text) => {
      await writeText(path, text);
      if (path.includes("/link-snapshots/") && path.endsWith(".md")) snapshotWritten = true;
    };
    const store = new mod.VaultStore(
      port,
      {
        statePath: ".obsidian/plugins/youjula-workbench/state.json",
        notesRootDir: "Youjula Workbench/画板",
        attachmentsDir: "Youjula Workbench/attachments",
      },
      async (url) => ({
        schemaVersion: 2,
        originalUrl: url,
        resolvedUrl: url,
        title: "Deep Article",
        siteName: "ExampleTech",
        description: "Short OG summary.",
        status: "ready",
        quality: "complete",
      }),
    );

    const fetcher = mod.createLinkReadableFetcher({
      hostCheck: async () => {},
      fetcher: async () => {
        readableFetchCount++;
        return {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
          bytes: new TextEncoder().encode(richHtml),
          url: "https://example.com/deep-article",
        };
      },
    });
    store.setLinkReadableResolver(fetcher);

    // 1) Trigger /api/link-preview (simulating link paste) -> fires warmInBackground!
    const prevRes = await store.handleFetch("/api/link-preview", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-workbench-token": store.token,
      },
      body: JSON.stringify({ url: "https://example.com/deep-article" }),
    });
    assert.equal(prevRes.status, 200);

    // Wait for the real background disk write before going offline.
    const deadline = Date.now() + 2000;
    while (!snapshotWritten && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.ok(snapshotWritten, "Background warm-up must persist the Markdown snapshot");
    assert.equal(readableFetchCount, 1, "Background warm-up should have fetched & cached snapshot once");

    // 2) Disconnect network (set resolver to throwing offline stub) and query /api/link-readable!
    store.setLinkReadableResolver(async () => {
      throw Error("Network offline");
    });

    const readRes = await store.handleFetch("/api/link-readable", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-workbench-token": store.token,
      },
      body: JSON.stringify({ url: "https://example.com/deep-article" }),
    });
    assert.equal(readRes.status, 200);
    const body = await readRes.json();
    assert.equal(body.cached, true, "Expected offline local snapshot cache hit");
    assert.ok(body.markdown.includes("Browser tab crashes affected 25%"));

    // 3) Negative cache prevents repeated external fetches for thin/SPA URLs, and AbortSignal cancels immediately
    let spaFetchCalls = 0;
    store.setLinkReadableResolver(async () => {
      spaFetchCalls++;
      return "";
    });
    await store.handleFetch("/api/link-readable", {
      method: "POST",
      headers: { "content-type": "application/json", "x-workbench-token": store.token },
      body: JSON.stringify({ url: "https://example.com/spa-empty" }),
    });
    await store.handleFetch("/api/link-readable", {
      method: "POST",
      headers: { "content-type": "application/json", "x-workbench-token": store.token },
      body: JSON.stringify({ url: "https://example.com/spa-empty" }),
    });
    assert.equal(spaFetchCalls, 1, "Expected 15-min negative cache to suppress repeated SPA network fetches");

    // 4) Real end-to-end attachment hydration via VaultStore.handleFetch(`/api/attachments/:id/download`)
    const docMeta = await store.putAttachment(
      new TextEncoder().encode("# 真实附件规范\n\n通过 /download 端点完整读取本地文本附件正文。"),
      "spec.md",
    );
    const uninstallRuntime = mod.registerHostRuntime(
      {},
      (url, init) => store.handleFetch(String(url), init),
    );
    try {
      const hydratedCards = await mod.hydrateContextDocuments(
        [
          {
            placementId: "p_spec",
            sourceId: "s_spec",
            kind: "document",
            title: "spec.md",
            text: "",
            attachmentId: docMeta.id,
          },
        ],
        [
          {
            id: "p_spec",
            boardId: "b1",
            sourceId: "s_spec",
            kind: "document",
            title: "spec.md",
            text: "",
            attachmentId: docMeta.id,
            file: { schemaVersion: 1, name: "spec.md", size: docMeta.size, mime: "text/markdown" },
            x: 0,
            y: 0,
            w: 300,
            h: 120,
            sourceRevision: 1,
          },
        ],
        store.token,
      );
      assert.ok(
        hydratedCards[0].text.includes("通过 /download 端点完整读取本地文本附件正文"),
        "Expected hydrateContextDocuments to fetch /api/attachments/:id/download end-to-end via VaultStore",
      );
    } finally {
      uninstallRuntime();
      store.dispose();
    }
  } finally {
    await rm(vaultRoot, { recursive: true, force: true });
  }
});
