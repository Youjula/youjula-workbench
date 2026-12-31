import { createHash } from "node:crypto";
import { appendFile, copyFile, mkdir, readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildDesktopBundles } from "./desktop-bundles.mjs";
import { checkedDesktopNoticeComment, noticeComment } from "./third-party-notices.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const syncTest = process.argv.includes("--sync-test");

await mkdir(resolve(root, "dist"), { recursive: true });

const [bundles, license] = await Promise.all([
  buildDesktopBundles(),
  readFile(resolve(root, "../../LICENSE"), "utf8"),
  copyFile(resolve(root, "manifest.json"), resolve(root, "dist/manifest.json")),
]);
await appendFile(resolve(root, "dist/main.js"), noticeComment(license) + await checkedDesktopNoticeComment(bundles));

console.log("Built Obsidian Youjula Workbench plugin -> dist/main.js, dist/styles.css, dist/manifest.json");

// Obsidian's directory reproduces the plugin from the repository root.
// Copy the final bytes only after the bundled licenses have been verified.
if (process.argv.includes("--root-output")) {
  for (const file of ["main.js", "styles.css"]) {
    await copyFile(resolve(root, "dist", file), resolve(root, "../..", file));
  }
}

if (syncTest) {
  const testVaultRoot = resolve(root, ".local/test-vault");
  const testPluginDir = resolve(testVaultRoot, ".obsidian/plugins/youjula-workbench");
  if (!testPluginDir.startsWith(testVaultRoot)) {
    throw Error(`Refusing unsafe sync target: ${testPluginDir}`);
  }
  await mkdir(testPluginDir, { recursive: true });
  const files = ["main.js", "styles.css", "manifest.json"];
  for (const name of files) {
    const srcPath = resolve(root, "dist", name);
    const dstPath = resolve(testPluginDir, name);
    await copyFile(srcPath, dstPath);
    const [srcBuf, dstBuf] = await Promise.all([readFile(srcPath), readFile(dstPath)]);
    const srcHash = createHash("sha256").update(srcBuf).digest("hex");
    const dstHash = createHash("sha256").update(dstBuf).digest("hex");
    if (srcBuf.length !== dstBuf.length || srcHash !== dstHash) {
      throw Error(`Sync hash mismatch for ${name}: ${srcHash} != ${dstHash}`);
    }
    console.log(`Synced ${name} (${dstBuf.length} B, sha256=${dstHash.slice(0, 12)})`);
  }
  console.log("Reload Obsidian via Command Palette (Reload app without saving) or toggle plugin in Settings.");
}
