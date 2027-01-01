import { tourImages } from "../demo/tour.mjs";
import { lstat, readFile, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const site = fileURLToPath(new URL("../dist/demo/", import.meta.url));
export const pageFiles = ["index.html", "icon.svg", "README.md", "NOTICE.txt", ".nojekyll",
  "canvas.html", "canvas-en.html", "tour.css", "tour.js", ...tourImages];
export const asset = /^demo-[A-Z0-9]{8}\.(?:css|js)$/;
const privateData = [
  /sourceMappingURL\s*=|-----BEGIN [^\r\n]*PRIVATE KEY-----/,
  /\b(?:gh[pousr]_[a-zA-Z0-9]{20,}|github_pat_\w{20,}|sk-[\w-]{20,}|AIza[\w-]{30,}|xox[baprs]-[\w-]{15,})\b/,
  /\b(?:Bearer|Basic)\s+[a-zA-Z0-9._+/=-]{16,}/,
  /(?<![\w$])[a-z]:\\|[a-z]:[\\/]+(?:Users|Projects|Documents|Desktop)\b|\/(?:Users|home)\/[\w.-]+\//i,
  /workbench[-_]rebuild|Obsidian[_-]files?|\.local[\\/]|test-vault|host-profile/i,
];

export async function readSite() {
  if (!(await lstat(resolve(site))).isDirectory()) throw Error("Expected a local build directory");
  const entries = await readdir(site, { withFileTypes: true });
  const files = new Map();
  for (const entry of entries) {
    const name = entry.name;
    if (!entry.isFile() || (!pageFiles.includes(name) && !asset.test(name))) {
      throw Error("Unexpected demo output. Rebuild into a clean dist/demo.");
    }
    const bytes = await readFile(join(site, name));
    if (tourImages.includes(name)) {
      const original = await readFile(new URL("../docs/showcase/" + name, import.meta.url));
      if (!original.equals(bytes)) throw Error("Unexpected gallery image content in " + name);
    } else {
      const text = bytes.toString("utf8");
      if (privateData.some(rule => rule.test(text))) throw Error("Sensitive data or source map detected in " + name);
    }
    if ((name === ".nojekyll") !== (bytes.length === 0)) throw Error("Invalid file size for " + name);
    files.set(name, bytes);
  }
  if (files.size !== pageFiles.length + 2 || !pageFiles.every(name => files.has(name))) {
    throw Error("Expected all static files and a single JS/CSS pair");
  }
  for (const ext of [".js", ".css"]) {
    const name = [...files.keys()].find(key => asset.test(key) && key.endsWith(ext));
    if (!name || !files.get("index.html").includes(name)) throw Error("Missing index reference to " + ext);
  }
  return files;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const files = await readSite();
  console.log("Validated demo files:", [...files.keys()].join(", "));
}
