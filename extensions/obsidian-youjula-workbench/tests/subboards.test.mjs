import assert from "node:assert/strict";
import { mkdtemp, mkdir, readdir, readFile, rm, rmdir, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as esbuild from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");

let tempDir;
let domainMod;
let storeMod;
let bridgeMod;
let clipMod;

function createDiskVaultPort(
  vaultRoot,
  counters = { writes: 0, mdWrites: 0, renames: 0, failRenameOn: 0 },
) {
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
      counters.writes++;
      if (rel.endsWith(".md")) counters.mdWrites = (counters.mdWrites ?? 0) + 1;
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
    async trash(rel) {
      counters.trashed = counters.trashed ?? [];
      counters.trashed.push(rel);
      await rm(full(rel), { force: true });
    },
    async list(rel) {
      const entries = await readdir(full(rel), { withFileTypes: true });
      const files = [];
      const folders = [];
      for (const ent of entries) {
        const childRel = `${rel.replace(/\/+$/, "")}/${ent.name}`;
        if (ent.isDirectory()) folders.push(childRel);
        else if (ent.isFile()) files.push(childRel);
      }
      return { files, folders };
    },
    async rmdir(rel) {
      await rmdir(full(rel));
    },
    async rename(from, to) {
      counters.renames++;
      if (counters.failRenameOn > 0 && counters.renames === counters.failRenameOn) {
        throw Error("Simulated disk lock failure");
      }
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

function boardRev(store, id) {
  return store.snapshot().boards.find((b) => b.id === id)?.revision ?? 0;
}

function sourceRev(store, id) {
  return store.snapshot().sources.find((s) => s.id === id)?.revision ?? 0;
}

function allRevsExpected(store) {
  const snap = store.snapshot();
  return Object.fromEntries([
    ...snap.boards.map((b) => [`board:${b.id}`, b.revision]),
    ...snap.sources.map((s) => [`source:${s.id}`, s.revision]),
  ]);
}

before(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "youjula-subboards-test-"));
  const compiledDomain = join(tempDir, "domain.mjs");
  const compiledStore = join(tempDir, "store.mjs");
  const compiledClip = join(tempDir, "clip.mjs");
  const compiledBridge = join(tempDir, "bridge.mjs");

  const stubPlugin = {
    name: "stub-obsidian-and-views",
    setup(build) {
      build.onResolve({ filter: /^obsidian$/ }, () => ({ path: "obsidian", namespace: "stub-obs" }));
      build.onLoad({ filter: /.*/, namespace: "stub-obs" }, () => ({
        contents: `
          export class Plugin {}
          export class PluginSettingTab {}
          export class Setting {}
          export async function requestUrl() { throw new Error("stub"); }
          export function normalizePath(p) { return String(p).replace(/\\\\/g, "/").replace(/\\/+/g, "/").replace(/^\\/+|\\/+$/g, ""); }
        `,
        loader: "js",
      }));
      build.onResolve({ filter: /ObsidianWorkbench\.tsx$/ }, () => ({ path: "wb", namespace: "stub-wb" }));
      build.onLoad({ filter: /.*/, namespace: "stub-wb" }, () => ({
        contents: `export function ObsidianWorkbench() { return null; }`,
        loader: "js",
      }));
    },
  };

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
      outfile: compiledStore,
    }),
    esbuild.build({
      entryPoints: [resolve(root, "src/core/frontend/application/collectionClipboard.ts")],
      bundle: true,
      platform: "node",
      format: "esm",
      target: "node22",
      outfile: compiledClip,
    }),
    esbuild.build({
      stdin: {
        contents: `export { ObsidianWorkspace } from ${JSON.stringify(resolve(root, "src/app/index.ts"))};`,
        resolveDir: root,
        loader: "ts",
      },
      bundle: true,
      platform: "node",
      format: "esm",
      target: "node22",
      jsx: "automatic",
      plugins: [stubPlugin],
      outfile: compiledBridge,
    }),
  ]);

  domainMod = await import(pathToFileURL(compiledDomain).href);
  storeMod = await import(pathToFileURL(compiledStore).href);
  clipMod = await import(pathToFileURL(compiledClip).href);
  bridgeMod = await import(pathToFileURL(compiledBridge).href);
});

after(async () => {
  if (tempDir) await rm(tempDir, { recursive: true, force: true });
});

test("pure subboard tree helpers handle depth, cycles, stats, layer mapping, and project()", () => {
  const boards = [
    { id: "r", title: "Root", revision: 0 },
    { id: "c1", title: "Child1", revision: 0, parentBoardId: "r", icon: "users", accent: "violet" },
    { id: "c2", title: "Child2", revision: 0, parentBoardId: "c1", coverPreset: "sunset", coverStyle: "framed" },
    { id: "cycA", title: "CycA", revision: 0, parentBoardId: "cycB" },
    { id: "cycB", title: "CycB", revision: 0, parentBoardId: "cycA" },
  ];
  const snap = {
    boards,
    sources: [{ id: "s1", kind: "note", revision: 0, versionId: "v1" }],
    versions: [{ id: "v1", sourceId: "s1", title: "N1", text: "hi" }],
    placements: [
      { id: "p-port1", boardId: "r", sourceId: "", subBoardId: "c1", x: 10, y: 10, w: 204, h: 128 },
      { id: "p-port2", boardId: "c1", sourceId: "", subBoardId: "c2", x: 10, y: 10, w: 204, h: 128 },
      { id: "p-n1", boardId: "c1", sourceId: "s1", x: 250, y: 10, w: 220, h: 120 },
    ],
    relations: [],
    views: [],
  };

  assert.equal(domainMod.resolveLayerCategory("subboard"), "subboard");
  assert.equal(domainMod.getBoardDepth(boards, "r"), 0);
  assert.equal(domainMod.getBoardDepth(boards, "c1"), 1);
  assert.equal(domainMod.getBoardDepth(boards, "c2"), 2);
  assert.deepEqual(domainMod.getBoardBreadcrumbTitles(boards, "c2"), ["Root", "Child1", "Child2"]);
  assert.equal(domainMod.getSubtreeMaxHeight(boards, "r"), 2);
  assert.deepEqual(domainMod.getDescendantBoardIds(boards, "r"), ["r", "c1", "c2"]);
  assert.ok(domainMod.getBoardAncestors(boards, "cycA").length <= 2);

  const cards = domainMod.project(snap, "r");
  assert.equal(cards.length, 1);
  assert.equal(cards[0].kind, "subboard");
  assert.equal(cards[0].subBoardStats.cardCount, 1);
  assert.equal(cards[0].subBoardStats.subBoardCount, 1);
  assert.equal(cards[0].subBoardStats.icon, "users");

  const tree = domainMod.buildBoardTreeItems(boards, snap.placements);
  assert.equal(tree.find((i) => i.board.id === "c1")?.hasPortal, true);
  assert.equal(tree.find((i) => i.board.id === "cycA")?.board.id, "cycA");
});

