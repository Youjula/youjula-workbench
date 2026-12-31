import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import {
  ensurePluginReadyAndDismissModals,
  resolveCdpConfig,
} from "./lib/cdp-helpers.mjs";
import {
  assertSafeIsolatedPaths,
  prepareIsolatedVault,
  launchIsolatedObsidian,
  stopIsolatedObsidian,
} from "./lib/isolated-vault-setup.mjs";
import {
  createSafeNodeVaultPort,
  loadVaultBackupModule,
} from "./lib/node-vault-port.mjs";

if (process.argv.length !== 3 || process.argv[2] !== "--enable-host") {
  throw Error("Explicit --enable-host flag required");
}

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const {
  port,
  cdpUrl,
  vaultDir,
  expectedVault,
  evidenceDir,
  statePath,
  dataJsonPath,
  discussionsDir,
  dailyRootDir,
  agentOutputDir,
} = resolveCdpConfig(root, "backup-restore");

const restoredPort = (process.env.YJ_RESTORE_CDP_PORT || String(Number(port) + 1)).trim();
const stageRoot = resolve(vaultDir, "..");
const backupOutDir = resolve(stageRoot, "backup-out");
const tamperDir = resolve(stageRoot, "backup-tamper-tmp");
const restoredVaultDir = resolve(stageRoot, "restored-vault");
const restoredProfileDir = resolve(stageRoot, "restored-profile");
assertSafeIsolatedPaths(root, vaultDir, restoredVaultDir);
assertSafeIsolatedPaths(root, backupOutDir, tamperDir);
const shotDir = resolve(evidenceDir, "backup-restore");
await mkdir(shotDir, { recursive: true });

const PNG_1X1_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

function sha256(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

const fixtureSecrets = {
  hermesGatewayToken: randomUUID(),
  openaiApiKey: randomUUID(),
  geminiApiKey: randomUUID(),
};

function containsFixtureValue(raw) {
  return Object.values(fixtureSecrets).some((value) => raw.includes(value));
}

function parseSettings(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    throw Error("Invalid settings JSON");
  }
}

async function resolveReleasePackage() {
  const pkg = JSON.parse(await readFile(resolve(root, "package.json"), "utf8"));
  const relDir = resolve(root, `dist/release/youjula-workbench-v${pkg.version}/youjula-workbench`);
  const manifest = JSON.parse(await readFile(resolve(relDir, "manifest.json"), "utf8"));
  assert.equal(manifest.id, "youjula-workbench");
  assert.equal(manifest.version, pkg.version);
  return { releasePluginDir: relDir, pluginVersion: manifest.version };
}

