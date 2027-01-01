import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  createSafeNodeVaultPort,
  loadVaultBackupModule,
} from "../scripts/lib/node-vault-port.mjs";
import { assertSafeVaultPaths } from "../scripts/lib/protected-vaults.mjs";
import { assertSafeIsolatedPaths } from "../scripts/lib/isolated-vault-setup.mjs";
import { runVaultBackupCli } from "../scripts/vault-backup.mjs";
import { seedLegacyBoard } from "./lib/legacy-board.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");

let tempDir;
let mod;

const PNG_1X1_BYTES = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

function sha256Of(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

function makeFakeAttachmentId(label) {
  return createHash("sha256").update(label).digest("hex");
}

async function listAllFilesRel(baseDir, sub = "") {
  const cur = sub ? join(baseDir, sub) : baseDir;
  const entries = await readdir(cur, { withFileTypes: true });
  const out = [];
  for (const ent of entries) {
    const rel = sub ? `${sub}/${ent.name}` : ent.name;
    if (ent.isDirectory()) {
      out.push(...(await listAllFilesRel(baseDir, rel)));
    } else if (ent.isFile()) {
      out.push(rel.replaceAll("\\", "/"));
    }
  }
  return out.sort();
}

before(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "yj-backup-restore-test-"));
  mod = await loadVaultBackupModule(root);
});

after(async () => {
  if (tempDir) {
    await rm(tempDir, { recursive: true, force: true });
  }
});

