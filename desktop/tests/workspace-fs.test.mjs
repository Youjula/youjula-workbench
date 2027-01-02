import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const desktopRoot = resolve(here, "..");
const pluginRoot = resolve(desktopRoot, "../extensions/obsidian-youjula-workbench");
const requireFromPlugin = createRequire(resolve(pluginRoot, "package.json"));
const { build } = requireFromPlugin("esbuild");

let bundleTempDir;
let VaultStore;
let ensureStarterBoard;
let DesktopStateStore;
let WorkspaceSandbox;
let detectWorkspaceConfig;
let normalizeSafeRelPath;

before(async () => {
  bundleTempDir = await mkdtemp(resolve(tmpdir(), "yj-dt-bundle-"));
  const entryPath = resolve(bundleTempDir, "entry.ts");
  const outPath = resolve(bundleTempDir, "bundle.mjs");
  await writeFile(
    entryPath,
    [
      `export { VaultStore, ensureStarterBoard } from ${JSON.stringify(resolve(pluginRoot, "src/modules/vault/index.ts"))};`,
      `export { DesktopStateStore } from ${JSON.stringify(resolve(desktopRoot, "tests/helpers/desktop-state.ts"))};`,
      `export { WorkspaceSandbox, detectWorkspaceConfig, normalizeSafeRelPath } from ${JSON.stringify(resolve(desktopRoot, "tests/helpers/workspace-sandbox.ts"))};`,
    ].join("\n"),
    "utf8",
  );
  await build({
    entryPoints: [entryPath],
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    outfile: outPath,
  });
  const mod = await import(pathToFileURL(outPath).href);
  ({
    VaultStore,
    ensureStarterBoard,
    DesktopStateStore,
    WorkspaceSandbox,
    detectWorkspaceConfig,
    normalizeSafeRelPath,
  } = mod);
});

after(async () => {
  if (bundleTempDir) {
    await rm(bundleTempDir, { recursive: true, force: true });
  }
});

test("normalizeSafeRelPath blocks traversal, drive letters, and reserved device names", () => {
  assert.equal(normalizeSafeRelPath("Youjula Workbench/画板/笔记.md"), "Youjula Workbench/画板/笔记.md");
  assert.equal(normalizeSafeRelPath("", true), "");
  assert.throws(() => normalizeSafeRelPath("../secret.txt"));
  assert.throws(() => normalizeSafeRelPath("a/../../secret.txt"));
  assert.throws(() => normalizeSafeRelPath("C:/Windows/System32"));
  assert.throws(() => normalizeSafeRelPath("Youjula Workbench/CON.md"));
  assert.throws(() => normalizeSafeRelPath("Youjula Workbench/trailing. "));
});

