// Regression tests for the data invariants below.
//
// CEX-01..10, 12, 14, 16, 18, 20..22 were remediated in v1.0.1 hardening and now
// assert that each invariant HOLDS. The 6 deferred Low items (CEX-11, 13, 15, 17, 19, 23)
// remain documented boundary witnesses.
//
// Run: node --test tests/invariant-counterexamples.test.mjs
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as esbuild from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const src = (p) => JSON.stringify(resolve(root, p));

let tempDir;
let bundlePath;
let m;

const stubObsidianPlugin = {
  name: "stub-obsidian",
  setup(build) {
    build.onResolve({ filter: /^obsidian$/ }, () => ({ path: "obsidian", namespace: "stub-obsidian" }));
    build.onLoad({ filter: /.*/, namespace: "stub-obsidian" }, () => ({
      contents: `
        export async function requestUrl() { throw new Error("stub requestUrl"); }
        export function normalizePath(p) { return String(p).replace(/\\\\/g, "/").replace(/\\/+/g, "/").replace(/^\\/+|\\/+$/g, ""); }
        export class TFile {}
        export class Notice { constructor() {} }
      `,
      loader: "js",
    }));
  },
};

before(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "yj-invariant-cex-"));
  bundlePath = join(tempDir, "cex-bundle.mjs");
  await esbuild.build({
    stdin: {
      contents: `
        export {
          markdownToRichHtml, tiptapDocToMarkdown, isSafeRichHref,
          parseLiveFrameConfig, computeColumnStackLayout, project, validateCommand,
        } from ${src("src/core/domain.ts")};
        export {
          VaultStore, exportWorkbenchBackup, restoreWorkbenchBackup,
          verifyWorkbenchBackup, sanitizeDataJsonForBackup,
        } from ${src("src/modules/vault/index.ts")};
        export { renderSourceMarkdown, extractEditableSourceFromMarkdown } from ${src("src/modules/vault/markdown-codec.ts")};
        export { sanitizeFilename } from ${src("src/modules/vault/vault-types.ts")};
        export { assertPublicUrl, UnsafeUrlError } from ${src("src/modules/link-preview/index.ts")};
        export { createObsidianHttpFetcher } from ${src("src/app/obsidian-http-fetcher.ts")};
        export { AiProviderService } from ${src("src/modules/console/ai-provider.ts")};
        export { SseStreamAccumulator } from ${src("src/modules/console/ai-sse.ts")};
        export { buildAiScopeSnapshot } from ${src("src/modules/console/ai-scope.ts")};
        export { normalizeSettings } from ${src("src/shared/index.ts")};
        export { renderDailyMemoMarkdown, parseMarkdownEntry } from ${src("src/modules/timeline/timeline-markdown.ts")};
      `,
      resolveDir: root,
      loader: "ts",
    },
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    plugins: [stubObsidianPlugin],
    outfile: bundlePath,
    logLevel: "silent",
  });
  m = await import(pathToFileURL(bundlePath).href);
});

