// Property-based regression tests for the remaining PATCHES.md bugfix labels:
// command contract validation, history cap / pruned-ledger undo, ungroup-never-
// trashes, and link auto-fit geometry/undo preservation.
// Traceability: each test title starts with commit SHA(s) / PATCHES.md labels.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { bundleForTests, createMemoryVaultPort, src } from "./lib/bundle-for-tests.mjs";
import { check, gen as g } from "./lib/prop-check.mjs";

let m;
let cleanup;

before(async () => {
  const b = await bundleForTests("yj-props-commands-", {
    domain: `export * from ${src("src/core/domain.ts")};`,
    vault: `export * from ${src("src/modules/vault/index.ts")};`,
    bridge: `export { ObsidianWorkspace } from ${src("src/app/index.ts")};`,
    link: `
      export { LinkImport, refreshLink, watchLink, cancelLinkAutoSize, hasPendingLinkAutoSize } from ${src("src/core/frontend/application/linkImport.ts")};
      export { registerLinkHeight, boundedLinkHeight } from ${src("src/core/frontend/application/linkCardLayout.ts")};
    `,
  });
  m = b.mods;
  cleanup = b.cleanup;
});

after(async () => {
  await cleanup?.();
});

const B = "board-cmd";
const cmd = (action, expected = {}) => ({ commandId: "c1", generation: 1, expected, action });
const valid = (c) => {
  try {
    m.domain.validateCommand(c);
    return true;
  } catch {
    return false;
  }
};

// ---------------------------------------------------------------------------
// Command contract validation
// ---------------------------------------------------------------------------
test("[commands:cardsCreateValidate + 4850747] cards.create validation accepts exactly well-formed 1..20 item batches", async () => {
  const idg = g.frequency([[6, g.string({ alphabet: "abc123_-", min: 1, max: 6 })], [1, g.elements(["", "bad id", "a/b", "x".repeat(101)])]]);
  const item = g.record({
    id: idg,
    kind: g.frequency([[5, g.elements(["note", "checklist"])], [1, g.elements(["link", "frame", ""])]]),
    title: g.frequency([[5, g.string({ max: 10 })], [1, g.constant("t".repeat(201))]]),
    pid: idg,
    board: g.frequency([[6, g.constant(B)], [1, g.constant("other")]]),
    srcMismatch: g.frequency([[6, g.constant(false)], [1, g.constant(true)]]),
    extra: g.frequency([[8, g.constant(null)], [1, g.elements(["frame", "subBoardId", "frameId", "versionId"])]]),
    w: g.frequency([[6, g.int(100, 900)], [1, g.int(0, 99)]]),
    h: g.frequency([[6, g.int(80, 900)], [1, g.int(0, 79)]]),
  });
  const arb = g.tuple(g.array(item, { min: 0, max: 22 }), g.bool());
  await check("cards.create validation", arb, ([items, dupe]) => {
    const list = dupe && items.length > 1 ? [...items, { ...items[0] }] : items;
    const action = {
      type: "cards.create",
      boardId: B,
      items: list.map((it) => ({
        id: it.id,
        kind: it.kind,
        title: it.title,
        text: "x",
        placement: {
          id: it.pid,
          boardId: it.board,
          sourceId: it.srcMismatch ? `${it.id}x` : it.id,
          x: 0, y: 0, w: it.w, h: it.h,
          ...(it.extra === "frame" ? { frame: { schemaVersion: 1, title: "f" } } : it.extra ? { [it.extra]: "z" } : {}),
        },
      })),
    };
    const idOk = (s) => /^[a-zA-Z0-9_-]{1,100}$/.test(s);
    const srcIds = list.map((it) => it.id);
    const plcIds = list.map((it) => it.pid);
    const expected =
      list.length >= 1 && list.length <= 20 &&
      list.every((it) => idOk(it.id) && idOk(it.pid) && ["note", "checklist"].includes(it.kind) && it.title.length <= 200 &&
        it.board === B && !it.srcMismatch && !it.extra && it.w >= 100 && it.h >= 80) &&
      new Set(srcIds).size === srcIds.length && new Set(plcIds).size === plcIds.length;
    assert.equal(valid(cmd(action, { [`board:${B}`]: 3 })), expected, JSON.stringify(action).slice(0, 400));
  }, { runs: 800 });
});

