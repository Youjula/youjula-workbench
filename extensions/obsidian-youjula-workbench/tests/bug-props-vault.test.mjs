// Stateful property-based regression tests for VaultStore + ObsidianWorkspace:
// board revision monotonicity, cards.create expected revisions, trash <-> vault
// folder sync, purged-trash undo safety, project() null guards, sub-board
// lifecycle helpers, and backup/restore integrity.
// Traceability: each test title starts with commit SHA(s) / PATCHES.md labels.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { posix } from "node:path";
import { after, before, test } from "node:test";
import { bundleForTests, createMemoryVaultPort, src } from "./lib/bundle-for-tests.mjs";
import { check, gen as g } from "./lib/prop-check.mjs";

let m;
let cleanup;

before(async () => {
  const b = await bundleForTests("yj-props-vault-", {
    vault: `export * from ${src("src/modules/vault/index.ts")};`,
    bridge: `export { ObsidianWorkspace } from ${src("src/app/index.ts")};`,
    domain: `export * from ${src("src/core/domain.ts")};`,
  });
  m = b.mods;
  cleanup = b.cleanup;
});

after(async () => {
  await cleanup?.();
});

const B = "board-prop";
const NOTES = "Youjula Workbench/画板";
const TRASH_DIR = "Youjula Workbench/回收站";

async function freshWorkspace() {
  const port = createMemoryVaultPort();
  const store = new m.vault.VaultStore(port, {
    statePath: ".obsidian/plugins/youjula-workbench/state.json",
    notesRootDir: NOTES,
    attachmentsDir: "Youjula Workbench/attachments",
  });
  await store.ensureLoaded();
  const w = new m.bridge.ObsidianWorkspace(store);
  w.token = store.token;
  w.workspaceId = store.workspaceId;
  await w.api("commands", { commandId: "cmd-board", generation: 1, expected: {}, action: { type: "board.create", id: B, title: "属性测试画板" } });
  await w.refresh();
  w.writable = true;
  assert.equal(w.openBoard(B), true);
  return { port, store, w };
}

const boardRev = (store) => store.snapshot().boards.find((b) => b.id === B)?.revision ?? -1;
const activeCards = (store) => store.snapshot().placements.filter((p) => p.boardId === B && !p.frame && !p.subBoardId);

let seq = 0;
function cardsCreateAction(k) {
  const items = [];
  for (let i = 0; i < k; i++) {
    const n = ++seq;
    const sid = `src-batch-${n}`;
    items.push({
      id: sid,
      kind: "note",
      title: `AI 要点 ${n}`,
      text: `摘录 ${n}`,
      placement: { id: `plc-batch-${n}`, boardId: B, sourceId: sid, x: 400 + i * 10, y: 100 + i * 230, w: 320, h: 200 },
    });
  }
  return { type: "cards.create", boardId: B, items };
}

const op = g.frequency([
  [3, g.tuple(g.constant("note"), g.int(-800, 800), g.int(-800, 800))],
  [3, g.tuple(g.constant("batch"), g.int(1, 3))],
  [2, g.tuple(g.constant("move"), g.nat(6), g.int(-300, 300))],
  [3, g.tuple(g.constant("delete"), g.nat(6))],
  [1, g.tuple(g.constant("stash"), g.nat(6))],
  [3, g.tuple(g.constant("undo"))],
  [2, g.tuple(g.constant("redo"))],
  [2, g.tuple(g.constant("restore"), g.nat(3))],
  [1, g.tuple(g.constant("empty"), g.bool())],
]);

