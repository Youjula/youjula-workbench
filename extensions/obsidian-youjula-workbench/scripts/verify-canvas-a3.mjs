/**
 * Automated Playwright end-to-end verification for Stage 4C A3 Floating Command Island Canvas
 * (frosted HUD, restored VIEW & Settings, hideable bottom palette, smart plain-text paste,
 * and bidirectional Canvas <-> 待整理 drag-and-drop) against isolated Obsidian 1.12.7 on port 19225.
 */
import assert from "node:assert/strict";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import {
  assertExpandedDialogGeometry,
  resolveCdpConfig,
} from "./lib/cdp-helpers.mjs";

if (process.argv.length !== 3 || process.argv[2] !== "--enable-host") {
  throw Error("Explicit --enable-host flag required");
}

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const {
  expectedVault,
  vaultDir,
  vaultName,
  evidenceDir,
  m3ShotDir,
  statePath,
  dataJsonPath,
  dailyRootDir,
  cdpUrl,
} = resolveCdpConfig(root);

const browser = await chromium.connectOverCDP(cdpUrl);
const pageErrors = [];
const consoleErrors = [];

async function readDiskState() {
  // The adapter can briefly truncate state.json during a drag save. Re-read
  // only an empty file, never accept a malformed or missing snapshot.
  let raw = await readFile(statePath, "utf8");
  for (let retry = 0; raw.length === 0 && retry < 10; retry++) {
    await new Promise(resolve => setTimeout(resolve, 50));
    raw = await readFile(statePath, "utf8");
  }
  return JSON.parse(raw);
}

async function readPluginData() {
  return JSON.parse(await readFile(dataJsonPath, "utf8"));
}