test("subboard.create enforces 4-level depth & path budget, prunes orphan View on empty Undo, and blocks non-empty Undo", async () => {
  const vaultRoot = join(tempDir, "vault-create");
  const store = new storeMod.VaultStore(createDiskVaultPort(vaultRoot), {
    statePath: ".obsidian/plugins/youjula-workbench/state.json",
    notesRootDir: "Youjula Workbench/画板",
    attachmentsDir: "Youjula Workbench/attachments",
  });
  await store.execute(cmd({ type: "board.create", id: "b0", title: "Root" }));

  // Depth 1 -> 2 -> 3
  for (let i = 1; i <= 3; i++) {
    const parent = `b${i - 1}`;
    const child = `b${i}`;
    const res = await store.execute(
      cmd(
        {
          type: "subboard.create",
          boardId: parent,
          subBoard: { id: child, title: `Sub-${i}`, icon: "compass", accent: "sky" },
          placement: { id: `p-${i}`, boardId: parent, sourceId: "", subBoardId: child, x: 40, y: 40, w: 204, h: 128 },
        },
        { [`board:${parent}`]: boardRev(store, parent) },
      ),
    );
    assert.equal(res.status, "committed");
  }

  // Depth 4 rejected
  const overDepth = await store.execute(
    cmd(
      {
        type: "subboard.create",
        boardId: "b3",
        subBoard: { id: "b4", title: "TooDeep" },
        placement: { id: "p-4", boardId: "b3", sourceId: "", subBoardId: "b4", x: 40, y: 40, w: 204, h: 128 },
      },
      { "board:b3": boardRev(store, "b3") },
    ),
  );
  assert.equal(overDepth.status, "rejected");

  // Long ancestor + nested path exceeding MAX_SUBBOARD_REL_MD_PATH rejected
  await store.execute(cmd({ type: "board.create", id: "bl0", title: "RootLong_" + "A".repeat(20) }));
  const rBl1 = await store.execute(
    cmd(
      {
        type: "subboard.create",
        boardId: "bl0",
        subBoard: { id: "bl1", title: "Sub1Long_" + "B".repeat(20) },
        placement: { id: "pl1", boardId: "bl0", sourceId: "", subBoardId: "bl1", x: 100, y: 100, w: 204, h: 128 },
      },
      { "board:bl0": 0 },
    ),
  );
  assert.equal(rBl1.status, "committed");
  const rBl2 = await store.execute(
    cmd(
      {
        type: "subboard.create",
        boardId: "bl1",
        subBoard: { id: "bl2", title: "Sub2Long_" + "C".repeat(20) },
        placement: { id: "pl2", boardId: "bl1", sourceId: "", subBoardId: "bl2", x: 100, y: 100, w: 204, h: 128 },
      },
      { "board:bl1": 0 },
    ),
  );
  assert.equal(rBl2.status, "committed");
  const longAtB2 = await store.execute(
    cmd(
      {
        type: "subboard.create",
        boardId: "bl2",
        subBoard: { id: "bl3", title: "Sub3Long_" + "D".repeat(20) },
        placement: { id: "pl3", boardId: "bl2", sourceId: "", subBoardId: "bl3", x: 200, y: 100, w: 204, h: 128 },
      },
      { "board:bl2": 0 },
    ),
  );
  assert.equal(longAtB2.status, "rejected");
  assert.match(longAtB2.error, /路径过长/);

  // Visit b3 to create a View, then undo b3 creation cleanly
  await store.execute(
    cmd({
      type: "view.set",
      view: {
        id: "dev_b3",
        boardId: "b3",
        revision: 0,
        x: 0,
        y: 0,
        zoom: 1,
        panel: { mode: "right", collapsed: true, x: 0, y: 0, w: 400, h: 600, ghost: false },
      },
    }, { "view:dev_b3": 0 }),
  );
  assert.ok(store.snapshot().views.some((v) => v.boardId === "b3"));

  // Find commandId for b3 creation via a fresh subboard at b1: create b1b, add view, undo
  const crB1b = await store.execute(
    cmd(
      {
        type: "subboard.create",
        boardId: "b1",
        subBoard: { id: "b1b", title: "EmptyChild" },
        placement: { id: "p-1b", boardId: "b1", sourceId: "", subBoardId: "b1b", x: 120, y: 120, w: 204, h: 128 },
      },
      { "board:b1": boardRev(store, "b1") },
    ),
  );
  await store.execute(
    cmd({
      type: "view.set",
      view: {
        id: "dev_b1b",
        boardId: "b1b",
        revision: 0,
        x: 0,
        y: 0,
        zoom: 1,
        panel: { mode: "right", collapsed: true, x: 0, y: 0, w: 400, h: 600, ghost: false },
      },
    }, { "view:dev_b1b": 0 }),
  );
  const undoB1b = await store.execute(cmd({ type: "undo", targetId: crB1b.commandId }, allRevsExpected(store)));
  assert.equal(undoB1b.status, "committed");
  assert.equal(store.hasBoard("b1b"), false);
  assert.equal(store.snapshot().views.some((v) => v.boardId === "b1b"), false);

  // Add note inside b3 -> undoing b3 creation (not last) blocked if we re-create b1c, add note, try undo b1c
  const crB1c = await store.execute(
    cmd(
      {
        type: "subboard.create",
        boardId: "b1",
        subBoard: { id: "b1c", title: "NonEmptyChild" },
        placement: { id: "p-1c", boardId: "b1", sourceId: "", subBoardId: "b1c", x: 120, y: 120, w: 204, h: 128 },
      },
      { "board:b1": boardRev(store, "b1") },
    ),
  );
  await store.execute(cmd({ type: "source.create", id: "s-in", kind: "note", title: "InNote", text: "x" }));
  await store.execute(
    cmd(
      {
        type: "layout.patch",
        boardId: "b1c",
        placements: [{ id: "p-in", boardId: "b1c", sourceId: "s-in", x: 20, y: 20, w: 200, h: 120 }],
      },
      { "board:b1c": 0, "source:s-in": 1 },
    ),
  );
  const blockedUndo = await store.execute(cmd({ type: "undo", targetId: crB1c.commandId }, allRevsExpected(store)));
  assert.equal(blockedUndo.status, "rejected");
  assert.match(blockedUndo.error, /^SUBBOARD_UNDO_BLOCKED:/);
  assert.equal(store.hasBoard("b1c"), true);
});

test("board.update skips disk IO for visuals, validates cover MIME, moves nested dirs, and rolls back on disk rename failure", async () => {
  const vaultRoot = join(tempDir, "vault-update");
  const counters = { writes: 0, mdWrites: 0, renames: 0, failRenameOn: 0 };
  const store = new storeMod.VaultStore(createDiskVaultPort(vaultRoot, counters), {
    statePath: ".obsidian/plugins/youjula-workbench/state.json",
    notesRootDir: "Youjula Workbench/画板",
    attachmentsDir: "Youjula Workbench/attachments",
  });
  const longRootTitle = "RootBoardName_" + "R".repeat(41); // 55 chars <= 60 (depth-0 limit)
  const longChildTitle = "ChildName_" + "C".repeat(40); // 50 chars -> truncated to 40 at depth 1
  await store.execute(cmd({ type: "board.create", id: "r1", title: longRootTitle }));
  const subCreateRes = await store.execute(
    cmd(
      {
        type: "subboard.create",
        boardId: "r1",
        subBoard: { id: "c1", title: longChildTitle },
        placement: { id: "pc1", boardId: "r1", sourceId: "", subBoardId: "c1", x: 40, y: 40, w: 204, h: 128 },
      },
      { "board:r1": 0 },
    ),
  );
  assert.equal(subCreateRes.status, "committed");
  // Also same child title under a second root should NOT add collision suffix
  await store.execute(cmd({ type: "board.create", id: "r2", title: "OtherRoot" }));
  await store.execute(
    cmd(
      {
        type: "subboard.create",
        boardId: "r2",
        subBoard: { id: "c1-other", title: longChildTitle },
        placement: { id: "pc1o", boardId: "r2", sourceId: "", subBoardId: "c1-other", x: 40, y: 40, w: 204, h: 128 },
      },
      { "board:r2": 0 },
    ),
  );
  await store.execute(cmd({ type: "source.create", id: "sn1", kind: "note", title: "Note1", text: "A" }));
  await store.execute(cmd({ type: "source.create", id: "sn2", kind: "note", title: "Note2", text: "B" }));
  const lpNotes = await store.execute(
    cmd(
      {
        type: "layout.patch",
        boardId: "c1",
        placements: [
          { id: "pn1", boardId: "c1", sourceId: "sn1", x: 20, y: 20, w: 200, h: 120 },
          { id: "pn2", boardId: "c1", sourceId: "sn2", x: 250, y: 20, w: 200, h: 120 },
        ],
      },
      { "board:c1": 0, "source:sn1": 1, "source:sn2": 1 },
    ),
  );
  assert.equal(lpNotes.status, "committed");

  const note1Path = store.getSourceNotePath("sn1");
  assert.ok(note1Path.includes(`/${longRootTitle}/`), `Depth-0 must retain >40 chars: ${note1Path}`);
  const segChild = note1Path.split("/")[3];
  assert.equal(segChild.length, 40, "Depth-1 segment must cap at 40 chars without sibling collision");
  const md1 = await readFile(join(vaultRoot, note1Path), "utf8");
  assert.ok(md1.includes(`${longRootTitle} / ${longChildTitle}`));

  // Visual-only update: 0 disk note writes/renames
  const pngBytes = new Uint8Array(24);
  pngBytes.set([137, 80, 78, 71, 13, 10, 26, 10], 0);
  pngBytes.set([73, 72, 68, 82], 12);
  const pngMeta = await store.putAttachment(pngBytes, "cover.png");
  const txtMeta = await store.putAttachment(
    new TextEncoder().encode("plain text attachment"),
    "notimg.txt",
  );
  const badCover = await store.execute(
    cmd({ type: "board.update", id: "c1", coverAttachmentId: txtMeta.id }, { "board:c1": boardRev(store, "c1") }),
  );
  assert.equal(badCover.status, "rejected");

  const mdWritesBefore = counters.mdWrites;
  const renamesBefore = counters.renames;
  const visualRes = await store.execute(
    cmd(
      {
        type: "board.update",
        id: "c1",
        icon: "film",
        accent: "rose",
        coverAttachmentId: pngMeta.id,
        coverStyle: "framed",
      },
      { "board:c1": boardRev(store, "c1") },
    ),
  );
  assert.equal(visualRes.status, "committed");
  assert.equal(counters.mdWrites, mdWritesBefore);
  assert.equal(counters.renames, renamesBefore);

  // Simulated failure on 2nd note rename during parent rename -> rolls back 1st note move!
  counters.failRenameOn = counters.renames + 2;
  const failRename = await store.execute(
    cmd({ type: "board.update", id: "r1", title: "RootRenamed" }, { "board:r1": boardRev(store, "r1") }),
  );
  assert.equal(failRename.status, "rejected");
  assert.equal(store.snapshot().boards.find((b) => b.id === "r1")?.title, longRootTitle);
  const path1Exists = await stat(join(vaultRoot, note1Path)).then(() => true, () => false);
  assert.equal(path1Exists, true, "First note must roll back onto original disk path on mid-batch failure");

  // Clean rename succeeds and updates all descendant notes + undo moves them back
  counters.failRenameOn = 0;
  const okRename = await store.execute(
    cmd({ type: "board.update", id: "r1", title: "RootOK" }, { "board:r1": boardRev(store, "r1") }),
  );
  assert.equal(okRename.status, "committed");
  assert.ok(store.getSourceNotePath("sn1").startsWith("Youjula Workbench/画板/RootOK/"));
  const undoRename = await store.execute(cmd({ type: "undo", targetId: okRename.commandId }, allRevsExpected(store)));
  assert.equal(undoRename.status, "committed");
  assert.equal(store.getSourceNotePath("sn1"), note1Path);
});

