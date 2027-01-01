import { renderTour, tourImages } from "../demo/tour.mjs";
import { build } from "esbuild";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { copyFile, mkdir, readFile, readdir, unlink, writeFile } from "node:fs/promises";

const root = fileURLToPath(new URL("../", import.meta.url));
const { version } = JSON.parse(await readFile(resolve(root, "manifest.json"), "utf8"));
const site = resolve(root, "dist/demo");
const fromDemo = name => resolve(root, "demo", name);
const output = name => resolve(site, name);
// Browser host only. Desktop AI views are not mounted, and no CLI runner or
// HTTP transport can be reached even if a shortcut bypasses the menu.
const offline = {
  name: "browser-only",
  setup(b) {
    b.onLoad({ filter: /[\\/](ObsidianConsole|CanvasInlineAiPopover|CockpitDigestModal)\.tsx$/ }, ({ path }) => ({
      contents: "export const " + (basename(path, ".tsx") === "CockpitDigestModal"
        ? "CockpitDigestHost" : basename(path, ".tsx")) + " = () => null;",
    }));
    b.onLoad({ filter: /[\\/]ai-transport\.ts$/ }, () => ({
      contents: `const unavailable = async () => { throw Error("在线体验不调用 AI"); };
        export const createDesktopHttpTransport = () => unavailable;
        export const createDesktopCliRunner = () => unavailable;`,
    }));
  },
};
const { outputFiles, metafile } = await build({
  absWorkingDir: root, entryPoints: ["demo/main.tsx", "demo/demo.css"],
  entryNames: "demo-[hash]", outdir: site, write: false, metafile: true,
  bundle: true, platform: "browser", format: "iife", target: "es2022",
  jsx: "automatic", charset: "utf8", minify: true, sourcemap: false,
  define: { __YJ_DEMO_VERSION__: JSON.stringify(version), "process.env.NODE_ENV": '"production"', localStorage: "yjDemoSessionStorage", "globalThis.localStorage": "yjDemoSessionStorage" },
  inject: [fromDemo("preferences.ts")], plugins: [offline],
});

const packages = new Set();
for (const file of Object.values(metafile.outputs)) {
  for (const [input, { bytesInOutput }] of Object.entries(file.inputs)) {
    if (!bytesInOutput) continue;
    if (!/^(demo|src|node_modules)\//.test(input) || /^src\/(main\.ts|app\/(?!AppBridge|SelectionActionBar|obsidian-workspace|board-viewport|workspace-view-helpers))/.test(input)) {
      throw Error("Unexpected browser module: " + input);
    }
    const pkg = input.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//);
    if (pkg) packages.add(pkg[1]);
  }
}
const license = await readFile(resolve(root, "../../LICENSE"), "utf8");
const notices = ["Youjula Workbench", license.trim(), "Third-party notices"];
for (const dir of [...packages].sort()) {
  const path = resolve(root, dir);
  const pkg = JSON.parse(await readFile(resolve(path, "package.json"), "utf8"));
  const license = (await readdir(path)).find(name => /^(licen[cs]e|copying)(\.(txt|md))?$/i.test(name));
  if (!license && pkg.name === "react-remove-scroll-bar" && pkg.version === "2.3.8") {
    // https://github.com/theKashey/react-remove-scroll-bar/blob/master/LICENSE (absent from npm).
    notices.push(pkg.name + " " + pkg.version, await readFile(fromDemo("react-remove-scroll-bar.LICENSE"), "utf8"));
    continue;
  }
  if (!license) throw Error("Missing license for " + pkg.name);
  notices.push(pkg.name + " " + pkg.version, (await readFile(resolve(path, license), "utf8")).trim());
}
await mkdir(site, { recursive: true });
for (const name of await readdir(site)) {
  if (/^demo-[A-Z0-9]{8}\.(js|css)$/.test(name)) await unlink(output(name));
}
let page = await readFile(fromDemo("index.html"), "utf8");
for (const file of outputFiles) {
  if (dirname(file.path) !== site || !/^demo-[A-Z0-9]{8}\.(js|css)$/.test(basename(file.path))) throw Error("Unexpected demo output");
  page = page.replace(file.path.endsWith(".js") ? "__SCRIPT__" : "__STYLE__", basename(file.path));
  await writeFile(file.path, file.contents);
}
await writeFile(output("index.html"), page);
await writeFile(output("NOTICE.txt"), notices.join("\n\n") + "\n");
await writeFile(output(".nojekyll"), "");
for (const file of ["README.md", "icon.svg", "tour.css", "tour.js"]) await copyFile(fromDemo(file), output(file));
await writeFile(output("canvas.html"), renderTour("zh"));
await writeFile(output("canvas-en.html"), renderTour("en"));
for (const file of tourImages) await copyFile(resolve(root, "docs/showcase", file), output(file));
console.log("Built dist/demo with " + packages.size + " third-party notices.");
