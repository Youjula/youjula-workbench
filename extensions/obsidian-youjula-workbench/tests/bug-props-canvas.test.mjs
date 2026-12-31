// Property-based regression tests for canvas geometry, Frame/Column reflow,
// paste ownership, upload races and multi-pane host isolation.
// Traceability: every test title starts with the fix commit SHA(s) and/or the
// `// yj-patch:` label from src/core/PATCHES.md that it generalises.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { bundleForTests, src } from "./lib/bundle-for-tests.mjs";
import { check, gen as g } from "./lib/prop-check.mjs";

let m;
let cleanup;

before(async () => {
  const b = await bundleForTests("yj-props-canvas-", {
    domain: `export * from ${src("src/core/domain.ts")};`,
    collection: `export { captureCollection, parseCollection } from ${src("src/core/frontend/application/collectionClipboard.ts")};`,
    paste: `export * from ${src("src/modules/canvas/canvas-paste.ts")};`,
    keyboard: `export { focusCanvasPane, ownsCanvasInput } from ${src("src/core/frontend/adapters/reactflow/canvasKeyboard.ts")};`,
    upload: `export { Upload } from ${src("src/core/frontend/application/upload.ts")};`,
    runtime: `export * from ${src("src/shared/index.ts")};`,
    panel: `export { clampPanel } from ${src("src/modules/console/console-panel-utils.ts")};`,
  });
  m = b.mods;
  cleanup = b.cleanup;
});

after(async () => {
  await cleanup?.();
});

// ---------------------------------------------------------------------------
// Board / Frame / Column / Card graph generator
// ---------------------------------------------------------------------------
const BOARD = "board-p";
const coord = g.int(-2000, 2000);
const cardSize = g.tuple(g.int(120, 720), g.int(60, 900));

const boardGraph = g
  .tuple(
    g.array(g.tuple(coord, coord, g.int(200, 900), g.int(150, 900), g.elements(["free", "column", undefined])), { max: 3 }),
    g.array(g.tuple(coord, coord, cardSize, g.int(-1, 2)), { max: 9 }),
    g.array(g.tuple(coord, coord), { max: 2 }),
  )
  .map(([frames, cards, portals]) => {
    const placements = [];
    frames.forEach(([x, y, w, h, layout], i) => {
      placements.push({
        id: `f${i}`,
        boardId: BOARD,
        sourceId: "",
        frame: { schemaVersion: 1, title: `F${i}`, ...(layout ? { layout } : {}) },
        x, y, w, h,
      });
    });
    cards.forEach(([x, y, [w, h], parent], i) => {
      const p = { id: `c${i}`, boardId: BOARD, sourceId: `s${i}`, x, y, w, h };
      if (parent >= 0 && parent < frames.length) p.frameId = `f${parent}`;
      placements.push(p);
    });
    portals.forEach(([x, y], i) => {
      placements.push({ id: `p${i}`, boardId: BOARD, sourceId: "", subBoardId: `sb${i}`, x, y, w: 204, h: 128 });
    });
    return placements;
  });

const L = () => m.domain.COLUMN_LAYOUT;

function assertStacked(column, members) {
  const C = L();
  const innerW = Math.max(220, Math.round(column.w - C.padX * 2));
  let y = Math.round(column.y + C.topPadding);
  for (const mem of members) {
    assert.equal(mem.frameId, column.id);
    assert.equal(mem.x, Math.round(column.x + C.padX), `member ${mem.id} x`);
    assert.equal(mem.w, innerW, `member ${mem.id} width`);
    assert.equal(mem.y, y, `member ${mem.id} y`);
    y += Math.round(mem.h) + C.gap;
  }
  const needed = members.length ? y - C.gap + C.padBottom - Math.round(column.y) : C.minHeight;
  assert.equal(column.h, Math.max(C.minHeight, needed), "column height hugs its members");
  // Selection outline / corner handles enclose every member (bfdcf85).
  for (const mem of members) {
    assert.ok(mem.x >= column.x && mem.y >= column.y, `${mem.id} inside outline (top-left)`);
    assert.ok(mem.y + mem.h <= column.y + column.h, `${mem.id} inside outline (bottom)`);
  }
}

