import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { build } from "esbuild";
import { buildDesktopBundles } from "../scripts/desktop-bundles.mjs";
import { desktopRenderer, restrictDesktopRenderer } from "../scripts/desktop-renderer.mjs";

test("desktop renderer rejects an unreviewed version or changed production source", async () => {
  const pkg = new URL(import.meta.resolve("react-dom/package.json"));
  const { version } = JSON.parse(await readFile(pkg, "utf8"));
  const source = await readFile(new URL("cjs/react-dom-client.production.js", pkg), "utf8");
  const unexpected = /Unexpected React DOM client/;
  assert.throws(() => restrictDesktopRenderer(source, "0.0.0"), unexpected);
  assert.throws(() => restrictDesktopRenderer(source + "\n", version), unexpected);
});

test("the shipped desktop bundle excludes both React script creation paths", async () => {
  const [js] = await buildDesktopBundles({ write: false });
  const bundle = js.outputFiles[0].text;
  assert.ok(bundle.includes("Youjula Workbench does not render scripts"));
  assert.ok(!/\.createElement\(\s*["']script["']/i.test(bundle));
  assert.ok(!/\.innerHTML\s*=\s*["']<script\b/i.test(bundle));
});

// Run the real renderer with just enough DOM for a root and resource hints.
// Record allocations even if a node is never attached to the document.
function rendererFixture(code) {
  const created = [];
  function element(name) {
    return {
      nodeType: 1, tagName: name.toUpperCase(), ownerDocument: document, childNodes: [],
      namespaceURI: "http://www.w3.org/1999/xhtml", style: {},
      addEventListener() {}, removeEventListener() {}, setAttribute() {},
      appendChild(child) { this.childNodes.push(child); },
      removeChild(child) { this.childNodes.splice(this.childNodes.indexOf(child), 1); },
    };
  }
  const document = {
    nodeType: 9, addEventListener() {}, querySelector() { return null; },
    createElement(name) { created.push(name); return element(name); },
    createElementNS(ns, name) { return Object.assign(this.createElement(name), { namespaceURI: ns }); },
  };
  const window = { document, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} };
  document.defaultView = window;
  document.body = document.activeElement = element("body");
  document.head = element("head");
  const module = {};
  runInNewContext(code, {
    module, document, window, navigator: { userAgent: "test" },
    setTimeout, clearTimeout, setImmediate, queueMicrotask, performance,
  });
  created.length = 0; // Ignore React's initial feature detection.
  return { ...module.exports, created, container: element("div") };
}

test("desktop React renders normal content and blocks script elements and hints before allocation", async t => {
  const { outputFiles } = await build({
    stdin: {
      resolveDir: fileURLToPath(new URL("../", import.meta.url)),
      contents: `export { createElement } from "react";
        export * as dom from "react-dom";
        export { createRoot } from "react-dom/client";`,
    },
    plugins: [desktopRenderer], bundle: true, write: false, format: "cjs",
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const { createElement: h, createRoot, dom, container, created } = rendererFixture(outputFiles[0].text);
  dom.preinit("/init.js", { as: "script" });
  dom.preinitModule("/init-module.js");
  dom.preload("/load.js", { as: "script" });
  dom.preloadModule("/load-module.js");
  assert.deepEqual(created, []);
  dom.preload("/cover.png", { as: "image" });
  assert.deepEqual(created, ["link"]);
  created.length = 0;

  const errors = [];
  const root = createRoot(container, { onUncaughtError: error => errors.push(error.message) });
  t.after(() => root.unmount());
  const render = node => dom.flushSync(() => root.render(node));
  render(h("div", null, "before"));
  assert.equal(container.childNodes[0].textContent, "before");
  for (const node of [
    h("script"), h("script", { async: true, src: "/async.js" }), h("SCRIPT"),
    h("svg", null, h("script")),
    h("link", { rel: "modulepreload", href: "/module.js" }),
    h("link", { rel: "preload", as: "script", href: "/script.js" }),
  ]) {
    render(node);
    assert.match(errors.shift(), /Youjula Workbench does not (render|preload) scripts/);
  }
  render(h("span", null, "after"));
  assert.equal(container.childNodes[0].textContent, "after");
  assert.deepEqual(errors, []);
  assert.deepEqual(created, ["div", "span"]);
});
