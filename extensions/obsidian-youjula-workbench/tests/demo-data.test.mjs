import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

let createDemoData;
let temp;

before(async () => {
  temp = await mkdtemp(join(tmpdir(), "youjula-demo-"));
  const outfile = join(temp, "data.mjs");
  await build({
    entryPoints: [fileURLToPath(new URL("../demo/data.ts", import.meta.url))],
    bundle: true, platform: "browser", format: "esm", outfile,
    plugins: [{
      name: "no-dom-cover",
      setup(b) {
        // Only the cover requires a DOM canvas. Exercise the actual attachment path with a 1x1 PNG.
        b.onLoad({ filter: /example-cover\.ts$/ }, () => ({
          contents: `export async function renderExampleCover() {
            const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
            return Uint8Array.from(atob(png), c => c.charCodeAt(0));
          }`,
        }));
      },
    }],
  });
  ({ createDemoData } = await import(pathToFileURL(outfile).href));
});

after(async () => { if (temp) await rm(temp, { recursive: true, force: true }); });

test("direct links start on the requested scene and unknown links fall back to the podcast", async () => {
  for (const [initialKey, expected] of [["design-studio", "design-studio"], ["unknown", "lunar-podcast"]]) {
    const { store } = await createDemoData({ initialKey });
    assert.equal(store.snapshot().boards[0].example, expected);
    assert.equal(store.listAttachments().length, 1);
  }
});

test("browser sandbox opens the real lunar board, reloads without duplicate seeds, and resets independently", async () => {
  const { store, liveBridge } = await createDemoData();
  await store.reload();
  const { boards, placements, relations, versions } = store.snapshot();
  assert.equal(boards.length, 2);
  assert.equal(boards[0].example, "lunar-podcast");
  const lunar = placements.filter((p) => p.boardId === boards[0].id);
  assert.equal(lunar.length, 11);
  assert.equal(lunar.filter((p) => p.frame).length, 2);
  assert.equal(relations.length, 8);
  assert.ok(versions.some((v) => v.title.includes("剪辑台本")));
  assert.ok(versions.some((v) => v.title.includes("节目简介")));
  assert.ok(versions.some((v) => v.title.includes("月食")));
  const { id } = store.listAttachments()[0];
  const path = liveBridge.getAttachmentRelPath(id);
  const bytes = await liveBridge.readVaultBinary(path);
  bytes[0] = 0;
  assert.equal((await liveBridge.readVaultBinary(path))[0], 137);
  await liveBridge.writeVaultText("文稿/片段.md", "第一版");
  await assert.rejects(liveBridge.writeVaultText("文稿/片段.md", "冲突", { expectedContent: "旧版" }));
  assert.equal(await liveBridge.readVaultText("文稿/片段.md"), "第一版");
  await assert.rejects(liveBridge.writeVaultText("../片段.md", "越界"));
  assert.equal(await liveBridge.readVaultText(store.statePath), null);
  const next = await createDemoData();
  assert.notEqual(next.store.workspaceId, store.workspaceId);
  assert.equal(await next.liveBridge.readVaultText("文稿/片段.md"), null);
});

test("timeline notes, pins and canvas share a single temporary vault", async () => {
  let activated = 0;
  const { store, timeline, liveBridge } = await createDemoData({
    onActivateWorkbench: async () => { activated++; },
  });
  const entries = await timeline.loadEntries();
  assert.equal(entries.filter((e) => e.origin === "daily").length, 2);
  assert.equal(entries.filter((e) => e.origin === "board").length, 11);
  const memo = await timeline.createDailyMemo({
    title: "新闪念", body: "月亮升起来了", tags: [], pinned: false, location: "", images: [],
  });
  await timeline.togglePinned(memo);
  assert.ok((await timeline.loadEntries()).find((e) => e.path === memo.path)?.pinned);
  await timeline.sendToCanvas(memo);
  assert.equal(activated, 1);
  const { boards, placements, sources, versions } = store.snapshot();
  const version = versions.find((v) => v.title === memo.title);
  const source = sources.find((s) => s.versionId === version.id);
  assert.ok(placements.some((p) => p.sourceId === source.id && p.boardId === boards[0].id));
  assert.match(await liveBridge.readVaultText(store.getSourceNotePath(source.id)), /月亮升起来了/);
  assert.ok((await liveBridge.listVaultFiles(["md"])).some((f) => f.path === memo.path));
});

test("the demo keeps scoped inbox results separate from the full user-opened picker", async () => {
  const { liveBridge } = await createDemoData();
  await liveBridge.writeVaultText("Inbox/nested/brief.md", "Brief");
  await liveBridge.writeVaultText("Inbox2/ignore.md", "Unrelated");
  await liveBridge.writeVaultText("Other/Keep.txt", "Stashed");
  const scoped = await liveBridge.listVaultFiles(["md", "txt"], {
    directory: "Inbox", extraPaths: ["other/keep.txt"],
  });
  assert.deepEqual(scoped.map(f => f.path).sort(), ["Inbox/nested/brief.md", "Other/Keep.txt"]);
  assert.deepEqual(await liveBridge.listVaultFiles(["md"], { directory: "/" }), []);
  assert.ok((await liveBridge.listVaultFiles(["md"])).some(f => f.path === "Inbox2/ignore.md"));
});

test("timeline targets the active board and never redirects a missing or deleted destination", async () => {
  let active;
  let activated = 0;
  const notices = [];
  const { store, timeline } = await createDemoData({
    getTargetBoardId: () => active,
    onActivateWorkbench: async () => { activated++; },
    notify: (message) => notices.push(message),
  });
  const memo = (await timeline.loadEntries()).find((e) => e.origin === "daily");
  const before = store.snapshot();
  await assert.rejects(timeline.sendToCanvas(memo), /目标画板不可用/);
  assert.deepEqual(store.snapshot(), before);

  active = before.boards[1].id;
  const send = timeline.sendToCanvas(memo);
  active = before.boards[0].id; // Changing boards while the save is pending cannot redirect the write.
  await send;
  const after = store.snapshot();
  const placed = after.placements.filter((p) => !before.placements.some((q) => q.id === p.id));
  assert.deepEqual(placed.map((p) => p.boardId), [before.boards[1].id]);
  assert.equal(activated, 1);

  active = after.boards[1].id;
  const deleted = await store.execute({
    commandId: crypto.randomUUID(), generation: 1,
    expected: { [`board:${active}`]: after.boards[1].revision },
    action: { type: "board.delete", boardId: active, trashOrphanNotes: true },
  });
  assert.equal(deleted.status, "committed");
  const remaining = store.snapshot();
  await assert.rejects(timeline.sendToCanvas(memo), /目标画板不可用/);
  assert.match(notices.at(-1), /重新选择画板/);
  assert.deepEqual(store.snapshot(), remaining);
  assert.equal(activated, 1);
});