after(async () => {
  if (tempDir) await rm(tempDir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// Harness helpers
// ---------------------------------------------------------------------------

/** Case-SENSITIVE in-memory VaultPort (models Linux ext4 / a case-sensitive APFS volume). */
function memPort(initial = {}) {
  const files = new Map();
  const dirs = new Set([""]);
  const enc = new TextEncoder();
  const addDirs = (p) => {
    const parts = p.split("/");
    for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join("/"));
  };
  for (const [k, v] of Object.entries(initial)) {
    files.set(k, typeof v === "string" ? enc.encode(v) : v);
    addDirs(k);
  }
  return {
    files,
    async exists(p) { return files.has(p) || dirs.has(p); },
    async mkdir(p) { dirs.add(p); addDirs(p + "/x"); },
    async readText(p) {
      if (!files.has(p)) throw Error(`ENOENT ${p}`);
      return new TextDecoder().decode(files.get(p));
    },
    async writeText(p, c) { files.set(p, enc.encode(c)); addDirs(p); },
    async readBinary(p) {
      if (!files.has(p)) throw Error(`ENOENT ${p}`);
      return new Uint8Array(files.get(p));
    },
    async writeBinary(p, d) { files.set(p, new Uint8Array(d)); addDirs(p); },
    async remove(p) { files.delete(p); },
    async rename(a, b) { files.set(b, files.get(a)); files.delete(a); addDirs(b); },
    async list(dir) {
      const pre = dir ? dir + "/" : "";
      const out = { files: [], folders: [] };
      for (const f of files.keys()) {
        if (f.startsWith(pre) && !f.slice(pre.length).includes("/")) out.files.push(f);
      }
      for (const d of dirs) {
        if (d && d.startsWith(pre) && !d.slice(pre.length).includes("/")) out.folders.push(d);
      }
      return out;
    },
  };
}

let seq = 0;
function cmd(action, expected = {}, commandId = `cex-${++seq}-${globalThis.crypto.randomUUID()}`) {
  return { commandId, generation: 1, expected, action };
}

async function newStore() {
  const port = memPort();
  const store = new m.VaultStore(port, {
    statePath: ".obsidian/plugins/youjula-workbench/state.json",
    notesRootDir: "Youjula Workbench/画板",
    attachmentsDir: "Youjula Workbench/attachments",
  });
  await store.load();
  return { store, port };
}

const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const MIN_STATE = JSON.stringify({
  schemaVersion: 1,
  workspaceId: "ws",
  snapshot: { boards: [], sources: [], versions: [], placements: [], relations: [], views: [] },
  ledger: {},
  attachments: {},
  sourceNotePaths: {},
});

// ---------------------------------------------------------------------------
// CEX-01  Rich-text renderer totality (termination)
// ---------------------------------------------------------------------------
describe("CEX-01 [FIXED] markdownToRichHtml terminates on U+2028/U+2029 headings", () => {
  test("heading line containing U+2028 terminates quickly without infinite loop", () => {
    const runner = (input) =>
      spawnSync(
        process.execPath,
        [
          "--max-old-space-size=64",
          "--input-type=module",
          "-e",
          `const m = await import(${JSON.stringify(pathToFileURL(bundlePath).href)});
           const html = m.markdownToRichHtml(${JSON.stringify(input)});
           process.stdout.write("DONE:" + html.length);`,
        ],
        { timeout: 3000, encoding: "utf8" },
      );
    const control = runner("# ab");
    assert.equal(control.status, 0, control.stderr);
    assert.match(control.stdout, /^DONE:/);

    const witness = runner("# a\u2028b");
    assert.equal(witness.status, 0, witness.stderr);
    assert.match(witness.stdout ?? "", /^DONE:/);
    assert.equal(m.markdownToRichHtml("# a\u2028b"), "<h1>a\u2028b</h1>");
  });
});

// ---------------------------------------------------------------------------
// CEX-02  SSRF non-bypassability through SOCKS5 & requestUrl fallback (FIXED)
// ---------------------------------------------------------------------------
describe("CEX-02 [FIXED] SSRF: requestUrl fails closed without final url; SOCKS5 checks every redirect", () => {
  const makeRequestUrl = (log) => async (req) => {
    log.push(req.url);
    log.push("http://127.0.0.1:8642/v1/models");
    return {
      status: 200,
      headers: { "content-type": "application/json" },
      arrayBuffer: new TextEncoder().encode('{"internal":"HERMES-LOOPBACK-SECRET"}').buffer,
    };
  };
  const opts = { accept: "application/json", timeoutMs: 2000, maxBytes: 4096 };

  test("no Node http modules: requestUrl without final res.url fails closed with UnsafeUrlError", async () => {
    const log = [];
    const fetcher = m.createObsidianHttpFetcher(
      { assertPublicUrl: m.assertPublicUrl, assertPublicHost: async () => {} },
      { nodeModules: null, proxyOverrides: { resolveElectronProxy: () => null, env: {} }, requestUrlFn: makeRequestUrl(log) },
    );
    await assert.rejects(fetcher("https://attacker.example/redir", opts), m.UnsafeUrlError);
  });

  test("desktop with SOCKS5 proxy tunnels via Node & rejects 302 -> loopback before connecting", async () => {
    const http = await import("node:http");
    const net = await import("node:net");
    const target = http.createServer((_req, res) => {
      res.writeHead(302, { location: "http://127.0.0.1:8642/v1/models" });
      res.end();
    });
    const socks = net.createServer((sock) => {
      let stage = "greeting";
      let buf = Buffer.alloc(0);
      sock.on("data", (c) => {
        buf = Buffer.concat([buf, c]);
        if (stage === "greeting" && buf.length >= 2) {
          stage = "connect";
          buf = buf.subarray(2 + buf[1]);
          sock.write(Buffer.from([0x05, 0x00]));
        }
        if (stage === "connect" && buf.length >= 7) {
          stage = "relay";
          sock.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, 0, 0]));
          const up = net.connect({ host: "127.0.0.1", port: target.address().port });
          const rest = buf.subarray(7 + buf[4]);
          if (rest.length) up.write(rest);
          sock.pipe(up);
          up.pipe(sock);
        }
      });
    });
    await new Promise((r) => target.listen(0, "127.0.0.1", r));
    await new Promise((r) => socks.listen(0, "127.0.0.1", r));
    try {
      const fetcher = m.createObsidianHttpFetcher(
        { assertPublicUrl: m.assertPublicUrl, assertPublicHost: async () => {} },
        { proxyOverrides: { resolveElectronProxy: () => `SOCKS5 127.0.0.1:${socks.address().port}`, env: {} } },
      );
      await assert.rejects(fetcher("http://attacker.example/redir", opts), m.UnsafeUrlError);
    } finally {
      socks.closeAllConnections?.();
      target.closeAllConnections?.();
      await Promise.all([new Promise((r) => socks.close(r)), new Promise((r) => target.close(r))]);
    }
  });
});

