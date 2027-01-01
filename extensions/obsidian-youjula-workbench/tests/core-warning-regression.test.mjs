import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { bundleForTests, src } from "./lib/bundle-for-tests.mjs";

let bundle;
before(async () => {
  bundle = await bundleForTests("yj-core-window-", {
    view: `export * from ${src("src/core/frontend/application/viewWindow.ts")};`,
    layout: `export * from ${src("src/core/frontend/application/linkCardLayout.ts")};`,
    keyboard: `export * from ${src("src/core/frontend/adapters/reactflow/canvasKeyboard.ts")};`,
    clipboard: `export * from ${src("src/core/frontend/application/collectionClipboard.ts")};`,
    notes: `export * from ${src("src/core/shared/domain/noteRichText.ts")};`,
    files: `export * from ${src("src/core/shared/domain/readableFiles.ts")};`,
  });
});
after(() => bundle?.cleanup());

test("popout cleanup uses the original window even after a node moves", () => {
  const { viewTimeout, viewFrame } = bundle.mods.view;
  const calls = [];
  const popout = {
    setTimeout(_callback, delay) { calls.push(["timer", delay]); return 0; },
    requestAnimationFrame() { calls.push(["frame"]); return 0; },
    clearTimeout(id) { calls.push(["clear", id]); },
    cancelAnimationFrame(id) { calls.push(["cancel", id]); },
  };
  const node = { ownerDocument: { defaultView: popout } };
  const clear = viewTimeout(node, () => {}, 42);
  const cancel = viewFrame(node, () => {});
  node.ownerDocument = { defaultView: {} };
  clear();
  cancel();
  assert.deepEqual(calls, [["timer", 42], ["frame"], ["clear", 0], ["cancel", 0]]);
});

test("keyboard ownership works without the main window's Element constructor", () => {
  const { ownsCanvasInput, focusCanvasPane } = bundle.mods.keyboard;
  const pane = { closest: () => null, matches: (selector) => selector === ".react-flow__pane" };
  const input = { closest: () => input };
  let focused = false;
  const root = {
    contains: (node) => node === pane || node === input,
    ownerDocument: { getSelection: () => null },
    focus: () => { focused = true; },
  };
  assert.equal(ownsCanvasInput(input, root), false);
  assert.equal(ownsCanvasInput(pane, root), true);
  assert.equal(ownsCanvasInput({ ...pane }, root), false);
  focusCanvasPane(pane, root);
  assert.equal(focused, true);
});

test("link height deadline releases the popout observer and queued frame", async () => {
  const calls = [];
  const popout = {
    requestAnimationFrame() { calls.push("frame"); return 0; },
    cancelAnimationFrame(id) { calls.push(["cancel", id]); },
    MutationObserver: class {
      observe() { calls.push("observe"); }
      disconnect() { calls.push("disconnect"); }
    },
  };
  const element = {
    ownerDocument: { defaultView: popout },
    isConnected: true,
    closest: () => null,
    querySelectorAll: () => [],
  };
  const height = await bundle.mods.layout.waitForLinkCardHeight(element, () => false, () => 240, undefined, 1);
  assert.equal(height, 240);
  assert.deepEqual(calls, ["observe", "frame", ["cancel", 0], "disconnect"]);
});

test("clipboard accepts forward references to frames, but rejects cards as parents and frames as endpoints", () => {
  const { COLLECTION_MARKER, parseCollection } = bundle.mods.clipboard;
  const base = { boardId: "b", x: 0, y: 0, w: 350, h: 400 };
  const child = { ...base, id: "card", sourceId: "s", frameId: "group" };
  const frame = { ...base, id: "group", sourceId: "", frame: { schemaVersion: 1, title: "Group" } };
  const parse = (placements, relations = []) => parseCollection(JSON.stringify({
    marker: COLLECTION_MARKER, format: 1, workspaceId: "w", boardId: "b", placements, relations,
  }));
  assert.equal(parse([child, frame]).placements[0].frameId, "group");
  assert.throws(() => parse([child, { ...base, id: "group", sourceId: "s2" }]));
  const edge = { id: "e", boardId: "b", from: "card", to: "group", fromPort: "right", toPort: "left" };
  assert.throws(() => parse([child, frame], [edge]));
});

test("rich links block control characters and plain text keeps only tab, LF and CR among C0 controls", () => {
  const { isSafeRichHref } = bundle.mods.notes;
  const { readableFile } = bundle.mods.files;
  const encoder = new TextEncoder();
  for (let code = 0; code < 32; code++) {
    const content = "a" + String.fromCharCode(code) + "b";
    assert.equal(isSafeRichHref("https://example.org/" + content), null);
    assert.equal(Boolean(readableFile(encoder.encode(content), "note.md")), [9, 10, 13].includes(code));
  }
  assert.equal(isSafeRichHref("#a\x7fb"), null);
  assert.equal(isSafeRichHref("#a b"), null);
  assert.equal(isSafeRichHref("#画布"), "#画布");
});