test("[commands:trashReasonValidate + commands:frameLayoutValidate] layout.patch whitelists trashReason and frame.layout", async () => {
  const arb = g.tuple(
    g.option(g.frequency([[3, g.elements(["delete", "stash", "ungroup", "revert"])], [2, g.elements(["Delete", "purge", "", "delete ", "__proto__"])], [1, g.string({ max: 6 })]])),
    g.option(g.frequency([[3, g.elements(["free", "column"])], [2, g.elements(["Column", "grid", "", "free "])]])),
  );
  await check("trashReason/frame layout whitelist", arb, ([trashReason, layout]) => {
    const action = {
      type: "layout.patch",
      boardId: B,
      placements: [{ id: "f1", boardId: B, sourceId: "", frame: { schemaVersion: 1, title: "F", ...(layout !== undefined ? { layout } : {}) }, x: 0, y: 0, w: 300, h: 300 }],
      removePlacements: ["p1"],
      ...(trashReason !== undefined ? { trashReason } : {}),
    };
    const expected =
      (trashReason === undefined || ["delete", "stash", "ungroup", "revert"].includes(trashReason)) &&
      (layout === undefined || layout === "free" || layout === "column");
    assert.equal(valid(cmd(action, { [`board:${B}`]: 1 })), expected, JSON.stringify({ trashReason, layout }));
  }, { runs: 500 });
});

// ---------------------------------------------------------------------------
// Workspace history cap / pruned ledger undo, ungroup-never-trashes
// ---------------------------------------------------------------------------
async function freshWorkspace() {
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
  await w.api("commands", { commandId: "cmd-board", generation: 1, expected: {}, action: { type: "board.create", id: B, title: "命令属性" } });
  await w.refresh();
  w.writable = true;
  assert.equal(w.openBoard(B), true);
  return { store, w };
}

test("[workspace:historyCapAndPrunedUndo] history/redo stay <= 70 and undoing past the 80-entry ledger never locks navigation", async () => {
  await check("history cap", g.tuple(g.int(60, 95), g.int(0, 100)), async ([n, undos]) => {
    const { store, w } = await freshWorkspace();
    for (let i = 0; i < n; i++) {
      const ok = await w.createCard("note", i * 3, 0, `N${i}`, "x");
      assert.equal(ok, true, `createCard ${i}: ${w.error}`);
      assert.ok(w.history.length <= 70, `history ${w.history.length} > 70`);
    }
    for (let i = 0; i < undos; i++) {
      const before = store.snapshot().boards.find((b) => b.id === B).revision;
      await w.undo(false);
      assert.ok(w.redoIds.length <= 70 && w.history.length <= 70);
      assert.equal(w.canNavigate(), true, `navigation locked after undo #${i}: ${w.error}`);
      assert.ok(store.snapshot().boards.find((b) => b.id === B).revision >= before);
    }
    assert.ok(w.history.length + w.redoIds.length <= 140);
  }, { runs: 6, shrinkMs: 20000 });
});

test("[workspace:ungroupNoTrash] grouping then ungrouping any selection never puts frames or cards into Trash", async () => {
  await check("ungroup never trashes", g.tuple(g.int(1, 5), g.array(g.bool(), { min: 5, max: 5 })), async ([n, pick]) => {
    const { store, w } = await freshWorkspace();
    for (let i = 0; i < n; i++) await w.createCard("note", i * 400, 0, `N${i}`, "x");
    const ids = store.snapshot().placements.filter((p) => p.boardId === B).map((p) => p.id);
    w.selected = ids.filter((_, i) => pick[i % pick.length]);
    if (!w.selected.length) w.selected = [ids[0]];
    await w.groupSelection();
    const frame = store.snapshot().placements.find((p) => p.boardId === B && p.frame);
    assert.ok(frame, `groupSelection must create a frame (${w.error})`);
    w.selected = [frame.id];
    await w.ungroupSelection();
    assert.equal(store.snapshot().placements.some((p) => p.frame), false, "frame removed");
    assert.deepEqual(await store.listTrash(), [], "ungroup must not record Trash entries");
    assert.equal(store.snapshot().placements.filter((p) => p.boardId === B).length, n, "all cards survive ungroup");
  }, { runs: 20 });
});

