// Regression + property tests for the v1.0.1 desktop acceptance defects on
// columns: drag z-order (columnPolicy:canvasNodeZLadder), fixed-height drop
// (columnPolicy:dropSlotAndFixedHeight / ChecklistCard:columnMountFit),
// in-column re-order slots, and right-neighbour push on column widening
// (columnPolicy:pushRightNeighbors / Canvas:frameResizeModule).
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { after, before, test } from "node:test";
import { bundleForTests, createMemoryVaultPort, pluginRoot, src } from "./lib/bundle-for-tests.mjs";
import { check, gen as g } from "./lib/prop-check.mjs";
import { assertCssPxWithin, CSS_1PX_RANGE, CSS_2PX_RANGE } from "../scripts/lib/cdp-helpers.mjs";

let m;
let cleanup;

before(async () => {
  const b = await bundleForTests("yj-column-acceptance-", {
    domain: `export * from ${src("src/core/domain.ts")};`,
    members: `export { columnMemberFixedHeight } from ${src("src/core/frontend/application/columnMembers.ts")};`,
    resize: `export { createFrameResize, settleColumnResize, setGestureActive, GESTURE_ACTIVE_ATTR } from ${src("src/core/frontend/adapters/reactflow/columnFrameResize.ts")};`,
    vault: `export * from ${src("src/modules/vault/index.ts")};`,
    bridge: `export { ObsidianWorkspace } from ${src("src/app/index.ts")};`,
  });
  m = b.mods;
  cleanup = b.cleanup;
});

after(async () => {
  await cleanup?.();
});

const BOARD = "board-col";
const read = (rel) => readFile(resolve(pluginRoot, rel), "utf8");
const L = () => m.domain.COLUMN_LAYOUT;

const column = (id, x, y, w = 360, h = 360) => ({
  id, boardId: BOARD, sourceId: "", frame: { schemaVersion: 1, title: id, layout: "column" }, x, y, w, h,
});
const card = (id, x, y, w, h, frameId) => ({
  id, boardId: BOARD, sourceId: `s-${id}`, x, y, w, h, ...(frameId ? { frameId } : {}),
});

/** Stack `heights` into a fresh column exactly like a settled board. */
function stackedColumn(heights, { x = 60, y = 40, id = "col" } = {}) {
  const col = column(id, x, y);
  const members = heights.map((h, i) => card(`${id}-m${i}`, x, y + i, 300, h, id));
  const out = m.domain.computeColumnStackLayout(col, members);
  return [out.column, ...out.members];
}

function apply(before, delta) {
  const byId = new Map(before.map((p) => [p.id, p]));
  for (const p of delta) byId.set(p.id, p);
  return [...byId.values()];
}

/** Mirror of Canvas.finishDrag for a single dragged member node (world `x`,`y`). */
function dropCard(placements, id, x, y, memberHeight) {
  const p = placements.find((q) => q.id === id);
  const parent = p.frameId ? placements.find((q) => q.id === p.frameId) : undefined;
  const node = { id, position: { x: x - (parent?.x ?? 0), y: y - (parent?.y ?? 0) } };
  const moved = m.domain.resolveColumnDrop(placements, m.domain.frameDrag(placements, [node]), memberHeight);
  return apply(placements, m.domain.applyColumnReflow(placements, moved));
}

const membersOf = (placements, colId) =>
  placements.filter((p) => !p.frame && p.frameId === colId).sort((a, b) => a.y - b.y || a.id.localeCompare(b.id));

function assertStacked(col, members) {
  const C = L();
  let y = Math.round(col.y + C.topPadding);
  for (const mem of members) {
    assert.equal(mem.frameId, col.id);
    assert.equal(mem.x, Math.round(col.x + C.padX));
    assert.equal(mem.y, y, `member ${mem.id} y`);
    y += Math.round(mem.h) + C.gap;
  }
  const need = members.length ? y - C.gap + C.padBottom - Math.round(col.y) : C.minHeight;
  assert.equal(col.h, Math.max(C.minHeight, need));
}

