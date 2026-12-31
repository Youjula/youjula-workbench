// Property-based regression tests for content pipelines: rich-text Markdown/HTML
// sanitisation & TipTap round-trips, console Markdown + SSE, link-preview
// fallback/preservation, live-frame/checklist sync, title-draft identity, and
// Hermes Gateway probe / secret redaction.
// Traceability: every test title starts with commit SHA(s) / PATCHES.md labels.
import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { pathToFileURL } from "node:url";
import { fork } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { setPriority } from "node:os";
import { bundleForTests, src } from "./lib/bundle-for-tests.mjs";
import { check, gen as g } from "./lib/prop-check.mjs";

let m;
let dir;
let cleanup;

before(async () => {
  const b = await bundleForTests("yj-props-content-", {
    domain: `export * from ${src("src/core/domain.ts")};`,
    link: `
      export { preservePreview } from ${src("src/core/frontend/application/linkImport.ts")};
      export { boundedLinkHeight } from ${src("src/core/frontend/application/linkCardLayout.ts")};
      export { TitleDraft, titleKey } from ${src("src/core/frontend/application/titleDrafts.ts")};
    `,
    workspace: `export { Workspace } from ${src("src/core/frontend/application/workspace.ts")};`,
    lp: `export { LinkPreviewCache } from ${src("src/modules/link-preview/index.ts")};`,
    console: `
      export { AiProviderService } from ${src("src/modules/console/ai-provider.ts")};
      export { DEFAULT_AI_SETTINGS } from ${src("src/shared/index.ts")};
      export { renderConsoleMarkdownHtml, SseStreamAccumulator } from ${src("src/modules/console/ai-sse.ts")};
      export { sanitizeSecretError } from ${src("src/modules/console/error-redaction.ts")};
      export { DiscussionStore } from ${src("src/modules/console/discussion-store.ts")};
    `,
    vault: `export { extractEditableSourceFromMarkdown } from ${src("src/modules/vault/index.ts")};`,
    timeline: `export { replaceMarkdownImages } from ${src("src/modules/timeline/markdown-image-scan.ts")};`,
  });
  m = b.mods;
  dir = b.dir;
  cleanup = b.cleanup;
});

after(async () => {
  await watchdog?.close();
  await cleanup?.();
});

// ---------------------------------------------------------------------------
// Watchdog child process: renders Markdown out-of-process at the lowest CPU
// priority (nice 19) so an infinite loop is reported as a property failure with
// a shrunk counterexample, without hanging npm test or starving sibling suites.
// ---------------------------------------------------------------------------
const CHILD_SRC = `
const [domainUrl, consoleUrl] = process.argv.slice(2);
const domain = await import(domainUrl);
const consoleMod = await import(consoleUrl);
const fns = { markdownToRichHtml: domain.markdownToRichHtml, renderConsoleMarkdownHtml: consoleMod.renderConsoleMarkdownHtml };
process.on("message", ({ id, fn, input }) => {
  try { process.send({ id, html: fns[fn](input) }); }
  catch (e) { process.send({ id, error: String((e && e.stack) || e) }); }
});
process.send({ ready: true });
`;

class RenderWatchdog {
  constructor(timeoutMs) {
    this.timeoutMs = timeoutMs;
    this.seq = 0;
    this.child = null;
  }
  async start() {
    const script = join(dir, "render-child.mjs");
    await writeFile(script, CHILD_SRC, "utf8");
    const child = fork(script, [pathToFileURL(join(dir, "domain.mjs")).href, pathToFileURL(join(dir, "console.mjs")).href], {
      stdio: ["ignore", "ignore", "inherit", "ipc"],
    });
    try {
      setPriority(child.pid, 19);
    } catch {
      // best effort
    }
    await new Promise((resolve, reject) => {
      child.once("message", resolve);
      child.once("error", reject);
    });
    this.child = child;
  }
  async render(fn, input) {
    if (!this.child) await this.start();
    const id = ++this.seq;
    const child = this.child;
    return await new Promise((resolve) => {
      const timer = setTimeout(() => {
        child.off("message", onMsg);
        this.child = null;
        child.kill("SIGKILL");
        resolve({ timeout: true });
      }, this.timeoutMs);
      const onMsg = (msg) => {
        if (msg.id !== id) return;
        clearTimeout(timer);
        child.off("message", onMsg);
        resolve(msg);
      };
      child.on("message", onMsg);
      child.send({ id, fn, input });
    });
  }
  async close() {
    this.child?.kill("SIGKILL");
    this.child = null;
  }
}
let watchdog;
async function renderGuarded(fn, input) {
  watchdog ??= new RenderWatchdog(1500);
  const res = await watchdog.render(fn, input);
  if (res.timeout) throw Error(`${fn} did not terminate within ${watchdog.timeoutMs} ms (infinite loop / super-linear blow-up) for input ${JSON.stringify(input)}`);
  if (res.error) throw Error(`${fn} threw: ${res.error}`);
  return res.html;
}