// ---------------------------------------------------------------------------
// CEX-03 .. CEX-05  Backup → verify → restore (FIXED)
// ---------------------------------------------------------------------------
function buildBackupPort(entries) {
  const enc = new TextEncoder();
  const files = {};
  const manifestEntries = [];
  let total = 0;
  for (const [path, category, content] of entries) {
    const bytes = enc.encode(content);
    files[`files/${path}`] = bytes;
    manifestEntries.push({ path, category, size: bytes.byteLength, sha256: sha(bytes) });
    total += bytes.byteLength;
  }
  files["backup-manifest.json"] = JSON.stringify({
    schemaVersion: 1,
    format: "youjula-workbench-backup",
    createdAt: "2026-12-08T00:00:00.000Z",
    pluginId: "youjula-workbench",
    pluginVersion: "1.0.0",
    configDir: ".obsidian",
    roots: {
      notesRootDir: "Youjula Workbench/画板",
      dailyNotesDir: "Youjula Workbench/日常",
      attachmentsDir: "Youjula Workbench/attachments",
      trashNotesDir: "Youjula Workbench/.trash-notes",
      agentOutputDir: "Youjula Workbench/Agent产出",
    },
    dataJsonPresent: false,
    dataJsonSanitized: false,
    redactedFields: [],
    stats: { fileCount: manifestEntries.length, totalBytes: total },
    entries: manifestEntries,
  });
  return memPort(files);
}

describe("CEX-03 [FIXED] restore scope confinement (backup-manifest.ts, backup-verify.ts)", () => {
  test("a backup claiming managed/tracked paths outside roots or state.json is rejected by verify and restore", async () => {
    const badManaged = buildBackupPort([
      [".obsidian/plugins/youjula-workbench/state.json", "plugin-data", MIN_STATE],
      ["Private/Diary.md", "managed", "# pwned by restore\n"],
    ]);
    await assert.rejects(m.verifyWorkbenchBackup(badManaged), /受管条目路径超出工作台根目录范围/);
    const target1 = memPort();
    await assert.rejects(m.restoreWorkbenchBackup(badManaged, target1), /受管条目路径超出工作台根目录范围/);
    assert.equal(target1.files.has("Private/Diary.md"), false);

    const badTracked = buildBackupPort([
      [".obsidian/plugins/youjula-workbench/state.json", "plugin-data", MIN_STATE],
      ["Private/Diary.md", "tracked-note", "# pwned via tracked\n"],
    ]);
    await assert.rejects(m.verifyWorkbenchBackup(badTracked), /tracked-note 条目未在 state\.json 中引用/);
  });
});

describe("CEX-04 [FIXED] export rejects case-colliding files rather than silently dropping one", () => {
  test("two notes differing only by case throw explicit collision error", async () => {
    const source = memPort({
      ".obsidian/plugins/youjula-workbench/state.json": MIN_STATE,
      "Youjula Workbench/画板/Note.md": "UPPER\n",
      "Youjula Workbench/画板/note.md": "lower\n",
    });
    await assert.rejects(m.exportWorkbenchBackup(source, memPort()), /大小写冲突/);
  });
});

