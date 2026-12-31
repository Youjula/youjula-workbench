// Differential tests for the perf-100x hot-path rewrites: every optimized function is checked
// against an inline copy of its v1.0.0 reference logic on seeded random inputs.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as esbuild from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
let tempDir;
let M;

before(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "yj-perf-eq-"));
  const outfile = join(tempDir, "perf-eq.mjs");
  const src = (p) => JSON.stringify(resolve(root, p));
  await esbuild.build({
    stdin: {
      contents: `
        export { project, applyColumnReflow, fitFrame, frameTarget, canonical, computeSubBoardStats } from ${src("src/core/domain.ts")};
        export { escapeHtml, markdownToRichHtml } from ${src("src/core/shared/domain/noteRichText.ts")};
        export { escapeConsoleHtml } from ${src("src/modules/console/ai-sse.ts")};
        export { isPrivateIp, isIpLiteral } from ${src("src/modules/link-preview/ssrf.ts")};
        export { createTableIndexer, cloneClean } from ${src("src/modules/vault/vault-types.ts")};
        export { pruneUnreferencedVersions } from ${src("src/modules/vault/board-migration.ts")};
      `,
      resolveDir: root,
      loader: "ts",
    },
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    logLevel: "error",
    outfile,
  });
  M = await import(pathToFileURL(outfile).href);
});

after(async () => {
  if (tempDir) await rm(tempDir, { recursive: true, force: true });
});

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = (r, arr) => arr[Math.floor(r() * arr.length)];
// Mixed-case / punctuation ids exercise localeCompare ordering (differs from code-unit order).
const ID_PARTS = ["a", "A", "b", "B", "col", "Col", "c-1", "c_1", "z", "Z9", "é", "e", "10", "9"];
const randomId = (r, i) => `${pick(r, ID_PARTS)}${pick(r, ID_PARTS)}-${i}`;

function randomBoard(r, n) {
  const placements = [];
  const boards = ["b1", "b2"];
  for (let i = 0; i < n; i++) {
    const boardId = pick(r, boards);
    const isFrame = r() < 0.2;
    const p = {
      id: randomId(r, i),
      boardId,
      sourceId: isFrame ? "" : `s${i}`,
      x: Math.round(r() * 2000),
      y: Math.round(r() * 2000),
      w: 100 + Math.round(r() * 400),
      h: 80 + Math.round(r() * 400),
    };
    if (isFrame) p.frame = { schemaVersion: 1, title: `F${i}`, ...(r() < 0.6 ? { layout: "column" } : {}) };
    placements.push(p);
  }
  const frames = placements.filter((p) => p.frame);
  for (const p of placements) {
    if (!p.frame && frames.length && r() < 0.6) {
      const f = pick(r, frames);
      if (f.boardId === p.boardId) p.frameId = f.id;
    }
    if (r() < 0.05) p.y = placements[0].y; // equal-y ties -> id tiebreak in column sort
  }
  return placements;
}