test("WorkspaceSandbox auto-detects .youjula vs existing .obsidian Vault and recovers trashed files", async () => {
  const base = await mkdtemp(resolve(tmpdir(), "yj-dt-test-"));
  try {
    const freshDir = resolve(base, "standalone-space");
    const sb1 = await WorkspaceSandbox.open(freshDir);
    assert.equal(sb1.configDir, ".youjula");
    assert.equal(sb1.kind, "youjula");

    await sb1.writeText("Youjula Workbench/画板/测试笔记.md", "# 独立版笔记\n\n无需安装 Obsidian。");
    assert.equal(
      await sb1.readText("Youjula Workbench/画板/测试笔记.md"),
      "# 独立版笔记\n\n无需安装 Obsidian。",
    );

    await sb1.trash("Youjula Workbench/画板/测试笔记.md");
    assert.equal(await sb1.exists("Youjula Workbench/画板/测试笔记.md"), false);
    assert.equal(await sb1.exists(".trash/测试笔记.md"), true);

    const obsidianVaultDir = resolve(base, "existing-obsidian-vault");
    await mkdir(resolve(obsidianVaultDir, ".obsidian/plugins/youjula-workbench"), { recursive: true });
    await writeFile(
      resolve(obsidianVaultDir, ".obsidian/plugins/youjula-workbench/state.json"),
      "{}",
      "utf8",
    );
    assert.deepEqual(detectWorkspaceConfig(obsidianVaultDir), {
      configDir: ".obsidian",
      kind: "obsidian",
    });
    const sb2 = await WorkspaceSandbox.open(obsidianVaultDir);
    assert.equal(sb2.configDir, ".obsidian");
    assert.equal(sb2.kind, "obsidian");
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test("VaultStore persists boards, cards, Markdown notes, and attachments across restart on WorkspaceSandbox", async () => {
  const base = await mkdtemp(resolve(tmpdir(), "yj-dt-store-"));
  try {
    const wsDir = resolve(base, "my-workspace");
    const makePort = (sb) => ({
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
    });

    const sbFirst = await WorkspaceSandbox.open(wsDir);
    const storeFirst = new VaultStore(makePort(sbFirst), {
      statePath: ".youjula/plugins/youjula-workbench/state.json",
    });
    await storeFirst.reload();
    await ensureStarterBoard(storeFirst);
    const boardId = storeFirst.snapshot().boards[0].id;

    const pngHeader = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
      0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
      0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89,
    ]);
    const att = await storeFirst.putAttachment(pngHeader, "diagram.png");

    const sourceId = crypto.randomUUID();
    const placementId = crypto.randomUUID();
    const res = await storeFirst.execute({
      commandId: crypto.randomUUID(),
      generation: 1,
      expected: { [`board:${boardId}`]: storeFirst.snapshot().boards[0].revision },
      action: {
        type: "cards.create",
        boardId,
        items: [
          {
            id: sourceId,
            kind: "note",
            title: "独立版持久化验证",
            text: "重启后这段文字和附件都必须完好保留。",
            placement: { id: placementId, sourceId, boardId, x: 120, y: 160, w: 340, h: 220 },
          },
        ],
      },
    });
    assert.equal(res.status, "committed");
    await storeFirst.flushPendingSave();

    const noteRel = storeFirst.getSourceNotePath(sourceId);
    assert.ok(noteRel);
    const rawMd = await readFile(resolve(wsDir, noteRel), "utf8");
    assert.match(rawMd, /重启后这段文字和附件都必须完好保留/);

    const sbSecond = await WorkspaceSandbox.open(wsDir);
    const storeSecond = new VaultStore(makePort(sbSecond), {
      statePath: ".youjula/plugins/youjula-workbench/state.json",
    });
    await storeSecond.reload();
    const snap = storeSecond.snapshot();
    assert.equal(snap.boards.length, 1);
    assert.equal(snap.sources.length, 1);
    assert.equal(snap.versions[0].title, "独立版持久化验证");
    assert.equal(snap.versions[0].text, "重启后这段文字和附件都必须完好保留。");
    assert.equal(storeSecond.listAttachments().some((a) => a.id === att.id), true);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test("DesktopStateStore persists recent workspaces, theme, and encrypted secrets", async () => {
  const base = await mkdtemp(resolve(tmpdir(), "yj-dt-cfg-"));
  try {
    const wsA = resolve(base, "ws-a");
    await mkdir(wsA, { recursive: true });
    const mockSafeStorage = {
      isEncryptionAvailable: () => true,
      encryptString: (plain) => Buffer.from(`enc:${plain}`, "utf8"),
      decryptString: (buf) => buf.toString("utf8").replace(/^enc:/, ""),
    };

    const st1 = new DesktopStateStore(base, mockSafeStorage);
    await st1.setUiTheme("dark");
    await st1.recordOpenedWorkspace(wsA);
    await st1.setSecret("youjula-openai-deepseek", "sk-test-secret-123");

    const diskSecretRaw = await readFile(resolve(base, "desktop-secrets.json"), "utf8");
    assert.equal(diskSecretRaw.includes("sk-test-secret-123"), false);

    const st2 = new DesktopStateStore(base, mockSafeStorage);
    await st2.ensureLoaded();
    assert.equal(st2.getUiTheme(), "dark");
    assert.equal(st2.getActiveWorkspacePath(), wsA);
    assert.equal(st2.listRecentDescriptors().length, 1);
    assert.equal(st2.getDecryptedSecrets()["youjula-openai-deepseek"], "sk-test-secret-123");
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});
