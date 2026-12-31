import { pngChunk } from "../tests/lib/png-chunk.mjs";
/**
 * Automated Playwright end-to-end verification for Stage 4A Timeline
 * against an isolated Obsidian 1.12.7 host on `--remote-debugging-port=19225`.
 */
import assert from "node:assert/strict";
import { readdir, readFile, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";
import { chromium } from "playwright-core";
import { resolveCdpConfig } from "./lib/cdp-helpers.mjs";

if (process.argv.length !== 3 || process.argv[2] !== "--enable-host") {
  throw Error("Explicit --enable-host flag required");
}

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const {
  expectedVault,
  evidenceDir,
  dailyRootDir,
  attachmentsDir,
  statePath,
  cdpUrl,
} = resolveCdpConfig(root);

/** Build a valid RGB gradient PNG buffer (purple -> pink) matching Workbench signature palette. */
function makeSignaturePng(width = 160, height = 96) {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (width * 3 + 1);
    raw[rowStart] = 0;
    for (let x = 0; x < width; x++) {
      const t = (x + y) / (width + height);
      const px = rowStart + 1 + x * 3;
      raw[px] = Math.round(99 + (236 - 99) * t);
      raw[px + 1] = Math.round(102 + (72 - 102) * t);
      raw[px + 2] = Math.round(241 + (153 - 241) * t);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2; // RGB
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    sig,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

async function listMarkdownRecursive(dir) {
  const out = [];
  let entries = [];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const ent of entries) {
    const full = resolve(dir, ent.name);
    if (ent.isDirectory()) {
      out.push(...(await listMarkdownRecursive(full)));
    } else if (ent.isFile() && ent.name.endsWith(".md")) {
      out.push(full);
    }
  }
  return out;
}

const browser = await chromium.connectOverCDP(cdpUrl);
const pageErrors = [];
const consoleErrors = [];

try {
  const ctx = browser.contexts()[0];
  let page = ctx.pages().find((p) => p.url().startsWith("app://obsidian.md/"));
  for (let i = 0; i < 20 && !page; i++) {
    await new Promise((r) => setTimeout(r, 250));
    page = ctx.pages().find((p) => p.url().startsWith("app://obsidian.md/"));
  }
  assert.ok(page, "Expected Obsidian app://obsidian.md/ window");

  page.on("pageerror", (err) => pageErrors.push(err.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });

  const vaultPath = (
    await page.evaluate(() => app.vault.adapter.basePath)
  ).replaceAll("\\", "/");
  assert.equal(
    vaultPath.toLowerCase(),
    expectedVault.toLowerCase(),
    `Refusing unexpected vault: ${vaultPath}`,
  );

  await page.waitForFunction(
    () => Boolean(window.app?.plugins?.plugins?.["youjula-workbench"]),
    null,
    { timeout: 15000 },
  );

  // Ensure Electron window uses comfortable wide viewport so Design 02 left rail + 2-3 col Masonry show cleanly.
  await page.evaluate(() => {
    try {
      window.moveTo(40, 30);
      window.resizeTo(1480, 920);
    } catch {}
  });
  await page.waitForTimeout(250);

  // Ensure workbench board is seeded before opening Timeline.
  await page.evaluate(() =>
    window.app.commands.executeCommandById("youjula-workbench:open-youjula-workbench"),
  );
  await page.locator(".youjula-workbench-root .react-flow__node").first().waitFor({
    state: "visible",
    timeout: 15000,
  });

  // 1) Open Stage 4A Timeline ItemView
  await page.evaluate(() =>
    window.app.commands.executeCommandById("youjula-workbench:open-youjula-timeline"),
  );
  const tlRoot = page.locator(".youjula-timeline-root");
  await tlRoot.waitFor({ state: "visible", timeout: 15000 });
  await tlRoot.locator(".yj-tl-card").first().waitFor({ state: "visible", timeout: 15000 });
  await page.waitForTimeout(400);

  // Verify zero banned UI emojis and clean Obsidian form/button reset
  const uiChecks = await page.evaluate(() => {
    const rootEl = document.querySelector(".youjula-timeline-root");
    const text = rootEl?.textContent ?? "";
    const banned = ["📌", "📍", "🔗", "📝", "📅", "☀️", "🌙", "✅", "⛔", "✨"];
    const foundBanned = banned.filter((g) => text.includes(g));
    const viewContent = document.querySelector(
      '.workspace-leaf-content[data-type="youjula-timeline"] .view-content',
    );
    const vcStyle = viewContent ? getComputedStyle(viewContent) : null;
    const pill = rootEl?.querySelector(".yj-pill-btn");
    const pillStyle = pill ? getComputedStyle(pill) : null;
    const calDays = rootEl?.querySelectorAll(".yj-cal-day:not(.empty)").length ?? 0;
    return {
      foundBanned,
      viewPadding: vcStyle?.paddingTop,
      pillShadow: pillStyle?.boxShadow,
      calDays,
      cardCount: rootEl?.querySelectorAll(".yj-tl-card").length ?? 0,
    };
  });
  assert.deepEqual(uiChecks.foundBanned, [], `Unexpected system emoji in UI: ${uiChecks.foundBanned}`);
  assert.equal(uiChecks.viewPadding, "0px");
  assert.equal(uiChecks.pillShadow, "none");
  assert.ok(uiChecks.calDays >= 28 && uiChecks.calDays <= 31, `Invalid calendar days: ${uiChecks.calDays}`);
  assert.ok(uiChecks.cardCount >= 4, `Expected indexed starter board entries, got ${uiChecks.cardCount}`);

  // 2) Open collapsible Writing Sheet & create a new Daily Memo with title, tags, location, pin, and PNG attachment
  const memoTitle = "阶段4A 实机时间轴记录";
  const memoBody = "在 Obsidian 原生视图里记录灵感 [[WELCOME]]，随后一键送到画布连线整理。";
  const triggerBtn = tlRoot.locator(".yj-composer-trigger");
  if (await triggerBtn.isVisible()) {
    await triggerBtn.click();
  }
  await tlRoot.getByRole("button", { name: "标题" }).click();
  await tlRoot.getByPlaceholder("可选标题（留空将自动取正文首行命名文件）").fill(memoTitle);
  await tlRoot.locator("textarea.yj-composer-textarea").fill(memoBody);
  await tlRoot.getByRole("button", { name: "标签" }).click();
  await tlRoot.getByLabel("输入标签").fill("阶段4A 日常");
  await tlRoot.getByRole("button", { name: "地点" }).click();
  await tlRoot.getByLabel("输入地点").fill("书房");
  await tlRoot.locator(".yj-composer-tools").getByRole("button", { name: "置顶" }).click();

  await tlRoot.locator('input[type="file"]').setInputFiles({
    name: "timeline-capture-sample.png",
    mimeType: "image/png",
    buffer: makeSignaturePng(),
  });
  await tlRoot.locator(".yj-composer-thumb img").waitFor({ state: "visible", timeout: 5000 });

  await tlRoot.getByRole("button", { name: "存入 Vault" }).click();
  const memoCard = tlRoot.locator(".yj-tl-card", { hasText: memoTitle }).first();
  await memoCard.waitFor({ state: "visible", timeout: 10000 });
  await memoCard.locator(".yj-tl-gallery img").first().waitFor({ state: "visible", timeout: 10000 });
  await page.waitForFunction(
    (title) => {
      const card = [...document.querySelectorAll(".youjula-timeline-root .yj-tl-card")].find(
        (el) => el.textContent?.includes(title),
      );
      const imgs = [...(card?.querySelectorAll(".yj-tl-gallery img") ?? [])];
      return imgs.length === 1 && imgs[0].complete && imgs[0].naturalWidth > 0;
    },
    memoTitle,
    { timeout: 10000 },
  );

  // Verify readable daily markdown file & attachment on disk
  const dailyFiles = await listMarkdownRecursive(dailyRootDir);
  const memoFile = dailyFiles.find((p) => p.includes(memoTitle));
  assert.ok(memoFile, `Expected readable daily markdown file for ${memoTitle}`);
  assert.ok(!/\([0-9a-f]{8}\)\.md$/i.test(memoFile), `Unexpected UUID filename: ${memoFile}`);
  const memoDiskBefore = await readFile(memoFile, "utf8");
  assert.match(memoDiskBefore, /^pinned: true$/m);
  assert.match(memoDiskBefore, /^location: "书房"$/m);
  assert.match(memoDiskBefore, /attachments\/[a-f0-9]{64}\.png/);

  const shotListPath = resolve(evidenceDir, "06-timeline-list.png");
  await page.screenshot({ path: shotListPath });

  // 3) Image Lightbox open + Escape close
  const leafBeforeThumb = await page.evaluate(
    () => window.app?.workspace?.activeLeaf?.view?.getViewType?.() ?? null,
  );
  await memoCard.locator(".yj-tl-thumb").first().click();
  await page.locator(".yj-lightbox").waitFor({ state: "visible", timeout: 5000 });
  const leafDuringLightbox = await page.evaluate(
    () => window.app?.workspace?.activeLeaf?.view?.getViewType?.() ?? null,
  );
  await page.keyboard.press("Escape");
  await page.locator(".yj-lightbox").waitFor({ state: "hidden", timeout: 5000 });

  // Ensure timeline leaf stays active if Obsidian shifted focus during modal close
  const leafAfterLightbox = await page.evaluate(
    () => window.app?.workspace?.activeLeaf?.view?.getViewType?.() ?? null,
  );
  if (leafAfterLightbox !== "youjula-timeline") {
    throw Error(
      `Active leaf switched unexpectedly: before=${leafBeforeThumb}, during=${leafDuringLightbox}, after=${leafAfterLightbox}`,
    );
  }

  // 4) Switch to Firefly Masonry 2-column grid and assert side-by-side columns
  await tlRoot.locator('.yj-seg-btn[data-view-mode="masonry"]').click();
  const col0 = tlRoot.locator(".yj-feed.masonry .yj-masonry-col").nth(0);
  const col1 = tlRoot.locator(".yj-feed.masonry .yj-masonry-col").nth(1);
  await col1.waitFor({ state: "visible", timeout: 5000 });
  const box0 = await col0.boundingBox();
  const box1 = await col1.boundingBox();
  assert.ok(box0 && box1 && box1.x > box0.x + 150, `Expected 2 side-by-side masonry columns, got ${JSON.stringify({ box0, box1 })}`);
  await page.waitForTimeout(300);
  const shotMasonryPath = resolve(evidenceDir, "07-timeline-masonry.png");
  await page.screenshot({ path: shotMasonryPath });

  // Switch back to List view and cycle memo status to "已完成"
  await tlRoot.locator('.yj-seg-btn[data-view-mode="list"]').click();
  await memoCard.waitFor({ state: "visible", timeout: 5000 });
  const statusBtn = memoCard.locator(".yj-status-badge[data-status]");
  for (let i = 0; i < 4; i++) {
    const cur = await statusBtn.getAttribute("data-status");
    if (cur === "已完成") break;
    await statusBtn.click();
    await page.waitForTimeout(250);
  }
  assert.equal(await statusBtn.getAttribute("data-status"), "已完成");
  const memoDiskUpdated = await readFile(memoFile, "utf8");
  assert.match(memoDiskUpdated, /^status: "已完成"$/m);
  assert.ok(memoDiskUpdated.includes(memoBody));

  // 5) Send daily memo to Workbench Canvas -> assert new card appears and daily note stays untouched
  const beforeDiskState = JSON.parse(await readFile(statePath, "utf8"));
  const beforeCount = beforeDiskState.snapshot.placements.length;
  await memoCard.getByRole("button", { name: "放到画布" }).click();

  const wbRoot = page.locator(".youjula-workbench-root");
  await wbRoot.waitFor({ state: "visible", timeout: 10000 });
  await wbRoot.getByText(memoTitle).first().waitFor({ state: "visible", timeout: 10000 });

  const afterDiskState = JSON.parse(await readFile(statePath, "utf8"));
  assert.equal(afterDiskState.snapshot.placements.length, beforeCount + 1);
  assert.equal(await readFile(memoFile, "utf8"), memoDiskUpdated, "Original daily markdown must stay untouched");

  // Fit canvas cleanly so the newly sent note card is clearly framed
  await wbRoot.getByRole("button", { name: "适配全部" }).click();
  await page.waitForTimeout(450);
  const shotToCanvasPath = resolve(evidenceDir, "08-timeline-to-canvas.png");
  await page.screenshot({ path: shotToCanvasPath });

  // 6) Return to Timeline -> "打开笔记" opens daily markdown note cleanly even after plugin disable
  await page.evaluate(() =>
    window.app.commands.executeCommandById("youjula-workbench:open-youjula-timeline"),
  );
  await tlRoot.waitFor({ state: "visible", timeout: 10000 });
  await memoCard.getByRole("button", { name: "打开笔记" }).click();
  await page.waitForFunction(
    (title) =>
      window.app?.workspace?.activeLeaf?.view?.getViewType?.() === "markdown" &&
      Boolean(window.app?.workspace?.activeLeaf?.view?.file?.path?.includes(title)),
    memoTitle,
    { timeout: 10000 },
  );

  // Disable plugin -> confirm daily markdown & relative image remain readable in Obsidian preview
  await page.evaluate(async () => {
    for (const type of ["youjula-workbench", "youjula-timeline"]) {
      for (const leaf of window.app.workspace.getLeavesOfType(type)) {
        leaf.detach();
      }
    }
    await window.app.plugins.disablePlugin("youjula-workbench");
  });
  await page.waitForTimeout(400);
  await page.evaluate(() => {
    const view = window.app.workspace.activeLeaf?.view;
    if (view?.getMode?.() !== "preview") {
      window.app.commands.executeCommandById("markdown:toggle-preview");
    }
  });
  await page.waitForFunction(
    (title) => {
      const pv = document.querySelector(".workspace-leaf.mod-active .markdown-preview-view");
      const imgs = [...(pv?.querySelectorAll("img") ?? [])];
      return Boolean(pv?.textContent?.includes(title)) && imgs.length >= 1 && imgs[0].complete && imgs[0].naturalWidth > 0;
    },
    memoTitle,
    { timeout: 10000 },
  );

  // Re-enable plugin & reopen Timeline to verify persistence
  await page.evaluate(async () => {
    await window.app.plugins.enablePlugin("youjula-workbench");
  });
  await page.waitForFunction(
    () => Boolean(window.app?.plugins?.plugins?.["youjula-workbench"]),
    null,
    { timeout: 15000 },
  );
  await page.evaluate(() =>
    window.app.commands.executeCommandById("youjula-workbench:open-youjula-timeline"),
  );
  await tlRoot.waitFor({ state: "visible", timeout: 15000 });
  await tlRoot.locator(".yj-tl-card", { hasText: memoTitle }).first().waitFor({
    state: "visible",
    timeout: 10000,
  });

  const attCount = (await readdir(attachmentsDir)).length;
  assert.ok(attCount >= 6, `Expected attachment saved on disk, total attachments=${attCount}`);
  assert.equal(await stat(memoFile).then((s) => s.isFile()), true);
  assert.equal(pageErrors.length, 0, `Page errors: ${pageErrors.join("; ")}`);
  assert.equal(consoleErrors.length, 0, `Console errors: ${consoleErrors.join("; ")}`);

  console.log(
    JSON.stringify(
      {
        status: "PASS",
        vaultPath,
        memoFile: memoFile.replaceAll("\\", "/"),
        attachmentsCount: attCount,
        screenshots: [shotListPath, shotMasonryPath, shotToCanvasPath].map((p) =>
          p.replaceAll("\\", "/"),
        ),
        pageErrors,
        consoleErrors,
      },
      null,
      2,
    ),
  );
} catch (err) {
  try {
    const pages = browser.contexts()[0]?.pages() ?? [];
    const obsidianPage = pages.find((p) => p.url().startsWith("app://obsidian.md/"));
    if (obsidianPage) {
      await obsidianPage.screenshot({
        path: resolve(evidenceDir, "debug-timeline-failure.png"),
      });
    }
  } catch {}
  throw err;
} finally {
  await browser.close();
}