test("subboard portal Trash preserves internal notes, prevents duplicate portals, and survives Undo/Redo & Empty Trash", async () => {
  const vaultRoot = join(tempDir, "vault-trash");
  const store = new storeMod.VaultStore(createDiskVaultPort(vaultRoot), {
    statePath: ".obsidian/plugins/youjula-workbench/state.json",
    notesRootDir: "Youjula Workbench/画板",
    attachmentsDir: "Youjula Workbench/attachments",
  });
  await store.execute(cmd({ type: "board.create", id: "root", title: "Root" }));
  await store.execute(cmd({ type: "board.create", id: "other", title: "OtherRoot" }));
  await store.execute(
    cmd(
      {
        type: "subboard.create",
        boardId: "root",
        subBoard: { id: "sub1", title: "CastPool" },
        placement: { id: "p-sub", boardId: "root", sourceId: "", subBoardId: "sub1", x: 50, y: 50, w: 204, h: 128 },
      },
      { "board:root": 0 },
    ),
  );
  await store.execute(cmd({ type: "source.create", id: "si", kind: "note", title: "Hero", text: "stay alive" }));
  await store.execute(
    cmd(
      {
        type: "layout.patch",
        boardId: "sub1",
        placements: [{ id: "p-si", boardId: "sub1", sourceId: "si", x: 20, y: 20, w: 200, h: 120 }],
      },
      { "board:sub1": 0, "source:si": 1 },
    ),
  );
  const innerPath = store.getSourceNotePath("si");

  // Delete portal from root
  const delRes = await store.execute(
    cmd({ type: "layout.patch", boardId: "root", removePlacements: ["p-sub"], trashReason: "delete" }, { "board:root": boardRev(store, "root") }),
  );
  assert.equal(delRes.status, "committed");
  const trash = await store.listTrash();
  assert.equal(trash.length, 1);
  assert.equal(trash[0].sourceKind, "subboard");
  assert.equal(await stat(join(vaultRoot, innerPath)).then(() => true, () => false), true);

  // Undo & Redo delete re-enters Trash
  await store.execute(cmd({ type: "undo", targetId: delRes.commandId }, allRevsExpected(store)));
  assert.equal((await store.listTrash()).length, 0);
  const redoCmd = store.snapshot();
  assert.ok(redoCmd.placements.some((p) => p.subBoardId === "sub1"));
  const delRes2 = await store.execute(
    cmd({ type: "layout.patch", boardId: "root", removePlacements: ["p-sub"], trashReason: "delete" }, { "board:root": boardRev(store, "root") }),
  );
  const undoId = await store.execute(cmd({ type: "undo", targetId: delRes2.commandId }, allRevsExpected(store)));
  await store.execute(cmd({ type: "undo", targetId: undoId.commandId }, allRevsExpected(store)));
  assert.equal((await store.listTrash()).length, 1);

  // Restore via Board Tree (`layout.patch`) removes stale Trash entry & blocks duplicate portal
  await store.execute(
    cmd(
      {
        type: "layout.patch",
        boardId: "root",
        placements: [{ id: "p-restored", boardId: "root", sourceId: "", subBoardId: "sub1", x: 60, y: 60, w: 204, h: 128 }],
      },
      { "board:root": boardRev(store, "root"), "board:sub1": boardRev(store, "sub1") },
    ),
  );
  assert.equal((await store.listTrash()).length, 0);
  const dupPortal = await store.execute(
    cmd(
      {
        type: "layout.patch",
        boardId: "root",
        placements: [{ id: "p-dup", boardId: "root", sourceId: "", subBoardId: "sub1", x: 90, y: 90, w: 204, h: 128 }],
      },
      { "board:root": boardRev(store, "root"), "board:sub1": boardRev(store, "sub1") },
    ),
  );
  assert.equal(dupPortal.status, "rejected");

  // Delete again, restore strictly to `parentBoardId` ("root") even with wrong fallback, then emptyTrash keeps internal notes
  await store.execute(
    cmd({ type: "layout.patch", boardId: "root", removePlacements: ["p-restored"], trashReason: "delete" }, { "board:root": boardRev(store, "root") }),
  );
  const trash2 = await store.listTrash();
  const rest = await store.restoreTrash(trash2[0].trashId, "other");
  assert.equal(rest.boardId, "root");

  await store.execute(
    cmd({ type: "layout.patch", boardId: "root", removePlacements: ["p-restored"], trashReason: "delete" }, { "board:root": boardRev(store, "root") }),
  );
  const emptyRes = await store.emptyTrash({ trashOrphanNotes: true });
  assert.equal(emptyRes.trashedVaultFiles, 0);
  assert.equal(await stat(join(vaultRoot, innerPath)).then(() => true, () => false), true);
});

test("subboard.pack moves tree/notes/relations cleanly, protects shared/custom notes, and supports single-step Undo/Redo", async () => {
  const vaultRoot = join(tempDir, "vault-pack");
  const port = createDiskVaultPort(vaultRoot);
  const store = new storeMod.VaultStore(port, {
    statePath: ".obsidian/plugins/youjula-workbench/state.json",
    notesRootDir: "Youjula Workbench/画板",
    attachmentsDir: "Youjula Workbench/attachments",
  });
  await store.execute(cmd({ type: "board.create", id: "main", title: "Main" }));
  await store.execute(cmd({ type: "board.create", id: "otherA", title: "BoardA" }));

  await store.execute(cmd({ type: "source.create", id: "s-owned", kind: "note", title: "Owned", text: "1" }));
  await store.execute(cmd({ type: "source.create", id: "s-shared", kind: "note", title: "SharedFromA", text: "2" }));
  await store.execute(cmd({ type: "source.create", id: "s-ext", kind: "note", title: "External", text: "3" }));
  await store.execute(
    cmd({ type: "layout.patch", boardId: "otherA", placements: [{ id: "pa-shared", boardId: "otherA", sourceId: "s-shared", x: 10, y: 10, w: 200, h: 120 }] }, { "board:otherA": 0, "source:s-shared": 1 }),
  );
  await store.execute(
    cmd(
      {
        type: "subboard.create",
        boardId: "main",
        subBoard: { id: "nested-sub", title: "InnerSub" },
        placement: { id: "p-nested", boardId: "main", sourceId: "", subBoardId: "nested-sub", x: 500, y: 100, w: 204, h: 128 },
      },
      { "board:main": 0 },
    ),
  );
  await store.execute(
    cmd(
      {
        type: "layout.patch",
        boardId: "main",
        placements: [
          { id: "f-unsel", boardId: "main", sourceId: "", frame: { schemaVersion: 1, title: "UnselectedFrame" }, x: 80, y: 80, w: 300, h: 240 },
          { id: "p-owned", boardId: "main", sourceId: "s-owned", frameId: "f-unsel", x: 100, y: 120, w: 200, h: 120 },
          { id: "p-shared", boardId: "main", sourceId: "s-shared", x: 340, y: 120, w: 200, h: 120 },
          { id: "p-ext", boardId: "main", sourceId: "s-ext", x: 40, y: 400, w: 200, h: 120 },
        ],
        relations: [
          { id: "r-inner", boardId: "main", from: "p-owned", to: "p-shared", fromPort: "right", toPort: "left" },
          { id: "r-boundary", boardId: "main", from: "p-ext", to: "p-owned", fromPort: "right", toPort: "left" },
        ],
      },
      { "board:main": boardRev(store, "main"), "source:s-owned": 1, "source:s-shared": 1, "source:s-ext": 1 },
    ),
  );

  const sharedPathBefore = store.getSourceNotePath("s-shared");
  const packRes = await store.execute(
    cmd(
      {
        type: "subboard.pack",
        parentBoardId: "main",
        subBoard: { id: "packed-sb", title: "PackedGroup", icon: "layers", accent: "indigo" },
        portalPlacement: { id: "p-portal", boardId: "main", sourceId: "", subBoardId: "packed-sb", x: 260, y: 120, w: 204, h: 128 },
        movePlacementIds: ["p-owned", "p-shared", "p-nested"],
        packedPlacements: [
          { id: "p-owned", boardId: "packed-sb", sourceId: "s-owned", x: 120, y: 120, w: 200, h: 120 },
          { id: "p-shared", boardId: "packed-sb", sourceId: "s-shared", x: 360, y: 120, w: 200, h: 120 },
          { id: "p-nested", boardId: "packed-sb", sourceId: "", subBoardId: "nested-sub", x: 600, y: 120, w: 204, h: 128 },
        ],
        movedRelations: [{ id: "r-inner", boardId: "packed-sb", from: "p-owned", to: "p-shared", fromPort: "right", toPort: "left" }],
        rewiredRelations: [{ id: "r-rewired", boardId: "main", from: "p-ext", to: "p-portal", fromPort: "right", toPort: "left" }],
        removeRelationIds: ["r-boundary"],
      },
      { "board:main": boardRev(store, "main"), "board:nested-sub": boardRev(store, "nested-sub") },
    ),
  );
  assert.equal(packRes.status, "committed");
  assert.ok(store.getSourceNotePath("s-owned").includes("/Main/PackedGroup/"));
  assert.equal(store.getSourceNotePath("s-shared"), sharedPathBefore, "Shared source owned by BoardA must NOT be stolen");
  assert.equal(store.snapshot().boards.find((b) => b.id === "nested-sub")?.parentBoardId, "packed-sb");

  // Undo unpacks cleanly + restores frameId + moves owned .md back
  const undoPack = await store.execute(cmd({ type: "undo", targetId: packRes.commandId }, allRevsExpected(store)));
  assert.equal(undoPack.status, "committed");
  assert.equal(store.hasBoard("packed-sb"), false);
  assert.equal(store.snapshot().placements.find((p) => p.id === "p-owned")?.frameId, "f-unsel");
  assert.ok(store.getSourceNotePath("s-owned").endsWith("/Main/Owned.md"));

  // Redo packs cleanly again, then modifying inside blocks Undo with SUBBOARD_UNDO_BLOCKED:
  const redoPack = await store.execute(cmd({ type: "undo", targetId: undoPack.commandId }, allRevsExpected(store)));
  assert.equal(redoPack.status, "committed");
  await store.execute(cmd({ type: "source.create", id: "s-new", kind: "note", title: "AddedInside", text: "y" }));
  await store.execute(
    cmd(
      { type: "layout.patch", boardId: "packed-sb", placements: [{ id: "p-new", boardId: "packed-sb", sourceId: "s-new", x: 20, y: 20, w: 200, h: 120 }] },
      { "board:packed-sb": boardRev(store, "packed-sb"), "source:s-new": 1 },
    ),
  );
  const blocked = await store.execute(cmd({ type: "undo", targetId: redoPack.commandId }, allRevsExpected(store)));
  assert.equal(blocked.status, "rejected");
  assert.match(blocked.error, /^SUBBOARD_UNDO_BLOCKED:/);
});

