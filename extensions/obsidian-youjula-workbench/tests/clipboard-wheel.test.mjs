import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { bundleForTests, src } from "./lib/bundle-for-tests.mjs";

let mods;
let cleanup;

before(async () => {
  const b = await bundleForTests("yj-clipboard-wheel-", {
    clipboard: `export * from ${src("src/core/frontend/application/collectionClipboard.ts")};`,
    dup: `export * from ${src("src/core/frontend/application/workspaceDuplicate.ts")};`,
    cmd: `export * from ${src("src/core/shared/contracts/commands.ts")};`,
    wheel: `export * from ${src("src/core/frontend/adapters/reactflow/canvasWheel.ts")};`,
    unsorted: `export * from ${src("src/modules/canvas/unsorted-storage.ts")};`,
  });
  mods = b.mods;
  cleanup = b.cleanup;
});

after(() => cleanup?.());

const BOARD = "b-1";
const WS = "ws-1";

function makeBaseState() {
  const col = { id: "col-1", boardId: BOARD, sourceId: "", frame: { schemaVersion: 1, title: "列", layout: "column" }, x: 100, y: 100, w: 360, h: 420 };
  const noteP = { id: "p-note", boardId: BOARD, sourceId: "s-note", frameId: "col-1", x: 114, y: 156, w: 332, h: 160 };
  const vidP = { id: "p-vid", boardId: BOARD, sourceId: "s-vid", frameId: "col-1", x: 114, y: 324, w: 332, h: 180 };
  const freeP = { id: "p-free", boardId: BOARD, sourceId: "s-note2", x: 600, y: 120, w: 280, h: 140 };
  const state = {
    boards: [{ id: BOARD, title: "主画板", revision: 2 }],
    sources: [
      { id: "s-note", kind: "note", revision: 1, versionId: "v-note" },
      { id: "s-note2", kind: "note", revision: 1, versionId: "v-note2" },
      { id: "s-vid", kind: "video", revision: 1, versionId: "v-vid" },
    ],
    versions: [
      { id: "v-note", sourceId: "s-note", title: "便签A", text: "旧正文" },
      { id: "v-note2", sourceId: "s-note2", title: "自由便签", text: "自由内容" },
      { id: "v-vid", sourceId: "s-vid", title: "竖屏.mp4", text: "", attachmentId: "att-1", file: { schemaVersion: 1, mime: "video/mp4", name: "竖屏.mp4", size: 1024 } },
    ],
    placements: [col, noteP, vidP, freeP],
    relations: [{ id: "r-1", boardId: BOARD, from: "p-note", to: "p-vid", fromPort: "right", toPort: "left" }],
    views: [],
  };
  const cards = [
    { ...col, kind: "frame", title: "列", text: "", sourceRevision: 0, resolvedVersionId: "" },
    { ...noteP, kind: "note", title: "便签A", text: "旧正文", sourceRevision: 1, resolvedVersionId: "v-note" },
    { ...vidP, kind: "video", title: "竖屏.mp4", text: "", sourceRevision: 1, resolvedVersionId: "v-vid", file: state.versions[2].file },
    { ...freeP, kind: "note", title: "自由便签", text: "自由内容", sourceRevision: 1, resolvedVersionId: "v-note2" },
  ];
  return { state, cards, col, noteP, vidP, freeP };
}

test("dual-track clipboard keeps text/plain clean and guards stale memory buffer", () => {
  const { cards } = makeBaseState();
  const plain = mods.clipboard.formatCollectionPlainText(
    [cards[1], cards[2]],
    (c) => (c.sourceId === "s-note" ? "最新草稿" : c.text),
    (c) => c.title,
  );
  assert.equal(plain, "最新草稿\n\n竖屏.mp4");
  assert.equal(plain.includes("youjula-workbench/collection"), false);

  const json = JSON.stringify({ marker: mods.clipboard.COLLECTION_MARKER, format: 1, workspaceId: WS, boardId: BOARD, placements: [], relations: [] });
  mods.clipboard.storeCopiedCollection(plain, json);
  const customDt = { getData: (t) => (t === mods.clipboard.COLLECTION_MIME ? "custom-json" : "") };
  assert.equal(mods.clipboard.readCollectionFromClipboard(customDt, plain), "custom-json");

  const strippedDt = { getData: () => "" };
  assert.equal(mods.clipboard.readCollectionFromClipboard(strippedDt, plain), json);
  assert.equal(mods.clipboard.readCollectionFromClipboard(strippedDt, "从微信复制的其他文字"), null);
  mods.clipboard.clearCopiedCollection();
  assert.equal(mods.clipboard.readCollectionFromClipboard(strippedDt, plain), null);
  assert.equal(mods.clipboard.readCollectionFromClipboard(customDt, plain), "custom-json");
});