// ---- v1.0.0 reference implementations -------------------------------------
function refComputeColumnStackLayout(column, members) {
  const innerW = Math.max(220, Math.round(column.w - 14 * 2));
  const innerX = Math.round(column.x + 14);
  const ordered = [...members].sort((a, b) => a.y - b.y || a.id.localeCompare(b.id));
  if (!ordered.length) return { column: { ...column, h: 220 }, members: [] };
  let curY = Math.round(column.y + 56);
  const nextMembers = ordered.map((m) => {
    const next = { ...m, frameId: column.id, x: innerX, y: curY, w: innerW };
    curY += Math.round(m.h) + 8;
    return next;
  });
  const totalH = Math.max(220, curY - 8 + 16 - Math.round(column.y));
  return { column: { ...column, h: totalH }, members: nextMembers };
}
function refApplyColumnReflow(boardPlacements, patchedPlacements, removedIds) {
  const beforeMap = new Map(boardPlacements.map((p) => [p.id, p]));
  const afterMap = new Map(boardPlacements.map((p) => [p.id, p]));
  const deltaMap = new Map();
  for (const id of removedIds ?? []) afterMap.delete(id);
  for (const p of patchedPlacements) {
    if (removedIds?.has(p.id)) continue;
    afterMap.set(p.id, p);
    deltaMap.set(p.id, p);
  }
  const affected = new Set();
  for (const p of patchedPlacements) {
    if (removedIds?.has(p.id)) continue;
    if (p.frame?.layout === "column") affected.add(p.id);
    const prevParent = beforeMap.get(p.id)?.frameId;
    if (prevParent) affected.add(prevParent);
    if (p.frameId) affected.add(p.frameId);
  }
  for (const id of removedIds ?? []) {
    const prevParent = beforeMap.get(id)?.frameId;
    if (prevParent) affected.add(prevParent);
  }
  for (const colId of affected) {
    const col = afterMap.get(colId);
    if (!col || col.frame?.layout !== "column") continue;
    const members = [...afterMap.values()].filter((p) => !p.frame && p.frameId === colId);
    const { column: nextCol, members: nextMembers } = refComputeColumnStackLayout(col, members);
    afterMap.set(nextCol.id, nextCol);
    deltaMap.set(nextCol.id, nextCol);
    for (const m of nextMembers) {
      afterMap.set(m.id, m);
      deltaMap.set(m.id, m);
    }
  }
  return [...deltaMap.values()];
}
function refFrameTarget(placement, frames) {
  const cx = placement.x + placement.w / 2;
  const cy = placement.y + placement.h / 2;
  return frames
    .filter((f) => f.frame && f.boardId === placement.boardId)
    .sort((a, b) => b.id.localeCompare(a.id))
    .find((f) => f.boardId === placement.boardId && cx >= f.x && cx <= f.x + f.w && cy >= f.y + 48 && cy <= f.y + f.h);
}
function refFitFrame(frame, placements) {
  const members = placements.filter((p) => p.frameId === frame.id && p.boardId === frame.boardId);
  if (frame.frame?.layout === "column") return refComputeColumnStackLayout(frame, members).column;
  if (!members.length) return { ...frame, w: 320, h: 240 };
  const x = Math.min(...members.map((p) => p.x)) - 24;
  const y = Math.min(...members.map((p) => p.y)) - 64;
  return {
    ...frame,
    x,
    y,
    w: Math.max(240, Math.max(...members.map((p) => p.x + p.w)) - x + 24),
    h: Math.max(160, Math.max(...members.map((p) => p.y + p.h)) - y + 24),
  };
}
function refCanonical(value) {
  if (Array.isArray(value)) return "[" + value.map(refCanonical).join(",") + "]";
  if (value && typeof value === "object")
    return (
      "{" +
      Object.entries(value)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => JSON.stringify(k) + ":" + refCanonical(v))
        .join(",") +
      "}"
    );
  return JSON.stringify(value);
}
const refEscape = (raw) =>
  raw.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");

// ---- tests ------------------------------------------------------------------
test("applyColumnReflow / fitFrame / frameTarget match v1.0.0 reference on random boards", () => {
  const r = rng(101);
  for (let round = 0; round < 120; round++) {
    const board = randomBoard(r, 10 + Math.floor(r() * 120)).filter((p) => p.boardId === "b1");
    const members = board.filter((p) => !p.frame);
    const patched = members.filter(() => r() < 0.3).map((p) => ({ ...p, h: p.h + Math.round(r() * 50) }));
    const removed = r() < 0.5 ? new Set(members.filter(() => r() < 0.2).map((p) => p.id)) : undefined;
    assert.deepEqual(M.applyColumnReflow(board, patched, removed), refApplyColumnReflow(board, patched, removed));
    for (const f of board.filter((p) => p.frame)) assert.deepEqual(M.fitFrame(f, board), refFitFrame(f, board));
    for (const p of board) assert.equal(M.frameTarget(p, board), refFrameTarget(p, board));
  }
});

