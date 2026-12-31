import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

let panels;
let dir;

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "youjula-panels-"));
  const outfile = join(dir, "panels.cjs");
  await build({
    stdin: {
      resolveDir: fileURLToPath(new URL("../src/modules/", import.meta.url)),
      loader: "tsx",
      contents: `
        import { renderToStaticMarkup } from "react-dom/server";
        import { DEFAULT_SETTINGS, setUiLanguage } from "../shared/index.ts";
        import { TimelineCard } from "./timeline/TimelineCard.tsx";
        import { TimelineStageTopbar } from "./timeline/TimelineStageTopbar.tsx";
        import { ConsoleSettingsTab } from "./console/ConsoleSettingsTab.tsx";
        import { ConsoleThreadBar } from "./console/ConsoleThreadBar.tsx";
        export { nextStatus, formatDateHeadingParts } from "./timeline/timeline-inline-markdown.tsx";
        export { buildDailyMemoPath, renderDailyMemoMarkdown } from "./timeline/timeline-model.ts";
        export { SLASH_PROMPTS } from "./console/console-panel-utils.ts";
        export { OPENAI_PRESETS } from "./console/ai-presets.ts";
        export { setUiLanguage };
        export const card = entry => renderToStaticMarkup(<TimelineCard entry={entry} viewMode="list"/>);
        export const filters = () => renderToStaticMarkup(
          <TimelineStageTopbar filter={{search:""}} sidebarOpen viewMode="list" recentHeatCells={[]}/>
        );
        export const settings = () => renderToStaticMarkup(<ConsoleSettingsTab aiSettings={DEFAULT_SETTINGS.ai} />);
        export const thread = title => renderToStaticMarkup(
          <ConsoleThreadBar threads={[{id:"a",title,messages:[]}]} activeThreadId="a"/>
        );
      `,
    },
    platform: "node", format: "cjs", target: "node22", jsx: "automatic", bundle: true, outfile,
  });
  panels = createRequire(import.meta.url)(outfile);
});

after(async () => { if (dir) await rm(dir, { force: true, recursive: true }); });

test("timeline language changes labels and dates without translating content, status keys or file paths", () => {
  const entry = Object.freeze({
    title: "用户原文", bodyMarkdown: "保留 [[笔记]]", path: "日常/笔记.md", status: "仅供参考",
    origin: "daily", timeText: "11:00", tags: [], imagePaths: [],
  });
  const date = new Date(2026, 1, 3, 11, 0, 0);
  const stored = () => [
    panels.buildDailyMemoPath("日常", date, entry.title, entry.bodyMarkdown),
    panels.renderDailyMemoMarkdown({ created: date, title: entry.title, body: entry.bodyMarkdown }),
  ];
  panels.setUiLanguage("zh");
  const baseline = stored();
  assert.match(panels.card(entry), />仅供参考</);
  assert.match(panels.filters(), />参考</);
  assert.match(panels.formatDateHeadingParts("2026-02-03").subLabel, /^2月 · 周二/);
  panels.setUiLanguage("en");
  const html = panels.card(entry);
  assert.match(html, />Reference</);
  assert.match(html, /data-status="仅供参考"/);
  assert.match(html, /用户原文/);
  assert.match(html, /保留/);
  assert.match(html, /Add to canvas/);
  assert.match(panels.filters(), /Search timeline/);
  assert.doesNotMatch(panels.filters(), /\p{Script=Han}/u);
  assert.match(panels.formatDateHeadingParts("2026-02-03").subLabel, /^Feb · Tue/);
  assert.equal(panels.nextStatus(entry.status), "已完成");
  assert.deepEqual(stored(), baseline);
});

test("console settings, quick actions and empty conversation names follow repeated switches", () => {
  const custom = panels.OPENAI_PRESETS.find(p => p.id === "custom");
  const prompt = panels.SLASH_PROMPTS[0];
  for (const language of ["en", "zh", "en"]) {
    panels.setUiLanguage(language);
    const english = language === "en";
    assert.equal(custom.label, english ? "Custom" : "自定义");
    assert.equal(prompt.title, english ? "Summarize" : "提炼要点");
    assert.match(panels.settings(), english ? /Chat model/ : /对话模型/);
    assert.match(panels.thread("默认对话"), english ? /Default chat/ : /默认对话/);
    assert.match(panels.thread("用户自定标题"), /用户自定标题/);
  }
});
