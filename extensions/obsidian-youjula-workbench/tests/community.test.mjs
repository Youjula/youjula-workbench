import { strict as assert } from "node:assert";
import { readFileSync, statSync } from "node:fs";
import { resolve, dirname, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { renderTour, tourImages } from "../demo/tour.mjs";

const plugin = fileURLToPath(new URL("../", import.meta.url));
const repo = resolve(plugin, "../..");
const text = file => readFileSync(file, "utf8").replaceAll("\r\n", "\n");
const json = file => JSON.parse(text(file));
const showcases = resolve(plugin, "docs/showcase");
const boards = ["lunar-podcast", "design-studio", "product-launch", "research", "travel"];

test("Obsidian discovery metadata matches the packaged plugin and current compatibility entry", () => {
  const manifest = json(resolve(plugin, "manifest.json"));
  assert.deepEqual(json(resolve(repo, "manifest.json")), manifest);
  assert.doesNotMatch(manifest.id, /obsidian/i);
  assert.equal(manifest.isDesktopOnly, true);
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
  assert.ok(manifest.description.length >= 10 && manifest.description.length <= 250);
  assert.doesNotMatch(manifest.description, /obsidian|\bplugin\b/i);
  assert.ok(manifest.description.endsWith("."));
  assert.equal(json(resolve(repo, "versions.json"))[manifest.version], manifest.minAppVersion);
  for (const name of ["README.md", "README.zh-CN.md"]) {
    assert.ok(text(resolve(repo, name)).includes(manifest.minAppVersion));
  }
});

test("package metadata and its lockfile use the repository MIT license", () => {
  assert.match(text(resolve(repo, "LICENSE")), /^MIT License\n\nCopyright \(c\) .*Youjula/);
  assert.equal(json(resolve(plugin, "package.json")).license, "MIT");
  assert.equal(json(resolve(plugin, "package-lock.json")).packages[""].license, "MIT");
});

test("both homepages point to all five interactive examples and a real exported draft", () => {
  const demo = text(resolve(plugin, "demo/README.md"));
  for (const [file, lang] of [["README.md", "en"], ["README.zh-CN.md", "zh"]]) {
    const readme = text(resolve(repo, file));
    const url = "https://youjula.github.io/youjula-workbench-demo/?lang=" + lang;
    for (const key of boards) {
      for (const content of [readme, demo]) assert.ok(content.includes(url + "#" + key), lang + "/" + key);
    }
    assert.ok(readme.includes(url + "&links=1#lunar-podcast"));
    const sample = "moon-mail." + lang + ".md";
    assert.ok(readme.includes("/" + sample));
    const output = text(resolve(showcases, sample));
    assert.match(output, /^- \[x\] /m);
    assert.match(output, /^- \[ \] /m);
    assert.match(output, /^\[\^1\]: .+https:\/\/science\.nasa\.gov\/moon\/moon-phases\//m);
  }
});

test("both static tours describe the canvas and link to installation and editable examples", () => {
  const site = "https://youjula.github.io/youjula-workbench-demo/";
  const listing = "https://community.obsidian.md/plugins/youjula-workbench";
  const demo = text(resolve(plugin, "demo/README.md"));
  for (const image of tourImages) assert.ok(statSync(resolve(showcases, image)).size > 0);
  for (const [lang, path, file] of [["zh", "canvas.html", "README.zh-CN.md"], ["en", "canvas-en.html", "README.md"]]) {
    const html = renderTour(lang);
    const readme = text(resolve(repo, file));
    for (const entry of [readme, demo]) {
      assert.ok(entry.includes(site + path));
      assert.ok(entry.includes(listing));
    }
    assert.ok(html.includes('rel="canonical" href="' + site + path + '"'));
    assert.ok(html.includes(listing));
    assert.match(html, lang === "zh" ? /<title>Obsidian 画布.*高级画板/ : /<title>.*canvas.*Obsidian/);
    assert.ok(html.includes(".canvas"));
    for (const board of boards) assert.ok(html.includes("./?lang=" + lang + "#" + board));
    for (const [, image] of html.matchAll(/<img src="([^"]+)"/g)) {
      assert.ok(image === "icon.svg" || tourImages.includes(image), image);
    }
  }
});

test("documentation links and light/dark screenshots resolve within the repository", () => {
  const docs = [
    resolve(plugin, "demo/README.md"),
    ...["README.md", "README.zh-CN.md", "SECURITY.md", "CONTRIBUTING.md"].map(f => resolve(repo, f)),
    ...["GUIDE.en.md", "GUIDE.zh-CN.md", "ARCHITECTURE.md", "INSTALL-AND-RELEASE.md"].map(f => resolve(plugin, "docs", f)),
  ];
  for (const file of docs) {
    const markdown = text(file);
    for (const match of markdown.matchAll(/(?:\]\(|(?:src|srcset|href)=")([^")\s]+)[")]/g)) {
      const href = match[1];
      if (/^https:\/\//.test(href)) continue;
      const [path, anchor] = href.split("#");
      const target = path ? resolve(dirname(file), decodeURIComponent(path)) : file;
      assert.ok(target.startsWith(repo + sep), href);
      assert.ok(statSync(target, { throwIfNoEntry: false }), relative(repo, file) + " → " + href);
      if (anchor) {
        const slugs = [...text(target).matchAll(/^#{1,6} +(.+)$/gm)].map(m =>
          m[1].toLowerCase().replace(/[^\p{Letter}\p{Number}\s_-]/gu, "").replaceAll(" ", "-"));
        assert.ok(slugs.includes(decodeURIComponent(anchor)), href);
      }
    }
  }
});

test("the directory installs the same locked packages as the standalone desktop build", () => {
  const workspace = relative(repo, plugin).split(sep).join("/");
  const rootPackage = json(resolve(repo, "package.json"));
  const rootLock = json(resolve(repo, "package-lock.json"));
  const lock = json(resolve(plugin, "package-lock.json"));
  assert.deepEqual(rootPackage.workspaces, [workspace]);
  assert.equal(rootPackage.version, lock.version);
  assert.equal(rootLock.packages[""].version, lock.version);
  for (const [path, entry] of Object.entries(lock.packages)) {
    const key = path ? workspace + "/" + path : workspace;
    assert.deepEqual(rootLock.packages[key], entry, key);
  }
});
