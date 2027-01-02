import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import * as http from "node:http";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const desktopRoot = resolve(here, "..");
const repoRoot = resolve(desktopRoot, "..");
const pluginRoot = resolve(repoRoot, "extensions/obsidian-youjula-workbench");

const requireFromPlugin = createRequire(resolve(pluginRoot, "package.json"));
const { chromium } = requireFromPlugin("playwright-core");
const { build } = requireFromPlugin("esbuild");

const pkgVersion = JSON.parse(await readFile(resolve(desktopRoot, "package.json"), "utf8")).version;
const packagedExe = resolve(
  desktopRoot,
  `dist/release/Youjula-Workbench-v${pkgVersion}-win-x64/Youjula Workbench.exe`,
);
const setupInstallerExe = resolve(
  desktopRoot,
  `dist/release/Youjula-Workbench-Setup-${pkgVersion}-x64.exe`,
);
if (!existsSync(packagedExe)) {
  throw Error(`Packaged executable not found: ${packagedExe}`);
}
if (!existsSync(setupInstallerExe)) {
  throw Error(`Windows Setup installer not found: ${setupInstallerExe}`);
}

const evidenceDir = resolve(desktopRoot, ".local/dogfood-evidence");
await mkdir(evidenceDir, { recursive: true });

const tempRoot = await mkdtemp(resolve(tmpdir(), "yj-dogfood-"));
const userDataDir = resolve(tempRoot, "user-data");
const standaloneDir = resolve(tempRoot, "DogfoodStandaloneSpace");
const obsidianVaultDir = resolve(tempRoot, "SyntheticObsidianVault");
const backupOutDir = resolve(tempRoot, "ColdBackupOut");
const restoredVaultDir = resolve(tempRoot, "RestoredStandaloneSpace");

// Bundle VaultStore & Backup helpers from plugin for synthetic vault seeding & cold-backup verification
const helperBuildDir = resolve(tempRoot, "helper-bundle");
await mkdir(helperBuildDir, { recursive: true });
const helperEntry = resolve(helperBuildDir, "entry.ts");
const helperOut = resolve(helperBuildDir, "bundle.mjs");
await writeFile(
  helperEntry,
  [
    `export { VaultStore, ensureStarterBoard, exportWorkbenchBackup, verifyWorkbenchBackup, restoreWorkbenchBackup } from ${JSON.stringify(resolve(pluginRoot, "src/modules/vault/index.ts"))};`,
    `export { WorkspaceSandbox } from ${JSON.stringify(resolve(desktopRoot, "tests/helpers/workspace-sandbox.ts"))};`,
  ].join("\n"),
  "utf8",
);
await build({
  entryPoints: [helperEntry],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  outfile: helperOut,
});
const {
  VaultStore,
  ensureStarterBoard,
  exportWorkbenchBackup,
  verifyWorkbenchBackup,
  restoreWorkbenchBackup,
  WorkspaceSandbox,
} = await import(pathToFileURL(helperOut).href);

function makePort(sb) {
  return {
    get configDir() {
      return sb.configDir;
    },
    exists: (p) => sb.exists(p),
    mkdir: (p) => sb.mkdir(p),
    readText: (p) => sb.readText(p),
    writeText: (p, c) => sb.writeText(p, c),
    readBinary: (p) => sb.readBinary(p),
    writeBinary: (p, d) => sb.writeBinary(p, d),
    remove: (p) => sb.remove(p),
    trash: (p) => sb.trash(p),
    rename: (a, b) => sb.rename(a, b),
    list: (d) => sb.list(d),
    rmdir: (d) => sb.rmdir(d),
  };
}

// Valid 1x1 purple PNG bytes
const VALID_PNG_BYTES = [
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
  0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41,
  0x54, 0x08, 0xd7, 0x63, 0x68, 0x60, 0xf8, 0x0f,
  0x00, 0x01, 0x05, 0x01, 0x02, 0x37, 0x64, 0x9a,
  0x62, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e,
  0x44, 0xae, 0x42, 0x60, 0x82,
];

async function pickFreePort() {
  return await new Promise((resolvePort, rejectPort) => {
    const srv = createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolvePort(port));
    });
    srv.on("error", rejectPort);
  });
}

