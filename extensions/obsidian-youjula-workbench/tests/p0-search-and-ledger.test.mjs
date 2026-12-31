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
  tempDir = await mkdtemp(join(tmpdir(), "yj-p0-test-"));
  const outfile = join(tempDir, "bundle.mjs");
  const entry = `
    export {
      buildWorkspaceSearchIndex,
      queryWorkspaceSearch,
      computeBoardRelatedOldCards,
      extractMatchSnippet,
    } from ${JSON.stringify(resolve(root, "src/core/domain.ts"))};
    export {
      buildSharedSourceRows,
      filterSharedSourceRows,
    } from ${JSON.stringify(resolve(root, "src/modules/console/model.ts"))};
    export { VaultStore } from ${JSON.stringify(resolve(root, "src/modules/vault/index.ts"))};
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

test("BM25F global search & Shared Library index deep note body >36 chars, checklist items #2..N, link descriptions, and unplaced orphans", () => {
  const snapshot = {
    boards: [
      { id: "b1", title: "短视频口播拆解工作台", revision: 3 },
      { id: "b2", title: "历史资料沉淀板", revision: 2 },
    ],
    sources: [
      { id: "s_note", kind: "note", revision: 1, versionId: "v_note" },
      { id: "s_chk", kind: "checklist", revision: 1, versionId: "v_chk" },
      { id: "s_link", kind: "link", revision: 1, versionId: "v_link" },
      { id: "s_orphan", kind: "note", revision: 1, versionId: "v_orphan" },
    ],
    versions: [
      {
        id: "v_note",
        sourceId: "s_note",
        title: "架构排查记录",
        text: "前面故意铺垫超过四十个汉字的常规背景介绍文字以验证旧版三十六字截断盲区，真正的根因藏在末尾：幂等账本占了六成体积。",
      },
      {
        id: "v_chk",
        sourceId: "s_chk",
        title: "发版核对清单",
        text: "- [x] 第一项常规编译检查\n- [ ] 第二项常规单测\n- [ ] 第三项检查 release-pack 绝对路径零泄漏",
      },
      {
        id: "v_link",
        sourceId: "s_link",
        title: "When the Tab Comes Due",
        text: "",
        link: {
          schemaVersion: 1,
          originalUrl: "https://dl.acm.org/doi/10.1145/3411764",
          url: "https://dl.acm.org/doi/10.1145/3411764",
          title: "When the Tab Comes Due",
          description: "CMU study of 103 participants proving browser tab hoarding causes crashes.",
          siteName: "ACM",
          images: [],
        },
      },
      {
        id: "v_orphan",
        sourceId: "s_orphan",
        title: "抖音口播黄金前3秒反常识钩子",
        text: "短视频口播拆解时第一句直接抛具体损失数字，禁止铺垫自我介绍。",
      },
    ],
    placements: [
      { id: "p1", boardId: "b1", sourceId: "s_note", x: 100, y: 100, w: 320, h: 200 },
      { id: "p2", boardId: "b2", sourceId: "s_chk", x: 200, y: 200, w: 300, h: 180 },
      { id: "p3", boardId: "b2", sourceId: "s_link", x: 560, y: 200, w: 340, h: 280 },
      // s_orphan intentionally has ZERO placements!
    ],
    relations: [],
    views: [],
  };

  const attachments = [{ id: "att_pdf_1", name: "Sensecape-UIST2023.pdf", size: 420000, mime: "application/pdf" }];
  const index = mod.buildWorkspaceSearchIndex(snapshot, "b1", attachments);

  // 1 source orphan + 1 standalone attachment orphan = 2
  assert.equal(index.orphanCount, 2);

  // 1. Deep body search (>40 chars) hits s_note with centered snippet
  const deepHits = mod.queryWorkspaceSearch(index, "幂等账本占了六成体积");
  assert.ok(deepHits.length >= 1);
  assert.equal(deepHits[0].doc.sourceId, "s_note");
  assert.ok(deepHits[0].snippet.includes("幂等账本"));

  // 2. Checklist 3rd item search hits s_chk on cross-board b2
  const chkHits = mod.queryWorkspaceSearch(index, "release-pack 绝对路径");
  assert.ok(chkHits.length >= 1);
  assert.equal(chkHits[0].doc.sourceId, "s_chk");
  assert.equal(chkHits[0].doc.otherPlacements[0].boardId, "b2");

  // 3. Link OG description search hits s_link
  const linkHits = mod.queryWorkspaceSearch(index, "103 participants tab hoarding");
  assert.ok(linkHits.length >= 1);
  assert.equal(linkHits[0].doc.sourceId, "s_link");

  // 4. Standalone unlinked PDF attachment found via filename
  const attHits = mod.queryWorkspaceSearch(index, "Sensecape", "media");
  assert.equal(attHits.length, 1);
  assert.equal(attHits[0].doc.attachmentId, "att_pdf_1");
  assert.equal(attHits[0].doc.isOrphan, true);

  // 5. Calm empty-query resurfacing surfaces related orphan s_orphan ("短视频口播拆解") for b1 ("短视频口播拆解工作台")
  const emptyHits = mod.queryWorkspaceSearch(index, "", "all");
  assert.equal(emptyHits[0].doc.sourceId, "s_orphan");
  assert.equal(emptyHits[0].isRelatedResurface, true);

  // 6. Console Shared Library filterSharedSourceRows now also finds deep body & checklist item #3!
  const sharedRows = mod.buildSharedSourceRows(snapshot, "b1");
  assert.equal(mod.filterSharedSourceRows(sharedRows, "note", "幂等账本").length, 1);
  assert.equal(mod.filterSharedSourceRows(sharedRows, "note", "绝对路径零泄漏").length, 1);
  assert.equal(mod.filterSharedSourceRows(sharedRows, "link", "hoarding").length, 1);

  // 7. Excluded trashed sources & gallery/subboard cover attachments must NOT inflate orphanCount
  const snapWithGalleryAndTrash = {
    ...snapshot,
    boards: [
      { id: "b1", title: "短视频口播拆解工作台", revision: 3, coverAttachmentId: "att_board_cover" },
      { id: "b2", title: "历史资料沉淀板", revision: 2 },
    ],
    versions: snapshot.versions.map((v) =>
      v.id === "v_link"
        ? { ...v, link: { ...v.link, imageIds: ["att_gallery_1", "att_gallery_2"] } }
        : v,
    ),
  };
  const extraAtts = [
    ...attachments,
    { id: "att_board_cover", name: "cover.png", size: 1200, mime: "image/png" },
    { id: "att_gallery_2", name: "slide2.png", size: 1400, mime: "image/png" },
  ];
  const idxFiltered = mod.buildWorkspaceSearchIndex(
    snapWithGalleryAndTrash,
    "b1",
    extraAtts,
    new Set(["s_orphan"]),
  );
  // s_orphan excluded (in trash), att_board_cover & att_gallery_2 linked -> only att_pdf_1 remains orphan!
  assert.equal(idxFiltered.orphanCount, 1);
});

test("VaultStore ledger compaction strips duplicated bulky text/version payloads while preserving Undo & Command identity conflict", async () => {
  const vaultRoot = await mkdtemp(join(tmpdir(), "yj-ledger-slim-"));
  try {
    const store = new mod.VaultStore(createDiskPort(vaultRoot), "Youjula Workbench");
    await store.execute({
      commandId: "cmd-b1",
      generation: 1,
      expected: {},
      action: { type: "board.create", id: "b1", title: "测试画板" },
    });

    const longV1 = "第一版长正文内容，用于验证账本不会重复拷贝整篇便签全文。".repeat(35);
    const longV2 = "第二版改写后的长正文，依然保持完整撤销与幂等冲突检测能力。".repeat(35);

    const createCmd = {
      commandId: "cmd-s1-create",
      generation: 1,
      expected: {},
      action: { type: "source.create", id: "s1", kind: "note", title: "长文便签", text: longV1 },
    };
    const r1 = await store.execute(createCmd);
    assert.equal(r1.status, "committed");

    // Exact retry succeeds idempotently
    const retrySame = await store.execute(createCmd);
    assert.deepEqual(retrySame, r1);

    // Mutated retry with same commandId still throws Command identity conflict!
    await assert.rejects(
      () =>
        store.execute({
          ...createCmd,
          action: { ...createCmd.action, text: longV1 + "篡改一字" },
        }),
      /Command identity conflict/,
    );

    // Update to V2
    const r2 = await store.execute({
      commandId: "cmd-s1-update",
      generation: 1,
      expected: { "source:s1": r1.revisions["source:s1"] },
      action: { type: "source.update", id: "s1", title: "长文便签v2", text: longV2 },
    });
    assert.equal(r2.status, "committed");

    // Inspect persisted state.json ledger size: must NOT contain raw longV1/longV2 strings!
    const diskState = JSON.parse(
      await readFile(join(vaultRoot, "Youjula Workbench/state.json"), "utf8"),
    );
    const ledgerSerialized = JSON.stringify(diskState.ledger);
    assert.equal(
      ledgerSerialized.includes("第一版长正文内容"),
      false,
      "Compacted ledger must not duplicate bulky note body text",
    );
    assert.equal(
      ledgerSerialized.includes("第二版改写后的长正文"),
      false,
      "Compacted ledger must not duplicate updated note body text",
    );
    assert.ok(
      Buffer.byteLength(ledgerSerialized, "utf8") < 2400,
      `Expected compacted 3-command ledger < 2.4KB, got ${Buffer.byteLength(ledgerSerialized, "utf8")}B`,
    );

    // Undo cmd-s1-update must restore exact longV1 text!
    const rUndo = await store.execute({
      commandId: "cmd-undo-1",
      generation: 1,
      expected: { "source:s1": r2.revisions["source:s1"] },
      action: { type: "undo", targetId: "cmd-s1-update" },
    });
    assert.equal(rUndo.status, "committed");
    const snapAfterUndo = store.snapshot();
    const s1 = snapAfterUndo.sources.find((s) => s.id === "s1");
    const vActive = snapAfterUndo.versions.find((v) => v.id === s1.versionId);
    assert.equal(vActive.text, longV1);
  } finally {
    await rm(vaultRoot, { recursive: true, force: true });
  }
});