async function assertVaultInvariants(port, store, w, label) {
  const snap = store.snapshot();
  const active = snap.placements.filter((p) => p.boardId === B);
  const activeIds = new Set(active.map((p) => p.id));
  const trash = await store.listTrash();
  for (const t of trash) assert.ok(!activeIds.has(t.placement.id), `${label}: placement ${t.placement.id} is both on canvas and in Trash`);
  const trashIds = trash.map((t) => t.placement.id);
  assert.equal(new Set(trashIds).size, trashIds.length, `${label}: duplicate Trash entries ${trashIds}`);
  // Vault folder sync: notes of live cards never sit in 回收站/, notes of trash-only sources do.
  const liveSources = new Set(active.filter((p) => !p.frame && !p.subBoardId).map((p) => p.sourceId));
  for (const sid of liveSources) {
    const path = store.getSourceNotePath(sid);
    if (path) assert.ok(!path.startsWith(TRASH_DIR + "/"), `${label}: live source ${sid} note is in Trash folder: ${path}`);
  }
  for (const t of trash) {
    const sid = t.placement.sourceId;
    if (!sid || liveSources.has(sid) || !snap.sources.some((s) => s.id === sid)) continue;
    const path = store.getSourceNotePath(sid);
    if (path) assert.ok(path.startsWith(TRASH_DIR + "/"), `${label}: trashed-only source ${sid} note must live in 回收站/, got ${path}`);
  }
  for (const [sid, path] of Object.entries(store.getAllSourceNotePaths())) {
    assert.ok(await port.exists(path), `${label}: note for ${sid} missing on disk: ${path}`);
  }
  // project() must survive any combination of purged sources/versions (model:projectNullGuard).
  const cards = m.domain.project(snap, B);
  assert.ok(Array.isArray(cards));
  assert.equal(w.canNavigate(), true, `${label}: workspace navigation locked`);
}

test("[4850747 workspace:cardsCreateExpected + 9bfe465 + 710a71f(trash) + model:projectNullGuard] random command sequences keep board revisions monotonic, cards.create valid at any revision, and Trash <-> 回收站/ in sync", async () => {
  await check("workspace command sequences", g.array(op, { min: 1, max: 14 }), async (ops) => {
    const { port, store, w } = await freshWorkspace();
    let lastRev = boardRev(store);
    const log = [];
    for (const [kind, a, b] of ops) {
      const before = boardRev(store);
      const cards = activeCards(store);
      const pick = (i) => (cards.length ? cards[i % cards.length] : undefined);
      log.push(kind);
      const label = `${log.join(">")}`;
      if (kind === "note") {
        const ok = await w.createCard("note", a, b, `T${++seq}`, "正文");
        assert.equal(ok, true, `${label}: createCard must commit (${w.error})`);
        assert.ok(boardRev(store) > before, `${label}: committed note must advance board revision`);
      } else if (kind === "batch") {
        const res = await w.run(cardsCreateAction(a), undefined, true);
        assert.equal(res?.status, "committed", `${label}: cards.create at board revision ${before} -> ${res?.status} ${res?.error ?? w.error}`);
        assert.equal(w.error, "", `${label}: cards.create left an error`);
        assert.ok(boardRev(store) > before, `${label}: cards.create must advance board revision`);
      } else if (kind === "move") {
        const p = pick(a);
        if (p) await w.patch([{ ...p, x: p.x + b, y: p.y - b }]);
      } else if (kind === "delete" || kind === "stash") {
        const p = pick(a);
        if (p) await w.remove([p.id], [], { trashReason: kind });
      } else if (kind === "undo") {
        await w.undo(false);
      } else if (kind === "redo") {
        await w.undo(true);
      } else if (kind === "restore") {
        const list = await w.api("trash");
        const item = list[a % Math.max(1, list.length)];
        if (item) await w.api("trash/restore", { trashId: item.trashId, fallbackBoardId: B });
      } else if (kind === "empty") {
        await w.api("trash/empty", { trashOrphanNotes: a });
      }
      await w.refresh();
      const rev = boardRev(store);
      assert.ok(rev >= lastRev, `${label}: board revision went backwards ${lastRev} -> ${rev}`);
      lastRev = rev;
      assert.equal(w.state.boards.find((x) => x.id === B)?.revision, rev, `${label}: workspace view of board revision is stale`);
      await assertVaultInvariants(port, store, w, label);
    }
  }, { runs: 40, shrinkMs: 20000 });
});

