import assert from "node:assert/strict";
import { mkdtemp, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as esbuild from "esbuild";
import { seedLegacyBoard } from "./lib/legacy-board.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");

let tempDir;
let VaultStore;
let ensureStarterBoard;
let trashNotesRootDir;
let findReusableVaultLinkPreview;

function createDiskVaultPort(vaultRoot, renameCalls = []) {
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
      renameCalls.push([from, to]);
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
  tempDir = await mkdtemp(join(tmpdir(), "youjula-workbench-test-"));
  const compiledPath = join(tempDir, "store-bundle.mjs");
  await esbuild.build({
    stdin: {
      contents: `
        export { VaultStore, ensureStarterBoard, trashNotesRootDir } from ${JSON.stringify(resolve(root, "src/modules/vault/index.ts"))};
        export { findReusableVaultLinkPreview } from ${JSON.stringify(resolve(root, "src/modules/vault/link-cache.ts"))};
      `,
      resolveDir: root,
      loader: "ts",
    },
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    outfile: compiledPath,
  });
  const mod = await import(pathToFileURL(compiledPath).href);
  VaultStore = mod.VaultStore;
  ensureStarterBoard = mod.ensureStarterBoard;
  trashNotesRootDir = mod.trashNotesRootDir;
  findReusableVaultLinkPreview = mod.findReusableVaultLinkPreview;
});