async function seedRichVault(vaultDir) {
  const port = await createSafeNodeVaultPort(vaultDir, { createIfMissing: true });
  const store = new mod.VaultStore(port, {
    statePath: ".obsidian/plugins/youjula-workbench/state.json",
    notesRootDir: "Youjula Workbench/画板",
    attachmentsDir: "Youjula Workbench/attachments",
  });
  await seedLegacyBoard(store);

  const snap = store.snapshot();
  const rootBoard = snap.boards[0];
  assert.ok(rootBoard, "Expected starter board");

  const attBytes = new Uint8Array(PNG_1X1_BYTES);
  const attMeta = await store.putAttachment(attBytes, "cover.png");
  const subCoverMeta = await store.putAttachment(
    new Uint8Array(Buffer.concat([PNG_1X1_BYTES, Buffer.from("subboard")])),
    "sub-cover.png",
  );

  const execOrThrow = async (cmd) => {
    const r = await store.execute(cmd);
    assert.equal(r.status, "committed", `Command ${cmd.commandId} rejected: ${r.error}`);
    return r;
  };

  // Create note cards
  await execOrThrow({
    commandId: "cmd-create-notes",
    generation: 1,
    expected: { [`board:${rootBoard.id}`]: rootBoard.revision },
    action: {
      type: "cards.create",
      boardId: rootBoard.id,
      items: [
        {
          id: "src-keep-note",
          kind: "note",
          title: "常规画板笔记",
          text: "保留的笔记正文",
          placement: {
            id: "pl-keep-note",
            boardId: rootBoard.id,
            sourceId: "src-keep-note",
            x: 100,
            y: 100,
            w: 320,
            h: 220,
          },
        },
        {
          id: "src-move-note",
          kind: "note",
          title: "将被移出到外部目录的笔记",
          text: "外部追踪目录正文",
          placement: {
            id: "pl-move-note",
            boardId: rootBoard.id,
            sourceId: "src-move-note",
            x: 460,
            y: 100,
            w: 320,
            h: 220,
          },
        },
        {
          id: "src-trash-note",
          kind: "note",
          title: "将被删进回收站的笔记",
          text: "回收站内容",
          placement: {
            id: "pl-trash-note",
            boardId: rootBoard.id,
            sourceId: "src-trash-note",
            x: 100,
            y: 380,
            w: 280,
            h: 180,
          },
        },
      ],
    },
  });

  // Create image card via source.create + layout.patch
  let afterNotes = store.snapshot();
  let bRev = afterNotes.boards.find((b) => b.id === rootBoard.id).revision;
  await execOrThrow({
    commandId: "cmd-create-img-src",
    generation: 1,
    expected: {},
    action: {
      type: "source.create",
      id: "src-local-img",
      kind: "image",
      title: "本地图片卡",
      text: "",
      attachmentId: attMeta.id,
    },
  });
  await execOrThrow({
    commandId: "cmd-place-img",
    generation: 1,
    expected: {
      [`board:${rootBoard.id}`]: bRev,
      "source:src-local-img": 1,
    },
    action: {
      type: "layout.patch",
      boardId: rootBoard.id,
      placements: [
        {
          id: "pl-local-img",
          boardId: rootBoard.id,
          sourceId: "src-local-img",
          x: 460,
          y: 380,
          w: 280,
          h: 200,
        },
      ],
      relations: [
        {
          id: "rel-note-img",
          boardId: rootBoard.id,
          from: "pl-keep-note",
          to: "pl-local-img",
          fromPort: "right",
          toPort: "left",
        },
      ],
    },
  });

  // External move into 03-资源/
  const oldRel = store.getSourceNotePath("src-move-note");
  await mkdir(join(vaultDir, "03-资源"), { recursive: true });
  await port.rename(oldRel, "03-资源/外移资料笔记.md");
  await store.handleExternalRename(oldRel, "03-资源/外移资料笔记.md");

  // Delete one card into trash (populates 回收站/ + trashedPlacements)
  afterNotes = store.snapshot();
  bRev = afterNotes.boards.find((b) => b.id === rootBoard.id).revision;
  await execOrThrow({
    commandId: "cmd-trash-one",
    generation: 1,
    expected: { [`board:${rootBoard.id}`]: bRev },
    action: {
      type: "layout.patch",
      boardId: rootBoard.id,
      removePlacements: ["pl-trash-note"],
      trashReason: "delete",
    },
  });

  // Create Sub-Board with cover attachment and a child note
  afterNotes = store.snapshot();
  bRev = afterNotes.boards.find((b) => b.id === rootBoard.id).revision;
  const subBoardId = "board-sub-stage5";
  await execOrThrow({
    commandId: "cmd-create-subboard",
    generation: 1,
    expected: { [`board:${rootBoard.id}`]: bRev },
    action: {
      type: "subboard.create",
      boardId: rootBoard.id,
      subBoard: {
        id: subBoardId,
        title: "演练子画板",
        coverAttachmentId: subCoverMeta.id,
      },
      placement: {
        id: "pl-sub-stage5",
        boardId: rootBoard.id,
        sourceId: "",
        subBoardId,
        x: 820,
        y: 120,
        w: 280,
        h: 160,
      },
    },
  });
  afterNotes = store.snapshot();
  const subBoard = afterNotes.boards.find((b) => b.id === subBoardId);
  await execOrThrow({
    commandId: "cmd-subboard-card",
    generation: 1,
    expected: { [`board:${subBoard.id}`]: subBoard.revision },
    action: {
      type: "cards.create",
      boardId: subBoard.id,
      items: [
        {
          id: "src-sub-card",
          kind: "note",
          title: "子画板内部卡片",
          text: "子板内容",
          placement: {
            id: "pl-sub-card",
            boardId: subBoard.id,
            sourceId: "src-sub-card",
            x: 60,
            y: 60,
            w: 300,
            h: 180,
          },
        },
      ],
    },
  });

  // External live-frame file + pending placeholder live-frame
  await mkdir(join(vaultDir, "Projects"), { recursive: true });
  await writeFile(join(vaultDir, "Projects/external-live.md"), "# 外部实时文件\n\n同步验证。\n", "utf8");
  await execOrThrow({
    commandId: "cmd-lf-src-1",
    generation: 1,
    expected: {},
    action: {
      type: "source.create",
      id: "src-live-ext",
      kind: "live-frame",
      title: "external-live.md",
      text: JSON.stringify({ schemaVersion: 1, path: "Projects/external-live.md", format: "md" }),
    },
  });
  await execOrThrow({
    commandId: "cmd-lf-src-2",
    generation: 1,
    expected: {},
    action: {
      type: "source.create",
      id: "src-live-pending",
      kind: "live-frame",
      title: "not-created-yet.svg",
      text: JSON.stringify({
        schemaVersion: 1,
        path: "Projects/not-created-yet.svg",
        format: "svg",
        placeholder: true,
      }),
    },
  });
  afterNotes = store.snapshot();
  bRev = afterNotes.boards.find((b) => b.id === rootBoard.id).revision;
  await execOrThrow({
    commandId: "cmd-lf-place",
    generation: 1,
    expected: {
      [`board:${rootBoard.id}`]: bRev,
      "source:src-live-ext": 1,
      "source:src-live-pending": 1,
    },
    action: {
      type: "layout.patch",
      boardId: rootBoard.id,
      placements: [
        {
          id: "pl-live-ext",
          boardId: rootBoard.id,
          sourceId: "src-live-ext",
          x: 820,
          y: 360,
          w: 360,
          h: 240,
        },
        {
          id: "pl-live-pending",
          boardId: rootBoard.id,
          sourceId: "src-live-pending",
          x: 820,
          y: 620,
          w: 320,
          h: 180,
        },
      ],
    },
  });

  // Set custom view-state.json viewport
  afterNotes = store.snapshot();
  const existingView = afterNotes.views.find((v) => v.boardId === rootBoard.id);
  const viewId = existingView?.id ?? `dev-1_${rootBoard.id}`;
  const viewRev = existingView?.revision ?? 0;
  await execOrThrow({
    commandId: "cmd-set-view",
    generation: 1,
    expected: { [`view:${viewId}`]: viewRev },
    action: {
      type: "view.set",
      view: {
        id: viewId,
        boardId: rootBoard.id,
        revision: viewRev,
        x: -345.5,
        y: 210.25,
        zoom: 0.78,
        panel: existingView?.panel ?? {
          mode: "right",
          collapsed: false,
          x: 40,
          y: 40,
          w: 360,
          h: 480,
          ghost: false,
        },
      },
    },
  });
  await store.flushPendingSave();

  // Seed daily note, Agent产出, discussions (+ corrupt.bak), and sensitive data.json
  await mkdir(join(vaultDir, "Youjula Workbench/日常/2026-12"), { recursive: true });
  await writeFile(
    join(vaultDir, "Youjula Workbench/日常/2026-12/2026-12-07 0930 测试闪念.md"),
    "---\ntitle: 测试闪念\n---\n\n日常时间轴条目\n",
    "utf8",
  );
  await mkdir(join(vaultDir, "Youjula Workbench/Agent产出"), { recursive: true });
  await writeFile(
    join(vaultDir, "Youjula Workbench/Agent产出/agent-diagram.svg"),
    "<svg xmlns='http://www.w3.org/2000/svg' width='10' height='10'/>",
    "utf8",
  );
  const discDir = join(vaultDir, ".obsidian/plugins/youjula-workbench/discussions");
  await mkdir(discDir, { recursive: true });
  await writeFile(
    join(discDir, `${rootBoard.id}.json`),
    JSON.stringify({
      schemaVersion: 2,
      boardId: rootBoard.id,
      activeThreadId: "t-1",
      threads: [{ id: "t-1", title: "测试对话", stagedPlacementIds: [], messages: [{ id: "m-1", role: "user", text: "你好", createdAt: "2026-12-07T00:00:00Z" }], createdAt: "2026-12-07T00:00:00Z", updatedAt: "2026-12-07T00:00:00Z" }],
      updatedAt: "2026-12-07T00:00:00Z",
    }),
    "utf8",
  );
  await writeFile(join(discDir, `${rootBoard.id}.json.corrupt.bak`), "{broken", "utf8");

  await writeFile(
    join(vaultDir, ".obsidian/plugins/youjula-workbench/data.json"),
    JSON.stringify(
      {
        notesRootDir: "Youjula Workbench/画板",
        attachmentsDir: "Youjula Workbench/attachments",
        dailyNotesDir: "Youjula Workbench/日常",
        accentHue: 210,
        ai: {
          provider: "hermes-gateway",
          hermesGatewayUrl: "https://user:pass@gw.example.com/v1/chat/completions?token=secretQuery#frag",
          hermesGatewayToken: "sk-proj-SECRET_GATEWAY_TOKEN_123456",
          hermesGatewayModel: "hermes-agent",
          hermesCliPath: "C:\\Users\\Alice\\bin\\hermes.exe",
          openaiBaseUrl: "http://[invalid-url",
          openaiApiKey: "sk-OPENAI_SECRET_KEY_123456",
          geminiApiKey: "AIzaGEMINI_SECRET_KEY_987654",
          openaiModel: "deepseek-chat",
          customNested: { authHeader: "Bearer should-redact" },
        },
      },
      null,
      2,
    ),
    "utf8",
  );

  return { rootBoardId: rootBoard.id, subBoardId: subBoard.id };
}