test("positionCollectionPlacements centers top-level bounding box at cursor point", () => {
  const placed = mods.clipboard.positionCollectionPlacements(
    [
      { id: "a", boardId: BOARD, sourceId: "s", x: 100, y: 200, w: 200, h: 100 },
      { id: "b", boardId: BOARD, sourceId: "s", frameId: "a", x: 120, y: 250, w: 80, h: 40 },
    ],
    { x: 500, y: 400 },
  );
  assert.deepEqual({ x: placed[0].x, y: placed[0].y }, { x: 400, y: 350 });
  assert.deepEqual({ x: placed[1].x, y: placed[1].y }, { x: 420, y: 400 });
});

test("Ctrl+D inside column stays in-column right below original; notes clone independently while video shares source", () => {
  const { state, cards } = makeBaseState();
  let seq = 0;
  const ctx = {
    state,
    boardId: BOARD,
    workspaceId: WS,
    gesturePlacements: state.placements,
    cards,
    relations: state.relations,
    readSourceText: (sid, fb) => (sid === "s-note" ? "未保存的新正文" : fb),
    readSourceTitle: (_sid, fb) => fb,
  };
  const plan = mods.dup.buildDuplicateAction(ctx, ["p-note", "p-vid"], {
    inPlace: true,
    mode: "smart",
    newId: () => `new-${++seq}`,
  });
  assert.ok(plan?.action && plan.action.type === "cards.duplicate");
  assert.equal(plan.action.clonedSources.length, 1);
  assert.equal(plan.action.clonedSources[0].text, "未保存的新正文");

  const dupNote = plan.action.placements.find((p) => p.sourceId === plan.action.clonedSources[0].id);
  const dupVid = plan.action.placements.find((p) => p.sourceId === "s-vid" && p.id !== "p-vid");
  assert.equal(dupNote?.frameId, "col-1");
  assert.equal(dupVid?.frameId, "col-1");
  assert.equal(plan.action.relations?.length, 1);
  assert.equal(plan.action.relations?.[0].from, dupNote?.id);
  assert.equal(plan.action.relations?.[0].to, dupVid?.id);

  // Confirm column member order: orig note -> dup note -> orig video -> dup video
  const colMembers = plan.action.placements
    .filter((p) => p.frameId === "col-1")
    .sort((a, b) => a.y - b.y)
    .map((p) => p.id);
  assert.deepEqual(colMembers, ["p-note", dupNote.id, "p-vid", dupVid.id]);

  // Must pass strict command validator
  mods.cmd.validateCommand({
    commandId: "cmd-dup-1",
    generation: 1,
    expected: { [`board:${BOARD}`]: 2, "source:s-vid": 1 },
    action: plan.action,
  });

  // Explicit reference mode keeps shared sourceId on note
  const refPlan = mods.dup.buildDuplicateAction(ctx, ["p-note"], {
    inPlace: true,
    mode: "reference",
    newId: () => `ref-${++seq}`,
  });
  assert.equal(refPlan?.hasClonedSources, false);
  assert.equal(refPlan?.action, null);
  const refNote = refPlan?.placements.find((p) => p.id !== "p-note" && !p.frame);
  assert.equal(refNote?.sourceId, "s-note");
  assert.equal(refNote?.frameId, "col-1");
});

test("buildPastePlan attaches free note into active selected column and clones note source", () => {
  const { state, cards } = makeBaseState();
  const ctx = {
    state,
    boardId: BOARD,
    workspaceId: WS,
    gesturePlacements: state.placements,
    cards,
    relations: state.relations,
    readSourceText: (_sid, fb) => fb,
    readSourceTitle: (_sid, fb) => fb,
  };
  const clip = mods.clipboard.captureCollection(state, BOARD, ["p-free"], WS);
  let seq = 0;
  const plan = mods.dup.buildPastePlan(ctx, clip, { x: 900, y: 900 }, "col-1", () => `00000000-0000-4000-8000-00000000000${++seq}`);
  assert.equal(plan.action?.type, "cards.duplicate");
  const pasted = plan.action.placements.find((p) => p.sourceId === plan.action.clonedSources[0].id);
  assert.equal(pasted?.frameId, "col-1");
});