async function waitForDiskCondition(fn, label, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr;
  while (Date.now() < deadline) {
    try {
      const val = await fn();
      if (val) return val;
    } catch (err) {
      lastErr = err;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw Error(`Timed out waiting for ${label}${lastErr ? `: ${String(lastErr)}` : ""}`);
}

const srcBrowser = await chromium.connectOverCDP(cdpUrl);
let restoredBrowser = null;
let restoredPid = null;
const pageErrors = [];
const consoleErrors = [];

try {
  const srcCtx = srcBrowser.contexts()[0];
  let srcPage = srcCtx.pages().find((p) => p.url().startsWith("app://obsidian.md/"));
  for (let i = 0; i < 20 && !srcPage; i++) {
    await new Promise((r) => setTimeout(r, 250));
    srcPage = srcCtx.pages().find((p) => p.url().startsWith("app://obsidian.md/"));
  }
  assert.ok(srcPage, "Expected source Obsidian app://obsidian.md/ window");
  await srcPage.waitForFunction(() => Boolean(window.app?.vault?.adapter?.basePath), null, { timeout: 20000 });
  const srcVaultPath = (await srcPage.evaluate(() => app.vault.adapter.basePath)).replaceAll("\\", "/");
  assert.equal(srcVaultPath.toLowerCase(), expectedVault.toLowerCase(), `Unexpected source vault: ${srcVaultPath}`);
  await ensurePluginReadyAndDismissModals(srcPage);

  const { releasePluginDir, pluginVersion } = await resolveReleasePackage();
  const sourceVersion = await srcPage.evaluate(async () => {
    const plugin = window.app.plugins.plugins["youjula-workbench"];
    await plugin.ensureSettingsLoaded();
    await plugin.store.ensureLoaded();
    // A pristine vault gets its first blank board when the workbench opens.
    if (!plugin.store.hasBoards()) await plugin.activateView();
    return plugin.manifest.version;
  });
  assert.equal(sourceVersion, pluginVersion);
  await srcPage.waitForFunction(
    () => window.app.plugins.plugins["youjula-workbench"].store.hasBoards(),
    null, { timeout: 15000 },
  );

  // Seed comprehensive state inside source Vault via live plugin instance
  await mkdir(resolve(vaultDir, "03-资源"), { recursive: true });
  await mkdir(resolve(vaultDir, "Projects"), { recursive: true });
  await mkdir(resolve(dailyRootDir, "2026-12"), { recursive: true });
  await mkdir(agentOutputDir, { recursive: true });
  await writeFile(resolve(vaultDir, "Projects/backup-live-spec.md"), "# 阶段5实时规格\n\n恢复演练实时绑定文件。\n", "utf8");
  await writeFile(resolve(dailyRootDir, "2026-12/2026-12-07 1005 阶段5备份演练闪念.md"), "---\ntitle: \"阶段5备份演练闪念\"\ncreated: \"2026-12-07 10:05\"\n---\n\n确保时间轴日常闪念恢复零丢失。\n", "utf8");
  await writeFile(resolve(agentOutputDir, "stage5-summary.md"), "# Agent 产出校验\n\n恢复后仍在收件箱可读。\n", "utf8");

  const seedSummary = await srcPage.evaluate(async ({ pngB64, secrets }) => {
    const plugin = window.app.plugins.plugins["youjula-workbench"];
    const store = plugin.store;
    await store.ensureLoaded();
    const snap0 = store.snapshot();
    const firstBoard = snap0.boards.find((b) => !b.parentBoardId) ?? snap0.boards[0];
    const firstBoardId = firstBoard.id;

    const rawBytes = Uint8Array.from(atob(pngB64), (c) => c.charCodeAt(0));
    const coverBytes = new Uint8Array([...rawBytes, 115, 117, 98, 53]);
    const att1 = await store.putAttachment(rawBytes, "stage5-card-img.png");
    const subCover = await store.putAttachment(coverBytes, "stage5-sub-cover.png");

    const runCmd = async (cmd) => {
      const res = await store.execute(cmd);
      if (res.status !== "committed") throw Error(`${cmd.commandId} rejected: ${res.error}`);
      return res;
    };

    await runCmd({
      commandId: "s5-notes",
      generation: 1,
      expected: { [`board:${firstBoardId}`]: store.snapshot().boards.find((b) => b.id === firstBoardId).revision },
      action: {
        type: "cards.create",
        boardId: firstBoardId,
        items: [
          {
            id: "s5-src-main",
            kind: "note",
            title: "阶段5恢复核心便签",
            text: "核心便签与连线、附件共同检验恢复完整性。",
            placement: { id: "s5-pl-main", boardId: firstBoardId, sourceId: "s5-src-main", x: 140, y: 120, w: 300, h: 180 },
          },
          {
            id: "s5-src-ext",
            kind: "note",
            title: "外部追踪测试笔记",
            text: "该笔记位于 03-资源/ 并受 sourceCustomDirs 追踪。",
            placement: { id: "s5-pl-ext", boardId: firstBoardId, sourceId: "s5-src-ext", x: 500, y: 120, w: 300, h: 180 },
          },
          {
            id: "s5-src-trash",
            kind: "note",
            title: "阶段5回收站演练卡片",
            text: "确认恢复后回收站条目与文件均存在。",
            placement: { id: "s5-pl-trash", boardId: firstBoardId, sourceId: "s5-src-trash", x: 140, y: 360, w: 280, h: 160 },
          },
        ],
      },
    });

    await runCmd({
      commandId: "s5-src-img-create",
      generation: 1,
      expected: {},
      action: { type: "source.create", id: "s5-src-img", kind: "image", title: "阶段5附件图卡", text: "", attachmentId: att1.id },
    });
    await runCmd({
      commandId: "s5-src-lf-create",
      generation: 1,
      expected: {},
      action: {
        type: "source.create",
        id: "s5-src-lf",
        kind: "live-frame",
        title: "backup-live-spec.md",
        text: JSON.stringify({ schemaVersion: 1, path: "Projects/backup-live-spec.md", format: "md" }),
      },
    });
    await runCmd({
      commandId: "s5-place-img-lf",
      generation: 1,
      expected: {
        [`board:${firstBoardId}`]: store.snapshot().boards.find((b) => b.id === firstBoardId).revision,
        "source:s5-src-img": 1,
        "source:s5-src-lf": 1,
      },
      action: {
        type: "layout.patch",
        boardId: firstBoardId,
        placements: [
          { id: "s5-pl-img", boardId: firstBoardId, sourceId: "s5-src-img", x: 500, y: 360, w: 280, h: 200 },
          { id: "s5-pl-lf", boardId: firstBoardId, sourceId: "s5-src-lf", x: 840, y: 360, w: 340, h: 220 },
        ],
        relations: [
          { id: "s5-rel-main-img", boardId: firstBoardId, from: "s5-pl-main", to: "s5-pl-img", fromPort: "right", toPort: "left" },
        ],
      },
    });

    const extOldPath = store.getSourceNotePath("s5-src-ext");
    const extNewPath = "03-资源/备份演练外移笔记.md";
    const fObj = window.app.vault.getAbstractFileByPath(extOldPath);
    if (fObj) {
      await window.app.fileManager.renameFile(fObj, extNewPath);
    }
    await store.handleExternalRename(extOldPath, extNewPath);

    await runCmd({
      commandId: "s5-trash-del",
      generation: 1,
      expected: { [`board:${firstBoardId}`]: store.snapshot().boards.find((b) => b.id === firstBoardId).revision },
      action: { type: "layout.patch", boardId: firstBoardId, removePlacements: ["s5-pl-trash"], trashReason: "delete" },
    });

    const subId = "board-s5-sub-restore";
    await runCmd({
      commandId: "s5-sub-create",
      generation: 1,
      expected: { [`board:${firstBoardId}`]: store.snapshot().boards.find((b) => b.id === firstBoardId).revision },
      action: {
        type: "subboard.create",
        boardId: firstBoardId,
        subBoard: { id: subId, title: "演练恢复子画板", coverAttachmentId: subCover.id },
        placement: { id: "s5-pl-sub", boardId: firstBoardId, sourceId: "", subBoardId: subId, x: 840, y: 200, w: 280, h: 160 },
      },
    });
    await runCmd({
      commandId: "s5-sub-child",
      generation: 1,
      expected: { [`board:${subId}`]: store.snapshot().boards.find((b) => b.id === subId).revision },
      action: {
        type: "cards.create",
        boardId: subId,
        items: [
          {
            id: "s5-src-subchild",
            kind: "note",
            title: "子画板恢复校验卡",
            text: "验证子画板与 [[WELCOME]] 在恢复后完整可读。",
            placement: { id: "s5-pl-subchild", boardId: subId, sourceId: "s5-src-subchild", x: 140, y: 160, w: 300, h: 180 },
          },
        ],
      },
    });

    const deviceId = `obsidian-${store.workspaceId.slice(0, 8)}`;
    const viewId = `${deviceId}_${firstBoardId}`;
    const curView = store.snapshot().views.find((v) => v.id === viewId);
    const rev = curView?.revision ?? 0;
    await runCmd({
      commandId: "s5-view-set",
      generation: 1,
      expected: { [`view:${viewId}`]: rev },
      action: {
        type: "view.set",
        view: {
          id: viewId,
          boardId: firstBoardId,
          revision: rev,
          x: 80,
          y: 40,
          zoom: 0.82,
          panel: { mode: "right", collapsed: false, x: 20, y: 20, w: 360, h: 520, ghost: false },
        },
      },
    });

    const discData = await plugin.discussionStore.loadBoard(firstBoardId);
    await plugin.discussionStore.appendMessage(firstBoardId, discData.activeThreadId, {
      id: "s5-msg-1",
      role: "assistant",
      text: "阶段5恢复演练对话校验：确认零丢失。",
      createdAt: new Date().toISOString(),
    });

    await plugin.updateSettings({
      ...plugin.settings,
      accentHue: 212,
      ai: {
        ...plugin.settings.ai,
        hermesGatewayUrl: "https://user:pass@127.0.0.1:18642/v1/chat/completions?api_key=leak#frag",
        ...secrets,
        hermesCliPath: "C:\\Users\\DemoUser\\bin\\hermes.exe",
      },
    });

    const ai = plugin.settings.ai;
    const preset = ai.activeOpenAiPreset;
    if (!preset || !Object.entries(secrets).every(([key, value]) => ai[key] === value)) {
      throw Error("Runtime AI settings did not retain all fixture values");
    }
    const storage = window.app.secretStorage;
    const hasStorage = typeof storage?.getSecret === "function" && typeof storage?.setSecret === "function";
    const ids = {
      hermesGatewayToken: "youjula-hermes-gw-token",
      openaiApiKey: `youjula-openai-${preset}`,
      geminiApiKey: "youjula-gemini-decisions",
    };
    if (hasStorage) {
      // Never surface a stored value in diagnostics or return it over CDP.
      try {
        for (const [key, id] of Object.entries(ids)) {
          if (storage.getSecret(id) !== secrets[key]) throw Error("Readback mismatch");
        }
      } catch {
        throw Error("SecretStorage fixture readback failed");
      }
    }

    for (const leaf of [
      ...window.app.workspace.getLeavesOfType("youjula-workbench"),
      ...window.app.workspace.getLeavesOfType("youjula-timeline"),
    ]) {
      leaf.detach();
    }
    await store.flushPendingSave();
    return { firstBoardId, subId, viewId, extNewPath, hasStorage, preset, ids };
  }, { pngB64: PNG_1X1_B64, secrets: fixtureSecrets });

  // Wait until disk state.json, view-state.json, and data.json reflect all seeded mutations
  const viewStatePath = resolve(vaultDir, ".obsidian/plugins/youjula-workbench/view-state.json");
  await waitForDiskCondition(async () => {
    const st = JSON.parse(await readFile(statePath, "utf8"));
    const vs = JSON.parse(await readFile(viewStatePath, "utf8"));
    const dj = parseSettings(await readFile(dataJsonPath, "utf8"));
    const hasSub = st.snapshot.boards.some((b) => b.id === seedSummary.subId);
    const hasRel = st.snapshot.relations.some((r) => r.id === "s5-rel-main-img");
    const hasView = vs.views.find((v) => v.id === seedSummary.viewId)?.x === 80;
    const hasDisc = (await readdir(discussionsDir)).some((f) => f.endsWith(".json"));
    return hasSub && hasRel && hasView && dj.accentHue === 212 && hasDisc;
  }, "source vault disk flush");

  const sourceSettings = await readFile(dataJsonPath, "utf8");
  const { ai } = parseSettings(sourceSettings);
  assert.equal(ai.activeOpenAiPreset, seedSummary.preset);
  function secretRefs(settings) {
    return {
      hermesGatewayToken: settings.hermesGatewaySecretId,
      openaiApiKey: settings.openaiProfiles?.[seedSummary.preset]?.secretId,
      geminiApiKey: settings.geminiSecretId,
    };
  }
  const diskRefs = secretRefs(ai);
  for (const [key, value] of Object.entries(fixtureSecrets)) {
    if (seedSummary.hasStorage) {
      assert.ok(ai[key] === "" && diskRefs[key] === seedSummary.ids[key], `Expected only a reference for ${key}`);
    } else {
      assert.ok(ai[key] === value && !diskRefs[key], `Expected fallback value for ${key}`);
    }
  }
  if (seedSummary.hasStorage) {
    assert.ok(!containsFixtureValue(sourceSettings), "Plaintext fixture found in data.json");
  }

  const preState = JSON.parse(await readFile(statePath, "utf8"));
  const preViewState = JSON.parse(await readFile(viewStatePath, "utf8"));
  const preAttHashes = {};
  for (const [id, meta] of Object.entries(preState.attachments)) {
    const buf = await readFile(resolve(vaultDir, `Youjula Workbench/attachments/${id}.${meta.ext}`));
    preAttHashes[id] = sha256(buf);
  }

  // Export backup & verify sanitization + tamper detection
  await rm(backupOutDir, { recursive: true, force: true });
  await rm(tamperDir, { recursive: true, force: true });
  const mod = await loadVaultBackupModule(root);
  const srcPort = await createSafeNodeVaultPort(vaultDir);
  const backupPort = await createSafeNodeVaultPort(backupOutDir, { createIfMissing: true });
  const exportRes = await mod.exportWorkbenchBackup(srcPort, backupPort, { pluginVersion });
  assert.equal(exportRes.manifest.pluginVersion, pluginVersion);
  const verifyRes = await mod.verifyWorkbenchBackup(backupPort);
  assert.equal(verifyRes.verifiedFiles, exportRes.fileCount);

  const backedRaw = await readFile(resolve(backupOutDir, "files/.obsidian/plugins/youjula-workbench/data.json"), "utf8");
  const backedData = parseSettings(backedRaw);
  assert.equal(backedData.accentHue, 212);
  const backedRefs = secretRefs(backedData.ai);
  for (const key of Object.keys(fixtureSecrets)) {
    assert.ok(backedData.ai[key] === "", `Backup did not redact ${key}`);
    assert.ok(seedSummary.hasStorage ? backedRefs[key] === "" : !backedRefs[key], `Backup retained a reference for ${key}`);
  }
  assert.ok(!containsFixtureValue(backedRaw), "Backup still contains a fixture secret");
  assert.ok(!Object.values(seedSummary.ids).some((id) => backedRaw.includes(id)), "Backup still contains a secret ID");
  assert.ok(backedData.ai.hermesCliPath === "hermes", "Backup did not sanitize CLI path");
  assert.ok(backedData.ai.hermesGatewayUrl === "https://127.0.0.1:18642/v1/chat/completions", "Backup did not sanitize gateway URL");

  await cp(backupOutDir, tamperDir, { recursive: true });
  const anyEntry = exportRes.manifest.entries.find((e) => e.category === "managed");
  const tFile = resolve(tamperDir, "files", anyEntry.path);
  const tBuf = await readFile(tFile);
  tBuf[0] = tBuf[0] ^ 0xff;
  await writeFile(tFile, tBuf);
  const tamperPort = await createSafeNodeVaultPort(tamperDir);
  await assert.rejects(() => mod.verifyWorkbenchBackup(tamperPort), /SHA-256/);

  // Use the same versioned release package for the independent restore.
  await prepareIsolatedVault({
    pluginRoot: root,
    vaultDir: restoredVaultDir,
    profileDir: restoredProfileDir,
    pluginSourceDir: releasePluginDir,
    vaultKey: "youjula-e2e-restored",
    reset: true,
  });

  const unrelatedFiles = [
    ["用户原有日记.md", "# 用户原有日记\n不可丢失或被恢复覆盖。\n"],
    ["个人项目/保密笔记.md", "# 个人项目\n无关库文件内容。\n"],
    [".obsidian/plugins/other-plugin/data.json", '{"keep":true,"otherToken":"untouched"}\n'],
  ];
  const unrelatedHashes = {};
  for (const [rel, body] of unrelatedFiles) {
    const abs = resolve(restoredVaultDir, rel);
    await mkdir(dirname(abs), { recursive: true });
    await writeFile(abs, body, "utf8");
    unrelatedHashes[rel] = sha256(Buffer.from(body, "utf8"));
  }

  const restoredVaultPort = await createSafeNodeVaultPort(restoredVaultDir);
  const restoreRes = await mod.restoreWorkbenchBackup(backupPort, restoredVaultPort);
  assert.equal(restoreRes.writtenFiles.length, exportRes.fileCount);
  for (const [rel] of unrelatedFiles) {
    const actualHash = sha256(await readFile(resolve(restoredVaultDir, rel)));
    assert.equal(actualHash, unrelatedHashes[rel], `Unrelated file altered: ${rel}`);
  }

  // Launch independent restored Obsidian instance on restoredPort
  const launched = await launchIsolatedObsidian({
    profileDir: restoredProfileDir,
    port: restoredPort,
  });
  restoredPid = launched.pid;
  restoredBrowser = await chromium.connectOverCDP(launched.cdpUrl);

  const rCtx = restoredBrowser.contexts()[0];
  let rPage = rCtx.pages().find((p) => p.url().startsWith("app://obsidian.md/"));
  for (let i = 0; i < 25 && !rPage; i++) {
    await new Promise((r) => setTimeout(r, 250));
    rPage = rCtx.pages().find((p) => p.url().startsWith("app://obsidian.md/"));
  }
  assert.ok(rPage, "Expected restored Obsidian window");
  rPage.on("pageerror", (err) => pageErrors.push(err.message));
  rPage.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });
  await rPage.waitForFunction(() => Boolean(window.app?.vault?.adapter?.basePath), null, { timeout: 20000 });

  const rVaultPath = (await rPage.evaluate(() => app.vault.adapter.basePath)).replaceAll("\\", "/");
  assert.equal(rVaultPath.toLowerCase(), restoredVaultDir.replaceAll("\\", "/").toLowerCase());
  await ensurePluginReadyAndDismissModals(rPage);
  const restoredVersion = await rPage.evaluate(async () => {
    const plugin = window.app.plugins.plugins["youjula-workbench"];
    await plugin.ensureSettingsLoaded();
    const ai = plugin.settings.ai;
    if (ai.hermesGatewayToken || ai.openaiApiKey || ai.geminiApiKey ||
        ai.hermesGatewaySecretId || ai.geminiSecretId ||
        Object.values(ai.openaiProfiles ?? {}).some((profile) => profile.secretId)) {
      throw Error("Restored settings unexpectedly contain AI credentials or references");
    }
    return plugin.manifest.version;
  });
  assert.equal(restoredVersion, pluginVersion);

  await rPage.evaluate(() => {
    try {
      window.moveTo(40, 30);
      window.resizeTo(1480, 920);
    } catch {}
  });
  await rPage.waitForTimeout(250);
  await rPage.evaluate(() => {
    window.app.commands.executeCommandById("youjula-workbench:open-youjula-workbench");
  });
  const wbRoot = rPage.locator(".youjula-workbench-root");
  await wbRoot.waitFor({ state: "visible", timeout: 15000 });
  await wbRoot.locator(".react-flow__node").first().waitFor({ state: "visible", timeout: 15000 });
  await wbRoot.locator('.react-flow__edge[data-id="s5-rel-main-img"]').waitFor({ state: "visible", timeout: 10000 });

  await rPage.waitForFunction(() => {
    const imgs = [...document.querySelectorAll(".youjula-workbench-root img")];
    return imgs.length >= 2 && imgs.every((img) => img.complete && img.naturalWidth > 0);
  }, null, { timeout: 12000 });

  const vpCheck = await rPage.evaluate(() => {
    const vp = document.querySelector(".youjula-workbench-root .react-flow__viewport");
    const transform = vp?.style?.transform || getComputedStyle(vp).transform || "";
    const tr = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)\s*scale\(([-\d.]+)\)/.exec(transform);
    if (tr) {
      return { transform, x: Number(tr[1]), y: Number(tr[2]), zoom: Number(tr[3]) };
    }
    const mx = /matrix\(([-\d.]+),\s*[-\d.]+,\s*[-\d.]+,\s*[-\d.]+,\s*([-\d.]+),\s*([-\d.]+)\)/.exec(transform);
    return {
      transform,
      x: mx ? Number(mx[2]) : null,
      y: mx ? Number(mx[3]) : null,
      zoom: mx ? Number(mx[1]) : null,
    };
  });
  assert.ok(
    vpCheck.x !== null &&
      Math.abs(vpCheck.x - 80) < 4 &&
      Math.abs(vpCheck.y - 40) < 4 &&
      Math.abs(vpCheck.zoom - 0.82) < 0.03,
    `Restored custom viewport mismatch: ${JSON.stringify(vpCheck)}`,
  );
  await rPage.screenshot({ path: resolve(shotDir, "01-restored-canvas.png") });

  // Drill into restored subboard
  await wbRoot.getByTestId("rf__node-s5-pl-sub").locator(".yj-sb-tile").dblclick();
  await wbRoot.locator(".yj-a3-crumbs").filter({ hasText: "演练恢复子画板" }).waitFor({ state: "visible", timeout: 8000 });
  await wbRoot.getByText("子画板恢复校验卡").waitFor({ state: "visible", timeout: 8000 });
  await rPage.screenshot({ path: resolve(shotDir, "02-restored-subboard.png") });
  await wbRoot.locator(".yj-island-back-btn").click();
  await wbRoot.getByTestId("rf__node-s5-pl-sub").waitFor({ state: "visible", timeout: 8000 });

  // Verify restored AI Console discussions (without calling unreachable mock network)
  await rPage.evaluate(() => window.app.commands.executeCommandById("youjula-workbench:open-youjula-console"));
  const consoleEl = wbRoot.locator(".yj-cmd-console");
  await consoleEl.waitFor({ state: "visible", timeout: 8000 });
  await consoleEl.getByText("阶段5恢复演练对话校验：确认零丢失。").waitFor({ state: "visible", timeout: 8000 });
  await rPage.screenshot({ path: resolve(shotDir, "03-restored-console.png") });

  // Verify restored Timeline & open a restored Markdown note
  await rPage.evaluate(() => window.app.commands.executeCommandById("youjula-workbench:open-youjula-timeline"));
  const tlRoot = rPage.locator(".youjula-timeline-root");
  await tlRoot.waitFor({ state: "visible", timeout: 10000 });
  await tlRoot.getByText("阶段5备份演练闪念").waitFor({ state: "visible", timeout: 10000 });
  await rPage.screenshot({ path: resolve(shotDir, "04-restored-timeline.png") });

  await rPage.evaluate(async () => {
    const plugin = window.app.plugins.plugins["youjula-workbench"];
    await plugin.openSourceNote("s5-src-ext");
  });
  await rPage.waitForFunction(
    () => window.app.workspace.getActiveFile()?.path === "03-资源/备份演练外移笔记.md",
    null,
    { timeout: 8000 },
  );
  await rPage.locator('.workspace-leaf-content[data-type="markdown"]').filter({ hasText: "该笔记位于 03-资源/" }).waitFor({ state: "visible", timeout: 8000 });

  // Verify restored disk integrity matches pre-backup snapshot
  const postState = JSON.parse(await readFile(resolve(restoredVaultDir, ".obsidian/plugins/youjula-workbench/state.json"), "utf8"));
  const postViewState = JSON.parse(await readFile(resolve(restoredVaultDir, ".obsidian/plugins/youjula-workbench/view-state.json"), "utf8"));
  assert.equal(postState.snapshot.boards.length, preState.snapshot.boards.length);
  assert.equal(postState.snapshot.sources.length, preState.snapshot.sources.length);
  assert.equal(postState.snapshot.placements.length, preState.snapshot.placements.length);
  assert.equal(postState.snapshot.relations.length, preState.snapshot.relations.length);
  assert.deepEqual(postViewState.views.find((v) => v.id === seedSummary.viewId), preViewState.views.find((v) => v.id === seedSummary.viewId));
  for (const [id, hash] of Object.entries(preAttHashes)) {
    const meta = postState.attachments[id];
    const actualHash = sha256(await readFile(resolve(restoredVaultDir, `Youjula Workbench/attachments/${id}.${meta.ext}`)));
    assert.equal(actualHash, hash, `Attachment mismatch after restore: ${id}`);
  }
  assert.equal(await readFile(resolve(restoredVaultDir, "Projects/backup-live-spec.md"), "utf8"), "# 阶段5实时规格\n\n恢复演练实时绑定文件。\n");
  assert.equal(await readFile(resolve(restoredVaultDir, "Youjula Workbench/Agent产出/stage5-summary.md"), "utf8"), "# Agent 产出校验\n\n恢复后仍在收件箱可读。\n");
  assert.equal(pageErrors.length, 0, "Unexpected restored-host page errors");
  assert.equal(consoleErrors.length, 0, "Unexpected restored-host console errors");

  console.log(JSON.stringify({
    status: "PASS",
    pluginVersion,
    secretStorage: seedSummary.hasStorage ? "verified" : "unavailable (fallback verified)",
    exportedFiles: exportRes.fileCount,
    verifiedAttachments: Object.keys(preAttHashes).length,
    restoredViewport: vpCheck,
    boards: postState.snapshot.boards.length,
    relations: postState.snapshot.relations.length,
    pageErrors,
    consoleErrors,
    screenshots: [
      "01-restored-canvas.png",
      "02-restored-subboard.png",
      "03-restored-console.png",
      "04-restored-timeline.png",
    ].map((f) => resolve(shotDir, f).replaceAll("\\", "/")),
  }, null, 2));
} finally {
  await srcBrowser.close().catch(() => {});
  await restoredBrowser?.close().catch(() => {});
  await stopIsolatedObsidian(restoredPid);
  await rm(tamperDir, { recursive: true, force: true }).catch(() => {});
}