// ---------------------------------------------------------------------------
// Frame / Column geometry
// ---------------------------------------------------------------------------
test("[bfdcf85+0634f60 frames:columnLayout] computeColumnStackLayout stacks members in (y,id) order inside the outline and is idempotent", async () => {
  const arb = g.tuple(coord, coord, g.int(100, 1200), g.int(50, 1500), g.array(g.tuple(coord, cardSize), { max: 8 }));
  await check("column stack layout", arb, ([x, y, w, h, ms]) => {
    const column = { id: "col", boardId: BOARD, sourceId: "", frame: { schemaVersion: 1, title: "C", layout: "column" }, x, y, w, h };
    const members = ms.map(([my, [mw, mh]], i) => ({ id: `m${i}`, boardId: BOARD, sourceId: `s${i}`, frameId: "col", x: 0, y: my, w: mw, h: mh }));
    const out = m.domain.computeColumnStackLayout(column, members);
    const order = [...members].sort((a, b) => a.y - b.y || a.id.localeCompare(b.id)).map((p) => p.id);
    assert.deepEqual(out.members.map((p) => p.id), order);
    assertStacked(out.column, out.members);
    const again = m.domain.computeColumnStackLayout(out.column, out.members);
    assert.deepEqual(again, out, "layout must be a fixed point");
  }, { runs: 500 });
});

test("[6fe5b8c+0634f60+bfdcf85 NodeControls:columnMemberResize] resizeColumnWithMembers clamps width, honours fixed/min/max member heights, and keeps members inside the outline", async () => {
  const member = g.tuple(g.int(60, 900), g.option(g.int(80, 300)), g.option(g.int(100, 800)), g.option(g.int(60, 400)));
  const arb = g.tuple(coord, coord, g.int(200, 900), g.int(220, 1600), g.array(member, { min: 0, max: 5 }), g.int(-400, 1600), g.int(100, 1200), g.option(g.int(200, 400)), g.option(g.int(300, 900)));
  await check("column resize clamps", arb, ([x, y, w, h, ms, dh, nw, minW, maxW]) => {
    const C = L();
    const startColumn = { id: "col", boardId: BOARD, sourceId: "", frame: { schemaVersion: 1, title: "C", layout: "column" }, x, y, w, h };
    const members = ms.map(([mh], i) => ({ id: `m${i}`, boardId: BOARD, sourceId: `s${i}`, frameId: "col", x, y: y + i * 50, w: 300, h: mh }));
    const minHeights = {};
    const maxHeights = {};
    const fixedHeights = {};
    ms.forEach(([, mn, mx, fx], i) => {
      if (mn !== undefined) minHeights[`m${i}`] = mn;
      if (mx !== undefined) maxHeights[`m${i}`] = mx;
      if (fx !== undefined) fixedHeights[`m${i}`] = fx;
    });
    const constraints = { minWidth: minW, maxWidth: maxW, minHeights, maxHeights, fixedHeights };
    const nextRect = { x: x + 3, y: y - 2, w: nw, h: h + dh };
    const out = m.domain.resizeColumnWithMembers(startColumn, members, nextRect, constraints);
    const lo = Math.max(240, Math.round(minW ?? C.minWidth));
    const hi = Math.max(lo, Math.round(maxW ?? C.maxWidth));
    assert.ok(out.column.w >= lo && out.column.w <= hi, `width ${out.column.w} outside [${lo}, ${hi}]`);
    assert.ok(out.column.h >= C.minHeight);
    if (!members.length) {
      assert.ok(out.column.h <= C.maxEmptyHeight);
      return;
    }
    assertStacked(out.column, out.members);
    const heightChanged = Math.abs(Math.round(nextRect.h) - Math.round(h)) >= 2;
    for (const mem of out.members) {
      const fx = fixedHeights[mem.id];
      if (fx !== undefined) assert.equal(mem.h, Math.max(80, Math.round(fx)), `${mem.id} fixed height honoured`);
      else if (heightChanged) {
        const floor = Math.max(80, Math.round(minHeights[mem.id] ?? 120));
        const ceil = Math.max(floor, Math.round(maxHeights[mem.id] ?? C.maxFlexibleMemberHeight));
        assert.ok(mem.h >= floor && mem.h <= ceil, `${mem.id} h=${mem.h} outside [${floor}, ${ceil}]`);
      }
    }
  }, { runs: 600 });
});