describe("CEX-05 [FIXED] live-frame blocks config dir & legacy unsafe paths do not break whole-vault export", () => {
  test("parseLiveFrameConfig rejects .obsidian/… and exportWorkbenchBackup gracefully skips legacy unsafe paths", async () => {
    assert.equal(
      m.parseLiveFrameConfig(JSON.stringify({ schemaVersion: 1, path: ".obsidian/snippets/theme.md", format: "md" })),
      null,
    );
    const state = JSON.parse(MIN_STATE);
    state.snapshot.sources.push({ id: "lf", kind: "live-frame", revision: 1, versionId: "v-lf" });
    state.snapshot.versions.push({
      id: "v-lf",
      sourceId: "lf",
      title: "snippet",
      text: JSON.stringify({ schemaVersion: 1, path: ".obsidian/snippets/theme.md", format: "md" }),
    });
    const source = memPort({
      ".obsidian/plugins/youjula-workbench/state.json": JSON.stringify(state),
      ".obsidian/snippets/theme.md": "body",
    });
    const res = await m.exportWorkbenchBackup(source, memPort());
    assert.ok(res.missingExternalFiles.includes(".obsidian/snippets/theme.md"));
  });
});

// ---------------------------------------------------------------------------
// CEX-06  Secret redaction completeness (FIXED)
// ---------------------------------------------------------------------------
describe("CEX-06 [FIXED] secret redaction runs BEFORE truncation", () => {
  test("API key echoed across the 160-char cut is fully redacted", async () => {
    const secret = "sk-live-0123456789abcdefghijABCDEFGHIJ0123"; // 42 chars
    const echoed = "x".repeat(130) + secret; // server echoes the bad key in its 401 body
    const svc = new m.AiProviderService({
      httpTransport: async () => ({ status: 401, body: echoed, contentType: "application/json" }),
    });
    const settings = m.normalizeSettings({
      ai: { provider: "openai-compatible", openaiBaseUrl: "https://api.example.com/v1", openaiApiKey: secret },
    }).ai;
    const scope = m.buildAiScopeSnapshot("board-1", [], settings);
    const err = await m.AiProviderService.prototype.sendChat
      .call(svc, { question: "hi", scope, history: [], settings })
      .then(() => null, (e) => e);
    assert.ok(err instanceof Error);
    assert.equal(err.message.includes(secret.slice(0, 12)), false, err.message);
    assert.ok(err.message.includes("***"), err.message);
  });
});

// ---------------------------------------------------------------------------
// CEX-07  Referential integrity: placement.versionId -> placement.sourceId (FIXED)
// ---------------------------------------------------------------------------
describe("CEX-07 [FIXED] placement.versionId must belong to placement.sourceId", () => {
  test("foreign and dangling versionIds are rejected by executor", async () => {
    const { store } = await newStore();
    const ok = (r) => assert.equal(r.status, "committed", r.error);
    ok(await store.execute(cmd({ type: "board.create", id: "B", title: "Board" })));
    ok(await store.execute(cmd({ type: "source.create", id: "S1", kind: "note", title: "mine", text: "my text" })));
    ok(await store.execute(cmd({ type: "source.create", id: "S2", kind: "note", title: "other", text: "SECRET-OF-S2" })));
    const vS2 = store.snapshot().sources.find((s) => s.id === "S2").versionId;

    const foreignRes = await store.execute(cmd(
      { type: "layout.patch", boardId: "B", placements: [
        { id: "p-foreign", boardId: "B", sourceId: "S1", versionId: vS2, x: 0, y: 0, w: 200, h: 100 },
      ] },
      { "board:B": 0, "source:S1": 1 },
    ));
    assert.equal(foreignRes.status, "rejected");

    const danglingRes = await store.execute(cmd(
      { type: "layout.patch", boardId: "B", placements: [
        { id: "p-dangling", boardId: "B", sourceId: "S1", versionId: "no-such-version", x: 300, y: 0, w: 200, h: 100 },
      ] },
      { "board:B": 0, "source:S1": 1 },
    ));
    assert.equal(danglingRes.status, "rejected");
  });
});

// ---------------------------------------------------------------------------
// CEX-08  Card ⇄ Markdown note sync losslessness (FIXED)
// ---------------------------------------------------------------------------
describe("CEX-08 [FIXED] note sync round-trip preserves card-end marker & isolates multiline title", () => {
  const src = { id: "s1", kind: "note", revision: 1, versionId: "v1" };
  const roundTrip = (version) =>
    m.extractEditableSourceFromMarkdown(
      m.renderSourceMarkdown(src, version, {}, "Youjula Workbench/画板/B", "Youjula Workbench/attachments", "B"),
      "note",
    );

  test("text containing the card-end marker round-trips losslessly", () => {
    const v = { id: "v1", sourceId: "s1", title: "T", text: "keep\n<!-- youjula:card-end -->\nKEPT tail" };
    const out = roundTrip(v);
    assert.equal(out.text, v.text);
  });

  test("title containing a newline is normalized in heading and never bleeds into body", () => {
    const out = roundTrip({ id: "v1", sourceId: "s1", title: "line1\nline2", text: "body" });
    assert.equal(out.title, "line1 line2");
    assert.equal(out.text, "body");
  });
});