test("ObsidianWorkspace integration: expected(), rename via board.rename, clipboard filter, and safe blocked undo", async () => {
  const vaultRoot = join(tempDir, "vault-ws");
  const store = new storeMod.VaultStore(createDiskVaultPort(vaultRoot), {
    statePath: ".obsidian/plugins/youjula-workbench/state.json",
    notesRootDir: "Youjula Workbench/画板",
    attachmentsDir: "Youjula Workbench/attachments",
  });
  await store.ensureLoaded();
  const w = new bridgeMod.ObsidianWorkspace(store);
  w.token = store.token;
  w.workspaceId = store.workspaceId;
  w.writable = true;
  await w.api("commands", {
    commandId: globalThis.crypto.randomUUID(),
    generation: 1,
    expected: {},
    action: { type: "board.create", id: "root-ws", title: "RootWS" },
  });
  await w.refresh();
  assert.equal(w.openBoard("root-ws"), true);
  w.previewView({
    panel: { mode: "float", collapsed: true, x: 16, y: 120, w: 400, h: 500, ghost: false },
  });

  const createRes = await w.createSubBoard(
    { id: "sb-ws", title: "SubWS", icon: "folder", accent: "indigo" },
    { id: "p-ws", boardId: w.active, sourceId: "", subBoardId: "sb-ws", x: 100, y: 100, w: 204, h: 128 },
  );
  assert.equal(createRes?.status, "committed");

  // Layout patch moving sub-board card must not emit invalid `source:` expected revision
  const pCard = w.cards.find((c) => c.id === "p-ws");
  assert.ok(pCard);
  const moveRes = await w.patch([{ ...pCard, x: 220, y: 180 }]);
  assert.equal(moveRes?.status, "committed");

  // Inline rename routes through board.rename cleanly
  w.editTitle(w.cards.find((c) => c.id === "p-ws"), "SubWS_Renamed");
  const renamed = await w.saveTitle(w.cards.find((c) => c.id === "p-ws"));
  assert.equal(renamed, true);
  assert.equal(w.state.boards.find((b) => b.id === "sb-ws")?.title, "SubWS_Renamed");

  // board.update immediately invalidates ObsidianWorkspace.cachedCards
  const updRes = await w.updateBoard("sb-ws", {
    icon: "film",
    accent: "rose",
    coverPreset: "sunset",
    coverStyle: "framed",
  });
  assert.equal(updRes?.status, "committed");
  const updatedStats = w.cards.find((c) => c.id === "p-ws")?.subBoardStats;
  assert.equal(updatedStats?.icon, "film");
  assert.equal(updatedStats?.accent, "rose");
  assert.equal(updatedStats?.coverPreset, "sunset");
  assert.equal(updatedStats?.coverStyle, "framed");

  // Switching into brand-new sub-board inherits collapsed panel state instead of opening default floating panel
  w.switchBoard("sb-ws");
  assert.equal(w.view.panel.collapsed, true);
  w.switchBoard("root-ws");

  // Clipboard & duplicate skip sub-board portals safely
  w.selected = ["p-ws"];
  assert.equal(w.copySelection(), null);
  assert.match(w.error, /暂不支持复制/);
  assert.equal(clipMod.captureCollection(w.state, w.active, ["p-ws"], w.workspaceId), null);

  // Add item inside sb-ws, try undo -> rejected without poisoning rejectedDrafts
  const cr2 = await w.createSubBoard(
    { id: "sb-ws2", title: "WillBlock" },
    { id: "p-ws2", boardId: w.active, sourceId: "", subBoardId: "sb-ws2", x: 40, y: 40, w: 204, h: 128 },
  );
  assert.equal(cr2?.status, "committed");
  // Place note directly into sb-ws2 via store to simulate user adding content inside subboard
  await store.execute(cmd({ type: "source.create", id: "s-inside", kind: "note", title: "Inside", text: "v" }));
  await store.execute(
    cmd(
      { type: "layout.patch", boardId: "sb-ws2", placements: [{ id: "p-in2", boardId: "sb-ws2", sourceId: "s-inside", x: 20, y: 20, w: 200, h: 120 }] },
      { "board:sb-ws2": 0, "source:s-inside": 1 },
    ),
  );
  await w.refresh();
  await w.undo();
  assert.equal(w.rejectedDrafts.length, 0, "Blocked subboard undo must NOT poison rejectedDrafts");
  assert.equal(w.canNavigate(), true);
  await store.flushPendingSave(); // Switching boards queued a debounced view-state write.
});

test("copyPositions skips directly-selected and frame-contained sub-board portals", () => {
  const placements = [
    { id: "p-note", boardId: "b0", sourceId: "s-note", x: 10, y: 10, w: 240, h: 160 },
    { id: "p-sub", boardId: "b0", sourceId: "", subBoardId: "sb-1", x: 300, y: 10, w: 204, h: 128 },
    {
      id: "p-frame",
      boardId: "b0",
      sourceId: "",
      frame: { title: "Group", layout: "column" },
      x: 10,
      y: 220,
      w: 280,
      h: 400,
    },
    { id: "p-in-note", boardId: "b0", sourceId: "s-2", frameId: "p-frame", x: 26, y: 268, w: 248, h: 120 },
    { id: "p-in-sub", boardId: "b0", sourceId: "", subBoardId: "sb-2", frameId: "p-frame", x: 26, y: 400, w: 204, h: 128 },
  ];

  const directCopies = domainMod.copyPositions(placements, ["p-note", "p-sub"], { x: 40, y: 40 });
  assert.deepEqual(
    directCopies.map((p) => p.id),
    ["p-note"],
  );

  const frameCopies = domainMod.copyPositions(placements, ["p-frame"], { x: 40, y: 40 });
  assert.deepEqual(
    frameCopies.map((p) => p.id).sort(),
    ["p-frame", "p-in-note"],
  );
});

test("buildSubboardPackAction handles frame expansion, rewired/deduped relations, column reflow, and depth guard", () => {
  const snapshot = {
    boards: [
      { id: "root", title: "Root", revision: 0 },
      { id: "d1", title: "D1", revision: 0, parentBoardId: "root" },
      { id: "d2", title: "D2", revision: 0, parentBoardId: "d1" },
      { id: "d3", title: "D3", revision: 0, parentBoardId: "d2" },
    ],
    sources: [],
    versions: [],
    placements: [
      { id: "p-col", boardId: "root", sourceId: "", frame: { schemaVersion: 1, title: "Col", layout: "column" }, x: 40, y: 40, w: 320, h: 380 },
      { id: "p-m1", boardId: "root", sourceId: "s1", frameId: "p-col", x: 54, y: 96, w: 292, h: 120 },
      { id: "p-m2", boardId: "root", sourceId: "s2", frameId: "p-col", x: 54, y: 228, w: 292, h: 120 },
      { id: "p-f", boardId: "root", sourceId: "", frame: { schemaVersion: 1, title: "Grp", layout: "free" }, x: 420, y: 40, w: 300, h: 240 },
      { id: "p-fm", boardId: "root", sourceId: "s3", frameId: "p-f", x: 440, y: 100, w: 220, h: 120 },
      { id: "p-out", boardId: "root", sourceId: "s4", x: 800, y: 100, w: 220, h: 120 },
      { id: "p-port-d1", boardId: "root", sourceId: "", subBoardId: "d1", x: 420, y: 320, w: 204, h: 128 },
    ],
    relations: [
      { id: "r-int", boardId: "root", from: "p-m1", to: "p-fm", fromPort: "out", toPort: "in" },
      { id: "r-ext1", boardId: "root", from: "p-m1", to: "p-out", fromPort: "out", toPort: "in" },
      { id: "r-ext2", boardId: "root", from: "p-fm", to: "p-out", fromPort: "out", toPort: "in" },
    ],
    views: [],
  };

  let relSeq = 0;
  const built = domainMod.buildSubboardPackAction({
    snapshot,
    parentBoardId: "root",
    selectedIds: ["p-m1", "p-f"],
    newSubBoardId: "new-sb",
    portalPlacementId: "new-port",
    newRelationId: () => `rw-${++relSeq}`,
  });
  assert.equal(built.ok, true);
  assert.deepEqual(built.action.movePlacementIds.sort(), ["p-f", "p-fm", "p-m1"]);
  // p-m1 leaves unselected p-col so external frameId stripped + column reflows remaining p-m2
  const packedM1 = built.action.packedPlacements.find((p) => p.id === "p-m1");
  const packedFm = built.action.packedPlacements.find((p) => p.id === "p-fm");
  assert.equal(packedM1?.frameId, undefined);
  assert.equal(packedFm?.frameId, "p-f");
  assert.equal(built.action.movedRelations.map((r) => r.id).join(","), "r-int");
  assert.deepEqual(built.action.removeRelationIds.sort(), ["r-ext1", "r-ext2"]);
  assert.equal(built.action.rewiredRelations.length, 1);
  assert.equal(built.action.rewiredRelations[0].from, "new-port");
  assert.equal(built.action.rewiredRelations[0].to, "p-out");
  assert.ok((built.action.parentReflowPlacements?.length ?? 0) >= 1);

  // Depth guard: reparenting d1 (with subtree height 2: d1->d2->d3) would reach depth 4 > MAX_SUBBOARD_DEPTH(3)
  const overDepth = domainMod.buildSubboardPackAction({
    snapshot,
    parentBoardId: "root",
    selectedIds: ["p-port-d1", "p-out"],
    newSubBoardId: "too-deep",
    portalPlacementId: "too-deep-port",
  });
  assert.equal(overDepth.ok, false);
  assert.match(overDepth.reason, /4 层上限/);
});

