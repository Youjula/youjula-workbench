import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const desktopRoot = resolve(here, "..");
const repoRoot = resolve(desktopRoot, "..");
const pluginRoot = resolve(repoRoot, "extensions/obsidian-youjula-workbench");

const requireFromPlugin = createRequire(resolve(pluginRoot, "package.json"));
const { chromium } = requireFromPlugin("playwright-core");

const pkgVersion = JSON.parse(await readFile(resolve(desktopRoot, "package.json"), "utf8")).version;
const packagedExe = resolve(
  desktopRoot,
  `dist/release/Youjula-Workbench-v${pkgVersion}-win-x64/Youjula Workbench.exe`,
);
if (!existsSync(packagedExe)) {
  throw Error(`Packaged Tauri executable not found: ${packagedExe}`);
}

const evidenceDir = process.env.YJ_DESKTOP_EVIDENCE_DIR
  ? resolve(process.env.YJ_DESKTOP_EVIDENCE_DIR)
  : resolve(desktopRoot, ".local/e2e-evidence");
await mkdir(evidenceDir, { recursive: true });

const tempRoot = await mkdtemp(resolve(tmpdir(), "yj-desktop-e2e-"));
const userDataDir = resolve(tempRoot, "user-data");
const workspaceDir = resolve(tempRoot, "MyStandaloneWorkspace");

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

async function waitForCdpReady(port, child, stderrChunks, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw Error(
        `Electron exited prematurely with code ${child.exitCode}: ${Buffer.concat(stderrChunks).toString("utf8")}`,
      );
    }
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (res.ok) return;
    } catch {
      // Wait for CDP endpoint.
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw Error(`Timed out waiting for CDP on port ${port}: ${Buffer.concat(stderrChunks).toString("utf8")}`);
}