// ---------------------------------------------------------------------------
// Link auto-fit (a4b6268, linkImport:fitUnavailableToo / watchUnavailableVersion / notifyOnSameHeightAutoFit)
// ---------------------------------------------------------------------------
function createLinkPort() {
  let v = 0;
  const w = {
    token: "t",
    active: B,
    gestureEpoch: 0,
    state: { boards: [{ id: B, title: "L", revision: 0 }], sources: [], versions: [], placements: [], relations: [], views: [] },
    writable: true,
    busy: false,
    error: "",
    rejectedDrafts: [],
    drafts: new Map(),
    autoPatches: [],
    rejected: [],
    previewMode: "ready",
    async api(path, body) {
      assert.equal(path, "link-preview");
      if (w.previewMode === "throw") throw Error("offline");
      const host = new URL(body.url).hostname;
      return { schemaVersion: 2, originalUrl: body.url, title: `Title ${host}`, siteName: host, description: "desc", status: "ready", quality: "complete" };
    },
    async run(action, expected = {}, _history, committed) {
      for (const [k, rev] of Object.entries(expected)) {
        const [scope, id] = k.split(":");
        const cur = scope === "board" ? w.state.boards.find((b) => b.id === id)?.revision ?? 0 : w.state.sources.find((s) => s.id === id)?.revision ?? 0;
        if (cur !== rev) {
          w.rejected.push({ action, k, rev, cur });
          w.error = "revision conflict";
          return { commandId: "x", status: "rejected", generation: 1, revisions: {}, error: "conflict" };
        }
      }
      const revisions = {};
      if (action.type === "source.create" || action.type === "source.update") {
        const vid = `v${++v}`;
        w.state.versions.push({ id: vid, sourceId: action.id, title: action.title, text: action.text, link: action.link });
        const existing = w.state.sources.find((s) => s.id === action.id);
        if (existing) {
          existing.revision++;
          existing.versionId = vid;
        } else w.state.sources.push({ id: action.id, kind: action.kind ?? "link", revision: 1, versionId: vid });
        revisions[`source:${action.id}`] = w.state.sources.find((s) => s.id === action.id).revision;
      } else if (action.type === "layout.patch") {
        for (const p of action.placements ?? []) {
          const i = w.state.placements.findIndex((q) => q.id === p.id);
          if (i >= 0) w.state.placements[i] = { ...p };
          else w.state.placements.push({ ...p });
        }
        const board = w.state.boards.find((b) => b.id === action.boardId);
        board.revision++;
        revisions[`board:${action.boardId}`] = board.revision;
        if (w.inMeasure === false) w.autoPatches.push(action);
      }
      const res = { commandId: `c${v}`, status: "committed", generation: 1, revisions };
      committed?.(res);
      return res;
    },
    fail(e) {
      w.error = String(e);
    },
    notify() {},
  };
  return w;
}

function cardOf(w, placementId) {
  const p = w.state.placements.find((q) => q.id === placementId);
  if (!p) return undefined;
  const s = w.state.sources.find((q) => q.id === p.sourceId);
  const ver = w.state.versions.find((q) => q.id === s?.versionId);
  return { ...p, kind: "link", title: ver?.title ?? "", text: ver?.text ?? "", link: ver?.link, resolvedVersionId: s?.versionId, sourceRevision: s?.revision ?? 0 };
}

const tick = () => new Promise((r) => setTimeout(r, 2));