test("ObsidianWorkspace.packSubBoard executes buildSubboardPackAction, selects portal, and undoes cleanly", async () => {
  const vaultRoot = join(tempDir, "vault-pack-ws");
  const store = new storeMod.VaultStore(createDiskVaultPort(vaultRoot), {
    statePath: ".obsidian/plugins/youjula-workbench/state.json",
    notesRootDir: "Youjula Workbench/画板",
    attachmentsDir: "Youjula Workbench/attachments",
  });
  await store.ensureLoaded();
  const w = new bridgeMod.ObsidianWorkspace(store);
  w.token = store.token;
  w.workspaceId = store.workspaceId;
  w.writable = true;

  await w.api("commands", {
    commandId: globalThis.crypto.randomUUID(),
    generation: 1,
    expected: {},
    action: { type: "board.create", id: "b-root", title: "RootPack" },
  });
  await store.execute(cmd({ type: "source.create", id: "s-a", kind: "note", title: "A", text: "a" }));
  await store.execute(cmd({ type: "source.create", id: "s-b", kind: "note", title: "B", text: "b" }));
  await store.execute(cmd({ type: "source.create", id: "s-c", kind: "note", title: "C", text: "c" }));
  await store.execute(
    cmd(
      {
        type: "layout.patch",
        boardId: "b-root",
        placements: [
          { id: "pa", boardId: "b-root", sourceId: "s-a", x: 100, y: 100, w: 220, h: 140 },
          { id: "pb", boardId: "b-root", sourceId: "s-b", x: 380, y: 100, w: 220, h: 140 },
          { id: "pc", boardId: "b-root", sourceId: "s-c", x: 700, y: 100, w: 220, h: 140 },
        ],
        relations: [
          { id: "rab", boardId: "b-root", from: "pa", to: "pb", fromPort: "out", toPort: "in" },
          { id: "rbc", boardId: "b-root", from: "pb", to: "pc", fromPort: "out", toPort: "in" },
        ],
      },
      { "board:b-root": 0, "source:s-a": 1, "source:s-b": 1, "source:s-c": 1 },
    ),
  );
  await w.refresh();
  w.openBoard("b-root");

  const built = domainMod.buildSubboardPackAction({
    snapshot: w.state,
    parentBoardId: w.active,
    selectedIds: ["pa", "pb"],
    newSubBoardId: "sb-packed",
    portalPlacementId: "pl-packed",
    title: "核心思路",
  });
  assert.equal(built.ok, true);
  const res = await w.packSubBoard(built.action);
  assert.equal(res?.status, "committed");
  assert.deepEqual(w.selected, ["pl-packed"]);
  assert.ok(w.cards.some((c) => c.id === "pl-packed" && c.subBoardId === "sb-packed"));
  assert.equal(w.relations.some((r) => r.from === "pl-packed" && r.to === "pc"), true);

  await w.undo();
  assert.equal(w.state.boards.some((b) => b.id === "sb-packed"), false);
  assert.equal(w.cards.some((c) => c.id === "pa"), true);
  assert.equal(w.relations.some((r) => r.id === "rbc"), true);
});

test("visibleBoardTreeItems & summarizeSubBoardSubtree hide trashed portal-less sub-boards, restore visibility on undo, and count shared vs exclusive sources", () => {
  const boards = [
    { id: "root", title: "Root", revision: 0 },
    { id: "sub1", title: "Sub1", revision: 0, parentBoardId: "root" },
    { id: "sub2", title: "Sub2Nested", revision: 0, parentBoardId: "sub1" },
    { id: "legacy-orphan", title: "LegacyOrphan", revision: 0, parentBoardId: "root" },
  ];
  const placements = [
    // sub1 portal was deleted to Trash; sub2 portal is still inside sub1; legacy-orphan has no portal and is NOT in Trash
    { id: "p-port2", boardId: "sub1", sourceId: "", subBoardId: "sub2", x: 10, y: 10, w: 204, h: 128 },
    { id: "p-shared-r", boardId: "root", sourceId: "s-shared", x: 10, y: 10, w: 240, h: 160 },
    { id: "p-shared-s1", boardId: "sub1", sourceId: "s-shared", x: 10, y: 200, w: 240, h: 160 },
    { id: "p-excl-s2", boardId: "sub2", sourceId: "s-excl", x: 10, y: 10, w: 240, h: 160 },
  ];
  const trashed = [
    {
      boardId: "root",
      placement: { id: "p-port1", boardId: "root", sourceId: "", subBoardId: "sub1" },
    },
    {
      boardId: "sub1",
      placement: { id: "p-nested-trash", boardId: "sub1", sourceId: "s-nested-trash" },
    },
  ];

  // When sub1 portal is in Trash, both sub1 and its nested child sub2 are hidden; legacy-orphan stays visible
  const visible = domainMod.visibleBoardTreeItems(boards, placements, trashed);
  assert.deepEqual(
    visible.map((i) => i.board.id),
    ["root", "legacy-orphan"],
  );
  assert.equal(visible.find((i) => i.board.id === "legacy-orphan")?.hasPortal, false);

  // Restoring sub1 portal (undo / restore) brings sub1 and sub2 back immediately
  const restoredPlacements = [
    ...placements,
    { id: "p-port1", boardId: "root", sourceId: "", subBoardId: "sub1", x: 300, y: 10, w: 204, h: 128 },
  ];
  const visibleRestored = domainMod.visibleBoardTreeItems(boards, restoredPlacements, []);
  assert.deepEqual(
    visibleRestored.map((i) => i.board.id),
    ["root", "sub1", "sub2", "legacy-orphan"],
  );

  // Subtree summary counts nested boards, active cards, nested trashed items, and classifies shared vs exclusive sources
  const summary = domainMod.summarizeSubBoardSubtree(
    { boards, sources: [], versions: [], placements, relations: [], views: [] },
    "sub1",
    trashed,
  );
  assert.equal(summary.childBoardCount, 1);
  assert.equal(summary.cardCount, 2);
  assert.equal(summary.placementCount, 3);
  assert.equal(summary.trashedCount, 1);
  assert.deepEqual(summary.sharedSourceIds, ["s-shared"]);
  assert.deepEqual(summary.exclusiveSourceIds.sort(), ["s-excl", "s-nested-trash"]);
  assert.equal(summary.isEmpty, false);
});

test("emptyTrash auto-purges empty trashed sub-boards (incl. nested empty) and cleans non-empty sub-boards when deleteSubBoards is true", async () => {
  const vaultRoot = join(tempDir, "vault-empty-subboards");
  const counters = { writes: 0, mdWrites: 0, renames: 0, failRenameOn: 0, trashed: [] };
  const port = createDiskVaultPort(vaultRoot, counters);
  const store = new storeMod.VaultStore(port, {
    statePath: ".obsidian/plugins/youjula-workbench/state.json",
    notesRootDir: "Youjula Workbench/画板",
    attachmentsDir: "Youjula Workbench/attachments",
  });

  await store.execute(cmd({ type: "board.create", id: "root", title: "Root" }));
  await store.execute(
    cmd(
      {
        type: "subboard.create",
        boardId: "root",
        subBoard: { id: "empty-parent", title: "EmptyParent" },
        placement: { id: "p-ep", boardId: "root", sourceId: "", subBoardId: "empty-parent", x: 40, y: 40, w: 204, h: 128 },
      },
      { "board:root": boardRev(store, "root") },
    ),
  );
  await store.execute(
    cmd(
      {
        type: "subboard.create",
        boardId: "empty-parent",
        subBoard: { id: "empty-child", title: "EmptyChild" },
        placement: { id: "p-ec", boardId: "empty-parent", sourceId: "", subBoardId: "empty-child", x: 40, y: 40, w: 204, h: 128 },
      },
      { "board:empty-parent": boardRev(store, "empty-parent") },
    ),
  );
  await store.execute(
    cmd({
      type: "view.set",
      view: {
        id: "dev_empty-parent",
        boardId: "empty-parent",
        revision: 0,
        x: 0,
        y: 0,
        zoom: 1,
        panel: { mode: "float", collapsed: true, x: 16, y: 120, w: 400, h: 500, ghost: false },
      },
    }, { "view:dev_empty-parent": 0 }),
  );
  // Also create a non-empty sub-board with an exclusive note and a shared note
  await store.execute(
    cmd(
      {
        type: "subboard.create",
        boardId: "root",
        subBoard: { id: "non-empty", title: "NonEmpty" },
        placement: { id: "p-ne", boardId: "root", sourceId: "", subBoardId: "non-empty", x: 300, y: 40, w: 204, h: 128 },
      },
      { "board:root": boardRev(store, "root") },
    ),
  );
  await store.execute(cmd({ type: "source.create", id: "s-ne-only", kind: "note", title: "OnlyInSub", text: "only" }));
  await store.execute(cmd({ type: "source.create", id: "s-ne-shared", kind: "note", title: "SharedNote", text: "shared" }));
  await store.execute(
    cmd(
      {
        type: "layout.patch",
        boardId: "non-empty",
        placements: [
          { id: "pl-ne-1", boardId: "non-empty", sourceId: "s-ne-only", x: 20, y: 20, w: 220, h: 120 },
          { id: "pl-ne-2", boardId: "non-empty", sourceId: "s-ne-shared", x: 260, y: 20, w: 220, h: 120 },
        ],
      },
      { "board:non-empty": boardRev(store, "non-empty"), "source:s-ne-only": 1, "source:s-ne-shared": 1 },
    ),
  );
  await store.execute(
    cmd(
      {
        type: "layout.patch",
        boardId: "root",
        placements: [{ id: "pl-root-shared", boardId: "root", sourceId: "s-ne-shared", x: 20, y: 300, w: 220, h: 120 }],
      },
      { "board:root": boardRev(store, "root"), "source:s-ne-shared": 1 },
    ),
  );

  // Trash nested empty-child, then empty-parent, then non-empty
  await store.execute(
    cmd({ type: "layout.patch", boardId: "empty-parent", removePlacements: ["p-ec"], trashReason: "delete" }, { "board:empty-parent": boardRev(store, "empty-parent") }),
  );
  await store.execute(
    cmd({ type: "layout.patch", boardId: "root", removePlacements: ["p-ep", "p-ne"], trashReason: "delete" }, { "board:root": boardRev(store, "root") }),
  );

  // Empty trash WITHOUT deleteSubBoards: empty-child & empty-parent auto-purge (zero [无入口]), non-empty stays intact!
  const emptyAuto = await store.emptyTrash({ trashOrphanNotes: false });
  assert.equal(emptyAuto.clearedCount, 3);
  assert.deepEqual(emptyAuto.deletedBoardIds?.sort(), ["empty-child", "empty-parent"]);
  assert.equal(store.hasBoard("empty-child"), false);
  assert.equal(store.hasBoard("empty-parent"), false);
  assert.equal(store.snapshot().views.some((v) => v.boardId === "empty-parent"), false);
  assert.equal(store.hasBoard("non-empty"), true);
  assert.equal(await port.exists(store.getSourceNotePath("s-ne-only")), true);

  // Recreate portal for non-empty via buildRecreatePortalPlacement, delete again, then empty with deleteSubBoards: true
  const snapBeforeRecreate = store.snapshot();
  const rebuilt = domainMod.buildRecreatePortalPlacement({
    snapshot: snapBeforeRecreate,
    subBoardId: "non-empty",
    placementId: "p-ne-rebuilt",
  });
  assert.equal(rebuilt.ok, true);
  await store.execute(
    cmd(
      { type: "layout.patch", boardId: rebuilt.parentBoardId, placements: [rebuilt.placement] },
      { "board:root": boardRev(store, "root"), "board:non-empty": boardRev(store, "non-empty") },
    ),
  );
  await store.execute(
    cmd({ type: "layout.patch", boardId: "root", removePlacements: ["p-ne-rebuilt"], trashReason: "delete" }, { "board:root": boardRev(store, "root") }),
  );
  const onlyPath = store.getSourceNotePath("s-ne-only");
  const fullPurge = await store.emptyTrash({ trashOrphanNotes: true, deleteSubBoards: true });
  assert.deepEqual(fullPurge.deletedBoardIds, ["non-empty"]);
  assert.equal(store.hasBoard("non-empty"), false);
  assert.equal(await port.exists(onlyPath), false, "Exclusive note inside deleted sub-board must be trashed");
  assert.equal(store.snapshot().sources.some((s) => s.id === "s-ne-only"), false);
  assert.equal(store.snapshot().sources.some((s) => s.id === "s-ne-shared"), true, "Shared note must survive");
  assert.equal(await port.exists(store.getSourceNotePath("s-ne-shared")), true);
  assert.equal(
    domainMod.visibleBoardTreeItems(store.snapshot().boards, store.snapshot().placements, await store.listTrash()).length,
    1,
  );
});

