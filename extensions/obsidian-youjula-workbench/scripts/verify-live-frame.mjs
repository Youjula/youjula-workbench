/**
 * Automated Playwright verification for Universal Live Frames (.md Mermaid / .svg / .html),
 * bidirectional TODO.md disk hot-sync, snapshot rollback, and 1-click Copy for Agent
 * against an isolated Obsidian 1.12.7 host running ONLY `.local/test-vault` on CDP 19225.
 */
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import {
  auditCanvasNodeHandlesAndSelection,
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
  agentOutputDir,
  cdpUrl,
} = resolveCdpConfig(root, "live-frame");
const artifactsDir = evidenceDir.replaceAll("\\", "/");
await mkdir(artifactsDir, { recursive: true });

const browser = await chromium.connectOverCDP(cdpUrl);
const pageErrors = [];
const consoleErrors = [];

const workflowV1 = [
  "# 研发架构工作流",
  "",
  "```mermaid",
  "flowchart LR",
  "  Input[用户需求] --> Plan[方案对齐]",
  "  Plan --> Build[代码落地]",
  "  Build --> Sync[画布热同步]",
  "```",
  "",
  "等待外部 Agent 继续补充下一步节点。",
  "",
].join("\n");

const workflowV2 = [
  "# 研发架构工作流",
  "",
  "```mermaid",
  "flowchart LR",
  "  Input[用户需求] --> Plan[方案对齐]",
  "  Plan --> Build[代码落地]",
  "  Build --> Verify[真机验收通过]",
  "  Verify --> Sync[画布热同步]",
  "```",
  "",
  "已由外部 CLI Agent 增量追加「真机验收通过」阶段并刷新。",
  "",
].join("\n");

const svgV1 = [
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 420 180" width="420" height="180">',
  '  <rect width="420" height="180" rx="12" fill="#f8fafc"/>',
  '  <rect x="24" y="54" width="108" height="62" rx="10" fill="#eef2ff" stroke="#4f46e5" stroke-width="1.5"/>',
  '  <text x="78" y="89" text-anchor="middle" font-size="13" font-family="sans-serif" fill="#312e81">Vault 原文件</text>',
  '  <path d="M132 85 L178 85" stroke="#6366f1" stroke-width="2" marker-end="url(#arr)"/>',
  '  <rect x="180" y="54" width="110" height="62" rx="10" fill="#f0fdf4" stroke="#15803d" stroke-width="1.5"/>',
  '  <text x="235" y="89" text-anchor="middle" font-size="13" font-family="sans-serif" fill="#14532d">Obsidian 监听</text>',
  '  <path d="M290 85 L322 85" stroke="#6366f1" stroke-width="2"/>',
  '  <rect x="324" y="54" width="74" height="62" rx="10" fill="#ffffff" stroke="#d4d4d8" stroke-width="1.5"/>',
  '  <text x="361" y="89" text-anchor="middle" font-size="12" font-family="sans-serif" fill="#18181b">画布卡片</text>',
  "</svg>",
].join("\n");

const htmlV1 = [
  "<!doctype html>",
  '<html lang="zh-CN"><body style="margin:0;padding:14px;font-family:sans-serif;background:#ffffff;color:#18181b">',
  '  <div style="font-size:13px;font-weight:600;margin-bottom:8px">沙盒交互预览 · v1</div>',
  '  <div style="font-size:12px;color:#52525b;margin-bottom:10px">运行在 allow-scripts 隔离 iframe 内</div>',
  '  <button id="demo-btn" style="padding:6px 12px;border-radius:8px;border:1px solid #d4d4d8;background:#f4f4f6;cursor:pointer" onclick="this.textContent=\'已响应点击\'">点击验证隔离交互</button>',
  "</body></html>",
].join("\n");

async function readDiskState() {
  return JSON.parse(await readFile(statePath, "utf8"));
}

async function readClipboardText(page) {
  return page.evaluate(async () => {
    const req = globalThis.require;
    const electron = req?.("electron");
    if (electron?.clipboard) {
      return electron.clipboard.readText();
    }
    return navigator.clipboard.readText();
  });
}

