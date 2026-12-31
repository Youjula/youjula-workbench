/**
 * Create or refresh the strictly isolated synthetic Obsidian Vault & profile
 * inside `extensions/obsidian-youjula-workbench/.local/` (never touches user Vaults).
 */
import assert from "node:assert/strict";
import { copyFile, mkdir, rm, stat, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const localDir = resolve(root, ".local");
const vaultDir = resolve(localDir, "test-vault");
const profileDir = resolve(localDir, "host-profile");
const evidenceDir = resolve(localDir, "evidence");
const distDir = resolve(root, "dist");

const reset = process.argv.includes("--reset");

assert.ok(
  vaultDir.startsWith(localDir) && profileDir.startsWith(localDir),
  "Isolated paths must remain under .local/",
);

async function exists(target) {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
}

if (reset) {
  await rm(vaultDir, { recursive: true, force: true });
  await rm(profileDir, { recursive: true, force: true });
  await rm(evidenceDir, { recursive: true, force: true });
} else if ((await exists(vaultDir)) || (await exists(profileDir))) {
  throw Error("Isolated test vault/profile already exists; pass --reset to recreate cleanly");
}

const pluginDir = resolve(vaultDir, ".obsidian/plugins/youjula-workbench");
await mkdir(pluginDir, { recursive: true });
await mkdir(profileDir, { recursive: true });
await mkdir(evidenceDir, { recursive: true });

for (const name of ["main.js", "manifest.json", "styles.css"]) {
  await copyFile(resolve(distDir, name), resolve(pluginDir, name));
}

const writeJson = (target, obj) =>
  writeFile(target, JSON.stringify(obj, null, 2) + "\n", "utf8");

await writeJson(resolve(vaultDir, ".obsidian/community-plugins.json"), [
  "youjula-workbench",
]);
await writeJson(resolve(vaultDir, ".obsidian/core-plugins.json"), {
  "file-explorer": true,
  switcher: true,
  "command-palette": true,
  canvas: true,
  "page-preview": true,
});
await writeJson(resolve(vaultDir, ".obsidian/app.json"), {
  promptDelete: true,
  alwaysUpdateLinks: true,
  readableLineLength: true,
  showUnsupportedFiles: false,
});
await writeJson(resolve(vaultDir, ".obsidian/appearance.json"), {
  theme: "moonstone",
  accentColor: "#4f46e5",
});
await writeFile(
  resolve(vaultDir, "WELCOME.md"),
  "# Youjula Workbench Stage 1 Synthetic Vault\n\n仅用于 Stage 1 插件隔离验证。\n",
  "utf8",
);

await writeJson(resolve(profileDir, "obsidian.json"), {
  vaults: {
    "youjula-workbench-stage1": {
      path: vaultDir.replaceAll("\\", "/"),
      ts: 0,
      open: true,
    },
  },
  updateDisabled: true,
});

console.log(
  JSON.stringify(
    {
      vaultDir: vaultDir.replaceAll("\\", "/"),
      profileDir: profileDir.replaceAll("\\", "/"),
      evidenceDir: evidenceDir.replaceAll("\\", "/"),
    },
    null,
    2,
  ),
);