test("full export -> verify -> clean restore preserves all managed/external/plugin data and redacts secrets", async () => {
  const srcVault = join(tempDir, "rich-src");
  const backupDir = join(tempDir, "rich-backup");
  const dstVault = join(tempDir, "rich-dst");
  const { rootBoardId, subBoardId } = await seedRichVault(srcVault);

  // Seed unrelated files in dstVault that MUST remain untouched
  await mkdir(join(dstVault, "个人笔记"), { recursive: true });
  await mkdir(join(dstVault, ".obsidian/plugins/other-plugin"), { recursive: true });
  await writeFile(join(dstVault, "用户原有日记.md"), "# 我的原有日记\n绝不可覆盖或删除。\n", "utf8");
  await writeFile(join(dstVault, ".obsidian/app.json"), '{"promptDelete":true}\n', "utf8");
  await writeFile(join(dstVault, ".obsidian/plugins/other-plugin/data.json"), '{"otherSecret":"keep-me"}\n', "utf8");

  const srcPort = await createSafeNodeVaultPort(srcVault);
  const backupPort = await createSafeNodeVaultPort(backupDir, { createIfMissing: true });
  const exportRes = await mod.exportWorkbenchBackup(srcPort, backupPort, {
    pluginVersion: "1.0.0",
  });

  assert.ok(exportRes.fileCount >= 10, `Expected >=10 backed up files, got ${exportRes.fileCount}`);
  assert.ok(exportRes.redactedFields.includes("ai.hermesGatewayToken"));
  assert.ok(exportRes.redactedFields.includes("ai.openaiApiKey"));
  assert.ok(exportRes.redactedFields.includes("ai.geminiApiKey"));
  assert.ok(exportRes.redactedFields.includes("ai.hermesCliPath"));
  assert.ok(exportRes.redactedFields.includes("ai.hermesGatewayUrl"));
  assert.ok(exportRes.redactedFields.includes("ai.openaiBaseUrl"));
  assert.ok(exportRes.redactedFields.includes("ai.customNested.authHeader"));

  const backedPaths = new Set(exportRes.manifest.entries.map((e) => e.path));
  assert.equal(backedPaths.has("03-资源/外移资料笔记.md"), true);
  assert.equal(backedPaths.has("Projects/external-live.md"), true);
  assert.equal(backedPaths.has("Projects/not-created-yet.svg"), false);
  assert.equal(backedPaths.has(".obsidian/plugins/youjula-workbench/view-state.json"), true);
  assert.equal(backedPaths.has(`.obsidian/plugins/youjula-workbench/discussions/${rootBoardId}.json`), true);
  assert.equal(backedPaths.has(`.obsidian/plugins/youjula-workbench/discussions/${rootBoardId}.json.corrupt.bak`), false);

  const sanitizedDataRaw = await readFile(
    join(backupDir, "files/.obsidian/plugins/youjula-workbench/data.json"),
    "utf8",
  );
  const sanitizedData = JSON.parse(sanitizedDataRaw);
  assert.equal(sanitizedData.accentHue, 210);
  assert.equal(sanitizedData.ai.hermesGatewayToken, "");
  assert.equal(sanitizedData.ai.openaiApiKey, "");
  assert.equal(sanitizedData.ai.geminiApiKey, "");
  assert.equal(sanitizedData.ai.hermesCliPath, "hermes");
  assert.equal(sanitizedData.ai.hermesGatewayUrl, "https://gw.example.com/v1/chat/completions");
  assert.equal(sanitizedData.ai.openaiBaseUrl, "");
  assert.equal(sanitizedData.ai.customNested.authHeader, "");
  assert.equal(Object.hasOwn(sanitizedData, "redactedFields"), false);

  const verifyRes = await mod.verifyWorkbenchBackup(backupPort);
  assert.equal(verifyRes.verifiedFiles, exportRes.fileCount);
  assert.ok(verifyRes.attachmentCount >= 2);

  const dstPort = await createSafeNodeVaultPort(dstVault);
  const restoreRes = await mod.restoreWorkbenchBackup(backupPort, dstPort);
  assert.equal(restoreRes.writtenFiles.length, exportRes.fileCount);

  // Verify unrelated files in dstVault untouched
  assert.equal(await readFile(join(dstVault, "用户原有日记.md"), "utf8"), "# 我的原有日记\n绝不可覆盖或删除。\n");
  assert.equal(await readFile(join(dstVault, ".obsidian/app.json"), "utf8"), '{"promptDelete":true}\n');
  assert.equal(await readFile(join(dstVault, ".obsidian/plugins/other-plugin/data.json"), "utf8"), '{"otherSecret":"keep-me"}\n');

  // Re-open with a fresh VaultStore and verify state, view-state, subboard & trash preserved
  const reloadedStore = new mod.VaultStore(dstPort, {
    statePath: ".obsidian/plugins/youjula-workbench/state.json",
    notesRootDir: "Youjula Workbench/画板",
    attachmentsDir: "Youjula Workbench/attachments",
  });
  await reloadedStore.ensureLoaded();
  const snap2 = reloadedStore.snapshot();
  assert.equal(snap2.boards.some((b) => b.id === rootBoardId), true);
  assert.equal(snap2.boards.some((b) => b.id === subBoardId), true);
  assert.equal(snap2.relations.some((r) => r.id === "rel-note-img"), true);
  const restoredView = snap2.views.find((v) => v.boardId === rootBoardId);
  assert.equal(restoredView.x, -345.5);
  assert.equal(restoredView.y, 210.25);
  assert.equal(restoredView.zoom, 0.78);
  const restoredTrash = await reloadedStore.listTrash();
  assert.equal(restoredTrash.length, 1);
});