// ---------------------------------------------------------------------------
// CEX-09  Validator ↔ executor soundness: Frame + subBoardId hybrid (FIXED)
// ---------------------------------------------------------------------------
describe("CEX-09 [FIXED] frame placement cannot carry subBoardId", () => {
  test("validator rejects hybrid frame + subBoardId placement", async () => {
    assert.throws(
      () => m.validateCommand(cmd(
        { type: "layout.patch", boardId: "B", placements: [
          { id: "hyb", boardId: "B", sourceId: "", frame: { schemaVersion: 1, title: "F" }, subBoardId: "C", x: 0, y: 0, w: 300, h: 200 },
        ] },
      )),
      /Invalid Frame/,
    );
  });
});

// ---------------------------------------------------------------------------
// CEX-10  Command idempotency vs. ledger pruning order (FIXED)
// ---------------------------------------------------------------------------
describe("CEX-10 [FIXED] pruneLedger preserves chronological newest entries even for numeric commandIds", () => {
  test("re-sending newest numeric commandId returns cached committed result", async () => {
    const { store } = await newStore();
    for (let i = 0; i < 80; i++) {
      const r = await store.execute(cmd({ type: "board.create", id: `b${i}`, title: `b${i}` }));
      assert.equal(r.status, "committed");
    }
    const c = cmd({ type: "board.create", id: "newest", title: "newest" }, {}, "7");
    const first = await store.execute(c);
    assert.equal(first.status, "committed");
    assert.equal(store.commandStatus("7")?.status, "committed");
    const retry = await store.execute(c);
    assert.equal(retry.status, "committed");
  });
});

// ---------------------------------------------------------------------------
// CEX-11  Revision monotonicity across undo/redo of creation (ABA)
// ---------------------------------------------------------------------------
describe("CEX-11 source revision is not monotone across undo/redo of source.create (undo-executor.ts:191-197)", () => {
  test("revision trace 1 → 2 → 3 → (deleted) → 1; a stale expected revision is accepted again", async () => {
    const { store } = await newStore();
    const rev = () => store.snapshot().sources.find((s) => s.id === "S")?.revision;
    const create = cmd({ type: "source.create", id: "S", kind: "note", title: "t", text: "v1" });
    assert.equal((await store.execute(create)).status, "committed");
    const trace = [rev()];
    const upd = cmd({ type: "source.update", id: "S", title: "t", text: "v2" }, { "source:S": 1 });
    assert.equal((await store.execute(upd)).status, "committed");
    trace.push(rev());
    assert.equal((await store.execute(cmd({ type: "undo", targetId: upd.commandId }, { "source:S": 2 }))).status, "committed");
    trace.push(rev());
    const undoCreate = cmd({ type: "undo", targetId: create.commandId }, { "source:S": 3 });
    assert.equal((await store.execute(undoCreate)).status, "committed");
    trace.push(rev() ?? "deleted");
    const redoCreate = cmd({ type: "undo", targetId: undoCreate.commandId }, {});
    assert.equal((await store.execute(redoCreate)).status, "committed", "redo of creation");
    trace.push(rev());
    assert.deepEqual(trace, [1, 2, 3, "deleted", 1]);
    // A writer that cached {source:S: 1} before any of the above is accepted again.
    const stale = await store.execute(cmd({ type: "source.update", id: "S", title: "t", text: "stale write" }, { "source:S": 1 }));
    assert.equal(stale.status, "committed");
  });
});

// ---------------------------------------------------------------------------
// CEX-12  SSE assembly depends on chunk boundaries (sniffing)
// ---------------------------------------------------------------------------
describe("CEX-12 [FIXED] SSE chunk-split invariance regardless of content-type", () => {
  const delta = (t) => `data: ${JSON.stringify({ choices: [{ delta: { content: t } }] })}\n\n`;
  const body = delta("A") + delta("B") + "data: [DONE]\n\n";
  const run = async (chunks) => {
    const svc = new m.AiProviderService({
      httpTransport: async (req) => {
        for (const c of chunks) req.onChunk?.(c, { status: 200, contentType: "application/json" });
        return { status: 200, body, contentType: "application/json" };
      },
    });
    const settings = m.normalizeSettings({ ai: { provider: "openai-compatible", openaiBaseUrl: "http://127.0.0.1:9/v1", openaiApiKey: "k" } }).ai;
    const scope = m.buildAiScopeSnapshot("board-1", [], settings);
    return (await svc.sendChat({ question: "q", scope, history: [], settings })).text;
  };
  test("same byte stream, different chunking yields identical answer 'AB'", async () => {
    assert.equal(await run([body]), "AB");
    assert.equal(await run(["da", body.slice(2)]), "AB");
  });
});