test("board.delete protects shared Sources & external customDir notes, cleans nested trash/ledger/dirs, falls back active board, and refuses last root board", async () => {
  const vaultRoot = join(tempDir, "vault-board-delete");
  const counters = { writes: 0, mdWrites: 0, renames: 0, failRenameOn: 0, trashed: [] };
  const port = createDiskVaultPort(vaultRoot, counters);
  const store = new storeMod.VaultStore(port, {
    statePath: ".obsidian/plugins/youjula-workbench/state.json",
    notesRootDir: "Youjula Workbench/画板",
    attachmentsDir: "Youjula Workbench/attachments",
  });
  await store.ensureLoaded();
  const w = new bridgeMod.ObsidianWorkspace(store);
  w.token = store.token;
  w.workspaceId = store.workspaceId;
  w.writable = true;

  await w.api("commands", {
    commandId: globalThis.crypto.randomUUID(),
    generation: 1,
    expected: {},
    action: { type: "board.create", id: "root1", title: "RootOne" },
  });
  await w.refresh();
  assert.equal(w.openBoard("root1"), true);

  // Refuses deleting the last remaining root board without poisoning rejectedDrafts
  const lastRootRes = await w.deleteBoard("root1", { trashOrphanNotes: true });
  assert.equal(lastRootRes?.status, "rejected");
  assert.match(lastRootRes?.error ?? "", /最后一个根画板/);
  assert.equal(w.rejectedDrafts.length, 0);
  assert.equal(w.canNavigate(), true);

  // Create second root board so root1/root2 exist, plus sub1 -> sub2 under root1
  await w.api("commands", {
    commandId: globalThis.crypto.randomUUID(),
    generation: 1,
    expected: {},
    action: { type: "board.create", id: "root2", title: "RootTwo" },
  });
  await w.refresh();

  await w.createSubBoard(
    { id: "sub1", title: "SubOne" },
    { id: "p-sub1", boardId: "root1", sourceId: "", subBoardId: "sub1", x: 100, y: 100, w: 204, h: 128 },
    "root1",
  );
  await w.createSubBoard(
    { id: "sub2", title: "SubTwo" },
    { id: "p-sub2", boardId: "sub1", sourceId: "", subBoardId: "sub2", x: 100, y: 100, w: 204, h: 128 },
    "sub1",
  );

  // Create: (1) s-shared originally owned by sub1, also placed on root2;
  // (2) s-excl exclusive inside sub2; (3) s-ext external customDir inside sub1; (4) s-nested-tr trashed inside sub1
  await store.execute(cmd({ type: "source.create", id: "s-shared", kind: "note", title: "SharedFromSub", text: "keep me" }));
  await store.execute(cmd({ type: "source.create", id: "s-excl", kind: "note", title: "ExclInSub2", text: "delete me" }));
  await store.execute(cmd({ type: "source.create", id: "s-ext", kind: "note", title: "ExtInSub1", text: "external" }));
  await store.execute(cmd({ type: "source.create", id: "s-nested-tr", kind: "note", title: "NestedTrash", text: "nested" }));

  await store.execute(
    cmd(
      {
        type: "layout.patch",
        boardId: "sub1",
        placements: [
          { id: "pl-shared-sub1", boardId: "sub1", sourceId: "s-shared", x: 20, y: 20, w: 220, h: 120 },
          { id: "pl-ext-sub1", boardId: "sub1", sourceId: "s-ext", x: 260, y: 20, w: 220, h: 120 },
          { id: "pl-ntr-sub1", boardId: "sub1", sourceId: "s-nested-tr", x: 500, y: 20, w: 220, h: 120 },
        ],
      },
      { "board:sub1": boardRev(store, "sub1"), "source:s-shared": 1, "source:s-ext": 1, "source:s-nested-tr": 1 },
    ),
  );
  await store.execute(
    cmd(
      {
        type: "layout.patch",
        boardId: "sub2",
        placements: [{ id: "pl-excl-sub2", boardId: "sub2", sourceId: "s-excl", x: 20, y: 20, w: 220, h: 120 }],
      },
      { "board:sub2": boardRev(store, "sub2"), "source:s-excl": 1 },
    ),
  );
  await store.execute(
    cmd(
      {
        type: "layout.patch",
        boardId: "root2",
        placements: [{ id: "pl-shared-root2", boardId: "root2", sourceId: "s-shared", x: 20, y: 20, w: 220, h: 120 }],
      },
      { "board:root2": boardRev(store, "root2"), "source:s-shared": 1 },
    ),
  );
  // Move s-ext to an external folder via handleExternalRename so sourceCustomDirs is set
  const extOrigPath = store.getSourceNotePath("s-ext");
  const extMovedPath = "Archive/ExternalNote.md";
  await port.rename(extOrigPath, extMovedPath);
  assert.equal(await store.handleExternalRename(extOrigPath, extMovedPath), true);

  // Trash s-nested-tr inside sub1
  await store.execute(
    cmd({ type: "layout.patch", boardId: "sub1", removePlacements: ["pl-ntr-sub1"], trashReason: "delete" }, { "board:sub1": boardRev(store, "sub1") }),
  );
  await w.refresh();

  // Switch active board to sub2 and record a workspace history command inside sub2
  w.openBoard("sub2");
  assert.equal(w.active, "sub2");
  await w.patch([{ id: "pl-excl-sub2", boardId: "sub2", sourceId: "s-excl", x: 80, y: 90, w: 220, h: 120 }]);
  assert.ok(w.history.length >= 1);

  const sharedOldPath = store.getSourceNotePath("s-shared");
  const exclPath = store.getSourceNotePath("s-excl");
  const nestedTrashPath = store.getSourceNotePath("s-nested-tr");
  assert.ok(sharedOldPath.includes("/RootOne/SubOne/"));

  // Delete sub1 (while active board is nested sub2!)
  const delSubRes = await w.deleteBoard("sub1", { trashOrphanNotes: true });
  assert.equal(delSubRes?.status, "committed");

  // Active board fell back safely to root1, portal p-sub1 removed, sub1 & sub2 purged
  assert.equal(w.active, "root1");
  assert.equal(store.hasBoard("sub1"), false);
  assert.equal(store.hasBoard("sub2"), false);
  assert.equal(store.snapshot().placements.some((p) => p.id === "p-sub1"), false);
  assert.equal((await store.listTrash()).length, 0, "Nested trashed item inside sub1 must be cleaned");

  // Cross-board shared Source survived, sourceBoardIds reassigned to root2, and .md moved to RootTwo/
  const sharedNewPath = store.getSourceNotePath("s-shared");
  assert.ok(sharedNewPath.includes("/RootTwo/"), `Expected shared note moved to RootTwo/, got ${sharedNewPath}`);
  assert.equal(await port.exists(sharedOldPath), false);
  assert.equal(await port.exists(sharedNewPath), true);

  // Exclusive notes trashed, external customDir note protected, empty subboard dirs cleaned
  assert.equal(await port.exists(exclPath), false);
  assert.equal(await port.exists(nestedTrashPath), false);
  assert.equal(await port.exists(extMovedPath), true, "External customDir note must NOT be deleted");
  assert.equal(await port.exists("Youjula Workbench/画板/RootOne/SubOne"), false, "Empty subboard folder must be removed");

  // Stale sourceBoardIds & ledger purged; client history pruned so undo does not touch deleted sub1/sub2
  const persisted = JSON.parse(await port.readText(".obsidian/plugins/youjula-workbench/state.json"));
  assert.equal(Object.values(persisted.sourceBoardIds || {}).some((bid) => bid === "sub1" || bid === "sub2"), false);
  assert.equal(persisted.sourceBoardIds["s-shared"], "root2");
  assert.equal(w.history.some((id) => id === delSubRes.commandId), false);
  const directUndoDel = await store.execute(cmd({ type: "undo", targetId: delSubRes.commandId }, allRevsExpected(store)));
  assert.equal(directUndoDel.status, "rejected");

  // Verify deleting one of two root boards (root2) while keep-notes (trashOrphanNotes: false) moves shared/kept note cleanly and leaves root1
  const delRoot2 = await w.deleteBoard("root2", { trashOrphanNotes: false });
  assert.equal(delRoot2?.status, "committed");
  assert.equal(store.hasBoard("root2"), false);
  assert.equal(store.hasBoard("root1"), true);
  assert.equal(await port.exists(store.getSourceNotePath("s-shared")), true, "trashOrphanNotes: false preserves .md");

  // Verify recreateSubBoardPortal + w.emptyTrash() active-board fallback on empty sub-board
  await w.createSubBoard(
    { id: "sub-ws-empty", title: "EmptyWS" },
    { id: "p-ws-empty", boardId: "root1", sourceId: "", subBoardId: "sub-ws-empty", x: 60, y: 60, w: 204, h: 128 },
    "root1",
  );
  await w.remove(["p-ws-empty"], [], { trashReason: "delete" });
  const recreated = await w.recreateSubBoardPortal("sub-ws-empty");
  assert.equal(recreated?.status, "committed");
  assert.equal(w.state.placements.some((p) => p.subBoardId === "sub-ws-empty"), true);
  const portalId = w.state.placements.find((p) => p.subBoardId === "sub-ws-empty")?.id;
  await w.remove([portalId], [], { trashReason: "delete" });
  w.openBoard("sub-ws-empty");
  const wsEmptyRes = await w.emptyTrash({ trashOrphanNotes: false });
  assert.deepEqual(wsEmptyRes.deletedBoardIds, ["sub-ws-empty"]);
  assert.equal(w.active, "root1");
  assert.equal(store.hasBoard("sub-ws-empty"), false);
});