test("1-byte tampering, missing attachment, or dangling board/version attachment ref fails verification before restore", async () => {
  const srcVault = join(tempDir, "tamper-src");
  const backupDir = join(tempDir, "tamper-backup");
  const dstVault = join(tempDir, "tamper-dst");
  await seedRichVault(srcVault);

  const srcPort = await createSafeNodeVaultPort(srcVault);
  const backupPort = await createSafeNodeVaultPort(backupDir, { createIfMissing: true });
  const res = await mod.exportWorkbenchBackup(srcPort, backupPort);
  const noteEntry = res.manifest.entries.find((e) => e.path.endsWith(".md") && e.category === "managed");
  assert.ok(noteEntry);

  const tamperedPath = join(backupDir, "files", noteEntry.path);
  const origBytes = await readFile(tamperedPath);
  const badBytes = Buffer.from(origBytes);
  badBytes[0] = badBytes[0] ^ 0xff;
  await writeFile(tamperedPath, badBytes);

  const dstPort = await createSafeNodeVaultPort(dstVault, { createIfMissing: true });
  await assert.rejects(() => mod.verifyWorkbenchBackup(backupPort), /SHA-256/);
  await assert.rejects(() => mod.restoreWorkbenchBackup(backupPort, dstPort), /SHA-256/);
  assert.deepEqual(await listAllFilesRel(dstVault), [], "Tampered restore must write zero files");

  // Fix tamper and test dangling board coverAttachmentId check
  await writeFile(tamperedPath, origBytes);
  const stateFile = join(backupDir, "files/.obsidian/plugins/youjula-workbench/state.json");
  const stateObj = JSON.parse(await readFile(stateFile, "utf8"));
  const missingId = makeFakeAttachmentId("missing-board-cover");
  stateObj.snapshot.boards[0].coverAttachmentId = missingId;
  const newStateBuf = Buffer.from(JSON.stringify(stateObj), "utf8");
  await writeFile(stateFile, newStateBuf);
  const manifestFile = join(backupDir, "backup-manifest.json");
  const manifestObj = JSON.parse(await readFile(manifestFile, "utf8"));
  const stateManifestEntry = manifestObj.entries.find((e) => e.path.endsWith("/state.json"));
  manifestObj.stats.totalBytes += newStateBuf.byteLength - stateManifestEntry.size;
  stateManifestEntry.size = newStateBuf.byteLength;
  stateManifestEntry.sha256 = sha256Of(newStateBuf);
  await writeFile(manifestFile, JSON.stringify(manifestObj, null, 2));

  await assert.rejects(() => mod.verifyWorkbenchBackup(backupPort), /未登记的附件 ID/);
});

