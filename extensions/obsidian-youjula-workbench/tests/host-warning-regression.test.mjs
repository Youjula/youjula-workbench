import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { bundleForTests } from "./lib/bundle-for-tests.mjs";

let bundle;
before(async () => {
  bundle = await bundleForTests("yj-desktop-lifecycle-", {
    host: `
      export * from "./src/app/vault-port.ts";
      export { createObsidianLiveBridge } from "./src/app/live-bridge.ts";
      export { loadInboxPaths, saveInboxPaths } from "./src/modules/canvas/unsorted-storage.ts";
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

test("background inbox refreshes only traverse their directory and resolve explicitly stashed files", async () => {
  const { createObsidianLiveBridge, TFile } = bundle.mods.host;
  const file = (path, mtime) => Object.assign(new TFile(), {
    path, name: path.split("/").pop(), extension: path.split(".").pop(), stat: { mtime },
  });
  const stored = file("Other/Save.md", 20);
  const unrelated = file("Elsewhere/Lost.md", 50);
  const recent = file("Inbox/sub/new.md", 30);
  const calls = [];
  const app = {
    vault: {
      getFiles() { calls.push("all"); return [stored, unrelated, recent]; },
      getFolderByPath(path) {
        calls.push("folder " + path);
        return path === "Inbox" ? { path, children: [
          { path: "Inbox/sub", children: [recent] },
          { path: "Inbox/.private", children: [file("Inbox/.private/secret.md", 40)] },
          file("Inbox/tracked.md", 80), file("Inbox/picture.png", 10),
        ] } : null;
      },
      getFileByPath() { return null; },
      adapter: {
        async list(path) {
          calls.push("list " + path);
          if (path === "Inbox") return {
            folders: ["Inbox/sub", "Inbox/.private", "Inbox/node_modules", "Inbox/../Outside", "Inbox2"],
            files: ["Inbox/a.txt", "Inbox2/b.txt", "Inbox/.private/other.txt"],
          };
          if (path === "Missing") throw Error("not created");
          return { files: ["Inbox/sub/new.md"], folders: [] };
        },
        async stat(path) {
          calls.push("stat " + path);
          return path === "other/lost.md" ? null : { type: "file", mtime: path === "Inbox/a.txt" ? 40 : 10 };
        },
      },
    },
    metadataCache: { getFirstLinkpathDest: path => path === "other/save.md" ? stored : unrelated },
  };
  const bridge = createObsidianLiveBridge(app, {
    notesRootDir: "WB/Boards", attachmentsDir: "WB/Media", hasTrackedSourcePath: path => path === "Inbox/tracked.md",
  }, { TFile, normalizePath: p => p });
  const scope = { directory: "Inbox", extraPaths: [
    "other/save.md", "other/lost.md", "External/MyFrame.html", "WB/Media/skip.md", "../skip.md",
  ] };
  const scoped = await bridge.listVaultFiles(["md", "txt", "html"], scope);
  assert.deepEqual(scoped.map(f => f.path), ["Inbox/a.txt", recent.path, stored.path, "External/MyFrame.html"]);
  assert.deepEqual(calls, ["folder Inbox", "list Inbox", "list Inbox/sub", "stat Inbox/a.txt", "stat other/lost.md", "stat External/MyFrame.html"]);
  calls.length = 0;
  for (const directory of ["", "/", "../outside"]) {
    assert.deepEqual(await bridge.listVaultFiles(["md"], { directory }), []);
  }
  assert.deepEqual(calls, []);
  const missing = await bridge.listVaultFiles(["md"], { directory: "Missing", extraPaths: ["other/save.md"] });
  assert.deepEqual(missing.map(f => f.path), [stored.path]);
  assert.deepEqual(calls, ["folder Missing", "list Missing"]);
  assert.ok((await bridge.listVaultFiles(["md"])).some(f => f.path === unrelated.path));
  assert.ok(calls.includes("all"));
});

test("stashes keep case-sensitive paths while accepting lowercase preferences from earlier releases", () => {
  const { loadInboxPaths, saveInboxPaths } = bundle.mods.host;
  const original = Object.getOwnPropertyDescriptor(globalThis, "window");
  try {
    let stored = JSON.stringify(["old/lower.md", "Project/Review.HTML", "../bad.md"]);
    const localStorage = { getItem: () => stored, setItem: (_, value) => { stored = value; } };
    Object.defineProperty(globalThis, "window", { value: { localStorage }, configurable: true });
    const paths = loadInboxPaths("stash");
    assert.equal(paths.get("project/review.html"), "Project/Review.HTML");
    saveInboxPaths("stash", paths);
    assert.deepEqual(JSON.parse(stored), ["old/lower.md", "Project/Review.HTML"]);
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