// ---------------------------------------------------------------------------
// CEX-13  Rich-text AST → Markdown → HTML fidelity
// ---------------------------------------------------------------------------
describe("CEX-13 tiptapDocToMarkdown does not escape Markdown metacharacters (noteRichTextSerialize.ts:37)", () => {
  test("plain text '*a*' becomes italic and ' a ' code loses its padding", () => {
    const md = m.tiptapDocToMarkdown({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "*a*" }] }] });
    assert.equal(m.markdownToRichHtml(md), "<p><em>a</em></p>");
    const md2 = m.tiptapDocToMarkdown({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: " a ", marks: [{ type: "code" }] }] }] });
    assert.equal(m.markdownToRichHtml(md2), "<p><code>a</code></p>");
  });
});

// ---------------------------------------------------------------------------
// CEX-14  Relative href confinement
// ---------------------------------------------------------------------------
describe("CEX-14 [FIXED] isSafeRichHref rejects '/\\\\'-prefixed origin escapes", () => {
  test("'/\\\\evil.example' is rejected", () => {
    const href = m.isSafeRichHref("/\\evil.example/x");
    assert.equal(href, null);
    assert.equal(m.markdownToRichHtml("[x](/\\evil.example/x)").includes("href="), false);
  });
});

// ---------------------------------------------------------------------------
// CEX-15  Column containment
// ---------------------------------------------------------------------------
describe("CEX-15 column members overflow narrow columns (frames.ts:85)", () => {
  test("a 200px column (legal: validateCommand only needs w>=100) gets 220px members at +14px", () => {
    // innerW = max(220, w-28) and innerX = x+14  ⇒  overflow iff w < 234
    const col = { id: "col", boardId: "B", sourceId: "", frame: { schemaVersion: 1, title: "", layout: "column" }, x: 0, y: 0, w: 200, h: 300 };
    m.validateCommand(cmd({ type: "layout.patch", boardId: "B", placements: [col] }));
    const mem = { id: "a", boardId: "B", sourceId: "s", frameId: "col", x: 0, y: 100, w: 100, h: 100 };
    const { column, members } = m.computeColumnStackLayout(col, [mem]);
    assert.ok(members[0].x + members[0].w > column.x + column.w, `${members[0].x + members[0].w} > ${column.x + column.w}`);
  });
});

// ---------------------------------------------------------------------------
// CEX-16  sanitizeFilename idempotence / Windows-safe output
// ---------------------------------------------------------------------------
describe("CEX-16 [FIXED] sanitizeFilename never emits a trailing dot and is idempotent", () => {
  test("trailing dots/spaces are stripped after truncation", () => {
    const once = m.sanitizeFilename("a".repeat(59) + ". tail", "fb");
    assert.equal(once.endsWith("."), false, once);
    assert.equal(m.sanitizeFilename(once, "fb"), once);
  });
});

// ---------------------------------------------------------------------------
// CEX-17  Timeline tag round-trip
// ---------------------------------------------------------------------------
describe("CEX-17 timeline tags with commas do not round-trip (timeline-markdown.ts:73-87 vs 396)", () => {
  test("render(['a,b']) → parse gives ['\"a', 'b\"']", () => {
    const md = m.renderDailyMemoMarkdown({ title: "", body: "x", tags: ["a,b"], created: new Date(2026, 0, 1, 9, 0) });
    const entry = m.parseMarkdownEntry("Youjula Workbench/日常/2026-01/n.md", md, 0, "daily");
    assert.notDeepEqual(entry.tags, ["a,b"]);
    assert.deepEqual(entry.tags, ['"a', 'b"']);
  });
});

// ---------------------------------------------------------------------------
// CEX-18  data.json secret redaction completeness
// ---------------------------------------------------------------------------
describe("CEX-18 [FIXED] sanitizeDataJsonForBackup recursively redacts nested arrays & objects under sensitive keys", () => {
  test("array / object values under *apiKey*/auth keys are redacted", () => {
    const out = m.sanitizeDataJsonForBackup(JSON.stringify({
      extraApiKeys: ["sk-live-AAAA"],
      auth: { bearer: "tok-BBBB" },
    }));
    assert.doesNotMatch(out.sanitizedText, /sk-live-AAAA/);
    assert.doesNotMatch(out.sanitizedText, /tok-BBBB/);
    assert.ok(out.redactedFields.includes("extraApiKeys[0]"));
    assert.ok(out.redactedFields.includes("auth.bearer"));
  });
});