test("backups use the host config directory and continue to protect legacy config data", async () => {
  const source = await createSafeNodeVaultPort(join(tempDir, "host-config"), { createIfMissing: true });
  const backup = await createSafeNodeVaultPort(join(tempDir, "host-config-backup"), { createIfMissing: true });
  const configDir = "meta/.custom";
  const pluginId = "youjula-workbench";
  const statePath = `${configDir}/plugins/${pluginId}/state.json`;
  await source.writeText(statePath, JSON.stringify({
    schemaVersion: 1,
    workspaceId: "ws-config",
    snapshot: { boards: [], sources: [], versions: [], placements: [], relations: [], views: [] },
    ledger: {},
    attachments: {},
    sourceNotePaths: {},
  }));
  await source.writeText(`.obsidian/plugins/${pluginId}/state.json`, "not a valid snapshot");
  const port = { ...source, configDir };
  const { manifest } = await mod.exportWorkbenchBackup(port, backup);
  assert.equal(manifest.configDir, configDir);
  assert.deepEqual(manifest.entries.map(entry => entry.path), [statePath]);
  for (const path of [".obsidian/app.json", "meta/.custom/app.json"]) {
    assert.throws(() => mod.assertSafeVaultRelPath(path, { configDir, pluginId, allowPluginData: true }));
  }
  await assert.rejects(mod.exportWorkbenchBackup({ ...port, configDir: "../unsafe" }, backup));
  await assert.rejects(mod.exportWorkbenchBackup(port, backup, { configDir: "../unsafe" }));
});

