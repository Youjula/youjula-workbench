import { copyFile, mkdir, readFile, rm, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { generateDesktopIcons } from "./generate-icon.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const desktopRoot = resolve(here, "..");
const repoRoot = resolve(desktopRoot, "..");
const pluginRoot = resolve(repoRoot, "extensions/obsidian-youjula-workbench");
const pluginNodeModules = resolve(pluginRoot, "node_modules");
const rootNodeModules = resolve(repoRoot, "node_modules");

const requireFromPlugin = createRequire(resolve(pluginRoot, "package.json"));
const { build } = requireFromPlugin("esbuild");
const { desktopRenderer } = await import(
  pathToFileURL(resolve(pluginRoot, "scripts/desktop-renderer.mjs")).href
);

const distRenderer = resolve(desktopRoot, "dist/renderer");
const tauriIconsDir = resolve(desktopRoot, "src-tauri/icons");

await rm(resolve(desktopRoot, "dist/app"), { recursive: true, force: true });
await rm(distRenderer, { recursive: true, force: true });
await mkdir(distRenderer, { recursive: true });
await mkdir(tauriIconsDir, { recursive: true });

const forbidHostModulesPlugin = {
  name: "forbid-host-dependencies",
  setup(b) {
    b.onResolve({ filter: /^(?:obsidian|electron)$/ }, (args) => ({
      errors: [
        {
          text: `Standalone Tauri desktop build must not import "${args.path}" (imported from ${args.importer})`,
        },
      ],
    }));
  },
};

const [rendererMeta, cssMeta] = await Promise.all([
  build({
    absWorkingDir: desktopRoot,
    entryPoints: ["src/renderer/main.tsx"],
    bundle: true,
    platform: "browser",
    format: "iife",
    target: "es2022",
    jsx: "automatic",
    charset: "utf8",
    define: { "process.env.NODE_ENV": '"production"' },
    nodePaths: [pluginNodeModules, rootNodeModules],
    plugins: [forbidHostModulesPlugin, desktopRenderer],
    outfile: "dist/renderer/renderer.js",
    minify: true,
    metafile: true,
    sourcemap: false,
  }),
  build({
    absWorkingDir: desktopRoot,
    entryPoints: ["src/renderer/desktop.css"],
    bundle: true,
    minify: true,
    metafile: true,
    outfile: "dist/renderer/renderer.css",
  }),
]);

for (const meta of [rendererMeta, cssMeta]) {
  for (const out of Object.values(meta.metafile.outputs)) {
    for (const input of Object.keys(out.inputs)) {
      if (
        /(?:^|\/)obsidian(?:\/|$)/.test(input) &&
        !input.includes("obsidian-youjula-workbench") &&
        !input.includes("obsidian-workspace") &&
        !input.includes("obsidian-host") &&
        !input.includes("obsidian-dark") &&
        !input.includes("Obsidian")
      ) {
        throw Error(`Unexpected obsidian input in standalone desktop bundle: ${input}`);
      }
      if (/(?:^|\/)electron(?:\/|$)/.test(input)) {
        throw Error(`Unexpected electron input in standalone Tauri desktop bundle: ${input}`);
      }
    }
  }
}

const cssText = await readFile(resolve(distRenderer, "renderer.css"), "utf8");
if (cssText.includes("!important") || cssText.includes(":has(")) {
  throw Error("Standalone desktop CSS violated zero !important / zero :has() rule.");
}

await Promise.all([
  copyFile(resolve(desktopRoot, "src/renderer/index.html"), resolve(distRenderer, "index.html")),
  copyFile(resolve(pluginRoot, "demo/icon.svg"), resolve(distRenderer, "icon.svg")),
  copyFile(resolve(repoRoot, "LICENSE"), resolve(desktopRoot, "dist/LICENSE")),
  copyFile(
    resolve(pluginRoot, "THIRD_PARTY_NOTICES.txt"),
    resolve(desktopRoot, "dist/THIRD_PARTY_NOTICES.txt"),
  ),
]);

const tauriIco = resolve(tauriIconsDir, "icon.ico");
const tauriPng = resolve(tauriIconsDir, "icon.png");
if (!(await stat(tauriIco).catch(() => null)) || !(await stat(tauriPng).catch(() => null))) {
  await generateDesktopIcons();
} else {
  await copyFile(tauriIco, resolve(desktopRoot, "dist/icon.ico"));
  await copyFile(tauriPng, resolve(distRenderer, "icon.png"));
}

const pkg = JSON.parse(await readFile(resolve(desktopRoot, "package.json"), "utf8"));
console.log(`Built Youjula Workbench Desktop (Tauri frontend) v${pkg.version} -> desktop/dist/renderer/`);
