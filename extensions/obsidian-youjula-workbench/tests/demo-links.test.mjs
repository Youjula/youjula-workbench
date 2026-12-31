import assert from "node:assert/strict";
import { before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

let demo;
before(async () => {
  const { outputFiles } = await build({
    stdin: {
      resolveDir: fileURLToPath(new URL("../", import.meta.url)),
      contents: `export * from "./demo/link-previews.ts";
        export { setUiLanguage } from "./src/shared/index.ts";
        export { validateLink } from "./src/core/domain.ts";`,
    },
    bundle: true, platform: "browser", format: "esm", write: false,
    plugins: [{
      name: "headless-link-art",
      setup(b) {
        b.onLoad({ filter: /link-art\.ts$/ }, () => ({
          contents: `export async function drawLinkCovers(art) {
            return Array.from({length: art === "phases" ? 4 : 1}, (_, i) => Uint8Array.of(1 + i));
          }`,
        }));
      },
    }],
  });
  demo = await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64"));
});

const stub = { putPreviewImage: async bytes => ({ id: String(bytes[0]).repeat(64) }) };

test("sample link metadata is localized at import, retains source spelling, and never claims a fetch", async () => {
  const resolve = demo.demoLinkResolver(stub);
  const samples = demo.linkSamples();
  assert.equal(samples.length, 3);
  for (const sample of samples) {
    const url = sample.originalUrl.replace(/\/$/, "") + "?ref=test#section";
    const link = await resolve(url);
    demo.validateLink(link);
    assert.equal(link.originalUrl, url);
    assert.equal(link.title, sample.title);
    assert.equal(link.description, sample.description);
    assert.equal(link.status, "ready");
    assert.equal(link.fetchedAt, undefined);
    assert.equal(link.coverId, "1".repeat(64));
    if (sample.art === "phases") assert.equal(link.imageIds.length, 4);
    demo.setUiLanguage("en");
    const english = await resolve(url);
    assert.notEqual(english.title, link.title);
    assert.ok(!/\p{Script=Han}/u.test(english.description + english.previewSource + english.title));
    demo.setUiLanguage("zh");
  }
});

test("arbitrary URLs stay editable offline bookmarks, with no credentials, fake article text or query details in the preview", async () => {
  const resolve = demo.demoLinkResolver(stub);
  for (const url of [
    "https://science.nasa.gov.example.org/moon/moon-phases/",
    "https://kyoto.travel/en/another",
    "https://fonts.google.com/specimen/Fraunces2",
    "https://example.org/?value=https://kyoto.travel/en/",
  ]) {
    const card = await resolve(url);
    demo.validateLink(card);
    assert.equal(card.title, new URL(url).hostname);
    assert.equal(card.description, "");
    assert.equal(card.quality, "unknown");
    assert.equal(card.originalUrl, url);
    assert.equal(card.fetchedAt, undefined);
    assert.ok(card.coverId);
  }
  for (const bad of ["javascript:alert(1)", "https://name:pass@example.org", "file:///note", "not a URL"]) {
    await assert.rejects(resolve(bad), /Invalid URL/);
  }
});

test("a failed cover write keeps the bookmark and its localized summary", async () => {
  const resolve = demo.demoLinkResolver({ putPreviewImage: async () => { throw Error("cannot save"); } });
  const sample = demo.linkSamples()[0];
  const card = await resolve(sample.originalUrl);
  demo.validateLink(card);
  assert.equal(card.quality, "partial");
  assert.equal(card.originalUrl, sample.originalUrl);
  assert.equal(card.description, sample.description);
  assert.equal(card.coverId, undefined);
});