test("[6fe5b8c] live column resize: flexible member heights sum exactly to the dragged height whenever that height is feasible", async () => {
  // Intent of 6fe5b8c ("sync column member width and height live during column resize"):
  // the bottom edge of the column must follow the resize handle. resizeColumnWithMembers
  // ends with an explicit `diff` correction loop to make the flexible sum exact.
  const arb = g.tuple(g.array(g.int(80, 900), { min: 1, max: 4 }), g.int(300, 2600));
  await check("column resize exact flex sum", arb, ([heights, targetH]) => {
    const C = L();
    const startColumn = { id: "col", boardId: BOARD, sourceId: "", frame: { schemaVersion: 1, title: "C", layout: "column" }, x: 0, y: 0, w: 360, h: 200 };
    const members = heights.map((mh, i) => ({ id: `m${i}`, boardId: BOARD, sourceId: `s${i}`, frameId: "col", x: 0, y: i * 10, w: 300, h: mh }));
    const out = m.domain.resizeColumnWithMembers(startColumn, members, { x: 0, y: 0, w: 360, h: targetH });
    const chrome = C.topPadding + C.padBottom + (members.length - 1) * C.gap;
    const flexMin = members.length * 120;
    const flexMax = members.length * C.maxFlexibleMemberHeight;
    const want = Math.max(flexMin, Math.min(flexMax, targetH - chrome));
    const got = out.members.reduce((acc, p) => acc + p.h, 0);
    assert.equal(got, want, `member heights ${JSON.stringify(out.members.map((p) => p.h))} must sum to ${want} for target ${targetH}`);
    assert.equal(out.column.h, Math.max(C.minHeight, want + chrome));
  }, { runs: 600 });
});

test("[0634f60+6fe5b8c frames:columnLayout] applyColumnReflow is idempotent, touches only affected columns, and never moves free-frame members", async () => {
  const arb = boardGraph.chain((ps) => g.tuple(g.constant(ps), g.array(g.tuple(g.int(0, Math.max(0, ps.length - 1)), coord, g.int(60, 600)), { max: 3 }), g.option(g.int(0, Math.max(0, ps.length - 1)))));
  await check("column reflow", arb, ([placements, edits, removeIdx]) => {
    if (!placements.length) return;
    const patched = edits
      .map(([i, dy, nh]) => placements[i])
      .filter((p) => p && !p.frame && !p.subBoardId)
      .map((p, k) => ({ ...p, y: p.y + edits[k][1], h: edits[k][2] }));
    const removed = removeIdx !== undefined && !placements[removeIdx].frame ? new Set([placements[removeIdx].id]) : undefined;
    const delta = m.domain.applyColumnReflow(placements, patched, removed);
    const byId = new Map(placements.map((p) => [p.id, p]));
    for (const id of removed ?? []) byId.delete(id);
    for (const p of delta) byId.set(p.id, p);
    const after = [...byId.values()];
    // Every column that changed is laid out exactly.
    for (const col of after.filter((p) => p.frame?.layout === "column")) {
      const touched = delta.some((p) => p.id === col.id);
      if (!touched) continue;
      const members = after.filter((p) => !p.frame && p.frameId === col.id).sort((a, b) => a.y - b.y || a.id.localeCompare(b.id));
      assertStacked(col, members);
    }
    // Only patched placements, removed-parent columns, and column members appear in the delta.
    const patchedIds = new Set(patched.map((p) => p.id));
    for (const p of delta) {
      const isColumn = p.frame?.layout === "column";
      const inColumn = p.frameId && after.find((f) => f.id === p.frameId)?.frame?.layout === "column";
      assert.ok(patchedIds.has(p.id) || isColumn || inColumn, `unexpected delta entry ${p.id}`);
      if (!patchedIds.has(p.id) && !isColumn && !inColumn) assert.deepEqual(p, placements.find((q) => q.id === p.id));
    }
    // Idempotence: reflowing the result with the same patch is a no-op.
    const again = m.domain.applyColumnReflow(after, delta.filter((p) => !removed?.has(p.id)));
    for (const p of again) assert.deepEqual(p, byId.get(p.id), `reflow not idempotent for ${p.id}`);
  }, { runs: 400 });
});