async function setClipboardText(page, text) {
  await page.evaluate((value) => {
    const req = globalThis.require;
    const electron = req?.("electron");
    if (electron?.clipboard) {
      electron.clipboard.writeText(value);
      return;
    }
    return navigator.clipboard.writeText(value);
  }, text);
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

async function findBlankPanePoint(
  page,
  paneBox,
  maxX = paneBox.x + paneBox.width - 12,
  minX = paneBox.x + 12,
) {
  const xRatios = [0.12, 0.22, 0.35, 0.5, 0.65, 0.8, 0.9];
  const yRatios = [0.16, 0.28, 0.45, 0.62, 0.78, 0.88];
  const candidates = [];
  for (const fy of yRatios) {
    const y = paneBox.y + Math.round(paneBox.height * fy);
    for (const fx of xRatios) {
      const x = paneBox.x + Math.round(paneBox.width * fx);
      if (x >= minX && x <= maxX) candidates.push({ x, y });
    }
  }
  if (candidates.length > 0) {
    const found = await page.evaluate((pts) => {
      const guardSelector =
        ".nopan, .nowheel, .react-flow__node, .yj-cmd-console, .yj-a3-palette, .yj-a3-island, .yj-a3-nav, .yj-trash-pill, .yj-unsorted-tray";
      for (const pt of pts) {
        const el = document.elementFromPoint(pt.x, pt.y);
        if (!el) continue;
        const pane = el.closest(".youjula-workbench-root .react-flow__pane");
        if (!pane) continue;
        if (el.closest(guardSelector) === null) return pt;
      }
      return null;
    }, candidates);
    if (found) return found;
  }
  return {
    x: Math.max(minX, Math.min(maxX, paneBox.x + Math.round(paneBox.width * 0.35))),
    y: paneBox.y + Math.round(paneBox.height * 0.45),
  };
}

async function ensureNodeClearOfTray(page, wbRoot, nodeLocator, tray) {
  let trayBox = await tray.boundingBox();
  assert.ok(trayBox);
  const paletteBox = await wbRoot.locator(".yj-a3-palette").boundingBox();
  let box = await nodeLocator.boundingBox();
  assert.ok(box);
  let didPan = false;
  for (let attempt = 0; attempt < 3 && box.x + 28 >= trayBox.x - 16; attempt++) {
    const paneBox = await wbRoot.locator(".react-flow__pane").boundingBox();
    assert.ok(paneBox);
    const maxX = Math.max(paneBox.x + 40, trayBox.x - 40);
    const preferredMinX = Math.min(maxX - 20, paneBox.x + 240);
    const p = await findBlankPanePoint(page, paneBox, maxX, preferredMinX);
    const desiredShift = Math.min(520, Math.max(220, Math.ceil(box.x + 140 - trayBox.x + 120)));
    const availableShift = Math.max(120, p.x - (paneBox.x + 20));
    const shift = Math.min(desiredShift, availableShift);
    await page.mouse.move(p.x, p.y);
    await page.mouse.down({ button: "middle" });
    await page.mouse.move(p.x - shift, p.y, { steps: 10 });
    await page.mouse.up({ button: "middle" });
    await page.waitForTimeout(150);
    didPan = true;
    box = await nodeLocator.boundingBox();
    assert.ok(box);
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    const paneBox = await wbRoot.locator(".react-flow__pane").boundingBox();
    assert.ok(paneBox);
    const minSafeX = paletteBox ? paletteBox.x + paletteBox.width + 20 : paneBox.x + 96;
    if (box.x + 28 > minSafeX) break;
    const rightLimit = Math.max(minSafeX + 40, trayBox.x - 240);
    const p = await findBlankPanePoint(page, paneBox, rightLimit, paneBox.x + 16);
    const desiredShift = Math.min(480, Math.max(200, Math.ceil(minSafeX - (box.x + 28) + 80)));
    const availableShift = Math.max(120, trayBox.x - 40 - p.x);
    const shift = Math.min(desiredShift, availableShift);
    await page.mouse.move(p.x, p.y);
    await page.mouse.down({ button: "middle" });
    await page.mouse.move(p.x + shift, p.y, { steps: 10 });
    await page.mouse.up({ button: "middle" });
    await page.waitForTimeout(150);
    didPan = true;
    box = await nodeLocator.boundingBox();
    assert.ok(box);
  }
  if (didPan && !(await tray.isVisible())) {
    await wbRoot.locator(".yj-unsorted-trigger-fixed").click();
    await tray.waitFor({ state: "visible", timeout: 4000 });
    trayBox = await tray.boundingBox();
    assert.ok(trayBox);
    box = await nodeLocator.boundingBox();
    assert.ok(box);
  }
  return { nodeBox: box, trayBox };
}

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

  await page.evaluate(() => {
    try {
      window.moveTo(40, 30);
      window.resizeTo(1480, 920);
    } catch {}
  });
  await page.waitForTimeout(250);

  await page.evaluate(() =>
    window.app.commands.executeCommandById("youjula-workbench:open-workbench"),
  );

  const wbRoot = page.locator(".youjula-workbench-root");
  await wbRoot.waitFor({ state: "visible", timeout: 15000 });
  await wbRoot.locator(".yj-a3-island").waitFor({ state: "visible", timeout: 10000 });
  await wbRoot.locator(".yj-a3-palette").waitFor({ state: "visible", timeout: 10000 });
  await wbRoot.locator(".yj-a3-nav").waitFor({ state: "visible", timeout: 10000 });
  await page.waitForTimeout(400);

  // 1) Confirm A3 shell hygiene: zero legacy director-toggle, zero visible bottom watermark, zero banned UI emojis, frosted glass active
  const chromeAudit = await page.evaluate(() => {
    const rootEl = document.querySelector(".youjula-workbench-root");
    const island = rootEl?.querySelector(".yj-a3-island");
    const palette = rootEl?.querySelector(".yj-a3-palette");
    const hint = rootEl?.querySelector(".image-import-hint");
    const hintDisplay = hint ? getComputedStyle(hint).display : "none";
    const banned = ["📌", "📍", "🔗", "📝", "📅", "☀️", "🌙", "✅", "⛔", "✨"];
    const foundBanned = banned.filter((g) => (rootEl?.textContent ?? "").includes(g));
    return {
      hasDirector: Boolean(rootEl?.querySelector(".director-toggle")),
      hasDropRing: Boolean(rootEl?.querySelector(".yj-drop-ring")),
      hasSaveChip: Boolean(rootEl?.querySelector(".yj-save-chip")),
      hintDisplay,
      foundBanned,
      islandBackdrop: island ? getComputedStyle(island).backdropFilter : "",
      paletteBackdrop: palette ? getComputedStyle(palette).backdropFilter : "",
    };
  });
  assert.equal(chromeAudit.hasDirector, false, "Legacy director-toggle must be removed");
  assert.equal(chromeAudit.hasDropRing, false, "Duplicate yj-drop-ring must be removed");
  assert.equal(chromeAudit.hasSaveChip, false, "Flickering steady-state save chip must be removed");
  assert.equal(chromeAudit.hintDisplay, "none", "Legacy image-import-hint must be hidden");
  assert.deepEqual(chromeAudit.foundBanned, [], `Unexpected emojis: ${chromeAudit.foundBanned}`);
  assert.match(chromeAudit.islandBackdrop, /blur/i);
  assert.match(chromeAudit.paletteBackdrop, /blur/i);

  await wbRoot.getByRole("button", { name: "适配全部" }).click();
  await page.waitForTimeout(350);
  const shotOverview = resolve(evidenceDir, "12-canvas-a3-overview.png");
  await page.screenshot({ path: shotOverview });

  const initialDisk = await readDiskState();
  const initialTrash = initialDisk.trashedPlacements ?? [];
  assert.equal(
    initialTrash.some((t) => t.sourceKind === "frame"),
    false,
    "Prior verify-host Ctrl+Shift+G ungroup must NOT pollute trashedPlacements",
  );

  // Confirm zero on-card delete clutter (`放入垃圾桶`), Phase 3A vertical spine & top-right U1 trigger geometry
  const cardTextsAudit = await page.evaluate(() => {
    const cards = [...document.querySelectorAll(".youjula-workbench-root .react-flow__node")];
    return cards.some((n) => (n.textContent ?? "").includes("放入垃圾桶"));
  });
  assert.equal(cardTextsAudit, false, "Canvas cards must stay completely clean without '放入垃圾桶' text");

  const paletteBox = await wbRoot.locator(".yj-a3-palette").boundingBox();
  const navBox = await wbRoot.locator(".yj-a3-nav").boundingBox();
  const trashBox = await wbRoot.locator(".yj-trash-pill").boundingBox();
  const islandBox = await wbRoot.locator(".yj-a3-island").boundingBox();
  const fixedUnsortedBox = await wbRoot.locator(".yj-unsorted-trigger-fixed").boundingBox();
  assert.ok(paletteBox && navBox && trashBox && islandBox && fixedUnsortedBox, "Expected HUD bounding boxes");
  for (const label of ["便签", "待办", "嵌入文件", "链接", "分栏"]) {
    await wbRoot.locator(`.yj-a3-palette button[aria-label="${label}"]`).waitFor({ state: "visible", timeout: 3000 });
  }
  assert.equal(
    await wbRoot.locator('.console.yj-cmd-console:not(.collapsed):not([aria-hidden="true"])').count(),
    0,
    "AI Console should start collapsed by default on fresh board",
  );
  assert.ok(
    paletteBox.height >= 160 && paletteBox.width >= 54 && paletteBox.width <= 72,
    `Expected vertical icon+label left spine (~60px wide), got ${JSON.stringify(paletteBox)}`,
  );
  assert.ok(
    paletteBox.y + paletteBox.height < trashBox.y,
    `Left spine (${paletteBox.y}+${paletteBox.height}) overlaps bottom-left trash (${trashBox.y})`,
  );
  assert.ok(
    trashBox.x + trashBox.width < navBox.x,
    `Bottom-left trash overlaps bottom-right nav`,
  );
  assert.ok(
    fixedUnsortedBox.x >= islandBox.x + islandBox.width,
    "Fixed U1 待整理 trigger must sit to the right of top-center island",
  );

  // 2) Verify hover-only collapse capsule above left spine + `[` shortcut + Scheme A Library customization
  const hideBtnHiddenByDefault = await wbRoot.locator(".yj-spine-collapse-bridge").evaluate((el) =>
    getComputedStyle(el).pointerEvents,
  );
  assert.equal(hideBtnHiddenByDefault, "none", "Spine collapse pill must stay invisible & non-blocking until hovered");
  await wbRoot.locator(".yj-spine-wrap").hover();
  await page.waitForTimeout(200);
  await wbRoot.getByRole("button", { name: "隐藏工具盘" }).click();
  const unfoldBtn = wbRoot.getByRole("button", { name: "展开工具盘" });
  await unfoldBtn.waitFor({ state: "visible", timeout: 3000 });
  const regionBox = await wbRoot.locator(".canvas-region").boundingBox();
  const unfoldBox = await unfoldBtn.boundingBox();
  assert.ok(
    regionBox &&
      unfoldBox &&
      unfoldBox.x >= regionBox.x &&
      unfoldBox.y >= regionBox.y &&
      unfoldBox.x + unfoldBox.width <= regionBox.x + regionBox.width &&
      unfoldBox.y + unfoldBox.height <= regionBox.y + regionBox.height,
    `Unfold button must stay visible inside canvas-region viewport, got unfold=${JSON.stringify(unfoldBox)} region=${JSON.stringify(regionBox)}`,
  );
  await unfoldBtn.click();
  await wbRoot.locator(".yj-a3-palette").waitFor({ state: "visible", timeout: 3000 });
  await wbRoot.locator(".react-flow__pane").click({ position: { x: 110, y: 110 } });
  await page.keyboard.press("[");
  await unfoldBtn.waitFor({ state: "visible", timeout: 3000 });
  await page.keyboard.press("[");
  await wbRoot.locator(".yj-a3-palette").waitFor({ state: "visible", timeout: 3000 });

  // Open Scheme A Component Library, confirm legacy Cast is hidden, customize pinned tool (`frame`), verify data.json persistence, restore default
  await wbRoot.locator(".yj-a3-lib-btn").click();
  const libPop = wbRoot.locator(".yj-library-pop");
  await libPop.waitFor({ state: "visible", timeout: 3000 });
  assert.equal(await libPop.getByText("角色卡").count(), 0, "Legacy Cast creation must stay hidden in Library");
  await libPop.getByRole("button", { name: "自定义" }).click();
  const frameSwitch = libPop.getByRole("switch", { name: "左侧栏显示分组框" });
  await frameSwitch.click();
  await page.waitForTimeout(300);
  await wbRoot.locator('.yj-a3-palette button[aria-label="分组"]').waitFor({ state: "visible", timeout: 3000 });
  const customData = await readPluginData();
  assert.equal(customData.pinnedPaletteCustomized, true);
  assert.ok(customData.pinnedPaletteTools?.includes("frame"));
  const shotSchemeALib = resolve(evidenceDir, "19-phase3a-scheme-a-library.png");
  await page.screenshot({ path: shotSchemeALib });
  await libPop.getByRole("button", { name: "恢复默认" }).click();
  await page.waitForTimeout(250);
  await libPop.getByRole("button", { name: "完成" }).click();
  await wbRoot.locator(".yj-a3-lib-btn").click();
  await libPop.waitFor({ state: "hidden", timeout: 3000 });

  // 3) Verify redesigned content-type VIEW layers + Solo + Full restore
  await wbRoot.getByRole("button", { name: "视图" }).click();
  const viewMenu = wbRoot.locator(".view-menu");
  await viewMenu.waitFor({ state: "visible", timeout: 3000 });
  await viewMenu.getByText("专注模式").waitFor({ state: "visible", timeout: 3000 });
  await viewMenu.getByText("幽灵显影").waitFor({ state: "visible", timeout: 3000 });
  for (const label of ["便签与待办", "网页链接", "图片与媒体", "AI 摘录", "分组与分栏", "子画板"]) {
    await viewMenu.getByText(label).waitFor({ state: "visible", timeout: 3000 });
  }
  const viewText = (await viewMenu.textContent()) ?? "";
  assert.equal(viewText.includes("未接入"), false, "VIEW menu must not contain legacy '未接入' placeholders");
  assert.equal(viewText.includes("演员与角色"), false, "VIEW menu must not contain legacy '演员与角色'");
  const viewMenuMetrics = await viewMenu.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { height: r.height, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight };
  });
  assert.ok(
    viewMenuMetrics.height >= 240 && viewMenuMetrics.scrollHeight <= viewMenuMetrics.clientHeight + 2,
    `Expected full unclipped .view-menu (>=240px), got ${JSON.stringify(viewMenuMetrics)}`,
  );
  const shotViewMenu = resolve(evidenceDir, "15-canvas-a3-view-menu.png");
  await page.screenshot({ path: shotViewMenu });

  await viewMenu.getByRole("button", { name: "仅看 网页链接" }).click();
  assert.equal(
    await viewMenu.getByRole("button", { name: "图片与媒体 图层开关" }).getAttribute("aria-pressed"),
    "false",
  );
  await viewMenu.getByRole("button", { name: "全显" }).click();
  assert.equal(
    await viewMenu.getByRole("button", { name: "图片与媒体 图层开关" }).getAttribute("aria-pressed"),
    "true",
  );

  await wbRoot.locator(".focus-switch").click();
  assert.equal(await wbRoot.locator(".focus-switch").getAttribute("aria-checked"), "true");
  await wbRoot.locator(".focus-switch").click();

  await wbRoot.getByRole("button", { name: "画布设置" }).click();
  await wbRoot.locator(".settings-panel").waitFor({ state: "visible", timeout: 3000 });
  await wbRoot.locator('.settings-paths button', { hasText: "曲线" }).click();
  for (const name of ["虚线", "实线"]) {
    const option = wbRoot.getByRole("button", { name, exact: true });
    await option.click();
    assert.equal(await option.getAttribute("aria-pressed"), "true");
  }
  await wbRoot.locator('.settings-paths button', { hasText: "流向" }).click();

  // Expand AI Console & capture settings + console shot
  const openConsoleBtn = wbRoot.getByRole("button", { name: "打开 AI 控制台" });
  if ((await openConsoleBtn.count()) > 0 && (await openConsoleBtn.isVisible())) {
    await openConsoleBtn.click();
  }
  await wbRoot.locator(".console.yj-cmd-console:not(.collapsed)").waitFor({ state: "visible", timeout: 5000 });
  const consoleTabsText = (await wbRoot.locator(".console.yj-cmd-console .yj-cmd-tabs").textContent()) ?? "";
  assert.equal(consoleTabsText.includes("实验室"), false, "Deprecated Lab placeholder tab must be hidden");
  for (const tabName of ["对话", "资产", "系统", "项目"]) {
    assert.ok(consoleTabsText.includes(tabName), `Expected console tab '${tabName}'`);
  }
  if (!(await wbRoot.locator(".settings-panel").isVisible())) {
    await wbRoot.getByRole("button", { name: "画布设置" }).click();
  }
  await wbRoot.locator(".settings-panel").waitFor({ state: "visible", timeout: 3000 });
  await page.waitForTimeout(300);
  const shotSettingsConsole = resolve(evidenceDir, "14-canvas-a3-settings-console.png");
  await page.screenshot({ path: shotSettingsConsole });

  // Collapse settings popover cleanly, then verify ZERO UI flicker (save chip / disabled churn) during pan & zoom with AI Console open
  await wbRoot.getByRole("button", { name: "画布设置" }).click();
  await page.evaluate(() => {
    window.__yjDisabledMutations = 0;
    const targets = [
      document.querySelector('.youjula-workbench-root .yj-a3-nav button[aria-label="撤销"]'),
      ...document.querySelectorAll('.youjula-workbench-root .yj-btn-excerpt'),
    ].filter(Boolean);
    const obs = new MutationObserver((list) => {
      for (const m of list) {
        if (m.type === "attributes" && m.attributeName === "disabled") {
          window.__yjDisabledMutations++;
        }
      }
    });
    for (const t of targets) {
      obs.observe(t, { attributes: true, attributeFilter: ["disabled"] });
    }
    window.__yjFlickerObs = obs;
  });

  // Smooth pan + wheel zoom performance verification with uncontrolled viewport
  const paneBoxPerf = await wbRoot.locator(".react-flow__pane").boundingBox();
  assert.ok(paneBoxPerf);
  const wheelPt = await findBlankPanePoint(page, paneBoxPerf);
  await page.mouse.move(wheelPt.x, wheelPt.y);
  let saveChipSeenDuringMotion = 0;
  const t0 = Date.now();
  for (let i = 0; i < 6; i++) {
    await page.mouse.wheel(0, -100);
    await page.waitForTimeout(16);
    saveChipSeenDuringMotion += await wbRoot.locator(".yj-save-chip").count();
  }
  const panPt = await findBlankPanePoint(page, paneBoxPerf);
  await page.mouse.move(panPt.x, panPt.y);
  await page.mouse.down({ button: "middle" });
  let movingGlassAudit = null;
  for (let i = 1; i <= 8; i++) {
    await page.mouse.move(panPt.x + i * 16, panPt.y + i * 8);
    await page.waitForTimeout(16);
    saveChipSeenDuringMotion += await wbRoot.locator(".yj-save-chip").count();
    if (i === 4) {
      movingGlassAudit = await page.evaluate(() => {
        const region = document.querySelector(".youjula-workbench-root .canvas-region");
        const island = region?.querySelector(".yj-a3-island");
        const nav = region?.querySelector(".yj-a3-nav");
        return {
          moving: region?.getAttribute("data-yj-moving") ?? "",
          islandBlur: island ? getComputedStyle(island).backdropFilter : "",
          navBlur: nav ? getComputedStyle(nav).backdropFilter : "",
        };
      });
    }
  }
  await page.mouse.up({ button: "middle" });
  const avgPanZoomStepMs = Math.round(((Date.now() - t0) / 14) * 10) / 10;
  await page.waitForTimeout(180);
  const disabledMutationsDuringPanZoom = await page.evaluate(() => {
    window.__yjFlickerObs?.disconnect();
    return window.__yjDisabledMutations ?? 0;
  });
  assert.equal(saveChipSeenDuringMotion, 0, "Top save chip must stay completely absent during pan/zoom");
  assert.equal(disabledMutationsDuringPanZoom, 0, "Undo and AI excerpt buttons must never flicker disabled state during pan/zoom");
  assert.equal(movingGlassAudit?.moving, "true", "Expected data-yj-moving='true' during active middle-mouse pan");
  assert.match(movingGlassAudit?.islandBlur ?? "", /blur/i, "Top HUD pill must retain backdrop blur during pan");
  assert.match(movingGlassAudit?.navBlur ?? "", /blur/i, "Bottom-right HUD pill must retain backdrop blur during pan");

  // Collapse console cleanly so canvas drag targets have full width (zero Studio pill)
  await wbRoot.locator(".console.yj-cmd-console").getByRole("button", { name: "Minimize" }).click();
  await wbRoot.locator(".console.yj-cmd-console").waitFor({ state: "hidden", timeout: 3000 });
  assert.equal(await wbRoot.locator(".yj-collapsed-inner").count(), 0, "Studio pill must not render");
  await page.waitForTimeout(200);

  await wbRoot.getByRole("button", { name: "适配全部" }).click();
  await page.waitForTimeout(250);
  const idleGpuState = await page.evaluate(() => {
    const vp = document.querySelector(".youjula-workbench-root .react-flow__viewport");
    const region = document.querySelector(".youjula-workbench-root .canvas-region");
    return {
      willChange: vp ? getComputedStyle(vp).willChange : "",
      zoomTier: region?.getAttribute("data-yj-zoom-tier") ?? "",
    };
  });
  assert.equal(idleGpuState.willChange, "auto", "Viewport will-change must release to auto when idle for crisp zoomed text");
  assert.ok(["far", "mid", "near"].includes(idleGpuState.zoomTier), `Expected valid zoom tier, got ${idleGpuState.zoomTier}`);

  for (let zoomStep = 0; zoomStep < 4; zoomStep++) {
    const curTier = await wbRoot.locator(".canvas-region").getAttribute("data-yj-zoom-tier");
    if (curTier === "mid" || curTier === "far") break;
    await wbRoot.locator('.yj-a3-nav button[aria-label="缩小"]').click();
    await page.waitForTimeout(120);
  }

  // Verify Scheme L1 frosted pill + zoom-tier responsiveness + on-demand drawer + off-screen auto-hide
  const l1TargetNode = wbRoot.getByTestId("rf__node-place-link-multi");
  await l1TargetNode.locator(".link-copy").click();
  const l1Bar = wbRoot.locator(".link-tools .yj-l1-bar");
  await l1Bar.waitFor({ state: "visible", timeout: 5000 });
  const l1Metrics = await page.evaluate(() => {
    const bar = document.querySelector(".youjula-workbench-root .link-tools .yj-l1-bar");
    const topBar = document.querySelector(".youjula-workbench-root .node-toolbar");
    const drawer = document.querySelector(".youjula-workbench-root .link-tools .yj-l1-drawer");
    const rect = bar?.getBoundingClientRect();
    const topRect = topBar?.getBoundingClientRect();
    return {
      height: rect?.height ?? 0,
      width: rect?.width ?? 0,
      topBarHeight: topRect?.height ?? 0,
      backdrop: bar ? getComputedStyle(bar).backdropFilter : "",
      topBackdrop: topBar ? getComputedStyle(topBar).backdropFilter : "",
      hasDrawerInitially: Boolean(drawer),
    };
  });
  assert.ok(l1Metrics.topBarHeight > 0 && l1Metrics.topBarHeight <= 28, `Expected zoomed-out top toolbar <=28px, got ${l1Metrics.topBarHeight}`);
  assert.ok(l1Metrics.height > 0 && l1Metrics.height <= 28, `Expected zoomed-out icon-only L1 pill <=28px, got ${l1Metrics.height}`);
  assert.ok(l1Metrics.width > 0 && l1Metrics.width <= 210, `Expected zoomed-out compact L1 pill <=210px wide, got ${l1Metrics.width}`);
  assert.match(l1Metrics.backdrop, /blur/i, "Expected L1 pill to use frosted backdrop blur");
  assert.match(l1Metrics.topBackdrop, /blur/i, "Expected top node-toolbar to use frosted backdrop blur");
  assert.equal(l1Metrics.hasDrawerInitially, false, "L1 details/edit drawer must stay closed until triggered");

  await wbRoot.locator(".link-tools").getByRole("button", { name: "预览详情与原网址" }).click();
  await wbRoot.locator(".link-tools .yj-l1-drawer .yj-l1-details-card").waitFor({ state: "visible", timeout: 3000 });
  await wbRoot.locator(".link-tools .yj-l1-copy-btn").waitFor({ state: "visible", timeout: 3000 });
  await page.waitForTimeout(200);
  const shotLinkL1 = resolve(evidenceDir, "16-link-card-l1-glass.png");
  await page.screenshot({ path: shotLinkL1 });
  await wbRoot.locator(".link-tools").getByRole("button", { name: "预览详情与原网址" }).click();
  await wbRoot.locator(".link-tools .yj-l1-drawer").waitFor({ state: "hidden", timeout: 3000 });

  // Reset zoom to 100% (`near`) -> verify concise-label L1 pill + top toolbar proportions
  await wbRoot.locator(".yj-nav-zoom").click();
  await page.waitForTimeout(250);
  if (!(await wbRoot.locator(".link-tools .yj-l1-bar").isVisible())) {
    await l1TargetNode.locator(".link-copy").click();
    await l1Bar.waitFor({ state: "visible", timeout: 5000 });
  }
  await page.waitForTimeout(180);
  const nearMetrics = await page.evaluate(() => {
    const region = document.querySelector(".youjula-workbench-root .canvas-region");
    const bar = document.querySelector(".youjula-workbench-root .link-tools .yj-l1-bar");
    const topBar = document.querySelector(".youjula-workbench-root .node-toolbar");
    const firstLabel = bar?.querySelector(".yj-l1-label");
    return {
      zoomTier: region?.getAttribute("data-yj-zoom-tier") ?? "",
      barHeight: bar?.getBoundingClientRect().height ?? 0,
      barWidth: bar?.getBoundingClientRect().width ?? 0,
      topBarHeight: topBar?.getBoundingClientRect().height ?? 0,
      labelDisplay: firstLabel ? getComputedStyle(firstLabel).display : "none",
      labelTexts: [...(bar?.querySelectorAll(".yj-l1-label") ?? [])].map((n) => n.textContent?.trim()),
    };
  });
  assert.equal(nearMetrics.zoomTier, "near", `Expected zoomTier 'near' after zooming in, got ${nearMetrics.zoomTier}`);
  assert.ok(nearMetrics.topBarHeight > 0 && nearMetrics.topBarHeight <= 34, `Expected near top toolbar <=34px, got ${nearMetrics.topBarHeight}`);
  assert.ok(nearMetrics.barHeight > 0 && nearMetrics.barHeight <= 34, `Expected near L1 pill <=34px, got ${nearMetrics.barHeight}`);
  assert.ok(nearMetrics.barWidth > 0 && nearMetrics.barWidth <= 420, `Expected near concise L1 pill <=420px, got ${nearMetrics.barWidth}`);
  assert.notEqual(nearMetrics.labelDisplay, "none", "Expected L1 concise labels visible in near zoom tier");
  assert.ok(nearMetrics.labelTexts.includes("标题") && nearMetrics.labelTexts.includes("简介") && nearMetrics.labelTexts.includes("详情"));
  const shotLinkNear = resolve(evidenceDir, "17-link-card-near-zoom.png");
  await page.screenshot({ path: shotLinkNear });

  await wbRoot.getByRole("button", { name: "适配全部" }).click();
  await page.waitForTimeout(250);

  // Pan the selected Link Card outside .canvas bounds -> .link-tools must auto-hide cleanly
  for (let panTry = 0; panTry < 4; panTry++) {
    const box = await l1TargetNode.boundingBox();
    const canvasBox = await wbRoot.locator(".canvas").boundingBox();
    if (!box || !canvasBox || box.x + box.width < canvasBox.x + 8) break;
    await page.mouse.move(canvasBox.x + canvasBox.width * 0.75, canvasBox.y + canvasBox.height * 0.5);
    await page.mouse.down({ button: "middle" });
    await page.mouse.move(canvasBox.x + 60, canvasBox.y + canvasBox.height * 0.5, { steps: 10 });
    await page.mouse.up({ button: "middle" });
    await page.waitForTimeout(100);
  }
  await page.waitForTimeout(180);
  const offscreenState = await page.evaluate(() => {
    const tools = document.querySelector(".youjula-workbench-root .link-tools");
    return {
      offscreen: tools?.getAttribute("data-offscreen") ?? "",
      visibility: tools ? getComputedStyle(tools).visibility : "",
    };
  });
  assert.equal(offscreenState.offscreen, "true", "Off-screen Link Card must mark .link-tools data-offscreen='true'");
  assert.equal(offscreenState.visibility, "hidden", "Off-screen Link Card must hide .link-tools");

  await wbRoot.getByRole("button", { name: "适配全部" }).click();
  await page.waitForTimeout(300);
  const restoredState = await page.evaluate(() => {
    const tools = document.querySelector(".youjula-workbench-root .link-tools");
    return {
      offscreen: tools?.getAttribute("data-offscreen") ?? "",
      visibility: tools ? getComputedStyle(tools).visibility : "",
    };
  });
  assert.equal(restoredState.offscreen, "", "Restored in-view Link Card must clear data-offscreen");
  assert.equal(restoredState.visibility, "visible", "Restored in-view Link Card must show .link-tools again");
  await wbRoot.locator(".react-flow__pane").click({ position: { x: 110, y: 110 } });
  await page.waitForTimeout(150);

  // Verify normal canvas node drag does NOT show fake ghost overlay card
  const normalNode = wbRoot.getByTestId("rf__node-place-note-idea");
  const normalBox = await normalNode.boundingBox();
  assert.ok(normalBox);
  await page.mouse.move(normalBox.x + 28, normalBox.y + 18);
  await page.mouse.down();
  await page.mouse.move(normalBox.x + 68, normalBox.y + 38, { steps: 6 });
  await normalNode.evaluate(el => {
    if (!el.classList.contains("dragging") || getComputedStyle(el).zIndex !== "30") {
      throw Error("Dragged card must float above static cards and below the toolbar");
    }
    if (el.closest(".canvas")?.getAttribute("data-yj-node-dragging") !== "true") {
      throw Error("The canvas must suppress native media controls while a node is moving");
    }
  });
  const ghostDuringNormalDrag = await wbRoot.locator(".yj-drag-ghost.active").count();
  const trashActiveDuringNormalDrag = await wbRoot
    .locator(".yj-trash-pill")
    .evaluate((el) => el.classList.contains("is-drop-active") || el.classList.contains("yj-drop-receive"));
  await page.mouse.up();
  await wbRoot.locator('.canvas[data-yj-node-dragging="true"]').waitFor({ state: "detached", timeout: 3000 });
  assert.equal(ghostDuringNormalDrag, 0, "Normal canvas node drag must not spawn fake yj-drag-ghost");
  assert.equal(trashActiveDuringNormalDrag, false, "Trash pill must stay calm during normal canvas node drag");
  await page.waitForTimeout(200);

  // 4) Verify smart plain-text Ctrl+V paste on canvas + inside-note paste isolation
  const placementsBeforePaste = (await readDiskState()).snapshot.placements.length;
  await wbRoot.locator(".react-flow__pane").click({ position: { x: 110, y: 110 } });
  await page.waitForTimeout(150);
  await setClipboardText(page, "A3 粘贴灵感标题\n直接在画布空白处 Ctrl+V 自动生成独立便签卡。");
  await page.keyboard.press("Control+v");

  await page.waitForFunction(
    (expectedCount) =>
      document.querySelectorAll(".youjula-workbench-root .react-flow__node").length >= expectedCount,
    placementsBeforePaste + 1,
    { timeout: 10000 },
  );
  await wbRoot.getByText("A3 粘贴灵感标题").first().waitFor({ state: "visible", timeout: 5000 });
  const pastedPlacement = (await readDiskState()).snapshot.placements.find(
    (p) => !p.frame && p.id !== "place-note-idea" && !p.id.startsWith("place-"),
  );
  assert.ok(pastedPlacement, "Expected smart plain-text paste to create a canvas placement");
  const workbenchFiles = await listMarkdownRecursive(resolve(vaultDir, "Youjula Workbench"));
  assert.ok(
    workbenchFiles.some((f) => f.includes("A3 粘贴灵感标题")),
    "Expected pasted note markdown file to persist in vault",
  );

  // 5) Verify U1 top-right `待整理` docked full-height rail persistence, nav-dock clearance & bidirectional drag-and-drop
  await wbRoot.locator(".yj-unsorted-trigger-fixed").click();
  const tray = wbRoot.locator(".yj-unsorted-tray");
  await tray.waitFor({ state: "visible", timeout: 5000 });
  await page.waitForFunction(
    () => {
      const tr = document.querySelector(".youjula-workbench-root .yj-unsorted-tray")?.getBoundingClientRect();
      const nav = document.querySelector(".youjula-workbench-root .yj-a3-nav")?.getBoundingClientRect();
      const isl = document.querySelector(".youjula-workbench-root .yj-a3-island")?.getBoundingClientRect();
      return Boolean(tr && nav && isl && nav.right <= tr.left - 8 && isl.right <= tr.left - 8);
    },
    null,
    { timeout: 3000 },
  );
  const u1Box = await tray.boundingBox();
  const liveNavBox = await wbRoot.locator(".yj-a3-nav").boundingBox();
  const islandOpenBox = await wbRoot.locator(".yj-a3-island").boundingBox();
  const regionBoxOpen = await wbRoot.locator(".canvas-region").boundingBox();
  assert.ok(u1Box && liveNavBox && islandOpenBox && regionBoxOpen);
  assert.ok(u1Box.width >= 340, `Expected wide docked 待整理 rail >= 340px, got ${u1Box.width}`);
  assert.ok(
    u1Box.height >= regionBoxOpen.height - 24,
    `Expected full-height docked 待整理 rail (${u1Box.height} vs region ${regionBoxOpen.height})`,
  );
  assert.ok(
    liveNavBox.x + liveNavBox.width <= u1Box.x - 8,
    `Nav dock (${liveNavBox.x}+${liveNavBox.width}) must shift left clear of docked 待整理 rail (${u1Box.x})`,
  );
  assert.ok(
    islandOpenBox.x + islandOpenBox.width <= u1Box.x - 8,
    `Top island (${islandOpenBox.x}+${islandOpenBox.width}) must shift clear of docked 待整理 rail (${u1Box.x})`,
  );
  assert.equal(
    await wbRoot.locator(".yj-unsorted-trigger-fixed").count(),
    0,
    "Top-right collapsed 待整理 trigger pill must stay hidden while docked rail is open",
  );

  // R4.1: `待整理` must persist across blank-canvas click and Escape (closes ONLY on explicit X / trigger)
  const paneForPersist = await wbRoot.locator(".react-flow__pane").boundingBox();
  assert.ok(paneForPersist);
  const persistPt = await findBlankPanePoint(page, paneForPersist, u1Box.x - 24);
  await page.mouse.click(persistPt.x, persistPt.y);
  await page.waitForTimeout(120);
  assert.equal(await tray.isVisible(), true, "待整理 tray must persist after blank canvas click");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(120);
  assert.equal(await tray.isVisible(), true, "待整理 tray must persist after Escape until clicking X");

  // Quick add two items & verify in-tray drag reorder + reset + dismiss/undo
  const quickInput = tray.getByLabel("快速添加待整理线索");
  await quickInput.fill("A3 排序测试卡");
  await quickInput.press("Enter");
  await tray.locator(".yj-u-card", { hasText: "A3 排序测试卡" }).first().waitFor({ state: "visible", timeout: 8000 });

  await quickInput.fill("A3 双向拖拽测试闪念");
  await quickInput.press("Enter");
  const uCard = tray.locator(".yj-u-card", { hasText: "A3 双向拖拽测试闪念" }).first();
  await uCard.waitFor({ state: "visible", timeout: 8000 });
  const dailyFiles = await listMarkdownRecursive(dailyRootDir);
  assert.ok(
    dailyFiles.some((f) => f.includes("A3 双向拖拽测试闪念")),
    "Expected quick-add unsorted note to persist on disk",
  );

  // Drag the 2nd unsorted card above the 1st card to reorder inside `待整理`
  const cardsBeforeReorder = await tray.locator(".yj-u-card[data-unsorted-id]").evaluateAll((els) =>
    els.map((el) => el.getAttribute("data-unsorted-id") || ""),
  );
  assert.ok(cardsBeforeReorder.length >= 2, "Expected >= 2 unsorted cards for reorder check");
  const firstCardLoc = tray.locator(".yj-u-card[data-unsorted-id]").nth(0);
  const secondCardLoc = tray.locator(".yj-u-card[data-unsorted-id]").nth(1);
  const firstRect = await firstCardLoc.boundingBox();
  const secondRect = await secondCardLoc.boundingBox();
  assert.ok(firstRect && secondRect);
  await page.mouse.move(secondRect.x + secondRect.width / 2, secondRect.y + secondRect.height / 2);
  await page.mouse.down();
  await page.mouse.move(firstRect.x + firstRect.width / 2, firstRect.y + 8, { steps: 10 });
  await tray.locator(".yj-u-drop-line").waitFor({ state: "visible", timeout: 3000 });
  await wbRoot.locator(".yj-drag-ghost.is-reorder.active").waitFor({ state: "visible", timeout: 3000 });
  await page.mouse.up();
  await page.waitForTimeout(300);

  const cardsAfterReorder = await tray.locator(".yj-u-card[data-unsorted-id]").evaluateAll((els) =>
    els.map((el) => el.getAttribute("data-unsorted-id") || ""),
  );
  assert.equal(cardsAfterReorder[0], cardsBeforeReorder[1], "Dragging 2nd card to top must move it to index 0");
  const orderKey = `yj-unsorted-order:${initialDisk.workspaceId}`;
  const readOrder = () => page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "[]"), orderKey);
  assert.deepEqual(await readOrder(), cardsAfterReorder.map((id) => id.toLowerCase()), "Persist the visible order for this workspace");

  await tray.getByTitle("当前为手动排序 · 点击恢复最新在前").click();
  await tray.locator(".yj-u-order-reset").waitFor({ state: "detached", timeout: 3000 });
  assert.deepEqual(await readOrder(), [], "Resetting sort must clear the saved order");
  assert.deepEqual(await tray.locator(".yj-u-card[data-unsorted-id]").evaluateAll(
    (els) => els.map((el) => el.dataset.unsortedId),
  ), cardsBeforeReorder, "Resetting sort must restore newest-first order");

  // The unified tray supports keyboard dismissal without permanent action buttons.
  const sortTestCard = tray.locator(".yj-u-card", { hasText: "A3 排序测试卡" }).first();
  await sortTestCard.click();
  assert.equal(await sortTestCard.getAttribute("aria-selected"), "true");
  await page.keyboard.press("Delete");
  await sortTestCard.waitFor({ state: "hidden", timeout: 5000 });
  await wbRoot.locator(".yj-toast-undo").click();
  await sortTestCard.waitFor({ state: "visible", timeout: 5000 });

  // Drag `uCard` from `待整理` tray onto blank canvas pane (verify clean ghost + solid placeholder + mid-drag shot)
  const uBox = await uCard.boundingBox();
  const paneBox = await wbRoot.locator(".react-flow__pane").boundingBox();
  assert.ok(uBox && paneBox);
  const dropX = paneBox.x + Math.round(paneBox.width * 0.35);
  const dropY = paneBox.y + Math.round(paneBox.height * 0.68);
  await page.mouse.move(uBox.x + uBox.width / 2, uBox.y + uBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(dropX, dropY, { steps: 12 });
  await wbRoot.locator(".yj-drag-ghost.is-card.active").waitFor({ state: "visible", timeout: 3000 });
  const outDragCheck = await page.evaluate(() => {
    const ghost = document.querySelector(".youjula-workbench-root .yj-drag-ghost.is-card.active");
    const src = document.querySelector(".youjula-workbench-root .yj-u-card.is-dragging-source");
    const firstChild = src?.firstElementChild;
    const srcCs = src ? getComputedStyle(src) : null;
    const childCs = firstChild ? getComputedStyle(firstChild) : null;
    return {
      ghostActionCount: ghost?.querySelectorAll(".yj-drag-ghost-action").length ?? -1,
      hasDraggingSource: Boolean(src),
      srcBorderStyle: srcCs?.borderTopStyle ?? "",
      childVisibility: childCs?.visibility ?? "",
    };
  });
  assert.equal(outDragCheck.ghostActionCount, 0, "待整理->canvas drag ghost must have zero ghostHint footer");
  assert.equal(outDragCheck.hasDraggingSource, true, "Source card in tray must carry .is-dragging-source");
  assert.notEqual(outDragCheck.srcBorderStyle, "dashed", "Source placeholder must be solid neutral rectangle");
  assert.equal(outDragCheck.childVisibility, "hidden", "Source placeholder must hide inner children cleanly");
  const shotMidDragOut = resolve(evidenceDir, "13b-drag-unsorted-to-canvas-middrag.png");
  await page.screenshot({ path: shotMidDragOut });
  if (m3ShotDir) {
    await page.screenshot({ path: resolve(m3ShotDir, "04-drag-unsorted-to-canvas-middrag.png") });
  }
  await page.mouse.up();

  await wbRoot.getByText("已将「A3 双向拖拽测试闪念」放到画布").waitFor({ state: "visible", timeout: 8000 });
  await wbRoot.locator(".react-flow__node", { hasText: "A3 双向拖拽测试闪念" }).first().waitFor({
    state: "visible",
    timeout: 8000,
  });
  await uCard.waitFor({ state: "hidden", timeout: 5000 });

  // Open Float Console during Canvas->tray drag to verify `.console.float.yj-drag-passthrough` + R4.4 ghost-over-tray!
  await wbRoot.getByRole("button", { name: "打开 AI 控制台" }).click();
  const consoleOverTray = wbRoot.locator(".console.yj-cmd-console:not(.collapsed)");
  await consoleOverTray.waitFor({ state: "visible", timeout: 5000 });
  await consoleOverTray.getByRole("button", { name: "Float" }).click();
  await page.waitForTimeout(200);

  // Drag the pasted note card BACK into `待整理` tray top slot -> ghost floats ABOVE tray, node hides, clean 2px line, elementFromPoint hits tray!
  const canvasNodeToStash = wbRoot.locator(".react-flow__node", { hasText: "A3 粘贴灵感标题" }).first();
  const canvasNodeId = await canvasNodeToStash.getAttribute("data-id");
  const ensured = await ensureNodeClearOfTray(page, wbRoot, canvasNodeToStash, tray);
  let nodeBox = ensured.nodeBox;
  const trayBox = ensured.trayBox;
  const floatConBox = await consoleOverTray.boundingBox();
  if (
    floatConBox &&
    nodeBox.x + 28 >= floatConBox.x - 16 &&
    nodeBox.x + 28 <= floatConBox.x + floatConBox.width + 16 &&
    nodeBox.y + 18 >= floatConBox.y - 16 &&
    nodeBox.y + 18 <= floatConBox.y + floatConBox.height + 16
  ) {
    // Pan node left of the left-shifted Float Console so pointerDown hits the canvas card directly
    const paneBoxPan = await wbRoot.locator(".react-flow__pane").boundingBox();
    assert.ok(paneBoxPan);
    const panPt = await findBlankPanePoint(page, paneBoxPan, floatConBox.x - 32, paneBoxPan.x + 40);
    const shiftNeeded = Math.min(480, Math.max(160, Math.ceil(nodeBox.x + 60 - floatConBox.x + 80)));
    await page.mouse.move(panPt.x, panPt.y);
    await page.mouse.down({ button: "middle" });
    await page.mouse.move(panPt.x - shiftNeeded, panPt.y, { steps: 10 });
    await page.mouse.up({ button: "middle" });
    await page.waitForTimeout(150);
    nodeBox = await canvasNodeToStash.boundingBox();
    assert.ok(nodeBox);
  }
  const trayListBox = await tray.locator(".yj-u-list").boundingBox();
  assert.ok(trayListBox);
  const hoverTrayX = Math.round(trayBox.x + trayBox.width / 2);
  const hoverTrayY = Math.round(trayListBox.y + 8);
  await page.mouse.move(nodeBox.x + 28, nodeBox.y + 18);
  await page.mouse.down();
  await page.mouse.move(hoverTrayX, hoverTrayY, { steps: 14 });
  await wbRoot.locator(".yj-drag-ghost.is-incoming-tray.active").waitFor({ state: "visible", timeout: 3000 });
  await tray.locator(".yj-u-drop-line.is-incoming").waitFor({ state: "visible", timeout: 3000 });
  const inDragAudit = await page.evaluate(
    ({ id, hx, hy }) => {
      const ghost = document.querySelector(".youjula-workbench-root .yj-drag-ghost.is-incoming-tray.active");
      const trayEl = document.querySelector(".youjula-workbench-root .yj-unsorted-tray");
      const nodeEl = id ? document.querySelector(`.youjula-workbench-root .react-flow__node[data-id="${id}"]`) : null;
      const dropLine = trayEl?.querySelector(".yj-u-drop-line.is-incoming");
      const consoleEl = document.querySelector(".youjula-workbench-root .console.yj-cmd-console.float");
      const hit = document.elementFromPoint(hx, hy);
      const gr = ghost?.getBoundingClientRect();
      const tr = trayEl?.getBoundingClientRect();
      const intersects = Boolean(
        gr && tr && gr.left < tr.right && gr.right > tr.left && gr.top < tr.bottom && gr.bottom > tr.top,
      );
      return {
        ghostZ: ghost ? Number(getComputedStyle(ghost).zIndex || 0) : 0,
        trayZ: trayEl ? Number(getComputedStyle(trayEl).zIndex || 0) : 0,
        intersects,
        trayHighlighted: trayEl?.classList.contains("yj-drop-receive") ?? false,
        nodeOpacity: nodeEl && getComputedStyle(nodeEl).opacity,
        nodePointerEvents: nodeEl && getComputedStyle(nodeEl).pointerEvents,
        nodeWidth: nodeEl?.getBoundingClientRect().width,
        nodeHiddenOverTray: nodeEl?.classList.contains("yj-drag-hidden-over-tray") ?? false,
        hitInsideTray: Boolean(hit && trayEl && trayEl.contains(hit)),
        dropPillCount: trayEl?.querySelectorAll(".yj-u-drop-pill").length ?? 0,
        dropLineText: (dropLine?.textContent ?? "").trim(),
        consolePassthrough: consoleEl?.classList.contains("yj-drag-passthrough") ?? false,
        consolePointerEvents: consoleEl ? getComputedStyle(consoleEl).pointerEvents : "",
      };
    },
    { id: canvasNodeId, hx: hoverTrayX, hy: hoverTrayY },
  );
  assert.ok(inDragAudit.intersects, "Incoming tray ghost must intersect .yj-unsorted-tray");
  assert.ok(
    inDragAudit.ghostZ > inDragAudit.trayZ,
    `Ghost z-index (${inDragAudit.ghostZ}) must exceed tray z-index (${inDragAudit.trayZ})`,
  );
  assert.equal(inDragAudit.trayHighlighted, true, "Tray highlights only while hovered");
  assert.equal(inDragAudit.nodeHiddenOverTray, true, "Underlying React Flow node must carry .yj-drag-hidden-over-tray");
  assert.equal(inDragAudit.nodeOpacity, "0", "Tray preview replaces the source node visually");
  assert.equal(inDragAudit.nodePointerEvents, "none", "The source must not intercept the drop");
  assert.ok(inDragAudit.nodeWidth > 0, "The hidden node remains measurable during drag");
  assert.equal(inDragAudit.hitInsideTray, true, "document.elementFromPoint must hit .yj-unsorted-tray during drag");
  assert.equal(inDragAudit.dropPillCount, 0, "Drop insertion line must have zero .yj-u-drop-pill text badges");
  assert.equal(inDragAudit.dropLineText, "", "Drop insertion line must be a pure horizontal line with zero text");
  assert.equal(inDragAudit.consolePassthrough, true, "Float Console must carry .yj-drag-passthrough during drag");
  assert.equal(inDragAudit.consolePointerEvents, "none", "Float Console pointer-events must be none during drag");

  // Capture mid-drag screenshot BEFORE mouse.up()!
  const shotMidDragIn = resolve(evidenceDir, "13c-drag-canvas-to-unsorted-middrag.png");
  await page.screenshot({ path: shotMidDragIn });
  if (m3ShotDir) {
    await page.screenshot({ path: resolve(m3ShotDir, "03-drag-canvas-to-unsorted-middrag.png") });
  }
  await page.mouse.up();

  await wbRoot.getByText(/已将「A3 粘贴灵感标题」收进待整理/).waitFor({ state: "visible", timeout: 8000 });
  const stashedNoteCard = tray.locator('.yj-u-card[data-card-kind="note"]', { hasText: "A3 粘贴灵感标题" }).first();
  await stashedNoteCard.waitFor({ state: "visible", timeout: 8000 });
  const stashedNoteText = (await stashedNoteCard.textContent()) ?? "";
  assert.match(await tray.locator(".yj-u-card[data-unsorted-id]").first().textContent(), /A3 粘贴灵感标题/);
  assert.equal(/\bNOTE\b/.test(stashedNoteText), false, "Badge-free isomorphic note card must not show 'NOTE' badge");
  assert.match(stashedNoteText, /直接在画布空白处 Ctrl\+V 自动生成独立便签卡。/);

  await consoleOverTray.getByRole("button", { name: "Minimize" }).click();
  await consoleOverTray.waitFor({ state: "hidden", timeout: 3000 });

  // Re-center viewport before dragging the multi-image link card (`place-link-multi`) into `待整理`
  await wbRoot.getByRole("button", { name: "适配全部" }).click();
  await page.waitForTimeout(250);
  if (!(await tray.isVisible())) {
    await wbRoot.locator(".yj-unsorted-trigger-fixed").click();
    await tray.waitFor({ state: "visible", timeout: 4000 });
  }

  // Also drag the multi-image link card (`place-link-multi`) into `待整理` -> renders as compacted link card with main title!
  const linkNodeToStash = wbRoot.getByTestId("rf__node-place-link-multi");
  const { nodeBox: linkNodeBox, trayBox: linkTrayBox } = await ensureNodeClearOfTray(
    page,
    wbRoot,
    linkNodeToStash,
    tray,
  );
  await page.mouse.move(linkNodeBox.x + 28, linkNodeBox.y + 18);
  await page.mouse.down();
  await page.mouse.move(linkTrayBox.x + linkTrayBox.width / 2, linkTrayBox.y + linkTrayBox.height * 0.55, { steps: 14 });
  await page.mouse.up();

  await wbRoot.getByText(/已将「(?!A3 粘贴灵感标题).+」收进待整理/).waitFor({ state: "visible", timeout: 8000 });
  const compactedLinkCard = tray.locator('.yj-u-card[data-card-kind="link"][data-compact-link="true"]').first();
  await compactedLinkCard.waitFor({ state: "visible", timeout: 8000 });
  await page.waitForTimeout(250);
  const shotUnsorted = resolve(evidenceDir, "13-canvas-a3-unsorted-dnd.png");
  await page.screenshot({ path: shotUnsorted });
  const countAfterStash = (await readDiskState()).snapshot.placements.length;

  // Click Undo on the inline toast -> compacted link placement restored back to canvas!
  await wbRoot.locator(".yj-toast-undo").click();
  await page.waitForFunction(
    (expected) =>
      document.querySelectorAll(".youjula-workbench-root .react-flow__node").length >= expected,
    countAfterStash + 1,
    { timeout: 8000 },
  );
  // Close U1 drawer before testing Drag-to-Trash & Restore-in-Place
  await wbRoot.getByRole("button", { name: "收起待整理" }).click();
  await tray.waitFor({ state: "hidden", timeout: 3000 });

  // 6) Verify real card drag onto bottom-left Trash pill preserves exact original coordinates & restores in place
  const diskBeforeTrash = await readDiskState();
  const targetOrig = diskBeforeTrash.snapshot.placements.find((p) => p.id === "place-note-idea");
  assert.ok(targetOrig, "Expected place-note-idea on board before Trash test");
  const targetNode = wbRoot.getByTestId("rf__node-place-note-idea");
  const targetNodeBox = await targetNode.boundingBox();
  const trashPill = wbRoot.locator(".yj-trash-pill");
  const trashPillBox = await trashPill.boundingBox();
  assert.ok(targetNodeBox && trashPillBox);

  await page.mouse.move(targetNodeBox.x + 24, targetNodeBox.y + 18);
  await page.mouse.down();
  await page.mouse.move(
    trashPillBox.x + trashPillBox.width / 2,
    trashPillBox.y + trashPillBox.height / 2,
    { steps: 14 },
  );
  assert.equal(
    await trashPill.evaluate((el) => el.classList.contains("yj-drop-receive")),
    true,
    "Trash pill must highlight red only when card hovers directly over Trash",
  );
  await page.mouse.up();
  await wbRoot.getByText(/放入垃圾桶/).waitFor({ state: "visible", timeout: 8000 });
  await page.waitForTimeout(300);

  const diskDuringTrash = await readDiskState();
  const trashAfterDrop = diskDuringTrash.trashedPlacements ?? [];
  assert.equal(
    trashAfterDrop.length,
    initialTrash.length + 1,
    "Expected trashedPlacements count to increment by 1 after dropping card onto Trash",
  );
  assert.equal(trashAfterDrop[0].placement.id, "place-note-idea");
  assert.equal(
    Math.round(trashAfterDrop[0].placement.x),
    Math.round(targetOrig.x),
    "Dragged card dropped onto Trash must retain pre-drag X coordinate (not bottom-left)",
  );
  assert.equal(
    Math.round(trashAfterDrop[0].placement.y),
    Math.round(targetOrig.y),
    "Dragged card dropped onto Trash must retain pre-drag Y coordinate (not bottom-left)",
  );

  await trashPill.click();
  const trashDrawer = wbRoot.locator(".yj-trash-drawer");
  await trashDrawer.waitFor({ state: "visible", timeout: 4000 });
  const shotTrashDrawer = resolve(evidenceDir, "20-phase3a-library-trash.png");
  await page.screenshot({ path: shotTrashDrawer });

  await trashDrawer.locator(".yj-trash-item").first().getByRole("button", { name: "放回原位" }).click();
  await wbRoot.getByTestId("rf__node-place-note-idea").waitFor({ state: "visible", timeout: 8000 });
  await page.waitForTimeout(300);
  const diskRestored = await readDiskState();
  const restoredOrig = diskRestored.snapshot.placements.find((p) => p.id === "place-note-idea");
  assert.ok(restoredOrig);
  assert.equal(Math.round(restoredOrig.x), Math.round(targetOrig.x));
  assert.equal(Math.round(restoredOrig.y), Math.round(targetOrig.y));
  assert.equal((diskRestored.trashedPlacements ?? []).length, initialTrash.length);
  await trashDrawer.getByRole("button", { name: "关闭垃圾桶" }).click();
  await trashDrawer.waitFor({ state: "hidden", timeout: 3000 });

  // 8) Phase 3B: Create ChecklistCard + toggle checkbox persistence & Column quick-add stacking + 1-step Ctrl+Z shrink
  await wbRoot.locator('.yj-a3-palette button[aria-label="待办"]').click();
  const checklistCard = wbRoot.locator(".card.checklist").first();
  await checklistCard.waitFor({ state: "visible", timeout: 6000 });
  const checklistInput = checklistCard.locator(".yj-checklist-item-input").first();
  await checklistInput.fill("校验 3B 持久化");
  await page.waitForTimeout(650);
  await checklistCard.getByRole("button", { name: "标记完成" }).first().click();
  await checklistCard.locator(".yj-checklist-progress", { hasText: "1/1" }).waitFor({ state: "attached", timeout: 4000 });
  const progressFill = checklistCard.locator(".yj-checklist-bar-fill");
  const checkedItem = checklistCard.getByRole("button", { name: "取消完成", pressed: true }).first();
  await checkedItem.waitFor({ state: "visible", timeout: 4000 });
  assert.equal(await checkedItem.locator("svg").isVisible(), true, "Checked item must show a checkmark");
  assert.equal(await progressFill.evaluate((el) => el.style.width), "100%");
  await page.waitForTimeout(450);

  const diskAfterChecklist = await readDiskState();
  const clSource = diskAfterChecklist.snapshot.sources.find((s) => s.kind === "checklist");
  const clVersion = clSource
    ? diskAfterChecklist.snapshot.versions.find((v) => v.id === clSource.versionId)
    : undefined;
  assert.ok(clSource && clVersion, "Expected checklist source & version in disk state.json");
  assert.match(clVersion.text ?? "", /^- \[x\] 校验 3B 持久化/m, "Checklist item check state must persist to disk");

  const colToolBtn = wbRoot.locator('.yj-a3-palette button[aria-label="分栏"]');
  const colToolBox = await colToolBtn.boundingBox();
  const paneBox3B = await wbRoot.locator(".react-flow__pane").boundingBox();
  assert.ok(colToolBox && paneBox3B, "Expected bounding boxes for palette Column button and react-flow__pane");
  const colDropPt = await page.evaluate((paneBox) => {
    const guard =
      ".nopan, .nowheel, .react-flow__node, .yj-cmd-console, .yj-a3-palette, .yj-a3-island, .yj-a3-nav, .yj-trash-pill, .yj-unsorted-tray";
    const isClearRect = (cx, cy) => {
      for (const dx of [-140, 0, 140]) {
        for (const dy of [-40, 0, 120]) {
          const el = document.elementFromPoint(cx + dx, cy + dy);
          if (!el?.closest(".youjula-workbench-root .react-flow__pane") || el.closest(guard)) {
            return false;
          }
        }
      }
      return true;
    };
    for (const fy of [0.55, 0.72, 0.35, 0.22]) {
      for (const fx of [0.72, 0.55, 0.35, 0.82]) {
        const cx = paneBox.x + Math.round(paneBox.width * fx);
        const cy = paneBox.y + Math.round(paneBox.height * fy);
        if (isClearRect(cx, cy)) return { x: cx, y: cy };
      }
    }
    return {
      x: paneBox.x + Math.max(220, paneBox.width - 260),
      y: paneBox.y + 280,
    };
  }, paneBox3B);
  await page.mouse.move(colToolBox.x + colToolBox.width / 2, colToolBox.y + colToolBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(colDropPt.x, colDropPt.y, { steps: 10 });
  await page.mouse.up();

  const columnFrame = wbRoot.locator(".yj-column-frame").first();
  await columnFrame.waitFor({ state: "visible", timeout: 6000 });
  const colCountBadge = columnFrame.locator(".yj-col-count");
  const colAddBtn = columnFrame.getByRole("button", { name: "在分栏内新建便签" });
  await colAddBtn.click();
  await colCountBadge.filter({ hasText: "1" }).waitFor({ state: "visible", timeout: 4000 });
  await colAddBtn.click();
  await colCountBadge.filter({ hasText: "2" }).waitFor({ state: "visible", timeout: 4000 });
  await page.waitForTimeout(250);

  const diskWithTwoColCards = await readDiskState();
  const colPlacement2 = diskWithTwoColCards.snapshot.placements.find((p) => p.frame?.layout === "column");
  assert.ok(colPlacement2, "Expected persisted column placement");
  const colMembers2 = diskWithTwoColCards.snapshot.placements
    .filter((p) => !p.frame && p.frameId === colPlacement2.id)
    .sort((a, b) => a.y - b.y);
  assert.equal(colMembers2.length, 2, "Expected 2 stacked cards inside column");
  assert.equal(colMembers2[0].x, colMembers2[1].x);
  assert.equal(colMembers2[0].w, 332);
  assert.equal(colMembers2[1].y, colMembers2[0].y + colMembers2[0].h + 8);
  assert.equal(colPlacement2.h, 56 + 200 + 8 + 200 + 16);

  const shotPhase3B = resolve(evidenceDir, "21-phase3b-checklist-column.png");
  await page.screenshot({ path: shotPhase3B });

  // Blur any input on blank pane then Ctrl+Z once to remove the 2nd stacked card and shrink column
  const blurPt = await findBlankPanePoint(page, paneBox3B);
  await page.mouse.click(blurPt.x, blurPt.y);
  await page.keyboard.press("Control+z");
  await colCountBadge.filter({ hasText: "1" }).waitFor({ state: "visible", timeout: 5000 });
  await page.waitForTimeout(250);

  const diskAfterColUndo = await readDiskState();
  const colPlacement1 = diskAfterColUndo.snapshot.placements.find((p) => p.id === colPlacement2.id);
  const colMembers1 = diskAfterColUndo.snapshot.placements.filter((p) => !p.frame && p.frameId === colPlacement2.id);
  assert.equal(colMembers1.length, 1, "1-step Ctrl+Z must remove 2nd column card");
  assert.equal(colPlacement1?.h, 56 + 200 + 16, "1-step Ctrl+Z must shrink column height together");

  // 9) R4.2 / R4.3 / R5: Drop PDF, CSV, YAML, WAV, GIF -> verify isomorphic `待整理` cards, compact PDF 340x100 round-trip, Float Console coexistence, & tiered `.node-dialog`
  const mediaDropDir = resolve(vaultDir, "MediaDropA3");
  await mkdir(mediaDropDir, { recursive: true });
  const gif1x1 = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");
  const wavHeader = Buffer.alloc(52);
  wavHeader.write("RIFF", 0, "ascii");
  wavHeader.writeUInt32LE(44, 4);
  wavHeader.write("WAVEfmt ", 8, "ascii");
  wavHeader.writeUInt32LE(16, 16);
  wavHeader.writeUInt16LE(1, 20);
  wavHeader.writeUInt16LE(1, 22);
  wavHeader.writeUInt32LE(8000, 24);
  wavHeader.writeUInt32LE(8000, 28);
  wavHeader.writeUInt16LE(1, 32);
  wavHeader.writeUInt16LE(8, 34);
  wavHeader.write("data", 36, "ascii");
  wavHeader.writeUInt32LE(8, 40);
  const csvSample = "模块,状态,延迟\n待整理,同构,12ms\n控制台,左移避让,0ms\n展开窗,分级适配,18ms\n";
  const yamlSample = "service: workbench\nmode: isolated\nz_index_tokens: true\n";
  const pdfObj1 = "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n";
  const pdfObj2 = "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n";
  const pdfObj3 = "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 120] >>\nendobj\n";
  const pdfHeader = "%PDF-1.4\n";
  const off1 = Buffer.byteLength(pdfHeader);
  const off2 = off1 + Buffer.byteLength(pdfObj1);
  const off3 = off2 + Buffer.byteLength(pdfObj2);
  const xrefOff = off3 + Buffer.byteLength(pdfObj3);
  const pad10 = (n) => String(n).padStart(10, "0");
  const minimalPdf = [
    pdfHeader,
    pdfObj1,
    pdfObj2,
    pdfObj3,
    "xref\n0 4\n",
    "0000000000 65535 f \n",
    `${pad10(off1)} 00000 n \n`,
    `${pad10(off2)} 00000 n \n`,
    `${pad10(off3)} 00000 n \n`,
    `trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n${xrefOff}\n%%EOF\n`,
  ].join("");

  await Promise.all([
    writeFile(resolve(mediaDropDir, "demo.gif"), gif1x1),
    writeFile(resolve(mediaDropDir, "tone.wav"), wavHeader),
    writeFile(resolve(mediaDropDir, "metrics.csv"), csvSample, "utf8"),
    writeFile(resolve(mediaDropDir, "deploy-env.yaml"), yamlSample, "utf8"),
    writeFile(resolve(mediaDropDir, "sample.pdf"), minimalPdf, "utf8"),
  ]);
  await page.waitForTimeout(300);

  const encVault = encodeURIComponent(vaultName);
  const dropMediaUris = [
    `obsidian://open?vault=${encVault}&file=MediaDropA3%2Fdemo.gif`,
    `obsidian://open?vault=${encVault}&file=MediaDropA3%2Ftone.wav`,
    `obsidian://open?vault=${encVault}&file=MediaDropA3%2Fmetrics.csv`,
    `obsidian://open?vault=${encVault}&file=MediaDropA3%2Fdeploy-env.yaml`,
    `obsidian://open?vault=${encVault}&file=MediaDropA3%2Fsample.pdf`,
  ].join("\n");
  await page.evaluate((uris) => {
    const target =
      document.querySelector(".youjula-workbench-root .canvas-region .react-flow__pane") ||
      document.querySelector(".youjula-workbench-root .canvas-region");
    if (!target) throw Error("Missing canvas target for A3 media drop");
    const r = target.getBoundingClientRect();
    const dt = new DataTransfer();
    dt.setData("text/uri-list", uris);
    dt.setData("text/plain", uris);
    const opts = {
      bubbles: true,
      cancelable: true,
      dataTransfer: dt,
      clientX: r.left + r.width * 0.45,
      clientY: r.top + r.height * 0.45,
    };
    target.dispatchEvent(new DragEvent("dragover", opts));
    target.dispatchEvent(new DragEvent("drop", opts));
  }, dropMediaUris);

  const gifCard = wbRoot.locator('.card.image img[alt="demo.gif"]');
  const wavCard = wbRoot.locator(".card.audio", { hasText: "tone.wav" });
  const csvCard = wbRoot.locator(".card.document", { hasText: "metrics.csv" });
  const yamlCard = wbRoot.locator(".card.document", { hasText: "deploy-env.yaml" });
  const pdfCard = wbRoot.locator(".card.document", { hasText: "sample.pdf" });
  await Promise.all([
    gifCard.waitFor({ state: "visible", timeout: 10000 }),
    wavCard.waitFor({ state: "visible", timeout: 10000 }),
    csvCard.waitFor({ state: "visible", timeout: 10000 }),
    yamlCard.waitFor({ state: "visible", timeout: 10000 }),
    pdfCard.waitFor({ state: "visible", timeout: 10000 }),
  ]);

  // Assert compact PDF initial size is 340x100
  const diskAfterMedia = await readDiskState();
  const pdfSource = diskAfterMedia.snapshot.sources.find((s) =>
    diskAfterMedia.snapshot.versions.find((v) => v.id === s.versionId)?.title?.includes("sample.pdf"),
  );
  const pdfPlacementInit = pdfSource
    ? diskAfterMedia.snapshot.placements.find((p) => !p.frame && p.sourceId === pdfSource.id)
    : undefined;
  assert.ok(pdfPlacementInit, "Expected sample.pdf placement on canvas");
  assert.equal(pdfPlacementInit.w, 340, "Compact PDF initial width must be 340");
  assert.equal(pdfPlacementInit.h, 100, "Compact PDF initial height must be 100");
  await wbRoot.getByRole("button", { name: "适配全部" }).click();
  await page.waitForTimeout(350);

  // R5: Tiered `.node-dialog[data-expand-kind]` verification without container overflow
  await csvCard.locator(".document-summary").dblclick();
  const docDlgMetrics = await assertExpandedDialogGeometry(page, "document");
  assert.ok(docDlgMetrics.width >= 960, `Expected wide CSV document dialog >= 960px, got ${docDlgMetrics.width}`);
  await page.waitForTimeout(200);
  if (m3ShotDir) {
    await page.screenshot({ path: resolve(m3ShotDir, "05-expand-dialog-wide-doc.png") });
  }
  await page.keyboard.press("Escape");
  await wbRoot.locator(".node-dialog").waitFor({ state: "hidden", timeout: 5000 });

  // Native audio controls consume double-clicks. Expand via the selected card toolbar.
  const audioId = await wavCard.evaluate((el) => el.closest(".react-flow__node").dataset.id);
  await wavCard.locator("header").click();
  await wbRoot.locator(`.node-toolbar button[data-expand="${audioId}"]`).click({ timeout: 5000 });
  await wbRoot.locator('.node-dialog[data-expand-kind="audio"]').waitFor({ state: "visible", timeout: 5000 });
  const audioDlgMetrics = await assertExpandedDialogGeometry(page, "audio");
  assert.ok(
    audioDlgMetrics.width < docDlgMetrics.width - 150,
    `Expected compact audio dialog (${audioDlgMetrics.width}) narrower than wide doc dialog (${docDlgMetrics.width})`,
  );
  await page.waitForTimeout(200);
  if (m3ShotDir) {
    await page.screenshot({ path: resolve(m3ShotDir, "06-expand-dialog-note-or-audio.png") });
  }
  await page.keyboard.press("Escape");
  await wbRoot.locator(".node-dialog").waitFor({ state: "hidden", timeout: 5000 });

  // Also test `note` dialog tier via toolbar expand button
  await wbRoot.getByTestId("rf__node-place-note-idea").locator(".note-body").click();
  await wbRoot.locator(".node-toolbar button[data-expand]").first().click();
  const noteDlgMetrics = await assertExpandedDialogGeometry(page, "note");
  assert.ok(
    noteDlgMetrics.width < docDlgMetrics.width - 80,
    `Expected note dialog (${noteDlgMetrics.width}) narrower than wide doc dialog (${docDlgMetrics.width})`,
  );
  await page.keyboard.press("Escape");
  await wbRoot.locator(".node-dialog").waitFor({ state: "hidden", timeout: 5000 });

  // Open `待整理`, stash sample.pdf, metrics.csv, deploy-env.yaml, tone.wav, demo.gif, checklistCard via drag
  await wbRoot.locator(".yj-unsorted-trigger-fixed").click();
  await tray.waitFor({ state: "visible", timeout: 5000 });

  const stashTargets = [
    wbRoot.locator(".react-flow__node:has(.card.checklist)").first(),
    wbRoot.locator(".react-flow__node").filter({ has: page.locator('.card.image img[alt="demo.gif"]') }).first(),
    wbRoot.locator(".react-flow__node", { hasText: "tone.wav" }).first(),
    wbRoot.locator(".react-flow__node", { hasText: "deploy-env.yaml" }).first(),
    wbRoot.locator(".react-flow__node", { hasText: "metrics.csv" }).first(),
    wbRoot.locator(".react-flow__node", { hasText: "sample.pdf" }).first(),
  ];
  for (const nodeLoc of stashTargets) {
    await wbRoot.getByRole("button", { name: "适配全部" }).click();
    await page.waitForTimeout(150);
    if (!(await tray.isVisible())) {
      await wbRoot.locator(".yj-unsorted-trigger-fixed").click();
      await tray.waitFor({ state: "visible", timeout: 4000 });
    }
    const ensuredItem = await ensureNodeClearOfTray(page, wbRoot, nodeLoc, tray);
    const listBox = await tray.locator(".yj-u-list").boundingBox();
    assert.ok(listBox);
    // The default checklist has no visible header and its editable rows are nodrag.
    // Pick an exposed point on the drag surface at the current zoom.
    // fitView and the tray may still be settling. Require the same hittable
    // point on two consecutive frames, including at fractional desktop DPI.
    const grip = await nodeLoc.evaluate(async (node) => {
      function findGrip() {
        const rect = node.getBoundingClientRect();
        for (const dy of [2, 4, 8, 12, rect.height - 3, rect.height / 2]) {
          for (const fx of [0.3, 0.5, 0.7, 0.12, 0.88]) {
            const x = Math.round(rect.left + rect.width * fx);
            const y = Math.round(rect.top + dy);
            const hit = document.elementFromPoint(x, y);
            if (hit?.closest(".react-flow__node") === node &&
                !hit.closest(".nodrag, .react-flow__handle, button, input, textarea, audio, video, [contenteditable=true]")) {
              return { x, y };
            }
          }
        }
      }
      const deadline = performance.now() + 3000;
      let previous;
      while (node.isConnected && performance.now() < deadline) {
        await new Promise(requestAnimationFrame);
        const point = findGrip();
        if (point && point.x === previous?.x && point.y === previous.y) return point;
        previous = point;
      }
      const rect = node.getBoundingClientRect();
      throw Error("No stable drag surface for " + node.dataset.id + " at " + JSON.stringify(rect));
    });
    assert.ok(grip, `No exposed drag surface: ${nodeLoc}`);
    await page.mouse.move(grip.x, grip.y);
    await page.mouse.down();
    await page.mouse.move(
      ensuredItem.trayBox.x + ensuredItem.trayBox.width / 2,
      listBox.y + 16,
      { steps: 12 },
    );
    await tray.locator(".yj-u-drop-line.is-incoming").waitFor({ state: "visible", timeout: 3000 });
    await page.mouse.up();
    await nodeLoc.waitFor({ state: "hidden", timeout: 8000 });
    await page.waitForTimeout(200);
  }

  // Verify badge-free isomorphic cards across document, audio, image, checklist, note in `待整理`
  const isomorphicAudit = await page.evaluate(() => {
    const cards = [...document.querySelectorAll(".youjula-workbench-root .yj-unsorted-tray .yj-u-card")];
    const items = cards.map((el) => ({
      kind: el.getAttribute("data-card-kind") || "",
      text: (el.textContent || "").trim(),
      imgCount: el.querySelectorAll("img").length,
      brokenImgs: [...el.querySelectorAll("img")].filter((img) => !img.complete || img.naturalWidth === 0).length,
      hasCompactDocFlex: Boolean(el.querySelector(".yj-doc-card.is-compact .yj-doc-compact")),
      compactFlexDir: el.querySelector(".yj-doc-compact")
        ? getComputedStyle(el.querySelector(".yj-doc-compact")).flexDirection
        : "",
      compactDisplay: el.querySelector(".yj-doc-compact")
        ? getComputedStyle(el.querySelector(".yj-doc-compact")).display
        : "",
    }));
    return items;
  });
  for (const kind of ["document", "audio", "image", "checklist", "note"]) {
    assert.ok(
      isomorphicAudit.some((i) => i.kind === kind),
      `Expected isomorphic '${kind}' card in 待整理 tray; got [${isomorphicAudit.map((i) => i.kind).join(", ")}]`,
    );
  }
  for (const item of isomorphicAudit) {
    assert.equal(
      /\b(?:NOTE|TODO|DOC|IMAGE)\b/.test(item.text),
      false,
      `Isomorphic '${item.kind}' card must be badge-free: ${item.text.slice(0, 80)}`,
    );
    if (["document", "audio", "checklist", "note"].includes(item.kind)) {
      assert.equal(
        item.imgCount,
        0,
        `Non-image '${item.kind}' card in 待整理 must render zero <img> elements`,
      );
    }
    if (item.kind === "image") {
      assert.equal(item.brokenImgs, 0, "Image/GIF card in 待整理 must have zero broken <img>");
    }
  }
  const pdfTrayCard = isomorphicAudit.find((i) => i.text.includes("sample.pdf"));
  assert.ok(pdfTrayCard?.hasCompactDocFlex, "Compact PDF in 待整理 must render .yj-doc-compact");
  assert.equal(pdfTrayCard.compactDisplay, "flex", "Compact PDF .yj-doc-compact must use flex layout");
  assert.equal(pdfTrayCard.compactFlexDir, "row", "Compact PDF .yj-doc-compact must use horizontal row flex");

  // R4.2: Open Float Console alongside persistent `待整理`, assert Option A left-shift + focus swap, capture coexistence screenshot
  await wbRoot.getByRole("button", { name: "打开 AI 控制台" }).click();
  const coexistConsole = wbRoot.locator(".console.yj-cmd-console:not(.collapsed)");
  await coexistConsole.waitFor({ state: "visible", timeout: 5000 });
  await coexistConsole.getByRole("button", { name: "Float" }).click();
  await page.waitForTimeout(250);

  const coexistGeom = await page.evaluate(() => {
    const con = document.querySelector(".youjula-workbench-root .console.yj-cmd-console.float");
    const tr = document.querySelector(".youjula-workbench-root .yj-unsorted-tray");
    const cr = con?.getBoundingClientRect();
    const trRect = tr?.getBoundingClientRect();
    return {
      vw: document.querySelector(".youjula-workbench-root")?.getBoundingClientRect().width ?? window.innerWidth,
      conRight: cr ? cr.x + cr.width : 0,
      trayLeft: trRect ? trRect.x : 0,
      conZ: con ? Number(getComputedStyle(con).zIndex || 0) : 0,
      trayZ: tr ? Number(getComputedStyle(tr).zIndex || 0) : 0,
    };
  });
  assert.ok(
    coexistGeom.conRight <= coexistGeom.trayLeft + 4,
    `Float Console Option A must shift left of 待整理 tray: ${JSON.stringify(coexistGeom)}`,
  );
  // Click tray -> tray gets focus zIndex; click console header -> console gets focus zIndex
  await tray.locator(".yj-unsorted-head").click();
  await page.waitForTimeout(100);
  const zAfterTrayClick = await page.evaluate(() => ({
    conZ: Number(getComputedStyle(document.querySelector(".youjula-workbench-root .console.yj-cmd-console.float")).zIndex || 0),
    trayZ: Number(getComputedStyle(document.querySelector(".youjula-workbench-root .yj-unsorted-tray")).zIndex || 0),
  }));
  assert.ok(zAfterTrayClick.trayZ >= zAfterTrayClick.conZ, "Clicking tray must elevate tray focus z-index");

  await coexistConsole.locator(".yj-cmd-header").click();
  await page.waitForTimeout(100);
  const zAfterConsoleClick = await page.evaluate(() => ({
    conZ: Number(getComputedStyle(document.querySelector(".youjula-workbench-root .console.yj-cmd-console.float")).zIndex || 0),
    trayZ: Number(getComputedStyle(document.querySelector(".youjula-workbench-root .yj-unsorted-tray")).zIndex || 0),
  }));
  assert.ok(zAfterConsoleClick.conZ >= zAfterConsoleClick.trayZ, "Clicking console must elevate console focus z-index");

  if (m3ShotDir) {
    await page.screenshot({ path: resolve(m3ShotDir, "02-unsorted-isomorphic-console-coexist.png") });
  }

  // Drag compact PDF (`sample.pdf`) from `待整理` back to canvas -> must restore compact 340x100 size!
  const pdfTrayLoc = tray.locator('.yj-u-card[data-card-kind="document"]', { hasText: "sample.pdf" }).first();
  const pdfTrayBox = await pdfTrayLoc.boundingBox();
  const paneRoundTripBox = await wbRoot.locator(".react-flow__pane").boundingBox();
  assert.ok(pdfTrayBox && paneRoundTripBox);
  const rtDropPt = await findBlankPanePoint(page, paneRoundTripBox, coexistGeom.trayLeft - 40);
  await page.mouse.move(pdfTrayBox.x + pdfTrayBox.width / 2, pdfTrayBox.y + pdfTrayBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(rtDropPt.x, rtDropPt.y, { steps: 12 });
  await page.mouse.up();
  await wbRoot.locator(".card.document", { hasText: "sample.pdf" }).waitFor({ state: "visible", timeout: 8000 });
  await page.waitForTimeout(250);

  const diskAfterPdfRoundTrip = await readDiskState();
  const pdfPlacementRoundTrip = diskAfterPdfRoundTrip.snapshot.placements.find(
    (p) => !p.frame && p.sourceId === pdfSource.id,
  );
  assert.ok(pdfPlacementRoundTrip, "Expected compact PDF placement after 待整理->canvas round-trip");
  assert.equal(pdfPlacementRoundTrip.w, 340, "Compact PDF round-trip width must stay 340");
  assert.equal(pdfPlacementRoundTrip.h, 100, "Compact PDF round-trip height must stay 100 (no 240px stretch)");

  // Collapse Console and close `待整理` cleanly
  await coexistConsole.getByRole("button", { name: "Minimize" }).click();
  await coexistConsole.waitFor({ state: "hidden", timeout: 3000 });
  await wbRoot.getByRole("button", { name: "收起待整理" }).click();
  await tray.waitFor({ state: "hidden", timeout: 3000 });

  // Wait for debounced view saves, then verify state.json stayed compact with zero view ledger bloat
  await page.waitForTimeout(550);
  const stateStat = await stat(statePath);
  const diskFinal = await readDiskState();
  const viewLedgerEntries = Object.values(diskFinal.ledger || {}).filter((entry) =>
    entry.changes?.every((ch) => ch.table === "views"),
  );
  const totalLedgerEntries = Object.keys(diskFinal.ledger || {}).length;
  assert.equal(viewLedgerEntries.length, 0, "state.json ledger must contain zero view entries");
  assert.ok(totalLedgerEntries <= 80, `Expected capped ledger <= 80 entries, got ${totalLedgerEntries}`);
  assert.ok(stateStat.size < 160 * 1024, `Expected compact state.json < 160 KB after 4 E2E suites, got ${stateStat.size}`);

  assert.equal(pageErrors.length, 0, `Page errors: ${pageErrors.join("; ")}`);
  assert.equal(consoleErrors.length, 0, `Console errors: ${consoleErrors.join("; ")}`);

  console.log(
    JSON.stringify(
      {
        status: "PASS",
        vaultPath,
        avgPanZoomStepMs,
        viewMenuHeight: viewMenuMetrics.height,
        stateJsonBytes: stateStat.size,
        zoomTier: idleGpuState.zoomTier,
        screenshots: [
          shotOverview,
          shotUnsorted,
          shotSettingsConsole,
          shotViewMenu,
          shotLinkL1,
          shotLinkNear,
          shotSchemeALib,
          shotTrashDrawer,
          shotPhase3B,
        ].map((p) => p.replaceAll("\\", "/")),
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
        path: resolve(evidenceDir, "debug-canvas-a3-failure.png"),
      });
    }
  } catch {}
  throw err;
} finally {
  await browser.close();
}