// ---------------------------------------------------------------------------
// HTML safety oracle
// ---------------------------------------------------------------------------
const ALLOWED_TAGS = new Set([
  "a", "blockquote", "br", "code", "del", "div", "em", "h1", "h2", "h3", "h4", "h5", "h6", "hr", "input", "label",
  "li", "mark", "ol", "p", "pre", "s", "span", "strong", "table", "tbody", "td", "th", "thead", "tr", "u", "ul",
]);
const TAG_RE = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:\s+[a-zA-Z_:][-a-zA-Z0-9_:.]*(?:\s*=\s*"[^"]*")?)*)\s*\/?>/y;
const ATTR_RE = /\s+([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*"([^"]*)")?/g;
const unescapeAttr = (v) => v.replaceAll("&quot;", '"').replaceAll("&#39;", "'").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");

function assertSafeHtml(html, isSafeHref) {
  for (let i = 0; i < html.length; i++) {
    if (html[i] !== "<") continue;
    TAG_RE.lastIndex = i;
    const t = TAG_RE.exec(html);
    assert.ok(t, `raw '<' not starting a well-formed tag at ${i}: ${JSON.stringify(html.slice(i, i + 40))}`);
    const tag = t[2].toLowerCase();
    assert.ok(ALLOWED_TAGS.has(tag), `disallowed tag <${tag}> in ${JSON.stringify(html.slice(i, i + 60))}`);
    for (const [, nameRaw, valueRaw = ""] of t[3].matchAll(ATTR_RE)) {
      const name = nameRaw.toLowerCase();
      const value = unescapeAttr(valueRaw);
      assert.ok(!name.startsWith("on"), `event handler attribute ${name}`);
      assert.ok(!["src", "srcset", "formaction", "action", "xlink:href", "background", "lowsrc"].includes(name), `dangerous attribute ${name}`);
      if (name === "href") assert.ok(isSafeHref(value) === value.trim(), `unsafe href ${JSON.stringify(value)}`);
      if (name === "style") assert.match(value, /^(?:background-)?color:\s*#[0-9a-f]{6}$/, `unsafe style ${JSON.stringify(value)}`);
      if (tag === "input" && name === "type") assert.equal(value, "checkbox");
      assert.ok(!/javascript:|vbscript:|data:/i.test(value), `script URL in ${name}=${JSON.stringify(value)}`);
    }
    i = TAG_RE.lastIndex - 1;
  }
}

const inlineTagWithUnicode = g.tuple(
  g.string({ alphabet: "ab ", max: 4 }),
  g.elements([["<u>", "</u>"], ['<span style="color:#e11d48">', "</span>"], ['<mark style="background-color:#bbf7d0">', "</mark>"]]),
  // U+0130 (İ) is the one code point whose toLowerCase() grows the UTF-16 length
  // (SpecialCasing), the classic index-drift hazard for lower-cased scanners.
  g.array(g.frequency([[2, g.constant("\u0130")], [3, g.unicodeChar()]]), { max: 14 }),
  g.string({ alphabet: "ab ", max: 4 }),
).map(([pre, [open, close], inner, post]) => `${pre}${open}${inner.join("")}${close}${post}`);

test("[noteRichText:linearUnclosedGuard + noteRichText:depthGuard + bb97276] markdownToRichHtml terminates on inline HTML tags wrapping Unicode text", async () => {
  await check("rich text terminates on unicode inline tags", inlineTagWithUnicode, async (md) => {
    await renderGuarded("markdownToRichHtml", md);
  }, { runs: 300, shrinkMs: 15000 });
});

test("[domain:noteRichText + Phase 3C XSS] markdownToRichHtml output is whitelist-only HTML for arbitrary Markdown/HTML/XSS payloads", async () => {
  await check("rich text xss", g.markdownDoc({ max: 40 }), async (md) => {
    const html = await renderGuarded("markdownToRichHtml", md);
    assertSafeHtml(html, m.domain.isSafeRichHref);
  }, { runs: 400, shrinkMs: 20000 });
});

test("[noteRichText:depthGuard] pathological nesting (quotes, lists, tags, emphasis) renders without stack overflow", async () => {
  const arb = g.tuple(g.elements(["> ", "- ", "  - ", "<u>", "**", "[", "==", "~~", '<span style="color:#000">']), g.int(1, 3000), g.string({ max: 6 }));
  await check("rich text deep nesting", arb, async ([unit, n, text]) => {
    const md = unit.repeat(n) + text;
    const html = await renderGuarded("markdownToRichHtml", md);
    assertSafeHtml(html, m.domain.isSafeRichHref);
  }, { runs: 120 });
});

test("[bb97276] renderConsoleMarkdownHtml stays XSS-safe and terminates for adversarial Markdown (no remote <img>, safe hrefs only)", async () => {
  await check("console markdown xss", g.markdownDoc({ max: 40 }), async (md) => {
    const html = await renderGuarded("renderConsoleMarkdownHtml", md);
    assertSafeHtml(html, (v) => {
      const t = v.trim();
      if (/^(?:https?|mailto):/i.test(t) || t.startsWith("/") || t.startsWith("#")) return t;
      return null;
    });
  }, { runs: 300, shrinkMs: 20000 });
});

// ---------------------------------------------------------------------------
// TipTap AST -> Markdown -> HTML round trip (domain:noteRichTextSerialize)
// ---------------------------------------------------------------------------
const word = g.string({ alphabet: "abcdefghijklmnopqrstuvwxyz0123456789中文", min: 1, max: 8 });
const markSet = g.tuple(g.bool(), g.bool(), g.bool(), g.bool(), g.option(g.elements(["#e11d48", "#2563eb", "rgb(1,2,3)", "red", "javascript:alert(1)"])), g.option(g.elements(["https://ok.example/x", "javascript:alert(1)", "data:text/html,x", "/local", "#a"])));
const textNode = g.tuple(word, markSet).map(([text, [bold, italic, strike, underline, color, href]]) => {
  const marks = [];
  if (bold) marks.push({ type: "bold" });
  if (italic) marks.push({ type: "italic" });
  if (strike) marks.push({ type: "strike" });
  if (underline) marks.push({ type: "underline" });
  if (color) marks.push({ type: "textStyle", attrs: { color } });
  if (href) marks.push({ type: "link", attrs: { href } });
  return { type: "text", text, marks };
});
const paragraph = g.array(textNode, { min: 1, max: 4 }).map((content) => {
  // Separate adjacent text nodes by a space so Markdown delimiters cannot fuse.
  const spaced = content.flatMap((n, i) => (i ? [{ type: "text", text: " " }, n] : [n]));
  return { type: "paragraph", content: spaced };
});
const block = g.frequency([
  [4, paragraph],
  [1, g.tuple(g.int(1, 3), paragraph).map(([level, p]) => ({ type: "heading", attrs: { level }, content: p.content }))],
  [1, g.array(paragraph, { min: 1, max: 3 }).map((ps) => ({ type: "bulletList", content: ps.map((p) => ({ type: "listItem", content: [p] })) }))],
  [1, g.array(g.tuple(g.bool(), paragraph), { min: 1, max: 3 }).map((ps) => ({ type: "taskList", content: ps.map(([checked, p]) => ({ type: "taskItem", attrs: { checked }, content: [p] })) }))],
  [1, g.tuple(g.elements(["js", "ts", "", "bad lang!"]), g.string({ alphabet: "abc`\n<>&", max: 20 })).map(([language, code]) => ({ type: "codeBlock", attrs: { language }, content: code ? [{ type: "text", text: code }] : [] }))],
]);
const docGen = g.array(block, { min: 1, max: 5 }).map((content) => ({ type: "doc", content }));

function textContent(node) {
  if (node.type === "text") return node.text ?? "";
  return (node.content ?? []).map(textContent).join("");
}
const stripTags = (html) => html.replace(/<[^>]*>/g, "").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&#39;", "'").replaceAll("&amp;", "&");

test("[domain:noteRichTextSerialize + domain:noteRichText] TipTap AST -> Markdown -> HTML preserves all words, marks map to tags, and unsafe attrs are dropped", async () => {
  await check("tiptap round trip", docGen, async (doc) => {
    const md = m.domain.tiptapDocToMarkdown(doc);
    const html = await renderGuarded("markdownToRichHtml", md);
    assertSafeHtml(html, m.domain.isSafeRichHref);
    const plain = stripTags(html);
    for (const blk of doc.content) {
      for (const w of textContent(blk).split(/\s+/).filter(Boolean)) {
        if (blk.type === "codeBlock") continue;
        assert.ok(plain.includes(w), `word ${JSON.stringify(w)} lost: md=${JSON.stringify(md)} html=${JSON.stringify(html)}`);
      }
    }
    const marks = doc.content.flatMap((b) => (b.content ?? []).flatMap((c) => (c.type === "text" ? c.marks ?? [] : (c.content ?? []).flatMap((p) => (p.content ?? []).flatMap((t) => t.marks ?? [])))));
    if (marks.some((mk) => mk.type === "bold")) assert.match(html, /<strong>/);
    if (marks.some((mk) => mk.type === "underline")) assert.match(html, /<u>/);
    if (marks.some((mk) => mk.type === "link" && m.domain.isSafeRichHref(mk.attrs.href) && /^https?:/.test(mk.attrs.href))) assert.match(html, /<a href="https?:/);
    // Serialisation is deterministic.
    assert.equal(m.domain.tiptapDocToMarkdown(structuredClone(doc)), md);
  }, { runs: 300, shrinkMs: 20000 });
});

// ---------------------------------------------------------------------------
// Link preview fallback & preservation (a6460b7, 87699c3, a4b6268, f7efdf6, 9bfe465, 3c4c8ef)
// ---------------------------------------------------------------------------
const hex64 = g.array(g.charFrom("0123456789abcdef"), { min: 64, max: 64 }).map((cs) => cs.join(""));
const longHost = g.frequency([
  [1, g.tuple(g.array(g.dnsLabel({ min: 1, max: 63 }), { min: 1, max: 6 }), g.elements(["com", "cn", "example"])).map(([ls, tld]) => [...ls, tld].join("."))],
  // Boundary band around the 200-char display cap introduced by a6460b7.
  [1, g.tuple(g.int(180, 260), g.charFrom("abcdefghijklmnopqrstuvwxyz0123456789")).map(([len, ch]) => {
    const labels = [];
    let total = 4; // ".com"
    while (total < len) {
      const n = Math.min(63, len - total);
      labels.push(ch.repeat(Math.max(1, n - 1)));
      total += Math.max(1, n - 1) + 1;
    }
    return [...labels, "com"].join(".");
  })],
]);
const linkUrl = g.tuple(g.elements(["https", "http"]), g.frequency([[3, g.publicHostname()], [2, longHost]]), g.urlPath()).map(([s, h, p]) => `${s}://${h}${p}`);

test("[a6460b7] unavailableLinkPreview is always valid LinkMetadata (title/siteName <= 200) for any single link, including >200-char hostnames", async () => {
  await check("unavailable link preview valid", linkUrl, (url) => {
    const meta = m.domain.unavailableLinkPreview(url);
    m.domain.validateLink(meta);
    assert.ok(meta.title.length <= 200 && meta.siteName.length <= 200);
    assert.equal(meta.status, "unavailable");
    assert.equal(meta.originalUrl, url);
  }, { runs: 400 });
});

const quality = g.option(g.elements(["complete", "partial", "blocked", "unknown"]));
const metaGen = (url) =>
  g.record({
    status: g.elements(["pending", "ready", "unavailable"]),
    quality,
    title: g.option(g.string({ min: 1, max: 12 })),
    description: g.string({ max: 12 }),
    coverId: g.option(hex64),
    imageIds: g.option(g.array(hex64, { max: 4 })),
    targetId: g.option(g.elements(["work-a", "work-b"])),
    imageSaveFailures: g.option(g.int(0, 4)),
    displayTitle: g.option(g.string({ min: 1, max: 8 })),
    manualCoverId: g.option(hex64),
    reason: g.option(g.string({ max: 20 })),
  }).map((r) => {
    const host = new URL(url).hostname.slice(0, 200);
    const meta = { schemaVersion: 2, originalUrl: url, title: r.title ?? host, siteName: host, description: r.description, status: r.status };
    for (const k of ["quality", "coverId", "targetId", "imageSaveFailures", "displayTitle", "manualCoverId", "reason"]) if (r[k] !== undefined) meta[k] = r[k];
    if (r.imageIds?.length) meta.imageIds = [...new Set(r.imageIds)];
    return meta;
  });

test("[87699c3 + a4b6268 + 9bfe465] preservePreview never loses a complete/identity-matched/gallery preview and always keeps manual overrides & original URL", async () => {
  const arb = linkUrl.chain((url) => g.tuple(metaGen(url), metaGen(url)));
  await check("preservePreview invariants", arb, ([prev, next]) => {
    const out = m.link.preservePreview(prev, next);
    m.domain.validateLink(out);
    assert.equal(out.originalUrl, prev.originalUrl, "original URL is immutable");
    assert.equal(out.displayTitle, prev.displayTitle, "manual display title preserved");
    assert.equal(out.manualCoverId, prev.manualCoverId, "manual cover preserved");
    if (prev.quality === "complete" && next.quality !== "complete") {
      assert.equal(out.description, prev.description);
      assert.equal(out.quality, "complete");
    }
    if (prev.targetId && next.targetId !== prev.targetId) assert.equal(out.targetId, prev.targetId, "work identity never switches");
    if (next.imageSaveFailures && (prev.coverId || prev.imageIds?.length) && !(prev.quality === "complete" && next.quality !== "complete") && !(prev.targetId && next.targetId !== prev.targetId)) {
      assert.deepEqual(out.imageIds, prev.imageIds, "partial image-save failure keeps the old gallery");
      assert.equal(out.coverId, prev.coverId);
    }
    if (prev.status === "ready" && next.status !== "ready") assert.equal(out.status, "ready", "failed refresh never downgrades a ready preview");
  }, { runs: 800 });
});

test("[a6460b7 x preservePreview] the synthetic hostname fallback never overwrites an earlier non-ready preview title (incl. >200-char hostnames)", async () => {
  const arb = g.tuple(longHost, g.string({ alphabet: "标题Title", min: 1, max: 12 }), g.elements(["pending", "unavailable"]));
  await check("hostname fallback keeps previous title", arb, ([host, title, status]) => {
    const url = `https://${host}/p`;
    const prev = { ...m.domain.unavailableLinkPreview(url), status, title };
    const failed = { ...m.domain.unavailableLinkPreview(url), reason: "预览请求失败；原内容保留，未写入收藏" };
    const out = m.link.preservePreview(prev, failed);
    assert.equal(out.title, title, `hostname (${new URL(url).hostname.length} chars) fallback replaced title ${JSON.stringify(title)} with ${JSON.stringify(out.title)}`);
  }, { runs: 300 });
});

test("[a4b6268 linkImport:notifyOnSameHeightAutoFit] boundedLinkHeight maps every finite measurement into the [180, 720] integer band monotonically", async () => {
  const arb = g.tuple(g.frequency([[3, g.int(-10_000, 10_000)], [1, g.elements([179.0001, 180, 719.2, 720, 720.5, 1e9, -0])]]), g.int(0, 500));
  await check("bounded link height", arb, ([h, d]) => {
    const a = m.link.boundedLinkHeight(h);
    const b = m.link.boundedLinkHeight(h + d);
    assert.ok(Number.isInteger(a) && a >= 180 && a <= 720, `${h} -> ${a}`);
    assert.ok(b >= a, "monotonic");
    if (h >= 180 && h <= 720) assert.equal(a, Math.ceil(h));
  }, { runs: 400 });
});

test("[9bfe465] LinkPreviewCache never stores blocked/partial/failed previews, stays bounded (LRU) and expires by TTL", async () => {
  const entry = g.tuple(g.nat(9), g.elements(["ready", "unavailable", "pending"]), g.option(g.elements(["complete", "partial", "blocked", "unknown"])), g.option(g.int(0, 2)), g.option(g.elements(["", "reason"])), g.int(0, 700_000));
  const arb = g.tuple(g.int(1, 5), g.array(entry, { max: 30 }));
  await check("link preview cache", arb, ([maxEntries, ops]) => {
    const cache = new m.lp.LinkPreviewCache({ maxEntries, ttlMs: 600_000 });
    const model = new Map();
    let now = 0;
    for (const [k, status, q, fails, reason, dt] of ops) {
      now += dt;
      const url = `https://e.example/${k}`;
      const meta = { schemaVersion: 2, originalUrl: url, title: "t", siteName: "s", description: "", status, ...(q ? { quality: q } : {}), ...(fails !== undefined ? { imageSaveFailures: fails } : {}), ...(reason ? { reason } : {}) };
      const cacheable = status === "ready" && !(fails > 0) && q !== "partial" && !reason;
      assert.equal(cache.set(url, meta, now), cacheable);
      if (cacheable) {
        model.delete(url);
        model.set(url, now + 600_000);
        while (model.size > maxEntries) model.delete(model.keys().next().value);
      }
      assert.ok(cache.size <= maxEntries);
      const probe = `https://e.example/${(k * 7) % 10}`;
      const exp = model.get(probe);
      const got = cache.get(probe, now);
      if (exp === undefined || exp <= now) {
        assert.equal(got, null);
        model.delete(probe);
      } else {
        assert.ok(got && got.status === "ready");
        model.delete(probe);
        model.set(probe, exp);
      }
    }
  }, { runs: 400 });
});

test("[f7efdf6] Workspace.api gives link-preview a 75 s budget (slow first uncached response) while every other API path keeps 10 s", async () => {
  const pathGen = g.frequency([[1, g.constant("link-preview")], [3, g.elements(["state", "commands", "attachments", "commands/x", "link-preview/x", "trash", "link-previews"])]]);
  const ws = new m.workspace.Workspace();
  ws.token = "t";
  await check("api timeout budget", pathGen, async (path) => {
    const seen = [];
    const origTimeout = AbortSignal.timeout;
    const origFetch = globalThis.fetch;
    AbortSignal.timeout = (ms) => {
      seen.push(ms);
      return origTimeout.call(AbortSignal, ms);
    };
    globalThis.fetch = async () => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
    try {
      await ws.api(path, { x: 1 });
    } finally {
      AbortSignal.timeout = origTimeout;
      globalThis.fetch = origFetch;
    }
    assert.deepEqual(seen, [path === "link-preview" ? 75000 : 10000], `timeout for ${path}`);
  }, { runs: 60 });
});

test("[3c4c8ef] validateLink admits only read-only Karakeep references with well-formed ids and no extra keys", async () => {
  const idChars = g.string({ alphabet: "abcXYZ019_-/ .", min: 0, max: 10 });
  const arb = g.tuple(g.frequency([[2, hex64], [1, g.string({ alphabet: "0123456789abcdefABCDEF", min: 63, max: 65 })]]), idChars, g.option(idChars), g.option(g.elements(["write", "token", "apiKey"])), g.elements([1, 2]));
  await check("karakeep refs", arb, ([instanceId, bookmarkId, assetId, extra, schemaVersion]) => {
    const karakeep = { instanceId, bookmarkId, ...(assetId !== undefined ? { assetId } : {}), ...(extra ? { [extra]: "x" } : {}) };
    const meta = { schemaVersion, originalUrl: "https://e.example/a", title: "t", siteName: "s", description: "", status: "ready", karakeep };
    const valid = schemaVersion === 2 && /^[a-f0-9]{64}$/.test(instanceId) && /^[A-Za-z0-9_-]{1,128}$/.test(bookmarkId) && (assetId === undefined || /^[A-Za-z0-9_-]{1,128}$/.test(assetId)) && !extra;
    let ok = true;
    try {
      m.domain.validateLink(meta);
    } catch {
      ok = false;
    }
    assert.equal(ok, valid, JSON.stringify(karakeep));
  }, { runs: 400 });
});

// ---------------------------------------------------------------------------
// Live frame / checklist bidirectional sync (a229c21 partial recovery, liveFrame, 0634f60)
// ---------------------------------------------------------------------------
const checklistLine = g.frequency([
  [4, g.tuple(g.elements(["-", "*", "  -", "\t*"]), g.elements([" ", "x", "X"]), g.elements(["", " ", "  "]), g.unicodeString({ max: 10 })).map(([b, c, sp, t]) => `${b} [${c}]${sp}${t.replace(/[\r\n\u2028\u2029]/g, "")}`)],
  [2, g.unicodeString({ max: 12 }).map((t) => t.replace(/[\r\n]/g, ""))],
  [1, g.elements(["", "# 标题", "- [] not an item", "-[ ] tight", "> - [ ] quoted"])],
]);
const checklistDoc = g.tuple(g.array(checklistLine, { max: 10 }), g.elements(["\n", "\r\n"])).map(([ls, nl]) => ls.join(nl));

test("[liveFrame + ChecklistCard:progressBarAndSyncRevert] checklist Markdown parse/serialize is a stable fixed point and toggling touches exactly one line", async () => {
  await check("checklist round trip", g.tuple(checklistDoc, g.nat(20)), ([text, toggleIdx]) => {
    const lines = m.domain.parseChecklistMarkdown(text);
    const out = m.domain.serializeChecklistMarkdown(lines);
    assert.deepEqual(m.domain.parseChecklistMarkdown(out), lines, "parse(serialize(parse(x))) == parse(x)");
    assert.equal(m.domain.serializeChecklistMarkdown(m.domain.parseChecklistMarkdown(out)), out, "serialize is a fixed point");
    const notes = lines.filter((l) => l.type === "note");
    const rawLines = text.replace(/\r\n/g, "\n").split("\n");
    for (const n of notes) assert.equal(n.raw, rawLines[Number(n.id.slice(5))], "free-form lines are preserved byte-exactly");
    const s = m.domain.summarizeChecklist(text);
    assert.equal(s.total, lines.filter((l) => l.type === "item").length);
    assert.equal(s.done, lines.filter((l) => l.type === "item" && l.checked).length);
    const items = lines.filter((l) => l.type === "item");
    if (items.length) {
      const target = items[toggleIdx % items.length];
      const toggled = lines.map((l) => (l === target ? { ...l, checked: !l.checked } : l));
      const before = out.split("\n");
      const after = m.domain.serializeChecklistMarkdown(toggled).split("\n");
      const diff = before.map((l, i) => (l === after[i] ? 0 : 1)).reduce((a, b) => a + b, 0);
      assert.equal(diff, 1, "toggling one checkbox rewrites exactly one line");
    }
    const h = m.domain.computeChecklistHeight(text);
    assert.ok(h >= 148 && h <= 520, `checklist auto-fit height ${h} out of bounds (0634f60)`);
  }, { runs: 500 });
});

const pathSeg = g.frequency([[5, g.string({ alphabet: "abc中文 _-.", min: 1, max: 6 })], [1, g.elements(["..", ".", "", "C:", "~"])]]);
const rawRelPath = g.tuple(g.elements(["", "/", "//", "\\", "C:\\", " "]), g.array(pathSeg, { min: 1, max: 4 }), g.elements(["/", "\\", "//"]), g.elements(["md", "svg", "html", "htm", "txt", "MD", "pdf"])).map(([pre, segs, sep, ext]) => `${pre}${segs.join(sep)}.${ext}`);

test("[liveFrame + a229c21 partial recovery] live-frame config codec: normalised paths never escape the vault and serialize/parse round-trips", async () => {
  await check("live frame config", g.tuple(rawRelPath, g.bool()), ([raw, placeholder]) => {
    const norm = m.domain.normalizeVaultRelPath(raw);
    if (norm) {
      assert.ok(!norm.startsWith("/") && !/^[A-Za-z]:/.test(norm) && !norm.includes("\\"), norm);
      assert.ok(norm.split("/").every((s) => s && s !== "." && s !== ".."), `traversal segment survived: ${norm}`);
      assert.equal(m.domain.normalizeVaultRelPath(norm), norm, "idempotent");
      const cfg = m.domain.parseLiveFrameConfig(m.domain.serializeLiveFrameConfig({ path: raw, ...(placeholder ? { placeholder } : {}) }));
      assert.ok(cfg);
      assert.equal(cfg.path, norm);
      assert.equal(cfg.format, m.domain.detectLiveFrameFormat(norm));
      assert.equal(Boolean(cfg.placeholder), placeholder);
    } else {
      assert.equal(m.domain.parseLiveFrameConfig(JSON.stringify({ schemaVersion: 1, path: raw })), null, "unsafe path must not yield a config");
    }
  }, { runs: 800 });
});

test("[a229c21 + liveFrame] external Markdown sync: human body is authoritative and managed wrappers are stripped idempotently (partial recovery never duplicates)", async () => {
  const body = g.array(g.frequency([[3, checklistLine], [1, g.elements(["# 内部标题", "", "<!-- other -->", "---"])]]), { max: 6 }).map((ls) => ls.join("\n"));
  const arb = g.tuple(g.option(g.string({ alphabet: "标题Title ", min: 1, max: 8 })), body, g.bool(), g.bool(), g.elements(["note", "checklist"]));
  await check("extract editable source", arb, ([title, text, managedFm, marker, kind]) => {
    const cleanTitle = title?.trim();
    const fm = managedFm ? "---\nyoujula_id: src-1\nkind: note\n---\n" : "";
    const heading = cleanTitle ? `# ${cleanTitle}\n\n` : "";
    const raw = `${fm}${heading}${text}\n${marker ? "\n<!-- youjula:card-end -->\n## 元数据\n- 来源: x\n" : ""}`;
    const first = m.vault.extractEditableSourceFromMarkdown(raw, kind);
    const second = m.vault.extractEditableSourceFromMarkdown(raw.replace(/\n/g, "\r\n"), kind);
    assert.deepEqual(second, first, "CRLF and LF files sync identically");
    assert.ok(!first.text.includes("youjula:card-end"), "managed footer never leaks into the body");
    assert.ok(!first.text.startsWith("---\nyoujula_id"), "managed frontmatter never leaks into the body");
    if (managedFm || marker || kind === "checklist") {
      if (cleanTitle) assert.equal(first.title, cleanTitle);
    } else if (!fm) {
      assert.equal(first.title, undefined, "plain external files keep their heading as body text");
    }
    // Re-wrapping the extracted body and extracting again is a fixed point (no duplicate headings/footers).
    const rewrapped = `${fm}${first.title ? `# ${first.title}\n\n` : ""}${first.text}\n${marker ? "\n<!-- youjula:card-end -->\n" : ""}`;
    assert.deepEqual(m.vault.extractEditableSourceFromMarkdown(rewrapped, kind), first);
  }, { runs: 500 });
});

test("[2b5dd02 titleDrafts] title ACKs never rebind a draft to a replaced placement/source/version; dirty tracks unsaved generations", async () => {
  const card = g.record({ boardId: g.elements(["b1", "b2"]), id: g.elements(["p1", "p2", '["p1"']), sourceId: g.elements(["s1", "s2", ""]), versionId: g.option(g.elements(["v1", "v2"])), kind: g.elements(["note", "link"]) });
  const step = g.frequency([[3, g.tuple(g.constant("edit"), g.string({ max: 6 }))], [2, g.tuple(g.constant("ack"), card, g.int(0, 3), g.option(g.int(0, 3)))]]);
  await check("title draft identity", g.tuple(card, g.int(0, 3), g.array(step, { max: 10 })), ([start, rev, steps]) => {
    const target = { ...start, title: "T", x: 0, y: 0, w: 1, h: 1, text: "", sourceRevision: rev };
    const d = new m.link.TitleDraft(target, rev);
    for (const [kind, a, b, c] of steps) {
      if (kind === "edit") {
        const gen0 = d.generation;
        d.edit(a);
        assert.equal(d.generation, gen0 + 1);
        assert.equal(d.dirty, true);
      } else {
        const before = structuredClone(d.target);
        const beforeRev = d.revision;
        const ackTarget = { ...a, title: "T2", x: 0, y: 0, w: 1, h: 1, text: "", sourceRevision: b };
        d.ack(d.generation, ackTarget, b, c);
        assert.equal(d.dirty, false);
        const sameIdentity = m.link.titleKey(ackTarget) === m.link.titleKey(before) && ackTarget.kind === before.kind && c === b;
        if (sameIdentity) {
          assert.equal(d.error, "");
          assert.equal(d.revision, b);
        } else {
          assert.deepEqual(d.target, before, "identity mismatch must not rebind the draft target");
          assert.equal(d.revision, beforeRev);
          assert.notEqual(d.error, "");
        }
      }
    }
  }, { runs: 500 });
});

// ---------------------------------------------------------------------------
// Hermes Gateway auth probe & secret redaction (e41d9aa, error-redaction.ts)
// ---------------------------------------------------------------------------
const tokenGen = g.string({ alphabet: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._-", min: 4, max: 40 });

test("[e41d9aa error-redaction.ts] sanitizeSecretError removes every configured secret (>= 4 chars, padded or not) from arbitrary error text", async () => {
  const arb = g.tuple(g.array(tokenGen, { min: 1, max: 3 }), g.array(g.frequency([[3, g.unicodeString({ max: 8 })], [2, g.nat(2)]]), { max: 8 }), g.array(g.elements(["", " ", "\n", "\t"]), { min: 3, max: 3 }));
  await check("secret redaction", arb, ([secrets, parts, pads]) => {
    const msg = parts.map((p) => (typeof p === "number" ? secrets[p % secrets.length] : p)).join("");
    const out = m.console.sanitizeSecretError(msg, secrets.map((s, i) => `${pads[i % 3]}${s}${pads[(i + 1) % 3]}`));
    for (const s of secrets) assert.ok(!out.includes(s), `secret ${s} survived in ${JSON.stringify(out)}`);
  }, { runs: 600 });
});

test("[e41d9aa] Hermes Gateway probe: /health is never trusted for auth, Bearer sent iff token, verdict matches the (health, models) status table, token never echoed", async () => {
  const status = g.frequency([[3, g.elements([200, 204, 404])], [2, g.elements([401, 403])], [1, g.elements([301, 418, 500, 502, 503])], [1, g.constant("throw")]]);
  const arb = g.tuple(status, status, g.option(tokenGen), g.elements(["http://127.0.0.1:8642/v1/chat/completions", "http://127.0.0.1:8642/", "http://gw.example:8642/v1"]));
  await check("hermes probe", arb, async ([health, models, token, url]) => {
    const calls = [];
    const http = async (req) => {
      calls.push(req);
      const s = req.url.endsWith("/health") ? health : models;
      if (s === "throw") throw Error(`connect ECONNREFUSED Authorization: Bearer ${token ?? ""} at ${req.url}`);
      return { status: s, headers: {}, body: "{}" };
    };
    const svc = new m.console.AiProviderService({ httpTransport: http, cliRunner: async () => ({ exitCode: 0, stdout: "", stderr: "" }) });
    const settings = { ...m.console.DEFAULT_AI_SETTINGS, provider: "hermes-gateway", hermesGatewayUrl: url, hermesGatewayToken: token ? `  ${token} ` : "" };
    const res = await svc.testConnection(settings);
    for (const c of calls) {
      assert.equal(c.headers.Authorization, token ? `Bearer ${token}` : undefined, "Bearer header iff token configured");
    }
    if (token) assert.ok(!res.detail.includes(token), `token echoed in ${res.detail}`);
    const ok2xx = (s) => typeof s === "number" && s >= 200 && s < 300;
    let expectOk;
    let expectModelsProbe;
    if (health === "throw") {
      expectOk = false;
      expectModelsProbe = false;
    } else if (health === 401 || health === 403) {
      expectOk = false;
      expectModelsProbe = false;
    } else if (health !== 404 && !ok2xx(health)) {
      expectOk = false;
      expectModelsProbe = false;
    } else {
      expectModelsProbe = true;
      if (models === "throw" || models === 401 || models === 403) expectOk = false;
      else if (health === 404) expectOk = ok2xx(models);
      else expectOk = ok2xx(models) || models === 404;
    }
    assert.equal(calls.some((c) => c.url.endsWith("/v1/models")), expectModelsProbe, "auth must be verified on /v1/models whenever /health is up or missing");
    assert.equal(res.ok, expectOk, `health=${health} models=${models} -> ${JSON.stringify(res)}`);
    if ((models === 401 || models === 403) && expectModelsProbe) assert.match(res.detail, /鉴权失败/);
  }, { runs: 500 });
});

// ---------------------------------------------------------------------------
// bb97276 audit fixes: SSE chunking, discussion file names, image scanning
// ---------------------------------------------------------------------------
const sseEvent = g.frequency([
  [5, g.tuple(g.unicodeString({ max: 8 }), g.option(g.elements(["m1", "hermes-agent"]))).map(([content, model]) => `data: ${JSON.stringify({ ...(model ? { model } : {}), choices: [{ delta: { content } }] })}`)],
  [1, g.constant(": keepalive")],
  [1, g.constant("event: message")],
  [1, g.constant("data: {broken json")],
  [1, g.constant("")],
  [1, g.constant("data: [DONE]")],
]);

test("[bb97276] SSE accumulator output is invariant under arbitrary network chunking (LF/CRLF)", async () => {
  const arb = g.tuple(g.array(sseEvent, { max: 12 }), g.elements(["\n", "\r\n"]), g.array(g.nat(400), { max: 10 }));
  await check("sse chunk invariance", arb, ([events, nl, cuts]) => {
    const body = events.join(nl) + nl;
    const whole = new m.console.SseStreamAccumulator();
    whole.push(body);
    whole.flush();
    const points = [...new Set(cuts.map((c) => c % (body.length + 1)))].sort((a, b) => a - b);
    const chunked = new m.console.SseStreamAccumulator();
    let prev = 0;
    for (const p of [...points, body.length]) {
      chunked.push(body.slice(prev, p));
      prev = p;
    }
    chunked.flush();
    assert.deepEqual(
      { text: chunked.text, model: chunked.model, done: chunked.done, events: chunked.eventCount },
      { text: whole.text, model: whole.model, done: whole.done, events: whole.eventCount },
    );
  }, { runs: 600 });
});

test("[bb97276] discussion store maps distinct board ids to distinct, traversal-free JSON files", async () => {
  const boardId = g.frequency([[2, g.string({ alphabet: "abc-_", min: 1, max: 6 })], [2, g.string({ alphabet: "ab/\\. :中_", min: 1, max: 6 })], [1, g.constant("x".repeat(90))], [1, g.constant("x".repeat(91))]]);
  const store = new m.console.DiscussionStore({}, ".obsidian/plugins/youjula-workbench/discussions");
  await check("discussion file names", g.tuple(boardId, boardId), ([a, b]) => {
    const pa = store.getPathForBoard(a);
    const pb = store.getPathForBoard(b);
    for (const p of [pa, pb]) {
      const file = p.slice(".obsidian/plugins/youjula-workbench/discussions/".length);
      assert.match(file, /^[A-Za-z0-9_-]{1,90}\.json$/, p);
    }
    if (a !== b) assert.notEqual(pa, pb, `${JSON.stringify(a)} and ${JSON.stringify(b)} collide`);
  }, { runs: 800 });
});

test("[bb97276] replaceMarkdownImages finds exactly the generated images (balanced parens, quoted titles) and identity replacement is lossless", async () => {
  const alt = g.string({ alphabet: "ab 图", max: 5 });
  const target = g.tuple(g.string({ alphabet: "abc_", min: 1, max: 5 }), g.option(g.constant("_(1)")), g.elements([".png", ".jpg"])).map(([a, b, c]) => a + (b ?? "") + c);
  const title = g.option(g.elements(['"hover (v2)"', "'t'", '"x"']));
  const img = g.tuple(alt, target, title).map(([a, t, ti]) => ({ a, t, md: `![${a}](${t}${ti ? " " + ti : ""})` }));
  const arb = g.array(g.tuple(g.string({ alphabet: "xy \n", max: 4 }), img), { max: 5 });
  await check("markdown image scan", arb, (parts) => {
    const md = parts.map(([pre, i]) => pre + i.md).join("");
    const seen = [];
    const same = m.timeline.replaceMarkdownImages(md, (s) => {
      seen.push(s.target);
      return s.full;
    });
    assert.equal(same, md);
    assert.deepEqual(seen, parts.map(([, i]) => i.t));
  }, { runs: 500 });
});
