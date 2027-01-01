import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { bundleForTests, src } from "./lib/bundle-for-tests.mjs";

let bundle;
before(async () => {
  bundle = await bundleForTests("yj-stash-failures-", {
    inbox: `export { execStashCanvasCards } from ${src("src/modules/canvas/unsorted-vault-actions.ts")};`,
  });
});
after(() => bundle?.cleanup());

function scenario() {
  const notices = [];
  const steps = [];
  const w = {
    active: "b1", writable: true, busy: false, pending: null, error: "", dirty: true,
    cards: [{ id: "p1", sourceId: "s1", kind: "note", title: "Memo" }],
    selected: ["unrelated"], selectedRelations: ["r"],
    state: { placements: [{ id: "p1", boardId: "b1" }] },
    hasDirty() { return this.dirty; },
    async flush() { this.dirty = false; },
    async remove(ids, relations, options) {
      steps.push(["remove", ids, relations, options]);
      this.state.placements = [];
    },
    async undo() { steps.push("undo"); },
  };
  const run = () => bundle.mods.inbox.execStashCanvasCards({
    w, cardIds: ["p1"], agentDirPrefix: "output/",
    timelineService: {
      async markSourceUnsorted() {
        steps.push("status");
        return { notePath: "Memo.md", prevStatus: "整理中" };
      },
      async restoreNoteStatus(path, status) { steps.push(["restore", path, status]); },
    },
    async reloadUnsorted() { steps.push("reload"); },
    pushToast(message, undo) { notices.push({ message, undo }); },
    onAddStashedLivePaths() { steps.push("add"); },
    onRemoveStashedLivePaths() { steps.push("remove paths"); },
    onBadgeBump() { steps.push("badge"); },
  });
  return { w, run, notices, steps };
}

test("a save timeout, failed save, unresolved draft or board switch never starts a stash", async (t) => {
  // Advance beyond both wait budgets without pausing the test suite.
  let now = Date.now();
  t.mock.method(Date, "now", () => (now += 3000));
  for (const flush of [
    async function () { this.dirty = false; this.busy = true; },
    async function () { this.dirty = false; this.pending = { id: "save" }; },
    async () => { throw Error("disk full"); },
    async () => { /* Draft conflict keeps hasDirty() true. */ },
    async function () { this.dirty = false; this.error = "write failed"; },
    async function () { this.dirty = false; this.active = "b2"; },
  ]) {
    const { w, run, notices, steps } = scenario();
    w.flush = flush;
    assert.equal(await run(), false);
    assert.deepEqual(steps, []);
    assert.deepEqual(w.selected, ["unrelated"]);
    assert.deepEqual(w.selectedRelations, ["r"]);
    assert.equal(notices.length, 1);
    assert.ok(notices[0].message);
    assert.equal(notices[0].undo, undefined);
  }
});

test("stash preserves a failed removal and does not silently replay it", async () => {
  const { w, run, notices, steps } = scenario();
  w.remove = async () => { steps.push("attempt"); w.error = "revision conflict"; };
  assert.equal(await run(), false);
  assert.deepEqual(steps, ["attempt"]);
  assert.equal(w.error, "revision conflict");
  assert.equal(notices[0].message, w.error);
});

test("after saving edits a single stash preserves the timeline status for undo", async () => {
  const { run, notices, steps } = scenario();
  assert.equal(await run(), true);
  assert.deepEqual(steps, [["remove", ["p1"], [], { trashReason: "stash" }], "status", "reload", "badge"]);
  await notices[0].undo();
  assert.deepEqual(steps.slice(4), ["undo", ["restore", "Memo.md", "整理中"], "reload"]);
});