test("path security, Windows reserved names, nested custom roots deduplication, and corrupt data.json guard", async () => {
  assert.throws(() => mod.assertSafeVaultRelPath("../escape.md", { configDir: ".obsidian", pluginId: "youjula-workbench", allowPluginData: true }));
  assert.throws(() => mod.assertSafeVaultRelPath("C:/Windows/win.ini", { configDir: ".obsidian", pluginId: "youjula-workbench", allowPluginData: true }));
  assert.throws(() => mod.assertSafeVaultRelPath("Youjula Workbench/CON.md", { configDir: ".obsidian", pluginId: "youjula-workbench", allowPluginData: true }));
  assert.throws(() => mod.assertSafeVaultRelPath("Youjula Workbench/trailing.", { configDir: ".obsidian", pluginId: "youjula-workbench", allowPluginData: true }));
  assert.throws(() => mod.assertSafeVaultRelPath(".obsidian/app.json", { configDir: ".obsidian", pluginId: "youjula-workbench", allowPluginData: true }));
  assert.throws(() => mod.resolveWorkbenchBackupRoots({ notesRootDir: ".obsidian/evil" }));
  assert.throws(() => mod.sanitizeDataJsonForBackup("{corrupt-json"));

  // Nested custom roots (trash inside notesRootDir) + missing optional files + legacy state.json
  const nestedVault = join(tempDir, "nested-src");
  const nestedBackup = join(tempDir, "nested-backup");
  const port = await createSafeNodeVaultPort(nestedVault, { createIfMissing: true });
  await port.writeText(
    "Youjula Workbench/state.json",
    JSON.stringify({
      schemaVersion: 1,
      workspaceId: "ws-legacy",
      snapshot: { boards: [], sources: [], versions: [], placements: [], relations: [], views: [] },
      ledger: {},
      attachments: {},
      sourceNotePaths: {},
    }),
  );
  await port.writeText("画板/回收站/old-note.md", "# nested trash\n");
  await port.writeText(".obsidian/plugins/youjula-workbench/data.json", JSON.stringify({ notesRootDir: "画板" }));

  const backupPort = await createSafeNodeVaultPort(nestedBackup, { createIfMissing: true });
  const exportRes = await mod.exportWorkbenchBackup(port, backupPort);
  const paths = exportRes.manifest.entries.map((e) => e.path);
  assert.equal(paths.filter((p) => p.toLowerCase() === "画板/回收站/old-note.md".toLowerCase()).length, 1);
  assert.equal(paths.includes(".obsidian/plugins/youjula-workbench/state.json"), true);
  assert.equal(paths.includes("Youjula Workbench/state.json"), false);
});

test("restore protects existing managed conflicts, external tracked/live files, and rolls back created files on mid-write failure", async () => {
  const srcVault = join(tempDir, "conflict-src");
  const backupDir = join(tempDir, "conflict-backup");
  const dstVault = join(tempDir, "conflict-dst");
  await seedRichVault(srcVault);

  const srcPort = await createSafeNodeVaultPort(srcVault);
  const backupPort = await createSafeNodeVaultPort(backupDir, { createIfMissing: true });
  await mod.exportWorkbenchBackup(srcPort, backupPort);

  // Conflict on managed file refuses restore before writing anything
  await mkdir(join(dstVault, ".obsidian/plugins/youjula-workbench"), { recursive: true });
  await writeFile(join(dstVault, ".obsidian/plugins/youjula-workbench/state.json"), '{"other":true}', "utf8");
  await mkdir(join(dstVault, "03-资源"), { recursive: true });
  await writeFile(join(dstVault, "03-资源/外移资料笔记.md"), "# 目标库已有外部笔记\n保留\n", "utf8");
  const dstPort = await createSafeNodeVaultPort(dstVault);

  await assert.rejects(() => mod.restoreWorkbenchBackup(backupPort, dstPort), /已冲突的受管文件/);

  // With overwriteManaged: true, managed overwrites while external tracked-note stays protected
  const res = await mod.restoreWorkbenchBackup(backupPort, dstPort, { overwriteManaged: true });
  assert.equal(res.skippedProtectedExternal.includes("03-资源/外移资料笔记.md"), true);
  assert.equal(await readFile(join(dstVault, "03-资源/外移资料笔记.md"), "utf8"), "# 目标库已有外部笔记\n保留\n");

  // Simulated mid-write failure rolls back ONLY newly created files
  const failDst = join(tempDir, "fail-dst");
  const realFailPort = await createSafeNodeVaultPort(failDst, { createIfMissing: true });
  await realFailPort.writeText("preexisting.md", "keep");
  let writeCount = 0;
  const flakyPort = {
    ...realFailPort,
    async writeBinary(rel, data) {
      writeCount++;
      if (writeCount === 3) {
        throw Error("Simulated disk write failure");
      }
      return realFailPort.writeBinary(rel, data);
    },
  };
  await assert.rejects(() => mod.restoreWorkbenchBackup(backupPort, flakyPort), /Simulated disk write failure/);
  const remaining = await listAllFilesRel(failDst);
  assert.deepEqual(remaining, ["preexisting.md"]);

  // Simulated mid-write failure under overwriteManaged: true restores overwritten managed files byte-for-byte
  const owFailDst = join(tempDir, "ow-fail-dst");
  const realOwPort = await createSafeNodeVaultPort(owFailDst, { createIfMissing: true });
  const preExistingManaged = "Youjula Workbench/画板/示例工作台 · 链接卡与画布/常规画板笔记.md";
  const preExistingBytes = '{"schemaVersion":0,"previous":true}';
  await realOwPort.writeText(".obsidian/plugins/youjula-workbench/data.json", '{"accentHue":99}');
  await realOwPort.writeText(preExistingManaged, "# 原先目标库里的受管笔记内容\n");
  await realOwPort.writeText(".obsidian/plugins/youjula-workbench/state.json", preExistingBytes);
  let owWrites = 0;
  const flakyOwPort = {
    ...realOwPort,
    async writeBinary(rel, data) {
      owWrites++;
      // Fail right when committing final state.json after earlier managed/data overwrites
      if (rel.endsWith("/state.json")) {
        throw Error("Simulated late state commit failure");
      }
      return realOwPort.writeBinary(rel, data);
    },
  };
  await assert.rejects(
    () => mod.restoreWorkbenchBackup(backupPort, flakyOwPort, { overwriteManaged: true }),
    /Simulated late state commit failure/,
  );
  assert.ok(owWrites >= 3);
  assert.equal(await realOwPort.readText(".obsidian/plugins/youjula-workbench/data.json"), '{"accentHue":99}');
  assert.equal(await realOwPort.readText(preExistingManaged), "# 原先目标库里的受管笔记内容\n");
  assert.equal(await realOwPort.readText(".obsidian/plugins/youjula-workbench/state.json"), preExistingBytes);
});