// Start mock OpenAI-compatible SSE server to verify AI streaming & safeStorage decrypted Bearer token
const aiRequests = [];
const aiServer = http.createServer((req, res) => {
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const bodyText = Buffer.concat(chunks).toString("utf8");
    aiRequests.push({
      method: req.method,
      url: req.url,
      auth: req.headers.authorization ?? "",
      bodyText,
    });
    if (req.url?.endsWith("/models")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "mock-deepseek-v3" }] }));
      return;
    }
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    });
    const parts = [
      "已收到独立版画板上下文。",
      "当前工作空间运行正常，",
      "密钥已通过系统 safeStorage 安全解密并完成流式响应闭环。",
    ];
    let idx = 0;
    const sendNext = () => {
      if (idx < parts.length) {
        const payload = JSON.stringify({
          id: "chatcmpl-dogfood",
          choices: [{ index: 0, delta: { content: parts[idx] }, finish_reason: null }],
        });
        res.write(`data: ${payload}\n\n`);
        idx++;
        setTimeout(sendNext, 45);
      } else {
        res.write(
          `data: ${JSON.stringify({ id: "chatcmpl-dogfood", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`,
        );
        res.write("data: [DONE]\n\n");
        res.end();
      }
    };
    sendNext();
  });
});

const aiPort = await pickFreePort();
await new Promise((r) => aiServer.listen(aiPort, "127.0.0.1", r));

