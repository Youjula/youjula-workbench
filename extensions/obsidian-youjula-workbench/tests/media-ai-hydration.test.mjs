import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { deflateRawSync } from "node:zlib";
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

/** Build a minimal valid ZIP archive (with Central Directory) containing deflated entries. */
function buildMinimalZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = Buffer.from(entry.name, "utf8");
    const rawBytes = Buffer.from(entry.content, "utf8");
    const compBytes = deflateRawSync(rawBytes);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 flag
    localHeader.writeUInt16LE(8, 8); // deflate
    localHeader.writeUInt32LE(0, 14); // crc32 (unused by XML extractor)
    localHeader.writeUInt32LE(compBytes.length, 18);
    localHeader.writeUInt32LE(rawBytes.length, 22);
    localHeader.writeUInt16LE(nameBytes.length, 26);
    localHeader.writeUInt16LE(0, 28);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt32LE(0, 16);
    centralHeader.writeUInt32LE(compBytes.length, 20);
    centralHeader.writeUInt32LE(rawBytes.length, 24);
    centralHeader.writeUInt16LE(nameBytes.length, 28);
    centralHeader.writeUInt32LE(offset, 42);

    localParts.push(localHeader, nameBytes, compBytes);
    centralParts.push(centralHeader, nameBytes);
    offset += localHeader.length + nameBytes.length + compBytes.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return new Uint8Array(Buffer.concat([...localParts, centralBuf, eocd]));
}