test("[4850747 workspace:cardsCreateExpected] Workspace.expected() declares the live board revision for every cards.create/layout/sub-board action", async () => {
  const arb = g.tuple(g.array(g.tuple(g.int(0, 3), g.int(0, 10_000)), { min: 1, max: 4 }), g.int(0, 3), g.elements(["cards.create", "layout.patch", "subboard.create", "board.update", "board.rename"]));
  const { w } = await freshWorkspace();
  await check("expected() board revisions", arb, ([boards, target, type]) => {
    const list = boards.map(([i, rev]) => ({ id: `b${i}`, title: "x", revision: rev }));
    const uniq = [...new Map(list.map((b) => [b.id, b])).values()];
    w.state = { ...w.state, boards: uniq };
    const id = `b${target}`;
    const action =
      type === "cards.create" ? cardsCreateAction(1)
      : type === "layout.patch" ? { type, boardId: id, placements: [] }
      : type === "subboard.create" ? { type, boardId: id }
      : { type, id };
    if (type === "cards.create") action.boardId = id;
    const e = w.expected(action);
    const rev = uniq.find((b) => b.id === id)?.revision ?? 0;
    assert.equal(e[`board:${id}`], rev, `${type} must declare board:${id}=${rev}, got ${JSON.stringify(e)}`);
  }, { runs: 400 });
});

// ---------------------------------------------------------------------------
// project() null guard (model:projectNullGuard) on arbitrary dangling snapshots
// ---------------------------------------------------------------------------
test("[model:projectNullGuard + 9bfe465] project() never throws on purged .trash sources/versions and only projects resolvable cards", async () => {
  const arb = g.tuple(
    g.array(g.tuple(g.nat(5), g.nat(5), g.bool(), g.option(g.nat(5))), { max: 10 }),
    g.array(g.tuple(g.nat(5), g.nat(5)), { max: 6 }),
    g.array(g.nat(5), { max: 6 }),
  );
  await check("project null guard", arb, ([placements, sources, versions]) => {
    const snap = {
      boards: [{ id: B, title: "B", revision: 1 }],
      // Entity ids are unique per table in a valid snapshot.
      sources: [...new Map(sources.map(([s, v]) => [`s${s}`, { id: `s${s}`, kind: "note", revision: 1, versionId: `v${v}` }])).values()],
      versions: [...new Set(versions)].map((v) => ({ id: `v${v}`, sourceId: `s${v}`, title: `t${v}`, text: "" })),
      placements: placements.map(([i, s, sub, pinned], k) => ({
        id: `p${k}`, boardId: B, sourceId: sub ? "" : `s${s}`, ...(sub ? { subBoardId: `sb${s}` } : {}),
        ...(pinned !== undefined && !sub ? { versionId: `v${pinned}` } : {}), x: i, y: i, w: 100, h: 100,
      })),
      relations: [],
      views: [],
    };
    const cards = m.domain.project(snap, B);
    for (const c of cards) {
      if (c.kind === "subboard") continue;
      const s = snap.sources.find((x) => x.id === c.sourceId);
      assert.ok(s, `card ${c.id} projected without source`);
      assert.ok(snap.versions.some((v) => v.id === (c.versionId ?? s.versionId)), `card ${c.id} projected without version`);
    }
    const expectedCount = snap.placements.filter((p) => {
      if (p.subBoardId) return true;
      const s = snap.sources.find((x) => x.id === p.sourceId);
      return s && snap.versions.some((v) => v.id === (p.versionId ?? s.versionId));
    }).length;
    assert.equal(cards.length, expectedCount);
  }, { runs: 500 });
});