async function launchPackagedExe() {
  const port = await pickFreePort();
  const cleanEnv = {
    ...process.env,
    YJ_DESKTOP_USER_DATA: userDataDir,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`,
  };
  delete cleanEnv.ELECTRON_RUN_AS_NODE;
  delete cleanEnv.NODE_OPTIONS;

  const stderrChunks = [];
  const child = spawn(packagedExe, [], {
    env: cleanEnv,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: false,
  });
  child.stderr?.on("data", (d) => stderrChunks.push(d));

  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw Error(`Exe exited early (${child.exitCode}): ${Buffer.concat(stderrChunks).toString("utf8")}`);
    }
    try {
      const r = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (r.ok) break;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 150));
  }

  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  let page = null;
  const pageDeadline = Date.now() + 15000;
  while (Date.now() < pageDeadline && !page) {
    for (const ctx of browser.contexts()) {
      for (const p of ctx.pages()) {
        const u = p.url();
        if (u.includes("tauri.localhost") || u.includes("index.html")) {
          page = p;
          break;
        }
      }
    }
    if (!page) await new Promise((r) => setTimeout(r, 120));
  }
  if (!page) throw Error("Could not find Tauri main webview page via WebView2 CDP");

  const pageErrors = [];
  const consoleErrors = [];
  page.on("pageerror", (err) => pageErrors.push(String(err)));
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });

  const gracefulClose = async () => {
    const exited = new Promise((res) => {
      if (child.exitCode !== null) res(child.exitCode);
      else child.once("exit", res);
    });
    try {
      await page.evaluate(() => window.close());
    } catch {
      // Window closed
    }
    await Promise.race([exited, new Promise((r) => setTimeout(r, 6000))]);
    await browser.close().catch(() => {});
    if (child.exitCode === null && child.pid) child.kill();
  };

  return { child, browser, page, pageErrors, consoleErrors, gracefulClose };
}

const report = {
  suites: {},
  pageErrors: [],
  consoleErrors: [],
};

let inst1 = null;
let inst2 = null;

try {
  // Seed a synthetic existing Obsidian Vault before launching to test seamless interop
  await mkdir(resolve(obsidianVaultDir, ".obsidian/plugins/youjula-workbench"), { recursive: true });
  const obsSb = await WorkspaceSandbox.open(obsidianVaultDir);
  assert.equal(obsSb.configDir, ".obsidian");
  const obsStore = new VaultStore(makePort(obsSb), {
    statePath: ".obsidian/plugins/youjula-workbench/state.json",
  });
  await obsStore.reload();
  await ensureStarterBoard(obsStore);
  const obsBoard = obsStore.snapshot().boards[0];
  const obsSourceId = crypto.randomUUID();
  await obsStore.execute({
    commandId: crypto.randomUUID(),
    generation: 1,
    expected: { [`board:${obsBoard.id}`]: obsBoard.revision },
    action: {
      type: "cards.create",
      boardId: obsBoard.id,
      items: [
        {
          id: obsSourceId,
          kind: "note",
          title: "来自已有 Obsidian 库的笔记",
          text: "独立版无需任何迁移即可直接打开并编辑现有的 Obsidian 笔记库。",
          placement: { id: crypto.randomUUID(), sourceId: obsSourceId, boardId: obsBoard.id, x: 180, y: 160, w: 360, h: 220 },
        },
      ],
    },
  });
  await obsStore.flushPendingSave();

  // =========================================================================
  // SUITE 1: Blank Workspace Creation, Tool Dock Cards, Sub-boards & Undo/Redo
  // =========================================================================
  inst1 = await launchPackagedExe();
  const page = inst1.page;
  const ensureSidebarOpen = async (pg) => {
    if (await pg.locator('[data-testid="dt-file-tree"]').count()) return;
    await pg.click('[data-testid="dt-toggle-sidebar"]');
    await pg.waitForSelector('[data-testid="dt-file-tree"]', { timeout: 8000 });
  };
  const openWorkspaceMenu = async (pg) => {
    await ensureSidebarOpen(pg);
    await pg.click('[data-testid="dt-workspace-switcher"]');
    await pg.waitForSelector(".yj-dt-ws-menu", { timeout: 5000 });
  };
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForSelector('[data-testid="dt-create-workspace"]', { timeout: 15000 });

  // Open brand-new blank folder WITHOUT reloading the window (simulating real React mount flow!)
  await mkdir(standaloneDir, { recursive: true });
  await page.evaluate(async (dir) => {
    await window.youjulaDesktop.openWorkspacePath(dir);
  }, standaloneDir);
  // Trigger Welcome's recent list or reload state via openWorkspacePath through UI state:
  // Let's also verify direct UI click on Recent Workspace after refreshing boot state!
  await page.reload();
  await page.waitForSelector(".youjula-workbench-root .canvas", { timeout: 15000 });
  await page.waitForTimeout(600);

  // Verify blank starter board ("我的画板") starts with 0 cards
  const initialNodes = await page.locator(".react-flow__node").count();
  assert.equal(initialNodes, 0, "Fresh workspace starter board must begin clean with 0 cards");

  // Click tool dock buttons to create Note, Checklist, Column, and Sub-board!
  const clickDockTool = async (labelRegex) => {
    const btn = page
      .locator(".youjula-workbench-root button")
      .filter({ hasText: labelRegex })
      .first();
    await btn.click();
    await page.waitForTimeout(450);
  };

  await clickDockTool(/^便签$|^Note$/);
  await clickDockTool(/^待办$|^Checklist$/);
  await clickDockTool(/^分栏$|^Column$/);

  const afterBasicToolsCount = await page.locator(".react-flow__node").count();
  assert.equal(afterBasicToolsCount, 3, `Expected 3 cards after Note+Checklist+Column, got ${afterBasicToolsCount}`);

  // Test Undo (Ctrl+Z) & Redo (Ctrl+Y)
  await page.locator(".youjula-workbench-root .canvas").click({ position: { x: 120, y: 90 } });
  await page.keyboard.press("Control+z");
  await page.waitForTimeout(450);
  const afterUndoCount = await page.locator(".react-flow__node").count();
  assert.equal(afterUndoCount, 2, `Expected 2 cards after Ctrl+Z undo, got ${afterUndoCount}`);

  await page.keyboard.press("Control+y");
  await page.waitForTimeout(450);
  const afterRedoCount = await page.locator(".react-flow__node").count();
  assert.equal(afterRedoCount, 3, `Expected 3 cards after Ctrl+Y redo, got ${afterRedoCount}`);

  // Open Component Library (+ 组件库) to create a Sub-board!
  await clickDockTool(/组件库|Library/);
  const subboardBtn = page.locator("button").filter({ hasText: /子画板|Sub-board/ }).first();
  if (await subboardBtn.count()) {
    await subboardBtn.click();
    await page.waitForTimeout(550);
  }
  const countWithSubboard = await page.locator(".react-flow__node").count();
  assert.equal(countWithSubboard, 4, "Sub-board portal card should be created");

  // Enter the Sub-board by double-clicking or clicking its enter button
  const enterSubBtn = page
    .locator('.react-flow__node button[aria-label*="进入"], .react-flow__node button')
    .filter({ hasText: /进入|打开|Open|Enter/ })
    .first();
  if (await enterSubBtn.count()) {
    await enterSubBtn.click();
  } else {
    await page.locator(".react-flow__node").last().dblclick();
  }
  await page.waitForTimeout(600);

  // Paste a distinct note inside the sub-board so we can find it via Ctrl+F cross-board search later!
  await page.evaluate(() => {
    const dt = new DataTransfer();
    dt.setData("text/plain", "# 子画板专属深层卡片\n\n用于在主画板上测试 Ctrl+F 跨画板检索与引用。");
    window.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  await page.waitForTimeout(700);

  // Return to root board ("我的画板") via top board breadcrumb / switcher
  const backToRootBtn = page.locator(".youjula-workbench-root button").filter({ hasText: /我的画板|My Board/ }).first();
  if (await backToRootBtn.count()) {
    await backToRootBtn.click();
    await page.waitForTimeout(550);
  }

  report.suites.blankAndCards = {
    passed: true,
    createdCardsOnRoot: countWithSubboard,
    undoRedoVerified: true,
    subboardCreatedAndPopulated: true,
  };

  // =========================================================================
  // SUITE 2: Image Paste & Render, SSRF Security Block, External File Live-Sync
  // =========================================================================
  await page.keyboard.press("Escape");
  await page.waitForTimeout(200);
  await page.locator(".youjula-workbench-root .canvas").click({ position: { x: 120, y: 90 } });

  // Generate a real 240x140 PNG via HTMLCanvasElement and paste it as a File onto the canvas!
  await page.evaluate(async () => {
    const c = document.createElement("canvas");
    c.width = 240;
    c.height = 140;
    const ctx = c.getContext("2d");
    const grad = ctx.createLinearGradient(0, 0, 240, 140);
    grad.addColorStop(0, "#6366f1");
    grad.addColorStop(1, "#ec4899");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 240, 140);
    ctx.fillStyle = "#ffffff";
    ctx.font = "bold 18px sans-serif";
    ctx.fillText("Desktop v0.1.0 PNG", 34, 76);
    const blob = await new Promise((res) => c.toBlob(res, "image/png"));
    const file = new File([blob], "architecture-diagram.png", { type: "image/png" });
    const dt = new DataTransfer();
    dt.items.add(file);
    const target = document.querySelector(".youjula-workbench-root .canvas") ?? window;
    target.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  });

  let loadedImgCount = 0;
  for (let i = 0; i < 20; i++) {
    await page.waitForTimeout(200);
    loadedImgCount = await page.evaluate(() => {
      const imgs = Array.from(document.querySelectorAll(".youjula-workbench-root .react-flow__node img"));
      return imgs.filter((img) => img.complete && img.naturalWidth >= 1).length;
    });
    if (loadedImgCount >= 1) break;
  }
  assert.ok(loadedImgCount >= 1, `Expected pasted PNG card <img> to load with naturalWidth >= 1, got ${loadedImgCount}`);

  // Verify SSRF block against loopback/private IP in httpFetch!
  const ssrfBlocked = await page.evaluate(async () => {
    try {
      await window.youjulaDesktop.httpFetch("http://127.0.0.1:80/admin");
      return false;
    } catch (err) {
      return /not allowed|non-public|Unsafe|禁止|私有|本地/i.test(String(err));
    }
  });
  assert.equal(ssrfBlocked, true, "SSRF guard must block loopback/private IP fetches in Main Process");

  // Paste a custom note and test External Editor Live File Sync (fs.watch -> card auto-updates!)
  await page.evaluate(() => {
    const dt = new DataTransfer();
    dt.setData("text/plain", "# 外部编辑器同步测试卡\n\n初始版本内容。");
    window.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  await page.waitForTimeout(900);

  // Find that note's .md file on disk and modify it externally!
  const rootBoardFolder = resolve(standaloneDir, "Youjula Workbench/画板/我的画板");
  const mdFiles = existsSync(rootBoardFolder) ? await readdir(rootBoardFolder) : [];
  const syncTargetMd = mdFiles.find((f) => f.includes("外部编辑器同步测试卡"));
  assert.ok(syncTargetMd, `Expected note Markdown file on disk inside ${rootBoardFolder}`);
  const syncTargetAbs = resolve(rootBoardFolder, syncTargetMd);
  const originalMdText = await readFile(syncTargetAbs, "utf8");
  await writeFile(
    syncTargetAbs,
    originalMdText.replace("初始版本内容。", "已在外部编辑器修改并自动热同步回画布！"),
    "utf8",
  );

  // Wait up to 3.5s for fs.watch -> handleExternalFileChange -> syncExternalMarkdownModify -> UI update
  let externalSyncObserved = false;
  for (let i = 0; i < 18; i++) {
    await page.waitForTimeout(200);
    const canvasText = await page.evaluate(
      () => document.querySelector(".youjula-workbench-root")?.textContent ?? "",
    );
    if (canvasText.includes("已在外部编辑器修改并自动热同步回画布！")) {
      externalSyncObserved = true;
      break;
    }
  }
  assert.equal(externalSyncObserved, true, "External .md edit on disk must live-sync onto the canvas card");

  await page.screenshot({ path: resolve(evidenceDir, "df-01-blank-cards-image-sync.png") });

  report.suites.mediaSsrfAndLiveSync = {
    passed: true,
    pastedImageRendered: true,
    ssrfLoopbackBlocked: true,
    externalMarkdownLiveSync: true,
  };

  // =========================================================================
  // SUITE 2B (v0.2.0): Left File Tree Explorer, Split Markdown Editor & To-Canvas
  // =========================================================================
  await ensureSidebarOpen(page);
  await page.waitForTimeout(450);

  // Create a new folder "项目文档" via File Explorer toolbar
  await page.click('[data-testid="dt-new-folder-btn"]');
  await page.fill('[data-testid="dt-create-item-input"]', "项目文档");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(400);

  // Create a new Markdown note "独立文件树新建笔记" inside "项目文档" -> opens Split Editor automatically!
  await page.click('[data-testid="dt-new-note-btn"]');
  await page.fill('[data-testid="dt-create-item-input"]', "独立文件树新建笔记");
  await page.keyboard.press("Enter");
  await page.waitForSelector(".yj-dt-note-modal[open]", { timeout: 8000 });
  await page.waitForTimeout(350);

  // Edit Markdown inside Split Editor with an embedded local workspace image ![[architecture-diagram.png]]
  const noteTextarea = page.locator('[data-testid="dt-note-textarea"]');
  await noteTextarea.fill(
    "# 独立文件树新建笔记\n\n通过左侧独立文件管理器新建，并在双栏对照模式下实时预览本地附图：\n\n![[architecture-diagram.png]]\n",
  );
  await page.waitForTimeout(400);

  // Verify the Split Editor right-pane preview rendered the local image via youjula-asset://workspace/...
  let splitImgLoaded = false;
  for (let i = 0; i < 15; i++) {
    splitImgLoaded = await page.evaluate(() => {
      const imgs = Array.from(document.querySelectorAll(".yj-dt-note-split-preview img"));
      return imgs.some((img) => img.complete && img.naturalWidth >= 1);
    });
    if (splitImgLoaded) break;
    await page.waitForTimeout(200);
  }
  assert.equal(splitImgLoaded, true, "Split Markdown editor must render embedded local workspace image");

  await page.screenshot({ path: resolve(evidenceDir, "v020-01-file-tree-and-split-editor.png") });

  // Save via Save button and click "放到画布 / To Canvas" directly from the Note Editor!
  await page.click('[data-testid="dt-note-save-btn"]');
  await page.waitForTimeout(350);
  await page.click('[data-testid="dt-note-place-canvas"]');
  await page.waitForTimeout(800);

  // Verify the note is now mounted on the Canvas alongside the open Left File Tree!
  const canvasWithLiveNote = await page.evaluate(
    () => document.querySelector(".youjula-workbench-root")?.textContent ?? "",
  );
  assert.ok(
    canvasWithLiveNote.includes("独立文件树新建笔记"),
    "File placed from Note Editor / File Tree must mount onto active Canvas board",
  );
  await page.screenshot({ path: resolve(evidenceDir, "v020-02-sidebar-and-live-canvas.png") });

  report.suites.fileExplorerAndSplitEditor = {
    passed: true,
    folderAndNoteCreatedInSidebar: true,
    splitEditorRenderedLocalImage: true,
    placedUntrackedMarkdownOntoCanvas: true,
  };

  // =========================================================================
  // SUITE 3: Timeline Daily Memo Creation -> Send to Board & Ctrl+F Search
  // =========================================================================
  await page.locator(".youjula-workbench-root .yj-island-btn").filter({ hasText: /时间轴|Timeline/ }).first().click();
  await page.waitForSelector(".youjula-timeline-root", { timeout: 10000 });
  await page.waitForTimeout(500);

  const tlRoot = page.locator(".youjula-timeline-root");
  const triggerBtn = tlRoot.locator(".yj-composer-trigger");
  if (await triggerBtn.isVisible()) {
    await triggerBtn.click();
  }
  await tlRoot.locator("textarea.yj-composer-textarea").fill("独立版时间轴新写闪念：验证本地落盘与一键上板 #独立版实测");
  await tlRoot.getByRole("button", { name: "存入 Vault" }).click();
  await page.waitForTimeout(900);

  const timelineText = await page.evaluate(
    () => document.querySelector(".youjula-timeline-root")?.textContent ?? "",
  );
  assert.ok(
    timelineText.includes("独立版时间轴新写闪念"),
    "Newly created daily memo must appear immediately in Timeline view",
  );
  await page.screenshot({ path: resolve(evidenceDir, "df-02-timeline-new-memo.png") });

  // Click "放到画布" on the newly created memo
  const sendToBoardBtn = page
    .locator(".youjula-timeline-root button")
    .filter({ hasText: /放到画布|Send to board|Place on board/ })
    .first();
  await sendToBoardBtn.click();
  await page.waitForTimeout(800);

  // Confirm it automatically switched back to Canvas and placed the memo card!
  const canvasAfterTimelineSend = await page.evaluate(
    () => document.querySelector(".youjula-workbench-root")?.textContent ?? "",
  );
  assert.ok(
    canvasAfterTimelineSend.includes("独立版时间轴新写闪念"),
    "Daily memo sent from Timeline must appear on active Canvas board",
  );

  // Press Ctrl+F to test Cross-Board Global Search for our Sub-board card!
  await page.locator(".youjula-workbench-root .canvas").click({ position: { x: 120, y: 90 } });
  await page.keyboard.press("Control+f");
  await page.waitForSelector(".yj-global-search input", { timeout: 8000 });
  await page.fill(".yj-global-search input", "子画板专属深层卡片");
  await page.waitForTimeout(450);
  const searchPopupText = await page.evaluate(
    () => document.querySelector(".yj-global-search")?.textContent ?? "",
  );
  assert.ok(
    searchPopupText.includes("子画板专属深层卡片"),
    "Ctrl+F Global Search must find cards across sub-boards",
  );
  await page.screenshot({ path: resolve(evidenceDir, "df-03-cross-board-search.png") });
  await page.keyboard.press("Escape");
  await page.waitForTimeout(250);

  report.suites.timelineAndSearch = {
    passed: true,
    dailyMemoSavedAndSentToCanvas: true,
    crossBoardSearchFoundSubboardCard: true,
  };

  // =========================================================================
  // SUITE 4: AI Settings, OS safeStorage Encryption & Live SSE Streaming Chat
  // =========================================================================
  await ensureSidebarOpen(page);
  await page.click('[data-testid="dt-open-settings"]');
  await page.waitForSelector(".yj-dt-settings-modal[open]", { timeout: 8000 });
  await page.click('[data-testid="dt-settings-tab-backup"]');
  await page.waitForTimeout(250);
  await page.screenshot({ path: resolve(evidenceDir, "v020-03-settings-backup-ui.png") });

  // Also test the real Main-process IPC backupExport -> backupVerify -> backupRestore pipeline!
  const ipcBackupSummary = await page.evaluate(
    async ({ outDir, restoreDir }) => {
      const exp = await window.youjulaDesktop.backupExport(outDir);
      const ver = await window.youjulaDesktop.backupVerify(outDir);
      const res = await window.youjulaDesktop.backupRestore({
        backupDir: outDir,
        targetWorkspaceDir: restoreDir,
      });
      return { exp, ver, res };
    },
    { outDir: backupOutDir, restoreDir: restoredVaultDir },
  );
  assert.ok(ipcBackupSummary.exp && ipcBackupSummary.exp.fileCount >= 8, "IPC backupExport must export workspace files");
  assert.equal(ipcBackupSummary.ver?.fileCount, ipcBackupSummary.exp.fileCount, "IPC backupVerify must match exported count");
  assert.equal(ipcBackupSummary.res?.writtenFilesCount, ipcBackupSummary.exp.fileCount, "IPC backupRestore must restore all files");

  // Switch to AI tab inside Settings
  await page.click('[data-testid="dt-settings-tab-ai"]');
  await page.waitForTimeout(200);
  await page.locator('[data-testid="dt-ai-provider-select"]').selectOption("openai-compatible");
  await page.waitForTimeout(150);
  await page.locator('[data-testid="dt-ai-preset-select"]').selectOption("custom");
  await page.waitForTimeout(150);

  const textInputs = page.locator('.yj-dt-settings-modal input[type="text"]');
  await textInputs.nth(0).fill(`http://127.0.0.1:${aiPort}/v1`);
  await textInputs.nth(1).fill("mock-deepseek-v3");
  await page.locator('.yj-dt-settings-modal input[type="password"]').fill("sk-dogfood-top-secret-999");

  await page.click('[data-testid="dt-settings-save-btn"]');
  await page.waitForTimeout(500);

  // Verify data.json on disk has ZERO plaintext secret, and desktop-secrets.json has ZERO plaintext secret!
  const workspaceDataJson = await readFile(
    resolve(standaloneDir, ".youjula/plugins/youjula-workbench/data.json"),
    "utf8",
  );
  assert.equal(
    workspaceDataJson.includes("sk-dogfood-top-secret-999"),
    false,
    "Workspace data.json must NEVER store plaintext API key",
  );
  const encryptedSecretsJson = await readFile(resolve(userDataDir, "desktop-secrets.json"), "utf8");
  assert.equal(
    encryptedSecretsJson.includes("sk-dogfood-top-secret-999"),
    false,
    "desktop-secrets.json must store OS-encrypted ciphertext, never plaintext",
  );

  // Open AI Console and send a real streaming chat message!
  await page.locator(".youjula-workbench-root .yj-ai-island-btn").first().click();
  const consoleEl = page.locator(".youjula-workbench-root .console.yj-cmd-console");
  await consoleEl.waitFor({ state: "visible", timeout: 8000 });
  await consoleEl.getByRole("tab", { name: "对话" }).click();
  await consoleEl.getByLabel("向 AI 控制台提问").fill("请检查当前独立版画板与密钥流式连接状态");
  await consoleEl.getByRole("button", { name: "发送", exact: true }).click();

  let streamedReplySeen = false;
  for (let i = 0; i < 25; i++) {
    await page.waitForTimeout(200);
    const consoleText = await page.evaluate(
      () => document.querySelector(".yj-cmd-console")?.textContent ?? "",
    );
    if (consoleText.includes("密钥已通过系统 safeStorage 安全解密并完成流式响应闭环")) {
      streamedReplySeen = true;
      break;
    }
  }
  assert.equal(streamedReplySeen, true, "AI Console must stream SSE reply live from provider");
  assert.ok(
    aiRequests.some((r) => r.auth === "Bearer sk-dogfood-top-secret-999"),
    "Main process AI transport must send decrypted Bearer token",
  );
  await page.screenshot({ path: resolve(evidenceDir, "df-04-ai-console-streaming.png") });

  report.suites.aiAndSafeStorage = {
    passed: true,
    plaintextStrippedFromDataJson: true,
    osSafeStorageEncryptedOnDisk: true,
    sseStreamingReplyVerified: true,
  };

  // =========================================================================
  // SUITE 5: Live Switch to Existing Obsidian Vault & Back + Restart + Backup
  // =========================================================================
  // Switch directly in-app (without window reload!) to the synthetic Obsidian Vault via Welcome screen!
  await openWorkspaceMenu(page);
  await page.locator(".yj-dt-ws-menu button").filter({ hasText: /返回工作空间首页|Workspace home/ }).click();
  await page.waitForSelector('[data-testid="dt-create-workspace"]', { timeout: 8000 });

  // Open the existing Obsidian Vault via IPC + Welcome refresh, then click it directly in Recent Workspaces!
  await page.evaluate(async (obsDir) => {
    await window.youjulaDesktop.openWorkspacePath(obsDir);
    await window.youjulaDesktop.closeWorkspace();
  }, obsidianVaultDir);
  await page.reload();
  await page.waitForSelector(".yj-dt-recent-list", { timeout: 10000 });

  // Verify Welcome screen badges: one "Obsidian 库兼容" and one "独立工作空间"!
  const welcomeBadgesText = await page.evaluate(
    () => document.querySelector(".yj-dt-recent-list")?.textContent ?? "",
  );
  assert.ok(welcomeBadgesText.includes("Obsidian 库兼容"), "Recent list must identify Obsidian Vault");
  assert.ok(welcomeBadgesText.includes("独立工作空间"), "Recent list must identify Standalone Workspace");

  // Click SyntheticObsidianVault directly in the UI (NO reload!)
  await page.locator(".yj-dt-recent-open").filter({ hasText: "SyntheticObsidianVault" }).click();
  await page.waitForSelector(".youjula-workbench-root .react-flow__node", { timeout: 15000 });
  await ensureSidebarOpen(page);
  await page.waitForTimeout(600);

  const obsViewInfo = await page.evaluate(() => ({
    tag: document.querySelector('[data-testid="dt-workspace-switcher"] .yj-dt-ws-tag')?.textContent ?? "",
    text: document.querySelector(".youjula-workbench-root")?.textContent ?? "",
  }));
  assert.equal(obsViewInfo.tag, "Vault", "Obsidian Vault must display 'Vault' tag in top switcher");
  assert.ok(
    obsViewInfo.text.includes("来自已有 Obsidian 库的笔记"),
    "Existing Obsidian Vault board and notes must render seamlessly",
  );
  assert.equal(
    existsSync(resolve(obsidianVaultDir, ".youjula")),
    false,
    "Opening an Obsidian Vault must never create a duplicate .youjula folder",
  );
  await page.screenshot({ path: resolve(evidenceDir, "df-05-obsidian-vault-interop.png") });

  // Switch back to DogfoodStandaloneSpace directly via Topbar Workspace Switcher dropdown (NO reload!)
  await openWorkspaceMenu(page);
  await page.locator(".yj-dt-ws-menu button").filter({ hasText: "DogfoodStandaloneSpace" }).click();
  await page.waitForTimeout(900);

  const backToStandalone = await page.evaluate(() => ({
    tag: document.querySelector('[data-testid="dt-workspace-switcher"] .yj-dt-ws-tag')?.textContent ?? "",
    text: document.querySelector(".youjula-workbench-root")?.textContent ?? "",
    loadedImgs: Array.from(document.querySelectorAll(".youjula-workbench-root .react-flow__node img")).filter(
      (img) => img.complete && img.naturalWidth >= 1,
    ).length,
  }));
  assert.equal(backToStandalone.tag, "Local");
  assert.ok(backToStandalone.text.includes("已在外部编辑器修改并自动热同步回画布！"));
  assert.ok(backToStandalone.loadedImgs >= 1, "Image attachment must re-hydrate cleanly after switching workspaces");

  report.pageErrors.push(...inst1.pageErrors);
  report.consoleErrors.push(...inst1.consoleErrors);

  // Close packaged .exe completely and cold-relaunch to verify final restart integrity
  await inst1.gracefulClose();
  inst1 = null;

  inst2 = await launchPackagedExe();
  const page2 = inst2.page;
  await page2.setViewportSize({ width: 1440, height: 900 });
  await page2.waitForSelector(".youjula-workbench-root .react-flow__node", { timeout: 15000 });
  await ensureSidebarOpen(page2);
  await page2.waitForTimeout(800);

  const coldReopenCheck = await page2.evaluate(() => ({
    wsName: document.querySelector('[data-testid="dt-workspace-switcher"] .yj-dt-ws-name')?.textContent ?? "",
    text: document.querySelector(".youjula-workbench-root")?.textContent ?? "",
    loadedImgs: Array.from(document.querySelectorAll(".youjula-workbench-root .react-flow__node img")).filter(
      (img) => img.complete && img.naturalWidth >= 1,
    ).length,
  }));
  assert.equal(coldReopenCheck.wsName, "DogfoodStandaloneSpace");
  assert.ok(coldReopenCheck.text.includes("独立版时间轴新写闪念"));
  assert.ok(coldReopenCheck.loadedImgs >= 1, "Pasted image card must still render after cold exe restart");

  report.pageErrors.push(...inst2.pageErrors);
  report.consoleErrors.push(...inst2.consoleErrors);
  await inst2.gracefulClose();
  inst2 = null;

  assert.equal(
    report.pageErrors.length,
    0,
    `Expected 0 uncaught page errors across entire dogfood run, got: ${JSON.stringify(report.pageErrors)}`,
  );
  assert.equal(
    report.consoleErrors.length,
    0,
    `Expected 0 console errors across entire dogfood run, got: ${JSON.stringify(report.consoleErrors)}`,
  );

  report.suites.obsidianInteropAndBackup = {
    passed: true,
    obsidianVaultOpenedWithoutMigration: true,
    liveWorkspaceSwitchWithoutReload: true,
    coldRestartImageAndNotesRestored: true,
    ipcBackupExportVerifyRestoreFiles: ipcBackupSummary.res.writtenFilesCount,
    setupInstallerExeVerifiedOnDisk: existsSync(setupInstallerExe),
  };

  console.log(JSON.stringify({ ok: true, report, evidenceDir }, null, 2));
} finally {
  if (inst1) await inst1.gracefulClose().catch(() => {});
  if (inst2) await inst2.gracefulClose().catch(() => {});
  await new Promise((r) => aiServer.close(r));
  await rm(tempRoot, { recursive: true, force: true }).catch(() => {});
}