test("[Canvas:worldPositionMap + bfdcf85] frameProjection/worldPosition round-trips every placement to its world coordinates", async () => {
  await check("world position round trip", boardGraph, (placements) => {
    const nodes = m.domain.frameProjection(placements);
    assert.equal(nodes.length, placements.length);
    const frames = nodes.filter((n) => placements.find((p) => p.id === n.id)?.frame);
    // Parent-first order: every frame precedes every non-frame.
    const firstCard = nodes.findIndex((n) => !placements.find((p) => p.id === n.id)?.frame);
    if (firstCard >= 0) assert.ok(nodes.slice(firstCard).every((n) => !frames.includes(n)));
    for (const n of nodes) {
      const p = placements.find((q) => q.id === n.id);
      assert.deepEqual(m.domain.worldPosition(n, nodes), { x: p.x, y: p.y }, n.id);
    }
  }, { runs: 500 });
});

test("[bfdcf85 frames:presortedFrameTarget] frameDrag carries members rigidly with their frame and frameTarget only picks frames whose body contains the card centre", async () => {
  const arb = boardGraph.chain((ps) => g.tuple(g.constant(ps), g.int(-500, 500), g.int(-500, 500)));
  await check("frame drag rigid", arb, ([placements, dx, dy]) => {
    const frame = placements.find((p) => p.frame);
    if (!frame) return;
    const moved = m.domain.frameDrag(placements, [{ id: frame.id, position: { x: frame.x + dx, y: frame.y + dy } }]);
    const movedFrame = moved.find((p) => p.id === frame.id);
    assert.deepEqual([movedFrame.x, movedFrame.y], [frame.x + dx, frame.y + dy]);
    for (const p of placements.filter((q) => q.frameId === frame.id)) {
      const mp = moved.find((q) => q.id === p.id);
      assert.ok(mp, `member ${p.id} must move with its frame`);
      assert.deepEqual([mp.x - p.x, mp.y - p.y], [dx, dy], `member ${p.id} keeps its offset`);
      assert.equal(mp.frameId, frame.id, `member ${p.id} stays in its frame`);
    }
    for (const card of placements.filter((p) => !p.frame)) {
      const t = m.domain.frameTarget(card, placements);
      if (!t) continue;
      const cx = card.x + card.w / 2;
      const cy = card.y + card.h / 2;
      assert.ok(cx >= t.x && cx <= t.x + t.w && cy >= t.y + 48 && cy <= t.y + t.h, `${card.id} centre inside ${t.id} body`);
    }
  }, { runs: 400 });
});

test("[frames:skipSubboardInCopyPositions + collectionClipboard:skipSubboards/frameLayout] Alt+copy and clipboard never clone sub-board portals; capture->parse round-trips", async () => {
  const arb = boardGraph.chain((ps) => g.tuple(g.constant(ps), g.array(g.int(0, Math.max(0, ps.length - 1)), { max: 6 }), g.int(-300, 300)));
  await check("copy/clipboard skip portals", arb, ([placements, picks, off]) => {
    if (!placements.length) return;
    const ids = [...new Set(picks.map((i) => placements[i].id))];
    const dy = 0 - off; // avoid -0 under deepStrictEqual
    const copies = m.domain.copyPositions(placements, ids, { x: off, y: dy });
    assert.ok(copies.every((p) => !p.subBoardId), "copyPositions must skip sub-board portals");
    for (const c of copies) {
      const orig = placements.find((p) => p.id === c.id);
      assert.deepEqual([c.x - orig.x, c.y - orig.y], [off, dy]);
    }
    const state = { boards: [{ id: BOARD, title: "B", revision: 1 }], sources: [], versions: [], placements, relations: [], views: [] };
    const captured = m.collection.captureCollection(state, BOARD, ids, "ws-1");
    if (!captured) {
      assert.ok(ids.every((id) => placements.find((p) => p.id === id)?.subBoardId), "null capture only when nothing capturable was selected");
      return;
    }
    assert.ok(captured.placements.every((p) => !p.subBoardId));
    const parsed = m.collection.parseCollection(JSON.stringify(captured));
    assert.ok(parsed, "captured collection must re-parse");
    assert.deepEqual(parsed.placements.map((p) => p.id), captured.placements.map((p) => p.id));
  }, { runs: 400 });
});

