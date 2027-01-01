import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { bundleForTests } from "./lib/bundle-for-tests.mjs";

let bundle;
before(async () => {
  bundle = await bundleForTests("yj-desktop-lifecycle-", {
    host: `
      export * from "./src/app/vault-port.ts";
      export * from "./src/app/desktop-runtime.ts";
      export * from "./src/shared/dom.ts";
      export * from "./src/shared/local-storage.ts";
      export * from "./src/shared/host-runtime.ts";
      export { TFile } from "obsidian";
    `,
  });
});
after(() => bundle?.cleanup());

test("detached elements use the pane factory, including when the factory returns a main-window node", () => {
  const { createDetachedElement } = bundle.mods.host;
  const main = {};
  const pane = {
    defaultView: { createEl: tag => ({ tag, ownerDocument: main }) },
    adoptNode(el) { el.ownerDocument = this; return el; },
  };
  const element = createDetachedElement(pane, "video");
  assert.equal(element.tag, "video");
  assert.equal(element.ownerDocument, pane);
  pane.defaultView.createEl = tag => ({ tag, ownerDocument: pane });
  pane.adoptNode = () => assert.fail("same-document elements need no adoption");
  assert.equal(createDetachedElement(pane, "canvas").ownerDocument, pane);
});

test("web and detached documents can create HTML nodes without Obsidian globals", () => {
  const { createDetachedElement } = bundle.mods.host;
  for (const defaultView of [null, {}]) {
    const doc = { defaultView, createElementNS: (namespace, tag) => ({ namespace, tag }) };
    assert.deepEqual(createDetachedElement(doc, "a"), { namespace: "http://www.w3.org/1999/xhtml", tag: "a" });
  }
});

test("window migration rebinds the listener and unregisters it, and is optional on the web", () => {
  const { onHostWindowChange } = bundle.mods.host;
  const listeners = new Set();
  const el = { onWindowMigrated(fn) { listeners.add(fn); return () => listeners.delete(fn); } };
  const seen = [];
  const stop = onHostWindowChange(el, win => seen.push(win));
  listeners.forEach(fn => fn("popout"));
  stop();
  listeners.forEach(fn => fn("main"));
  assert.deepEqual(seen, ["popout"]);
  assert.equal(onHostWindowChange({}, () => {}), undefined);
});

test("a restricted browser storage getter does not prevent loading the workbench", () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "window");
  try {
    Object.defineProperty(globalThis, "window", {
      value: { get localStorage() { throw new DOMException("Blocked", "SecurityError"); } },
      configurable: true,
    });
    assert.equal(bundle.mods.host.getLocalStorage(), undefined);
  } finally {
    if (original) Object.defineProperty(globalThis, "window", original);
    else delete globalThis.window;
  }
});

test("a closed socket does not prevent the remaining connection cleanup", () => {
  const { disposeTransport } = bundle.mods.host;
  let cleaned = false;
  disposeTransport({ destroy() { throw Error("already closed"); } });
  disposeTransport(() => { cleaned = true; });
  assert.equal(cleaned, true);
});

test("vault trash retains local recovery and never deletes a directory or falls back to remove", async () => {
  const { createObsidianVaultPort, TFile } = bundle.mods.host;
  const note = new TFile();
  const calls = [];
  const adapter = {
    stat: async p => p === "missing" ? null : { type: ["dir", "stale.md"].includes(p) ? "folder" : "file" },
    trashLocal: async p => calls.push(["local", p]),
    remove: async p => calls.push(["remove", p]),
  };
  const vault = {
    adapter,
    configDir: "meta/.custom",
    getAbstractFileByPath: p => ["note.md", "stale.md"].includes(p) ? note : p === "folder" ? {} : null,
  };
  const port = createObsidianVaultPort({ app: { vault }, manifest: { id: "youjula-workbench" } });
  assert.equal(port.configDir, vault.configDir);
  await port.trash("note.md");
  await port.trash(".hidden.md");
  await port.trash("meta\\安全笔记.md");
  await port.trash("missing");
  for (const dir of ["folder", "dir", "stale.md"]) await assert.rejects(port.trash(dir), /Only files/);
  for (const unsafe of ["../file.md", "/abs.md", "C:\\external.md", ".OBSIDIAN/config.json", "meta/.custom/config.json"]) {
    await assert.rejects(port.trash(unsafe));
  }
  delete adapter.trashLocal;
  await assert.rejects(port.trash("unindexed.md"));
  await assert.rejects(port.trash("note.md"));
  assert.deepEqual(calls, [["local", "note.md"], ["local", ".hidden.md"], ["local", "meta/安全笔记.md"]]);
});