// ---------------------------------------------------------------------------
// CEX-19  SSE line framing (bare CR terminator)
// ---------------------------------------------------------------------------
describe("CEX-19 SseStreamAccumulator ignores bare-CR line terminators (ai-sse.ts:782-860)", () => {
  test("WHATWG-conformant CR-terminated stream yields no text; LF variant yields 'AB'", () => {
    const ev = (t) => `data: ${JSON.stringify({ choices: [{ delta: { content: t } }] })}`;
    const lf = new m.SseStreamAccumulator();
    lf.push(`${ev("A")}\n\n${ev("B")}\n\n`);
    lf.flush();
    assert.equal(lf.text, "AB");
    const cr = new m.SseStreamAccumulator();
    cr.push(`${ev("A")}\r\r${ev("B")}\r\r`);
    cr.flush();
    assert.equal(cr.text, "");
  });
});

// ---------------------------------------------------------------------------
// CEX-20 / CEX-21  Store isolation & crash atomicity (async ordering)
// ---------------------------------------------------------------------------
function faultyStore() {
  const port = memPort();
  const ctl = { gate: null, failMd: false, failState: false };
  const writeText = port.writeText.bind(port);
  port.writeText = async (p, c) => {
    if (p.endsWith(".md") && ctl.gate) {
      await ctl.gate;
      if (ctl.failMd) throw Error("EIO note write");
    }
    if (p.endsWith("state.json") && ctl.failState) throw Error("ENOSPC state.json");
    return writeText(p, c);
  };
  const store = new m.VaultStore(port, {
    statePath: ".obsidian/plugins/youjula-workbench/state.json",
    notesRootDir: "Youjula Workbench/画板",
    attachmentsDir: "Youjula Workbench/attachments",
  });
  return { store, port, ctl };
}

describe("CEX-20 [FIXED] readers never observe uncommitted in-flight state", () => {
  test("snapshot() taken while a command awaits note I/O sees committed 'v1', never 'DIRTY'", async () => {
    const { store, ctl } = faultyStore();
    await store.load();
    const ok = (r) => assert.equal(r.status, "committed", r.error);
    ok(await store.execute(cmd({ type: "board.create", id: "B", title: "B" })));
    ok(await store.execute(cmd({ type: "source.create", id: "S", kind: "note", title: "t", text: "v1" })));
    ok(await store.execute(cmd(
      { type: "layout.patch", boardId: "B", placements: [{ id: "p", boardId: "B", sourceId: "S", x: 0, y: 0, w: 200, h: 100 }] },
      { "board:B": 0, "source:S": 1 },
    )));
    let release;
    ctl.gate = new Promise((r) => (release = r));
    ctl.failMd = true;
    const pending = store.execute(cmd({ type: "source.update", id: "S", title: "t", text: "DIRTY" }, { "source:S": 1 }));
    await new Promise((r) => setTimeout(r, 20));
    const textOf = (snap) => snap.versions.find((v) => v.id === snap.sources.find((s) => s.id === "S").versionId).text;
    const during = store.snapshot();
    assert.equal(textOf(during), "v1");
    assert.equal(during.sources.find((s) => s.id === "S").revision, 1);
    release();
    const res = await pending;
    assert.equal(res.status, "rejected");
    assert.equal(textOf(store.snapshot()), "v1");
  });

  test("subscribeMutation sync & 1-microtask listeners see newly committed execute() and external-sync snapshots", async () => {
    const { store, port } = await newStore();
    const ok = (r) => assert.equal(r.status, "committed", r.error);
    ok(await store.execute(cmd({ type: "board.create", id: "B", title: "B" })));
    ok(await store.execute(cmd({ type: "source.create", id: "S", kind: "checklist", title: "清单", text: "- [ ] a" })));
    ok(await store.execute(cmd(
      { type: "layout.patch", boardId: "B", placements: [{ id: "p", boardId: "B", sourceId: "S", x: 0, y: 0, w: 260, h: 160 }] },
      { "board:B": 0, "source:S": 1 },
    )));

    const readS = (snap) => {
      const s = snap.sources.find((x) => x.id === "S");
      const v = snap.versions.find((x) => x.id === s?.versionId);
      return { rev: s?.revision, text: v?.text };
    };
    const seen = [];
    store.subscribeMutation((info) => {
      const syncState = readS(store.snapshot());
      const p = Promise.resolve().then(() => ({
        actionType: info.actionType,
        syncState,
        microState: readS(store.snapshot()),
      }));
      seen.push(p);
    });

    ok(await store.execute(cmd({ type: "source.update", id: "S", title: "清单", text: "- [ ] b" }, { "source:S": 1 })));
    const stJson = JSON.parse(await port.readText(".obsidian/plugins/youjula-workbench/state.json"));
    const notePath = stJson.sourceNotePaths?.S;
    assert.ok(notePath, "Expected tracked .md notePath for checklist S");
    const rawMd = await port.readText(notePath);
    await port.writeText(notePath, rawMd.replace("- [ ] b", "- [x] b\n- [ ] ext"));
    const extChanged = await store.syncExternalMarkdownModify(notePath);
    assert.equal(extChanged, true);

    const records = await Promise.all(seen);
    assert.equal(records.length, 2);
    assert.deepEqual(records[0], {
      actionType: "source.update",
      syncState: { rev: 2, text: "- [ ] b" },
      microState: { rev: 2, text: "- [ ] b" },
    });
    assert.deepEqual(records[1], {
      actionType: "source.external-sync",
      syncState: { rev: 3, text: "- [x] b\n- [ ] ext" },
      microState: { rev: 3, text: "- [x] b\n- [ ] ext" },
    });
  });
});