// ---------------------------------------------------------------------------
// Paste ownership (9bfe465, 710a71f)
// ---------------------------------------------------------------------------
const cjkNoise = g.string({ alphabet: "这是一个分享链接复制打开抖音小红书看看吧，。！？：；（）【】《》、 \n", max: 12 });
const urlTail = g.string({ alphabet: "abcdefghijklmnopqrstuvwxyz0123456789", min: 1, max: 6 });
const shareUrl = g.tuple(g.elements(["https://v.douyin.com/", "http://xhslink.com/a/", "https://www.example.org/p/"]), urlTail, g.option(g.elements(["?x=1&y=2", "#frag", "/(a)", "_(b)"])), urlTail)
  .map(([base, a, q, b]) => `${base}${a}${q ?? ""}${b}`);
const trailingJunk = g.string({ alphabet: ".,;:!?'\"`~)]}", max: 4 });

test("[9bfe465 links:sharedLinkShareText] sharedLink extracts exactly the single URL from CJK share copy and refuses ambiguous text", async () => {
  const arb = g.tuple(cjkNoise, shareUrl, trailingJunk, cjkNoise, g.option(shareUrl));
  await check("sharedLink share text", arb, ([pre, url, junk, post, second]) => {
    const text = `${pre}${pre && /[A-Za-z0-9]$/.test(pre) ? " " : ""}${url}${junk}${post}`;
    const got = m.domain.sharedLink(text);
    // Documented contract: a clipboard that is itself one bare URL token keeps its exact
    // spelling (singleLink fast path); only URLs embedded in share copy are trimmed.
    const bare = m.domain.singleLink(text);
    assert.equal(got, bare ?? url, `sharedLink(${JSON.stringify(text)})`);
    assert.equal(m.domain.singleLink(got), got, "result must be a valid single link");
    assert.equal(m.domain.sharedLink(got), got, "idempotent");
    if (second && second !== url) {
      assert.equal(m.domain.sharedLink(`${text} ${second}`), null, "two links are ambiguous");
    }
  }, { runs: 800 });
});

function pasteWorkspace(log) {
  return {
    pasteCollection: (t) => log.push(["collection", t]),
    fail: (e) => log.push(["fail", String(e)]),
    captureImport: (x, y) => ({ boardId: BOARD, boardRevision: 1, x, y }),
    importFiles: (files) => log.push(["files", files.length]),
    importLink: (url) => log.push(["link", url]),
    createCard: (kind, x, y, title) => log.push(["note", title]),
  };
}

