import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

let temp, api;
const cover = async () => Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

before(async () => {
  temp = await mkdtemp(join(tmpdir(), "youjula-example-languages-"));
  const outfile = join(temp, "examples.mjs");
  await build({
    stdin: {
      contents: `
        export { createDemoData } from "./demo/data.ts";
        export { createExample, EXAMPLES, validateCommand } from "./src/core/domain.ts";
        export { ObsidianWorkspace } from "./src/app/obsidian-workspace.ts";
        export { setUiLanguage } from "./src/shared/index.ts";
      `,
      resolveDir: fileURLToPath(new URL("..", import.meta.url)),
    },
    bundle: true, platform: "browser", format: "esm", outfile,
    plugins: [{
      name: "no-dom-cover",
      setup(b) {
        b.onLoad({ filter: /example-cover\.ts$/ }, () => ({
          contents: `export const renderExampleCover = ${cover};`,
        }));
      },
    }],
  });
  api = await import(pathToFileURL(outfile).href);
});
afterEach(() => api?.setUiLanguage("zh"));
after(async () => { if (temp) await rm(temp, { recursive: true, force: true }); });

async function workspace(store) {
  const w = new api.ObsidianWorkspace(store);
  w.writable = true;
  w.token = store.token;
  w.workspaceId = store.workspaceId;
  await w.refresh();
  w.openBoard(store.snapshot().boards[0].id);
  return w;
}

test("English deep links localize every example without changing keys, layouts or source URLs", async () => {
  for (const item of api.EXAMPLES) {
    api.setUiLanguage("zh");
    assert.match(item.title, /\p{Script=Han}/u);
    const options = { initialKey: item.key };
    const original = (await api.createDemoData(options)).store.snapshot();
    assert.equal(original.boards[0].exampleLanguage, undefined);
    api.setUiLanguage("en");
    const { store } = await api.createDemoData(options);
    const en = store.snapshot();
    assert.equal(en.boards[0].example, item.key);
    assert.equal(en.boards[0].exampleLanguage, "en");
    assert.equal(en.boards[0].title, "Example · " + item.title);
    assert.equal(en.boards[1].exampleLanguage, undefined);
    assert.doesNotMatch(JSON.stringify([
      item, en.boards.map(b => b.title), en.placements.map(p => p.frame?.title),
      en.versions.map(v => [v.title, v.text, v.link?.description, v.link?.previewSource]),
    ]), /\p{Script=Han}/u, item.key);
    const boxes = ({ placements }) => placements.map(({ x, y, w, h }) => [x, y, w, h]);
    assert.deepEqual(boxes(en), boxes(original));
    assert.equal(en.relations.length, original.relations.length);
    assert.equal(en.versions.find(v => v.link).link.originalUrl, original.versions.find(v => v.link).link.originalUrl);
  }
});

test("language changes preserve renamed boards and independent edits across a vault reload", async () => {
  const { store } = await api.createDemoData();
  const w = await workspace(store);
  const zh = w.active;
  const revise = async (title) => {
    const note = w.cards.find(c => c.kind === "note");
    await w.run({ type: "source.update", id: note.sourceId, title, text: title + " draft" });
    await w.run({ type: "board.rename", id: w.active, title });
  };
  await revise("原稿");
  api.setUiLanguage("en");
  assert.equal(w.active, zh);
  await Promise.all([api.createExample(w, cover), api.createExample(w, cover)]);
  const en = w.active;
  assert.notEqual(en, zh, w.error);
  assert.ok(w.cards.some(c => c.title.includes("Editing script")));
  await revise("Edited");
  await store.reload();
  await w.refresh();
  for (const [language, id, title] of [["zh", zh, "原稿"], ["en", en, "Edited"]]) {
    api.setUiLanguage(language);
    await api.createExample(w, () => assert.fail("A saved example must reuse its cover"));
    assert.equal(w.active, id);
    assert.equal(w.state.boards.find(b => b.id === id).title, title);
    assert.ok(w.cards.some(c => c.text === title + " draft"));
  }
  assert.equal(store.snapshot().boards.length, 3);
  assert.equal(store.listAttachments().length, 1);
});

test("only a valid template can request English, and duplicate editions are rejected", async () => {
  api.setUiLanguage("en");
  const { store } = await api.createDemoData();
  const exampleCoverId = store.listAttachments()[0].id;
  function command(extra) {
    return {
      commandId: crypto.randomUUID(), generation: 1, expected: { "board:other": 0 },
      action: { type: "board.create", id: "other", title: "Other", exampleLanguage: "en", ...extra },
    };
  }
  for (const fields of [{}, { exampleCoverId }, { exampleCoverId, exampleKey: "research", exampleLanguage: "fr" }]) {
    assert.throws(() => api.validateCommand(command(fields)), /example language/);
  }
  const before = store.snapshot();
  const duplicate = command({ exampleCoverId, exampleKey: "lunar-podcast" });
  assert.equal((await store.execute(duplicate)).status, "rejected");
  assert.deepEqual(store.snapshot(), before);
});

test("changing the interface while a cover is being drawn cancels that language choice", async () => {
  const { store } = await api.createDemoData();
  const w = await workspace(store);
  const before = store.snapshot();
  await api.createExample(w, async () => {
    api.setUiLanguage("en");
    return cover();
  }, "travel");
  assert.deepEqual(store.snapshot(), before);
  await api.createExample(w, cover, "travel");
  assert.equal(w.state.boards.find(b => b.id === w.active).exampleLanguage, "en");
});