// ---------------------------------------------------------------------------
// Sub-board hierarchy & deletion lifecycle (domain:subboards / domain:subboardLifecycle / workspace:boardDeleteLifecycle)
// ---------------------------------------------------------------------------
const boardForest = g.array(g.tuple(g.int(-1, 7), g.elements(["", "子画板", "  "])), { min: 1, max: 8 }).map((spec) =>
  spec.map(([parent, title], i) => ({ id: `b${i}`, title, revision: i, ...(parent >= 0 ? { parentBoardId: `b${parent}` } : {}) })),
);

test("[domain:subboards + domain:subboardLifecycle] tree helpers stay total, cycle-safe and consistent on arbitrary (even cyclic/dangling) parent graphs", async () => {
  const arb = boardForest.chain((boards) => g.tuple(
    g.constant(boards),
    g.array(g.tuple(g.int(0, boards.length - 1), g.int(0, boards.length - 1), g.bool()), { max: 8 }),
    g.array(g.int(0, boards.length - 1), { max: 3 }),
    g.int(0, boards.length - 1),
  ));
  await check("subboard tree helpers", arb, ([boards, pls, trashedSubs, root]) => {
    const placements = pls.map(([on, sub, portal], k) => ({
      id: `pl${k}`, boardId: `b${on}`, sourceId: portal ? "" : `s${k}`, ...(portal ? { subBoardId: `b${sub}` } : {}), x: 0, y: 0, w: 10, h: 10,
    }));
    const items = m.domain.buildBoardTreeItems(boards, placements);
    assert.deepEqual(items.map((it) => it.board.id).sort(), boards.map((b) => b.id).sort(), "every board appears exactly once");
    const pos = new Map(items.map((it, i) => [it.board.id, i]));
    for (const it of items) {
      const parent = it.board.parentBoardId;
      if (it.depth > 0) {
        assert.ok(parent && pos.get(parent) < pos.get(it.board.id), "pre-order: parent precedes child");
        assert.equal(it.depth, items[pos.get(parent)].depth + 1);
      }
    }
    for (const b of boards) {
      const chain = m.domain.getBoardAncestors(boards, b.id);
      assert.equal(chain.at(-1).id, b.id);
      assert.equal(new Set(chain.map((x) => x.id)).size, chain.length, "ancestor chain has no repeats");
      assert.equal(m.domain.getBoardDepth(boards, b.id), chain.length - 1);
    }
    const desc = m.domain.getDescendantBoardIds(boards, `b${root}`);
    assert.equal(desc[0], `b${root}`);
    assert.equal(new Set(desc).size, desc.length);
    for (const id of desc.slice(1)) assert.ok(desc.includes(boards.find((b) => b.id === id).parentBoardId));
    const snapshot = { boards, sources: [], versions: [], placements, relations: [], views: [] };
    const trashed = trashedSubs.map((i, k) => ({ boardId: `b0`, placement: { id: `t${k}`, boardId: "b0", sourceId: "", subBoardId: `b${i}` } }));
    const summary = m.domain.summarizeSubBoardSubtree(snapshot, `b${root}`, trashed);
    assert.deepEqual([...summary.sharedSourceIds, ...summary.exclusiveSourceIds].sort(), [...summary.sourceIds].sort());
    assert.equal(summary.sharedSourceIds.filter((s) => summary.exclusiveSourceIds.includes(s)).length, 0);
    assert.equal(summary.childBoardCount, desc.length - 1);
    const visible = m.domain.visibleBoardTreeItems(boards, placements, trashed);
    const visibleIds = new Set(visible.map((it) => it.board.id));
    for (const it of visible) {
      const p = it.board.parentBoardId;
      if (p && boards.some((b) => b.id === p) && !visibleIds.has(p)) assert.fail(`visible child ${it.board.id} under hidden parent ${p}`);
    }
    // workspace:boardDeleteLifecycle fallback never lands on the deleted subtree.
    const survivors = boards.filter((b) => !desc.includes(b.id));
    const prevParents = new Map(boards.map((b) => [b.id, b.parentBoardId]));
    const fb = m.domain.resolveFallbackBoardId(survivors, `b${root}`, prevParents);
    if (survivors.length) assert.ok(survivors.some((b) => b.id === fb), `fallback ${fb} must survive`);
    else assert.equal(fb, "");
  }, { runs: 500 });
});