test("[9bfe465] dispatchBoardPaste: exactly one effect with collection > files > sharedLink > plain-text precedence", async () => {
  const validCollection = JSON.stringify({
    marker: "youjula-workbench/collection", format: 1, workspaceId: "w", boardId: "b",
    placements: [{ id: "a", boardId: "b", sourceId: "s", x: 0, y: 0, w: 10, h: 10 }], relations: [],
  });
  const brokenCollection = '{"marker":"youjula-workbench/collection","format":2}';
  const textKind = g.elements(["collection", "broken", "link", "plain", "blank"]);
  const arb = g.tuple(textKind, g.nat(3), shareUrl, g.unicodeString({ max: 20 }), g.bool(), g.tuple(g.int(-500, 500), g.int(-500, 500)));
  await check("dispatchBoardPaste precedence", arb, ([kind, nFiles, url, words, allowPlain, [x, y]]) => {
    const text = {
      collection: validCollection,
      broken: brokenCollection,
      link: `看看 ${url} 吧`,
      plain: `# 标题${words}\n正文`,
      blank: "  \n\t ",
    }[kind];
    const files = Array.from({ length: nFiles }, (_, i) => new File([`f${i}`], `f${i}.txt`));
    const log = [];
    const res = m.paste.dispatchBoardPaste({ text, files, point: { x, y }, workspace: pasteWorkspace(log), allowPlainText: allowPlain });
    const expected =
      kind === "collection" ? "collection"
      : kind === "broken" ? "error"
      : nFiles > 0 ? "files"
      : kind === "link" ? "link"
      : kind === "plain" && allowPlain ? "note"
      : undefined;
    assert.equal(res.kind, expected, `kind for ${kind}/${nFiles}/${allowPlain}`);
    assert.equal(res.handled, expected !== undefined);
    assert.equal(log.length, expected === undefined ? 0 : 1, `exactly one workspace effect, got ${JSON.stringify(log)}`);
    if (expected === "error") assert.equal(log[0][0], "fail");
    if (expected === "link") assert.deepEqual(log[0], ["link", url]);
  }, { runs: 600 });
});

class FakeElement {
  constructor(tag, attrs = {}, parent = null) {
    this.tag = tag;
    this.attrs = attrs;
    this.parent = parent;
  }
  matches(sel) {
    return sel.split(",").some((s) => this.matchOne(s.trim()));
  }
  matchOne(s) {
    if (s === ".react-flow__pane") return this.attrs.class === "react-flow__pane";
    if (/^[a-z]+$/.test(s)) return this.tag === s;
    if (s === '[contenteditable]:not([contenteditable="false"])') return "contenteditable" in this.attrs && this.attrs.contenteditable !== "false";
    const role = /^\[role="([a-z]+)"\]$/.exec(s);
    if (role) return this.attrs.role === role[1];
    return false;
  }
  closest(sel) {
    for (let el = this; el; el = el.parent) if (el.matches(sel)) return el;
    return null;
  }
}

test("[710a71f] focusCanvasPane claims focus only for blank-pane clicks, never erasing a live selection or stealing native controls", async () => {
  const ancestor = g.elements([
    ["div", {}], ["input", {}], ["textarea", {}], ["button", {}], ["a", {}], ["select", {}],
    ["div", { contenteditable: "true" }], ["div", { contenteditable: "false" }], ["div", { role: "dialog" }],
    ["div", { role: "menu" }], ["div", { role: "textbox" }], ["div", { role: "menuitem" }], ["div", { role: "alertdialog" }],
  ]);
  const arb = g.tuple(g.array(ancestor, { max: 3 }), g.bool(), g.bool(), g.elements(["collapsed", "range", "none"]));
  await check("focusCanvasPane", arb, ([chain, isPane, insideRoot, selKind]) => {
    const prevElement = globalThis.Element;
    globalThis.Element = FakeElement;
    try {
      const calls = [];
      let parent = null;
      for (const [tag, attrs] of chain) parent = new FakeElement(tag, attrs, parent);
      const target = new FakeElement("div", isPane ? { class: "react-flow__pane" } : {}, parent);
      const selection = selKind === "none" ? null : { isCollapsed: selKind === "collapsed", removeAllRanges: () => calls.push("clear") };
      const root = {
        contains: (t) => insideRoot && t === target,
        ownerDocument: { getSelection: () => selection },
        focus: () => calls.push("focus"),
      };
      m.keyboard.focusCanvasPane(target, root);
      const protectedAncestor = chain.some(([tag, attrs]) =>
        ["input", "textarea", "button", "a", "select"].includes(tag) ||
        ("contenteditable" in attrs && attrs.contenteditable !== "false") ||
        ["dialog", "menu", "textbox", "menuitem", "alertdialog"].includes(attrs.role));
      const shouldFocus = isPane && insideRoot && !protectedAncestor && selKind !== "range";
      assert.deepEqual(calls, shouldFocus ? (selection ? ["clear", "focus"] : ["focus"]) : []);
    } finally {
      globalThis.Element = prevElement;
    }
  }, { runs: 500 });
});