test("[a4b6268 + linkImport:fitUnavailableToo/watchUnavailableVersion] auto-fit resizes only untouched new link cards, never reverts user geometry, and commits at most one conflict-free command", async () => {
  const gesture = g.elements(["none", "move", "moveNoEpoch", "resize", "epochOnly", "boardSwitch", "readOnly", "busy"]);
  const arb = g.tuple(g.int(-5000, 5000), g.elements(["ready", "throw"]), gesture, g.int(-200, 400), g.int(-200, 200));
  await check("link auto-fit geometry", arb, async ([measured, previewMode, act, dx, dy]) => {
    const w = createLinkPort();
    w.previewMode = previewMode;
    const job = new m.link.LinkImport("https://news.example.com/a", { boardId: B, boardRevision: 0, x: 100, y: 120 });
    await job.resume(w);
    assert.equal(job.done, true, job.error);
    const pid = job.placementId;
    await m.link.refreshLink(w, cardOf(w, pid), true);
    let release;
    const gate = new Promise((r) => (release = r));
    const unregister = m.link.registerLinkHeight(w, pid, async () => {
      await gate;
      return measured;
    });
    w.inMeasure = false;
    const stop = m.link.watchLink(w, () => cardOf(w, pid), 1);
    await tick();
    // User gesture while the card is being measured.
    const p0 = cardOf(w, pid);
    let userGeom = { x: p0.x, y: p0.y, w: p0.w, h: p0.h };
    const userPatch = async (patch, bumpEpoch) => {
      if (bumpEpoch) w.gestureEpoch++;
      w.inMeasure = true;
      const p = w.state.placements.find((q) => q.id === pid);
      await w.run({ type: "layout.patch", boardId: B, placements: [{ ...p, ...patch }] }, { [`board:${B}`]: w.state.boards[0].revision }, true);
      w.inMeasure = false;
      userGeom = { ...userGeom, ...patch };
    };
    if (act === "move") await userPatch({ x: p0.x + dx, y: p0.y + dy }, true);
    else if (act === "moveNoEpoch") await userPatch({ x: p0.x + dx, y: p0.y + dy }, false);
    else if (act === "resize") await userPatch({ w: 360 + Math.abs(dx) + 1, h: 180 + Math.abs(dy) + 1 }, true);
    else if (act === "epochOnly") w.gestureEpoch++;
    else if (act === "boardSwitch") w.active = "elsewhere";
    else if (act === "readOnly") w.writable = false;
    else if (act === "busy") w.busy = true;
    release();
    for (let i = 0; i < 10; i++) await tick();
    stop?.();
    unregister();
    const final = w.state.placements.find((q) => q.id === pid);
    assert.deepEqual(w.rejected, [], "auto-fit must declare the live board revision");
    assert.ok(w.autoPatches.length <= 1, `auto-fit issued ${w.autoPatches.length} commands`);
    assert.deepEqual([final.x, final.y, final.w], [userGeom.x, userGeom.y, userGeom.w], "user x/y/w never reverted");
    if (act === "resize") assert.equal(final.h, userGeom.h, "auto-fit must never override a user resize");
    // A move/epoch bump only voids the in-flight measurement; a later tick may still fit the
    // (moved) card, which is fine as long as x/y are preserved (asserted above). Resizes,
    // leaving the board, losing the write lock, or a busy workspace must suppress auto-fit.
    const suppressed = ["boardSwitch", "readOnly", "busy", "resize"].includes(act);
    if (suppressed) assert.equal(w.autoPatches.length, 0, `auto-fit raced a ${act} gesture`);
    if (w.autoPatches.length === 1) {
      assert.equal(final.h, m.link.boundedLinkHeight(measured));
      assert.ok(final.h >= 180 && final.h <= 720);
    }
    if (act === "none" && m.link.boundedLinkHeight(measured) !== 180) assert.equal(w.autoPatches.length, 1, `untouched ${previewMode} card must be auto-fitted (fitUnavailableToo)`);
  }, { runs: 200 });
});