test("board.delete column reflow stale undo does not lock canNavigate and active fallback preserves panel & viewportSyncNonce", async () => {
  const vaultRoot = join(tempDir, "vault-board-delete-reflow-undo");
  await mkdir(vaultRoot, { recursive: true });
  const port = createDiskVaultPort(vaultRoot);
  const store = new storeMod.VaultStore(port);
  const w = new bridgeMod.ObsidianWorkspace(store);
  await store.ensureLoaded();
  w.token = store.token;
  w.workspaceId = store.workspaceId;
  w.device = "obsidian-test";
  w.writable = true;

  await w.api("commands", cmd({ type: "board.create", id: "root1", title: "RootOne" }));
  await w.api("commands", cmd({ type: "board.create", id: "root2", title: "RootTwo" }));
  await w.refresh();
  assert.equal(w.openBoard("root1"), true);

  // Create a column frame on root1 containing sub1 portal above sibling card pl-sib
  await w.patch([
    {
      id: "col-1",
      boardId: "root1",
      sourceId: "",
      x: 100,
      y: 100,
      w: 320,
      h: 420,
      frame: { schemaVersion: 1, title: "Col", layout: "column" },
    },
  ]);
  await w.createSubBoard(
    { id: "sub1", title: "SubOne" },
    { id: "p-sub1", boardId: "root1", sourceId: "", subBoardId: "sub1", frameId: "col-1", x: 116, y: 156, w: 288, h: 128 },
    "root1",
  );
  await store.execute(cmd({ type: "source.create", id: "s-sib", kind: "note", title: "SibNote", text: "sib" }));
  await store.execute(cmd({ type: "source.create", id: "s-sub-only", kind: "note", title: "SubOnly", text: "v1" }));
  await w.refresh();
  await w.patch([
    { id: "pl-sib", boardId: "root1", sourceId: "s-sib", frameId: "col-1", x: 116, y: 300, w: 288, h: 120 },
  ]);
  // Add a layout.patch history entry for pl-sib after placement creation
  await w.patch([
    { id: "pl-sib", boardId: "root1", sourceId: "s-sib", frameId: "col-1", x: 116, y: 312, w: 288, h: 120 },
  ]);
  const sibMoveCmdId = w.history.at(-1);
  assert.ok(sibMoveCmdId);

  // Put s-sub-only on sub1 and record a source.update command in w.history
  await store.execute(
    cmd(
      {
        type: "layout.patch",
        boardId: "sub1",
        placements: [{ id: "pl-sub-only", boardId: "sub1", sourceId: "s-sub-only", x: 60, y: 60, w: 240, h: 140 }],
      },
      { "board:sub1": boardRev(store, "sub1"), "source:s-sub-only": sourceRev(store, "s-sub-only") },
    ),
  );
  await w.refresh();
  w.openBoard("sub1");
  const subCard = w.cards.find((c) => c.sourceId === "s-sub-only");
  assert.ok(subCard);
  w.edit(subCard, "v2");
  await w.saveSource(subCard);
  const srcUpdateCmdId = w.history.at(-1);
  assert.ok(srcUpdateCmdId);

  // Open Console panel while active on sub1, then delete sub1 (triggers column reflow on root1 + active fallback)
  w.previewView({ panel: { ...w.panel, collapsed: false, mode: "right" } });
  const nonceBefore = w.viewportSyncNonce;
  const delRes = await w.deleteBoard("sub1", { trashOrphanNotes: true });
  assert.equal(delRes?.status, "committed");

  // Active fallback preserved panel state, fitted root1 viewport, and bumped viewportSyncNonce
  assert.equal(w.active, "root1");
  assert.equal(w.view.panel.collapsed, false);
  assert.equal(w.view.panel.mode, "right");
  assert.ok(w.viewportSyncNonce > nonceBefore, "Expected viewportSyncNonce increment on active fallback");
  assert.ok(w.view.zoom !== 1 || w.view.x !== 0 || w.view.y !== 0, "Expected computeBoardFitViewport on fallback without saved view");

  // Pruned source.update command for purged s-sub-only immediately
  assert.equal(w.history.includes(srcUpdateCmdId), false, "Expected source.update history for purged source to be pruned");
  assert.equal(w.history.at(-1), sibMoveCmdId);

  // Trigger w.undo() on the remaining layout.patch whose sibling pl-sib was reflowed by board.delete
  await w.undo();
  assert.equal(w.history.includes(sibMoveCmdId), false, "Stale layout.patch must be dropped from history");
  assert.equal(w.rejectedDrafts.length, 0, "Stale undo after column reflow must NOT poison rejectedDrafts");
  assert.equal(w.canNavigate(), true, "canNavigate() must remain true after stale undo");
  assert.equal(w.status, "该历史记录已过期，无法撤销");
  await store.flushPendingSave();
});

test("ObsidianWorkspace restores last active board across init(), ignores deleted ids, and updates on switch/fallback", async () => {
  const vaultRoot = join(tempDir, "vault-last-board-restore");
  await mkdir(vaultRoot, { recursive: true });
  const port = createDiskVaultPort(vaultRoot);
  const store = new storeMod.VaultStore(port);
  await store.ensureLoaded();
  await store.execute(cmd({ type: "board.create", id: "b1", title: "BoardOne" }));
  await store.execute(cmd({ type: "board.create", id: "b2", title: "BoardTwo" }));

  const mem = new Map();
  const prevStorage = globalThis.localStorage;
  const prevWindow = globalThis.window;
  globalThis.window = { innerWidth: 1280, innerHeight: 800 };
  globalThis.localStorage = {
    get length() { return mem.size; },
    key: (i) => Array.from(mem.keys())[i] ?? null,
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => { mem.set(k, String(v)); },
    removeItem: (k) => { mem.delete(k); },
  };
  try {
    const w1 = new bridgeMod.ObsidianWorkspace(store);
    await w1.init();
    assert.equal(w1.error, "");
    assert.equal(w1.active, "b1");
    w1.switchBoard("b2");
    assert.equal(w1.active, "b2");

    // Re-initializing simulates plugin reload / Obsidian restart
    const w2 = new bridgeMod.ObsidianWorkspace(store);
    await w2.init();
    assert.equal(w2.error, "");
    assert.equal(w2.active, "b2");
    assert.equal(w2.screen, "canvas");

    // Deleted saved board falls back cleanly to first root board
    mem.set(`yj-last-board:${store.workspaceId}`, "deleted-board-id");
    const w3 = new bridgeMod.ObsidianWorkspace(store);
    await w3.init();
    assert.equal(w3.error, "");
    assert.equal(w3.active, "b1");
    assert.equal(w3.screen, "canvas");
  } finally {
    globalThis.localStorage = prevStorage;
    globalThis.window = prevWindow;
  }
});

const examplePng = () => Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVRUeJxj+M/A8B8ABQAB/6WJISYAAAAASUVORK5CYII=",
  "base64",
);

async function exampleWorkspace(port) {
  const store = new storeMod.VaultStore(port);
  await store.ensureLoaded();
  await store.execute(cmd({ type: "board.create", id: "mine", title: "示例 · 月球来信" }));
  const w = new bridgeMod.ObsidianWorkspace(store);
  w.writable = true;
  w.token = store.token;
  w.workspaceId = store.workspaceId;
  await w.refresh();
  w.openBoard("mine");
  return { store, w };
}