// ---------------------------------------------------------------------------
// Upload race hardening (96da12e upload:raceHardening)
// ---------------------------------------------------------------------------
function createScheduledPort(boardId) {
  const pending = [];
  const gate = () => new Promise((resolve) => pending.push(resolve));
  const violations = [];
  const w = {
    state: { boards: [{ id: boardId, title: "U", revision: 0 }], sources: [], versions: [], placements: [], relations: [], views: [] },
    writable: true,
    busy: false,
    error: "",
    rejectedDrafts: [],
    async api() {
      return { id: "att-api" };
    },
    async uploadAttachment() {
      await gate();
      return { id: `att-${Math.random().toString(16).slice(2)}` };
    },
    async run(action, _expected, _history, committed) {
      if (!w.writable) violations.push(`${action.type} issued while read-only`);
      if (!w.state.boards.some((b) => b.id === boardId)) violations.push(`${action.type} issued after board removal`);
      await gate();
      if (action.type === "source.create") {
        w.state.sources.push({ id: action.id, kind: action.kind, revision: 1, versionId: "v1" });
        const res = { commandId: "c", status: "committed", generation: 1, revisions: { [`source:${action.id}`]: 1 } };
        committed?.(res);
        return res;
      }
      if (action.type === "layout.patch") {
        w.state.placements.push(...(action.placements ?? []));
        const res = { commandId: "l", status: "committed", generation: 2, revisions: { [`board:${action.boardId}`]: 1 } };
        committed?.(res);
        return res;
      }
      return null;
    },
    fail(e) {
      w.error = String(e);
    },
    notify() {},
  };
  return { w, pending, violations };
}

const tickle = () => new Promise((r) => setImmediate(r));

test("[96da12e upload:raceHardening] concurrent Upload.resume interleavings: one runner per port, no writes after lock loss/board removal, done implies placed", async () => {
  const event = g.frequency([
    [4, g.tuple(g.constant("start"), g.nat(2))],
    [5, g.tuple(g.constant("release"), g.constant(0))],
    [1, g.tuple(g.constant("readonly"), g.constant(0))],
    [1, g.tuple(g.constant("writable"), g.constant(0))],
    [1, g.tuple(g.constant("dropBoard"), g.constant(0))],
  ]);
  await check("upload interleavings", g.array(event, { max: 25 }), async (events) => {
    const { w, pending, violations } = createScheduledPort("board-r");
    const uploads = [0, 1, 2].map((i) => new m.upload.Upload(new File([`data-${i}`], `f${i}.txt`, { type: "text/plain" }), "board-r", 0));
    const promises = [];
    const checkInvariant = () => {
      const running = uploads.filter((u) => u.running).length;
      assert.ok(running <= 1, `at most one running upload per port, got ${running}`);
    };
    for (const [kind, arg] of events) {
      if (kind === "start") promises.push(uploads[arg].resume(w));
      else if (kind === "release") pending.shift()?.();
      else if (kind === "readonly") w.writable = false;
      else if (kind === "writable") w.writable = true;
      else if (kind === "dropBoard") w.state.boards = [];
      await tickle();
      checkInvariant();
    }
    // Drain everything.
    for (let i = 0; i < 50 && (pending.length || uploads.some((u) => u.running)); i++) {
      pending.shift()?.();
      await tickle();
      checkInvariant();
    }
    await Promise.all(promises);
    assert.deepEqual(violations, [], "commands must never be issued without write lock / target board");
    for (const u of uploads) {
      assert.equal(u.running, false);
      if (u.done) assert.ok(w.state.placements.some((p) => p.id === u.placementId && p.boardId === "board-r"), "done implies placed");
    }
    // Lock is always released: a fresh upload on a healthy port completes.
    w.writable = true;
    w.state.boards = [{ id: "board-r", title: "U", revision: 0 }];
    const fresh = new m.upload.Upload(new File(["x"], "fresh.txt"), "board-r", 0);
    const p = fresh.resume(w);
    for (let i = 0; i < 20 && !fresh.done && (pending.length || fresh.running); i++) {
      pending.shift()?.();
      await tickle();
    }
    await p;
    assert.equal(fresh.done, true, `fresh upload must complete after interleavings, error=${fresh.error}`);
  }, { runs: 150 });
});