test("missing external live-frame source does not block export, author stays unredacted, nested configDir allowed, and CLI rejects typos", async () => {
  const srcVault = join(tempDir, "missing-lf-src");
  const outDir = join(tempDir, "missing-lf-out");
  await seedRichVault(srcVault);

  // Delete external non-placeholder live-frame file as a user might in Vault
  await rm(join(srcVault, "Projects/external-live.md"), { force: true });

  const srcPort = await createSafeNodeVaultPort(srcVault);
  const outPort = await createSafeNodeVaultPort(outDir, { createIfMissing: true });
  const exportRes = await mod.exportWorkbenchBackup(srcPort, outPort);
  assert.equal(exportRes.missingExternalFiles.includes("Projects/external-live.md"), true);

  // author key must not be caught by auth regex
  const san = mod.sanitizeDataJsonForBackup(JSON.stringify({ author: "Youjula", ai: { hermesGatewayToken: "sk-123" } }));
  assert.equal(JSON.parse(san.sanitizedText).author, "Youjula");
  assert.deepEqual(san.redactedFields, ["ai.hermesGatewayToken"]);

  // Nested configDir does not block sibling non-hidden folders under same top segment
  assert.equal(
    mod.assertSafeVaultRelPath("meta/notes/a.md", {
      configDir: "meta/.obsidian",
      pluginId: "youjula-workbench",
      allowPluginData: true,
    }),
    "meta/notes/a.md",
  );

  // CLI rejects misspelled flags
  await assert.rejects(
    () => runVaultBackupCli(["restore", "--in", outDir, "--vault", join(tempDir, "typo-dst"), "--overwrite-manage"]),
    /不支持参数/,
  );
});