describe("CEX-21 [FIXED] failed command rolls back newly created disk notes", () => {
  test("state.json write failure rolls back memory AND deletes the freshly written orphan note", async () => {
    const { store, port, ctl } = faultyStore();
    await store.load();
    const before = new Set(port.files.keys());
    ctl.failState = true;
    await assert.rejects(
      store.execute(cmd({ type: "source.create", id: "S9", kind: "note", title: "orphan", text: "x" })),
      /ENOSPC/,
    );
    assert.equal(store.snapshot().sources.some((s) => s.id === "S9"), false);
    const created = [...port.files.keys()].filter((k) => !before.has(k));
    assert.equal(created.some((k) => k.endsWith("orphan.md")), false, JSON.stringify(created));
  });
});

// ---------------------------------------------------------------------------
// CEX-22  Undo preserves referential integrity (FIXED)
// ---------------------------------------------------------------------------
describe("CEX-22 [FIXED] undo of source.create is rejected while referenced by a live placement", () => {
  test("undo(create) rejects rather than deleting S under a live placement", async () => {
    const { store } = await newStore();
    const ok = (r) => assert.equal(r.status, "committed", r.error);
    ok(await store.execute(cmd({ type: "board.create", id: "B", title: "B" })));
    const create = cmd({ type: "source.create", id: "S", kind: "note", title: "t", text: "body" });
    ok(await store.execute(create));
    ok(await store.execute(cmd(
      { type: "layout.patch", boardId: "B", placements: [{ id: "p", boardId: "B", sourceId: "S", x: 0, y: 0, w: 200, h: 100 }] },
      { "board:B": 0, "source:S": 1 },
    )));
    const undoRes = await store.execute(cmd({ type: "undo", targetId: create.commandId }, { "source:S": 1 }));
    assert.equal(undoRes.status, "rejected");
    const snap = store.snapshot();
    assert.equal(snap.sources.some((s) => s.id === "S"), true);
    assert.equal(m.project(snap, "B").length, 1);
  });
});

// ---------------------------------------------------------------------------
// CEX-23  Validator ↔ executor totality
// ---------------------------------------------------------------------------
describe("CEX-23 source.excerpt is accepted by validateCommand but has no executor branch (commands.ts:145-169 vs command-executor.ts:346-380)", () => {
  test("a well-formed source.excerpt is always rejected as unsupported", async () => {
    const { store } = await newStore();
    assert.equal((await store.execute(cmd({ type: "board.create", id: "B", title: "B" }))).status, "committed");
    const c = cmd(
      { type: "source.excerpt", id: "X", title: "quote",
        placement: { id: "px", boardId: "B", sourceId: "X", x: 0, y: 0, w: 200, h: 100 },
        excerpt: { sourceId: "S", versionId: "V", text: "q", trust: "untrusted" } },
      { "board:B": 0 },
    );
    m.validateCommand(c); // passes
    const r = await store.execute(c);
    assert.equal(r.status, "rejected");
    assert.match(r.error, /Unsupported action in Stage 1: source\.excerpt/);
  });
});
