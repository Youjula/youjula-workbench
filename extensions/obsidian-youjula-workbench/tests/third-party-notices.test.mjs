import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { buildDesktopBundles } from "../scripts/desktop-bundles.mjs";
import { bundledPackages, checkedDesktopNoticeComment, noticeComment } from "../scripts/third-party-notices.mjs";

function bundle(entries) {
  const inputs = Object.fromEntries(Object.entries(entries).map(([path, bytesInOutput]) => [path, { bytesInOutput }]));
  return { metafile: { outputs: { out: { inputs } } } };
}

test("desktop notices count emitted JS, nested packages and scoped CSS once across platforms", () => {
  const js = bundle({
    "src/main.ts": 10,
    "node_modules/x/index.js": 20,
    "node_modules/x/util.js": 30,
    "node_modules/x/node_modules/@org/a/lib/index.js": 1,
    "node_modules/dead/index.js": 0,
  });
  const css = bundle({
    "src/core/styles/xyflow-scoped.css": 200,
    "node_modules\\@org\\b\\styles.css": 12,
    "node_modules/x/base.css": 10,
  });
  assert.deepEqual(bundledPackages([js, css]), [
    "node_modules/@org/b", "node_modules/@xyflow/react", "node_modules/x", "node_modules/x/node_modules/@org/a",
  ]);
  assert.throws(() => bundledPackages([bundle({ "../external/lib.js": 1 })]), /Unexpected desktop input/);
});

test("notice comments keep all JavaScript line breaks and block comment markers inert", () => {
  const comment = noticeComment("license */\r\none\rtwo\u2028three\u2029four\nfive");
  assert.equal(comment, "\n// license */\n// one\n// two\n// three\n// four\n// five\n");
});

test("a different desktop dependency set requires a notice update", async () => {
  const partial = bundle({ "node_modules/react/index.js": 10 });
  await assert.rejects(checkedDesktopNoticeComment([partial]), /THIRD_PARTY_NOTICES.txt is out of date/);
});

test("desktop notices match production inputs and retain licenses and attributions", async () => {
  const builds = await buildDesktopBundles({ write: false });
  const comment = await checkedDesktopNoticeComment(builds);
  const file = await readFile(new URL("../THIRD_PARTY_NOTICES.txt", import.meta.url), "utf8");
  assert.equal(comment, noticeComment(file));
  assert.match(comment, /@xyflow\/react@/);
  assert.match(comment, /Lucide Contributors/);
  assert.match(comment, /for portions derived from Feather/);
  assert.match(comment, /Robert Penner/);
  assert.doesNotMatch(comment, /^\/\/ (?:obsidian|playwright-core|esbuild|typescript)@/m);
});