test("vault safety combines local and environment guards, rejects unsafe defaults and preserves Canary", async () => {
  const sandbox = join(tempDir, "fixture-plugin");
  const local = join(sandbox, ".local");
  const config = join(local, "protected-vaults.json");
  const personal = join(local, "private", "vault");
  const extra = join(local, "additional");
  const profile = join(local, "runner", "profile");
  const vault = join(local, "runner", "vault");
  const check = (target, extraOptions) => assertSafeVaultPaths([target], { root: sandbox, ...extraOptions });
  const oldVault = process.env.YJ_PROTECTED_VAULT;
  await mkdir(local, { recursive: true });
  try {
    delete process.env.YJ_PROTECTED_VAULT;
    check(vault);
    check(join(tempDir, "fixture-only"));
    assert.throws(() => check(root), /allow-production-vault/);
    assert.throws(() => check(local), /allow-production-vault/);
    assertSafeIsolatedPaths(sandbox, vault, profile);
    for (const denied of [sandbox, local, config, resolve(local, "test-vault/notes"), resolve(local, "host-profile")]) {
      assert.throws(() => assertSafeIsolatedPaths(sandbox, denied, profile), /隔离实机/);
    }
    assert.throws(() => assertSafeIsolatedPaths(sandbox, profile, join(profile, "nested")), /重叠/);

    for (const invalid of ["invalid", "{}", "[null]", '["relative"]']) {
      await writeFile(config, invalid);
      assert.throws(() => check(vault), /protected-vaults/);
    }
    await writeFile(config, JSON.stringify([personal]));
    process.env.YJ_PROTECTED_VAULT = extra;
    for (const target of [personal, dirname(personal), join(personal, "drafts"), extra, join(extra, "sub")]) {
      assert.throws(() => check(target), /正式主库/);
      assert.throws(() => assertSafeIsolatedPaths(sandbox, target, profile), /正式主库/);
    }
    assert.throws(() => check(dirname(extra)), /正式主库/);
    check(join(local, "private", "sibling"));
    check(personal + "-copy");
    check(extra, { allowProduction: true });

    const link = join(local, "alias");
    await mkdir(personal, { recursive: true });
    await symlink(personal, link, process.platform === "win32" ? "junction" : "dir");
    assert.throws(() => check(join(link, "missing")), /符号链接|Junction/);
    assert.throws(() => assertSafeIsolatedPaths(sandbox, join(link, "other"), profile), /符号链接|Junction/);
    assert.throws(() => assertSafeVaultPaths([link, personal], { root: sandbox }), /正式主库/);
  } finally {
    if (oldVault === undefined) delete process.env.YJ_PROTECTED_VAULT;
    else process.env.YJ_PROTECTED_VAULT = oldVault;
  }
});

test("CLI vault-backup export/verify/restore works end-to-end and blocks production vault & symlinks", async () => {
  const srcVault = join(tempDir, "cli-src");
  const outDir = join(tempDir, "cli-backup");
  const dstVault = join(tempDir, "cli-dst");
  await seedRichVault(srcVault);

  const ex = await runVaultBackupCli(["export", "--vault", srcVault, "--out", outDir]);
  assert.equal(ex.command, "export");
  assert.ok(ex.fileCount >= 10);

  const vr = await runVaultBackupCli(["verify", "--in", outDir]);
  assert.equal(vr.command, "verify");
  assert.equal(vr.verifiedFiles, ex.fileCount);

  const rs = await runVaultBackupCli(["restore", "--in", outDir, "--vault", dstVault]);
  assert.equal(rs.command, "restore");
  assert.equal(rs.writtenCount, ex.fileCount);

  const oldVault = process.env.YJ_PROTECTED_VAULT;
  try {
    process.env.YJ_PROTECTED_VAULT = join(tempDir, "guarded", "production");
    const prod = process.env.YJ_PROTECTED_VAULT;
    for (const args of [
      ["export", "--vault", prod, "--out", join(tempDir, "prod-out")],
      ["export", "--vault", srcVault, "--out", join(prod, "sub")],
      ["restore", "--in", outDir, "--vault", prod],
      ["restore", "--in", dirname(prod), "--vault", dstVault],
      ["verify", "--in", prod],
    ]) {
      await assert.rejects(() => runVaultBackupCli(args), /正式主库/);
    }

    process.env.YJ_PROTECTED_VAULT = outDir;
    await assert.rejects(() => runVaultBackupCli(["verify", "--in", outDir]), /正式主库/);
    const verified = await runVaultBackupCli(["verify", "--in", outDir, "--allow-production-vault"]);
    assert.equal(verified.verifiedFiles, ex.fileCount);
  } finally {
    if (oldVault === undefined) delete process.env.YJ_PROTECTED_VAULT;
    else process.env.YJ_PROTECTED_VAULT = oldVault;
  }

  // Symlink / junction guard inside backup port (skip cleanly if Windows lacks symlink privilege)
  const linkTarget = join(tempDir, "outside-secret.txt");
  await writeFile(linkTarget, "secret", "utf8");
  const symVault = join(tempDir, "sym-vault");
  await mkdir(join(symVault, "Youjula Workbench/画板"), { recursive: true });
  let symlinkCreated = false;
  try {
    await symlink(linkTarget, join(symVault, "Youjula Workbench/画板/escape.txt"), "file");
    symlinkCreated = true;
  } catch {}
  if (symlinkCreated) {
    const symPort = await createSafeNodeVaultPort(symVault);
    await assert.rejects(() => symPort.list("Youjula Workbench/画板"), /符号链接|Junction/);
  }
});