// ---------------------------------------------------------------------------
// Multi-pane host geometry (96da12e viewportHost:getHostRoot + host-runtime)
// ---------------------------------------------------------------------------
function mockPane(id, w, h, left, top) {
  const children = new Set();
  const rect = { left, top, right: left + w, bottom: top + h, width: w, height: h };
  const root = {
    id,
    clientWidth: w,
    clientHeight: h,
    getBoundingClientRect: () => rect,
    contains: (el) => el === root || children.has(el),
    closest: (sel) => (sel === ".youjula-workbench-root" ? root : null),
    querySelector: () => null,
  };
  const child = { id: `${id}-child`, closest: (sel) => (sel === ".youjula-workbench-root" ? root : null) };
  children.add(child);
  const content = {
    id: `${id}-content`,
    clientWidth: w,
    clientHeight: h,
    getBoundingClientRect: () => rect,
    closest: () => null,
    contains: (el) => el === content || el === root || children.has(el),
    querySelector: (sel) => (sel === ".youjula-workbench-root" ? root : null),
  };
  return { root, child, content, rect, w, h };
}

test("[96da12e viewportHost:getHostRoot] anchored host geometry & clampPanel resolve the anchor's own pane regardless of registration/activation order", async () => {
  const pane = g.tuple(g.int(200, 2400), g.int(200, 1600), g.int(0, 3000), g.int(0, 2000));
  const panel = g.record({ mode: g.elements(["float", "left", "right"]), collapsed: g.bool(), x: g.int(-3000, 5000), y: g.int(-3000, 5000), w: g.int(0, 4000), h: g.int(0, 4000), ghost: g.bool() });
  const arb = g.tuple(g.array(pane, { min: 2, max: 4 }), g.array(g.bool(), { min: 4, max: 4 }), g.array(g.nat(3), { max: 6 }), panel);
  await check("multi-pane isolation", arb, ([paneSpecs, registered, activations, p]) => {
    const prevWindow = globalThis.window;
    const prevDocument = globalThis.document;
    globalThis.window = { innerWidth: 1920, innerHeight: 1080 };
    globalThis.document = { body: { id: "body" } };
    const unregs = [];
    try {
      const panes = paneSpecs.map(([w, h, l, t], i) => mockPane(`pane-${i}`, w, h, l, t));
      panes.forEach((pn, i) => {
        if (registered[i]) unregs.push(m.runtime.registerHostRuntime(pn.root, async () => new Response(pn.root.id)));
      });
      for (const a of activations) if (registered[a] && panes[a]) m.runtime.activateHostRuntime(panes[a].root);
      for (const pn of panes) {
        for (const anchor of [pn.child, pn.content, pn.root]) {
          assert.equal(m.runtime.hostViewportWidth(anchor), pn.w);
          assert.equal(m.runtime.hostViewportHeight(anchor), pn.h);
          assert.equal(m.runtime.hostClientLeft(anchor), pn.rect.left);
          assert.equal(m.runtime.hostClientRight(anchor), pn.rect.right);
          assert.equal(m.runtime.hostClientTop(anchor), pn.rect.top);
          assert.equal(m.runtime.hostClientBottom(anchor), pn.rect.bottom);
          assert.equal(m.runtime.hostPortalRoot(anchor), pn.root);
          const c = m.panel.clampPanel(p, anchor);
          const vw = Math.max(360, pn.w);
          const vh = Math.max(360, pn.h);
          assert.ok(c.x >= 0 && c.y >= 0 && c.x + c.w <= vw && c.y + c.h <= vh, `panel ${JSON.stringify(c)} escapes pane ${vw}x${vh}`);
          assert.ok(c.w >= Math.min(340, vw) && c.h >= Math.min(420, vh));
        }
      }
    } finally {
      for (const u of unregs) u();
      globalThis.window = prevWindow;
      globalThis.document = prevDocument;
    }
  }, { runs: 300 });
});