// ---------------------------------------------------------------------------
// Backup / restore (fb9f01f)
// ---------------------------------------------------------------------------
const segment = g.frequency([
  [6, g.string({ alphabet: "abcXYZ019_-中文 ", min: 1, max: 8 })],
  [1, g.elements(["..", ".", "", "CON", "nul.txt", "LPT1", "a.", "a ", "a:b", "a*b", "a?b", "a|b", "<x>", "\u0001", ".obsidian", "plugins", "youjula-workbench"])],
]);
const relPath = g.tuple(g.array(segment, { min: 1, max: 5 }), g.elements(["", "/", "\\", "C:/", "//", "~/"]), g.elements(["", "/", "\\"])).map(
  ([segs, prefix, sep]) => prefix + segs.join(sep || "/"),
);

function oracleSafeRelPath(raw) {
  if (!raw || raw.includes("\\") || raw.startsWith("/") || raw.endsWith("/") || raw.includes("//") || /[\u0000-\u001f]/.test(raw) || /^[A-Za-z]:/.test(raw)) return false;
  for (const seg of raw.split("/")) {
    if (!seg || seg === "." || seg === "..") return false;
    if (/[<>:"|?*]/.test(seg) || seg.endsWith(".") || seg.endsWith(" ")) return false;
    if (/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(seg)) return false;
  }
  if (raw.split("/")[0].toLowerCase() === ".obsidian") return false;
  return true;
}

test("[fb9f01f] assertSafeVaultRelPath never admits traversal, absolute, drive, reserved, or hidden-root paths, and admitted paths stay inside the vault", async () => {
  await check("safe vault rel path", relPath, (raw) => {
    let ok = true;
    try {
      m.vault.assertSafeVaultRelPath(raw, { configDir: ".obsidian", pluginId: "youjula-workbench", allowPluginData: false });
    } catch {
      ok = false;
    }
    assert.equal(ok, oracleSafeRelPath(raw), `assertSafeVaultRelPath(${JSON.stringify(raw)})`);
    if (ok) {
      const resolved = posix.resolve("/vault", raw);
      assert.ok(resolved.startsWith("/vault/"), `${raw} escapes the vault: ${resolved}`);
    }
  }, { runs: 1500 });
});

function makeSecretJson() {
  const sensitiveKey = g.elements(["token", "apiKey", "api_key", "API-KEY", "password", "passwd", "secret", "clientSecret", "cookie", "credential", "oauthToken", "authorization", "auth", "x_auth", "authHeader", "hermesGatewayToken", "openaiApiKey"]);
  const plainKey = g.elements(["name", "title", "notesRootDir", "theme", "count", "enabled", "hermesCliPath"]);
  const secret = g.string({ alphabet: "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789_-", min: 12, max: 24 }).map((s) => `SECRET${s}`);
  const leafValue = g.oneOf(g.int(-5, 5), g.bool(), g.string({ max: 6 }));
  const node = (depth) =>
    g.array(
      g.frequency([
        [2, g.tuple(g.constant("secretString"), sensitiveKey, secret)],
        [2, g.tuple(g.constant("plain"), plainKey, leafValue)],
        ...(depth > 0 ? [[2, g.tuple(g.constant("nest"), plainKey, g.lazy(() => node(depth - 1)))]] : []),
        ...(depth > 0 ? [[1, g.tuple(g.constant("nestArray"), plainKey, g.lazy(() => node(depth - 1)))]] : []),
      ]),
      { max: 5 },
    );
  return node(3);
}

function buildJson(entries, secrets) {
  const obj = {};
  for (const [kind, key, val] of entries) {
    if (kind === "secretString") {
      secrets.push(val);
      obj[key] = val;
    } else if (kind === "plain") obj[key] = val;
    else if (kind === "nest") obj[key] = buildJson(val, secrets);
    else obj[key] = [buildJson(val, secrets)];
  }
  return obj;
}

test("[fb9f01f + e41d9aa] data.json backup sanitizer never leaks a string secret stored under a credential-named key at any depth", async () => {
  await check("sanitize string secrets", makeSecretJson(), (entries) => {
    const secrets = [];
    const obj = { ai: { hermesGatewayToken: "SECRETgatewaytoken0001", openaiApiKey: "SECRETopenai00000002", hermesGatewayUrl: "http://u:p@127.0.0.1:8642/v1?k=SECRETquery0003#SECRETfrag0004" }, ...buildJson(entries, secrets) };
    secrets.push("SECRETgatewaytoken0001", "SECRETopenai00000002", "SECRETquery0003", "SECRETfrag0004");
    const { sanitizedText } = m.vault.sanitizeDataJsonForBackup(JSON.stringify(obj));
    for (const s of secrets) assert.ok(!sanitizedText.includes(s), `secret ${s} leaked:\n${sanitizedText}`);
    JSON.parse(sanitizedText);
  }, { runs: 400 });
});

test("[fb9f01f + e41d9aa] data.json backup sanitizer never leaks string leaves nested inside credential-named containers (arrays/objects)", async () => {
  const secret = g.string({ alphabet: "ABCDEFGHJKLMNPQRSTUVWXYZ23456789", min: 12, max: 20 }).map((s) => `SECRET${s}`);
  const container = g.tuple(
    g.elements(["tokens", "apiKeys", "secrets", "auth", "credentials", "cookies", "passwords", "authorization"]),
    g.elements(["array", "object"]),
    g.elements(["value", "user", "pass", "key", "bearer"]),
    secret,
  );
  await check("sanitize credential containers", container, ([key, shape, inner, s]) => {
    const value = shape === "array" ? [s] : { [inner]: s };
    const { sanitizedText } = m.vault.sanitizeDataJsonForBackup(JSON.stringify({ [key]: value }));
    assert.ok(!sanitizedText.includes(s), `secret under credential-named key "${key}" (${shape}) leaked:\n${sanitizedText}`);
  }, { runs: 200 });
});

const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

async function seedVault(notes) {
  const port = createMemoryVaultPort();
  const store = new m.vault.VaultStore(port, {
    statePath: ".obsidian/plugins/youjula-workbench/state.json",
    notesRootDir: NOTES,
    attachmentsDir: "Youjula Workbench/attachments",
  });
  await store.ensureLoaded();
  await store.execute({ commandId: "c-board", generation: 1, expected: {}, action: { type: "board.create", id: B, title: "备份属性" } });
  if (notes.length) {
    await store.execute({
      commandId: "c-cards", generation: 1, expected: { [`board:${B}`]: 1 },
      action: {
        type: "cards.create", boardId: B,
        items: notes.map((text, i) => ({ id: `s${i}`, kind: "note", title: `笔记${i}`, text, placement: { id: `p${i}`, boardId: B, sourceId: `s${i}`, x: i * 10, y: 0, w: 300, h: 200 } })),
      },
    });
  }
  await store.putAttachment(new Uint8Array(Buffer.concat([PNG_1X1, Buffer.from(notes.join("|"))])), "a.png");
  await store.flushPendingSave();
  return port;
}

test("[fb9f01f] backup export -> tamper -> verify/restore: every byte/path/hash tamper is rejected and restore writes nothing", async () => {
  const tamper = g.frequency([
    [3, g.tuple(g.constant("flip"), g.nat(10_000), g.int(1, 255))],
    [1, g.tuple(g.constant("truncate"), g.nat(10_000), g.constant(0))],
    [1, g.tuple(g.constant("append"), g.nat(10_000), g.int(0, 255))],
    [1, g.tuple(g.constant("delete"), g.nat(10_000), g.constant(0))],
    [1, g.tuple(g.constant("swap"), g.nat(10_000), g.nat(10_000))],
    [2, g.tuple(g.constant("manifestPath"), g.nat(10_000), g.elements(["../escape.md", "/abs.md", "C:/x.md", "a/../../b.md", ".obsidian/app.json", "a\\b.md", "CON.md", "dup"]))],
    [1, g.tuple(g.constant("manifestHash"), g.nat(10_000), g.constant(0))],
  ]);
  const arb = g.tuple(g.array(g.unicodeString({ min: 1, max: 30 }), { min: 0, max: 4 }), tamper);
  await check("backup tamper detection", arb, async ([notes, [kind, idx, extra]]) => {
    const vault = await seedVault(notes);
    const backup = createMemoryVaultPort();
    const exported = await m.vault.exportWorkbenchBackup(vault, backup);
    assert.ok(exported.fileCount >= 2);
    await m.vault.verifyWorkbenchBackup(backup);
    const manifestKey = "backup-manifest.json";
    const manifest = JSON.parse(new TextDecoder().decode(backup.files.get(manifestKey)));
    const entries = manifest.entries;
    const entry = entries[idx % entries.length];
    const fileKey = `files/${entry.path}`;
    assert.ok(backup.files.has(fileKey), `exported file ${fileKey} missing`);
    const bytes = backup.files.get(fileKey);
    if (kind === "flip") {
      const copy = new Uint8Array(bytes);
      if (!copy.length) return;
      copy[idx % copy.length] ^= extra;
      backup.files.set(fileKey, copy);
    } else if (kind === "truncate") {
      if (!bytes.length) return;
      backup.files.set(fileKey, bytes.slice(0, idx % bytes.length));
    } else if (kind === "append") {
      backup.files.set(fileKey, new Uint8Array([...bytes, extra]));
    } else if (kind === "delete") {
      backup.files.delete(fileKey);
    } else if (kind === "swap") {
      const other = entries[extra % entries.length];
      const otherKey = `files/${other.path}`;
      const ob = backup.files.get(otherKey);
      if (createHash("sha256").update(ob).digest("hex") === entry.sha256) return;
      backup.files.set(fileKey, ob);
      backup.files.set(otherKey, bytes);
    } else if (kind === "manifestPath") {
      entry.path = extra === "dup" ? (entries.find((e) => e !== entry)?.path ?? entry.path).toUpperCase() : extra;
      if (extra === "dup" && entries.length < 2) return;
      backup.files.set(manifestKey, new TextEncoder().encode(JSON.stringify(manifest)));
    } else if (kind === "manifestHash") {
      entry.sha256 = createHash("sha256").update("tampered").digest("hex");
      backup.files.set(manifestKey, new TextEncoder().encode(JSON.stringify(manifest)));
    }
    await assert.rejects(m.vault.verifyWorkbenchBackup(backup), `verify must reject ${kind} on ${entry.path}`);
    const target = createMemoryVaultPort();
    await assert.rejects(m.vault.restoreWorkbenchBackup(backup, target), `restore must reject ${kind} on ${entry.path}`);
    assert.equal(target.files.size, 0, `restore wrote ${[...target.files.keys()]} despite tamper`);
  }, { runs: 60, shrinkMs: 20000 });
});

test("[fb9f01f] untampered backup round-trips: restore reproduces every exported file byte-for-byte", async () => {
  await check("backup round trip", g.array(g.unicodeString({ min: 1, max: 40 }), { max: 4 }), async (notes) => {
    const vault = await seedVault(notes);
    const backup = createMemoryVaultPort();
    const exported = await m.vault.exportWorkbenchBackup(vault, backup);
    const target = createMemoryVaultPort();
    await m.vault.restoreWorkbenchBackup(backup, target);
    for (const e of exported.manifest.entries) {
      const got = target.files.get(e.path);
      assert.ok(got, `restored ${e.path} missing`);
      assert.equal(createHash("sha256").update(got).digest("hex"), e.sha256, e.path);
    }
  }, { runs: 25, shrinkMs: 15000 });
});