// ---------------------------------------------------------------------------
// Defect 2: dragged card floats above static column members
// ---------------------------------------------------------------------------
test("[columnPolicy:canvasNodeZLadder] dragged cards float above every static frame/card yet stay below toolbars, HUD and overlays", async () => {
  const Z = m.domain.CANVAS_NODE_Z;
  const tokens = await read("src/styles/youjula-tokens.css");
  const host = await read("src/styles/obsidian-host.css");
  const canvas = await read("src/core/frontend/adapters/reactflow/Canvas.tsx");
  const ladder = Object.fromEntries([...tokens.matchAll(/--yj-z-([\w-]+):\s*(\d+)/g)].map(([, k, v]) => [k, Number(v)]));
  assert.equal(ladder["node-drag"], Z.dragging, "CSS token mirrors CANVAS_NODE_Z.dragging");
  for (const [k, v] of Object.entries(ladder)) if (k !== "node-drag") assert.ok(Z.dragging < v, `drag z below --yj-z-${k}`);
  assert.ok(Z.dragging < Z.nodeToolbar);
  assert.match(host, /\.react-flow__node\.react-flow__node-card\.dragging\s*\{\s*--yj-card-z:\s*var\(--yj-z-node-drag,\s*30\);/);
  assert.ok(canvas.includes("var(--yj-card-z, ${n.zIndex})"), "React Flow uses the dragging layer with the projected layer as fallback");
  assert.match(host, /\.react-flow__node-toolbar\s*\{\s*z-index:\s*35;/);
  assert.match(canvas, /zIndex: canvasNodeZIndex\(Boolean\(card\.frame\), index\)/);
  assert.match(canvas, /elevateNodesOnSelect=\{false\}/);

  await check("node z ladder", g.tuple(g.int(0, 400), g.int(0, 400)), ([frames, cards]) => {
    let prev = -1;
    for (let i = 0; i < frames; i++) {
      const fz = m.domain.canvasNodeZIndex(true, i);
      assert.ok(fz >= prev, "frame z is monotone in projection order (ties fall back to the same DOM order)");
      assert.ok(fz <= Z.frameCeiling && fz < Z.card);
      // React Flow child z: parentZ >= childZ ? parentZ + 1 : childZ
      const cz = m.domain.canvasNodeZIndex(false, frames + cards);
      const memberZ = fz >= cz ? fz + 1 : cz;
      assert.equal(memberZ, Z.card, "column members stack exactly like free cards");
      assert.ok(memberZ < Z.dragging, "static member below a dragged card");
      prev = fz;
    }
    assert.equal(m.domain.canvasNodeZIndex(false, cards), Z.card);
  }, { runs: 200 });
});

// ---------------------------------------------------------------------------
// Defect 3: fixed-height members (checklist) keep their content height in a column
// ---------------------------------------------------------------------------
test("[columnPolicy:dropSlotAndFixedHeight] a 4-item checklist dropped into a column takes computeChecklistHeight (no inner scrollbar)", async () => {
  const md = "- [ ] 一\n- [ ] 二\n- [x] 三\n- [ ] 四";
  const target = m.domain.computeChecklistHeight(md);
  assert.equal(target, 263);
  const board = [...stackedColumn([200, 140]), card("check", 600, 500, 300, 210)];
  const col = board[0];
  const fixed = (p) => (p.id === "check" ? target : undefined);
  // drop the checklist with its centre just inside the column bottom (below the last member's midpoint)
  const last = membersOf(board, "col").at(-1);
  const after = dropCard(board, "check", col.x + 20, col.y + col.h - 4 - 105, fixed);
  const members = membersOf(after, "col");
  const check = after.find((p) => p.id === "check");
  assert.equal(check.frameId, "col");
  assert.equal(check.h, 263, "applyColumnReflow keeps the fixed height instead of the stale 210");
  assert.equal(members.at(-1).id, "check");
  assertStacked(after.find((p) => p.id === "col"), members);

  const mountFit = await read("src/core/frontend/features/ChecklistCard.tsx");
  assert.match(mountFit, /yj-patch: ChecklistCard:columnMountFit[\s\S]*?col\?\.frame\?\.layout !== "column"[\s\S]*?requestAutoHeight\(draft\.value/);
});

test("[columnMembers:fixedHeight] real workspace: checklist joins a column at its content height in ONE layout.patch and 1-step Undo restores 210", async () => {
  const port = createMemoryVaultPort();
  const store = new m.vault.VaultStore(port, {
    statePath: ".obsidian/plugins/youjula-workbench/state.json",
    notesRootDir: "Youjula Workbench/画板",
    attachmentsDir: "Youjula Workbench/attachments",
  });
  await store.ensureLoaded();
  const w = new m.bridge.ObsidianWorkspace(store);
  w.token = store.token;
  w.workspaceId = store.workspaceId;
  await w.api("commands", { commandId: "cmd-col-board", generation: 1, expected: {}, action: { type: "board.create", id: BOARD, title: "分栏验收" } });
  await w.refresh();
  w.writable = true;
  assert.equal(w.openBoard(BOARD), true);
  await w.createFrame(60, 40, "column");
  const col = w.cards.find((c) => c.frame?.layout === "column");
  await w.createCard("note", 74, 96, "便签", "", { frameId: col.id });
  await w.createCard("checklist", 700, 600, "四项待办", "- [ ] 一\n- [ ] 二\n- [x] 三\n- [ ] 四");
  let cl = w.cards.find((c) => c.kind === "checklist");
  // Simulate a user-sized free checklist (the field state: h=210 with a scrollbar risk).
  await w.layoutGesture([{ ...w.gesturePlacements.find((p) => p.id === cl.id), h: 210 }]);
  cl = w.cards.find((c) => c.kind === "checklist");
  assert.equal(cl.h, 210);
  assert.equal(m.members.columnMemberFixedHeight(w, cl), 263);

  const before = w.gesturePlacements.filter((p) => p.boardId === BOARD);
  const colNow = before.find((p) => p.id === col.id);
  const node = { id: cl.id, position: { x: colNow.x + 14, y: colNow.y + colNow.h - 4 - 105 } };
  const moved = m.domain.resolveColumnDrop(before, m.domain.frameDrag(before, [node]), (p) => m.members.columnMemberFixedHeight(w, p));
  await w.layoutGesture(m.domain.applyColumnReflow(before, moved));
  const joined = w.cards.find((c) => c.id === cl.id);
  assert.equal(joined.frameId, col.id);
  assert.equal(joined.h, 263);
  assertStacked(w.cards.find((c) => c.id === col.id), membersOf(w.cards, col.id));

  await w.undo(false);
  const undone = w.cards.find((c) => c.id === cl.id);
  assert.equal(undone.frameId, undefined, "one Undo step reverts both the move and the height fit");
  assert.equal(undone.h, 210);
});

// ---------------------------------------------------------------------------
// Defect 4: in-column re-ordering reaches any slot, including the first
// ---------------------------------------------------------------------------
test("[columnPolicy:dropSlotAndFixedHeight] field case: tall bottom card dragged above the first card becomes first", () => {
  const board = stackedColumn([200, 263]);
  const [col, note, tall] = board;
  // top edge inside the first card's upper half, and even above the first card's top
  for (const top of [note.y + note.h / 2 - 1, note.y + 10, note.y - 8, col.y + 30]) {
    const after = dropCard(board, tall.id, col.x + 14, top);
    const order = membersOf(after, col.id).map((p) => p.id);
    assert.deepEqual(order, [tall.id, note.id], `top=${top - col.y} -> first`);
    assertStacked(after.find((p) => p.id === col.id), membersOf(after, col.id));
  }
  // just below the first card's midpoint keeps the original order
  const stay = dropCard(board, tall.id, col.x + 14, note.y + note.h / 2 + 1);
  assert.deepEqual(membersOf(stay, col.id).map((p) => p.id), [note.id, tall.id]);
  // dropping in place is a no-op order-wise
  const same = dropCard(board, tall.id, tall.x, tall.y);
  assert.deepEqual(membersOf(same, col.id).map((p) => p.id), [note.id, tall.id]);
});

test("[columnPolicy:dropSlotAndFixedHeight] property: any member (100..450px) dropped toward any slot lands exactly there; stacking stays exact and idempotent", async () => {
  const arb = g
    .array(g.int(100, 450), { min: 2, max: 6 })
    .chain((hs) => g.tuple(g.constant(hs), g.int(0, hs.length - 1), g.int(0, hs.length - 1), g.int(0, 1000)));
  await check("column re-order slot", arb, ([heights, from, to, r]) => {
    const board = stackedColumn(heights);
    const col = board[0];
    const members = membersOf(board, col.id);
    const dragged = members[from];
    const others = members.filter((p) => p.id !== dragged.id);
    const frac = r / 1000;
    let top;
    if (to < from) {
      // top edge anywhere from 12px above the target's top to just above its midpoint
      const t = others[to];
      top = t.y - 12 + frac * (t.h / 2 + 12 - 1);
    } else if (to > from) {
      // bottom edge past the midpoint of the card it should follow, not past the next one
      const a = others[to - 1];
      const b = others[to];
      const lo = a.y + a.h / 2 + 1;
      const hi = b ? b.y + b.h / 2 : a.y + a.h + L().gap;
      top = lo + frac * (hi - lo) - dragged.h;
    } else {
      top = dragged.y;
    }
    const after = dropCard(board, dragged.id, col.x + 14, top);
    const got = membersOf(after, col.id).map((p) => p.id);
    const want = others.map((p) => p.id);
    want.splice(to, 0, dragged.id);
    assert.deepEqual(got, want, `from ${from} to ${to}`);
    const colAfter = after.find((p) => p.id === col.id);
    assertStacked(colAfter, membersOf(after, col.id));
    const again = m.domain.applyColumnReflow(after, membersOf(after, col.id));
    for (const p of again) assert.deepEqual(p, after.find((q) => q.id === p.id), "idempotent");
  }, { runs: 600 });
});

test("[columnPolicy:dropSlotAndFixedHeight] property: a card entering from outside reaches every slot (first and last included) by its centre", async () => {
  const arb = g
    .tuple(g.array(g.int(100, 450), { min: 1, max: 5 }), g.int(100, 450))
    .chain(([hs, h]) => g.tuple(g.constant(hs), g.constant(h), g.int(0, hs.length), g.int(0, 1000)));
  await check("column entry slot", arb, ([heights, h, to, r]) => {
    const board = [...stackedColumn(heights), card("new", 1400, 1400, 300, h)];
    const col = board[0];
    const others = membersOf(board, col.id);
    const lo = to === 0 ? col.y + 48 : others[to - 1].y + others[to - 1].h / 2 + 1;
    const hi = to === others.length ? col.y + col.h : others[to].y + others[to].h / 2 - 1;
    assert.ok(hi >= lo, "every slot has a non-empty centre window inside the column body");
    const cy = lo + (r / 1000) * (hi - lo);
    const after = dropCard(board, "new", col.x + 14, cy - h / 2);
    const want = others.map((p) => p.id);
    want.splice(to, 0, "new");
    assert.deepEqual(membersOf(after, col.id).map((p) => p.id), want, `slot ${to}`);
    assertStacked(after.find((p) => p.id === col.id), membersOf(after, col.id));
  }, { runs: 500 });
});

test("[columnPolicy:dropSlotAndFixedHeight] multi-card drops and frame drags keep the legacy (y,id) behaviour", () => {
  const board = [...stackedColumn([150, 150, 150]), card("a", 900, 0, 300, 120), card("b", 900, 200, 300, 120)];
  const col = board[0];
  const nodes = [
    { id: "a", position: { x: col.x + 14, y: col.y + 60 } },
    { id: "b", position: { x: col.x + 14, y: col.y + 300 } },
  ];
  const moved = m.domain.frameDrag(board, nodes);
  assert.deepEqual(m.domain.resolveColumnDrop(board, moved), moved, "two cards into one column: no slot rewrite");
  const frameMoved = m.domain.frameDrag(board, [{ id: col.id, position: { x: col.x + 40, y: col.y + 40 } }]);
  assert.deepEqual(m.domain.resolveColumnDrop(board, frameMoved), frameMoved, "carried members untouched");
});

// ---------------------------------------------------------------------------
// Defect 5: widening a column pushes right-hand neighbour columns/frames
// ---------------------------------------------------------------------------
test("[columnPolicy:pushRightNeighbors] field case: A 360->531 pushes column B (+members) right with a 24px gap; chains; ignores non-overlapping/left frames", () => {
  const A = stackedColumn([200, 140], { x: 60, y: 40, id: "A" });
  const B = stackedColumn([180], { x: 480, y: 60, id: "B" });
  const C = stackedColumn([120], { x: 864, y: 100, id: "C" });
  const below = column("D", 480, 2000);
  const left = column("E", -500, 40);
  const otherBoard = { ...column("F", 480, 40), boardId: "elsewhere" };
  const board = [...A, ...B, ...C, below, left, otherBoard];
  const startA = A[0];
  const widened = m.domain.resizeColumnWithMembers(startA, A.slice(1), { x: 60, y: 40, w: 531, h: startA.h }).column;
  assert.equal(widened.w, 531);
  const pushed = m.domain.pushColumnNeighbors(board, startA, widened);
  const byId = new Map(pushed.map((p) => [p.id, p]));
  const bx = byId.get("B").x;
  assert.equal(bx, 60 + 531 + 24, "B keeps a 24px gap");
  assert.equal(byId.get("B-m0").x, B[1].x + (bx - 480), "B member moves rigidly");
  assert.ok(byId.get("C").x >= bx + 360 + 24, "C is chain-pushed by B");
  for (const id of ["D", "E", "F", "A", "A-m0"]) assert.equal(byId.has(id), false, `${id} untouched`);
  for (const p of pushed) assert.equal(p.y, board.find((q) => q.id === p.id).y, "pushes are horizontal only");
  assert.deepEqual(m.domain.pushColumnNeighbors(board, startA, startA), [], "no push at the start width");
  const narrower = { ...startA, w: 300 };
  assert.deepEqual(m.domain.pushColumnNeighbors(board, startA, narrower), [], "shrinking never pulls neighbours");
});

test("[columnPolicy:pushRightNeighbors] property: rightward-only, continuous, clearance kept for every vertically overlapping right neighbour", async () => {
  const frameGen = g.tuple(g.int(-400, 2400), g.int(-600, 1200), g.int(240, 680), g.int(220, 900));
  const arb = g.tuple(g.array(frameGen, { max: 6 }), g.int(0, 700), g.int(0, 60));
  await check("neighbour push", arb, ([frames, grow, step]) => {
    const start = column("A", 0, 0, 360, 600);
    const board = [start, card("A-m", 14, 56, 332, 200, "A")];
    frames.forEach(([x, y, w, h], i) => {
      board.push(column(`F${i}`, x, y, w, h));
      board.push(card(`F${i}-m`, x + 14, y + 56, Math.max(1, w - 28), 120, `F${i}`));
    });
    const resized = { ...start, w: start.w + grow };
    const pushed = m.domain.pushColumnNeighbors(board, start, resized);
    const next = apply(board, pushed);
    const byId = new Map(next.map((p) => [p.id, p]));
    for (const p of pushed) {
      const orig = board.find((q) => q.id === p.id);
      assert.ok(p.x >= orig.x, "rightward only");
      assert.equal(p.y, orig.y);
      if (p.frameId) assert.equal(p.x - orig.x, byId.get(p.frameId).x - board.find((q) => q.id === p.frameId).x, "members follow their frame");
    }
    // Clearance: every frame that started right of a pusher and overlaps it vertically keeps min(24, start gap).
    const startRight = new Map(board.filter((p) => p.frame).map((p) => [p.id, p.x + p.w]));
    const pushers = [{ id: "A", top: 0, bottom: resized.h, origRight: start.x + start.w, newRight: resized.x + resized.w }];
    for (const p of pushed.filter((q) => q.frame)) {
      const o = board.find((q) => q.id === p.id);
      pushers.push({ id: p.id, top: o.y, bottom: o.y + o.h, origRight: startRight.get(p.id), newRight: p.x + p.w });
    }
    for (const f of board.filter((p) => p.frame && p.id !== "A" && p.x >= start.x + start.w)) {
      const fx = byId.get(f.id).x;
      for (const pu of pushers) {
        if (pu.id === f.id || f.x < pu.origRight || !(pu.top < f.y + f.h && f.y < pu.bottom)) continue;
        assert.ok(fx >= pu.newRight + Math.min(24, f.x - pu.origRight) - 1e-9, `${f.id} clears ${pu.id}`);
      }
    }
    // Continuity / monotonicity: a wider drag never pushes anything less far.
    const wider = m.domain.pushColumnNeighbors(board, start, { ...resized, w: resized.w + step });
    const widerX = new Map(wider.map((p) => [p.id, p.x]));
    for (const p of pushed) assert.ok((widerX.get(p.id) ?? p.x) >= p.x);
    if (grow === 0) assert.equal(pushed.length, 0);
  }, { runs: 500 });
});

test("[Canvas:frameResizeModule] live preview positions equal the committed patch; real workspace commits width + neighbours atomically and 1-step Undo restores both", async () => {
  const port = createMemoryVaultPort();
  const store = new m.vault.VaultStore(port, {
    statePath: ".obsidian/plugins/youjula-workbench/state.json",
    notesRootDir: "Youjula Workbench/画板",
    attachmentsDir: "Youjula Workbench/attachments",
  });
  await store.ensureLoaded();
  const w = new m.bridge.ObsidianWorkspace(store);
  w.token = store.token;
  w.workspaceId = store.workspaceId;
  await w.api("commands", { commandId: "cmd-col-board-2", generation: 1, expected: {}, action: { type: "board.create", id: BOARD, title: "分栏推挤" } });
  await w.refresh();
  w.writable = true;
  assert.equal(w.openBoard(BOARD), true);
  await w.createFrame(60, 40, "column");
  const A = w.cards.find((c) => c.frame?.layout === "column");
  await w.createFrame(480, 40, "column");
  const B = w.cards.find((c) => c.frame?.layout === "column" && c.id !== A.id);
  await w.createCard("note", 74, 96, "A 便签", "", { frameId: A.id });
  await w.createCard("note", 494, 96, "B 便签", "", { frameId: B.id });
  const before = structuredClone(w.gesturePlacements.filter((p) => p.boardId === BOARD));
  const bMember = before.find((p) => p.frameId === B.id);
  const aNow = before.find((p) => p.id === A.id);

  // Node list as projected by Canvas (top-level frames absolute, members relative).
  let nodes = m.domain.frameProjection(before).map((n) => ({ ...n, data: {} }));
  const resizeRef = { current: null };
  const ctl = m.resize.createFrameResize(w, { mark() {} }, (fn) => { nodes = fn(nodes); }, resizeRef);
  ctl.start(A.id);
  assert.ok(ctl.allowed());
  const rect = { x: aNow.x, y: aNow.y, width: 531, height: aNow.h };
  ctl.resize(rect);
  const previewBX = nodes.find((n) => n.id === B.id).position.x;
  assert.equal(previewBX, 60 + 531 + 24, "live preview pushes B");
  const previewMember = nodes.find((n) => n.id === bMember.id).position;
  assert.deepEqual(previewMember, { x: bMember.x - B.x, y: bMember.y - B.y }, "member stays relative to its pushed frame");
  // shrinking back mid-gesture returns B to its start position
  ctl.resize({ ...rect, width: 360 });
  assert.equal(nodes.find((n) => n.id === B.id).position.x, 480);
  ctl.resize(rect);

  const settled = m.resize.settleColumnResize(w, resizeRef.current, rect);
  ctl.end(rect);
  for (let i = 0; i < 500 && (w.layoutDraining || w.layoutQueue.length); i++) await new Promise((r) => setTimeout(r, 0));
  assert.equal(w.layoutQueue.length, 0, "resize commit drained");
  const bAfter = w.cards.find((c) => c.id === B.id);
  assert.equal(w.cards.find((c) => c.id === A.id).w, 531);
  assert.equal(bAfter.x, previewBX, "commit equals live preview");
  assert.equal(bAfter.x, settled.pushed.find((p) => p.id === B.id).x);
  assert.equal(w.cards.find((c) => c.id === bMember.id).x, bMember.x + (previewBX - 480));
  const aAfter = w.cards.find((c) => c.id === A.id);
  assert.ok(aAfter.x + aAfter.w + 24 <= bAfter.x, "columns never overlap after widening");

  await w.undo(false);
  assert.equal(w.cards.find((c) => c.id === A.id).w, 360, "1-step Undo restores width");
  assert.equal(w.cards.find((c) => c.id === B.id).x, 480, "...and the neighbour position");
  assert.equal(w.cards.find((c) => c.id === bMember.id).x, bMember.x);
});

// ---------------------------------------------------------------------------
// Round 2: native media controls / iframes swallow pointerup mid-gesture
// ---------------------------------------------------------------------------
const GESTURE_SEL = '[data-yj-gesture-active="true"]';
const DRAGGING_SEL = '[data-yj-node-dragging="true"]';

/** Every top-level rule whose body disables pointer events on media/iframe. */
function mediaPointerRules(css) {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const out = [];
  for (const [, header, body] of clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!/pointer-events:\s*none/.test(body)) continue;
    const selectors = header.split(/,(?![^(]*\))/).map((x) => x.trim()).filter(Boolean);
    if (selectors.some((x) => /\b(audio|video|iframe)\b/.test(x))) out.push({ selectors, body });
  }
  return out;
}

test("[Canvas:gestureActiveAttr] obsidian-host.css drops audio/video/iframe hit-testing only while a gesture is live", async () => {
  const host = await read("src/styles/obsidian-host.css");
  const rules = mediaPointerRules(host);
  assert.equal(rules.length, 1, "exactly one media/iframe pointer-events rule");
  const [{ selectors, body }] = rules;
  assert.match(body, /pointer-events:\s*none;/);
  assert.ok(selectors.includes(`.youjula-workbench-root .canvas${GESTURE_SEL} .react-flow__nodes .react-flow__node :is(audio, video, iframe)`));
  assert.ok(selectors.includes(`.youjula-workbench-root .canvas-region${GESTURE_SEL} .react-flow__nodes .react-flow__node :is(audio, video, iframe)`));
  assert.ok(selectors.includes(`.youjula-workbench-root .canvas${DRAGGING_SEL} .react-flow__nodes .react-flow__node :is(audio, video, iframe)`));
  for (const sel of selectors) {
    for (const tag of ["audio", "video", "iframe"]) assert.ok(sel.includes(tag), `${sel} covers ${tag}`);
    assert.ok(sel.includes(GESTURE_SEL) || sel.includes(DRAGGING_SEL), `${sel} is gated on a live gesture (rest-state controls stay clickable)`);
    assert.ok(sel.includes(".react-flow__nodes"), `${sel} is scoped to canvas nodes`);
  }

  const canvas = await read("src/core/frontend/adapters/reactflow/Canvas.tsx");
  assert.match(canvas, /if \(n\.dragging\) nodeDragging = true;/);
  assert.match(canvas, /data-yj-node-dragging=\{nodeDragging \|\| undefined\}/);
  const begin = canvas.slice(canvas.indexOf("const beginDrag ="), canvas.indexOf("const feedbackSig ="));
  assert.match(begin, /setGestureActive\(container\.current, true\)/);
  const finish = canvas.slice(canvas.indexOf("const finishDrag ="), canvas.indexOf("const active = w.active;"));
  assert.ok(finish.indexOf("setGestureActive(container.current, false)") < finish.indexOf("if (!g ||"), "finishDrag clears before any early return");
  assert.match(canvas, /g\.cancelled = true;\s*setGestureActive\(container\.current, false\);/, "Escape cancel clears");
  assert.match(canvas, /setGestureActive\(el, false\); \};/, "unmount cleanup clears");
  assert.match(canvas, /createFrameResize\(w, internals, setNodes, resize, \(on\) => setGestureActive\(container\.current, on\)\)/);

  const dnd = await read("src/modules/canvas/useCanvasDragDrop.ts");
  assert.match(dnd, /if \(!ds\.active\) setRegionGestureActive\(true\);\s*ds\.active = true;/);
  assert.match(dnd, /const forceCancelDrag = \(\) => \{\s*setRegionGestureActive\(false\);/);
  assert.match(dnd, /const onPointerUp = \(e: PointerEvent\) => \{\s*const cur = latestRef\.current;\s*setRegionGestureActive\(false\);/);
  assert.match(dnd, /cancelActiveDragRef\.current = null;\s*setRegionGestureActive\(false\);/);
});

test("[columnFrameResize:gestureActiveAttr] setGestureActive is null-safe and toggles the attribute", () => {
  assert.equal(m.resize.GESTURE_ACTIVE_ATTR, "data-yj-gesture-active");
  const attrs = new Map();
  const el = { setAttribute: (k, v) => attrs.set(k, v), removeAttribute: (k) => attrs.delete(k) };
  m.resize.setGestureActive(el, true);
  assert.equal(attrs.get("data-yj-gesture-active"), "true");
  m.resize.setGestureActive(el, false);
  assert.equal(attrs.has("data-yj-gesture-active"), false);
  m.resize.setGestureActive(null, true);
  m.resize.setGestureActive(undefined, false);
});

/** Minimal workspace double for the resize controller (one column, given member kinds). */
function fakeResizeWorkspace(kinds) {
  const placements = stackedColumn(kinds.map(() => 120));
  const members = placements.filter((p) => p.frameId);
  const w = {
    active: BOARD,
    gestureEpoch: 1,
    gestureWritable: true,
    geometryGeneration: 0,
    gesturePlacements: placements,
    cards: members.map((p, i) => ({ id: p.id, kind: kinds[i], title: p.id })),
    draft: () => ({ value: "" }),
    notify() {},
    commits: [],
    layoutGesture(ps, epoch) { this.commits.push({ ps, epoch }); return Promise.resolve(); },
  };
  return { w, col: placements[0] };
}

function gestureHarness(kinds) {
  const { w, col } = fakeResizeWorkspace(kinds);
  const events = [];
  const resizeRef = { current: null };
  let nodes = m.domain.frameProjection(w.gesturePlacements).map((n) => ({ ...n, data: {} }));
  const ctl = m.resize.createFrameResize(w, { mark() {} }, (fn) => { nodes = fn(nodes); }, resizeRef, (on) => events.push(on));
  const rect = { x: col.x, y: col.y, width: col.w + 80, height: col.h };
  return { w, col, ctl, events, resizeRef, rect, active: () => events.at(-1) === true };
}

async function withRaf(fn) {
  const queue = [];
  const prev = globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame = (cb) => { queue.push(cb); return queue.length; };
  try {
    await fn(() => { const cbs = queue.splice(0); for (const cb of cbs) cb(0); return cbs.length; });
  } finally {
    if (prev === undefined) delete globalThis.requestAnimationFrame;
    else globalThis.requestAnimationFrame = prev;
  }
}

test("[columnFrameResize:gestureActiveCallback] start raises and every end branch lowers onGestureActive without leaking", async () => {
  // Synchronous column commit.
  let h = gestureHarness(["note", "note"]);
  h.ctl.start(h.col.id);
  assert.deepEqual(h.events, [true]);
  h.ctl.resize(h.rect);
  h.ctl.end(h.rect);
  assert.deepEqual(h.events, [true, false]);
  assert.equal(h.resizeRef.current, null);
  assert.equal(h.w.commits.length, 1);

  // Epoch invalidated mid-gesture (stale branch): still lowered, no commit.
  h = gestureHarness(["note"]);
  h.ctl.start(h.col.id);
  h.w.gestureEpoch++;
  h.ctl.end(h.rect);
  assert.deepEqual(h.events, [true, false]);
  assert.equal(h.w.geometryGeneration, 1);
  assert.equal(h.w.commits.length, 0);

  // Board switched mid-gesture.
  h = gestureHarness(["note"]);
  h.ctl.start(h.col.id);
  h.w.active = "other-board";
  h.ctl.end(h.rect);
  assert.deepEqual(h.events, [true, false]);

  // Refused session (read-only): the native drag is still live, so raise + lower.
  h = gestureHarness(["note"]);
  h.w.gestureWritable = false;
  h.ctl.start(h.col.id);
  assert.equal(h.ctl.allowed(), false);
  h.ctl.end(h.rect);
  assert.deepEqual(h.events, [true, false]);
  assert.equal(h.active(), false);

  // Optional callback: omitted callback is a no-op.
  const bare = fakeResizeWorkspace(["note"]);
  const ref = { current: null };
  const plain = m.resize.createFrameResize(bare.w, { mark() {} }, () => {}, ref);
  plain.start(bare.col.id);
  plain.end({ x: bare.col.x, y: bare.col.y, width: bare.col.w, height: bare.col.h });
  assert.equal(ref.current, null);
});

test("[columnFrameResize:gestureActiveCallback] deferred rAF link settle lowers the flag, and a stale rAF never clears a newer resize", async () => {
  await withRaf(async (flush) => {
    // Link member defers the commit to rAF; the flag drops on pointer release.
    let h = gestureHarness(["note", "link"]);
    h.ctl.start(h.col.id);
    h.ctl.end(h.rect);
    assert.deepEqual(h.events, [true, false], "lowered immediately on release");
    assert.ok(h.resizeRef.current, "session kept until the rAF settle");
    assert.equal(flush(), 1);
    assert.deepEqual(h.events, [true, false, false]);
    assert.equal(h.resizeRef.current, null);
    assert.equal(h.w.commits.length, 1);
    assert.equal(h.active(), false);

    // Epoch invalidated before the rAF settle runs.
    h = gestureHarness(["link"]);
    h.ctl.start(h.col.id);
    h.ctl.end(h.rect);
    h.w.gestureEpoch++;
    flush();
    assert.deepEqual(h.events, [true, false, false]);
    assert.equal(h.resizeRef.current, null);
    assert.equal(h.w.commits.length, 0);
    assert.equal(h.w.geometryGeneration, 1);

    // A new resize starts before the old rAF fires: the stale callback must not lower it.
    h = gestureHarness(["link"]);
    h.ctl.start(h.col.id);
    h.ctl.end(h.rect);
    h.ctl.start(h.col.id);
    const second = h.resizeRef.current;
    flush();
    assert.deepEqual(h.events, [true, false, true], "stale rAF leaves the newer gesture raised");
    assert.equal(h.resizeRef.current, second);
    h.ctl.end(h.rect);
    flush();
    assert.equal(h.active(), false);
    assert.equal(h.resizeRef.current, null);
  });

  // Property: any interleaving of start/end/invalidate/flush ends lowered once all ends are flushed.
  await withRaf(async (flush) => {
    await check("gesture flag never leaks", g.array(g.int(0, 3), { min: 1, max: 24 }), (ops) => {
      const h = gestureHarness(["note", "link"]);
      let open = false;
      for (const op of ops) {
        if (op === 0 && !open) { h.ctl.start(h.col.id); open = true; }
        else if (op === 1 && open) { h.ctl.end(h.rect); open = false; }
        else if (op === 2) h.w.gestureEpoch++;
        else flush();
        assert.equal(h.active(), open, "flag mirrors the native pointer state");
      }
      if (open) h.ctl.end(h.rect);
      flush();
      assert.equal(h.active(), false);
      assert.equal(h.resizeRef.current, null);
    }, { runs: 200 });
  });
});

// ---------------------------------------------------------------------------
// Round 2: E2E selection-width audit tolerates fractional DPI snapping
// ---------------------------------------------------------------------------
test("[cdp-helpers] border/outline width audit accepts fractional-DPI snapping yet rejects 2px borders and missing outlines", () => {
  for (const ok of ["1px", "0.666667px", "0.8px", "0.909091px", "1.1px"]) assertCssPxWithin(ok, CSS_1PX_RANGE, ok);
  for (const bad of ["2px", "1.33333px", "0px", "", "medium", undefined]) {
    assert.throws(() => assertCssPxWithin(bad, CSS_1PX_RANGE, String(bad)), assert.AssertionError, String(bad));
  }
  for (const ok of ["2px", "1.6px", "1.71429px", "1.81818px"]) assertCssPxWithin(ok, CSS_2PX_RANGE, ok);
  for (const bad of ["0px", "1px", "1.33333px", "3px", "", undefined]) {
    assert.throws(() => assertCssPxWithin(bad, CSS_2PX_RANGE, String(bad)), assert.AssertionError, String(bad));
  }
});