test("frameTarget keeps stable-sort tie order for localeCompare-equal ids", () => {
  // Canonically equivalent strings compare equal under localeCompare; the earliest frame wins.
  const mk = (id, x) => ({ id, boardId: "b", sourceId: "", frame: { schemaVersion: 1, title: id }, x, y: 0, w: 1000, h: 1000 });
  const frames = [mk("é", 0), mk("é", 1), mk("a", 2)];
  const card = { id: "c", boardId: "b", sourceId: "s", x: 100, y: 200, w: 100, h: 100 };
  assert.equal("é".localeCompare("é"), 0);
  assert.equal(M.frameTarget(card, frames), refFrameTarget(card, frames));
  assert.equal(M.frameTarget(card, [...frames].reverse()), refFrameTarget(card, [...frames].reverse()));
});

test("project() batches sub-board stats identically to computeSubBoardStats", () => {
  const r = rng(202);
  for (let round = 0; round < 40; round++) {
    const boards = [{ id: "root", title: "R", revision: 2 }];
    const placements = [];
    const sources = [];
    const versions = [];
    for (let i = 0; i < 12; i++) boards.push({ id: `sb${i}`, title: `S${i}`, revision: i, parentBoardId: "root", ...(r() < 0.5 ? { icon: "film", coverPreset: "mist" } : {}) });
    if (r() < 0.5) boards.push({ id: "sb0", title: "dup-last-wins", revision: 99 });
    for (let i = 0; i < 150; i++) {
      const boardId = pick(r, boards).id;
      const kind = r();
      if (kind < 0.15) placements.push({ id: `p${i}`, boardId, sourceId: "", subBoardId: r() < 0.9 ? pick(r, boards).id : "missing", x: 0, y: 0, w: 204, h: 128 });
      else if (kind < 0.25) placements.push({ id: `p${i}`, boardId, sourceId: "", frame: { schemaVersion: 1, title: "f" }, x: 0, y: 0, w: 300, h: 300 });
      else {
        const sid = `s${i}`;
        if (r() < 0.95) sources.push({ id: sid, kind: "note", revision: 1, versionId: `v${i}` });
        if (r() < 0.95) versions.push({ id: `v${i}`, sourceId: sid, title: `t${i}`, text: "x" });
        placements.push({ id: `p${i}`, boardId, sourceId: sid, ...(r() < 0.1 ? { versionId: `v${i}` } : {}), x: i, y: i, w: 200, h: 100 });
      }
    }
    const snapshot = { boards, sources, versions, placements, relations: [], views: [] };
    for (const b of ["root", "sb0", "sb3"]) {
      const cards = M.project(snapshot, b);
      for (const c of cards.filter((c) => c.kind === "subboard")) {
        assert.deepEqual(c.subBoardStats, M.computeSubBoardStats(snapshot, c.subBoardId));
      }
      const refCount = placements.filter((p) => p.boardId === b && (p.frame || p.subBoardId || (sources.some((s) => s.id === p.sourceId) && versions.some((v) => v.id === (p.versionId ?? sources.findLast((s) => s.id === p.sourceId)?.versionId))))).length;
      assert.equal(cards.length, refCount);
    }
  }
});

test("canonical() is byte-identical to the v1.0.0 localeCompare serializer", () => {
  const r = rng(303);
  const keys = ["a", "B", "b", "A", "a_b", "aB", "ab", "a-b", "é", "e", "Z", "z", "10", "9", "__proto__x", "x y", "é", "é"];
  const gen = (depth) => {
    const t = r();
    if (depth > 3 || t < 0.3) return pick(r, [1, -0, 2.5, "s", "q\"uote", null, true, undefined, NaN, Infinity]);
    if (t < 0.5) return Array.from({ length: Math.floor(r() * 4) }, () => gen(depth + 1));
    const o = {};
    for (let i = 0; i < 1 + Math.floor(r() * 6); i++) o[pick(r, keys)] = gen(depth + 1);
    return o;
  };
  for (let i = 0; i < 3000; i++) {
    const v = gen(0);
    assert.equal(M.canonical(v), refCanonical(v));
  }
});

