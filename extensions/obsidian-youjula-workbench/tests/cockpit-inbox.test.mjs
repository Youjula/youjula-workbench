import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = process.cwd();
const outFile = join(tmpdir(), `yj-cockpit-inbox-test-${Date.now()}.mjs`);

await build({
  stdin: {
    contents: `
      export {
        isInboxItemSeen,
        markInboxItemSeenInMap,
        resolvePendingInboxMark,
      } from ${JSON.stringify(join(root, "src/modules/canvas/useCockpitInbox.ts"))};
    `,
    resolveDir: root,
    loader: "ts",
  },
  bundle: true,
  platform: "node",
  format: "esm",
  outfile: outFile,
});

const mod = await import(pathToFileURL(outFile).href);
test.after(async () => {
  await rm(outFile, { force: true });
});

const itemA = {
  path: "Youjula Workbench/对话收件箱/2026-12-22-a.md",
  name: "2026-12-22-a.md",
  ext: "md",
  mtime: 1000,
  size: 120,
  sig: "1000:120",
};

test("isInboxItemSeen tracks path+sig and treats modified files as unread", () => {
  assert.equal(mod.isInboxItemSeen({}, itemA), false);
  const next = mod.markInboxItemSeenInMap({}, itemA);
  assert.equal(mod.isInboxItemSeen(next, itemA), true);
  assert.equal(mod.isInboxItemSeen(next, { ...itemA, mtime: 2000, sig: "2000:120" }), false);
  // Idempotent reference return when already marked
  assert.equal(mod.markInboxItemSeenInMap(next, itemA), next);
});

test("resolvePendingInboxMark binds markSeen strictly to unmodified inbox loads", () => {
  const bound = { item: itemA, boardId: "board-a" };
  assert.deepEqual(mod.resolvePendingInboxMark(bound, "inbox"), bound);
  assert.equal(mod.resolvePendingInboxMark(bound, "manual"), null);
  assert.equal(mod.resolvePendingInboxMark(bound, "file"), null);
  assert.equal(mod.resolvePendingInboxMark(bound, "drop"), null);
  assert.equal(mod.resolvePendingInboxMark(null, "inbox"), null);
});