async function waitForBoardCount(expectedCount, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const st = await readDiskState();
      if (st.snapshot.boards.length >= expectedCount) return st;
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  throw Error(`Timed out waiting for boards.length >= ${expectedCount}`);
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

  // Ensure seeded Vault files exist before opening the Live Frame picker.
  await mkdir(agentOutputDir, { recursive: true });
  const workflowDiskPath = resolve(agentOutputDir, "workflow.md");
  const svgDiskPath = resolve(agentOutputDir, "architecture.svg");
  const htmlDiskPath = resolve(agentOutputDir, "preview.html");
  await Promise.all([
    writeFile(workflowDiskPath, workflowV1, "utf8"),
    writeFile(svgDiskPath, svgV1, "utf8"),
    writeFile(htmlDiskPath, htmlV1, "utf8"),
  ]);
  await page.waitForTimeout(500);

  const trustLabels = [
    "信任仓库作者并启用插件",
    "Trust author and enable plugins",
    "开启第三方插件",
    "Turn on community plugins",
  ];
  let clickedTrustPrompt = false;
  const trustDeadline = Date.now() + 15000;
  while (Date.now() < trustDeadline) {
    const hasCommand = await page.evaluate(() =>
      Boolean(window.app?.commands?.commands?.["youjula-workbench:open-youjula-workbench"]),
    );
    if (hasCommand) break;
    let clicked = false;
    for (const label of trustLabels) {
      const btn = page.getByRole("button", { name: label, exact: true });
      if ((await btn.count()) > 0 && (await btn.first().isVisible())) {
        await btn.first().click();
        clickedTrustPrompt = true;
        clicked = true;
        await page.waitForTimeout(400);
        break;
      }
    }
    if (!clicked) {
      await page.waitForTimeout(150);
    }
  }

  await page.waitForFunction(
    () => Boolean(window.app?.commands?.commands?.["youjula-workbench:open-youjula-workbench"]),
    null,
    { timeout: 15000 },
  );

  if (clickedTrustPrompt) {
    const modalDeadline = Date.now() + 1500;
    while (Date.now() < modalDeadline) {
      const closeBtn = page.locator(".modal-container .modal-close-button");
      if ((await closeBtn.count()) > 0 && (await closeBtn.first().isVisible())) {
        await closeBtn.first().click();
        await page.waitForTimeout(200);
        break;
      }
      await page.waitForTimeout(100);
    }
  }
  for (let i = 0; i < 4; i++) {
    const closeBtn = page.locator(".modal-container .modal-close-button");
    if ((await closeBtn.count()) > 0 && (await closeBtn.first().isVisible())) {
      await closeBtn.first().click();
      await page.waitForTimeout(200);
    } else {
      break;
    }
  }

  // Open Youjula Workbench cleanly.
  const opened = await page.evaluate(() =>
    window.app.commands.executeCommandById("youjula-workbench:open-youjula-workbench"),
  );
  assert.equal(opened, true);

  const rootLoc = page.locator(".youjula-workbench-root");
  await rootLoc.waitFor({ state: "visible", timeout: 15000 });
  await page.waitForTimeout(600);

  // Create a clean fresh board via Top Island board popover so screenshots stay uncluttered.
  const initialBoards = (await readDiskState()).snapshot.boards.length;
  await rootLoc.locator('[data-yj-trigger="board"]').click();
  await rootLoc.locator(".yj-pop-create-btn").click();
  const stateWithNewBoard = await waitForBoardCount(initialBoards + 1);
  const newBoardId = stateWithNewBoard.snapshot.boards.at(-1).id;
  await page.waitForTimeout(500);

  // 0) Verify docked Embedded-File Picker (no full-screen backdrop, >=40px rows, filters) & exclude internal 画板/ notes.
  await rootLoc.locator('.yj-a3-palette button[aria-label="嵌入文件"]').click();
  const initialPicker = rootLoc.locator('[data-yj-popover="live-file"].yj-live-picker');
  await initialPicker.waitFor({ state: "visible", timeout: 8000 });
  assert.equal(
    await rootLoc.locator(".yj-live-picker-backdrop").count(),
    0,
    "Expected docked picker without full-screen backdrop",
  );
  await initialPicker.locator(".yj-live-picker-item").first().waitFor({ state: "visible", timeout: 8000 });
  await page.waitForTimeout(200);

  const pickerAudit = await initialPicker.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    const items = Array.from(el.querySelectorAll(".yj-live-picker-item"));
    const listRect = el.querySelector(".yj-live-picker-list")?.getBoundingClientRect();
    const leakedInternal = items
      .map((btn) => btn.textContent || "")
      .filter((t) => t.includes("Youjula Workbench/画板/") || t.includes("Youjula Workbench/回收站"));
    const boxes = items.map((btn) => {
      const r = btn.getBoundingClientRect();
      return { y: r.y, height: r.height, bottom: r.bottom };
    });
    return { count: items.length, leakedInternal, boxes, listRect, pickerLeft: rect.left };
  });
  assert.ok(pickerAudit.count >= 3, `Expected at least 3 picker items, got ${pickerAudit.count}`);
  assert.equal(
    pickerAudit.leakedInternal.length,
    0,
    `Picker leaked internal notes: ${pickerAudit.leakedInternal.join(" | ")}`,
  );
  for (let i = 0; i < pickerAudit.boxes.length; i++) {
    assert.ok(
      pickerAudit.boxes[i].height >= 40,
      `Expected picker row ${i} height >= 40, got ${pickerAudit.boxes[i].height}`,
    );
    if (i > 0) {
      assert.ok(
        pickerAudit.boxes[i].y >= pickerAudit.boxes[i - 1].bottom - 1,
        `Picker rows ${i - 1} and ${i} overlapped: prevBottom=${pickerAudit.boxes[i - 1].bottom}, curY=${pickerAudit.boxes[i].y}`,
      );
    }
  }
  await initialPicker.locator(".yj-live-picker-filter", { hasText: "矢量图" }).click();
  await page.waitForTimeout(150);
  const svgFilteredCount = await initialPicker.locator(".yj-live-picker-item").count();
  assert.equal(svgFilteredCount, 1, `Expected 1 SVG file under 矢量图 filter, got ${svgFilteredCount}`);
  await initialPicker.locator(".yj-live-picker-filter", { hasText: "全部" }).click();
  await page.waitForTimeout(150);

  const shotPicker = `${artifactsDir}/48-fixed-picker.png`;
  await page.screenshot({ path: shotPicker });

  // Pick workflow.md directly from the open picker, then verify 已在本板 badge and mount remaining artifacts.
  await initialPicker.locator(".yj-live-picker-search input").fill("workflow.md");
  await initialPicker.locator(".yj-live-picker-item", { hasText: "workflow.md" }).first().click();
  await initialPicker.waitFor({ state: "hidden", timeout: 5000 });

  // Helper to mount a file via the docked Embedded File picker.
  const openPickerAndWaitFor = async (expectedFileName) => {
    await rootLoc.locator('.yj-a3-palette button[aria-label="嵌入文件"]').click();
    const picker = rootLoc.locator('[data-yj-popover="live-file"].yj-live-picker');
    await picker.waitFor({ state: "visible", timeout: 8000 });
    await picker
      .locator(".yj-live-picker-search input")
      .fill(expectedFileName);
    const row = picker
      .locator(".yj-live-picker-item", { hasText: expectedFileName })
      .first();
    await row.waitFor({ state: "visible", timeout: 8000 });
    return { picker, row };
  };

  {
    const { row } = await openPickerAndWaitFor("workflow.md");
    await row.locator(".yj-live-picker-item-mounted", { hasText: "已在本板" }).waitFor({
      state: "visible",
      timeout: 3000,
    });
    await rootLoc.locator('.yj-a3-palette button[aria-label="嵌入文件"]').click();
    await rootLoc.locator('[data-yj-popover="live-file"].yj-live-picker').waitFor({ state: "hidden", timeout: 4000 });
  }

  // 1) Mount architecture.svg, preview.html, and create TODO checklist via left spine.
  {
    const { row } = await openPickerAndWaitFor("architecture.svg");
    await row.click();
    await rootLoc.locator(".yj-live-picker").waitFor({ state: "hidden", timeout: 5000 });
  }
  {
    const { row } = await openPickerAndWaitFor("preview.html");
    await row.click();
    await rootLoc.locator(".yj-live-picker").waitFor({ state: "hidden", timeout: 5000 });
  }
  await rootLoc.locator('.yj-a3-palette button[aria-label="待办"]').click();
  await rootLoc.locator(".card.checklist").first().waitFor({ state: "visible", timeout: 8000 });
  await page.waitForTimeout(300);

  // Collapse Obsidian left sidebar for a clean panoramic view of all mounted Live Frames.
  await page.evaluate(() => {
    window.app?.workspace?.leftSplit?.collapse?.();
  });
  // Fit all 4 cards cleanly into view.
  await rootLoc.locator('.yj-a3-nav button[aria-label="适配全部"]').click();
  await page.waitForTimeout(700);

  // Locate the 4 cards on the board.
  const mdCard = rootLoc.locator(".card.live-frame", { hasText: "workflow.md" });
  const svgCard = rootLoc.locator(".card.live-frame", { hasText: "architecture.svg" });
  const htmlCard = rootLoc.locator(".card.live-frame", { hasText: "preview.html" });
  const todoCard = rootLoc.locator(".card.checklist").first();

  await Promise.all([
    mdCard.waitFor({ state: "visible", timeout: 10000 }),
    svgCard.waitFor({ state: "visible", timeout: 10000 }),
    htmlCard.waitFor({ state: "visible", timeout: 10000 }),
    todoCard.waitFor({ state: "visible", timeout: 10000 }),
  ]);

  // Verify native Obsidian Mermaid SVG renders in workflow.md Live Frame.
  await mdCard.locator(".yj-live-md svg").first().waitFor({ state: "visible", timeout: 15000 });

  // Verify SVG renders via XSS-safe blob: <img> without inline raw <svg> elements.
  await svgCard.locator("img.yj-live-svg-img").waitFor({ state: "visible", timeout: 10000 });
  const svgCheck = await svgCard.locator("img.yj-live-svg-img").evaluate((el) => ({
    src: el.getAttribute("src") || "",
    complete: el.complete,
    naturalWidth: el.naturalWidth,
  }));
  assert.ok(svgCheck.src.startsWith("blob:"), `Expected blob: URL for SVG img, got ${svgCheck.src}`);
  assert.ok(svgCheck.complete && svgCheck.naturalWidth > 0, "Expected decoded SVG image");

  // Verify HTML renders in sandbox="allow-scripts" iframe without allow-same-origin.
  const iframeSandbox = await htmlCard.locator("iframe.yj-live-iframe").getAttribute("sandbox");
  assert.equal(iframeSandbox, "allow-scripts");

  // Verify card geometry: unclipped .card.live-frame, protruding handles, <=40px header height.
  const mdGeom = await mdCard.evaluate((el) => {
    const style = getComputedStyle(el);
    const cardRect = el.getBoundingClientRect();
    // fitView can zoom above 100% on maximized desktops. Measure the header in
    // layout pixels, while checking protruding handles in screen coordinates.
    const header = el.querySelector(".yj-live-header");
    const leftHandle = el.querySelector('.react-flow__handle[data-handlepos="left"]')?.getBoundingClientRect();
    const rightHandle = el.querySelector('.react-flow__handle[data-handlepos="right"]')?.getBoundingClientRect();
    return {
      overflow: style.overflow,
      cardRect,
      headerH: header?.offsetHeight ?? 0,
      leftHandle,
      rightHandle,
    };
  });
  assert.notEqual(mdGeom.overflow, "hidden", "Expected .card.live-frame overflow to stay visible for handles");
  assert.ok(mdGeom.headerH > 0 && mdGeom.headerH <= 40, `Expected compact live-frame header <= 40px, got ${mdGeom.headerH}`);
  assert.ok(mdGeom.leftHandle && mdGeom.leftHandle.width >= 6 && mdGeom.leftHandle.x < mdGeom.cardRect.x + 2, "Expected unclipped left handle");
  assert.ok(mdGeom.rightHandle && mdGeom.rightHandle.width >= 6 && mdGeom.rightHandle.right > mdGeom.cardRect.right - 2, "Expected unclipped right handle");

  // An untitled checklist hides its header. Name it through the expanded view
  // so the progress indicator and the header's AI handoff are exercised below.
  const todoHeader = todoCard.locator("header.yj-checklist-header");
  assert.equal(await todoHeader.isVisible(), false, "Default checklist should hide its header");
  const todoId = await todoCard.evaluate((el) => el.closest(".react-flow__node").dataset.id);
  await rootLoc.locator(`.node-toolbar button[data-expand="${todoId}"]`).click();
  const todoDialog = rootLoc.locator('.node-dialog[data-expand-kind="checklist"]');
  await todoDialog.getByRole("button", { name: "重命名清单", exact: true }).click();
  const todoTitle = todoDialog.getByLabel("待办清单标题", { exact: true });
  await todoTitle.fill("研发验收清单");
  await todoTitle.press("Enter");
  await todoHeader.filter({ hasText: "研发验收清单" }).waitFor({ state: "visible", timeout: 5000 });
  await page.keyboard.press("Escape");
  await todoDialog.waitFor({ state: "hidden", timeout: 5000 });
  const todoHeaderH = await todoHeader.evaluate((el) => el.offsetHeight);
  assert.ok(todoHeaderH > 0 && todoHeaderH <= 40, `Expected compact checklist header <= 40px, got ${todoHeaderH}`);

  // Verify HTML card is non-sticky when selected & dragged by body, and opt-in toggle enables iframe clicks.
  await htmlCard.locator(".yj-live-header").click();
  await page.waitForTimeout(200);
  const selectedPointerEvents = await htmlCard
    .locator("iframe.yj-live-iframe")
    .evaluate((el) => getComputedStyle(el).pointerEvents);
  assert.equal(selectedPointerEvents, "none", "Expected selected HTML iframe to remain pointer-events: none until unlocked");

  // Stationary click on locked HTML body should reveal protective hint banner briefly.
  const bodyBox = await htmlCard.locator(".yj-live-body").boundingBox();
  assert.ok(bodyBox, "Expected HTML card body box");
  await page.mouse.click(bodyBox.x + bodyBox.width * 0.5, bodyBox.y + bodyBox.height * 0.5);
  await htmlCard.locator(".yj-live-locked-hint").waitFor({ state: "visible", timeout: 3000 });

  const htmlBoxBefore = await htmlCard.boundingBox();
  assert.ok(htmlBoxBefore, "Expected HTML card boundingBox");
  const dragCx = htmlBoxBefore.x + htmlBoxBefore.width * 0.5;
  const dragCy = htmlBoxBefore.y + htmlBoxBefore.height * 0.6;
  await page.mouse.move(dragCx, dragCy);
  await page.mouse.down();
  await page.mouse.move(dragCx, dragCy + 150, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(300);
  const htmlBoxAfterDrop = await htmlCard.boundingBox();
  assert.ok(
    htmlBoxAfterDrop && htmlBoxAfterDrop.y > htmlBoxBefore.y + 80,
    `Expected HTML card body drag to move node cleanly: before=${JSON.stringify(htmlBoxBefore)}, after=${JSON.stringify(htmlBoxAfterDrop)}`,
  );
  await page.mouse.move(dragCx + 180, dragCy + 260, { steps: 8 });
  await page.waitForTimeout(300);
  const htmlBoxAfterMove = await htmlCard.boundingBox();
  assert.ok(
    htmlBoxAfterMove &&
      Math.abs(htmlBoxAfterMove.x - htmlBoxAfterDrop.x) < 3 &&
      Math.abs(htmlBoxAfterMove.y - htmlBoxAfterDrop.y) < 3,
    `HTML card stuck to pointer after release! afterDrop=${JSON.stringify(htmlBoxAfterDrop)}, afterMove=${JSON.stringify(htmlBoxAfterMove)}`,
  );

  // Verify Escape locks interactive mode when focus is in parent window, and clicking 锁定 locks even after iframe interaction.
  const iframeLoc = htmlCard.locator("iframe.yj-live-iframe");
  const toggleBtn = htmlCard.locator('[data-live-interactive-toggle="true"]');
  await toggleBtn.click();
  await page.waitForTimeout(150);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(150);
  assert.equal(
    await iframeLoc.evaluate((el) => getComputedStyle(el).pointerEvents),
    "none",
    "Expected Escape to lock interactive mode before iframe steals focus",
  );

  await toggleBtn.click();
  await page.waitForTimeout(150);
  const unlockedPointerEvents = await iframeLoc.evaluate(
    (el) => getComputedStyle(el).pointerEvents,
  );
  assert.equal(unlockedPointerEvents, "auto");
  const iframeGeom = await iframeLoc.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return {
      left: r.left,
      top: r.top,
      width: r.width,
      height: r.height,
      clientWidth: el.clientWidth,
      clientHeight: el.clientHeight,
    };
  });
  const demoBtn = htmlCard.frameLocator("iframe.yj-live-iframe").locator("#demo-btn");
  const demoLocalRect = await demoBtn.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { left: r.left, top: r.top, width: r.width, height: r.height };
  });
  const clickX =
    iframeGeom.left +
    ((demoLocalRect.left + demoLocalRect.width / 2) * iframeGeom.width) /
      Math.max(1, iframeGeom.clientWidth);
  const clickY =
    iframeGeom.top +
    ((demoLocalRect.top + demoLocalRect.height / 2) * iframeGeom.height) /
      Math.max(1, iframeGeom.clientHeight);
  await page.mouse.click(clickX, clickY);
  await page.waitForTimeout(200);
  const demoBtnText = await demoBtn.textContent();
  if (demoBtnText !== "已响应点击") {
    throw Error(
      `Expected #demo-btn text '已响应点击', got '${demoBtnText}'; click=(${clickX},${clickY}); iframeGeom=${JSON.stringify(iframeGeom)}; demoLocalRect=${JSON.stringify(demoLocalRect)}; consoleErrors=${JSON.stringify(consoleErrors)}; pageErrors=${JSON.stringify(pageErrors)}`,
    );
  }
  await toggleBtn.click();
  await page.waitForTimeout(150);
  const relockedPointerEvents = await iframeLoc.evaluate(
    (el) => getComputedStyle(el).pointerEvents,
  );
  assert.equal(relockedPointerEvents, "none");

  // Drag HTML card back up so panoramic screenshot stays compact, then re-fit view.
  const boxNow = await htmlCard.boundingBox();
  if (boxNow) {
    const bx = boxNow.x + boxNow.width * 0.5;
    const by = boxNow.y + boxNow.height * 0.6;
    await page.mouse.move(bx, by);
    await page.mouse.down();
    await page.mouse.move(bx, by - 150, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(250);
  }
  await rootLoc.locator('.yj-a3-nav button[aria-label="适配全部"]').click();
  await page.waitForTimeout(500);
  await mdCard.locator(".yj-live-header").click();
  await page.waitForTimeout(200);
  await rootLoc.locator(".node-toolbar button[data-expand]").first().click();
  const expandedLive = rootLoc.locator(".node-dialog .yj-live-card.is-expanded");
  await expandedLive.waitFor({ state: "visible", timeout: 5000 });
  assert.equal(
    await expandedLive.locator('button[aria-label="打开原文件"]').count(),
    0,
    "Expanded LiveFrameCard should not duplicate 打开原文件 button",
  );
  await page.keyboard.press("Escape");
  await expandedLive.waitFor({ state: "hidden", timeout: 5000 });

  await page.waitForTimeout(400);
  const shotLight = `${artifactsDir}/49-fixed-canvas-light.png`;
  await page.screenshot({ path: shotLight });

  // 2) Populate TODO checklist via Vault disk sync, then verify placeholder + obsidian:// drop + AI 产出 + hover bundle + external sync/revert.
  const stBeforeSync = await readDiskState();
  const todoPlacement = stBeforeSync.snapshot.placements.find(
    (p) =>
      p.boardId === newBoardId &&
      !p.frame &&
      stBeforeSync.snapshot.sources.find((s) => s.id === p.sourceId)?.kind === "checklist",
  );
  assert.ok(todoPlacement, "Expected TODO checklist placement in state.json");
  const todoRelPath = stBeforeSync.sourceNotePaths?.[todoPlacement.sourceId];
  assert.ok(todoRelPath, "Expected tracked Vault .md path for TODO checklist card");
  const todoDiskPath = resolve(vaultDir, todoRelPath);
  const todoRawInit = await readFile(todoDiskPath, "utf8");
  const todoSeeded = todoRawInit.replace(
    "- [ ] ",
    "- [ ] 明确当前目标\n- [ ] 复制上下文给外部 AI 执行\n- [ ] 验收结果并勾选完成",
  );
  await writeFile(todoDiskPath, todoSeeded, "utf8");
  await todoCard
    .locator(".yj-checklist-progress", { hasText: "0/3" })
    .waitFor({ state: "visible", timeout: 10000 });

  const todoRawAfter = todoSeeded
    .replace("- [ ] 明确当前目标", "- [x] 明确当前目标")
    .replace(
      "- [ ] 验收结果并勾选完成",
      "- [ ] 验收结果并勾选完成\n- [ ] 外部 Agent 新增的回归项",
    );

  // Connect TODO right handle -> mdCard left handle to test hover purple bundle preview & 1-hop copy.
  const todoRightHandle = todoCard.locator('.react-flow__handle[data-handlepos="right"]');
  const mdLeftHandle = mdCard.locator('.react-flow__handle[data-handlepos="left"]');
  const h1 = await todoRightHandle.boundingBox();
  const h2 = await mdLeftHandle.boundingBox();
  assert.ok(h1 && h2, "Expected handle bounding boxes for edge connect");
  await page.mouse.move(h1.x + h1.width / 2, h1.y + h1.height / 2);
  await page.mouse.down();
  await page.mouse.move(h2.x + h2.width / 2, h2.y + h2.height / 2, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(400);

  // Hover "交给外部 AI" button -> purple highlight appears on both cards, then click & open 查看内容 modal!
  const todoAgentBtn = todoCard.locator('button[aria-label="交给外部 AI"]');
  await todoHeader.hover();
  await todoAgentBtn.hover({ timeout: 5000 });
  await page.waitForTimeout(150);
  const previewCount = await rootLoc.locator(".react-flow__node.yj-agent-bundle-preview").count();
  assert.ok(previewCount >= 2, `Expected >=2 highlighted nodes on hover, got ${previewCount}`);
  const shotHover = `${artifactsDir}/51-agent-bundle-hover.png`;
  await page.screenshot({ path: shotHover });

  await todoAgentBtn.click();
  await page.waitForTimeout(200);
  const copiedText = await readClipboardText(page);
  assert.ok(copiedText.includes(todoRelPath.replaceAll("\\", "/")), "Clipboard should include TODO Vault path");
  assert.ok(copiedText.includes("- [ ] 复制上下文给外部 AI 执行"), "Clipboard should include unchecked TODO items");
  assert.ok(copiedText.includes("### 同步约定"), "Clipboard should include Agent sync convention");

  const viewPromptBtn = rootLoc.locator(".yj-canvas-toast .yj-toast-undo", { hasText: "查看内容" });
  await viewPromptBtn.waitFor({ state: "visible", timeout: 4000 });
  await viewPromptBtn.click();
  const promptModal = rootLoc.locator(".yj-agent-prompt-modal");
  await promptModal.waitFor({ state: "visible", timeout: 4000 });
  await page.keyboard.press("Escape");
  await promptModal.waitFor({ state: "hidden", timeout: 4000 });

  await Promise.all([
    writeFile(workflowDiskPath, workflowV2, "utf8"),
    writeFile(todoDiskPath, todoRawAfter, "utf8"),
  ]);

  // Wait for silent in-place hot-reload on BOTH cards without reloading Obsidian!
  await mdCard
    .locator(".yj-live-sync-pill", { hasText: "AI 已更新" })
    .waitFor({ state: "visible", timeout: 10000 });
  await mdCard
    .locator(".yj-live-md", { hasText: "真机验收通过" })
    .waitFor({ state: "visible", timeout: 10000 });
  await todoCard
    .locator(".yj-checklist-progress", { hasText: "1/4" })
    .waitFor({ state: "visible", timeout: 10000 });
  await todoCard
    .locator(".yj-live-action-btn.is-revert")
    .waitFor({ state: "visible", timeout: 5000 });

  const fillStyle = await todoCard
    .locator(".yj-checklist-bar-fill")
    .evaluate((el) => el.style.width);
  assert.equal(fillStyle, "25%");

  await page.waitForTimeout(300);
  const shotSynced = `${artifactsDir}/46-real-live-frame-synced.png`;
  await page.screenshot({ path: shotSynced });

  // Switch Obsidian to dark mode & assert persistent AI 已更新 strip stays intact across theme change!
  await page.evaluate(() => {
    window.app?.changeTheme?.("obsidian");
  });
  await page.waitForFunction(
    () => document.body.classList.contains("theme-dark"),
    null,
    { timeout: 6000 },
  );
  await mdCard
    .locator(".yj-live-sync-pill", { hasText: "AI 已更新" })
    .waitFor({ state: "visible", timeout: 4000 });
  await page.waitForTimeout(400);
  const shotDark = `${artifactsDir}/50-fixed-canvas-dark.png`;
  await page.screenshot({ path: shotDark });

  // Restore moonstone light theme cleanly.
  await page.evaluate(() => {
    window.app?.changeTheme?.("moonstone");
  });
  await page.waitForFunction(
    () => document.body.classList.contains("theme-light") || !document.body.classList.contains("theme-dark"),
    null,
    { timeout: 6000 },
  );

  // 3) Verify 1-click Rollback on workflow.md restores v1 to disk!
  await mdCard.locator(".yj-live-action-btn.is-revert").click();
  const revertDeadline = Date.now() + 8000;
  let revertedText = "";
  while (Date.now() < revertDeadline) {
    revertedText = await readFile(workflowDiskPath, "utf8");
    if (!revertedText.includes("真机验收通过") && revertedText.includes("方案对齐")) {
      break;
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  assert.equal(
    revertedText,
    workflowV1,
    "Expected clicking 退回上一版 on Live Frame to restore original workflow.md on disk",
  );

  // Verify Ctrl+Z after external sync does NOT produce an Undo target changed error banner.
  await rootLoc.locator(".canvas").click({ position: { x: 40, y: 40 } });
  await page.keyboard.press("Control+z");
  await page.waitForTimeout(400);
  const errTexts = await rootLoc.locator(".error-banner").allTextContents();
  assert.equal(
    errTexts.filter((t) => t.includes("Undo target changed")).length,
    0,
    `Ctrl+Z produced stale Undo conflict: ${errTexts.join("; ")}`,
  );

  // 4) Test "新建空白占位" -> external write -> "AI 已生成" -> "✓ 收到"
  await rootLoc.locator('.yj-a3-palette button[aria-label="嵌入文件"]').click();
  const phPicker = rootLoc.locator('[data-yj-popover="live-file"].yj-live-picker');
  await phPicker.waitFor({ state: "visible", timeout: 5000 });
  await phPicker.getByRole("button", { name: "新建空白占位", exact: true }).click();
  await phPicker.locator(".yj-live-picker-placeholder-input").fill("placeholder-draft");
  await phPicker.locator(".yj-live-picker-ext-pill", { hasText: ".svg" }).click();
  await phPicker.locator(".yj-live-picker-placeholder-submit").click();
  const placeholderCard = rootLoc.locator(".card.live-frame", { hasText: "placeholder-draft.svg" });
  await placeholderCard.waitFor({ state: "visible", timeout: 8000 });
  await placeholderCard
    .locator(".yj-live-empty.is-waiting", { hasText: "等待外部 AI 生成此文件" })
    .waitFor({ state: "visible", timeout: 4000 });
  const placeholderDiskPath = resolve(agentOutputDir, "placeholder-draft.svg");
  await writeFile(placeholderDiskPath, svgV1, "utf8");
  await placeholderCard
    .locator(".yj-live-sync-pill", { hasText: "AI 已生成" })
    .waitFor({ state: "visible", timeout: 10000 });
  await placeholderCard.locator(".yj-live-action-btn.is-ack").click();
  await placeholderCard.locator(".yj-live-sync-pill").waitFor({ state: "hidden", timeout: 4000 });

  // 5) Test Channel 1 obsidian://open capture-phase drop + tracked note anti-nesting guard
  const dropTestPath = resolve(agentOutputDir, "drop-test.md");
  await writeFile(dropTestPath, "# 文件树拖拽成功\n\n从 Obsidian 文件树直接挂载。", "utf8");
  await page.waitForTimeout(300);
  const encVault = encodeURIComponent(vaultName);
  await page.evaluate((uri) => {
    const target = document.querySelector(".youjula-workbench-root .canvas-region .react-flow__pane")
      || document.querySelector(".youjula-workbench-root .canvas-region");
    if (!target) throw Error("Missing canvas target for drop");
    const r = target.getBoundingClientRect();
    const dt = new DataTransfer();
    dt.setData("text/uri-list", uri);
    dt.setData("text/plain", uri);
    const opts = { bubbles: true, cancelable: true, dataTransfer: dt, clientX: r.left + r.width * 0.5, clientY: r.top + r.height * 0.5 };
    target.dispatchEvent(new DragEvent("dragover", opts));
    target.dispatchEvent(new DragEvent("drop", opts));
  }, `obsidian://open?vault=${encVault}&file=Youjula%20Workbench%2FAgent%E4%BA%A7%E5%87%BA%2Fdrop-test.md`);
  await rootLoc.locator(".card.live-frame", { hasText: "drop-test.md" }).waitFor({ state: "visible", timeout: 8000 });

  const liveCountBeforeTracked = await rootLoc.locator(".card.live-frame").count();
  const todoUri = `obsidian://open?vault=${encVault}&file=${encodeURIComponent(todoRelPath.replaceAll("\\", "/"))}`;
  await page.evaluate((uri) => {
    const target = document.querySelector(".youjula-workbench-root .canvas-region .react-flow__pane")
      || document.querySelector(".youjula-workbench-root .canvas-region");
    const r = target.getBoundingClientRect();
    const dt = new DataTransfer();
    dt.setData("text/plain", uri);
    target.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt, clientX: r.left + r.width * 0.4, clientY: r.top + r.height * 0.4 }));
  }, todoUri);
  await rootLoc.locator(".yj-canvas-toast", { hasText: "已在当前画板上" }).waitFor({ state: "visible", timeout: 4000 });
  assert.equal(await rootLoc.locator(".card.live-frame").count(), liveCountBeforeTracked);

  // 6) Drag the unmounted AI output from 待整理 onto a clear spot on the canvas.
  await writeFile(resolve(agentOutputDir, "inbox-new.svg"), svgV1, "utf8");
  await page.waitForTimeout(400);
  await rootLoc.locator(".yj-unsorted-trigger-fixed").click();
  await rootLoc.locator(".yj-unsorted-tray .yj-u-filter", { hasText: "AI 产出" }).click();
  const aiInboxCard = rootLoc.locator('.yj-unsorted-tray [data-ai-output-path*="inbox-new.svg"]');
  await aiInboxCard.waitFor({ state: "visible", timeout: 8000 });
  const shotInbox = `${artifactsDir}/52-ai-output-inbox.png`;
  await page.screenshot({ path: shotInbox });
  await aiInboxCard.scrollIntoViewIfNeeded();
  const from = await aiInboxCard.boundingBox();
  const drop = await rootLoc.locator(".react-flow__pane").evaluate((pane) => {
    const bounds = pane.getBoundingClientRect();
    const tray = pane.closest(".youjula-workbench-root").querySelector(".yj-unsorted-tray");
    const right = Math.min(bounds.right, tray.getBoundingClientRect().left);
    for (const fy of [0.76, 0.62, 0.4, 0.25, 0.85]) {
      for (const fx of [0.55, 0.33, 0.78, 0.2, 0.9]) {
        const x = Math.round(bounds.left + (right - bounds.left) * fx);
        const y = Math.round(bounds.top + bounds.height * fy);
        if (document.elementFromPoint(x, y) === pane) return { x, y };
      }
    }
    return null;
  });
  assert.ok(from && drop, "Expected an AI output card and an unobstructed canvas drop point");
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(drop.x, drop.y, { steps: 14 });
  const ghost = rootLoc.locator(".yj-drag-ghost.is-card.active", { hasText: "inbox-new.svg" });
  await ghost.waitFor({ state: "visible", timeout: 3000 });
  const dragAudit = await ghost.evaluate((el, { x, y }) => {
    const root = el.closest(".youjula-workbench-root");
    const tray = root.querySelector(".yj-unsorted-tray");
    return {
      hitsPane: document.elementFromPoint(x, y) === root.querySelector(".react-flow__pane"),
      pointerEvents: getComputedStyle(el).pointerEvents,
      ghostZ: Number(getComputedStyle(el).zIndex),
      trayZ: Number(getComputedStyle(tray).zIndex),
    };
  }, drop);
  assert.equal(dragAudit.hitsPane, true, "AI output preview must not block the drop target");
  assert.equal(dragAudit.pointerEvents, "none");
  assert.ok(dragAudit.ghostZ > dragAudit.trayZ, "AI output preview must be above the tray");
  const shotInboxDrag = `${artifactsDir}/52b-ai-output-mid-drag.png`;
  await page.screenshot({ path: shotInboxDrag });
  await page.mouse.up();
  await rootLoc.locator(".card.live-frame", { hasText: "inbox-new.svg" }).waitFor({ state: "visible", timeout: 8000 });
  await aiInboxCard.waitFor({ state: "hidden", timeout: 5000 });
  await rootLoc.locator(".yj-unsorted-tray .yj-u-close").click();

  // 7) Test in-place .md embedded-file source quick-edit without injecting frontmatter
  await rootLoc.locator('.yj-a3-nav button[aria-label="适配全部"]').click();
  await page.waitForTimeout(350);
  await mdCard.locator(".yj-live-header").click();
  await page.waitForTimeout(150);
  await mdCard.locator('button[aria-label="编辑原文件源码"]').click();
  const inlineEditor = mdCard.locator("textarea.yj-live-editor");
  await inlineEditor.waitFor({ state: "visible", timeout: 5000 });
  await inlineEditor.fill(`${workflowV1}\n已在画布内直接快改源码。\n`);
  await mdCard.locator('button[aria-label="保存源码"]').click();
  await mdCard.locator(".yj-live-md", { hasText: "已在画布内直接快改源码。" }).waitFor({
    state: "visible",
    timeout: 8000,
  });
  await mdCard.locator(".yj-live-md svg").first().waitFor({ state: "visible", timeout: 8000 });
  const diskAfterInlineEdit = await readFile(workflowDiskPath, "utf8");
  assert.ok(
    diskAfterInlineEdit.includes("已在画布内直接快改源码。"),
    "Expected inline edit to persist to Vault workflow.md",
  );
  assert.equal(
    /youjula_id|youjula:card-end/.test(diskAfterInlineEdit),
    false,
    "Inline embedded file edit must never inject plugin frontmatter or card markers",
  );

  // 7b) Press Escape after typing in inline editor -> preview DOM & Mermaid SVG must remain visible cleanly
  await mdCard.locator(".yj-live-md").dblclick();
  await inlineEditor.waitFor({ state: "visible", timeout: 5000 });
  await inlineEditor.fill(`${diskAfterInlineEdit}\n未保存的Esc临时草稿\n`);
  await inlineEditor.press("Escape");
  await inlineEditor.waitFor({ state: "hidden", timeout: 5000 });
  await mdCard.locator(".yj-live-md", { hasText: "已在画布内直接快改源码。" }).waitFor({
    state: "visible",
    timeout: 5000,
  });
  await mdCard.locator(".yj-live-md svg").first().waitFor({ state: "visible", timeout: 5000 });
  const diskAfterCancel = await readFile(workflowDiskPath, "utf8");
  assert.equal(
    diskAfterCancel.includes("未保存的Esc临时草稿"),
    false,
    "Cancelled inline edit must not write unsaved text to disk",
  );

  // 8) Test NoteCard external AI disk sync banner + 1-click revert
  await rootLoc.locator('.yj-a3-palette button[aria-label="便签"]').click();
  const noteCard = rootLoc.locator(".card.note").first();
  await noteCard.waitFor({ state: "visible", timeout: 8000 });
  let noteRelPath = "";
  const noteDeadline = Date.now() + 8000;
  while (Date.now() < noteDeadline) {
    const st = await readDiskState();
    const notePl = st.snapshot.placements.find(
      (p) =>
        p.boardId === newBoardId &&
        !p.frame &&
        st.snapshot.sources.find((s) => s.id === p.sourceId)?.kind === "note",
    );
    if (notePl && st.sourceNotePaths?.[notePl.sourceId]) {
      noteRelPath = st.sourceNotePaths[notePl.sourceId];
      break;
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  assert.ok(noteRelPath, "Expected tracked Vault .md path for created NoteCard");
  const noteDiskPath = resolve(vaultDir, noteRelPath);
  const noteDiskDeadline = Date.now() + 5000;
  let noteOrigRaw = "";
  while (Date.now() < noteDiskDeadline) {
    try {
      noteOrigRaw = await readFile(noteDiskPath, "utf8");
      if (noteOrigRaw.includes("<!-- youjula:card-end -->")) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  assert.ok(noteOrigRaw.includes("<!-- youjula:card-end -->"), "Expected NoteCard wrapper marker on disk");
  const noteAiRaw = noteOrigRaw.replace(
    "<!-- youjula:card-end -->",
    "外部 AI 补充的便签段落\n\n<!-- youjula:card-end -->",
  );
  await writeFile(noteDiskPath, noteAiRaw, "utf8");
  await noteCard.locator(".yj-live-sync-pill", { hasText: "AI 已更新" }).waitFor({
    state: "visible",
    timeout: 10000,
  });
  await noteCard.locator(".yj-note-rich-view", { hasText: "外部 AI 补充的便签段落" }).waitFor({
    state: "visible",
    timeout: 8000,
  });
  await noteCard.locator(".yj-live-action-btn.is-revert").click();
  await noteCard.locator(".yj-live-sync-pill").waitFor({ state: "hidden", timeout: 6000 });
  const noteRevertDeadline = Date.now() + 5000;
  let revertedDiskRaw = "";
  while (Date.now() < noteRevertDeadline) {
    try {
      revertedDiskRaw = await readFile(noteDiskPath, "utf8");
      if (
        revertedDiskRaw.includes("<!-- youjula:card-end -->") &&
        !revertedDiskRaw.includes("外部 AI 补充的便签段落")
      ) {
        break;
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  assert.ok(
    revertedDiskRaw.includes("<!-- youjula:card-end -->"),
    "Expected NoteCard wrapper marker preserved on disk after revert",
  );
  assert.equal(
    revertedDiskRaw.includes("外部 AI 补充的便签段落"),
    false,
    "Expected NoteCard revert to remove AI-appended paragraph on disk",
  );

  // 9) Test universal media & data/PDF drops via Vault file drop (GIF, WAV, MP4, CSV, PDF) + Link + Sub-Board + universal handle & selection audit across ALL 9 node types
  const mediaDropDir = resolve(vaultDir, "MediaDrop");
  await mkdir(mediaDropDir, { recursive: true });
  const gif1x1 = Buffer.from(
    "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
    "base64",
  );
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
  const csvSample = "模块,状态\n嵌入文件,已就绪\n通用媒体,已通过\n文档表格,宽列校验,额外列可见\n";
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

  const mp4Header = Buffer.from([
    0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70,
    0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00,
    0x69, 0x73, 0x6f, 0x6d, 0x69, 0x73, 0x6f, 0x32,
  ]);
  await Promise.all([
    writeFile(resolve(mediaDropDir, "demo.gif"), gif1x1),
    writeFile(resolve(mediaDropDir, "tone.wav"), wavHeader),
    writeFile(resolve(mediaDropDir, "clip.mp4"), mp4Header),
    writeFile(resolve(mediaDropDir, "metrics.csv"), csvSample, "utf8"),
    writeFile(resolve(mediaDropDir, "sample.pdf"), minimalPdf, "utf8"),
  ]);
  await page.waitForTimeout(300);

  const dropMediaUris = [
    `obsidian://open?vault=${encVault}&file=MediaDrop%2Fdemo.gif`,
    `obsidian://open?vault=${encVault}&file=MediaDrop%2Ftone.wav`,
    `obsidian://open?vault=${encVault}&file=MediaDrop%2Fclip.mp4`,
    `obsidian://open?vault=${encVault}&file=MediaDrop%2Fmetrics.csv`,
    `obsidian://open?vault=${encVault}&file=MediaDrop%2Fsample.pdf`,
  ].join("\n");
  await page.evaluate((uris) => {
    const target =
      document.querySelector(".youjula-workbench-root .canvas-region .react-flow__pane") ||
      document.querySelector(".youjula-workbench-root .canvas-region");
    if (!target) throw Error("Missing canvas target for media drop");
    const r = target.getBoundingClientRect();
    const dt = new DataTransfer();
    dt.setData("text/uri-list", uris);
    dt.setData("text/plain", uris);
    const opts = {
      bubbles: true,
      cancelable: true,
      dataTransfer: dt,
      clientX: r.left + r.width * 0.65,
      clientY: r.top + r.height * 0.55,
    };
    target.dispatchEvent(new DragEvent("dragover", opts));
    target.dispatchEvent(new DragEvent("drop", opts));
  }, dropMediaUris);

  const gifCard = rootLoc.locator('.card.image:has(img[alt="demo.gif"])');
  const wavCard = rootLoc.locator(".card.audio", { hasText: "tone.wav" });
  const mp4Card = rootLoc.locator('.card.video:has(.media-reader[title^="clip.mp4 ·"])');
  const csvCard = rootLoc.locator(".card.document", { hasText: "metrics.csv" });
  const pdfCard = rootLoc.locator(".card.document", { hasText: "sample.pdf" });
  await Promise.all([
    gifCard.waitFor({ state: "visible", timeout: 10000 }),
    wavCard.waitFor({ state: "visible", timeout: 10000 }),
    mp4Card.waitFor({ state: "visible", timeout: 10000 }),
    csvCard.waitFor({ state: "visible", timeout: 10000 }),
    pdfCard.waitFor({ state: "visible", timeout: 10000 }),
  ]);
  await gifCard.locator("img").waitFor({ state: "visible", timeout: 8000 });
  await wavCard.locator("audio").waitFor({ state: "visible", timeout: 8000 });

  // Also add a Link card and Sub-Board portal so ALL 9 node types are present on canvas simultaneously
  await rootLoc.locator('.yj-a3-palette button[aria-label="链接"]').click();
  const linkEntryDlg = rootLoc.locator(".node-dialog.link-entry");
  await linkEntryDlg.waitFor({ state: "visible", timeout: 4000 });
  await linkEntryDlg.getByLabel("链接网址").fill("https://nonexistent.invalid/all-handles-check");
  await linkEntryDlg.getByRole("button", { name: "添加链接" }).click();
  await rootLoc.locator(".card.link").first().waitFor({ state: "visible", timeout: 8000 });

  await rootLoc.locator(".yj-a3-lib-btn").click();
  const libPopAll = rootLoc.locator(".yj-library-pop");
  await libPopAll.waitFor({ state: "visible", timeout: 4000 });
  await libPopAll.getByRole("button", { name: /子画板/ }).click();
  await libPopAll.waitFor({ state: "hidden", timeout: 4000 });
  const sbTileAll = rootLoc.locator(".react-flow__node:has(.yj-sb-tile)").first();
  await sbTileAll.waitFor({ state: "visible", timeout: 6000 });

  // Verify CSV table preview inside expanded dialog
  await csvCard.locator(".document-summary").dblclick();
  const csvDialog = rootLoc.locator(".node-dialog");
  await csvDialog.waitFor({ state: "visible", timeout: 5000 });
  await csvDialog.locator("table.yj-doc-table td", { hasText: "通用媒体" }).waitFor({
    state: "visible",
    timeout: 5000,
  });
  await csvDialog.locator("table.yj-doc-table td", { hasText: "额外列可见" }).waitFor({
    state: "visible",
    timeout: 5000,
  });
  const shotCsvModal = `${artifactsDir}/54-csv-table-preview.png`;
  await page.screenshot({ path: shotCsvModal });
  await page.keyboard.press("Escape");
  await csvDialog.waitFor({ state: "hidden", timeout: 5000 });

  // Verify PDF native preview or graceful fallback renders with 0 errors
  await pdfCard.locator(".document-summary").dblclick();
  const pdfDialog = rootLoc.locator(".node-dialog");
  await pdfDialog.waitFor({ state: "visible", timeout: 5000 });
  await pdfDialog.locator(".document-reader").waitFor({ state: "visible", timeout: 5000 });
  await page.waitForTimeout(400);
  await page.keyboard.press("Escape");
  await pdfDialog.waitFor({ state: "hidden", timeout: 5000 });

  await rootLoc.locator('.yj-a3-nav button[aria-label="适配全部"]').click();
  await page.waitForTimeout(450);

  // Select the Sub-Board portal and run universal unclipped handle & selection border audit across ALL 9 node types!
  await sbTileAll.click({ position: { x: 24, y: 24 } });
  await page.waitForTimeout(200);
  await auditCanvasNodeHandlesAndSelection(page, [
    "note",
    "checklist",
    "link",
    "image",
    "document",
    "audio",
    "video",
    "live-frame",
    "subboard",
  ]);
  if (m3ShotDir) {
    await page.screenshot({ path: resolve(m3ShotDir, "01-canvas-nodes-handles-subboard.png") });
  }

  const shotFinal = `${artifactsDir}/53-final-panoramic-canvas.png`;
  await page.screenshot({ path: shotFinal });

  assert.equal(pageErrors.length, 0, `Page errors: ${pageErrors.join("; ")}`);
  assert.equal(consoleErrors.length, 0, `Console errors: ${consoleErrors.join("; ")}`);

  console.log(
    JSON.stringify(
      {
        status: "PASS",
        vaultPath,
        newBoardId,
        iframeSandbox,
        svgSrcPrefix: svgCheck.src.slice(0, 10),
        todoRelPath,
        noteRelPath,
        clipboardChars: copiedText.length,
        screenshots: [shotPicker, shotLight, shotHover, shotSynced, shotDark, shotInbox, shotInboxDrag, shotCsvModal, shotFinal],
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
        path: `${artifactsDir}/45b-live-frame-failure.png`,
      });
    }
  } catch {}
  throw err;
} finally {
  await browser.close();
}