test("escapeHtml / escapeConsoleHtml match chained replaceAll output", () => {
  const r = rng(404);
  const alphabet = ["&", "<", ">", '"', "'", "a", " ", "&amp;", "中", "\n"];
  for (let i = 0; i < 2000; i++) {
    const s = Array.from({ length: Math.floor(r() * 20) }, () => pick(r, alphabet)).join("");
    assert.equal(M.escapeHtml(s), refEscape(s));
    assert.equal(M.escapeConsoleHtml(s), refEscape(s));
  }
});

test("markdownToRichHtml stays fast on repeated adversarial notes (no V8 toLowerCase cliff)", () => {
  const patho = "[a](".repeat(5000) + '<span style="color:red">'.repeat(3000) + "**x ".repeat(5000) + "==y ".repeat(5000) + "~~".repeat(2000);
  const first = M.markdownToRichHtml(patho);
  const t0 = performance.now();
  for (let i = 0; i < 6; i++) assert.equal(M.markdownToRichHtml(patho), first);
  assert.ok(performance.now() - t0 < 6000, "repeated adversarial parse regressed to multi-second runs");
});

test("isPrivateIp / isIpLiteral match the BigInt CIDR reference", () => {
  const r = rng(505);
  const hex = () => Math.floor(r() * 65536).toString(16);
  const ips = ["::", "::1", "::ffff:127.0.0.1", "::ffff:8.8.8.8", "64:ff9b::1.2.3.4", "fe80::1%eth0", "febf::1", "fec0::", "2001:db8::", "2002::1", "fc00::", "ff02::1", "100::", "2606:4700::1111", "1::2::3", "g::1", "198.18.0.1", "10.0.0.1", "01.2.3.4"];
  for (let i = 0; i < 20000; i++) {
    const t = r();
    if (t < 0.4) ips.push(Array.from({ length: 8 }, hex).join(":"));
    else if (t < 0.7) ips.push(`${pick(r, ["fc", "fd", "fe8", "feb", "fec", "ff", "20", "64:ff9b:", "2001:db8:", "100:"])}${hex().slice(0, 2)}::${hex()}`);
    else ips.push(`${Math.floor(r() * 256)}.${Math.floor(r() * 256)}.${Math.floor(r() * 256)}.${Math.floor(r() * 256)}`);
  }
  const v4 = (ip) => {
    const parts = ip.split(".");
    if (parts.length !== 4) return null;
    let value = 0;
    for (const part of parts) {
      if (!/^\d{1,3}$/.test(part) || (part.length > 1 && part.startsWith("0"))) return null;
      const n = Number(part);
      if (n > 255) return null;
      value = ((value << 8) | n) >>> 0;
    }
    return value;
  };
  const v6 = (ip) => {
    let addr = ip.toLowerCase();
    const lastColon = addr.lastIndexOf(":");
    if (lastColon >= 0 && addr.includes(".")) {
      const x = v4(addr.slice(lastColon + 1));
      if (x === null) return null;
      addr = addr.slice(0, lastColon + 1) + `${((x >>> 16) & 0xffff).toString(16)}:${(x & 0xffff).toString(16)}`;
    }
    const dbl = addr.split("::");
    if (dbl.length > 2) return null;
    let groups;
    if (dbl.length === 2) {
      const left = dbl[0] ? dbl[0].split(":") : [];
      const right = dbl[1] ? dbl[1].split(":") : [];
      const missing = 8 - (left.length + right.length);
      if (missing < 1) return null;
      groups = [...left, ...Array(missing).fill("0"), ...right];
    } else {
      groups = addr.split(":");
      if (groups.length !== 8) return null;
    }
    let out = 0n;
    for (const g of groups) {
      if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
      out = (out << 16n) | BigInt(Number.parseInt(g, 16));
    }
    return out;
  };
  const V4 = [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4]];
  const V6 = [["::", 96], ["::ffff:0:0:0", 96], ["64:ff9b::", 96], ["64:ff9b:1::", 48], ["100::", 64], ["2001::", 32], ["2001:db8::", 32], ["2002::", 16], ["fc00::", 7], ["fe80::", 10], ["fec0::", 10], ["ff00::", 8]];
  const in4 = (val, net, prefix) => {
    const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
    return (val & mask) === (v4(net) & mask);
  };
  const refPrivate = (ip) => {
    const clean = String(ip).split("%")[0].trim();
    const a = v4(clean);
    if (a !== null) return V4.some(([n, p]) => in4(a, n, p));
    const b = v6(clean);
    if (b !== null) {
      if (b >> 32n === 0xffffn) return V4.some(([n, p]) => in4(Number(b & 0xffffffffn) >>> 0, n, p));
      return V6.some(([n, p]) => b >> BigInt(128 - p) === v6(n) >> BigInt(128 - p));
    }
    return true;
  };
  for (const ip of ips) {
    assert.equal(M.isPrivateIp(ip), refPrivate(ip), ip);
    const clean = ip.split("%")[0];
    assert.equal(M.isIpLiteral(ip), v4(clean) !== null || v6(clean) !== null, ip);
  }
});