test("optional example is independent, coalesces requests and reopens edits even after renaming", async () => {
  const vaultRoot = join(tempDir, "optional-example");
  const { store, w } = await exampleWorkspace(createDiskVaultPort(vaultRoot));
  let covers = 0;
  const open = () => domainMod.createExample(w, async () => { covers++; return examplePng(); });
  await Promise.all([open(), open()]);
  const id = w.active;
  assert.notEqual(id, "mine", w.error);
  const snap = store.snapshot();
  assert.equal(covers, 1);
  assert.equal(snap.boards.length, 2);
  assert.equal(snap.boards.find((b) => b.id === "mine").revision, 0);
  assert.ok(snap.placements.every((p) => p.boardId === id));
  assert.equal(snap.relations.length, 8);
  assert.equal(snap.placements.filter((p) => p.frameId).length, 4);
  assert.deepEqual(snap.sources.map((s) => s.kind).sort(), ["checklist", "link", ...Array(7).fill("note")]);
  const link = snap.versions.find((v) => v.link).link;
  assert.equal(link.manualCoverId, store.listAttachments()[0].id);
  assert.ok(w.view.x >= 80 && w.view.x + 1610 * w.view.zoom <= 1280);
  assert.ok(w.view.y >= 80 && w.view.y + 800 * w.view.zoom <= 800);
  const note = snap.sources.find((s) => s.kind === "note");
  await w.run({ type: "source.update", id: note.id, title: "改写", text: "已录完开场" });
  await w.run({ type: "board.rename", id, title: "我的第一期" });
  const edited = store.snapshot();
  assert.equal(w.openBoard("mine"), true);
  await store.reload();
  await w.refresh();
  await open();
  assert.equal(w.active, id);
  assert.deepEqual(store.snapshot(), edited);
  assert.equal(covers, 1);
  assert.ok(w.cards.some((c) => c.text === "已录完开场"));
  assert.equal((await w.deleteBoard(id, { trashOrphanNotes: true })).status, "committed");
  assert.equal(w.active, "mine");
  await open();
  assert.notEqual(w.active, id, "do not reuse a deleted board's discussion key");
  assert.notEqual(w.active, "mine");
  assert.equal(store.snapshot().sources.length, 9);
  assert.equal(store.listAttachments().length, 1);
  assert.ok(!w.cards.some((c) => c.text === "已录完开场"));
});

test("example creation rolls back partial Markdown writes and allows retry without a rejected draft", async () => {
  const vaultRoot = join(tempDir, "failed-example");
  const port = createDiskVaultPort(vaultRoot);
  const { store, w } = await exampleWorkspace(port);
  let notes = 0;
  const write = port.writeText;
  port.writeText = async (path, text) => {
    if (path.endsWith(".md") && ++notes === 3) throw Error("simulated write failure");
    await write(path, text);
  };
  const before = store.snapshot();
  const open = () => domainMod.createExample(w, async () => examplePng());
  await open();
  assert.match(w.error, /simulated write failure/);
  assert.equal(w.active, "mine");
  assert.equal(w.canNavigate(), true);
  assert.deepEqual(store.snapshot(), before);
  const files = await readdir(join(vaultRoot, "Youjula Workbench/画板"), { recursive: true });
  assert.ok(!files.some((file) => file.endsWith(".md")));
  await open();
  assert.notEqual(w.active, "mine", w.error);
  assert.equal(store.listAttachments().length, 1, "reuse pre-uploaded local cover");
  const duplicate = await store.execute(cmd({
    type: "board.create", id: "other", title: "second", exampleCoverId: store.listAttachments()[0].id,
  }, { "board:other": 0 }));
  assert.equal(duplicate.status, "rejected");
  assert.equal(store.snapshot().boards.length, 2);
});

test("opening an example respects read-only mode and navigation during cover rendering", async () => {
  const { store, w } = await exampleWorkspace(createDiskVaultPort(join(tempDir, "cancel-example")));
  const before = store.snapshot();
  w.writable = false;
  let renders = 0;
  await domainMod.createExample(w, async () => { renders++; return examplePng(); });
  assert.equal(renders, 0);
  w.writable = true;
  await domainMod.createExample(w, async () => {
    w.goHome();
    return examplePng();
  });
  assert.equal(w.screen, "home");
  assert.deepEqual(store.snapshot(), before);
  assert.equal(store.listAttachments().length, 0);
});

test("role examples coexist with legacy cover-only boards and keep independent edits after reload and deletion", async () => {
  const { store, w } = await exampleWorkspace(createDiskVaultPort(join(tempDir, "example-catalog")));
  const { EXAMPLES, createExample } = domainMod;
  assert.deepEqual(EXAMPLES.map((e) => e.key), ["lunar-podcast", "product-launch", "design-studio", "research", "travel"]);
  const { id: exampleCoverId } = await store.putAttachment(examplePng(), "旧版.png");
  const old = await store.execute(cmd({
    type: "board.create", id: "old", title: "旧版节目", exampleCoverId,
  }, { "board:old": 0 }));
  assert.equal(old.status, "committed");
  await w.refresh();
  const ids = new Map();
  const rendered = [];
  const expectedGeometry = {
    "lunar-podcast": [9, 2, 8, 1610, 800],
    "product-launch": [9, 2, 7, 1632, 800],
    "design-studio": [9, 1, 8, 1628, 802],
    research: [9, 1, 7, 1624, 810],
    travel: [10, 1, 9, 1620, 820],
  };
  const open = (key) => createExample(w, async (selected) => {
    rendered.push(selected);
    return examplePng();
  }, key);
  for (const { key } of EXAMPLES) {
    await Promise.all([open(key), open(key)]);
    const board = w.state.boards.find((b) => b.example === key);
    assert.equal(w.active, board?.id, w.error || key);
    ids.set(key, w.active);
    const all = w.state.placements.filter((p) => p.boardId === w.active);
    assert.ok(w.cards.some((c) => c.link?.manualCoverId === exampleCoverId));
    assert.ok(w.cards.some((c) => c.kind === "checklist"));
    assert.ok(w.cards.some((c) => c.kind === "note"));
    const cards = all.filter((p) => !p.frame);
    const width = Math.max(...all.map((p) => p.x + p.w));
    const height = Math.max(...all.map((p) => p.y + p.h));
    assert.deepEqual([
      cards.length, all.length - cards.length, w.relations.length, width, height,
    ], expectedGeometry[key], key);
    assert.ok(w.view.x >= 80 && w.view.x + width * w.view.zoom <= 1280, key);
    assert.ok(w.view.y >= 80 && w.view.y + height * w.view.zoom <= 800, key);
    for (const [i, p] of all.entries()) {
      assert.ok(p.x >= 0 && p.x + p.w <= 1650 && p.y >= 0 && p.y + p.h <= 830);
      if (p.frameId) {
        const frame = all.find((other) => other.id === p.frameId);
        assert.ok(p.x >= frame.x && p.x + p.w <= frame.x + frame.w);
        assert.ok(p.y >= frame.y + 56 && p.y + p.h <= frame.y + frame.h);
      }
      for (const q of all.slice(i + 1)) {
        if (p.frameId === q.id || q.frameId === p.id) continue;
        assert.ok(p.x + p.w <= q.x || q.x + q.w <= p.x || p.y + p.h <= q.y || q.y + q.h <= p.y,
          `${key}: unexpected overlap`);
      }
    }
    // Keep the entire corridor between the two side handles clear for every edge style.
    for (const edge of w.relations) {
      const from = cards.find((p) => p.id === edge.from);
      const to = cards.find((p) => p.id === edge.to);
      const left = from.x + from.w, right = to.x;
      const y1 = from.y + from.h / 2, y2 = to.y + to.h / 2;
      assert.ok(right - left >= 50, key);
      assert.ok(cards.every((c) => c.x + c.w <= left || c.x >= right ||
        c.y + c.h <= Math.min(y1, y2) || c.y >= Math.max(y1, y2)), `${key}: edge crosses card`);
    }
  }
  assert.equal(ids.get("lunar-podcast"), "old");
  assert.equal(new Set(ids.values()).size, EXAMPLES.length);
  assert.equal(w.state.boards.length, EXAMPLES.length + 1);
  const note = w.cards.find((c) => c.kind === "note");
  await w.run({ type: "source.update", id: note.sourceId, title: "改行程", text: "在京都再住一晚" });
  await w.run({ type: "board.rename", id: w.active, title: "四日行" });
  await store.reload();
  await w.refresh();
  for (const { key } of EXAMPLES) {
    await open(key);
    assert.equal(w.active, ids.get(key), key);
  }
  assert.ok(w.cards.some((c) => c.text === "在京都再住一晚"));
  assert.deepEqual(rendered, EXAMPLES.slice(1).map((e) => e.key));
  assert.equal((await w.deleteBoard(ids.get("research"), { trashOrphanNotes: true })).status, "committed");
  await open("research");
  assert.notEqual(w.active, ids.get("research"));
  assert.equal(w.state.boards.find((b) => b.id === w.active).example, "research");
  await open("travel");
  assert.ok(w.cards.some((c) => c.text === "在京都再住一晚"));
});

test("example keys require an approved template, a cover, and a unique board for that role", async () => {
  const { store, w } = await exampleWorkspace(createDiskVaultPort(join(tempDir, "invalid-example")));
  const { id: exampleCoverId } = await store.putAttachment(examplePng(), "封面.png");
  const create = (options) => store.execute(cmd({
    type: "board.create", id: "bad", title: "重复", ...options,
  }, { "board:bad": 0 }));
  await assert.rejects(create({ exampleKey: "research" }), /example key/);
  await assert.rejects(create({ exampleCoverId, exampleKey: "unknown" }), /example key/);
  await domainMod.createExample(w, async () => examplePng(), "design-studio");
  const before = store.snapshot();
  assert.equal((await create({ exampleCoverId, exampleKey: "design-studio" })).status, "rejected");
  assert.deepEqual(store.snapshot(), before);
});

test("rapid example switches ignore a stale cover finishing after the newer choice", async () => {
  const { store, w } = await exampleWorkspace(createDiskVaultPort(join(tempDir, "rapid-example")));
  let finish;
  const first = domainMod.createExample(w, () => new Promise((resolve) => { finish = resolve; }), "travel");
  await domainMod.createExample(w, async () => examplePng(), "product-launch");
  finish(examplePng());
  await first;
  assert.equal(store.snapshot().boards.length, 2);
  assert.equal(w.state.boards.find((b) => b.id === w.active).example, "product-launch");
});
