/**
 * Automated Playwright verification for Sub-Boards (Waves 1–3) against an
 * isolated Obsidian 1.12.7 host running ONLY `.local/test-vault` on CDP port 19225.
 */
import assert from "node:assert/strict";
import { readdir, readFile, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import {
  assertCssPxWithin,
  auditCanvasNodeHandlesAndSelection,
  CSS_1PX_RANGE,
  resolveCdpConfig,
} from "./lib/cdp-helpers.mjs";

if (process.argv.length !== 3 || process.argv[2] !== "--enable-host") {
  throw Error("Explicit --enable-host flag required");
}

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const {
  expectedVault,
  evidenceDir,
  m3ShotDir,
  statePath,
  boardsNotesDir,
  cdpUrl,
} = resolveCdpConfig(root);

const browser = await chromium.connectOverCDP(cdpUrl);
const pageErrors = [];
const consoleErrors = [];

async function readDiskState() {
  return JSON.parse(await readFile(statePath, "utf8"));
}

async function waitForDiskCondition(predicate, label, timeoutMs = 12000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr;
  while (Date.now() < deadline) {
    try {
      const st = await readDiskState();
      const val = await predicate(st);
      if (val) return val;
    } catch (err) {
      lastErr = err;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw Error(
    `Timed out waiting for ${label}${lastErr ? `: ${String(lastErr)}` : ""}`,
  );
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
      out.push(full.replaceAll("\\", "/"));
    }
  }
  return out;
}

async function findBlankPanePoints(page, paneBox) {
  return page.evaluate((box) => {
    const guardSelector =
      ".nopan, .nowheel, .react-flow__node, .yj-cmd-console, .yj-a3-palette, .yj-a3-island, .yj-a3-nav, .yj-trash-pill, .yj-unsorted-tray, [data-yj-popover]";
    const out = [];
    for (const fy of [0.22, 0.42, 0.65, 0.78]) {
      for (const fx of [0.2, 0.34, 0.5, 0.68, 0.8]) {
        const x = box.x + Math.round(box.width * fx);
        const y = box.y + Math.round(box.height * fy);
        const el = document.elementFromPoint(x, y);
        if (!el) continue;
        if (!el.closest(".youjula-workbench-root .react-flow__pane")) continue;
        if (el.closest(guardSelector) === null) out.push({ x, y });
      }
    }
    return out;
  }, paneBox);
}

function boxesDisjoint(a, b, tolerance = 2) {
  return (
    a.x >= b.x + b.width - tolerance ||
    a.x + a.width <= b.x + tolerance ||
    a.y >= b.y + b.height - tolerance ||
    a.y + a.height <= b.y + tolerance
  );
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
    return window.app.commands.executeCommandById(
      "youjula-workbench:open-youjula-workbench",
    );
  });

  const wbRoot = page.locator(".youjula-workbench-root");
  await wbRoot.waitFor({ state: "visible", timeout: 15000 });
  await wbRoot.locator(".yj-a3-island").waitFor({ state: "visible", timeout: 10000 });
  await wbRoot.locator(".yj-a3-palette").waitFor({ state: "visible", timeout: 10000 });
  const staleConsole = wbRoot.locator('.console.yj-cmd-console:not([aria-hidden="true"])');
  if ((await staleConsole.count()) > 0 && (await staleConsole.first().isVisible())) {
    await staleConsole.first().getByRole("button", { name: "Minimize" }).click();
    await staleConsole.first().waitFor({ state: "hidden", timeout: 3000 });
  }

  // Create a clean workspace board via Tree Popover so sub-board scenarios sit on an uncluttered canvas
  const beforeBoardIds = new Set((await readDiskState()).snapshot.boards.map((b) => b.id));
  await wbRoot.locator('[data-yj-trigger="board"]').click();
  await wbRoot.locator(".yj-pop-board").waitFor({ state: "visible", timeout: 4000 });
  await wbRoot.locator(".yj-pop-create-btn").click();

  const parentBoard = await waitForDiskCondition(
    (st) => st.snapshot.boards.find((b) => !beforeBoardIds.has(b.id) && !b.parentBoardId),
    "fresh root board creation",
  );
  const parentBoardId = parentBoard.id;
  await page.waitForTimeout(250);

  // 1) Palette Create: Sub-Board tile appears & persists child board + portal
  await wbRoot.locator(".yj-a3-lib-btn").click();
  const libPop = wbRoot.locator(".yj-library-pop");
  await libPop.waitFor({ state: "visible", timeout: 4000 });
  await libPop.getByRole("button", { name: /子画板/ }).click();
  await libPop.waitFor({ state: "hidden", timeout: 4000 });
  const subNode = wbRoot.locator(".react-flow__node:has(.yj-sb-tile)").first();
  await subNode.waitFor({ state: "visible", timeout: 6000 });
  const portalId = await subNode.getAttribute("data-id");
  assert.ok(portalId, "Expected data-id on sub-board node");

  const { childBoard } = await waitForDiskCondition((st) => {
    const portal = st.snapshot.placements.find(
      (p) => p.id === portalId && p.boardId === parentBoardId,
    );
    const child = portal?.subBoardId
      ? st.snapshot.boards.find((b) => b.id === portal.subBoardId)
      : null;
    if (portal && portal.sourceId === "" && child?.parentBoardId === parentBoardId) {
      return { portal, childBoard: child };
    }
    return null;
  }, "persisted subboard.create");
  const childBoardId = childBoard.id;

  // 2) Side-Docked Appearance Popover (Non-Overlapping) + Full Cover + Framed Cover + Escape + Selection Parity
  await subNode.click();
  const toolbar = wbRoot.locator(".node-toolbar");
  await toolbar.waitFor({ state: "visible", timeout: 4000 });
  await auditCanvasNodeHandlesAndSelection(page, ["subboard"]);
  await toolbar.locator('button[title^="外观"]').click();

  const pop = page.locator('[data-yj-popover="subboard-appearance"]');
  await pop.waitFor({ state: "visible", timeout: 4000 });
  const dataSide = await pop.getAttribute("data-side");
  assert.ok(
    ["right", "left", "bottom", "top"].includes(dataSide),
    `Expected auto-docked data-side, got ${dataSide}`,
  );
  const nodeBox = await subNode.boundingBox();
  const popBox = await pop.boundingBox();
  assert.ok(nodeBox && popBox, "Expected node & popover bounding boxes");
  assert.equal(
    boxesDisjoint(nodeBox, popBox, 2),
    true,
    `Appearance popover must NOT overlap sub-board node: node=${JSON.stringify(nodeBox)} pop=${JSON.stringify(popBox)}`,
  );

  await pop.getByRole("button", { name: "封面背景" }).click();
  await pop.locator('button[title="靛蓝晨山"]').click();
  await subNode.locator(".yj-sb-tile.is-cover-full").waitFor({ state: "visible", timeout: 5000 });
  await page.waitForTimeout(250);
  const shotFullCover = resolve(evidenceDir, "22-subboard-cover-full-popover.png");
  await page.screenshot({ path: shotFullCover });

  await pop.getByRole("button", { name: "内嵌画框" }).click();
  await subNode.locator(".yj-sb-tile.is-cover-framed").waitFor({ state: "visible", timeout: 5000 });
  await page.waitForTimeout(200);
  const shotFramedCover = resolve(evidenceDir, "23-subboard-cover-framed.png");
  await page.screenshot({ path: shotFramedCover });

  await page.keyboard.press("Escape");
  await pop.waitFor({ state: "hidden", timeout: 4000 });
  assert.equal(await wbRoot.isVisible(), true);

  // 3) Pencil Inline Rename + Double-Click Drill-In + Note Inside Sub-Board on Disk
  await subNode.hover();
  const pencilBtn = subNode.locator(".yj-card-title-btn");
  await pencilBtn.click();
  const titleInput = subNode.locator(".yj-card-title-input");
  await titleInput.waitFor({ state: "visible", timeout: 3000 });
  await titleInput.fill("分镜视觉池");
  await titleInput.press("Enter");
  await waitForDiskCondition(
    (st) => st.snapshot.boards.find((b) => b.id === childBoardId)?.title === "分镜视觉池",
    "child board rename",
  );

  await subNode.locator(".yj-sb-tile").dblclick();
  const backBtn = wbRoot.locator(".yj-island-back-btn");
  await backBtn.waitFor({ state: "visible", timeout: 5000 });
  await wbRoot
    .locator(".yj-a3-crumbs")
    .filter({ hasText: "分镜视觉池" })
    .waitFor({ state: "visible", timeout: 4000 });

  await wbRoot.locator('.yj-a3-palette button[aria-label="便签"]').click();
  const childNotePath = await waitForDiskCondition(async (st) => {
    const childPlacements = st.snapshot.placements.filter((p) => p.boardId === childBoardId);
    if (childPlacements.length < 1) return null;
    const files = await listMarkdownRecursive(boardsNotesDir);
    return files.find((f) => f.includes("/分镜视觉池/")) ?? null;
  }, "markdown note inside 分镜视觉池/");
  await page.waitForTimeout(250);
  const shotDrilledIn = resolve(evidenceDir, "24-subboard-drilled-in-breadcrumbs.png");
  await page.screenshot({ path: shotDrilledIn });

  // 4) Alt+ArrowUp Return + Card Count + Tree Popover
  const childPaneBox = await wbRoot.locator(".react-flow__pane").boundingBox();
  assert.ok(childPaneBox);
  const childBlanks = await findBlankPanePoints(page, childPaneBox);
  assert.ok(childBlanks.length > 0, "Expected blank canvas point to blur inside sub-board");
  await page.mouse.click(childBlanks[0].x, childBlanks[0].y);
  await page.keyboard.press("Alt+ArrowUp");
  await backBtn.waitFor({ state: "hidden", timeout: 5000 });

  await subNode.waitFor({ state: "visible", timeout: 5000 });
  await subNode
    .locator(".yj-sb-meta")
    .filter({ hasText: "1 张卡" })
    .waitFor({ state: "visible", timeout: 4000 });

  await wbRoot.locator('[data-yj-trigger="board"]').click();
  const treePop = wbRoot.locator(".yj-pop-board");
  await treePop.waitFor({ state: "visible", timeout: 4000 });
  await treePop
    .locator(".yj-board-tree-row")
    .filter({ hasText: "分镜视觉池" })
    .filter({ hasText: "1 卡" })
    .waitFor({ state: "visible", timeout: 4000 });
  const treePopBox = await treePop.boundingBox();
  assert.ok(
    treePopBox && treePopBox.width >= 330,
    `Expected SubBoardTreePopover width >= 330px, got ${treePopBox?.width}`,
  );
  const treeTitleBox = await treePop
    .locator(".yj-board-tree-row")
    .filter({ hasText: "分镜视觉池" })
    .locator(".yj-board-tree-title")
    .boundingBox();
  assert.ok(
    treeTitleBox && treeTitleBox.width >= 60,
    `Expected non-crushed board title width >= 60px, got ${treeTitleBox?.width}`,
  );
  const shotTreePop = resolve(evidenceDir, "25-subboard-tree-popover.png");
  await page.screenshot({ path: shotTreePop });
  await page.keyboard.press("Escape");
  await treePop.waitFor({ state: "hidden", timeout: 3000 });

  // 5) Wave 3 Marquee Pack ("打包为子画板") + 1-Step Undo
  const parentPaneBox = await wbRoot.locator(".react-flow__pane").boundingBox();
  assert.ok(parentPaneBox);
  const blanks = await findBlankPanePoints(page, parentPaneBox);
  assert.ok(blanks.length >= 2, "Expected >=2 blank spots for dragging 2 notes");

  const dragNoteFromPalette = async (dropPt) => {
    const beforeIds = new Set(
      (await readDiskState()).snapshot.placements
        .filter((p) => p.boardId === parentBoardId)
        .map((p) => p.id),
    );
    const noteToolBox = await wbRoot
      .locator('.yj-a3-palette button[aria-label="便签"]')
      .boundingBox();
    assert.ok(noteToolBox);
    const sx = noteToolBox.x + noteToolBox.width / 2;
    const sy = noteToolBox.y + noteToolBox.height / 2;
    await page.mouse.move(sx, sy);
    await page.mouse.down();
    await page.mouse.move(dropPt.x, dropPt.y, { steps: 12 });
    await page.mouse.up();
    return waitForDiskCondition(
      (st) =>
        st.snapshot.placements.find(
          (p) => p.boardId === parentBoardId && !beforeIds.has(p.id),
        )?.id,
      "drag-created note placement",
    );
  };

  const n1Id = await dragNoteFromPalette(blanks[0]);
  const farBlank =
    blanks.find((pt) => Math.hypot(pt.x - blanks[0].x, pt.y - blanks[0].y) > 220) ??
    blanks[blanks.length - 1];
  const n2Id = await dragNoteFromPalette(farBlank);

  const n1Loc = wbRoot.locator(`.react-flow__node[data-id="${n1Id}"]`);
  const n2Loc = wbRoot.locator(`.react-flow__node[data-id="${n2Id}"]`);
  await n1Loc.waitFor({ state: "visible", timeout: 4000 });
  await n2Loc.waitFor({ state: "visible", timeout: 4000 });

  // Compare sub-board selection outline width against normal .card.selected (uniform 2px, no 5px thick border)
  await n1Loc.click({ position: { x: 24, y: 24 } });
  await page.waitForTimeout(100);
  const normalSelStyle = await n1Loc.locator(".card").evaluate((el) => {
    const cs = getComputedStyle(el);
    return { outlineWidth: cs.outlineWidth, outlineStyle: cs.outlineStyle };
  });
  await subNode.click({ position: { x: 24, y: 24 } });
  await page.waitForTimeout(100);
  const sbSelStyle = await subNode.locator(".yj-sb-tile").evaluate((el) => {
    const cs = getComputedStyle(el);
    return {
      borderTopWidth: cs.borderTopWidth,
      outlineWidth: cs.outlineWidth,
      outlineStyle: cs.outlineStyle,
    };
  });
  assert.equal(
    sbSelStyle.outlineWidth,
    normalSelStyle.outlineWidth,
    `Sub-board selected outline (${sbSelStyle.outlineWidth}) must match normal card (${normalSelStyle.outlineWidth})`,
  );
  assertCssPxWithin(
    sbSelStyle.borderTopWidth,
    CSS_1PX_RANGE,
    `Selected sub-board tile border must stay 1px, got ${sbSelStyle.borderTopWidth}`,
  );

  // Drag sub-board toward `待整理` (collapsed pill AND open tray) -> assert blocked feedback and sub-board stays on canvas
  const subBoxForDrag = await subNode.boundingBox();
  const pillTrigger = wbRoot.locator(".yj-unsorted-trigger-fixed");
  const pillBox = await pillTrigger.boundingBox();
  assert.ok(subBoxForDrag && pillBox);
  await page.mouse.move(subBoxForDrag.x + 24, subBoxForDrag.y + 24);
  await page.mouse.down();
  await page.mouse.move(pillBox.x + pillBox.width / 2, pillBox.y + pillBox.height / 2, { steps: 12 });
  assert.equal(
    await pillTrigger.getAttribute("data-drop-blocked"),
    "true",
    "Collapsed 待整理 pill must show data-drop-blocked='true' when hovering a sub-board",
  );
  await page.mouse.up();
  await page.waitForTimeout(200);
  assert.equal(await subNode.isVisible(), true, "Blocked sub-board must remain on canvas after pill drop");

  await pillTrigger.click();
  const sbTray = wbRoot.locator(".yj-unsorted-tray");
  await sbTray.waitFor({ state: "visible", timeout: 4000 });
  const sbBox2 = await subNode.boundingBox();
  const sbTrayBox = await sbTray.boundingBox();
  assert.ok(sbBox2 && sbTrayBox);
  await page.mouse.move(sbBox2.x + 24, sbBox2.y + 24);
  await page.mouse.down();
  await page.mouse.move(sbTrayBox.x + sbTrayBox.width / 2, sbTrayBox.y + sbTrayBox.height * 0.45, { steps: 12 });
  assert.equal(
    await sbTray.getAttribute("data-drop-blocked"),
    "true",
    "Open 待整理 tray must mark data-drop-blocked='true' when hovering a sub-board",
  );
  await sbTray.locator(".yj-u-blocked-banner").waitFor({ state: "visible", timeout: 3000 });
  await page.mouse.up();
  await page.waitForTimeout(200);
  assert.equal(await subNode.isVisible(), true, "Blocked sub-board must remain on canvas after tray drop");
  await wbRoot.getByRole("button", { name: "收起待整理" }).click();
  await sbTray.waitFor({ state: "hidden", timeout: 3000 });

  // Blur any auto-focused title/editor, click n1, Shift+click n2
  const postCreateBlanks = await findBlankPanePoints(page, parentPaneBox);
  if (postCreateBlanks.length > 0) {
    await page.mouse.click(postCreateBlanks[0].x, postCreateBlanks[0].y);
  }
  await n1Loc.click({ position: { x: 24, y: 24 } });
  await page.keyboard.down("Shift");
  await n2Loc.click({ position: { x: 24, y: 24 } });
  await page.keyboard.up("Shift");

  const multiBar = wbRoot.locator(".youjula-multi-toolbar");
  await multiBar.waitFor({ state: "visible", timeout: 5000 });
  const packBtn = multiBar.getByRole("button", { name: "打包为子画板" });
  await packBtn.waitFor({ state: "visible", timeout: 3000 });
  await packBtn.click();

  const { packedSubBoard, packedPortal } = await waitForDiskCondition((st) => {
    const newSb = st.snapshot.boards.find(
      (b) => b.parentBoardId === parentBoardId && b.id !== childBoardId,
    );
    if (!newSb) return null;
    const moved = st.snapshot.placements.filter((p) => p.boardId === newSb.id);
    const port = st.snapshot.placements.find(
      (p) => p.boardId === parentBoardId && p.subBoardId === newSb.id,
    );
    return moved.length === 2 && port ? { packedSubBoard: newSb, packedPortal: port } : null;
  }, "subboard.pack commit");

  await wbRoot
    .locator(`.react-flow__node[data-id="${packedPortal.id}"] .yj-sb-tile`)
    .waitFor({ state: "visible", timeout: 4000 });
  await page.waitForTimeout(250);
  const shotPacked = resolve(evidenceDir, "26-subboard-packed-portal.png");
  await page.screenshot({ path: shotPacked });

  // 1-step Undo removes packed sub-board & restores both notes to parentBoardId
  const undoBlanks = await findBlankPanePoints(page, parentPaneBox);
  if (undoBlanks.length > 0) {
    await page.mouse.click(undoBlanks[0].x, undoBlanks[0].y);
  }
  await page.keyboard.press("Control+z");
  await waitForDiskCondition((st) => {
    const gone = !st.snapshot.boards.some((b) => b.id === packedSubBoard.id);
    const restored1 = st.snapshot.placements.some(
      (p) => p.id === n1Id && p.boardId === parentBoardId,
    );
    const restored2 = st.snapshot.placements.some(
      (p) => p.id === n2Id && p.boardId === parentBoardId,
    );
    return gone && restored1 && restored2;
  }, "1-step pack Undo");

  // 6) Trash Safety & Restore for "分镜视觉池" portal (internal .md file preserved)
  await subNode.click({ position: { x: 24, y: 24 } });
  await toolbar.waitFor({ state: "visible", timeout: 4000 });
  await page.keyboard.press("Backspace");
  await subNode.waitFor({ state: "hidden", timeout: 5000 });
  await waitForDiskCondition(
    (st) => (st.trashedPlacements ?? []).some((t) => t.placement?.subBoardId === childBoardId),
    "subboard portal moved to Trash",
  );

  // Nested .md note must STILL exist on disk!
  await stat(childNotePath);

  // R6.2: After deleting sub-board portal, SubBoardTreePopover & Console 项目 tab must show ZERO `[无入口]`!
  await wbRoot.locator('[data-yj-trigger="board"]').click();
  const treeAfterDelete = wbRoot.locator(".yj-pop-board");
  await treeAfterDelete.waitFor({ state: "visible", timeout: 4000 });
  const treeDeleteText = (await treeAfterDelete.textContent()) ?? "";
  assert.equal(
    treeDeleteText.includes("[无入口]"),
    false,
    `SubBoardTreePopover must NOT show [无入口] after deleting sub-board portal: ${treeDeleteText}`,
  );
  await page.keyboard.press("Escape");
  await treeAfterDelete.waitFor({ state: "hidden", timeout: 3000 });

  await wbRoot.getByRole("button", { name: "打开 AI 控制台" }).click();
  const consoleCheck = wbRoot.locator(".console.yj-cmd-console:not(.collapsed)");
  await consoleCheck.waitFor({ state: "visible", timeout: 5000 });
  await consoleCheck.getByRole("tab", { name: "项目" }).click();
  await consoleCheck.locator(".yj-c4-seg").getByRole("tab", { name: /画板管理/ }).click();
  await consoleCheck.locator(".yj-c4-board-list").waitFor({ state: "visible", timeout: 4000 });
  const consoleBoardsText = (await consoleCheck.locator(".yj-c4-board-list").textContent()) ?? "";
  assert.equal(
    consoleBoardsText.includes("[无入口]"),
    false,
    `Console 项目 tab must NOT show [无入口] after deleting sub-board portal: ${consoleBoardsText}`,
  );
  await consoleCheck.getByRole("button", { name: "Minimize" }).click();
  await consoleCheck.waitFor({ state: "hidden", timeout: 3000 });

  await wbRoot.locator(".yj-trash-pill").click();
  const trashDrawer = wbRoot.locator(".yj-trash-drawer");
  await trashDrawer.waitFor({ state: "visible", timeout: 4000 });
  const drawerText = (await trashDrawer.textContent()) ?? "";
  assert.match(drawerText, /子画板入口/);
  assert.match(drawerText, /子画板入口已在切换器中隐藏/);
  assert.match(drawerText, /含 \d+ 张内部卡/);

  await trashDrawer.locator(".yj-trash-restore-btn").first().click();
  await subNode.waitFor({ state: "visible", timeout: 5000 });
  await waitForDiskCondition(
    (st) =>
      st.snapshot.placements.some(
        (p) => p.boardId === parentBoardId && p.subBoardId === childBoardId,
      ),
    "subboard portal restored from Trash",
  );
  await trashDrawer.getByRole("button", { name: "关闭垃圾桶" }).click();
  await trashDrawer.waitFor({ state: "hidden", timeout: 3000 });

  // R6.2: Create a disposable sub-board, delete its portal -> Empty Trash (deleteSubBoards: true) -> assert zero `[无入口]`!
  await wbRoot.locator(".yj-a3-lib-btn").click();
  await libPop.waitFor({ state: "visible", timeout: 4000 });
  await libPop.getByRole("button", { name: /子画板/ }).click();
  await libPop.waitFor({ state: "hidden", timeout: 4000 });
  const disposableInfo = await waitForDiskCondition((st) => {
    const port = st.snapshot.placements.find(
      (p) => p.boardId === parentBoardId && p.subBoardId && p.subBoardId !== childBoardId,
    );
    return port ? { portalId: port.id, boardId: port.subBoardId } : null;
  }, "disposable subboard creation");
  const disposableNode = wbRoot.locator(`.react-flow__node[data-id="${disposableInfo.portalId}"]`);
  await disposableNode.waitFor({ state: "visible", timeout: 5000 });
  await disposableNode.click({ position: { x: 24, y: 24 } });
  await page.keyboard.press("Backspace");
  await disposableNode.waitFor({ state: "hidden", timeout: 5000 });

  await wbRoot.locator(".yj-trash-pill").click();
  await trashDrawer.waitFor({ state: "visible", timeout: 4000 });
  await trashDrawer.locator(".yj-trash-empty-trigger").click();
  await trashDrawer.locator(".yj-trash-confirm-btn").click();
  await waitForDiskCondition(
    (st) =>
      !st.snapshot.boards.some((b) => b.id === disposableInfo.boardId) &&
      (st.trashedPlacements ?? []).length === 0,
    "emptyTrash with deleteSubBoards purged disposable subboard",
  );
  await trashDrawer.waitFor({ state: "hidden", timeout: 3000 });

  // Open SubBoardTreePopover & Console 项目 tab post-empty-trash -> verify ZERO `[无入口]` & capture screenshot!
  await wbRoot.locator('[data-yj-trigger="board"]').click();
  const treePostEmpty = wbRoot.locator(".yj-pop-board");
  await treePostEmpty.waitFor({ state: "visible", timeout: 4000 });
  const treePostEmptyText = (await treePostEmpty.textContent()) ?? "";
  assert.equal(
    treePostEmptyText.includes("[无入口]"),
    false,
    `SubBoardTreePopover must have zero [无入口] post-empty-trash: ${treePostEmptyText}`,
  );
  if (m3ShotDir) {
    await page.screenshot({ path: resolve(m3ShotDir, "07-subboard-deleted-switcher-clean.png") });
  }
  await page.keyboard.press("Escape");
  await treePostEmpty.waitFor({ state: "hidden", timeout: 3000 });

  await wbRoot.getByRole("button", { name: "打开 AI 控制台" }).click();
  await consoleCheck.waitFor({ state: "visible", timeout: 5000 });
  await consoleCheck.getByRole("tab", { name: "项目" }).click();
  await consoleCheck.locator(".yj-c4-seg").getByRole("tab", { name: /画板管理/ }).click();
  await consoleCheck.locator(".yj-c4-board-list").waitFor({ state: "visible", timeout: 4000 });
  const consolePostEmptyText = (await consoleCheck.locator(".yj-c4-board-list").textContent()) ?? "";
  assert.equal(
    consolePostEmptyText.includes("[无入口]"),
    false,
    `Console 项目 tab must have zero [无入口] post-empty-trash: ${consolePostEmptyText}`,
  );
  await consoleCheck.getByRole("button", { name: "Minimize" }).click();
  await consoleCheck.waitFor({ state: "hidden", timeout: 3000 });

  // 7) Regression: SubBoardTreePopover stays unblocked & never freezes when deleting empty and non-empty sub-boards
  await wbRoot.locator(".yj-a3-lib-btn").click();
  await libPop.waitFor({ state: "visible", timeout: 4000 });
  await libPop.getByRole("button", { name: /子画板/ }).click();
  await libPop.waitFor({ state: "hidden", timeout: 4000 });
  const emptySubInfo = await waitForDiskCondition((st) => {
    const port = st.snapshot.placements.find(
      (p) => p.boardId === parentBoardId && p.subBoardId && p.subBoardId !== childBoardId,
    );
    const board = port ? st.snapshot.boards.find((b) => b.id === port.subBoardId) : null;
    return port && board ? { portalId: port.id, boardId: board.id, title: board.title } : null;
  }, "empty subboard creation for SubBoardTreePopover delete regression");

  await wbRoot.locator('[data-yj-trigger="board"]').click();
  const popForDelete = wbRoot.locator(".yj-pop-board");
  await popForDelete.waitFor({ state: "visible", timeout: 4000 });
  const emptyRow = popForDelete.locator(`.yj-board-tree-row:has([aria-label="删除画板 ${emptySubInfo.title}"])`).last();
  await emptyRow.waitFor({ state: "visible", timeout: 4000 });
  const emptyTitleMetrics = await emptyRow.evaluate((row) => {
    const nameEl = row.querySelector(".yj-board-tree-name");
    const titleEl = row.querySelector(".yj-board-tree-title");
    return {
      nameWidth: nameEl?.getBoundingClientRect().width ?? 0,
      titleWidth: titleEl?.getBoundingClientRect().width ?? 0,
      truncated: titleEl ? titleEl.scrollWidth > titleEl.clientWidth + 1 : true,
    };
  });
  assert.equal(
    emptyTitleMetrics.truncated,
    false,
    `Empty subboard title must not be truncated: ${JSON.stringify(emptyTitleMetrics)}`,
  );
  assert.ok(
    emptyTitleMetrics.nameWidth >= 100,
    `Expected readable empty subboard title slot >= 100px, got ${emptyTitleMetrics.nameWidth}`,
  );
  await emptyRow.locator(".yj-board-tree-edit.danger").click();
  await waitForDiskCondition(
    (st) => !st.snapshot.boards.some((b) => b.id === emptySubInfo.boardId),
    "1-click empty subboard delete inside open SubBoardTreePopover (zero freeze)",
    4000,
  );
  await emptyRow.waitFor({ state: "hidden", timeout: 4000 });

  // Also verify confirmed delete for non-empty sub-board inside the still-open SubBoardTreePopover
  const nonEmptyRow = popForDelete.locator('.yj-board-tree-row:has([aria-label="删除画板 分镜视觉池"])');
  await nonEmptyRow.waitFor({ state: "visible", timeout: 4000 });
  await nonEmptyRow.locator(".yj-board-tree-edit.danger").click();
  const confirmBox = popForDelete.locator(".yj-board-delete-confirm");
  await confirmBox.waitFor({ state: "visible", timeout: 4000 });
  await confirmBox.locator(".yj-trash-confirm-btn").click();
  await waitForDiskCondition(
    (st) => !st.snapshot.boards.some((b) => b.id === childBoardId),
    "confirmed non-empty subboard delete inside open SubBoardTreePopover (zero freeze)",
    4000,
  );
  await nonEmptyRow.waitFor({ state: "hidden", timeout: 4000 });
  await page.keyboard.press("Escape");
  await popForDelete.waitFor({ state: "hidden", timeout: 3000 });

  assert.equal(pageErrors.length, 0, `Page errors: ${pageErrors.join("; ")}`);
  assert.equal(consoleErrors.length, 0, `Console errors: ${consoleErrors.join("; ")}`);

  console.log(
    JSON.stringify(
      {
        status: "PASS",
        vaultPath,
        parentBoardId,
        childBoardId,
        childNotePath,
        screenshots: [
          shotFullCover,
          shotFramedCover,
          shotDrilledIn,
          shotTreePop,
          shotPacked,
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
        path: resolve(evidenceDir, "debug-subboards-failure.png"),
      });
    }
  } catch {}
  throw err;
} finally {
  await browser.close();
}