test("createTableIndexer matches findIndex under push/replace/splice sequences", () => {
  const r = rng(606);
  for (let round = 0; round < 60; round++) {
    const list = Array.from({ length: 50 + Math.floor(r() * 200) }, (_, i) => ({ id: `e${Math.floor(r() * 300)}`, i }));
    const idx = M.createTableIndexer();
    for (let op = 0; op < 400; op++) {
      const id = `e${Math.floor(r() * 320)}`;
      const at = idx.indexOf("placements", list, id);
      assert.equal(at, list.findIndex((x) => x.id === id));
      const t = r();
      if (t < 0.3 && at < 0) {
        list.push({ id, i: -1 });
        idx.pushed("placements", list, id);
      } else if (t < 0.4 && at >= 0) {
        list.splice(at, 1);
        idx.spliced("placements");
      } else if (at >= 0) {
        list[at] = { id, i: op };
      }
    }
  }
});

test("pruneUnreferencedVersions fast exit preserves the full-scan result", () => {
  const r = rng(707);
  for (let round = 0; round < 200; round++) {
    const sources = Array.from({ length: 20 }, (_, i) => ({ id: `s${i}`, kind: "note", revision: 1, versionId: `v${i}` }));
    const versions = sources.map((s) => ({ id: s.versionId, sourceId: s.id, title: "t", text: "" }));
    if (r() < 0.5) versions.push({ id: "orphan", sourceId: "s0", title: "o", text: "" });
    if (r() < 0.3) versions.push({ id: "pinned", sourceId: "s1", title: "p", text: "" });
    if (r() < 0.2) versions.push(null);
    const data = {
      snapshot: { boards: [], sources, versions: [...versions], placements: r() < 0.5 ? [{ id: "p", boardId: "b", sourceId: "s1", versionId: "pinned", x: 0, y: 0, w: 100, h: 100 }] : [], relations: [], views: [] },
      trashedPlacements: [],
      ledger: r() < 0.5 ? { c: { changes: [{ table: "versions", id: "orphan", before: { id: "x", versionId: "orphan" }, after: null }] } } : {},
    };
    const refs = new Set();
    const collect = (node) => {
      if (!node || typeof node !== "object") return;
      for (const f of ["versionId", "currentVersionId", "resolvedVersionId"]) if (typeof node[f] === "string" && node[f]) refs.add(node[f]);
    };
    data.snapshot.sources.forEach(collect);
    data.snapshot.placements.forEach(collect);
    for (const e of Object.values(data.ledger)) for (const ch of e.changes) (collect(ch.before), collect(ch.after));
    const expected = versions.filter((v) => Boolean(v) && refs.has(v.id));
    const changed = M.pruneUnreferencedVersions(data);
    assert.equal(changed, expected.length !== versions.length);
    assert.deepEqual(data.snapshot.versions, changed ? expected : versions);
  }
});