before(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "yj-media-ai-test-"));
  const outfile = join(tempDir, "bundle.mjs");
  const entry = `
    export { buildAgentCopyPrompt } from ${JSON.stringify(resolve(root, "src/core/domain.ts"))};
    export { registerHostRuntime, hostGetAttachmentPath, hostExtractPdfContent, hostListVaultFiles } from ${JSON.stringify(resolve(root, "src/shared/index.ts"))};
    export { VaultStore } from ${JSON.stringify(resolve(root, "src/modules/vault/index.ts"))};
    export * as hydration from ${JSON.stringify(resolve(root, "src/modules/console/ai-context-hydration.ts"))};
    export * as inlineHelpers from ${JSON.stringify(resolve(root, "src/modules/canvas/inline-ai-helpers.ts"))};
    export { extractPdfWithObsidianPdfJs } from ${JSON.stringify(resolve(root, "src/app/obsidian-pdf-extract.ts"))};
    export { createRefBackedLiveBridge } from ${JSON.stringify(resolve(root, "src/app/AppBridge.tsx"))};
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

test("hydrateContextDocuments extracts digital PDF text (via host PDF bridge), scanned PDF fallback pages, and zero-dep .docx OOXML prose/tables", async () => {
  const vaultRoot = await mkdtemp(join(tmpdir(), "yj-media-vault-"));
  try {
    const store = new mod.VaultStore(createDiskPort(vaultRoot), "Youjula Workbench");
    const pdfBytes = new TextEncoder().encode("%PDF-1.7\n1 0 obj <<>> endobj\n%%EOF\n");
    const pdfMeta = await store.putAttachment(pdfBytes, "咪其林打工记.pdf");

    const docxBytes = buildMinimalZip([
      {
        name: "[Content_Types].xml",
        content: `<?xml version="1.0" encoding="UTF-8"?><Types></Types>`,
      },
      {
        name: "word/document.xml",
        content: `<?xml version="1.0" encoding="UTF-8"?>
          <w:document><w:body>
            <w:p><w:r><w:t>第一章 后厨备料与高汤工序</w:t></w:r></w:p>
            <w:p><w:r><w:t>每天清晨六点准时收货验鲜，冷链温度不得高于 4°C。</w:t></w:r></w:p>
            <w:tbl>
              <w:tr><w:tc><w:p><w:r><w:t>工位</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>核心标准</w:t></w:r></w:p></w:tc></w:tr>
              <w:tr><w:tc><w:p><w:r><w:t>酱汁台</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>收汁挂勺不断线</w:t></w:r></w:p></w:tc></w:tr>
            </w:tbl>
          </w:body></w:document>`,
      },
    ]);
    const docxMeta = await store.putAttachment(docxBytes, "后厨SOP手册.docx");

    const stubLiveBridge = {
      readVaultText: async () => null,
      statVaultFile: async () => null,
      writeVaultText: async () => {},
      openVaultFile: async () => {},
      listVaultFiles: async () => [],
      getVaultBasePath: () => vaultRoot,
      getSourceNotePath: () => null,
      getAttachmentRelPath: (id) => store.getAttachmentRelPath?.(id) ?? null,
      renderMarkdown: async () => () => {},
      extractPdfContent: async (bytes) => {
        const header = new TextDecoder().decode(bytes.slice(0, 8));
        assert.equal(header, "%PDF-1.7");
        return {
          pageCount: 18,
          text: "第一天进米其林三星后厨：主厨要求所有蔬菜切丁误差不超过一毫米，牛骨清汤慢火吊足八小时。",
        };
      },
    };

    const uninstall = mod.registerHostRuntime(
      {},
      (url, init) => store.handleFetch(String(url), init),
      null,
      stubLiveBridge,
    );

    try {
      const rawCards = [
        {
          id: "p_pdf",
          boardId: "b1",
          sourceId: "s_pdf",
          kind: "document",
          title: "咪其林打工记.pdf",
          text: "",
          attachmentId: pdfMeta.id,
          file: { schemaVersion: 1, name: "咪其林打工记.pdf", size: pdfMeta.size, mime: "application/pdf" },
          x: 0,
          y: 0,
          w: 340,
          h: 100,
          sourceRevision: 1,
        },
        {
          id: "p_docx",
          boardId: "b1",
          sourceId: "s_docx",
          kind: "document",
          title: "后厨SOP手册.docx",
          text: "",
          attachmentId: docxMeta.id,
          file: {
            schemaVersion: 1,
            name: "后厨SOP手册.docx",
            size: docxMeta.size,
            mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          },
          x: 0,
          y: 140,
          w: 340,
          h: 100,
          sourceRevision: 1,
        },
      ];
      const ctxCards = rawCards.map((c) => ({
        placementId: c.id,
        sourceId: c.sourceId,
        kind: c.kind,
        title: c.title,
        text: c.text,
        attachmentId: c.attachmentId,
      }));

      const hydrated = await mod.hydration.hydrateContextDocuments(
        ctxCards,
        rawCards,
        store.token,
      );

      assert.ok(
        hydrated[0].text.includes("牛骨清汤慢火吊足八小时"),
        `Expected PDF extracted body text, got: ${hydrated[0].text}`,
      );
      assert.ok(
        hydrated[1].text.includes("第一章 后厨备料与高汤工序") &&
          hydrated[1].text.includes("收汁挂勺不断线"),
        `Expected DOCX extracted paragraphs and table cells, got: ${hydrated[1].text}`,
      );
    } finally {
      uninstall();
      store.dispose();
    }
  } finally {
    await rm(vaultRoot, { recursive: true, force: true });
  }
});

test("vision model capability guard, inline zero-junk-card preflight/refusal guard, and external AI raw attachment disk path", () => {
  assert.equal(typeof mod.hydration.supportsVisionInput, "function");
  assert.equal(
    mod.hydration.supportsVisionInput({
      provider: "openai-compatible",
      openaiModel: "deepseek-flash",
    }),
    false,
  );
  assert.equal(
    mod.hydration.supportsVisionInput({
      provider: "openai-compatible",
      openaiModel: "deepseek/deepseek-r1",
    }),
    false,
  );
  assert.equal(
    mod.hydration.supportsVisionInput({
      provider: "openai-compatible",
      openaiModel: "Qwen/Qwen2.5-72B-Instruct",
    }),
    false,
  );
  assert.equal(
    mod.hydration.supportsVisionInput({
      provider: "openai-compatible",
      openaiModel: "llama3.2",
    }),
    false,
  );
  assert.equal(
    mod.hydration.supportsVisionInput({
      provider: "openai-compatible",
      openaiModel: "Qwen/Qwen2.5-VL-72B-Instruct",
    }),
    true,
  );
  assert.equal(
    mod.hydration.supportsVisionInput({
      provider: "openai-compatible",
      openaiModel: "gpt-4o-mini",
    }),
    true,
  );

  // Refusal detector catches exact screenshot refusal so junk cards never hit the canvas
  assert.equal(typeof mod.inlineHelpers.isMissingSourceContentRefusal, "function");
  assert.equal(
    mod.inlineHelpers.isMissingSourceContentRefusal(
      "这张卡我暂时提炼不了——上下文里只有 咪其林打工记.pdf 的标题和类型 (document)，没有拿到任何正文内容。在卡片 1 上执行「展开阅读」，让正文进入上下文，然后你再问我一次。",
    ),
    true,
  );
  assert.equal(
    mod.inlineHelpers.isMissingSourceContentRefusal(
      "- 米其林后厨备料要求切丁误差不超过 1mm\n- 冷链收货温度需严格低于 4°C",
    ),
    false,
  );

  // External AI prompt includes direct raw attachment path for PDF/media cards
  const pdfCard = {
    id: "p_pdf",
    boardId: "b1",
    sourceId: "s_pdf",
    kind: "document",
    title: "咪其林打工记.pdf",
    text: "",
    attachmentId: "a".repeat(64),
    file: { schemaVersion: 1, name: "咪其林打工记.pdf", size: 1740000, mime: "application/pdf" },
    x: 0,
    y: 0,
    w: 340,
    h: 100,
    sourceRevision: 1,
  };
  const bundle = mod.buildAgentCopyPrompt({
    boardTitle: "咪其林打工记",
    selectedCards: [pdfCard],
    allBoardCards: [pdfCard],
    relations: [],
    resolveNotePath: () => "Youjula Workbench/画板/咪其林打工记/咪其林打工记.pdf.md",
    resolveAttachmentPath: () => `Youjula Workbench/attachments/${"a".repeat(64)}.pdf`,
    vaultBasePath: "/sample-vault",
    agentOutputDir: "Youjula Workbench/Agent产出",
  });
  assert.ok(
    bundle.text.includes(`/sample-vault/Youjula Workbench/attachments/${"a".repeat(64)}.pdf`),
    `Expected direct binary attachment disk path in external AI prompt, got:\n${bundle.text}`,
  );

  // Preflight assessInlineMediaReadiness blocks audio, video/image/scanned-pdf on text-only model, while allowing hydrated digital PDF
  const deepseek = { provider: "openai-compatible", openaiModel: "deepseek-flash" };
  const gpt4o = { provider: "openai-compatible", openaiModel: "gpt-4o" };

  assert.equal(
    mod.inlineHelpers.assessInlineMediaReadiness(
      [{ placementId: "p1", sourceId: "s1", kind: "document", title: "a.pdf", text: "[PDF 文档正文: a.pdf（共 5 页）]\n真实米其林备料正文" }],
      ["p1"],
      "提炼要点",
      deepseek,
    ).ok,
    true,
  );
  const audioCheck = mod.inlineHelpers.assessInlineMediaReadiness(
    [{ placementId: "p_aud", sourceId: "s_aud", kind: "audio", title: "interview.mp3", text: "" }],
    ["p_aud"],
    "提炼要点",
    gpt4o,
  );
  assert.equal(audioCheck.ok, false);
  assert.equal(audioCheck.externalLabel, "派外部转录");

  const imgOnDeepseek = mod.inlineHelpers.assessInlineMediaReadiness(
    [{ placementId: "p_img", sourceId: "s_img", kind: "image", title: "chart.png", text: "[视觉画面未传入（当前模型 deepseek-flash 仅支持纯文本）]" }],
    ["p_img"],
    "读取画面文字",
    deepseek,
  );
  assert.equal(imgOnDeepseek.ok, false);
  assert.equal(imgOnDeepseek.externalLabel, "派外部看图");

  const imgOnGpt4o = mod.inlineHelpers.assessInlineMediaReadiness(
    [{ placementId: "p_img", sourceId: "s_img", kind: "image", title: "chart.png", text: "", imageDataUrl: "data:image/jpeg;base64,AAAA" }],
    ["p_img"],
    "读取画面文字",
    gpt4o,
  );
  assert.equal(imgOnGpt4o.ok, true);

  // Short user note on unreadable/scanned document must NOT bypass text-only model block
  const shortNoteScannedPdf = mod.inlineHelpers.assessInlineMediaReadiness(
    [{ placementId: "p_scan", sourceId: "s_scan", kind: "document", title: "scan.pdf", text: "甲方合同\n[视觉画面未传入（当前模型 deepseek-flash 仅支持纯文本）]" }],
    ["p_scan"],
    "提炼要点",
    deepseek,
  );
  assert.equal(shortNoteScannedPdf.ok, false);
});

test("corrupt deflate .docx fails safe without throwing and >4 scanned PDFs cap to MAX_CONTEXT_IMAGES", async () => {
  // Build a corrupt deflate ZIP entry for word/document.xml
  const badZip = buildMinimalZip([{ name: "word/document.xml", content: "valid before corrupting" }]);
  // Corrupt the compressed payload bytes right after local header (30 + 17 = 47)
  badZip[47] = 0xff;
  badZip[48] = 0xff;
  badZip[49] = 0xff;
  const badText = await mod.hydration.extractDocxPlainText(badZip);
  assert.equal(badText, "");

  // 6 pre-populated scanned PDF cards must be capped to MAX_CONTEXT_IMAGES (4)
  const sixScanned = Array.from({ length: 6 }, (_, i) => ({
    placementId: `p_${i}`,
    sourceId: `s_${i}`,
    kind: "document",
    title: `scan_${i}.pdf`,
    text: `[扫描版 PDF: scan_${i}.pdf]`,
    imageDataUrl: `data:image/jpeg;base64,PAGE_${i}`,
  }));
  const capped = await mod.hydration.hydrateContextCardImages(
    sixScanned,
    "tok",
    undefined,
    true,
    "gpt-4o",
  );
  assert.equal(capped.filter((c) => Boolean(c.imageDataUrl)).length, 4);
  assert.ok(capped[4].text.includes("本轮附图已达 4 张上限"));
  assert.ok(capped[5].text.includes("本轮附图已达 4 张上限"));
});

test("extractPdfWithObsidianPdfJs reconstructs multi-page Y-coordinate lines and cleans up PDF worker document", async () => {
  let destroyed = false;
  let cleanedPages = 0;
  const mockLoadPdfJs = async () => ({
    getDocument({ data }) {
      assert.ok(data instanceof Uint8Array && data.byteLength > 0);
      return {
        promise: Promise.resolve({
          numPages: 2,
          async getPage(p) {
            return {
              async getTextContent() {
                return p === 1
                  ? {
                      items: [
                        { str: "第一章 米其林后厨纪律", transform: [1, 0, 0, 1, 40, 720] },
                        { str: "迟到一分钟直接取消当日备餐资格。", transform: [1, 0, 0, 1, 40, 695] },
                      ],
                    }
                  : {
                      items: [
                        { str: "第二章 酱汁标准", hasEOL: true },
                        { str: "小牛高汤浓缩至挂勺。", hasEOL: false },
                      ],
                    };
              },
              getViewport: () => ({ width: 600, height: 800 }),
              render: () => ({ promise: Promise.resolve() }),
              cleanup() {
                cleanedPages++;
              },
            };
          },
          async destroy() {
            destroyed = true;
          },
        }),
      };
    },
  });

  const res = await mod.extractPdfWithObsidianPdfJs(
    mockLoadPdfJs,
    new TextEncoder().encode("%PDF-1.7 mock bytes %%EOF"),
  );
  assert.equal(res.pageCount, 2);
  assert.ok(res.text.includes("[第 1 页]\n第一章 米其林后厨纪律\n迟到一分钟直接取消当日备餐资格。"));
  assert.ok(res.text.includes("[第 2 页]\n第二章 酱汁标准\n小牛高汤浓缩至挂勺。"));
  assert.equal(cleanedPages, 2);
  assert.equal(destroyed, true);
});

test("AppBridge createRefBackedLiveBridge forwards getAttachmentRelPath and extractPdfContent without dropping optional bridge methods", async () => {
  const fakeRoot = {
    closest: () => fakeRoot,
    contains: (el) => el === fakeRoot,
    querySelector: () => null,
    clientWidth: 1200,
    clientHeight: 800,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1200, height: 800 }),
  };
  const inboxScope = { directory: "Output", extraPaths: ["Stashed/Frame.HTML"] };
  let liveBridgeCurrent = {
    readVaultText: async () => null,
    statVaultFile: async () => null,
    writeVaultText: async () => {},
    openVaultFile: async () => {},
    listVaultFiles: async (extensions, scope) => {
      assert.deepEqual(extensions, ["md"]);
      assert.equal(scope, inboxScope);
      return [{ path: "Output/Note.md", name: "Note.md", ext: "md", mtime: 0 }];
    },
    getVaultBasePath: () => "/sample-vault",
    getSourceNotePath: () => "Youjula Workbench/画板/咪其林打工记/咪其林打工记.pdf.md",
    getAttachmentRelPath: (aid) =>
      aid === "att_pdf" ? "Youjula Workbench/attachments/att_pdf.pdf" : null,
    extractPdfContent: async (bytes) => ({
      pageCount: 10,
      text: `[第 1 页]\n咪其林打工记（${bytes.byteLength} bytes）`,
    }),
    renderMarkdown: async () => () => {},
  };
  const fakeStore = {
    getSourceNotePath: () => "fallback-note.md",
    getAttachmentRelPath: (aid) => `fallback/${aid}.pdf`,
    getSourceIdByPath: () => null,
  };
  const proxy = mod.createRefBackedLiveBridge(() => liveBridgeCurrent, fakeStore);
  const unregister = mod.registerHostRuntime(
    fakeRoot,
    async () => new Response("not found", { status: 404 }),
    null,
    proxy,
  );
  try {
    assert.equal(
      mod.hostGetAttachmentPath("att_pdf", fakeRoot),
      "Youjula Workbench/attachments/att_pdf.pdf",
    );
    assert.equal((await mod.hostListVaultFiles(["md"], fakeRoot, inboxScope))[0].path, "Output/Note.md");
    const extracted = await mod.hostExtractPdfContent(
      new Uint8Array([1, 2, 3, 4]),
      { maxPages: 5 },
      fakeRoot,
    );
    assert.equal(extracted?.pageCount, 10);
    assert.ok(extracted?.text.includes("咪其林打工记（4 bytes）"));

    // Fallback to store when liveBridge ref is temporarily undefined
    liveBridgeCurrent = undefined;
    assert.equal(
      mod.hostGetAttachmentPath("att_store", fakeRoot),
      "fallback/att_store.pdf",
    );
  } finally {
    unregister();
  }
});

test("buildAgentCopyPrompt embeds ### 本次任务要求 when taskPrompt is provided, strips external prefix, and emits dual sync rule when live-frame and checklist coexist", () => {
  assert.equal(mod.inlineHelpers.extractExternalTaskPrompt(""), "");
  assert.equal(mod.inlineHelpers.extractExternalTaskPrompt("派外部"), "");
  assert.equal(mod.inlineHelpers.extractExternalTaskPrompt("改派外部 AI"), "");
  assert.equal(
    mod.inlineHelpers.extractExternalTaskPrompt("派外部：把熬糖翻车扩写成 3 个生图分镜"),
    "把熬糖翻车扩写成 3 个生图分镜",
  );
  assert.equal(
    mod.inlineHelpers.extractExternalTaskPrompt("把熬糖翻车扩写成 3 个生图分镜"),
    "把熬糖翻车扩写成 3 个生图分镜",
  );

  const cards = [
    {
      id: "p_pdf",
      sourceId: "s_pdf",
      kind: "document",
      title: "设定稿.pdf",
      text: "",
      attachmentId: "att_1",
      x: 0,
      y: 0,
      w: 340,
      h: 100,
    },
    {
      id: "p_slot",
      sourceId: "s_slot",
      kind: "live-frame",
      title: "设定稿.pdf-AI回传.md",
      text: JSON.stringify({ path: "Youjula Workbench/Agent产出/设定稿.pdf-AI回传.md", format: "md", placeholder: true }),
      x: 400,
      y: 0,
      w: 304,
      h: 264,
    },
    {
      id: "p_todo",
      sourceId: "s_todo",
      kind: "checklist",
      title: "待办 · 设定稿",
      text: "- [ ] 准备初雪苹果糖",
      x: 400,
      y: 300,
      w: 340,
      h: 140,
    },
  ];
  const relations = [
    { id: "r1", boardId: "b1", from: "p_pdf", to: "p_slot", fromPort: "out", toPort: "in" },
    { id: "r2", boardId: "b1", from: "p_pdf", to: "p_todo", fromPort: "out", toPort: "in" },
  ];

  const withTask = mod.buildAgentCopyPrompt({
    boardTitle: "剧本画板",
    selectedCards: [cards[0], cards[1]],
    allBoardCards: cards,
    relations,
    resolveNotePath: (c) => (c.id === "p_todo" ? "Youjula Workbench/画板/剧本画板/待办 · 设定稿.md" : null),
    resolveAttachmentPath: (c) => (c.attachmentId ? "Youjula Workbench/attachments/att_1.pdf" : null),
    vaultBasePath: "G:/Vault",
    fileExists: () => false,
    agentOutputDir: "Youjula Workbench/Agent产出",
    taskPrompt: mod.inlineHelpers.extractExternalTaskPrompt("把熬糖翻车扩写成 3 个生图分镜"),
  });

  assert.match(withTask.text, /### 本次任务要求\n把熬糖翻车扩写成 3 个生图分镜\n\n### 目标卡片/);
  assert.match(withTask.text, /嵌入文件不附带插件属性头[\s\S]*更新「便签」或「待办清单」/);

  const withoutTask = mod.buildAgentCopyPrompt({
    boardTitle: "剧本画板",
    selectedCards: [cards[0], cards[1]],
    allBoardCards: [cards[0], cards[1]],
    relations: [relations[0]],
    resolveNotePath: () => null,
    vaultBasePath: "G:/Vault",
    fileExists: () => false,
    agentOutputDir: "Youjula Workbench/Agent产出",
  });
  assert.doesNotMatch(withoutTask.text, /### 本次任务要求/);
});
