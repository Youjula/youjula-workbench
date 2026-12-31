import assert from "node:assert/strict";
import { test, afterEach } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const { outputFiles } = await build({
  stdin: {
    contents: `
      export * from "./src/shared/index.ts";
      export { isDefaultCardTitle } from "./src/core/shared/domain/model.ts";
      export { compileSpatialArtifactMarkdown } from "./src/core/shared/domain/artifactConvergence.ts";
      export { PALETTE_TOOL_CATALOG } from "./src/modules/canvas/palette-catalog.ts";
      export * from "./src/shared/messages-cards.ts";
      export * from "./src/shared/messages-workspace.ts";
      export * from "./src/shared/messages-canvas.ts";
      export * from "./src/shared/messages-inbox.ts";
      export * from "./src/shared/messages-host.ts";
    `,
    resolveDir: fileURLToPath(new URL("..", import.meta.url)),
  },
  bundle: true, write: false, platform: "browser", format: "esm",
});
const api = await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64"));
afterEach(() => api.setUiLanguage("zh"));

test("auto follows host, manual choices persist, unknown preferences fall back without changing directories", () => {
  for (const lang of ["zh", "zh-CN", "zh_TW", "zh-Hant"]) assert.equal(api.resolveUiLanguage("auto", lang), "zh");
  for (const lang of ["en", "en-GB", "fr", ""]) assert.equal(api.resolveUiLanguage("auto", lang), "en");
  assert.equal(api.resolveUiLanguage("zh", "en-US"), "zh");
  assert.equal(api.resolveUiLanguage("en", "zh"), "en");
  for (const language of ["auto", "en", "zh", "wrong", undefined, 1]) {
    const next = api.normalizeSettings({ language, notesRootDir: "画板/My notes" });
    assert.equal(next.language, ["zh", "en"].includes(language) ? language : "auto");
    assert.equal(next.notesRootDir, "画板/My notes");
  }
});

test("all message catalogs keep placeholders and allow punctuation and braces in user text", () => {
  api.setUiLanguage("en");
  for (const map of [api.canvasMessages, api.inboxMessages, api.workspaceMessages, api.cardsMessages, api.hostMessages]) {
    for (const [key, en] of Object.entries(map)) {
      assert.equal(api.uiText(key), en, key);
      assert.ok(en.trim().length > 0, key);
      assert.equal(key.split("{}").length, en.split("{}").length, key);
    }
  }
  assert.equal(api.uiText("返回「{}」", "未命名 {} $&"), "Back to “未命名 {} $&”");
});

test("language changes refresh cached tool labels once without changing tool IDs or user text", () => {
  const item = api.PALETTE_TOOL_CATALOG.find(item => item.id === "note");
  assert.equal(item.label, "便签");
  const events = [];
  const unsubscribe = api.subscribeUiLanguage(() => events.push(api.getUiLanguage()));
  api.setUiLanguage("en");
  api.setUiLanguage("en");
  assert.equal(item.label, "Note");
  assert.equal(api.isDefaultCardTitle("New note"), true);
  assert.equal(api.isDefaultCardTitle("Checklist"), true);
  assert.equal(api.isDefaultCardTitle("My notes"), false);
  const output = api.compileSpatialArtifactMarkdown({
    boardTitle: "用户资料", frames: [], relations: [],
    cards: [{ kind: "link", id: "L1", title: "原题", link: { originalUrl: "https://example.org", description: "原文" } }],
  });
  assert.match(output.markdown, /## Sources/);
  assert.match(output.markdown, /用户资料/);
  assert.match(output.markdown, /原题/);
  assert.match(output.markdown, /原文/);
  unsubscribe();
  api.setUiLanguage("zh");
  assert.deepEqual(events, ["en"]);
  assert.equal(item.label, "便签");
});
