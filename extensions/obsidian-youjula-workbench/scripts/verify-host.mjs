/**
 * Automated Playwright verification against an isolated Obsidian 1.12.7 host
 * running ONLY `.local/test-vault` on `--remote-debugging-port=19225`.
 * Covers Stage 1 baseline + Stage 2 Vault readable storage/interop + Stage 3 live paste & shortcuts.
 */
import assert from "node:assert/strict";
import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { resolveCdpConfig } from "./lib/cdp-helpers.mjs";
import { seedLegacyBoard } from "../tests/lib/legacy-board.mjs";

if (process.argv.length !== 3 || process.argv[2] !== "--enable-host") {
  throw Error("Explicit --enable-host flag required");
}

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const {
  expectedVault,
  vaultDir,
  evidenceDir,
  statePath,
  legacyStatePath,
  boardNotesDir,
  trashBoardNotesDir,
  attachmentsDir,
  cdpUrl,
} = resolveCdpConfig(root);

const browser = await chromium.connectOverCDP(cdpUrl);
const pageErrors = [];
const consoleErrors = [];

async function readDiskState() {
  return JSON.parse(await readFile(statePath, "utf8"));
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

async function waitForPlacementByUrl(url, predicate, timeoutMs = 35000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const st = await readDiskState();
      const placements = st.snapshot.placements.filter((p) => !p.frame);
      for (const p of placements) {
        const src = st.snapshot.sources.find((s) => s.id === p.sourceId);
        const ver = src ? st.snapshot.versions.find((v) => v.id === src.versionId) : null;
        if (ver?.link?.originalUrl === url && predicate(p, src, ver, st)) {
          return { p, src, ver, st };
        }
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 300));
  }
  throw Error(`Timed out waiting for URL ${url} to satisfy predicate`);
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

  // Wait for either the plugin command to be ready or the Obsidian author-trust prompt.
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
      Boolean(window.app?.commands?.commands?.["youjula-workbench:open-workbench"]),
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
    () => Boolean(window.app?.commands?.commands?.["youjula-workbench:open-workbench"]),
    null,
    { timeout: 15000 },
  );

  // Obsidian 1.12.7 may leave the Community Plugins settings modal open after clicking trust.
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

  const commandIds = await page.evaluate(() => Object.keys(window.app.commands.commands)
    .filter(id => id.startsWith("youjula-workbench:")));
  assert.ok(commandIds.length >= 4);
  assert.ok(commandIds.every(id => !id.split(":")[1].includes("youjula-workbench")),
    "Obsidian prefixes each plugin command ID automatically");

  // Open the Youjula Workbench ItemView via command palette ID.
  const openedWorkbench = await page.evaluate(() =>
    window.app.commands.executeCommandById("youjula-workbench:open-workbench"),
  );
  assert.equal(openedWorkbench, true, "Expected open-workbench command to execute");

  const rootLocator = page.locator(".youjula-workbench-root");
  await rootLocator.waitFor({ state: "visible", timeout: 15000 });
  const hint = rootLocator.locator(".yj-empty-guide");
  await hint.getByRole("button", { name: "新建便签" }).waitFor({ state: "visible", timeout: 10000 });
  const initial = await readDiskState();
  assert.deepEqual(initial.snapshot.boards.map((b) => b.title), ["我的画板"]);
  for (const key of ["placements", "sources", "versions", "relations"]) {
    assert.deepEqual(initial.snapshot[key], [], "First launch must not seed " + key);
  }
  assert.deepEqual(initial.attachments, {});
  assert.deepEqual(initial.sourceNotePaths, {});
  assert.equal(await rootLocator.locator(".react-flow__node").count(), 0);
  for (const theme of ["moonstone", "obsidian", "moonstone"]) {
    await page.evaluate((name) => window.app.changeTheme(name), theme);
    await page.waitForFunction((dark) => document.body.classList.contains("theme-dark") === dark, theme === "obsidian");
    await page.waitForTimeout(350);
    await page.screenshot({ path: resolve(evidenceDir, theme === "obsidian" ? "00-first-run-dark.png" : "00-first-run.png") });
  }

  // Only the isolated legacy upgrade tests need pre-existing notes and attachments.
  // Use the live store so Obsidian observes each file creation and rename in order.
  await page.evaluate(() => {
    for (const leaf of window.app.workspace.getLeavesOfType("youjula-workbench")) leaf.detach();
  });
  await rootLocator.waitFor({ state: "detached", timeout: 5000 });
  await seedLegacyBoard({
    ensureLoaded: () => page.evaluate(() => window.app.plugins.plugins["youjula-workbench"].store.ensureLoaded()),
    snapshot: () => initial.snapshot,
    listAttachments: () => Object.values(initial.attachments),
    putAttachment: (bytes, name) => page.evaluate(
      ({ bytes, name }) => window.app.plugins.plugins["youjula-workbench"].store.putAttachment(new Uint8Array(bytes), name),
      { bytes: [...bytes], name },
    ),
    execute: (command) => page.evaluate(
      (cmd) => window.app.plugins.plugins["youjula-workbench"].store.execute(cmd), command,
    ),
  }, true);
  await page.evaluate(async () => {
    await window.app.plugins.plugins["youjula-workbench"].store.flushPendingSave();
    window.app.commands.executeCommandById("youjula-workbench:open-workbench");
  });
  await page
    .locator(".youjula-workbench-root .react-flow__node")
    .nth(5)
    .waitFor({ state: "visible", timeout: 15000 });
  await page.waitForTimeout(800);

  assert.equal(await hint.count(), 0, "Existing cards must hide the first-run guide");
  // Wait for legacy cover <img> elements to decode.
  await page.waitForFunction(
    () => {
      const imgs = [...document.querySelectorAll(".youjula-workbench-root .link-gallery img")];
      return imgs.length >= 5 && imgs.every((img) => img.complete && img.naturalWidth > 0);
    },
    null,
    { timeout: 10000 },
  );

  // Verify state.json is hidden inside .obsidian/plugins/youjula-workbench/ and NOT in Youjula Workbench/.
  assert.equal(await stat(statePath).then((s) => s.isFile()), true);
  await assert.rejects(() => stat(legacyStatePath), "Legacy visible state.json must not exist");

  // 1) Panoramic baseline screenshot.
  const panoPath = resolve(evidenceDir, "01-panoramic-workbench.png");
  await page.screenshot({ path: panoPath });

  // 2) Stage 3: Natural continuous Ctrl+V paste of real public URLs + offline fallback.
  // Click blank pane to ensure canvas focus.
  await rootLocator.locator(".react-flow__pane").click({ position: { x: 110, y: 110 } });
  await page.waitForTimeout(200);

  const url1 = "https://github.com/obsidianmd/obsidian-api";
  await setClipboardText(page, url1);
  await page.keyboard.press("Control+v");

  const card1 = await waitForPlacementByUrl(
    url1,
    (p, _src, ver) =>
      ver.link.status === "ready" &&
      ver.link.title !== "github.com" &&
      (ver.link.imageIds?.length ?? 0) >= 1 &&
      p.h > 180,
    40000,
  );

  // Wait for cover image inside card1 DOM to decode.
  const card1Node = rootLocator.getByTestId(`rf__node-${card1.p.id}`);
  await card1Node.locator(".link-gallery img").first().waitFor({ state: "visible", timeout: 10000 });

  // Immediately paste URL #2 (YouTube oEmbed) to verify consecutive Ctrl+V + coordinate cascade.
  const url2 = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
  await rootLocator.locator(".react-flow__pane").click({ position: { x: 110, y: 110 } });
  await setClipboardText(page, url2);
  await page.keyboard.press("Control+v");

  const card2 = await waitForPlacementByUrl(
    url2,
    (p, _src, ver) =>
      ver.link.status === "ready" &&
      ver.link.title !== "www.youtube.com" &&
      (ver.link.imageIds?.length ?? 0) >= 1 &&
      p.h > 180,
    40000,
  );
  const card2Node = rootLocator.getByTestId(`rf__node-${card2.p.id}`);
  await card2Node.locator(".link-gallery img").first().waitFor({ state: "visible", timeout: 10000 });
  assert.ok(
    card2.p.x !== card1.p.x || card2.p.y !== card1.p.y,
    `Expected consecutive paste to cascade coordinates, got (${card1.p.x},${card1.p.y}) vs (${card2.p.x},${card2.p.y})`,
  );

  // Paste URL #3 (unreachable domain) -> verify failure fallback retains original URL and allows manual edit.
  const url3 = "https://nonexistent.invalid/offline-test";
  await rootLocator.locator(".react-flow__pane").click({ position: { x: 110, y: 110 } });
  await setClipboardText(page, url3);
  await page.keyboard.press("Control+v");

  const card3 = await waitForPlacementByUrl(
    url3,
    (p, _src, ver) =>
      ver.link.status === "unavailable" &&
      ver.link.previewSource === "obsidian-request-url:unavailable" &&
      p.h > 180,
    20000,
  );
  const card3Node = rootLocator.getByTestId(`rf__node-${card3.p.id}`);
  await card3Node.locator(".link-status.failed").waitFor({ state: "visible", timeout: 5000 });

  // Verify zero vertical scrollbar and zero Obsidian .card padding leak on all 3 pasted cards.
  await page.waitForTimeout(300);
  const cardLayoutMetrics = await page.evaluate(
    (ids) =>
      ids.map((id) => {
        const node = document.querySelector(`[data-testid="rf__node-${id}"]`);
        const cardEl = node?.querySelector(".card");
        const scrollEl = node?.querySelector(".link-scroll");
        const cs = cardEl ? getComputedStyle(cardEl) : null;
        return {
          id,
          paddingTop: cs?.paddingTop,
          paddingBottom: cs?.paddingBottom,
          scrollHeight: scrollEl?.scrollHeight ?? 0,
          clientHeight: scrollEl?.clientHeight ?? 0,
        };
      }),
    [card1.p.id, card2.p.id, card3.p.id],
  );
  for (const m of cardLayoutMetrics) {
    assert.equal(m.paddingTop, "0px", `Unexpected .card paddingTop on ${m.id}: ${m.paddingTop}`);
    assert.equal(m.paddingBottom, "0px", `Unexpected .card paddingBottom on ${m.id}: ${m.paddingBottom}`);
    assert.ok(
      m.scrollHeight <= m.clientHeight + 2,
      `Card ${m.id} still overflows vertically: scrollHeight=${m.scrollHeight}, clientHeight=${m.clientHeight}`,
    );
  }

  // Bring cascaded pasted cards into viewport before editing failed card #3.
  await rootLocator.getByRole("button", { name: "适配全部" }).click();
  await page.waitForTimeout(300);

  // Manually edit title & description on failed card #3.
  const linkTools = rootLocator.locator(".link-tools");
  await linkTools.waitFor({ state: "visible", timeout: 5000 });
  await linkTools.getByRole("button", { name: "修改标题" }).click();
  await linkTools.getByLabel("链接显示标题").fill("离线回退手工标题 · Stage 3");
  // Submit while the input still has focus. Blur also saves and can remove the button mid-click.
  await linkTools.getByLabel("链接显示标题").press("Enter");
  await linkTools.getByLabel("链接显示标题").waitFor({ state: "hidden", timeout: 5000 });
  await card3Node.getByText("离线回退手工标题 · Stage 3").waitFor({ state: "visible", timeout: 5000 });

  await linkTools.getByRole("button", { name: "修改简介" }).click();
  await linkTools.getByLabel("链接简介内容").fill("离线解析失败后保留原网址并支持手工补充简介。");
  await linkTools.getByRole("button", { name: "保存简介" }).click();
  await card3Node
    .getByText("离线解析失败后保留原网址并支持手工补充简介。")
    .waitFor({ state: "visible", timeout: 5000 });

  // Deselect before panoramic live-paste screenshot, then fit all.
  await rootLocator.locator(".react-flow__pane").click({ position: { x: 110, y: 110 } });
  await rootLocator.getByRole("button", { name: "适配全部" }).click();
  await page.waitForTimeout(500);

  await page.waitForFunction(
    () => {
      const imgs = [...document.querySelectorAll(".youjula-workbench-root .link-gallery img")];
      return imgs.length >= 7 && imgs.every((img) => img.complete && img.naturalWidth > 0);
    },
    null,
    { timeout: 10000 },
  );
  const livePastePath = resolve(evidenceDir, "02-live-paste-cards.png");
  await page.screenshot({ path: livePastePath });

  // 3) Stage 2: Open Markdown note via "打开笔记" button & verify clean filename + decoded image.
  await card1Node.locator(".link-copy").click();
  await linkTools.waitFor({ state: "visible", timeout: 5000 });
  await linkTools.getByRole("button", { name: "打开笔记" }).click();

  await page.waitForFunction(
    () =>
      window.app?.workspace?.activeLeaf?.view?.getViewType?.() === "markdown" &&
      Boolean(window.app?.workspace?.activeLeaf?.view?.file),
    null,
    { timeout: 10000 },
  );
  await page.waitForTimeout(250);
  const openedNoteInfo = await page.evaluate(() => {
    const leaf = window.app.workspace.activeLeaf;
    const view = leaf.view;
    if (view.getMode?.() !== "preview") {
      window.app.commands.executeCommandById("markdown:toggle-preview");
    }
    return { path: view.file?.path };
  });
  await page.waitForFunction(
    () => window.app?.workspace?.activeLeaf?.view?.getMode?.() === "preview",
    null,
    { timeout: 5000 },
  );
  assert.ok(openedNoteInfo.path.startsWith("Youjula Workbench/画板/示例工作台 · 链接卡与画布/"));
  assert.ok(!/\([0-9a-f]{8}\)\.md$/i.test(openedNoteInfo.path), `Expected clean filename without UUID suffix, got ${openedNoteInfo.path}`);

  await page.waitForFunction(
    () => {
      const imgs = [...document.querySelectorAll(".workspace-leaf.mod-active .markdown-preview-view img")];
      return imgs.length >= 1 && imgs.every((i) => i.complete && i.naturalWidth > 0);
    },
    null,
    { timeout: 10000 },
  );
  await page.evaluate(() => {
    const img = document.querySelector(".workspace-leaf.mod-active .markdown-preview-view img");
    img?.scrollIntoView({ block: "center" });
  });
  await page.waitForTimeout(400);
  const noteInteropPath = resolve(evidenceDir, "03-obsidian-note-interop.png");
  await page.screenshot({ path: noteInteropPath });

  // Append user note below <!-- youjula:card-end -->, then rename card #1 title from Workbench and confirm preservation.
  const card1DiskPath = resolve(vaultDir, openedNoteInfo.path);
  const beforeUserAppend = await readFile(card1DiskPath, "utf8");
  await writeFile(card1DiskPath, beforeUserAppend + "\n我的手写双链笔记 [[WELCOME]]\n", "utf8");

  // 4) Stage 3: Cross-tab shortcut isolation in WELCOME.md.
  const stateBeforeIsolation = await readDiskState();
  await page.evaluate(async () => {
    const welcome = window.app.vault.getAbstractFileByPath("WELCOME.md");
    const leaf = window.app.workspace.getLeaf("tab");
    await leaf.openFile(welcome);
    window.app.workspace.setActiveLeaf(leaf, { focus: true });
    leaf.view?.editor?.focus?.();
  });
  await page.waitForTimeout(300);
  await setClipboardText(page, "https://example.org/should-not-paste-into-canvas");
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Control+v");
  await page.keyboard.press("Control+z");
  await page.keyboard.press("Backspace");
  await page.waitForTimeout(400);

  const stateAfterIsolation = await readDiskState();
  assert.equal(
    stateAfterIsolation.snapshot.placements.length,
    stateBeforeIsolation.snapshot.placements.length,
    "Cross-tab shortcuts inside WELCOME.md must not mutate workbench canvas",
  );
  assert.equal(
    stateAfterIsolation.snapshot.sources.length,
    stateBeforeIsolation.snapshot.sources.length,
  );
  await writeFile(
    resolve(vaultDir, "WELCOME.md"),
    "# Youjula Workbench Stage 1 Synthetic Vault\n\n仅用于隔离验证。\n",
    "utf8",
  );

  // 5) Switch back to Youjula 工作台 -> verify focus auto-restores, rename card #1, duplicate/undo/redo/delete.
  await page.evaluate(() => {
    const leaf = window.app.workspace.getLeavesOfType("youjula-workbench")[0];
    window.app.workspace.setActiveLeaf(leaf, { focus: true });
  });
  await page.waitForTimeout(300);

  const canvasFocused = await page.evaluate(() => {
    const rootEl = document.querySelector(".youjula-workbench-root");
    return Boolean(rootEl && rootEl.contains(document.activeElement));
  });
  assert.equal(canvasFocused, true, "Expected workbench canvas to reclaim focus on active-leaf-change");

  // Rename card #1 via 修改标题 and confirm user note preserved in renamed .md file.
  await card1Node.locator(".link-copy").click();
  await linkTools.waitFor({ state: "visible", timeout: 5000 });
  await linkTools.getByRole("button", { name: "修改标题" }).click();
  await linkTools.getByLabel("链接显示标题").fill("GitHub Obsidian API 手动重命名");
  await linkTools.getByLabel("链接显示标题").press("Enter");
  await linkTools.getByLabel("链接显示标题").waitFor({ state: "hidden", timeout: 5000 });
  await card1Node.getByText("GitHub Obsidian API 手动重命名").waitFor({ state: "visible", timeout: 5000 });
  await page.waitForTimeout(350);

  const renamedNotePath = resolve(boardNotesDir, "GitHub Obsidian API 手动重命名.md");
  const renamedBody = await readFile(renamedNotePath, "utf8");
  assert.match(renamedBody, /我的手写双链笔记 \[\[WELCOME\]\]/);

  // Test marquee/multi-select Ctrl+G grouping without triggering Obsidian Graph View, plus multi-select toolbar & Ctrl+Shift+G ungroup.
  await rootLocator.locator(".react-flow__pane").click({ position: { x: 110, y: 110 } });
  await page.waitForTimeout(150);
  await card1Node.locator(".link-copy").click();
  await page.keyboard.down("Shift");
  await card2NodeOrSelect(rootLocator, card2.p.id);
  await page.keyboard.up("Shift");
  await rootLocator.locator(".youjula-multi-toolbar").waitFor({ state: "visible", timeout: 5000 });

  // Simulate lost canvas focus (e.g. after box-selection) and press Ctrl+G: must group on canvas, never open Graph View.
  await page.evaluate(() => (document.activeElement)?.blur?.());
  await page.keyboard.press("Control+g");
  let createdFrame = null;
  for (let i = 0; i < 25; i++) {
    await page.waitForTimeout(150);
    const stateAfterGroup = await readDiskState();
    createdFrame = stateAfterGroup.snapshot.placements.find(
      (p) => p.frame && p.id !== "place-frame-showcase",
    );
    if (createdFrame) break;
  }
  const afterGroup = await page.evaluate(() => ({
    graphLeaves: window.app.workspace.getLeavesOfType("graph").length,
  }));
  assert.equal(afterGroup.graphLeaves, 0, "Ctrl+G must not open Obsidian Graph View while workbench is active");
  assert.ok(createdFrame, "Expected Ctrl+G to create a new grouping frame");

  // Ungroup cleanly with Ctrl+Shift+G.
  await page.keyboard.press("Control+Shift+g");
  await page.waitForTimeout(450);
  assert.equal(
    (await readDiskState()).snapshot.placements.some((p) => p.id === createdFrame.id),
    false,
    "Expected Ctrl+Shift+G to ungroup the newly created frame",
  );

  // Test external manual move of card1's note in Obsidian -> updates tracking, keeps 03-资源/ path on card edit, and keeps images readable.
  await page.evaluate(async () => {
    if (!window.app.vault.getAbstractFileByPath("03-资源")) {
      await window.app.vault.createFolder("03-资源");
    }
    const f = window.app.vault.getAbstractFileByPath(
      "Youjula Workbench/画板/示例工作台 · 链接卡与画布/GitHub Obsidian API 手动重命名.md",
    );
    await window.app.fileManager.renameFile(f, "03-资源/已归档测试.md");
  });
  await page.waitForTimeout(400);
  await card1Node.locator(".link-copy").click();
  await linkTools.waitFor({ state: "visible", timeout: 5000 });
  await linkTools.getByRole("button", { name: "修改简介" }).click();
  await linkTools.getByLabel("链接简介内容").fill("用户移入 03-资源 后在画布修改简介，路径不被抢回。");
  await linkTools.getByRole("button", { name: "保存简介" }).click();
  await page.waitForTimeout(400);
  await linkTools.getByRole("button", { name: "打开笔记" }).click();
  await page.waitForFunction(
    () => window.app?.workspace?.activeLeaf?.view?.getViewType?.() === "markdown",
    null,
    { timeout: 10000 },
  );
  const movedOpenedPath = await page.evaluate(
    () => window.app.workspace.activeLeaf.view.file?.path,
  );
  assert.equal(
    movedOpenedPath,
    "03-资源/GitHub Obsidian API 手动重命名.md",
    `Expected moved note to stay in 03-资源/, got ${movedOpenedPath}`,
  );
  // Let Obsidian finish async markdown open/focus, then switch back cleanly to Youjula 工作台.
  await page.waitForTimeout(250);
  await page.evaluate(async () => {
    const leaf = window.app.workspace.getLeavesOfType("youjula-workbench")[0];
    if (leaf) {
      await window.app.workspace.revealLeaf(leaf);
      window.app.workspace.setActiveLeaf(leaf, { focus: true });
    }
  });
  await page.waitForFunction(
    () => window.app?.workspace?.activeLeaf?.view?.getViewType?.() === "youjula-workbench",
    null,
    { timeout: 10000 },
  );
  await page.waitForTimeout(250);

  // Multi-select duplicate (Ctrl+D), undo (Ctrl+Z), redo (Ctrl+Y), then delete placement (Backspace).
  await rootLocator.locator(".react-flow__pane").click({ position: { x: 110, y: 110 } });
  await page.waitForTimeout(150);
  await card1Node.locator(".link-copy").click();
  await page.keyboard.down("Shift");
  await card2NodeOrSelect(rootLocator, card2.p.id);
  await page.keyboard.up("Shift");
  await page.waitForTimeout(200);

  const stateBeforeDup = await readDiskState();
  const countBeforeDup = stateBeforeDup.snapshot.placements.length;
  const idsBeforeDup = new Set(stateBeforeDup.snapshot.placements.map((p) => p.id));
  await page.keyboard.press("Control+d");
  await page.waitForTimeout(450);
  const countAfterDup = (await readDiskState()).snapshot.placements.length;
  assert.equal(countAfterDup, countBeforeDup + 2, "Expected Ctrl+D to duplicate 2 selected cards");

  await page.keyboard.press("Control+z");
  await page.waitForTimeout(450);
  assert.equal((await readDiskState()).snapshot.placements.length, countBeforeDup, "Expected Ctrl+Z to undo duplication");

  await page.keyboard.press("Control+y");
  await page.waitForTimeout(450);
  const stateAfterRedo = await readDiskState();
  assert.equal(stateAfterRedo.snapshot.placements.length, countAfterDup, "Expected Ctrl+Y to redo duplication");

  // Delete the 2 redone duplicated placements sequentially via exposed .link-footer + Backspace.
  const redoneIds = stateAfterRedo.snapshot.placements
    .filter((p) => !idsBeforeDup.has(p.id))
    .map((p) => p.id);
  assert.equal(redoneIds.length, 2, "Expected 2 redone duplicate placements");
  await rootLocator.locator(".react-flow__pane").click({ position: { x: 110, y: 110 } });
  await page.waitForTimeout(150);
  for (const redoneId of redoneIds) {
    await clickExposedDuplicateFooter(rootLocator, redoneId);
    await page.waitForTimeout(150);
    const selectedBeforeBackspace = await page.evaluate(() =>
      [...document.querySelectorAll(".youjula-workbench-root .react-flow__node.selected")].map(
        (el) => el.dataset.id,
      ),
    );
    assert.deepEqual(
      selectedBeforeBackspace,
      [redoneId],
      `Expected redone duplicate node ${redoneId} to be selected before Backspace, got ${JSON.stringify(selectedBeforeBackspace)}`,
    );
    await page.keyboard.press("Backspace");
    await page.waitForTimeout(450);
    assert.equal(
      (await readDiskState()).snapshot.placements.some((p) => p.id === redoneId),
      false,
      `Expected Backspace to remove redone duplicate placement ${redoneId}`,
    );
  }
  assert.equal((await readDiskState()).snapshot.placements.length, countBeforeDup, "Expected Backspace to remove duplicated placements");

  // Now also delete card #2's placement and confirm its .md note & attachment remain on disk!
  const card2NoteFile = (await readdir(boardNotesDir)).find((f) =>
    f.includes(card2.ver.title.slice(0, 12).replace(/[<>:"/\\|?*]/g, " ").trim()),
  );
  const card2AttachmentId = card2.ver.link.coverId;
  await rootLocator.getByTestId(`rf__node-${card2.p.id}`).locator(".link-copy").click();
  await page.waitForTimeout(150);
  await page.keyboard.press("Backspace");
  await page.waitForTimeout(450);

  assert.ok(card2NoteFile, "Expected card #2 markdown note file before placement delete");
  assert.equal(await stat(resolve(trashBoardNotesDir, card2NoteFile)).then((s) => s.isFile()), true);
  await assert.rejects(() => stat(resolve(boardNotesDir, card2NoteFile)));
  const attFiles = await readdir(attachmentsDir);
  assert.ok(
    attFiles.some((f) => f.startsWith(card2AttachmentId)),
    "Expected card #2 local cover attachment to remain after placement delete",
  );

  // 6) Stage 2: Disable plugin -> confirm Markdown note & relative local image remain readable in Obsidian.
  await page.evaluate(async () => {
    const leaves = window.app.workspace.getLeavesOfType("youjula-workbench");
    for (const leaf of leaves) leaf.detach();
    await window.app.plugins.disablePlugin("youjula-workbench");
  });
  await page.waitForTimeout(500);
  assert.equal(await rootLocator.count(), 0);

  await page.evaluate(async () => {
    const target = window.app.vault.getAbstractFileByPath(
      "03-资源/GitHub Obsidian API 手动重命名.md",
    );
    const leaf = window.app.workspace.getLeaf("tab");
    await leaf.openFile(target);
    window.app.workspace.setActiveLeaf(leaf, { focus: true });
  });
  await page.waitForTimeout(250);
  await page.evaluate(() => {
    const view = window.app.workspace.activeLeaf?.view;
    if (view?.getMode?.() !== "preview") {
      window.app.commands.executeCommandById("markdown:toggle-preview");
    }
  });
  await page.waitForFunction(
    () => {
      const preview = document.querySelector(".workspace-leaf.mod-active .markdown-preview-view");
      const imgs = [...(preview?.querySelectorAll("img") ?? [])];
      return Boolean(preview?.textContent?.includes("GitHub Obsidian API 手动重命名")) &&
        imgs.length >= 1 &&
        imgs.every((i) => i.complete && i.naturalWidth > 0);
    },
    null,
    { timeout: 10000 },
  );
  await page.evaluate(() => {
    const img = document.querySelector(".workspace-leaf.mod-active .markdown-preview-view img");
    img?.scrollIntoView({ block: "center" });
  });
  await page.waitForTimeout(400);
  const disabledReadablePath = resolve(evidenceDir, "04-disabled-plugin-readable.png");
  await page.screenshot({ path: disabledReadablePath });

  // 7) Re-enable plugin & reopen Youjula 工作台 -> confirm full persistence.
  await page.evaluate(async () => {
    await window.app.plugins.enablePlugin("youjula-workbench");
  });
  await page.waitForFunction(
    () => Boolean(window.app?.commands?.commands?.["youjula-workbench:open-workbench"]),
    null,
    { timeout: 15000 },
  );
  const reopenedWorkbench = await page.evaluate(() =>
    window.app.commands.executeCommandById("youjula-workbench:open-workbench"),
  );
  assert.equal(reopenedWorkbench, true, "Expected open-workbench command after re-enable");
  await rootLocator.waitFor({ state: "visible", timeout: 15000 });
  await rootLocator.getByText("GitHub Obsidian API 手动重命名").waitFor({ state: "visible", timeout: 15000 });
  await rootLocator.getByText("离线回退手工标题 · Stage 3").waitFor({ state: "visible", timeout: 15000 });
  await page.waitForFunction(
    () => {
      const imgs = [...document.querySelectorAll(".youjula-workbench-root .link-gallery img")];
      return imgs.length >= 6 && imgs.every((img) => img.complete && img.naturalWidth > 0);
    },
    null,
    { timeout: 10000 },
  );
  await rootLocator.getByRole("button", { name: "适配全部" }).click();
  await page.waitForTimeout(500);

  const reopenedPath = resolve(evidenceDir, "05-reopened-persistence.png");
  await page.screenshot({ path: reopenedPath });

  assert.equal(pageErrors.length, 0, `Page errors: ${pageErrors.join("; ")}`);
  assert.equal(consoleErrors.length, 0, `Console errors: ${consoleErrors.join("; ")}`);

  console.log(
    JSON.stringify(
      {
        status: "PASS",
        vaultPath,
        card1Title: card1.ver.title,
        card1Images: card1.ver.link.imageIds.length,
        card2Title: card2.ver.title,
        card2Images: card2.ver.link.imageIds.length,
        card3Status: card3.ver.link.status,
        openedNotePath: openedNoteInfo.path,
        screenshots: [
          panoPath,
          livePastePath,
          noteInteropPath,
          disabledReadablePath,
          reopenedPath,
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
      await obsidianPage.screenshot({ path: resolve(evidenceDir, "debug-failure.png") });
      const diag = await obsidianPage.evaluate(() => ({
        activeLeafType: window.app?.workspace?.activeLeaf?.view?.getViewType?.(),
        nodes: document.querySelectorAll(".youjula-workbench-root .react-flow__node").length,
        selectedIds: [...document.querySelectorAll(".youjula-workbench-root .react-flow__node.selected")].map(
          (el) => el.dataset.id,
        ),
        activeEl: document.activeElement
          ? `${document.activeElement.tagName}.${document.activeElement.className}`
          : null,
        rootText: document.querySelector(".youjula-workbench-root")?.textContent?.slice(0, 400),
      }));
      console.error("FAILURE_DIAG", JSON.stringify({ ...diag, pageErrors, consoleErrors }, null, 2));
    }
  } catch {}
  throw err;
} finally {
  await browser.close();
}

async function card2NodeOrSelect(rootLocator, placementId) {
  await rootLocator.getByTestId(`rf__node-${placementId}`).locator(".link-copy").click();
}

async function clickExposedDuplicateFooter(rootLocator, placementId) {
  const footer = rootLocator.getByTestId(`rf__node-${placementId}`).locator(".link-footer");
  const box = await footer.boundingBox();
  assert.ok(box, `Missing .link-footer boundingBox for ${placementId}`);
  await footer.click({
    position: {
      x: Math.max(4, Math.round(box.width * 0.75)),
      y: Math.max(2, Math.round(box.height - 4)),
    },
  });
}