after(async () => {
  if (tempDir) {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("concurrent first opens and reloads create one blank board without sample files", async () => {
  const vaultRoot = join(tempDir, "vault-first-open");
  const port = createDiskVaultPort(vaultRoot);
  const statePath = ".obsidian/plugins/youjula-workbench/state.json";
  const store = new VaultStore(port, { statePath });
  const mutations = [];
  store.subscribeMutation(({ actionType }) => mutations.push(actionType));
  await Promise.all([ensureStarterBoard(store), ensureStarterBoard(store)]);
  await ensureStarterBoard(store);
  assert.deepEqual(mutations, ["board.create"]);
  const snap = store.snapshot();
  assert.deepEqual(snap.boards, [{ id: "board-starter-workbench", title: "我的画板", revision: 0 }]);
  for (const key of ["sources", "versions", "placements", "relations"]) {
    assert.deepEqual(snap[key], [], key);
  }
  const state = await port.readText(statePath);
  const reopened = new VaultStore(port, { statePath });
  await ensureStarterBoard(reopened);
  assert.deepEqual(reopened.snapshot(), snap);
  assert.equal(await port.readText(statePath), state);
  assert.deepEqual(reopened.listAttachments(), []);
  assert.deepEqual(await readdir(join(vaultRoot, "Youjula Workbench/画板")), []);
  assert.deepEqual(await readdir(join(vaultRoot, "Youjula Workbench/attachments")), []);
});

test("an existing user board suppresses the default board regardless of ID or title", async () => {
  const store = new VaultStore(createDiskVaultPort(join(tempDir, "vault-existing-board")));
  await store.execute(cmd({ type: "board.create", id: "user-board", title: "我的项目" }));
  const before = store.snapshot();
  assert.equal(before.boards[0].id, "user-board");
  await ensureStarterBoard(store);
  assert.deepEqual(store.snapshot(), before);
});

test("existing legacy board, including cast card, per-board markdown notes and PNGs, survives upgrade", async () => {
  const vaultRoot = join(tempDir, "vault-seed");
  const store = new VaultStore(createDiskVaultPort(vaultRoot), {
    statePath: ".obsidian/plugins/youjula-workbench/state.json",
    notesRootDir: "Youjula Workbench/画板",
    attachmentsDir: "Youjula Workbench/attachments",
  });

  await ensureStarterBoard(store);
  await seedLegacyBoard(store, true);
  const before = store.snapshot();
  await store.reload();
  await ensureStarterBoard(store);

  const snap = store.snapshot();
  assert.deepEqual(snap, before);
  assert.ok(snap.sources.some((s) => s.id === "src-cast-lead" && s.kind === "cast"));
  assert.equal(snap.boards.length, 1);
  assert.equal(snap.boards[0].id, "board-starter-workbench");
  assert.equal(snap.sources.length, 5);
  assert.equal(snap.placements.length, 6);
  assert.equal(snap.relations.length, 3);

  const boardNotesDir = join(vaultRoot, "Youjula Workbench/画板/示例工作台 · 链接卡与画布");
  const notes = await readdir(boardNotesDir);
  assert.equal(notes.length, 5);
  assert.ok(notes.every((f) => f.endsWith(".md")));

  const attachments = await readdir(join(vaultRoot, "Youjula Workbench/attachments"));
  assert.equal(attachments.length, 5);
  assert.ok(attachments.every((f) => f.endsWith(".png")));

  assert.equal(
    await stat(join(vaultRoot, ".obsidian/plugins/youjula-workbench/state.json")).then((s) =>
      s.isFile(),
    ),
    true,
  );

  const multiNote = notes.find((f) => f === "多图视觉参考卡片 · 创意工作台方案.md");
  assert.ok(
    multiNote,
    `Expected clean readable markdown note in board subfolder, got: ${notes.join(", ")}`,
  );
  const mdBody = await readFile(join(boardNotesDir, multiNote), "utf8");
  assert.match(mdBody, /https:\/\/example\.com\/articles\//);
  assert.match(mdBody, /^title: /m);
  assert.match(mdBody, /^type: "link"/m);
  assert.match(mdBody, /^board: "示例工作台 · 链接卡与画布"/m);
  assert.match(mdBody, /^status: "仅供参考"/m);
  assert.match(mdBody, /^source: /m);
  assert.match(mdBody, /^created: "\d{4}-\d{2}-\d{2} \d{2}:\d{2}"/m);
  assert.match(mdBody, /^updated: "\d{4}-\d{2}-\d{2} \d{2}:\d{2}"/m);
  assert.match(mdBody, /\[查看原文\]/);
  assert.match(mdBody, /!\[封面\]\(\.\.\/\.\.\/attachments\/[a-f0-9]{64}\.png\)/);
  assert.match(mdBody, /<!-- youjula:card-end -->/);
});

test("editing link title, description, note text, layout, and undo persists cleanly across disk reload", async () => {
  const vaultRoot = join(tempDir, "vault-persist");
  const port = createDiskVaultPort(vaultRoot);
  const store1 = new VaultStore(port);
  await seedLegacyBoard(store1);

  const initial = store1.snapshot();
  const multiSrc = initial.sources.find((s) => s.id === "src-link-multi");
  const multiVer = initial.versions.find((v) => v.id === multiSrc.versionId);
  const multiPlacement = initial.placements.find((p) => p.sourceId === "src-link-multi");
  assert.ok(multiSrc && multiVer?.link && multiPlacement);

  // Edit link displayTitle & description via source.update (matches Workbench + LinkCard)
  const updateCmd = cmd(
    {
      type: "source.update",
      id: multiSrc.id,
      linkTarget: { boardId: initial.boards[0].id, placementId: multiPlacement.id },
      title: "修改后的多图卡片标题",
      text: multiVer.text,
      link: {
        ...multiVer.link,
        displayTitle: "修改后的多图卡片标题",
        description: "这是实测修改后的链接简介内容，关闭重开后应持久存在。",
      },
    },
    { [`source:${multiSrc.id}`]: multiSrc.revision },
  );
  const res1 = await store1.execute(updateCmd);
  assert.equal(res1.status, "committed");

  // Layout patch: move placement + add new relation
  const board = initial.boards[0];
  const movedPlacement = { ...multiPlacement, x: multiPlacement.x + 120, y: multiPlacement.y + 45 };
  const textPlacement = initial.placements.find((p) => p.sourceId === "src-link-text");
  const res2 = await store1.execute(
    cmd(
      {
        type: "layout.patch",
        boardId: board.id,
        placements: [movedPlacement],
        relations: [
          {
            id: "rel-test-added",
            boardId: board.id,
            from: movedPlacement.id,
            to: textPlacement.id,
            fromPort: "bottom",
            toPort: "top",
          },
        ],
      },
      { [`board:${board.id}`]: board.revision },
    ),
  );
  assert.equal(res2.status, "committed");

  // Reload in a brand-new VaultStore instance (simulates closing and reopening Obsidian / ItemView)
  const store2 = new VaultStore(createDiskVaultPort(vaultRoot));
  await store2.load();
  const reloaded = store2.snapshot();

  const srcAfter = reloaded.sources.find((s) => s.id === "src-link-multi");
  const verAfter = reloaded.versions.find((v) => v.id === srcAfter.versionId);
  const placeAfter = reloaded.placements.find((p) => p.id === multiPlacement.id);
  assert.equal(verAfter.link.displayTitle, "修改后的多图卡片标题");
  assert.equal(verAfter.link.description, "这是实测修改后的链接简介内容，关闭重开后应持久存在。");
  assert.equal(placeAfter.x, movedPlacement.x);
  assert.equal(placeAfter.y, movedPlacement.y);
  assert.ok(reloaded.relations.some((r) => r.id === "rel-test-added"));

  // Check old .md file was renamed/updated without stale copy inside board subfolder
  const boardNotesDir = join(vaultRoot, "Youjula Workbench/画板/示例工作台 · 链接卡与画布");
  const notesAfterRename = await readdir(boardNotesDir);
  assert.equal(notesAfterRename.length, 5);
  const renamedFile = notesAfterRename.find((f) => f.includes("修改后的多图卡片标题"));
  assert.ok(renamedFile, "Renamed markdown note should exist");
  const renamedContent = await readFile(join(boardNotesDir, renamedFile), "utf8");
  assert.match(renamedContent, /这是实测修改后的链接简介内容/);

  // Undo title/description update
  const undoRes = await store2.execute(
    cmd(
      { type: "undo", targetId: updateCmd.commandId },
      { [`source:${srcAfter.id}`]: srcAfter.revision },
    ),
  );
  assert.equal(undoRes.status, "committed");
  const afterUndo = store2.snapshot();
  const undoneSrc = afterUndo.sources.find((s) => s.id === "src-link-multi");
  const undoneVer = afterUndo.versions.find((v) => v.id === undoneSrc.versionId);
  assert.equal(undoneVer.title, multiVer.title);
  assert.equal(undoneVer.link.description, multiVer.link.description);

  // Reject undoing board creation
  const createBoardCmd = cmd({ type: "board.create", id: "board-second", title: "第二个画布" });
  const createRes = await store2.execute(createBoardCmd);
  assert.equal(createRes.status, "committed");
  const rejectUndoBoard = await store2.execute(
    cmd(
      { type: "undo", targetId: createBoardCmd.commandId },
      { "board:board-second": 0 },
    ),
  );
  assert.equal(rejectUndoBoard.status, "rejected");
  assert.match(rejectUndoBoard.error, /Cannot undo board creation/);
});

test("source.create undo cleans up derived markdown file and handleFetch serves API endpoints", async () => {
  const vaultRoot = join(tempDir, "vault-fetch");
  const store = new VaultStore(createDiskVaultPort(vaultRoot));
  await ensureStarterBoard(store);

  const pngBytes = new Uint8Array([
    137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0,
    0, 0, 1, 8, 6, 0, 0, 0, 31, 21, 196, 137, 0, 0, 0, 13, 73, 68, 65, 84, 120,
    156, 99, 248, 207, 192, 80, 15, 0, 4, 133, 1, 128, 132, 169, 140, 194, 0, 0,
    0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
  ]);
  const uploadRes = await store.handleFetch("/api/attachments", {
    method: "POST",
    body: JSON.stringify({
      name: "tiny.png",
      base64: Buffer.from(pngBytes).toString("base64"),
    }),
  });
  assert.equal(uploadRes.status, 200);
  const uploaded = await uploadRes.json();
  assert.match(uploaded.id, /^[a-f0-9]{64}$/);

  const previewRes = await store.handleFetch(`/api/link-covers/${uploaded.id}/preview`);
  assert.equal(previewRes.status, 200);
  assert.equal(previewRes.headers.get("content-type"), "image/png");
  const fetchedBytes = new Uint8Array(await previewRes.arrayBuffer());
  assert.deepEqual(fetchedBytes, pngBytes);

  const linkPreviewRes = await store.handleFetch("/api/link-preview", {
    method: "POST",
    body: JSON.stringify({ url: "https://obsidian.md" }),
  });
  assert.equal(linkPreviewRes.status, 200);
  const linkPreview = await linkPreviewRes.json();
  assert.equal(linkPreview.originalUrl, "https://obsidian.md");
  assert.equal(linkPreview.status, "unavailable");

  const tempSourceCmd = cmd({
    type: "source.create",
    id: "src-temp-note",
    kind: "note",
    title: "临时测试笔记",
    text: "用于验证撤销清理",
  });
  const createSrcRes = await store.handleFetch("/api/commands", {
    method: "POST",
    body: JSON.stringify(tempSourceCmd),
  });
  assert.equal((await createSrcRes.json()).status, "committed");
  const notesDir = join(vaultRoot, "Youjula Workbench/画板");
  let notes = await readdir(notesDir);
  assert.ok(notes.includes("临时测试笔记.md"), `Expected clean note name, got: ${notes.join(", ")}`);

  const undoSrcRes = await store.execute(
    cmd({ type: "undo", targetId: tempSourceCmd.commandId }, { "source:src-temp-note": 1 }),
  );
  assert.equal(undoSrcRes.status, "committed");
  notes = await readdir(notesDir);
  assert.ok(!notes.includes("临时测试笔记.md"));
});

test("VaultStore preserves user metadata/body/status, handles board rename & external moves, migrates legacy state, protects notes on placement delete, rejects dangling attachments, and serializes saves", async () => {
  const vaultRoot = join(tempDir, "vault-stage2");
  const renameCalls = [];
  const store = new VaultStore(createDiskVaultPort(vaultRoot, renameCalls), {
    statePath: ".obsidian/plugins/youjula-workbench/state.json",
    notesRootDir: "Youjula Workbench/画板",
    attachmentsDir: "Youjula Workbench/attachments",
  });
  await seedLegacyBoard(store);
  renameCalls.length = 0;

  // 1) Inject user custom frontmatter, status, & user body below <!-- youjula:card-end -->
  const boardNotesDir = join(vaultRoot, "Youjula Workbench/画板/示例工作台 · 链接卡与画布");
  const singleNotePath = join(boardNotesDir, "Youjula Workbench · ItemView 单页宿主方案.md");
  const originalMd = await readFile(singleNotePath, "utf8");
  const customizedMd =
    originalMd
      .replace('status: "仅供参考"', 'status: "已确认"')
      .replace("created: ", "tags:\n  - obsidian\n  - workbench\ncreated: ") +
    "\n## 我的手写双链\n引用 [[WELCOME]] 与自定义段落。\n";
  await writeFile(singleNotePath, customizedMd, "utf8");

  // Update title via source.update -> should call port.rename and preserve tags/status/userBody
  const snap = store.snapshot();
  const singleSrc = snap.sources.find((s) => s.id === "src-link-single");
  const singleVer = snap.versions.find((v) => v.id === singleSrc.versionId);
  const renameRes = await store.execute(
    cmd(
      {
        type: "source.update",
        id: singleSrc.id,
        title: "Obsidian React 宿主指南（已改名）",
        text: singleVer.text,
        link: {
          ...singleVer.link,
          displayTitle: "Obsidian React 宿主指南（已改名）",
        },
      },
      { [`source:${singleSrc.id}`]: singleSrc.revision },
    ),
  );
  assert.equal(renameRes.status, "committed");
  assert.equal(renameCalls.length, 1);
  assert.equal(
    renameCalls[0][1],
    "Youjula Workbench/画板/示例工作台 · 链接卡与画布/Obsidian React 宿主指南（已改名）.md",
  );

  const updatedMd = await readFile(
    join(boardNotesDir, "Obsidian React 宿主指南（已改名）.md"),
    "utf8",
  );
  assert.match(updatedMd, /^tags:\r?\n  - obsidian\r?\n  - workbench/m);
  assert.match(updatedMd, /^status: "已确认"/m);
  assert.match(updatedMd, /## 我的手写双链/);
  assert.match(updatedMd, /引用 \[\[WELCOME\]\] 与自定义段落。/);

  // 2) Case-insensitive filename collision appends (idTag)
  const rootNotesDir = join(vaultRoot, "Youjula Workbench/画板");
  await store.execute(
    cmd({
      type: "source.create",
      id: "aaaaaaaa-1111-2222-3333-444444444444",
      kind: "note",
      title: "SameTitle",
      text: "First note",
    }),
  );
  await store.execute(
    cmd({
      type: "source.create",
      id: "bbbbbbbb-1111-2222-3333-444444444444",
      kind: "note",
      title: "sametitle",
      text: "Second note colliding case-insensitively",
    }),
  );
  const afterCollision = await readdir(rootNotesDir);
  assert.ok(afterCollision.some((f) => f === "SameTitle.md"));
  assert.ok(afterCollision.some((f) => f === "sametitle (bbbbbbbb).md"));

  // 3) Track external user move in Obsidian -> stays in 03-资源/ even on board.rename & source.update
  const movedFrom = "Youjula Workbench/画板/示例工作台 · 链接卡与画布/Obsidian React 宿主指南（已改名）.md";
  const movedTo = "03-资源/已归档宿主指南.md";
  await mkdir(join(vaultRoot, "03-资源"), { recursive: true });
  await writeFile(join(vaultRoot, movedTo), updatedMd, "utf8");
  await rm(join(vaultRoot, movedFrom), { force: true });
  assert.equal(await store.handleExternalRename(movedFrom, movedTo), true);

  // Rename board -> managed notes move to new board folder, user-moved note stays in 03-资源/ with updated relative attachment path
  const renameBoardRes = await store.execute(
    cmd(
      { type: "board.rename", id: snap.boards[0].id, title: "工作台主画板" },
      { [`board:${snap.boards[0].id}`]: snap.boards[0].revision },
    ),
  );
  assert.equal(renameBoardRes.status, "committed");
  const renamedBoardDir = join(vaultRoot, "Youjula Workbench/画板/工作台主画板");
  const renamedBoardFiles = await readdir(renamedBoardDir);
  assert.ok(renamedBoardFiles.includes("多图视觉参考卡片 · 创意工作台方案.md"));
  assert.equal(
    store.getSourceNotePath("src-link-single"),
    "03-资源/Obsidian React 宿主指南（已改名）.md",
  );
  const archivedContent = await readFile(join(vaultRoot, "03-资源/Obsidian React 宿主指南（已改名）.md"), "utf8");
  assert.match(archivedContent, /^board: "工作台主画板"/m);
  assert.match(archivedContent, /\.\.\/Youjula%20Workbench\/attachments\/[a-f0-9]{64}\.png/);

  // 4) Deleting placement preserves Source, .md note, and local attachments
  const snapBeforeDelete = store.snapshot();
  const board = snapBeforeDelete.boards[0];
  const singlePlacement = snapBeforeDelete.placements.find((p) => p.sourceId === "src-link-single");
  const delRes = await store.execute(
    cmd(
      {
        type: "layout.patch",
        boardId: board.id,
        removePlacements: [singlePlacement.id],
      },
      { [`board:${board.id}`]: board.revision },
    ),
  );
  assert.equal(delRes.status, "committed");
  assert.ok(store.snapshot().sources.some((s) => s.id === "src-link-single"));
  assert.equal(
    await stat(join(vaultRoot, "03-资源/Obsidian React 宿主指南（已改名）.md")).then((s) =>
      s.isFile(),
    ),
    true,
  );
  const attachmentsAfterDelete = await readdir(join(vaultRoot, "Youjula Workbench/attachments"));
  assert.equal(attachmentsAfterDelete.length, 5);

  // 5) Reject source.update with dangling/missing attachment ID
  const fakeHash = "0".repeat(64);
  const danglingRes = await store.execute(
    cmd(
      {
        type: "source.update",
        id: singleSrc.id,
        title: "Obsidian React 宿主指南（已改名）",
        text: singleVer.text,
        link: {
          ...singleVer.link,
          coverId: fakeHash,
          imageIds: [fakeHash],
        },
      },
      { [`source:${singleSrc.id}`]: singleSrc.revision + 1 },
    ),
  );
  assert.equal(danglingRes.status, "rejected");
  assert.match(danglingRes.error, /附件缺失/);

  // 6) Concurrent putPreviewImage + execute serialize cleanly without corrupting state.json
  const makePng = (b) =>
    new Uint8Array([
      137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0,
      0, 0, 1, 8, 6, 0, 0, 0, 31, 21, 196, 137, 0, 0, 0, 13, 73, 68, 65, 84, 120,
      156, 99, b, 207, 192, 80, 15, 0, 4, 133, 1, 128, 132, 169, 140, 194, 0, 0,
      0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
    ]);
  const [m1, m2, createNoteRes] = await Promise.all([
    store.putPreviewImage(makePng(248), "c1.png"),
    store.putPreviewImage(makePng(249), "c2.png"),
    store.execute(
      cmd({
        type: "source.create",
        id: "src-concurrent-note",
        kind: "note",
        title: "并发保存测试",
        text: "正文",
      }),
    ),
  ]);
  assert.equal(createNoteRes.status, "committed");
  const parsedDiskState = JSON.parse(
    await readFile(join(vaultRoot, ".obsidian/plugins/youjula-workbench/state.json"), "utf8"),
  );
  assert.ok(parsedDiskState.attachments[m1.id]);
  assert.ok(parsedDiskState.attachments[m2.id]);
  assert.ok(parsedDiskState.snapshot.sources.some((s) => s.id === "src-concurrent-note"));

  // 7) layout.patch add placement -> undo (delete placement) -> undo of undo (redo restores placement)
  const snapForRedo = store.snapshot();
  const redoBoard = snapForRedo.boards[0];
  const dupPlacement = {
    id: "place-redo-dup",
    boardId: redoBoard.id,
    sourceId: "src-concurrent-note",
    x: 420,
    y: 420,
    w: 300,
    h: 200,
  };
  const addPlaceCmd = cmd(
    {
      type: "layout.patch",
      boardId: redoBoard.id,
      placements: [dupPlacement],
    },
    {
      [`board:${redoBoard.id}`]: redoBoard.revision,
      "source:src-concurrent-note": 1,
    },
  );
  const addRes = await store.execute(addPlaceCmd);
  assert.equal(addRes.status, "committed");

  const undoAddCmd = cmd(
    { type: "undo", targetId: addPlaceCmd.commandId },
    { [`board:${redoBoard.id}`]: addRes.revisions[`board:${redoBoard.id}`] },
  );
  const undoAddRes = await store.execute(undoAddCmd);
  assert.equal(undoAddRes.status, "committed");
  assert.equal(
    store.snapshot().placements.some((p) => p.id === "place-redo-dup"),
    false,
  );

  const redoAddRes = await store.execute(
    cmd(
      { type: "undo", targetId: undoAddCmd.commandId },
      { [`board:${redoBoard.id}`]: undoAddRes.revisions[`board:${redoBoard.id}`] },
    ),
  );
  assert.equal(redoAddRes.status, "committed");
  const reloadedRedo = new VaultStore(createDiskVaultPort(vaultRoot), {
    statePath: ".obsidian/plugins/youjula-workbench/state.json",
    notesRootDir: "Youjula Workbench/画板",
    attachmentsDir: "Youjula Workbench/attachments",
  });
  await reloadedRedo.load();
  assert.equal(
    reloadedRedo.snapshot().placements.some((p) => p.id === "place-redo-dup"),
    true,
  );

  // 8) Legacy Youjula Workbench/state.json auto-migrates to hidden plugin statePath
  const legacyVault = join(tempDir, "vault-legacy-migrate");
  await mkdir(join(legacyVault, "Youjula Workbench"), { recursive: true });
  await writeFile(
    join(legacyVault, "Youjula Workbench/state.json"),
    JSON.stringify(parsedDiskState, null, 2),
    "utf8",
  );
  const migratedStore = new VaultStore(createDiskVaultPort(legacyVault), {
    statePath: ".obsidian/plugins/youjula-workbench/state.json",
    legacyStatePath: "Youjula Workbench/state.json",
    notesRootDir: "Youjula Workbench/画板",
    attachmentsDir: "Youjula Workbench/attachments",
  });
  await migratedStore.load();
  assert.equal(migratedStore.snapshot().boards.length, 1);
  assert.equal(
    await stat(join(legacyVault, ".obsidian/plugins/youjula-workbench/state.json")).then((s) =>
      s.isFile(),
    ),
    true,
  );
  await assert.rejects(() => stat(join(legacyVault, "Youjula Workbench/state.json")));
});

test("answer.excerpt atomically creates AI citation card and markdown note, and undo/redo stays consistent", async () => {
  const vaultRoot = join(tempDir, "vault-answer-excerpt");
  const store = new VaultStore(createDiskVaultPort(vaultRoot), {
    statePath: ".obsidian/plugins/youjula-workbench/state.json",
    notesRootDir: "Youjula Workbench/画板",
    attachmentsDir: "Youjula Workbench/attachments",
  });
  await ensureStarterBoard(store);

  const beforeSnap = store.snapshot();
  const board = beforeSnap.boards[0];
  const boardDir = join(vaultRoot, "Youjula Workbench/画板", board.title);
  const srcId = "src-ai-excerpt-1";
  const placeId = "place-ai-excerpt-1";
  const quoteText = "01 最小闭环：只发送显式选中的画布卡片，不支持静默扫描全库。";

  const excerptCmd = cmd(
    {
      type: "answer.excerpt",
      id: srcId,
      title: "AI 摘录 · 最小闭环",
      workspaceId: store.workspaceId,
      threadId: "thread-test-1",
      placement: {
        id: placeId,
        boardId: board.id,
        sourceId: srcId,
        x: 920,
        y: 120,
        w: 320,
        h: 220,
      },
      citation: {
        kind: "ai-excerpt",
        messageId: "msg-test-1",
        snapshotId: "snap-test-1",
        taskId: "task-test-1",
        anchor: { start: 0, end: quoteText.length },
        text: quoteText,
      },
    },
    { [`board:${board.id}`]: board.revision },
  );

  const res = await store.execute(excerptCmd);
  assert.equal(res.status, "committed");
  assert.equal(res.revisions[`source:${srcId}`], 1);
  assert.equal(store.snapshot().placements.some((p) => p.id === placeId), true);

  const mdPath = join(boardDir, "AI 摘录 · 最小闭环.md");
  const mdText = await readFile(mdPath, "utf8");
  assert.match(mdText, /^type: "citation"$/m);
  assert.match(mdText, /^status: "已摘录"$/m);
  assert.match(mdText, /^> 01 最小闭环/m);

  // Undo removes placement, source, and generated markdown file
  const undoCmd = cmd(
    { type: "undo", targetId: excerptCmd.commandId },
    {
      [`board:${board.id}`]: res.revisions[`board:${board.id}`],
      [`source:${srcId}`]: 1,
    },
  );
  const undoRes = await store.execute(undoCmd);
  assert.equal(undoRes.status, "committed");
  assert.equal(store.snapshot().placements.some((p) => p.id === placeId), false);
  await assert.rejects(() => stat(mdPath));

  // Redo restores both placement and markdown file inside the board subfolder
  const redoRes = await store.execute(
    cmd(
      { type: "undo", targetId: undoCmd.commandId },
      { [`board:${board.id}`]: undoRes.revisions[`board:${board.id}`] },
    ),
  );
  assert.equal(redoRes.status, "committed");
  assert.equal(store.snapshot().placements.some((p) => p.id === placeId), true);
  assert.equal(await stat(mdPath).then((s) => s.isFile()), true);
});

test("view.set uses fast debounced persistence to view-state.json without writing state.json", async () => {
  const vaultRoot = join(tempDir, "vault-view-prune");
  const stateRel = ".obsidian/plugins/youjula-workbench/state.json";
  const viewRel = ".obsidian/plugins/youjula-workbench/view-state.json";
  const stateFile = join(vaultRoot, stateRel);
  const viewFile = join(vaultRoot, viewRel);
  const basePort = createDiskVaultPort(vaultRoot);
  let stateWriteCount = 0;
  let viewWriteCount = 0;
  const port = {
    ...basePort,
    async writeText(rel, content) {
      if (rel === stateRel) stateWriteCount++;
      if (rel === viewRel) viewWriteCount++;
      return basePort.writeText(rel, content);
    },
  };
  const store1 = new VaultStore(port, {
    statePath: stateRel,
    notesRootDir: "Youjula Workbench/画板",
    attachmentsDir: "Youjula Workbench/attachments",
  });
  await ensureStarterBoard(store1);
  const board = store1.snapshot().boards[0];
  stateWriteCount = 0;
  viewWriteCount = 0;

  // Execute 35 consecutive view.set updates cleanly via fast path
  let expectedRev = 0;
  for (let i = 1; i <= 35; i++) {
    const res = await store1.execute(
      cmd(
        {
          type: "view.set",
          view: {
            id: `dev-1_${board.id}`,
            boardId: board.id,
            revision: expectedRev,
            x: i * 10,
            y: i * -5,
            zoom: 0.75,
            panel: { mode: "float", x: 100, y: 80, w: 420, h: 640, collapsed: false, ghost: false },
          },
        },
        { [`view:dev-1_${board.id}`]: expectedRev },
      ),
    );
    assert.equal(res.status, "committed");
    expectedRev = res.revisions[`view:dev-1_${board.id}`];
  }
  await store1.flushPendingSave();

  assert.equal(stateWriteCount, 0, "35 view.set calls must perform 0 writes to state.json");
  assert.equal(viewWriteCount, 1, "35 rapid view.set calls coalesce into 1 view-state.json write");
  const diskAfterViews = JSON.parse(await readFile(stateFile, "utf8"));
  const viewLedgerEntries = Object.values(diskAfterViews.ledger || {}).filter((entry) =>
    entry.changes?.every((ch) => ch.table === "views"),
  );
  assert.equal(viewLedgerEntries.length, 0, "view.set must not bloat state.json ledger");
  assert.deepEqual(diskAfterViews.snapshot.views, [], "state.json keeps compatible empty views array");

  const diskViewState = JSON.parse(await readFile(viewFile, "utf8"));
  assert.equal(diskViewState.schemaVersion, 1);
  const savedView = diskViewState.views.find((v) => v.id === `dev-1_${board.id}`);
  assert.equal(savedView?.x, 350);
  assert.equal(savedView?.revision, 35);

  // Inject legacy view ledger entries and verify load() prunes them from disk while keeping view-state.json
  diskAfterViews.ledger["legacy-view-1"] = {
    commandId: "legacy-view-1",
    fingerprint: "fp-1",
    result: { commandId: "legacy-view-1", generation: 1, status: "committed", revisions: {} },
    changes: [{ table: "views", id: `dev-1_${board.id}`, before: null, after: savedView }],
  };
  await writeFile(stateFile, JSON.stringify(diskAfterViews), "utf8");

  const store2 = new VaultStore(createDiskVaultPort(vaultRoot), {
    statePath: stateRel,
    notesRootDir: "Youjula Workbench/画板",
    attachmentsDir: "Youjula Workbench/attachments",
  });
  await store2.load();
  const prunedDisk = JSON.parse(await readFile(stateFile, "utf8"));
  assert.equal(Boolean(prunedDisk.ledger["legacy-view-1"]), false);
  assert.equal(store2.snapshot().views.find((v) => v.id === `dev-1_${board.id}`)?.x, 350);
  assert.equal(store2.getViewRevision(`dev-1_${board.id}`), 35);
});

test("VaultStore.execute rolls back all tables and derived maps on error without upfront snapshot clone", async () => {
  const vaultRoot = join(tempDir, "vault-rollback");
  const basePort = createDiskVaultPort(vaultRoot);
  let failMdWrites = false;
  const port = {
    ...basePort,
    async writeText(rel, content) {
      if (failMdWrites && rel.endsWith(".md")) {
        throw Error("Simulated disk write failure");
      }
      return basePort.writeText(rel, content);
    },
  };
  const store = new VaultStore(port, {
    statePath: ".obsidian/plugins/youjula-workbench/state.json",
    notesRootDir: "Youjula Workbench/画板",
    attachmentsDir: "Youjula Workbench/attachments",
  });
  await seedLegacyBoard(store);

  // Create an unplaced source (no sourceBoardIds entry yet) and move one existing note externally (populates sourceCustomDirs)
  const unplacedId = "src-unplaced-rollback";
  assert.equal(
    (
      await store.execute(
        cmd({
          type: "source.create",
          id: unplacedId,
          kind: "note",
          title: "未放置笔记",
          text: "用于验证回滚",
        }),
      )
    ).status,
    "committed",
  );
  const oldPath = store.getSourceNotePath("src-link-single");
  const movedPath = "03-资源/自定义目录卡片.md";
  await mkdir(join(vaultRoot, "03-资源"), { recursive: true });
  await writeFile(join(vaultRoot, movedPath), await readFile(join(vaultRoot, oldPath), "utf8"), "utf8");
  await rm(join(vaultRoot, oldPath), { force: true });
  assert.equal(await store.handleExternalRename(oldPath, movedPath), true);

  const beforeSnap = store.snapshot();
  const beforePaths = store.getAllSourceNotePaths();
  const board = beforeSnap.boards[0];
  const existingPlacement = beforeSnap.placements.find((p) => !p.frame && p.sourceId === "src-link-multi");
  const removablePlacement = beforeSnap.placements.find((p) => !p.frame && p.sourceId === "src-link-single");
  assert.ok(existingPlacement && removablePlacement);

  // 1) Mid-execution validation error after sourceBoardIds mutation rolls back cleanly
  const badFrameRes = await store.execute(
    cmd(
      {
        type: "layout.patch",
        boardId: board.id,
        placements: [
          {
            id: "place-bad-frame",
            boardId: board.id,
            sourceId: unplacedId,
            x: 100,
            y: 100,
            w: 300,
            h: 200,
            frameId: "missing-frame-id",
          },
        ],
      },
      { [`board:${board.id}`]: board.revision, [`source:${unplacedId}`]: 1 },
    ),
  );
  assert.equal(badFrameRes.status, "rejected");
  assert.deepEqual(store.snapshot(), beforeSnap);
  assert.deepEqual(store.getAllSourceNotePaths(), beforePaths);
  assert.equal(store.getSourceBoardTitle(unplacedId), undefined);

  // 2) Failure during syncSourceMarkdown after mutating placements, relations, boards & sourceBoardIds rolls back every table & map
  failMdWrites = true;
  const failDiskRes = await store.execute(
    cmd(
      {
        type: "layout.patch",
        boardId: board.id,
        placements: [
          {
            id: "place-new-rollback",
            boardId: board.id,
            sourceId: unplacedId,
            x: 700,
            y: 500,
            w: 320,
            h: 220,
          },
          { ...existingPlacement, x: existingPlacement.x + 99 },
        ],
        removePlacements: [removablePlacement.id],
      },
      { [`board:${board.id}`]: board.revision, [`source:${unplacedId}`]: 1 },
    ),
  );
  failMdWrites = false;
  assert.equal(failDiskRes.status, "rejected");
  assert.match(failDiskRes.error, /Simulated disk write failure/);
  assert.deepEqual(store.snapshot(), beforeSnap);
  assert.deepEqual(store.getAllSourceNotePaths(), beforePaths);
  assert.equal(store.getSourceBoardTitle(unplacedId), undefined);
  assert.equal(store.getSourceBoardTitle("src-link-single"), board.title);

  // 3) Failure during board.rename rolls back board title/revision & preserves custom dir
  failMdWrites = true;
  const failRenameRes = await store.execute(
    cmd(
      { type: "board.rename", id: board.id, title: "失败重命名画板" },
      { [`board:${board.id}`]: board.revision },
    ),
  );
  failMdWrites = false;
  assert.equal(failRenameRes.status, "rejected");
  assert.deepEqual(store.snapshot(), beforeSnap);
  assert.deepEqual(store.getAllSourceNotePaths(), beforePaths);
  assert.equal(store.getSourceNotePath("src-link-single"), movedPath);
});

test("VaultStore direct methods match handleFetch contract, strip undefined keys, and isolate snapshot", async () => {
  const vaultRoot = join(tempDir, "vault-direct");
  const store = new VaultStore(createDiskVaultPort(vaultRoot), {
    statePath: ".obsidian/plugins/youjula-workbench/state.json",
    notesRootDir: "Youjula Workbench/画板",
    attachmentsDir: "Youjula Workbench/attachments",
  });
  await ensureStarterBoard(store);

  const sessionDirect = await store.getSessionInfo();
  const sessionHttp = await (await store.handleFetch("/api/session")).json();
  assert.deepEqual(sessionDirect, sessionHttp);

  assert.equal(
    (
      await store.execute(
        cmd({
          type: "source.create",
          id: "src-direct-1",
          kind: "note",
          title: "直连命令笔记",
          text: "正文",
        }),
      )
    ).status,
    "committed",
  );

  const board = store.snapshot().boards[0];
  const directCmd = cmd(
    {
      type: "layout.patch",
      boardId: board.id,
      placements: [
        {
          id: "place-direct-1",
          boardId: board.id,
          sourceId: "src-direct-1",
          x: 420,
          y: 260,
          w: 320,
          h: 220,
          frameId: undefined,
        },
      ],
    },
    { [`board:${board.id}`]: board.revision, "source:src-direct-1": 1 },
  );

  const directRes = await store.executeCommandDirect(directCmd);
  assert.equal(directRes.status, 200);
  assert.equal(directRes.payload.status, "committed");

  const storedPlacement = store.snapshot().placements.find((p) => p.id === "place-direct-1");
  assert.ok(storedPlacement);
  assert.equal(Object.hasOwn(storedPlacement, "frameId"), false);

  const directLookup = await store.getCommandResult(directCmd.commandId);
  const httpLookup = await (await store.handleFetch(`/api/commands/${directCmd.commandId}`)).json();
  assert.deepEqual(directLookup, httpLookup);

  const invalidDirect = await store.executeCommandDirect({});
  const invalidHttpRes = await store.handleFetch("/api/commands", {
    method: "POST",
    body: "{}",
  });
  assert.equal(invalidDirect.status, invalidHttpRes.status);
  assert.deepEqual(invalidDirect.payload, await invalidHttpRes.json());

  // Verify snapshot() returns isolated copies
  const isolated = store.snapshot();
  isolated.views.push({
    id: "mutated-view",
    boardId: board.id,
    revision: 0,
    x: 0,
    y: 0,
    zoom: 1,
    panel: { mode: "float", x: 0, y: 0, w: 300, h: 400, collapsed: true, ghost: false },
  });
  isolated.placements[0].x = 999999;
  const fresh = store.snapshot();
  assert.equal(fresh.views.some((v) => v.id === "mutated-view"), false);
  assert.notEqual(fresh.placements[0].x, 999999);
});

test("VaultStore preview byte LRU cache avoids redundant disk reads, evicts oldest at cap, and clears on reload/updateDirectories", async () => {
  const vaultRoot = join(tempDir, "vault-preview-lru");
  const basePort = createDiskVaultPort(vaultRoot);
  let binaryReadCount = 0;
  const port = {
    ...basePort,
    async readBinary(rel) {
      binaryReadCount++;
      return basePort.readBinary(rel);
    },
  };
  const store = new VaultStore(port, {
    statePath: ".obsidian/plugins/youjula-workbench/state.json",
    notesRootDir: "Youjula Workbench/画板",
    attachmentsDir: "Youjula Workbench/attachments",
  });
  await store.load();

  const makePng = (b) =>
    new Uint8Array([
      137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0,
      0, 0, 1, 8, 6, 0, 0, 0, 31, 21, 196, 137, 0, 0, 0, 13, 73, 68, 65, 84, 120,
      156, 99, b, 207, 192, 80, 15, 0, 4, 133, 1, 128, 132, 169, 140, 194, 0, 0,
      0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
    ]);

  const ids = [];
  for (let i = 0; i < 34; i++) {
    const meta = await store.putPreviewImage(makePng(100 + i), `p${i}.png`);
    ids.push(meta.id);
  }
  assert.equal(binaryReadCount, 0);

  // First read hits disk; subsequent handleFetch calls hit LRU cache
  const first = await store.readAttachment(ids[0]);
  assert.equal(binaryReadCount, 1);
  const res1 = await store.handleFetch(`/api/attachments/${ids[0]}/preview`);
  assert.equal(res1.status, 200);
  assert.deepEqual(new Uint8Array(await res1.arrayBuffer()), first.bytes);
  const res2 = await store.handleFetch(`/api/link-covers/${ids[0]}/preview`);
  assert.equal(res2.status, 200);
  assert.deepEqual(new Uint8Array(await res2.arrayBuffer()), first.bytes);
  assert.equal(binaryReadCount, 1);

  // Fill remaining 33 distinct items (LRU cap is 32, so ids[0] and ids[1] get evicted)
  for (let i = 1; i < ids.length; i++) {
    await store.readAttachment(ids[i]);
  }
  assert.equal(binaryReadCount, 34);

  // Reading most-recent item stays cached
  await store.readAttachment(ids[33]);
  assert.equal(binaryReadCount, 34);

  // Reading evicted oldest item triggers disk read
  await store.readAttachment(ids[0]);
  assert.equal(binaryReadCount, 35);

  // updateDirectories() clears LRU cache
  store.updateDirectories(store.notesRootDir, store.attachmentsDir);
  await store.readAttachment(ids[0]);
  assert.equal(binaryReadCount, 36);

  // reload() clears LRU cache
  await store.reload();
  await store.readAttachment(ids[0]);
  assert.equal(binaryReadCount, 37);
});

test("VaultStore trash records only explicit deletes, deduplicates undo, restores cleanly, and audits orphan notes on empty", async () => {
  const vaultRoot = join(tempDir, "vault-trash-lifecycle");
  const basePort = createDiskVaultPort(vaultRoot);
  const trashedPaths = [];
  const invalidatedPaths = [];
  const port = {
    ...basePort,
    async trash(rel) {
      trashedPaths.push(rel);
      await basePort.remove(rel);
    },
  };
  const store = new VaultStore(port, {
    statePath: ".obsidian/plugins/youjula-workbench/state.json",
    notesRootDir: "Youjula Workbench/画板",
    attachmentsDir: "Youjula Workbench/attachments",
  });
  store.setPathInvalidator((p) => invalidatedPaths.push(p));
  await store.load();

  const b1 = { id: "board-t1", title: "垃圾桶测试板" };
  const commit = async (command) => {
    const res = await store.execute(command);
    assert.equal(res.status, "committed", res.error);
    return res;
  };
  await commit(cmd({ type: "board.create", id: b1.id, title: b1.title }));
  for (const [sid, title] of [
    ["src-1", "笔记一"],
    ["src-2", "多引用笔记"],
    ["src-3", "待整理测试"],
    ["src-4", "撤回上画布测试"],
    ["src-5", "外部归档笔记"],
    ["src-6", "孤立可清笔记"],
  ]) {
    await commit(
      cmd({ type: "source.create", id: sid, kind: "note", title, text: `${title}正文` }),
    );
  }
  await commit(
    cmd(
      {
        type: "layout.patch",
        boardId: b1.id,
        placements: [
          { id: "pl-1", boardId: b1.id, sourceId: "src-1", x: 100, y: 120, w: 300, h: 180 },
          { id: "pl-2", boardId: b1.id, sourceId: "src-2", x: 460, y: 120, w: 300, h: 180 },
          { id: "pl-3", boardId: b1.id, sourceId: "src-3", x: 100, y: 340, w: 300, h: 180 },
          { id: "pl-4", boardId: b1.id, sourceId: "src-4", x: 460, y: 340, w: 300, h: 180 },
          { id: "pl-5", boardId: b1.id, sourceId: "src-5", x: 100, y: 560, w: 300, h: 180 },
          { id: "pl-6", boardId: b1.id, sourceId: "src-6", x: 460, y: 560, w: 300, h: 180 },
          { id: "fr-1", boardId: b1.id, sourceId: "", frame: { schemaVersion: 1, title: "解组框" }, x: 60, y: 80, w: 420, h: 280 },
        ],
        relations: [
          { id: "rel-1", boardId: b1.id, from: "pl-1", to: "pl-2", fromPort: "out", toPort: "in" },
        ],
      },
      {
        "board:board-t1": 0,
        "source:src-1": 1,
        "source:src-2": 1,
        "source:src-3": 1,
        "source:src-4": 1,
        "source:src-5": 1,
        "source:src-6": 1,
      },
    ),
  );

  // Move src-5 note outside workbench root and register external rename
  const s5Path = store.getSourceNotePath("src-5");
  assert.ok(s5Path);
  const externalPath = "03-归档/外部归档笔记.md";
  await port.rename(s5Path, externalPath);
  assert.equal(await store.handleExternalRename(s5Path, externalPath), true);

  // Bad trashReason rejected
  const badRes = await store.execute(
    cmd(
      {
        type: "layout.patch",
        boardId: b1.id,
        removePlacements: ["pl-1"],
        trashReason: "bogus",
      },
      { "board:board-t1": 1 },
    ),
  ).catch((e) => ({ status: "error", error: String(e) }));
  assert.equal(badRes.status, "error");

  // Non-delete reasons must NOT record into Trash
  await commit(
    cmd(
      { type: "layout.patch", boardId: b1.id, removePlacements: ["pl-3"], trashReason: "stash" },
      { "board:board-t1": 1 },
    ),
  );
  await commit(
    cmd(
      { type: "layout.patch", boardId: b1.id, removePlacements: ["pl-4"], trashReason: "revert" },
      { "board:board-t1": 2 },
    ),
  );
  await commit(
    cmd(
      { type: "layout.patch", boardId: b1.id, removePlacements: ["fr-1"], trashReason: "ungroup" },
      { "board:board-t1": 3 },
    ),
  );
  assert.equal((await store.listTrash()).length, 0);

  // Explicit delete DOES record into Trash while preserving .md on disk
  const delCmdId = "cmd-delete-p1";
  await commit({
    commandId: delCmdId,
    generation: 1,
    expected: { "board:board-t1": 4 },
    action: {
      type: "layout.patch",
      boardId: b1.id,
      removePlacements: ["pl-1"],
      trashReason: "delete",
    },
  });
  assert.equal(trashNotesRootDir("Youjula Workbench/画板"), "Youjula Workbench/回收站");
  assert.equal(trashNotesRootDir("Boards"), "Boards/回收站");

  let trash = await store.listTrash();
  assert.equal(trash.length, 1);
  assert.equal(trash[0].placement.id, "pl-1");
  assert.equal(trash[0].relations.length, 1);
  const s1BoardPath = store.getSourceNotePath("src-1");
  assert.ok(s1BoardPath && s1BoardPath.includes("/回收站/"), `Deleted orphan note must move into 回收站/, got ${s1BoardPath}`);
  assert.equal(await port.exists(s1BoardPath), true);

  // Ctrl+Z undo deduplicates matching placement out of Trash, moves .md back to board folder, and restores relation
  await commit(cmd({ type: "undo", targetId: delCmdId }, { "board:board-t1": 5 }));
  assert.equal((await store.listTrash()).length, 0);
  const s1RestoredPathByUndo = store.getSourceNotePath("src-1");
  assert.ok(s1RestoredPathByUndo && s1RestoredPathByUndo.includes("/画板/"), `Undo must move note back into 画板/, got ${s1RestoredPathByUndo}`);
  assert.equal(await port.exists(s1BoardPath), false);
  assert.equal(await port.exists(s1RestoredPathByUndo), true);
  assert.equal(store.snapshot().placements.some((p) => p.id === "pl-1"), true);
  assert.equal(store.snapshot().relations.some((r) => r.id === "rel-1"), true);

  // Re-delete pl-1 (moves to 回收站) then restore from Trash drawer (moves back to 画板)
  await commit(
    cmd(
      { type: "layout.patch", boardId: b1.id, removePlacements: ["pl-1"], trashReason: "delete" },
      { "board:board-t1": 6 },
    ),
  );
  trash = await store.listTrash();
  assert.equal(trash.length, 1);
  const s1TrashAgain = store.getSourceNotePath("src-1");
  assert.ok(s1TrashAgain && s1TrashAgain.includes("/回收站/"));
  const restored = await store.restoreTrash(trash[0].trashId, b1.id);
  assert.equal(restored.placementId, "pl-1");
  assert.ok(
    Array.isArray(restored.invalidatedCommandIds) &&
      restored.invalidatedCommandIds.length > 0,
  );
  assert.equal((await store.listTrash()).length, 0);
  const s1Path = store.getSourceNotePath("src-1");
  assert.ok(s1Path && s1Path.includes("/画板/"), `restoreTrash must move note back into 画板/, got ${s1Path}`);
  assert.equal(await port.exists(s1TrashAgain), false);
  assert.equal(await port.exists(s1Path), true);
  const snapAfterRestore = store.snapshot();
  const p1Restored = snapAfterRestore.placements.find((p) => p.id === "pl-1");
  assert.equal(p1Restored?.x, 100);
  assert.equal(p1Restored?.y, 120);
  assert.equal(snapAfterRestore.relations.some((r) => r.id === "rel-1"), true);

  // Cross-board fallback & placement ID collision remap when restoring from Trash
  await commit(cmd({ type: "board.create", id: "board-t2", title: "二号板" }));
  await commit(
    cmd(
      {
        type: "layout.patch",
        boardId: "board-t2",
        placements: [
          { id: "pl-2b", boardId: "board-t2", sourceId: "src-2", x: 80, y: 80, w: 300, h: 180 },
        ],
      },
      { "board:board-t2": 0, "source:src-2": 1 },
    ),
  );
  await commit(
    cmd(
      {
        type: "layout.patch",
        boardId: b1.id,
        removePlacements: ["pl-1"],
        trashReason: "delete",
      },
      { "board:board-t1": 8 },
    ),
  );
  await commit(
    cmd(
      {
        type: "layout.patch",
        boardId: b1.id,
        placements: [
          { id: "pl-1", boardId: b1.id, sourceId: "src-1", x: 20, y: 20, w: 280, h: 140 },
        ],
      },
      { "board:board-t1": 9, "source:src-1": 1 },
    ),
  );
  const collidedTrash = await store.listTrash();
  assert.equal(collidedTrash.length, 1);
  const remapped = await store.restoreTrash(collidedTrash[0].trashId, b1.id);
  assert.notEqual(remapped.placementId, "pl-1");
  assert.equal(
    store.snapshot().placements.some((p) => p.id === remapped.placementId),
    true,
  );

  // Delete pl-2 (shared across boards), pl-5 (external custom dir), pl-6 (orphan internal -> moves to 回收站)
  const s6OrigBoardPath = store.getSourceNotePath("src-6");
  assert.ok(s6OrigBoardPath && s6OrigBoardPath.includes("/画板/"));
  await commit(
    cmd(
      {
        type: "layout.patch",
        boardId: b1.id,
        removePlacements: ["pl-2", "pl-5", "pl-6"],
        trashReason: "delete",
      },
      { "board:board-t1": 11 },
    ),
  );
  assert.equal((await store.listTrash()).length, 3);
  const s6InTrashBeforeKeep = store.getSourceNotePath("src-6");
  assert.ok(s6InTrashBeforeKeep && s6InTrashBeforeKeep.includes("/回收站/"));
  assert.equal(await port.exists(s6OrigBoardPath), false);
  assert.equal(await port.exists(s6InTrashBeforeKeep), true);

  // Empty without purge moves kept orphan note back from 回收站/ to 画板/
  const keepRes = await store.emptyTrash({ trashOrphanNotes: false });
  assert.equal(keepRes.clearedCount, 3);
  assert.equal(keepRes.trashedVaultFiles, 0);
  assert.equal(await port.exists(s1Path), true);
  assert.equal(await port.exists(s6InTrashBeforeKeep), false);
  assert.equal(await port.exists(s6OrigBoardPath), true);

  // Re-insert & delete pl-2-re/pl-5-re/pl-6-re then purge orphans from 回收站/
  await commit(
    cmd(
      {
        type: "layout.patch",
        boardId: b1.id,
        placements: [
          { id: "pl-2-re", boardId: b1.id, sourceId: "src-2", x: 10, y: 10, w: 280, h: 160 },
          { id: "pl-5-re", boardId: b1.id, sourceId: "src-5", x: 10, y: 200, w: 280, h: 160 },
          { id: "pl-6-re", boardId: b1.id, sourceId: "src-6", x: 10, y: 400, w: 280, h: 160 },
        ],
      },
      {
        "board:board-t1": 12,
        "source:src-2": 1,
        "source:src-5": 1,
        "source:src-6": 1,
      },
    ),
  );
  await commit(
    cmd(
      {
        type: "layout.patch",
        boardId: b1.id,
        removePlacements: ["pl-2-re", "pl-5-re", "pl-6-re"],
        trashReason: "delete",
      },
      { "board:board-t1": 13 },
    ),
  );

  const s2Path = store.getSourceNotePath("src-2");
  const s6Path = store.getSourceNotePath("src-6");
  assert.ok(s2Path && s2Path.includes("/画板/"), "Multi-board note must stay in 画板/");
  assert.ok(s6Path && s6Path.includes("/回收站/"), "Deleted orphan note must be inside 回收站/");
  const s5Current = store.getSourceNotePath("src-5");
  assert.equal(s5Current, externalPath);
  invalidatedPaths.length = 0;
  const purgeRes = await store.emptyTrash({ trashOrphanNotes: true });
  assert.equal(purgeRes.clearedCount, 3);
  assert.equal(purgeRes.trashedVaultFiles, 1);
  assert.equal(purgeRes.protectedCustomNotes, 1);
  assert.ok(
    Array.isArray(purgeRes.purgedCommandIds) &&
      purgeRes.purgedCommandIds.length > 0,
  );
  assert.deepEqual(trashedPaths, [s6Path]);
  assert.deepEqual(invalidatedPaths, [s6Path]);
  assert.equal(await port.exists(s2Path), true, "Multi-board note must not be trashed");
  assert.equal(await port.exists(externalPath), true, "Custom-dir note must be protected");
  assert.equal(await port.exists(s6Path), false, "Orphan note must be moved to .trash");
  assert.equal(store.snapshot().sources.some((s) => s.id === "src-6"), false);
  assert.equal(store.snapshot().versions.some((v) => v.sourceId === "src-6"), false);
  const stateAfterPurge = JSON.parse(
    await port.readText(".obsidian/plugins/youjula-workbench/state.json"),
  );
  assert.equal(
    Object.keys(stateAfterPurge.ledger || {}).some((id) =>
      purgeRes.purgedCommandIds.includes(id),
    ),
    false,
    "Purged ledger commands must be deleted from state.json",
  );

  // Externally moving a managed note to the vault root (`""` custom dir) must still protect it
  await commit(
    cmd({ type: "source.create", id: "src-root", kind: "note", title: "根目录归档", text: "根目录保留" }),
  );
  await commit(
    cmd(
      {
        type: "layout.patch",
        boardId: b1.id,
        placements: [
          { id: "pl-root", boardId: b1.id, sourceId: "src-root", x: 10, y: 10, w: 280, h: 140 },
        ],
      },
      { "board:board-t1": 14, "source:src-root": 1 },
    ),
  );
  const rootOrigPath = store.getSourceNotePath("src-root");
  assert.ok(rootOrigPath);
  const vaultRootPath = "根目录外部归档.md";
  await port.rename(rootOrigPath, vaultRootPath);
  assert.equal(await store.handleExternalRename(rootOrigPath, vaultRootPath), true);
  assert.equal(stateAfterPurge.sourceCustomDirs?.["src-root"], undefined);
  await commit(
    cmd(
      {
        type: "layout.patch",
        boardId: b1.id,
        removePlacements: ["pl-root"],
        trashReason: "delete",
      },
      { "board:board-t1": 15 },
    ),
  );
  const rootPurgeRes = await store.emptyTrash({ trashOrphanNotes: true });
  assert.equal(rootPurgeRes.clearedCount, 1);
  assert.equal(rootPurgeRes.protectedCustomNotes, 1);
  assert.equal(rootPurgeRes.trashedVaultFiles, 0);
  assert.equal(
    await port.exists(vaultRootPath),
    true,
    "Vault-root externally moved note (empty string custom dir) must be protected",
  );

  // Verify load() prunes trash entries > 30 days and caps at 200 entries
  const persistedRaw = JSON.parse(
    await port.readText(".obsidian/plugins/youjula-workbench/state.json"),
  );
  const nowIso = new Date().toISOString();
  persistedRaw.trashedPlacements = [
    {
      trashId: "old-entry",
      boardId: b1.id,
      boardTitle: b1.title,
      placement: { id: "pl-old", boardId: b1.id, sourceId: "src-1", x: 0, y: 0, w: 200, h: 120 },
      relations: [],
      sourceKind: "note",
      title: "过期条目",
      deletedAt: "2020-01-01T00:00:00.000Z",
    },
    ...Array.from({ length: 205 }, (_, idx) => ({
      trashId: `fresh-${idx}`,
      boardId: b1.id,
      boardTitle: b1.title,
      placement: { id: `pl-cap-${idx}`, boardId: b1.id, sourceId: "src-1", x: 10, y: 10, w: 200, h: 120 },
      relations: [],
      sourceKind: "note",
      title: `条目 ${idx}`,
      deletedAt: nowIso,
    })),
  ];
  await port.writeText(
    ".obsidian/plugins/youjula-workbench/state.json",
    JSON.stringify(persistedRaw, null, 2),
  );
  await store.reload();
  const prunedList = await store.listTrash();
  assert.equal(prunedList.length, 200);
  assert.equal(prunedList.some((item) => item.trashId === "old-entry"), false);
});

test("VaultStore.restoreTrashedPlacement reflows parent column when restoring member", async () => {
  const vaultDir = join(tempDir, "trash-column-reflow-vault");
  const store = new VaultStore(createDiskVaultPort(vaultDir), {
    statePath: ".obsidian/plugins/youjula-workbench/state.json",
    notesRootDir: "Youjula Workbench/画板",
    attachmentsDir: "Youjula Workbench/attachments",
  });
  await store.ensureLoaded();

  const exec = async (action, expected = {}) => {
    const res = await store.execute({
      commandId: globalThis.crypto.randomUUID(),
      generation: 1,
      expected,
      action,
    });
    assert.equal(res.status, "committed", `Command ${action.type} failed: ${res.error}`);
    return res;
  };

  await exec({ type: "board.create", id: "b-col", title: "分栏回收站" });
  await exec(
    {
      type: "layout.patch",
      boardId: "b-col",
      placements: [
        {
          id: "col-1",
          boardId: "b-col",
          sourceId: "",
          frame: { schemaVersion: 1, title: "分栏列", layout: "column" },
          x: 100,
          y: 100,
          w: 360,
          h: 420,
        },
      ],
    },
    { "board:b-col": 0 },
  );
  await exec({ type: "source.create", id: "s-col-a", kind: "note", title: "卡A", text: "A" });
  await exec({ type: "source.create", id: "s-col-b", kind: "note", title: "卡B", text: "B" });
  await exec(
    {
      type: "layout.patch",
      boardId: "b-col",
      placements: [
        { id: "p-col-a", boardId: "b-col", frameId: "col-1", sourceId: "s-col-a", x: 114, y: 156, w: 332, h: 180 },
        { id: "p-col-b", boardId: "b-col", frameId: "col-1", sourceId: "s-col-b", x: 114, y: 348, w: 332, h: 180 },
        { id: "col-1", boardId: "b-col", sourceId: "", frame: { schemaVersion: 1, title: "分栏列", layout: "column" }, x: 100, y: 100, w: 360, h: 444 },
      ],
    },
    { "board:b-col": 1, "source:s-col-a": 1, "source:s-col-b": 1 },
  );

  // Trash p-col-b and compact col-1 around p-col-a
  await exec(
    {
      type: "layout.patch",
      boardId: "b-col",
      removePlacements: ["p-col-b"],
      placements: [
        { id: "col-1", boardId: "b-col", sourceId: "", frame: { schemaVersion: 1, title: "分栏列", layout: "column" }, x: 100, y: 100, w: 360, h: 252 },
      ],
      trashReason: "delete",
    },
    { "board:b-col": 2 },
  );

  // Resize surviving sibling p-col-a + col-1 in a separate command (no mention of p-col-b)
  const siblingCmdId = globalThis.crypto.randomUUID();
  const sibRes = await store.execute({
    commandId: siblingCmdId,
    generation: 1,
    expected: { "board:b-col": 3 },
    action: {
      type: "layout.patch",
      boardId: "b-col",
      placements: [
        { id: "p-col-a", boardId: "b-col", frameId: "col-1", sourceId: "s-col-a", x: 114, y: 156, w: 332, h: 210 },
        { id: "col-1", boardId: "b-col", sourceId: "", frame: { schemaVersion: 1, title: "分栏列", layout: "column" }, x: 100, y: 100, w: 360, h: 282 },
      ],
    },
  });
  assert.equal(sibRes.status, "committed");

  const trashed = await store.listTrash();
  const entry = trashed.find((t) => t.placement.id === "p-col-b");
  assert.ok(entry);
  const restoreRes = await store.restoreTrash(entry.trashId, "b-col");
  assert.equal(
    restoreRes.invalidatedCommandIds.includes(siblingCmdId),
    true,
    "Restoring column member must invalidate reflowed parent/sibling ledger commands for Ctrl+Z safety",
  );

  const snap = store.snapshot();
  const col = snap.placements.find((p) => p.id === "col-1");
  const pa = snap.placements.find((p) => p.id === "p-col-a");
  const pb = snap.placements.find((p) => p.id === "p-col-b");
  assert.ok(col && pa && pb);
  assert.equal(pb.frameId, "col-1");
  assert.equal(pa.x, 114);
  assert.equal(pb.x, 114);
  assert.equal(pa.y, 156);
  assert.equal(pb.y, 374);
  assert.equal(col.h, 470);
});

test("cards.create atomically spawns multiple editable note cards and supports single-step undo and redo", async () => {
  const vaultRoot = join(tempDir, "vault-cards-create");
  const store = new VaultStore(createDiskVaultPort(vaultRoot), {
    statePath: ".obsidian/plugins/youjula-workbench/state.json",
    notesRootDir: "Youjula Workbench/画板",
    attachmentsDir: "Youjula Workbench/attachments",
  });
  await ensureStarterBoard(store);

  const beforeSnap = store.snapshot();
  const board = beforeSnap.boards[0];
  const boardDir = join(vaultRoot, "Youjula Workbench/画板", board.title);

  const createCmd = cmd(
    {
      type: "cards.create",
      boardId: board.id,
      items: [
        {
          id: "src-split-1",
          kind: "note",
          title: "AI 拆分卡一",
          text: "第一张拆分便签\n\n来源卡片：[[示例卡]]",
          placement: { id: "pl-split-1", boardId: board.id, sourceId: "src-split-1", x: 640, y: 120, w: 320, h: 220 },
        },
        {
          id: "src-split-2",
          kind: "note",
          title: "AI 拆分卡二",
          text: "第二张拆分便签\n\n来源卡片：[[示例卡]]",
          placement: { id: "pl-split-2", boardId: board.id, sourceId: "src-split-2", x: 988, y: 120, w: 320, h: 220 },
        },
      ],
    },
    { [`board:${board.id}`]: board.revision },
  );

  const createRes = await store.execute(createCmd);
  assert.equal(createRes.status, "committed");
  assert.equal(store.snapshot().placements.some((p) => p.id === "pl-split-1"), true);
  assert.equal(store.snapshot().placements.some((p) => p.id === "pl-split-2"), true);
  const filesCreated = await readdir(boardDir);
  assert.equal(filesCreated.some((f) => f.includes("AI 拆分卡一")), true);
  assert.equal(filesCreated.some((f) => f.includes("AI 拆分卡二")), true);

  const undoCmd = cmd(
    { type: "undo", targetId: createCmd.commandId },
    {
      [`board:${board.id}`]: createRes.revisions[`board:${board.id}`],
      "source:src-split-1": 1,
      "source:src-split-2": 1,
    },
  );
  const undoRes = await store.execute(undoCmd);
  assert.equal(undoRes.status, "committed");
  assert.equal(store.snapshot().placements.some((p) => p.id === "pl-split-1"), false);
  assert.equal(store.snapshot().placements.some((p) => p.id === "pl-split-2"), false);
  const filesAfterUndo = await readdir(boardDir);
  assert.equal(filesAfterUndo.some((f) => f.includes("AI 拆分卡一")), false);
  assert.equal(filesAfterUndo.some((f) => f.includes("AI 拆分卡二")), false);

  const redoRes = await store.execute(
    cmd(
      { type: "undo", targetId: undoCmd.commandId },
      { [`board:${board.id}`]: undoRes.revisions[`board:${board.id}`] },
    ),
  );
  assert.equal(redoRes.status, "committed");
  assert.equal(store.snapshot().placements.some((p) => p.id === "pl-split-1"), true);
  assert.equal(store.snapshot().placements.some((p) => p.id === "pl-split-2"), true);
  const filesAfterRedo = await readdir(boardDir);
  assert.equal(filesAfterRedo.some((f) => f.includes("AI 拆分卡一")), true);
  assert.equal(filesAfterRedo.some((f) => f.includes("AI 拆分卡二")), true);
});

test("VaultStore deduplicates concurrent ensureLoaded calls, exposes O(1) lookup helpers, and prunes unreferenced versions beyond 80-entry ledger", async () => {
  const vaultRoot = join(tempDir, "vault-perf-gc");
  const basePort = createDiskVaultPort(vaultRoot);
  const seedStore = new VaultStore(basePort, {
    statePath: ".obsidian/plugins/youjula-workbench/state.json",
    notesRootDir: "Youjula Workbench/画板",
    attachmentsDir: "Youjula Workbench/attachments",
  });
  await seedLegacyBoard(seedStore);

  let stateReadCount = 0;
  const countingPort = {
    ...basePort,
    async readText(rel) {
      if (rel === ".obsidian/plugins/youjula-workbench/state.json") {
        stateReadCount++;
      }
      return basePort.readText(rel);
    },
  };
  const concurrentStore = new VaultStore(countingPort, {
    statePath: ".obsidian/plugins/youjula-workbench/state.json",
    notesRootDir: "Youjula Workbench/画板",
    attachmentsDir: "Youjula Workbench/attachments",
  });
  await Promise.all([
    concurrentStore.ensureLoaded(),
    concurrentStore.ensureLoaded(),
    concurrentStore.ensureLoaded(),
  ]);
  assert.equal(stateReadCount, 1, "Concurrent ensureLoaded calls must share one state.json read");
  assert.equal(concurrentStore.hasBoards(), true);
  assert.equal(concurrentStore.hasBoard("board-starter-workbench"), true);
  assert.equal(concurrentStore.hasBoard("missing-board"), false);
  assert.equal(concurrentStore.getViewRevision("missing-view"), 0);

  const notePath = concurrentStore.getSourceNotePath("src-note-idea");
  assert.ok(notePath);
  assert.equal(concurrentStore.hasTrackedSourcePath(notePath), true);
  assert.equal(concurrentStore.hasTrackedSourcePath(notePath.toUpperCase()), true);
  assert.equal(concurrentStore.hasTrackedSourcePath("unrelated/note.md"), false);

  // Create a dedicated source and update it 85 times so early versions drop out of 80-entry ledger
  const srcId = "src-version-gc";
  await concurrentStore.execute(
    cmd({ type: "source.create", id: srcId, kind: "note", title: "版本清理笔记", text: "v0" }),
  );
  for (let rev = 1; rev <= 85; rev++) {
    const res = await concurrentStore.execute(
      cmd(
        { type: "source.update", id: srcId, title: "版本清理笔记", text: `v${rev}` },
        { [`source:${srcId}`]: rev },
      ),
    );
    assert.equal(res.status, "committed");
  }
  await concurrentStore.flushPendingSave();

  const stateJson = JSON.parse(
    await basePort.readText(".obsidian/plugins/youjula-workbench/state.json"),
  );
  const srcVersions = stateJson.snapshot.versions.filter((v) => v.sourceId === srcId);
  assert.ok(
    srcVersions.length < 86,
    `Expected unreferenced versions to be pruned below 86, got ${srcVersions.length}`,
  );
  assert.ok(srcVersions.some((v) => v.text === "v85"), "Current active version must be retained");
  assert.equal(srcVersions.some((v) => v.text === "v0"), false, "Evicted v0 should be pruned");

  // Most recent retained ledger entry can still undo cleanly
  const lastLedgerId = Object.keys(stateJson.ledger).at(-1);
  assert.ok(lastLedgerId);
  const undoRes = await concurrentStore.execute(
    cmd({ type: "undo", targetId: lastLedgerId }, { [`source:${srcId}`]: 86 }),
  );
  assert.equal(undoRes.status, "committed");
  const snapAfterUndo = concurrentStore.snapshot();
  const undoneSrc = snapAfterUndo.sources.find((s) => s.id === srcId);
  const undoneVer = snapAfterUndo.versions.find((v) => v.id === undoneSrc.versionId);
  assert.equal(undoneVer?.text, "v84");
});

test("VaultStore serializes concurrent execute mutations and rejects duplicate IDs inside cards.create", async () => {
  const vaultRoot = join(tempDir, "vault-mutex-and-dup-batch");
  const port = createDiskVaultPort(vaultRoot);
  const store = new VaultStore(port, {
    statePath: ".obsidian/plugins/youjula-workbench/state.json",
    notesRootDir: "Youjula Workbench/画板",
    attachmentsDir: "Youjula Workbench/attachments",
  });
  await ensureStarterBoard(store);
  const board = store.snapshot().boards[0];
  assert.ok(board);

  // Fire 5 parallel mutations simultaneously; commandQueue must serialize all commits cleanly
  const concurrentResults = await Promise.all(
    Array.from({ length: 5 }, (_, idx) =>
      store.execute(
        cmd({
          type: "source.create",
          id: `src-mutex-${idx}`,
          kind: "note",
          title: `并发测试 ${idx}`,
          text: `内容 ${idx}`,
        }),
      ),
    ),
  );
  assert.equal(concurrentResults.every((r) => r.status === "committed"), true);
  await store.flushPendingSave();

  const persisted = JSON.parse(
    await port.readText(".obsidian/plugins/youjula-workbench/state.json"),
  );
  for (let idx = 0; idx < 5; idx++) {
    assert.equal(
      persisted.snapshot.sources.some((s) => s.id === `src-mutex-${idx}`),
      true,
      `Missing concurrent source src-mutex-${idx} after flush`,
    );
  }

  // Intra-batch duplicate source ID in cards.create must be rejected cleanly
  await assert.rejects(
    store.execute(
      cmd(
        {
          type: "cards.create",
          boardId: board.id,
          items: [
            {
              id: "dup-src-id",
              kind: "note",
              title: "重复一",
              text: "A",
              placement: {
                id: "dup-plc-1",
                boardId: board.id,
                sourceId: "dup-src-id",
                x: 10,
                y: 10,
                w: 260,
                h: 160,
              },
            },
            {
              id: "dup-src-id",
              kind: "note",
              title: "重复二",
              text: "B",
              placement: {
                id: "dup-plc-2",
                boardId: board.id,
                sourceId: "dup-src-id",
                x: 300,
                y: 10,
                w: 260,
                h: 160,
              },
            },
          ],
        },
        { [`board:${board.id}`]: store.snapshot().boards[0].revision },
      ),
    ),
    /Duplicate batch card identity/,
  );
  assert.equal(
    store.snapshot().sources.some((s) => s.id === "dup-src-id"),
    false,
  );
});

test("Trash delete -> undo -> redo -> 2nd undo keeps state, trash drawer, and 回收站/ .md files in full sync; cards.create undo never enters trash", async () => {
  const vaultRoot = join(tempDir, "vault-trash-redo-sync");
  const port = createDiskVaultPort(vaultRoot);
  const store = new VaultStore(port, {
    statePath: ".obsidian/plugins/youjula-workbench/state.json",
    notesRootDir: "Youjula Workbench/画板",
    attachmentsDir: "Youjula Workbench/attachments",
  });
  await ensureStarterBoard(store);
  const board = store.snapshot().boards[0];

  const srcId = "src-redo-trash";
  const plcId = "plc-redo-trash";
  const createCmd = cmd(
    {
      type: "cards.create",
      boardId: board.id,
      items: [
        {
          id: srcId,
          kind: "note",
          title: "重做同步卡片",
          text: "重做删除恢复正文",
          placement: { id: plcId, boardId: board.id, sourceId: srcId, x: 40, y: 40, w: 260, h: 160 },
        },
      ],
    },
    { [`board:${board.id}`]: board.revision },
  );
  assert.equal((await store.execute(createCmd)).status, "committed");
  const boardNotePath = store.getSourceNotePath(srcId);
  assert.ok(boardNotePath && boardNotePath.includes("画板/") && (await port.exists(boardNotePath)));

  // 1. Delete placement -> moves to 回收站/ and appears in listTrash()
  const delCmd = cmd(
    {
      type: "layout.patch",
      boardId: board.id,
      removePlacements: [plcId],
      trashReason: "delete",
    },
    { [`board:${board.id}`]: store.snapshot().boards[0].revision },
  );
  assert.equal((await store.execute(delCmd)).status, "committed");
  assert.equal((await store.listTrash()).length, 1);
  const trashedPath = store.getSourceNotePath(srcId);
  assert.ok(trashedPath && trashedPath.includes("回收站/") && (await port.exists(trashedPath)));
  assert.equal(await port.exists(boardNotePath), false);

  // 2. Undo delete -> restores card to canvas, empties trash, moves .md back to 画板/
  const undoDelCmd = cmd(
    { type: "undo", targetId: delCmd.commandId },
    { [`board:${board.id}`]: store.snapshot().boards[0].revision },
  );
  assert.equal((await store.execute(undoDelCmd)).status, "committed");
  assert.equal((await store.listTrash()).length, 0);
  assert.equal(store.snapshot().placements.some((p) => p.id === plcId), true);
  assert.equal(await port.exists(trashedPath), false);
  assert.equal(await port.exists(boardNotePath), true);

  // 3. Redo delete -> removes card from canvas, re-adds to listTrash(), moves .md back to 回收站/
  const redoDelCmd = cmd(
    { type: "undo", targetId: undoDelCmd.commandId },
    { [`board:${board.id}`]: store.snapshot().boards[0].revision },
  );
  assert.equal((await store.execute(redoDelCmd)).status, "committed");
  assert.equal(store.snapshot().placements.some((p) => p.id === plcId), false);
  assert.equal((await store.listTrash()).length, 1);
  assert.equal(await port.exists(boardNotePath), false);
  const reTrashedPath = store.getSourceNotePath(srcId);
  assert.ok(reTrashedPath && reTrashedPath.includes("回收站/") && (await port.exists(reTrashedPath)));

  // 4. 2nd Undo -> restores back to canvas and 画板/ cleanly
  const undoRedoCmd = cmd(
    { type: "undo", targetId: redoDelCmd.commandId },
    { [`board:${board.id}`]: store.snapshot().boards[0].revision },
  );
  assert.equal((await store.execute(undoRedoCmd)).status, "committed");
  assert.equal((await store.listTrash()).length, 0);
  assert.equal(store.snapshot().placements.some((p) => p.id === plcId), true);
  assert.equal(await port.exists(boardNotePath), true);

  // 5. Undoing cards.create on a separate card never pollutes trash and deletes its .md
  const tmpSrc = "src-create-undo-only";
  const tmpCreateCmd = cmd(
    {
      type: "cards.create",
      boardId: board.id,
      items: [
        {
          id: tmpSrc,
          kind: "note",
          title: "临时创建撤销",
          text: "正文",
          placement: { id: "plc-create-undo-only", boardId: board.id, sourceId: tmpSrc, x: 90, y: 90, w: 260, h: 160 },
        },
      ],
    },
    { [`board:${board.id}`]: store.snapshot().boards[0].revision },
  );
  assert.equal((await store.execute(tmpCreateCmd)).status, "committed");
  const tmpPath = store.getSourceNotePath(tmpSrc);
  assert.ok(tmpPath && (await port.exists(tmpPath)));
  assert.equal(
    (
      await store.execute(
        cmd(
          { type: "undo", targetId: tmpCreateCmd.commandId },
          {
            [`board:${board.id}`]: store.snapshot().boards[0].revision,
            [`source:${tmpSrc}`]: 1,
          },
        ),
      )
    ).status,
    "committed",
  );
  assert.equal((await store.listTrash()).length, 0);
  assert.equal(await port.exists(tmpPath), false);
});

test("Startup auto-prune deletes expired >30d trash entries and orphan 回收站/ .md files while preserving sourceCustomDirs notes", async () => {
  const vaultRoot = join(tempDir, "vault-trash-prune-files");
  const port = createDiskVaultPort(vaultRoot);
  const statePath = ".obsidian/plugins/youjula-workbench/state.json";
  const store1 = new VaultStore(port, {
    statePath,
    notesRootDir: "Youjula Workbench/画板",
    attachmentsDir: "Youjula Workbench/attachments",
  });
  await ensureStarterBoard(store1);
  const board = store1.snapshot().boards[0];

  const expiredSid = "src-expired-trash";
  const expiredPid = "plc-expired-trash";
  const customSid = "src-expired-custom";
  const customPid = "plc-expired-custom";
  assert.equal(
    (
      await store1.execute(
        cmd(
          {
            type: "cards.create",
            boardId: board.id,
            items: [
              {
                id: expiredSid,
                kind: "note",
                title: "过期应删笔记",
                text: "内容A",
                placement: { id: expiredPid, boardId: board.id, sourceId: expiredSid, x: 10, y: 10, w: 240, h: 140 },
              },
              {
                id: customSid,
                kind: "note",
                title: "用户移走笔记",
                text: "内容B",
                placement: { id: customPid, boardId: board.id, sourceId: customSid, x: 280, y: 10, w: 240, h: 140 },
              },
            ],
          },
          { [`board:${board.id}`]: board.revision },
        ),
      )
    ).status,
    "committed",
  );

  // Move second note outside board root via external rename before deleting placement
  const customSrcOrig = store1.getSourceNotePath(customSid);
  const customProtectedPath = "日常/用户手移笔记.md";
  await port.writeText(customProtectedPath, await port.readText(customSrcOrig));
  await port.remove(customSrcOrig);
  assert.equal(await store1.handleExternalRename(customSrcOrig, customProtectedPath), true);

  assert.equal(
    (
      await store1.execute(
        cmd(
          {
            type: "layout.patch",
            boardId: board.id,
            removePlacements: [expiredPid, customPid],
            trashReason: "delete",
          },
          { [`board:${board.id}`]: store1.snapshot().boards[0].revision },
        ),
      )
    ).status,
    "committed",
  );
  await store1.flushPendingSave();

  const expiredTrashPath = store1.getSourceNotePath(expiredSid);
  assert.ok(expiredTrashPath && expiredTrashPath.includes("回收站/") && (await port.exists(expiredTrashPath)));

  // Age both trashedPlacements entries beyond 30 days on disk, then reload fresh VaultStore
  const rawState = JSON.parse(await port.readText(statePath));
  const oldIso = new Date(Date.now() - 35 * 24 * 60 * 60 * 1000).toISOString();
  for (const item of rawState.trashedPlacements) item.deletedAt = oldIso;
  await port.writeText(statePath, JSON.stringify(rawState));

  const invalidated = [];
  const store2 = new VaultStore(createDiskVaultPort(vaultRoot), {
    statePath,
    notesRootDir: "Youjula Workbench/画板",
    attachmentsDir: "Youjula Workbench/attachments",
  });
  store2.setPathInvalidator((p) => invalidated.push(p));
  await store2.load();

  assert.equal((await store2.listTrash()).length, 0);
  assert.equal(await port.exists(expiredTrashPath), false, "Expired 回收站/ .md file must be deleted on startup prune");
  assert.equal(invalidated.includes(expiredTrashPath), true);
  assert.equal(await port.exists(customProtectedPath), true, "Custom folder note must NEVER be deleted by trash prune");
});

test("VaultStore handles delete-both-node-and-edge, unsafe board titles, concurrent putAttachment, and malformed state.json", async () => {
  const vaultRoot = join(tempDir, "vault-adversarial-p0");
  const statePath = ".obsidian/plugins/youjula-workbench/state.json";
  const port = createDiskVaultPort(vaultRoot);
  const store = new VaultStore(port, {
    statePath,
    notesRootDir: "Youjula Workbench/画板",
    attachmentsDir: "Youjula Workbench/attachments",
  });
  await store.ensureLoaded();

  const b = await store.execute(
    cmd({ type: "board.create", id: "b-adv", title: ".." }),
  );
  assert.equal(b.status, "committed");
  const boardRev = () => store.snapshot().boards.find((x) => x.id === "b-adv").revision;

  const pA = { id: "pa", boardId: "b-adv", sourceId: "sa", x: 0, y: 0, w: 300, h: 180 };
  const pB = { id: "pb", boardId: "b-adv", sourceId: "sb", x: 400, y: 0, w: 300, h: 180 };
  await store.execute(
    cmd(
      {
        type: "cards.create",
        boardId: "b-adv",
        items: [
          { id: "sa", kind: "note", title: "CON", text: "reserved name", placement: pA },
          { id: "sb", kind: "note", title: "trailing...", text: "dots", placement: pB },
        ],
      },
      { "board:b-adv": boardRev() },
    ),
  );
  const pathA = store.getSourceNotePath("sa") || "";
  const pathB = store.getSourceNotePath("sb") || "";
  assert.ok(pathA.startsWith("Youjula Workbench/画板/"), `Must stay under notesRootDir, got ${pathA}`);
  assert.ok(!pathA.includes("/../") && !pathA.endsWith("/CON.md"), `Must sanitize reserved CON and .., got ${pathA}`);
  assert.ok(pathB.startsWith("Youjula Workbench/画板/") && !pathB.includes(".."), `Must trim trailing dots, got ${pathB}`);

  // Link pa -> pb, then delete BOTH pa and edge r1 in a single layout.patch
  await store.execute(
    cmd(
      {
        type: "layout.patch",
        boardId: "b-adv",
        relations: [{ id: "r1", boardId: "b-adv", from: "pa", to: "pb", fromPort: "right", toPort: "left" }],
      },
      { "board:b-adv": boardRev() },
    ),
  );
  const delBoth = await store.execute(
    cmd(
      {
        type: "layout.patch",
        boardId: "b-adv",
        removePlacements: ["pa"],
        removeRelations: ["r1"],
        trashReason: "delete",
      },
      { "board:b-adv": boardRev() },
    ),
  );
  assert.equal(delBoth.status, "committed");
  assert.equal(store.snapshot().relations.length, 0);

  // Concurrent execute + putAttachment stay serialized cleanly
  const pngBytes = new Uint8Array([
    137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0,
    0, 0, 1, 8, 6, 0, 0, 0, 31, 21, 196, 137, 0, 0, 0, 10, 73, 68, 65, 84, 120,
    156, 99, 0, 1, 0, 0, 5, 0, 1, 13, 10, 45, 180, 0, 0, 0, 0, 73, 69, 78, 68,
    174, 66, 96, 130,
  ]);
  const [undoRes, attRes] = await Promise.all([
    store.execute(
      cmd({ type: "undo", targetId: delBoth.commandId }, { "board:b-adv": boardRev() }),
    ),
    store.putAttachment(pngBytes, "conc.png"),
  ]);
  assert.equal(undoRes.status, "committed");
  assert.ok(attRes.id);
  const reloaded = new VaultStore(createDiskVaultPort(vaultRoot), {
    statePath,
    notesRootDir: "Youjula Workbench/画板",
    attachmentsDir: "Youjula Workbench/attachments",
  });
  await reloaded.ensureLoaded();
  assert.equal(reloaded.snapshot().relations.length, 1);
  assert.equal(reloaded.listAttachments().some((a) => a.id === attRes.id), true);

  // Malformed state.json missing snapshot arrays throws crisp format error
  await port.writeText(statePath, JSON.stringify({ schemaVersion: 1, snapshot: { boards: "bad" } }));
  const broken = new VaultStore(createDiskVaultPort(vaultRoot), {
    statePath,
    notesRootDir: "Youjula Workbench/画板",
    attachmentsDir: "Youjula Workbench/attachments",
  });
  await assert.rejects(() => broken.ensureLoaded(), /不支持的 Vault 工作台状态格式/);
});

test("legacy state.json views migrate losslessly to view-state.json and corrupt view-state.json falls back cleanly", async () => {
  const vaultRoot = join(tempDir, "vault-legacy-view-migrate");
  const stateRel = ".obsidian/plugins/youjula-workbench/state.json";
  const viewRel = ".obsidian/plugins/youjula-workbench/view-state.json";
  const stateFile = join(vaultRoot, stateRel);
  const viewFile = join(vaultRoot, viewRel);

  const seeded = {
    schemaVersion: 1,
    workspaceId: "ws-legacy-views",
    snapshot: {
      boards: [{ id: "b-1", title: "Legacy Board", revision: 2 }],
      sources: [],
      versions: [],
      placements: [],
      relations: [],
      views: [
        {
          id: "dev_b-1",
          boardId: "b-1",
          revision: 9,
          x: 120,
          y: -45,
          zoom: 1.35,
          panel: { mode: "float", x: 16, y: 80, w: 400, h: 520, collapsed: true, ghost: false },
        },
        {
          id: "dev_deleted",
          boardId: "missing-board",
          revision: 3,
          x: 99,
          y: 99,
          zoom: 1,
          panel: { mode: "float", x: 16, y: 80, w: 400, h: 520, collapsed: true, ghost: false },
        },
      ],
    },
    ledger: {},
    attachments: {},
    sourceNotePaths: {},
  };
  await mkdir(dirname(stateFile), { recursive: true });
  await writeFile(stateFile, JSON.stringify(seeded), "utf8");

  const store = new VaultStore(createDiskVaultPort(vaultRoot), {
    statePath: stateRel,
    notesRootDir: "Youjula Workbench/画板",
    attachmentsDir: "Youjula Workbench/attachments",
  });
  await store.load();
  const migratedDisk = JSON.parse(await readFile(viewFile, "utf8"));
  assert.equal(migratedDisk.views.length, 1, "orphan board view pruned on migration");
  assert.equal(migratedDisk.views[0].x, 120);
  assert.equal(migratedDisk.views[0].revision, 9);
  assert.equal(store.snapshot().views[0]?.x, 120);

  // Subsequent structural save strips views from state.json while keeping view-state.json intact
  const ren = await store.execute(
    cmd({ type: "board.rename", id: "b-1", title: "Renamed Board" }, { "board:b-1": 2 }),
  );
  assert.equal(ren.status, "committed");
  const strippedState = JSON.parse(await readFile(stateFile, "utf8"));
  assert.deepEqual(strippedState.snapshot.views, []);
  const viewAfterRename = JSON.parse(await readFile(viewFile, "utf8"));
  assert.equal(viewAfterRename.views[0]?.x, 120);

  // Corrupt view-state.json must fall back gracefully instead of crashing load()
  await writeFile(viewFile, "{corrupt json!!!", "utf8");
  const storeCorrupt = new VaultStore(createDiskVaultPort(vaultRoot), {
    statePath: stateRel,
    notesRootDir: "Youjula Workbench/画板",
    attachmentsDir: "Youjula Workbench/attachments",
  });
  await storeCorrupt.load();
  assert.deepEqual(storeCorrupt.snapshot().views, []);
});

test("layout.patch dirty-checking skips no-op writes/revisions and coalesces rapid drags while preserving immediate undo and reload flush", async () => {
  const vaultRoot = join(tempDir, "vault-layout-coalesce");
  const stateRel = ".obsidian/plugins/youjula-workbench/state.json";
  const viewRel = ".obsidian/plugins/youjula-workbench/view-state.json";
  const basePort = createDiskVaultPort(vaultRoot);
  let stateWrites = 0;
  let viewWrites = 0;
  const port = {
    ...basePort,
    async writeText(rel, content) {
      if (rel === stateRel) stateWrites++;
      if (rel === viewRel) viewWrites++;
      return basePort.writeText(rel, content);
    },
  };
  const store = new VaultStore(port, {
    statePath: stateRel,
    notesRootDir: "Youjula Workbench/画板",
    attachmentsDir: "Youjula Workbench/attachments",
  });
  await store.execute(cmd({ type: "board.create", id: "b1", title: "Board 1" }, {}));
  await store.execute(
    cmd(
      {
        type: "cards.create",
        boardId: "b1",
        items: [
          {
            id: "s1",
            kind: "note",
            title: "N1",
            text: "hello",
            placement: { id: "p1", boardId: "b1", sourceId: "s1", x: 100, y: 100, w: 300, h: 200 },
          },
        ],
      },
      { "board:b1": 0 },
    ),
  );
  const revAfterCreate = store.snapshot().boards.find((b) => b.id === "b1").revision;
  const mutations = [];
  const unsub = store.subscribeMutation((m) => mutations.push(m));
  stateWrites = 0;
  viewWrites = 0;

  // 1) No-op layout.patch: 0 writes, no board.revision bump, no ledger bloat, no emitMutation, idempotent retry
  const noOpCmd = cmd(
    {
      type: "layout.patch",
      boardId: "b1",
      placements: [{ id: "p1", boardId: "b1", sourceId: "s1", x: 100, y: 100, w: 300, h: 200 }],
    },
    { "board:b1": revAfterCreate },
  );
  const noOpRes = await store.execute(noOpCmd);
  assert.equal(noOpRes.status, "committed");
  assert.equal(noOpRes.revisions["board:b1"], revAfterCreate, "no-op layout.patch must not bump board revision");
  assert.equal(stateWrites, 0, "no-op layout.patch must perform 0 state.json writes");
  assert.equal(mutations.length, 0, "no-op layout.patch must not emit mutation");
  assert.deepEqual(store.commandStatus(noOpCmd.commandId), noOpRes);
  const replayNoOp = await store.execute(noOpCmd);
  assert.deepEqual(replayNoOp, noOpRes);
  await assert.rejects(
    () =>
      store.execute({
        ...noOpCmd,
        action: {
          type: "layout.patch",
          boardId: "b1",
          placements: [{ id: "p1", boardId: "b1", sourceId: "s1", x: 999, y: 100, w: 300, h: 200 }],
        },
      }),
    /Command identity conflict/,
  );

  // 2) 10 rapid pure layout drags coalesce into 1 state.json write and support immediate undo in memory
  let curRev = revAfterCreate;
  let lastDragId = "";
  for (let i = 1; i <= 10; i++) {
    const dragCmd = cmd(
      {
        type: "layout.patch",
        boardId: "b1",
        placements: [{ id: "p1", boardId: "b1", sourceId: "s1", x: 100 + i * 15, y: 100, w: 300, h: 200 }],
      },
      { "board:b1": curRev },
    );
    lastDragId = dragCmd.commandId;
    const r = await store.execute(dragCmd);
    assert.equal(r.status, "committed");
    curRev = r.revisions["board:b1"];
  }
  assert.equal(stateWrites, 0, "rapid pure drags should stay buffered before debounce expires");
  assert.equal(store.snapshot().placements.find((p) => p.id === "p1")?.x, 250);

  // Also test view.set does NOT cancel pending layoutSaveTimer, and reload() flushes BOTH timers cleanly!
  await store.execute(
    cmd(
      {
        type: "view.set",
        view: {
          id: "dev_b1",
          boardId: "b1",
          revision: 0,
          x: 77,
          y: -22,
          zoom: 1,
          panel: { mode: "float", x: 10, y: 20, w: 360, h: 400, collapsed: true, ghost: false },
        },
      },
      { "view:dev_b1": 0 },
    ),
  );
  assert.equal(stateWrites, 0);
  assert.equal(viewWrites, 0);

  // reload() must flush both pending layoutSaveTimer AND pending viewSaveTimer instead of dropping either!
  await store.reload();
  assert.equal(stateWrites, 1, "reload flushed coalesced drags as 1 state.json write");
  assert.equal(viewWrites, 1, "reload flushed pending view.set to view-state.json");
  assert.equal(store.snapshot().placements.find((p) => p.id === "p1")?.x, 250);
  assert.equal(store.snapshot().views.find((v) => v.id === "dev_b1")?.x, 77);

  // Immediate undo of debounced drag + structural flush ordering
  stateWrites = 0;
  const undoDrag = await store.execute(cmd({ type: "undo", targetId: lastDragId }, { "board:b1": curRev }));
  assert.equal(undoDrag.status, "committed");
  assert.equal(store.snapshot().placements.find((p) => p.id === "p1")?.x, 235);
  curRev = undoDrag.revisions["board:b1"];

  // Another pure drag followed immediately by board.rename flushes both in one atomic state.json write
  stateWrites = 0;
  const dragAgain = await store.execute(
    cmd(
      {
        type: "layout.patch",
        boardId: "b1",
        placements: [{ id: "p1", boardId: "b1", sourceId: "s1", x: 400, y: 120, w: 300, h: 200 }],
      },
      { "board:b1": curRev },
    ),
  );
  assert.equal(stateWrites, 0);
  const renameRes = await store.execute(
    cmd({ type: "board.rename", id: "b1", title: "Board 1 Final" }, { "board:b1": dragAgain.revisions["board:b1"] }),
  );
  assert.equal(renameRes.status, "committed");
  assert.equal(stateWrites, 1, "structural command flushes buffered layout drag in 1 write");

  const reloaded = new VaultStore(createDiskVaultPort(vaultRoot), {
    statePath: stateRel,
    notesRootDir: "Youjula Workbench/画板",
    attachmentsDir: "Youjula Workbench/attachments",
  });
  await reloaded.load();
  assert.equal(reloaded.snapshot().boards.find((b) => b.id === "b1")?.title, "Board 1 Final");
  assert.equal(reloaded.snapshot().placements.find((p) => p.id === "p1")?.x, 400);
  unsub();
});

test("board.delete and undo prune deleted board views from view-state.json so views never resurrect", async () => {
  const vaultRoot = join(tempDir, "vault-view-delete-sync");
  const stateRel = ".obsidian/plugins/youjula-workbench/state.json";
  const viewRel = ".obsidian/plugins/youjula-workbench/view-state.json";
  const store = new VaultStore(createDiskVaultPort(vaultRoot), {
    statePath: stateRel,
    notesRootDir: "Youjula Workbench/画板",
    attachmentsDir: "Youjula Workbench/attachments",
  });
  await store.execute(cmd({ type: "board.create", id: "root", title: "Root" }, {}));
  const subCreate1 = await store.execute(
    cmd(
      {
        type: "subboard.create",
        boardId: "root",
        subBoard: { id: "sub-1", title: "Sub 1" },
        placement: { id: "p-sub-1", boardId: "root", sourceId: "", subBoardId: "sub-1", x: 20, y: 20, w: 204, h: 128 },
      },
      { "board:root": 0 },
    ),
  );
  assert.equal(subCreate1.status, "committed");
  const subCreate2 = await store.execute(
    cmd(
      {
        type: "subboard.create",
        boardId: "root",
        subBoard: { id: "sub-2", title: "Sub 2" },
        placement: { id: "p-sub-2", boardId: "root", sourceId: "", subBoardId: "sub-2", x: 260, y: 20, w: 204, h: 128 },
      },
      { "board:root": subCreate1.revisions["board:root"] },
    ),
  );
  assert.equal(subCreate2.status, "committed");

  for (const bid of ["sub-1", "sub-2"]) {
    await store.execute(
      cmd(
        {
          type: "view.set",
          view: {
            id: `dev_${bid}`,
            boardId: bid,
            revision: 0,
            x: 50,
            y: 60,
            zoom: 1,
            panel: { mode: "float", x: 10, y: 10, w: 300, h: 400, collapsed: true, ghost: false },
          },
        },
        { [`view:dev_${bid}`]: 0 },
      ),
    );
  }
  await store.flushPendingSave();
  assert.equal(JSON.parse(await readFile(join(vaultRoot, viewRel), "utf8")).views.length, 2);

  // Undo sub-2 creation -> prunes dev_sub-2 from view-state.json immediately
  const undoSub2 = await store.execute(
    cmd({ type: "undo", targetId: subCreate2.commandId }, { "board:root": subCreate2.revisions["board:root"], "board:sub-2": 0 }),
  );
  assert.equal(undoSub2.status, "committed");
  assert.deepEqual(
    JSON.parse(await readFile(join(vaultRoot, viewRel), "utf8")).views.map((v) => v.boardId),
    ["sub-1"],
  );

  // Delete sub-1 -> prunes dev_sub-1 from view-state.json permanently
  const delRes = await store.execute(
    cmd(
      { type: "board.delete", boardId: "sub-1", trashOrphanNotes: true },
      { "board:root": undoSub2.revisions["board:root"], "board:sub-1": 0 },
    ),
  );
  assert.equal(delRes.status, "committed");
  assert.equal(JSON.parse(await readFile(join(vaultRoot, viewRel), "utf8")).views.length, 0);

  const fresh = new VaultStore(createDiskVaultPort(vaultRoot), {
    statePath: stateRel,
    notesRootDir: "Youjula Workbench/画板",
    attachmentsDir: "Youjula Workbench/attachments",
  });
  await fresh.load();
  assert.equal(fresh.snapshot().views.length, 0);
});

// ---------------------------------------------------------------------------
// v1.0.2 Plan A: cross-restart Vault-backed link preview reuse
// ---------------------------------------------------------------------------

function planALink(url, overrides = {}) {
  return {
    schemaVersion: 2,
    originalUrl: url,
    resolvedUrl: url,
    title: "Fetched title",
    siteName: "example.com",
    description: "Fetched description",
    status: "ready",
    quality: "complete",
    previewSource: "obsidian-request-url",
    extractedImageCount: 1,
    fetchedAt: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

test("findReusableVaultLinkPreview picks the newest complete active preview with intact images and strips user overrides", () => {
  const url = "https://example.com/reuse";
  const a = "a".repeat(64), b = "b".repeat(64), missing = "c".repeat(64);
  const attachments = { [a]: { id: a }, [b]: { id: b } };
  const versions = [
    { id: "v-old", sourceId: "s1", title: "", text: url, link: planALink(url, { title: "Old", coverId: a, imageIds: [a], fetchedAt: "2026-11-01T00:00:00.000Z" }) },
    { id: "v-new", sourceId: "s2", title: "", text: url, link: planALink(url, { title: "New", coverId: b, imageIds: [b, a], displayTitle: "Mine", manualCoverId: a, author: "Au", targetId: "t1" }) },
    { id: "v-inactive", sourceId: "s3", title: "", text: url, link: planALink(url, { title: "Superseded", fetchedAt: "2026-12-05T00:00:00.000Z" }) },
    { id: "v-partial", sourceId: "s4", title: "", text: url, link: planALink(url, { title: "Partial", quality: "partial", fetchedAt: "2026-12-06T00:00:00.000Z" }) },
    { id: "v-reason", sourceId: "s5", title: "", text: url, link: planALink(url, { title: "Reason", reason: "保留旧封面", fetchedAt: "2026-12-06T00:00:00.000Z" }) },
    { id: "v-failures", sourceId: "s6", title: "", text: url, link: planALink(url, { title: "Fail", imageSaveFailures: 1, fetchedAt: "2026-12-06T00:00:00.000Z" }) },
    { id: "v-missing", sourceId: "s7", title: "", text: url, link: planALink(url, { title: "Missing", coverId: missing, imageIds: [missing], fetchedAt: "2026-12-07T00:00:00.000Z" }) },
    { id: "v-unavail", sourceId: "s8", title: "", text: url, link: planALink(url, { title: "Unavailable", status: "unavailable", fetchedAt: "2026-12-07T00:00:00.000Z" }) },
    { id: "v-sample", sourceId: "s9", title: "", text: url, link: planALink(url, { title: "Synthesized sample", fetchedAt: undefined }) },
    { id: "v-other", sourceId: "s10", title: "", text: "https://example.com/other", link: planALink("https://example.com/other", { fetchedAt: "2026-12-08T00:00:00.000Z" }) },
  ];
  const sources = [
    { id: "s1", kind: "link", revision: 1, versionId: "v-old" },
    { id: "s2", kind: "link", revision: 1, versionId: "v-new" },
    { id: "s3", kind: "link", revision: 2, versionId: "v-something-else" },
    ...["s4", "s5", "s6", "s7", "s8", "s9", "s10"].map((id, i) => ({ id, kind: "link", revision: 1, versionId: versions[i + 3].id })),
  ];
  const snapshot = { sources, versions };
  const hit = findReusableVaultLinkPreview(snapshot, attachments, url);
  assert.equal(hit.title, "New");
  assert.equal(hit.coverId, b);
  assert.deepEqual(hit.imageIds, [b, a]);
  assert.equal(hit.author, "Au");
  assert.equal(hit.targetId, "t1");
  assert.equal(hit.fetchedAt, "2026-12-01T00:00:00.000Z");
  assert.equal(hit.previewSource, "obsidian-request-url");
  assert.equal("displayTitle" in hit, false);
  assert.equal("manualCoverId" in hit, false);
  hit.imageIds.push("mutated");
  assert.deepEqual(versions[1].link.imageIds, [b, a], "defensive deep clone");
  assert.equal(versions[1].link.displayTitle, "Mine", "snapshot untouched");

  assert.equal(findReusableVaultLinkPreview(snapshot, { [a]: {} }, url).title, "Old", "a missing image disqualifies the newer preview");
  assert.equal(findReusableVaultLinkPreview(snapshot, {}, url), null);
  assert.equal(findReusableVaultLinkPreview(snapshot, attachments, "https://example.com/none"), null);
});

test("/api/link-preview reuses a complete Vault preview across restarts unless force is requested", async () => {
  const vaultRoot = join(tempDir, "vault-link-reuse");
  const statePath = ".obsidian/plugins/youjula-workbench/state.json";
  const url = "https://example.com/reuse-across-restart";
  const resolverCalls = [];
  const resolver = async (u, opts) => {
    resolverCalls.push([u, opts]);
    return planALink(u, { title: `fresh${resolverCalls.length}`, fetchedAt: new Date().toISOString() });
  };
  const store = new VaultStore(createDiskVaultPort(vaultRoot), { statePath });
  await ensureStarterBoard(store);
  store.setLinkPreviewResolver(resolver);
  const post = async (s, body) => (await s.handleFetch("/api/link-preview", { method: "POST", body: JSON.stringify(body) })).json();

  // Nothing persisted yet -> resolver.
  assert.equal((await post(store, { url })).title, "fresh1");
  const cover = await store.putPreviewImage(new Uint8Array([
    137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0,
    0, 0, 1, 8, 6, 0, 0, 0, 31, 21, 196, 137, 0, 0, 0, 13, 73, 68, 65, 84, 120,
    156, 99, 77, 207, 192, 80, 15, 0, 4, 133, 1, 128, 132, 169, 140, 194, 0, 0,
    0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
  ]), "cover.png");
  const created = await store.execute(cmd({
    type: "source.create",
    id: "src-reuse",
    kind: "link",
    title: "Persisted",
    text: url,
    link: planALink(url, { title: "Persisted", coverId: cover.id, imageIds: [cover.id], displayTitle: "My title" }),
  }));
  assert.equal(created.status, "committed");
  await store.flushPendingSave();

  // Simulate a restart: a fresh store over the same Vault.
  const restarted = new VaultStore(createDiskVaultPort(vaultRoot), { statePath });
  restarted.setLinkPreviewResolver(resolver);
  const callsBefore = resolverCalls.length;
  const reused = await post(restarted, { url });
  assert.equal(resolverCalls.length, callsBefore, "served from the Vault without a network preview");
  assert.equal(reused.title, "Persisted");
  assert.equal(reused.coverId, cover.id);
  assert.equal(reused.displayTitle, undefined);

  const forced = await post(restarted, { url, force: true });
  assert.equal(forced.title.startsWith("fresh"), true);
  assert.deepEqual(resolverCalls.at(-1), [url, { force: true }], "force bypasses Vault reuse");

  // Unknown URL still goes to the resolver with no options.
  await post(restarted, { url: "https://example.com/never-seen" });
  assert.deepEqual(resolverCalls.at(-1), ["https://example.com/never-seen", undefined]);
});

test("cards.duplicate clones note source independently, keeps shared media and column reflow, and undoes atomically in 1 step", async () => {
  const vaultRoot = join(tempDir, "vault-cards-duplicate");
  const store = new VaultStore(createDiskVaultPort(vaultRoot), {
    statePath: ".obsidian/plugins/youjula-workbench/state.json",
    notesRootDir: "Youjula Workbench/画板",
    attachmentsDir: "Youjula Workbench/attachments",
  });
  await ensureStarterBoard(store);
  const snap0 = store.snapshot();
  const board = snap0.boards[0];
  const imgBytes = new Uint8Array([
    137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0,
    0, 0, 1, 8, 6, 0, 0, 0, 31, 21, 196, 137, 0, 0, 0, 13, 73, 68, 65, 84, 120,
    156, 99, 77, 207, 192, 80, 15, 0, 4, 133, 1, 128, 132, 169, 140, 194, 0, 0,
    0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
  ]);
  const att = await store.putPreviewImage(imgBytes, "sample.png");
  const imgSrcRes = await store.execute(
    cmd({ type: "source.create", id: "src-img-dup", kind: "image", title: "sample.png", text: "", attachmentId: att.id }),
  );
  assert.equal(imgSrcRes.status, "committed", imgSrcRes.error);
  const imgAtt = store.snapshot().sources.find((s) => s.id === "src-img-dup");
  assert.ok(imgAtt);
  const colRes = await store.execute(
    cmd(
      {
        type: "layout.patch",
        boardId: board.id,
        placements: [
          { id: "col-dup", boardId: board.id, sourceId: "", frame: { schemaVersion: 1, title: "测试列", layout: "column" }, x: 40, y: 40, w: 360, h: 420 },
          { id: "pl-img-dup", boardId: board.id, sourceId: imgAtt.id, frameId: "col-dup", x: 54, y: 96, w: 332, h: 180 },
        ],
      },
      { [`board:${board.id}`]: board.revision, [`source:${imgAtt.id}`]: imgAtt.revision },
    ),
  );
  assert.equal(colRes.status, "committed", colRes.error);
  const beforeDup = store.snapshot();
  const boardRev = beforeDup.boards[0].revision;
  const imgRev = beforeDup.sources.find((s) => s.id === imgAtt.id).revision;

  const dupRes = await store.execute(
    cmd(
      {
        type: "cards.duplicate",
        boardId: board.id,
        clonedSources: [
          { id: "src-dup-note", kind: "note", title: "独立副本", text: "独立正文" },
        ],
        placements: [
          { id: "col-dup", boardId: board.id, sourceId: "", frame: { schemaVersion: 1, title: "测试列", layout: "column" }, x: 40, y: 40, w: 360, h: 520 },
          { id: "pl-img-dup", boardId: board.id, sourceId: imgAtt.id, frameId: "col-dup", x: 54, y: 96, w: 332, h: 180 },
          { id: "pl-img-dup-2", boardId: board.id, sourceId: imgAtt.id, frameId: "col-dup", x: 54, y: 284, w: 332, h: 180 },
          { id: "pl-note-dup", boardId: board.id, sourceId: "src-dup-note", frameId: "col-dup", x: 54, y: 472, w: 332, h: 160 },
        ],
      },
      { [`board:${board.id}`]: boardRev, [`source:${imgAtt.id}`]: imgRev },
    ),
  );
  assert.equal(dupRes.status, "committed", dupRes.error);
  const afterDup = store.snapshot();
  assert.ok(afterDup.sources.some((s) => s.id === "src-dup-note"));
  assert.equal(afterDup.placements.filter((p) => p.frameId === "col-dup").length, 3);

  const undoRes = await store.execute(
    cmd(
      { type: "undo", targetId: dupRes.commandId },
      {
        [`board:${board.id}`]: dupRes.revisions[`board:${board.id}`],
        "source:src-dup-note": 1,
      },
    ),
  );
  assert.equal(undoRes.status, "committed", undoRes.error);
  const afterUndo = store.snapshot();
  assert.equal(afterUndo.sources.some((s) => s.id === "src-dup-note"), false);
  assert.equal(afterUndo.placements.filter((p) => p.frameId === "col-dup").length, 1);
  assert.equal(afterUndo.placements.find((p) => p.id === "col-dup")?.h, 420);
  await store.flushPendingSave();
});