async function launchAppInstance(extraEnv = {}) {
  const port = await pickFreePort();
  const cleanEnv = {
    ...process.env,
    YJ_DESKTOP_USER_DATA: userDataDir,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`,
    ...extraEnv,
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

  await waitForCdpReady(port, child, stderrChunks);
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);

  let page = null;
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline && !page) {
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
  if (!page) throw Error("Could not locate Tauri main webview page via WebView2 CDP");

  const gracefulClose = async () => {
    const exited = new Promise((resolveExit) => {
      if (child.exitCode !== null) resolveExit(child.exitCode);
      else child.once("exit", resolveExit);
    });
    try {
      await page.evaluate(() => window.close());
    } catch {
      // Window closing disconnects CDP context.
    }
    await Promise.race([exited, new Promise((r) => setTimeout(r, 6000))]);
    await browser.close().catch(() => {});
    if (child.exitCode === null && child.pid) {
      child.kill();
    }
  };

  return { child, browser, page, gracefulClose };
}

const SAMPLE_PNG_BYTES = [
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

let inst1 = null;
let inst2 = null;

try {
  const ensureSidebarOpen = async (pg) => {
    if (await pg.locator('[data-testid="dt-file-tree"]').count()) return;
    await pg.click('[data-testid="dt-toggle-sidebar"]');
    await pg.waitForSelector('[data-testid="dt-file-tree"]', { timeout: 8000 });
  };
  const gotoTimeline = async (pg) => {
    await pg.locator(".youjula-workbench-root .yj-island-btn").filter({ hasText: /时间轴|Timeline/ }).first().click();
  };
  const gotoCanvas = async (pg) => {
    await pg.locator('.youjula-timeline-root button[aria-label="打开工作台画布"], .youjula-timeline-root button[aria-label="Open the canvas"]').first().click();
  };

  // --- SESSION 1: Cold start with zero workspace (Welcome screen) ---
  inst1 = await launchAppInstance();
  const win1 = inst1.page;
  await win1.setViewportSize({ width: 1440, height: 900 });
  await win1.waitForSelector('[data-testid="dt-create-workspace"]', { timeout: 15000 });

  const hasNodeRequire = await win1.evaluate(() => typeof (window).require !== "undefined");
  assert.equal(hasNodeRequire, false, "Renderer must run with nodeIntegration: false");

  await win1.screenshot({ path: resolve(evidenceDir, "01-welcome-light.png") });

  // Open a fresh local workspace folder
  await mkdir(workspaceDir, { recursive: true });
  await win1.evaluate(async (targetDir) => {
    await window.youjulaDesktop.openWorkspacePath(targetDir);
  }, workspaceDir);
  await win1.reload();

  await win1.waitForSelector(".youjula-workbench-root .canvas", { timeout: 15000 });
  assert.equal(await win1.locator(".yj-dt-topbar").count(), 0, "Legacy top bar must be gone");
  assert.equal(await win1.locator('[data-testid="dt-toggle-sidebar"]').count(), 1, "Single floating sidebar toggle must exist");
  {
    const winChromeState = await win1.evaluate(async () => {
      const w = window.__TAURI__.window.getCurrentWindow();
      if (await w.isMaximized()) await w.toggleMaximize();
      await new Promise((r) => setTimeout(r, 300));
      const strip = document.querySelector('[data-testid="dt-window-strip"]');
      const stage = document.querySelector(".yj-dt-stage");
      const windowedStripH = strip ? Math.round(strip.getBoundingClientRect().height) : 0;
      const windowedStageTop = stage ? Math.round(stage.getBoundingClientRect().top) : -1;
      await w.toggleMaximize();
      await new Promise((r) => setTimeout(r, 350));
      const maxStripCount = document.querySelectorAll('[data-testid="dt-window-strip"]').length;
      const maxEdgeCount = document.querySelectorAll('[data-testid="dt-window-edge"]').length;
      const maxStageTop = stage ? Math.round(stage.getBoundingClientRect().top) : -1;
      await w.toggleMaximize();
      await new Promise((r) => setTimeout(r, 300));
      return { windowedStripH, windowedStageTop, maxStripCount, maxEdgeCount, maxStageTop };
    });
    assert.equal(winChromeState.windowedStripH, 30, "Windowed mode must render dedicated 30px top drag strip");
    assert.equal(winChromeState.windowedStageTop, 30, "Windowed stage must start below 30px drag strip");
    assert.equal(winChromeState.maxStripCount, 0, "Maximized mode must collapse top drag strip completely");
    assert.equal(winChromeState.maxEdgeCount, 1, "Maximized mode must render hover top-edge strip");
    assert.equal(winChromeState.maxStageTop, 0, "Maximized stage must fill from y=0");
  }
  await ensureSidebarOpen(win1);
  await win1.waitForSelector('[data-testid="dt-workspace-switcher"]', { timeout: 15000 });
  await win1.click('[data-testid="dt-collapse-sidebar"]');
  await win1.waitForTimeout(500);

  // Open an interactive Example Board so we see rich cards, links, checklists & relations
  await win1.evaluate(() => {
    const root = document.querySelector(".youjula-workbench-root");
    root?.dispatchEvent(new Event("yj:open-examples"));
  });
  await win1.waitForTimeout(400);
  const exampleCardBtn = win1
    .locator('.youjula-workbench-root [role="dialog"] button, .yj-examples-dialog button')
    .filter({ hasText: /月球来信|Moon Mail|海岸咖啡|Coast Coffee|离线阅读|Offline Reading/ })
    .first();
  if (await exampleCardBtn.count()) {
    await exampleCardBtn.click();
    await win1.waitForTimeout(1200);
  }

  // Also paste a custom standalone note card & store a binary PNG attachment on disk
  await win1.evaluate(async ({ pngBytes }) => {
    await window.youjulaDesktop.fsWriteBinary(
      "Youjula Workbench/attachments/e2e-pixel.png",
      new Uint8Array(pngBytes),
    );
    const dt = new DataTransfer();
    dt.setData(
      "text/plain",
      "# 独立桌面版 v0.1.0 实测便签\n\n无需安装 Obsidian，直接将笔记与附件落盘保存在本地文件夹。",
    );
    window.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData: dt,
        bubbles: true,
        cancelable: true,
      }),
    );
  }, { pngBytes: SAMPLE_PNG_BYTES });

  await win1.waitForTimeout(1100);
  const session1NodeCount = await win1.locator(".react-flow__node").count();
  assert.ok(session1NodeCount >= 1, `Expected at least 1 card on canvas, got ${session1NodeCount}`);

  await win1.screenshot({ path: resolve(evidenceDir, "02-canvas-light.png") });

  // Switch to Dark Theme
  await ensureSidebarOpen(win1);
  await win1.click('[data-testid="dt-toggle-theme"]');
  await win1.click('[data-testid="dt-collapse-sidebar"]');
  await win1.waitForTimeout(400);
  await win1.screenshot({ path: resolve(evidenceDir, "03-canvas-dark.png") });

  // Switch to Timeline view
  await gotoTimeline(win1);
  await win1.waitForSelector(".youjula-timeline-root", { timeout: 10000 });
  await win1.waitForTimeout(700);
  await win1.screenshot({ path: resolve(evidenceDir, "04-timeline-dark.png") });

  // Return to Canvas & close app gracefully
  await gotoCanvas(win1);
  await win1.waitForTimeout(350);
  await inst1.gracefulClose();
  inst1 = null;

  // Verify on-disk artifacts while app is completely closed
  const stateJsonPath = resolve(workspaceDir, ".youjula/plugins/youjula-workbench/state.json");
  assert.equal(existsSync(stateJsonPath), true, "state.json must exist in .youjula/");
  assert.equal(existsSync(resolve(workspaceDir, ".obsidian")), false, "Must not pollute folder with .obsidian/");
  assert.equal(
    existsSync(resolve(workspaceDir, "Youjula Workbench/attachments/e2e-pixel.png")),
    true,
    "Binary attachment must persist on disk",
  );
  const boardRoot = resolve(workspaceDir, "Youjula Workbench/画板");
  const boardSubdirs = await readdir(boardRoot);
  assert.ok(boardSubdirs.length >= 1, "Markdown board directories must exist on disk");

  // --- SESSION 2: Relaunch packaged exe cold & verify 100% persistence ---
  inst2 = await launchAppInstance();
  const win2 = inst2.page;
  await win2.setViewportSize({ width: 1440, height: 900 });
  await win2.waitForSelector(".youjula-workbench-root .react-flow__node", { timeout: 15000 });
  await ensureSidebarOpen(win2);
  await win2.waitForSelector('[data-testid="dt-workspace-switcher"]', { timeout: 15000 });
  await win2.waitForTimeout(800);

  const restoredState = await win2.evaluate(() => ({
    isDarkBody: document.body.classList.contains("theme-dark"),
    wsTitle: document.querySelector('[data-testid="dt-workspace-switcher"] .yj-dt-ws-name')?.textContent ?? "",
    nodeCount: document.querySelectorAll(".react-flow__node").length,
    bodyText: document.querySelector(".youjula-workbench-root")?.textContent ?? "",
  }));

  assert.equal(restoredState.isDarkBody, true, "Dark theme preference must persist across restart");
  assert.equal(restoredState.wsTitle, "MyStandaloneWorkspace", "Last workspace must auto-reopen");
  assert.equal(
    restoredState.nodeCount,
    session1NodeCount,
    `All ${session1NodeCount} canvas nodes must restore after restart (got ${restoredState.nodeCount})`,
  );
  assert.ok(
    restoredState.bodyText.includes("独立桌面版 v0.1.0 实测便签"),
    "Note card text must restore intact after restart",
  );

  // Switch back to Light Mode and verify Export Markdown -> Built-in Note Reader modal
  await win2.click('[data-testid="dt-toggle-theme"]');
  await win2.waitForTimeout(350);
  await win2.click('[data-testid="dt-export-md"]');
  await win2.waitForSelector(".yj-dt-note-modal[open]", { timeout: 10000 });
  await win2.waitForTimeout(400);
  await win2.screenshot({ path: resolve(evidenceDir, "05-reopened-and-note-reader.png") });

  await inst2.gracefulClose();
  inst2 = null;

  const savedStateRaw = JSON.parse(await readFile(stateJsonPath, "utf8"));
  console.log(
    JSON.stringify(
      {
        ok: true,
        mode: "tauri-v2-packaged-exe",
        executable: packagedExe,
        restoredNodeCount: restoredState.nodeCount,
        boardsInState: savedStateRaw.snapshot?.boards?.length ?? 0,
        sourcesInState: savedStateRaw.snapshot?.sources?.length ?? 0,
        evidenceDir,
      },
      null,
      2,
    ),
  );
} finally {
  if (inst1) await inst1.gracefulClose().catch(() => {});
  if (inst2) await inst2.gracefulClose().catch(() => {});
  await rm(tempRoot, { recursive: true, force: true }).catch(() => {});
}