test("shouldCardConsumeCanvasWheel follows Ctrl/overlay/selected/overflow policy", () => {
  const makeEl = ({ classes = [], overflowY = "auto", scrollHeight = 400, clientHeight = 200, matchesOverlay = false, matchesEditable = false, parent = null, node = null }) => {
    const classList = new Set(classes);
    const el = {
      scrollHeight,
      clientHeight,
      parentElement: parent,
      classList: { contains: (c) => classList.has(c) },
      ownerDocument: { defaultView: { getComputedStyle: () => ({ overflowY }) } },
      closest: (sel) => {
        if (sel.includes(".yj-cmd-console") && matchesOverlay) return el;
        if (sel.includes(".react-flow__node")) return node;
        if (sel.includes("textarea") && matchesEditable) return el;
        return null;
      },
    };
    return el;
  };
  const prevElement = globalThis.Element;
  const prevHTMLElement = globalThis.HTMLElement;
  class FakeEl {}
  class FakeHtml extends FakeEl {}
  globalThis.Element = FakeEl;
  globalThis.HTMLElement = FakeHtml;
  try {
    const makeNode = (selected) => Object.assign(new FakeHtml(), makeEl({ classes: selected ? ["react-flow__node", "selected"] : ["react-flow__node"] }));
    const makeBody = (node, { scrollHeight = 400, clientHeight = 200, overlay = false, editable = false } = {}) =>
      Object.assign(new FakeHtml(), makeEl({ overflowY: "auto", scrollHeight, clientHeight, matchesOverlay: overlay, matchesEditable: editable, parent: node, node }));

    const unselectedNode = makeNode(false);
    const selectedNode = makeNode(true);
    const longUnselected = makeBody(unselectedNode, { scrollHeight: 500, clientHeight: 150 });
    const shortSelected = makeBody(selectedNode, { scrollHeight: 150, clientHeight: 150 });
    const longSelected = makeBody(selectedNode, { scrollHeight: 500, clientHeight: 150 });
    const editingLong = makeBody(unselectedNode, { scrollHeight: 500, clientHeight: 150, editable: true });
    const overlayEl = makeBody(selectedNode, { scrollHeight: 500, clientHeight: 150, overlay: true });

    assert.equal(mods.wheel.shouldCardConsumeCanvasWheel({ ctrlKey: false, metaKey: false, target: longUnselected }), false);
    assert.equal(mods.wheel.shouldCardConsumeCanvasWheel({ ctrlKey: false, metaKey: false, target: shortSelected }), false);
    assert.equal(mods.wheel.shouldCardConsumeCanvasWheel({ ctrlKey: false, metaKey: false, target: longSelected }), true);
    assert.equal(mods.wheel.shouldCardConsumeCanvasWheel({ ctrlKey: true, metaKey: false, target: longSelected }), false);
    assert.equal(mods.wheel.shouldCardConsumeCanvasWheel({ ctrlKey: false, metaKey: false, target: editingLong }), true);
    assert.equal(mods.wheel.shouldCardConsumeCanvasWheel({ ctrlKey: false, metaKey: false, target: overlayEl }), false);
  } finally {
    globalThis.Element = prevElement;
    globalThis.HTMLElement = prevHTMLElement;
  }
});

test("mergeUnifiedUnsortedItems merges entries and AI outputs in a single list with newest-first default and customOrder", () => {
  const entries = [
    { id: "n-old", path: "a.md", kind: "note", pinned: false, timestampMs: 100 },
    { id: "n-pin", path: "b.md", kind: "note", pinned: true, timestampMs: 50 },
    { id: "l-new", path: "c.md", kind: "link", pinned: false, timestampMs: 300 },
  ];
  const aiItems = [
    { itemKind: "ai-output", id: "ai-output:dir/x.md", path: "dir/x.md", name: "x.md", ext: "md", mtime: 200, isSessionNew: false },
    { itemKind: "ai-output", id: "ai-output:dir/p.html", path: "dir/p.html", name: "p.html", ext: "html", mtime: 10, isSessionNew: false },
  ];
  const all = mods.unsorted.mergeUnifiedUnsortedItems(entries, aiItems, "all");
  assert.deepEqual(
    all.map((it) => it.id),
    ["l-new", "ai-output:dir/x.md", "n-old", "n-pin", "ai-output:dir/p.html"],
  );
  assert.deepEqual(
    mods.unsorted.mergeUnifiedUnsortedItems(entries, aiItems, "ai-output").map((it) => it.id),
    ["ai-output:dir/x.md", "ai-output:dir/p.html"],
  );
  // Manual customOrder applies uniformly across the whole list without pin locking.
  const ordered = mods.unsorted.mergeUnifiedUnsortedItems(entries, aiItems, "all", [
    "ai-output:dir/p.html",
    "n-pin",
    "n-old",
    "ai-output:dir/x.md",
    "l-new",
  ]);
  assert.deepEqual(
    ordered.map((it) => it.id),
    ["ai-output:dir/p.html", "n-pin", "n-old", "ai-output:dir/x.md", "l-new"],
  );
});
