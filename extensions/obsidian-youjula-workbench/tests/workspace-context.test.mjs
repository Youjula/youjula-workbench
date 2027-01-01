import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as esbuild from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");

function installDomShim() {
  const winListeners = new Map();
  class FakeEventTarget {
    constructor() {
      this._listeners = new Map();
    }
    addEventListener(type, fn) {
      let set = this._listeners.get(type);
      if (!set) {
        set = new Set();
        this._listeners.set(type, set);
      }
      set.add(fn);
    }
    removeEventListener(type, fn) {
      this._listeners.get(type)?.delete(fn);
    }
    dispatchEvent(event) {
      if (!event.target) {
        try { Object.defineProperty(event, "target", { value: this, configurable: true }); } catch {}
      }
      let cancelled = false;
      const origStop = typeof event.stopPropagation === "function" ? event.stopPropagation.bind(event) : null;
      try {
        Object.defineProperty(event, "stopPropagation", {
          value: () => { cancelled = true; origStop?.(); },
          configurable: true,
        });
      } catch {}
      if (typeof event.preventDefault !== "function") {
        try {
          Object.defineProperty(event, "preventDefault", {
            value: () => { try { event.defaultPrevented = true; } catch {} },
            configurable: true,
          });
        } catch {}
      }
      const path = [];
      let cur = this;
      while (cur) {
        path.push(cur);
        cur = cur.parentNode ?? (cur === doc ? doc.defaultView : null);
      }
      for (const node of path) {
        if (cancelled || event.cancelBubble) break;
        try { Object.defineProperty(event, "currentTarget", { value: node, configurable: true }); } catch {}
        const set = node._listeners?.get(event.type);
        if (set) {
          for (const fn of [...set]) fn.call(node, event);
        }
        if (node === doc.defaultView) {
          const wset = winListeners.get(event.type);
          if (wset) {
            for (const fn of [...wset]) fn.call(globalThis, event);
          }
        }
        if (!event.bubbles) break;
      }
      return true;
    }
  }

  class FakeNode extends FakeEventTarget {
    constructor(nodeType, nodeName) {
      super();
      this.nodeType = nodeType;
      this.nodeName = nodeName;
      this.parentNode = null;
      this.parentElement = null;
      this.childNodes = [];
      this.ownerDocument = null;
    }
    get firstChild() {
      return this.childNodes[0] ?? null;
    }
    get lastChild() {
      return this.childNodes[this.childNodes.length - 1] ?? null;
    }
    get nextSibling() {
      if (!this.parentNode) return null;
      const siblings = this.parentNode.childNodes;
      const idx = siblings.indexOf(this);
      return idx >= 0 ? (siblings[idx + 1] ?? null) : null;
    }
    get previousSibling() {
      if (!this.parentNode) return null;
      const siblings = this.parentNode.childNodes;
      const idx = siblings.indexOf(this);
      return idx > 0 ? siblings[idx - 1] : null;
    }
    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur === doc.documentElement || cur === doc) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    appendChild(child) {
      return this.insertBefore(child, null);
    }
    insertBefore(child, ref) {
      if (child.nodeType === 11) {
        for (const grand of [...child.childNodes]) {
          this.insertBefore(grand, ref);
        }
        return child;
      }
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      child.parentElement = this.nodeType === 1 ? this : null;
      child.ownerDocument = this.ownerDocument ?? doc;
      if (!ref) {
        this.childNodes.push(child);
      } else {
        const idx = this.childNodes.indexOf(ref);
        if (idx >= 0) this.childNodes.splice(idx, 0, child);
        else this.childNodes.push(child);
      }
      return child;
    }
    removeChild(child) {
      const idx = this.childNodes.indexOf(child);
      if (idx >= 0) {
        this.childNodes.splice(idx, 1);
        child.parentNode = null;
        child.parentElement = null;
      }
      return child;
    }
    remove() {
      this.parentNode?.removeChild(this);
    }
    get textContent() {
      if (this.nodeType === 3 || this.nodeType === 8) return this.nodeValue ?? "";
      if (this.childNodes.length === 0 && this._innerHTML) {
        return this._innerHTML.replace(/<[^>]+>/g, "");
      }
      return this.childNodes.map((c) => c.textContent).join("");
    }
    set textContent(v) {
      this._innerHTML = "";
      this.childNodes = [];
      if (v !== "" && v !== null && v !== undefined) {
        this.appendChild(doc.createTextNode(String(v)));
      }
    }
  }

  class FakeText extends FakeNode {
    constructor(text, nodeType = 3, name = "#text") {
      super(nodeType, name);
      this.nodeValue = String(text);
    }
    get data() {
      return this.nodeValue;
    }
    set data(v) {
      this.nodeValue = String(v);
    }
  }

  class FakeElement extends FakeNode {
    constructor(tagName) {
      super(1, tagName.toUpperCase());
      this.tagName = this.nodeName;
      this.localName = tagName.toLowerCase();
      this.attributes = new Map();
      this.dataset = {};
      this.style = {
        setProperty: () => {},
        removeProperty: () => {},
      };
      this._innerHTML = "";
      this._value = "";
      this.disabled = false;
      this.readOnly = false;
      this.complete = true;
      this.scrollHeight = 120;
      this.clientHeight = 120;
      this.offsetHeight = 32;
      this.tabIndex = 0;
    }
    get children() {
      return this.childNodes.filter((c) => c.nodeType === 1);
    }
    insertAdjacentElement(position, el) {
      if (position === "afterbegin") {
        this.insertBefore(el, this.firstChild);
      } else if (position === "beforeend") {
        this.appendChild(el);
      } else if (position === "beforebegin" && this.parentNode) {
        this.parentNode.insertBefore(el, this);
      } else if (position === "afterend" && this.parentNode) {
        this.parentNode.insertBefore(el, this.nextSibling);
      }
      return el;
    }
    get className() {
      return this.attributes.get("class") ?? "";
    }
    set className(v) {
      this.attributes.set("class", String(v));
    }
    get classList() {
      const getSet = () =>
        new Set(
          this.className
            .split(/\s+/)
            .map((s) => s.trim())
            .filter(Boolean),
        );
      return {
        add: (...cls) => {
          const s = getSet();
          for (const c of cls) s.add(c);
          this.className = [...s].join(" ");
        },
        remove: (...cls) => {
          const s = getSet();
          for (const c of cls) s.delete(c);
          this.className = [...s].join(" ");
        },
        contains: (c) => getSet().has(c),
        toggle: (c, force) => {
          const s = getSet();
          const has = s.has(c);
          const next = force ?? !has;
          if (next) s.add(c);
          else s.delete(c);
          this.className = [...s].join(" ");
          return next;
        },
      };
    }
    get value() {
      return this._value;
    }
    set value(v) {
      this._value = v == null ? "" : String(v);
    }
    get innerHTML() {
      return this._innerHTML;
    }
    set innerHTML(v) {
      this._innerHTML = String(v);
      this.childNodes = [];
    }
    setAttribute(k, v) {
      if (k === "disabled") this.disabled = true;
      if (k === "readonly") this.readOnly = true;
      this.attributes.set(k, String(v));
      if (k.startsWith("data-")) {
        const key = k
          .slice(5)
          .replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        this.dataset[key] = String(v);
      }
    }
    removeAttribute(k) {
      if (k === "disabled") this.disabled = false;
      if (k === "readonly") this.readOnly = false;
      this.attributes.delete(k);
    }
    getAttribute(k) {
      return this.attributes.get(k) ?? null;
    }
    hasAttribute(k) {
      return this.attributes.has(k);
    }
    matches(selector) {
      return selector
        .split(",")
        .map((s) => s.trim())
        .some((part) => {
          if (!part) return false;
          if (part.startsWith(".")) return this.classList.contains(part.slice(1));
          const attrMatch = /^\[([a-z0-9-]+)(?:="([^"]*)")?\]$/i.exec(part);
          if (attrMatch) {
            const val = this.getAttribute(attrMatch[1]);
            return attrMatch[2] !== undefined ? val === attrMatch[2] : val !== null;
          }
          return this.localName === part.toLowerCase();
        });
    }
    closest(selector) {
      let cur = this;
      while (cur && cur.nodeType === 1) {
        if (cur.matches(selector)) return cur;
        cur = cur.parentElement;
      }
      return null;
    }
    querySelectorAll(selector) {
      const out = [];
      const visit = (node) => {
        for (const child of node.childNodes) {
          if (child.nodeType === 1) {
            if (child.matches(selector)) out.push(child);
            visit(child);
          }
        }
      };
      visit(this);
      return out;
    }
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] ?? null;
    }
    getBoundingClientRect() {
      return { left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600 };
    }
    focus() {
      doc.activeElement = this;
    }
    blur() {
      if (doc.activeElement === this) doc.activeElement = doc.body;
    }
    setSelectionRange() {}
    click() {
      this.dispatchEvent({ type: "click", bubbles: true, stopPropagation() {}, preventDefault() {} });
    }
  }

  class FakeDocument extends FakeNode {
    constructor() {
      super(9, "#document");
      this.ownerDocument = this;
      this.documentElement = new FakeElement("html");
      this.head = new FakeElement("head");
      this.body = new FakeElement("body");
      this.documentElement.ownerDocument = this;
      this.documentElement.appendChild(this.head);
      this.documentElement.appendChild(this.body);
      this.activeElement = this.body;
      this.defaultView = globalThis;
    }
    createElement(tag) {
      const el = new FakeElement(tag);
      el.ownerDocument = this;
      return el;
    }
    createElementNS(_ns, tag) {
      return this.createElement(tag);
    }
    createTextNode(text) {
      const t = new FakeText(text, 3, "#text");
      t.ownerDocument = this;
      return t;
    }
    createComment(text) {
      const c = new FakeText(text, 8, "#comment");
      c.ownerDocument = this;
      return c;
    }
    createDocumentFragment() {
      const f = new FakeNode(11, "#document-fragment");
      f.ownerDocument = this;
      return f;
    }
    querySelector(selector) {
      return this.documentElement.querySelector(selector);
    }
    querySelectorAll(selector) {
      return this.documentElement.querySelectorAll(selector);
    }
    createRange() {
      return {
        setStart() {},
        setEnd() {},
        collapse() {},
        selectNodeContents() {},
        getBoundingClientRect: () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }),
        getClientRects: () => [],
      };
    }
    createTreeWalker(rootNode, _whatToShow, filter) {
      const nodes = [];
      const walk = (n) => {
        for (const ch of n.childNodes) {
          if (ch.nodeType === 1) {
            const accepted =
              !filter ||
              (typeof filter === "function"
                ? filter(ch)
                : filter.acceptNode?.(ch)) === 1;
            if (accepted) nodes.push(ch);
            walk(ch);
          }
        }
      };
      walk(rootNode);
      let idx = -1;
      return {
        currentNode: rootNode,
        nextNode() {
          idx++;
          if (idx < nodes.length) {
            this.currentNode = nodes[idx];
            return nodes[idx];
          }
          return null;
        },
      };
    }
  }

  const doc = new FakeDocument();
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.document = doc;
  globalThis.window = globalThis;
  globalThis.addEventListener = (type, fn) => {
    let set = winListeners.get(type);
    if (!set) {
      set = new Set();
      winListeners.set(type, set);
    }
    set.add(fn);
  };
  globalThis.removeEventListener = (type, fn) => {
    winListeners.get(type)?.delete(fn);
  };
  globalThis.dispatchEvent = (event) => {
    const set = winListeners.get(event?.type);
    if (set) for (const fn of [...set]) fn.call(globalThis, event);
    return true;
  };
  globalThis.Node = FakeNode;
  globalThis.Element = FakeElement;
  globalThis.HTMLElement = FakeElement;
  globalThis.HTMLIFrameElement = FakeElement;
  globalThis.HTMLInputElement = FakeElement;
  globalThis.HTMLTextAreaElement = FakeElement;
  globalThis.HTMLSelectElement = FakeElement;
  globalThis.HTMLButtonElement = FakeElement;
  globalThis.HTMLAnchorElement = FakeElement;
  globalThis.SVGElement = FakeElement;
  globalThis.DocumentFragment = FakeNode;
  globalThis.ShadowRoot = class ShadowRoot extends FakeNode {};
  globalThis.Event = class FakeEvent {
    constructor(type) {
      this.type = type;
    }
    preventDefault() {}
    stopPropagation() {}
  };
  globalThis.MouseEvent = globalThis.Event;
  globalThis.KeyboardEvent = globalThis.Event;
  globalThis.NodeFilter = {
    SHOW_ELEMENT: 1,
    FILTER_ACCEPT: 1,
    FILTER_REJECT: 2,
    FILTER_SKIP: 3,
  };
  globalThis.CSS = { escape: (s) => String(s) };
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  globalThis.MutationObserver = class {
    observe() {}
    disconnect() {}
  };
  globalThis.requestAnimationFrame = (cb) => {
    const id = setTimeout(() => cb(Date.now()), 0);
    id.unref?.();
    return id;
  };
  globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
  globalThis.getComputedStyle = () => ({ getPropertyValue: () => "" });
  globalThis.getSelection = () => ({
    removeAllRanges() {},
    addRange() {},
    rangeCount: 0,
  });
  const OrigMessageChannel = globalThis.MessageChannel;
  globalThis.MessageChannel = class FakeMessageChannel {
    constructor() {
      this.port1 = { onmessage: null, close() {}, unref() {} };
      this.port2 = {
        postMessage: (data) => setImmediate(() => this.port1.onmessage?.({ data })),
        close() {},
        unref() {},
      };
    }
  };
  doc.__restoreMessageChannel = () => {
    if (OrigMessageChannel) globalThis.MessageChannel = OrigMessageChannel;
  };
  return doc;
}

let tempDir;
let mod;
let doc;
let unregisterHost;
let fetchUrls = [];

before(async () => {
  doc = installDomShim();
  const handleLocalApi = async (url) => {
    fetchUrls.push(String(url));
    return {
      ok: true,
      status: 200,
      headers: new Headers({ "content-type": "image/png" }),
      arrayBuffer: async () => new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]).buffer,
      blob: async () => new Blob([new Uint8Array([137, 80, 78, 71])], { type: "image/png" }),
    };
  };

  tempDir = await mkdtemp(join(tmpdir(), "youjula-ctx-test-"));
  const outFile = join(tempDir, "bundle.mjs");
  const stubPlugin = {
    name: "stub-obsidian-and-xyflow",
    setup(build) {
      build.onResolve({ filter: /^obsidian$/ }, () => ({
        path: "obsidian",
        namespace: "stub-obsidian",
      }));
      build.onLoad({ filter: /.*/, namespace: "stub-obsidian" }, () => ({
        contents: `export class Plugin {} export async function requestUrl() { throw Error("stub"); }`,
        loader: "js",
      }));
      build.onResolve({ filter: /^@xyflow\/react$/ }, () => ({
        path: "xyflow",
        namespace: "stub-xyflow",
      }));
      build.onLoad({ filter: /.*/, namespace: "stub-xyflow" }, () => ({
        contents: `
          export const Position = { Top: "top", Bottom: "bottom", Left: "left", Right: "right" };
          export function Handle() { return null; }
          export function NodeResizeControl() { return null; }
          export function NodeResizer() { return null; }
          export function NodeToolbar({ children, isVisible }) { return isVisible ? children : null; }
          export function ReactFlow() { return null; }
          export function ReactFlowProvider({ children }) { return children; }
          export function Background() { return null; }
          export function MiniMap() { return null; }
          export function Panel({ children }) { return children; }
          export function BaseEdge() { return null; }
          export function EdgeLabelRenderer({ children }) { return children; }
          export function getBezierPath() { return ["M0,0", 0, 0]; }
          export function useReactFlow() { return {}; }
          export function useUpdateNodeInternals() { return () => {}; }
          export function useViewport() { return { x: 0, y: 0, zoom: 1 }; }
        `,
        loader: "js",
      }));
      build.onResolve({ filter: /^@tiptap\/react$/ }, () => ({
        path: "tiptap-react",
        namespace: "stub-tiptap",
      }));
      build.onLoad({ filter: /.*/, namespace: "stub-tiptap" }, () => ({
        resolveDir: root,
        contents: `
          import * as React from "react";
          export function useEditor(opts) {
            return React.useMemo(() => ({
              isDestroyed: false,
              isActive: () => false,
              getAttributes: () => ({}),
              getJSON: () => ({ type: "doc", content: [] }),
              commands: { focus: () => true, setContent: () => true },
              chain: () => ({ focus: () => ({ run: () => true }) }),
              setEditable: () => {},
              on: () => {},
              off: () => {},
            }), []);
          }
          export function EditorContent() { return React.createElement("div", { className: "tiptap-stub" }); }
        `,
        loader: "js",
      }));
    },
  };

  await esbuild.build({
    stdin: {
      contents: `
        import * as React from "react";
        export { React };
        export { registerHostRuntime } from ${JSON.stringify(resolve(root, "src/shared/index.ts"))};
        export { memo, act, useState } from "react";
        export { createRoot } from "react-dom/client";
        export {
          WorkspaceContext,
          useWorkspace,
          useWorkspaceHandle,
          useWorkspaceSelector,
          shallowEqual,
          peekCardDraft,
        } from ${JSON.stringify(resolve(root, "src/core/frontend/application/context.tsx"))};
        export { Workspace } from ${JSON.stringify(resolve(root, "src/core/frontend/application/workspace.ts"))};
        export { EditableCardTitle } from ${JSON.stringify(resolve(root, "src/core/frontend/features/EditableCardTitle.tsx"))};
        export { NoteCard } from ${JSON.stringify(resolve(root, "src/core/frontend/features/NoteCard.tsx"))};
        export { ChecklistCard } from ${JSON.stringify(resolve(root, "src/core/frontend/features/ChecklistCard.tsx"))};
        export { LinkCard } from ${JSON.stringify(resolve(root, "src/core/frontend/features/LinkCard.tsx"))};
        export { ImageCard, ImageReader } from ${JSON.stringify(resolve(root, "src/core/frontend/features/ImageCard.tsx"))};
        export { MediaCard, MediaReader } from ${JSON.stringify(resolve(root, "src/core/frontend/features/MediaCard.tsx"))};
        export { DocumentCard, DocumentReader } from ${JSON.stringify(resolve(root, "src/core/frontend/features/DocumentCard.tsx"))};
        export { SubBoardCard } from ${JSON.stringify(resolve(root, "src/core/frontend/features/SubBoardCard.tsx"))};
        export { LiveFrameCard } from ${JSON.stringify(resolve(root, "src/core/frontend/features/LiveFrameCard.tsx"))};
        export { FrameCard } from ${JSON.stringify(resolve(root, "src/core/frontend/features/FrameCard.tsx"))};
        export { NoteRichEditor } from ${JSON.stringify(resolve(root, "src/core/frontend/features/NoteRichEditor.tsx"))};
        export { NoteFormatToolbar } from ${JSON.stringify(resolve(root, "src/core/frontend/features/NoteFormatToolbar.tsx"))};
        export { LinkToolsHost } from ${JSON.stringify(resolve(root, "src/core/frontend/adapters/reactflow/NodeControls.tsx"))};
        export { NodeExpansion, useNodeExpansion } from ${JSON.stringify(resolve(root, "src/core/frontend/features/NodeExpansion.tsx"))};
        export { NodeShell } from ${JSON.stringify(resolve(root, "src/core/frontend/features/nodes/NodeShell.tsx"))};
        export { refreshLink } from ${JSON.stringify(resolve(root, "src/core/frontend/application/linkImport.ts"))};
      `,
      resolveDir: root,
      loader: "tsx",
    },
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    jsx: "automatic",
    banner: {
      js: 'import { createRequire as __cr } from "node:module"; const require = __cr(import.meta.url);',
    },
    plugins: [stubPlugin],
    outfile: outFile,
  });

  mod = await import(pathToFileURL(outFile).href);
  unregisterHost = mod.registerHostRuntime(doc.body, handleLocalApi);
});

after(async () => {
  unregisterHost?.();
  doc?.__restoreMessageChannel?.();
  if (tempDir) await rm(tempDir, { recursive: true, force: true });
});

function buildFixtureWorkspace() {
  const w = new mod.Workspace();
  w.token = "tok-1";
  w.writable = true;
  w.active = "board-1";
  w.screen = "canvas";
  const boards = [
    { id: "board-1", title: "主画板", revision: 1 },
    { id: "sub-1", title: "子画板A", revision: 1, parentBoardId: "board-1" },
  ];
  const sources = [
    { id: "src-note", kind: "note", revision: 1, versionId: "ver-note" },
    { id: "src-other", kind: "note", revision: 1, versionId: "ver-other" },
    { id: "src-check", kind: "checklist", revision: 1, versionId: "ver-check" },
    { id: "src-link", kind: "link", revision: 1, versionId: "ver-link" },
    { id: "src-img", kind: "image", revision: 1, versionId: "ver-img" },
    { id: "src-vid", kind: "video", revision: 1, versionId: "ver-vid" },
    { id: "src-doc", kind: "document", revision: 1, versionId: "ver-doc" },
    { id: "src-live", kind: "live-frame", revision: 1, versionId: "ver-live" },
  ];
  const attSha = "a".repeat(64);
  const versions = [
    { id: "ver-note", sourceId: "src-note", title: "便签1", text: "原始便签正文" },
    { id: "ver-other", sourceId: "src-other", title: "无关便签", text: "无关正文" },
    { id: "ver-check", sourceId: "src-check", title: "清单1", text: "- [ ] 第一项" },
    {
      id: "ver-link",
      sourceId: "src-link",
      title: "示例网站",
      text: "https://example.com",
      link: {
        schemaVersion: 1,
        originalUrl: "https://example.com/article",
        title: "示例网站",
        description: "简介文本",
        siteName: "Example",
        status: "ready",
        quality: "complete",
      },
    },
    {
      id: "ver-img",
      sourceId: "src-img",
      title: "pic.png",
      text: "本地图片",
      attachmentId: attSha,
      file: { schemaVersion: 1, mime: "image/png", name: "pic.png", size: 128 },
    },
    {
      id: "ver-vid",
      sourceId: "src-vid",
      title: "clip.mp4",
      text: "本地媒体",
      attachmentId: attSha,
      file: { schemaVersion: 1, mime: "video/mp4", name: "clip.mp4", size: 512 },
    },
    {
      id: "ver-doc",
      sourceId: "src-doc",
      title: "notes.txt",
      text: "文本文档",
      attachmentId: attSha,
      file: { schemaVersion: 1, mime: "text/plain", name: "notes.txt", size: 64 },
    },
    {
      id: "ver-live",
      sourceId: "src-live",
      title: "实时文件",
      text: JSON.stringify({ v: 1, format: "md", path: "notes/live.md" }),
    },
  ];
  const placements = [
    { id: "p-note", boardId: "board-1", sourceId: "src-note", x: 10, y: 10, w: 300, h: 200 },
    { id: "p-other", boardId: "board-1", sourceId: "src-other", x: 350, y: 10, w: 300, h: 200 },
    { id: "p-check", boardId: "board-1", sourceId: "src-check", x: 10, y: 240, w: 300, h: 220 },
    { id: "p-link", boardId: "board-1", sourceId: "src-link", x: 350, y: 240, w: 340, h: 220 },
    { id: "p-img", boardId: "board-1", sourceId: "src-img", x: 10, y: 500, w: 300, h: 220 },
    { id: "p-vid", boardId: "board-1", sourceId: "src-vid", x: 350, y: 500, w: 300, h: 220 },
    { id: "p-doc", boardId: "board-1", sourceId: "src-doc", x: 700, y: 10, w: 340, h: 224 },
    { id: "p-live", boardId: "board-1", sourceId: "src-live", x: 700, y: 260, w: 400, h: 300 },
    { id: "p-sub", boardId: "board-1", sourceId: "", subBoardId: "sub-1", x: 700, y: 580, w: 204, h: 128 },
    {
      id: "p-frame",
      boardId: "board-1",
      sourceId: "",
      x: 1050,
      y: 10,
      w: 360,
      h: 400,
      frame: { schemaVersion: 1, title: "自由分组", layout: "free" },
    },
    {
      id: "p-col",
      boardId: "board-1",
      sourceId: "",
      x: 1450,
      y: 10,
      w: 360,
      h: 500,
      frame: { schemaVersion: 1, title: "分栏列", layout: "column" },
    },
  ];
  w.state = { boards, placements, sources, versions, views: [], relations: [] };
  return w;
}

async function mountNode(element) {
  const host = doc.createElement("div");
  host.className = "youjula-workbench-root";
  doc.body.appendChild(host);
  const rootHandle = mod.createRoot(host);
  await mod.act(async () => {
    rootHandle.render(element);
  });
  return {
    host,
    unmount: async () => {
      await mod.act(async () => {
        rootHandle.unmount();
      });
      host.remove();
    },
  };
}

test("useWorkspaceHandle / useWorkspaceSelector / peekCardDraft stability and zero draft mutation", async () => {
  const w = buildFixtureWorkspace();
  let handleRenders = 0;
  let selRenders = 0;

  function HandleReader() {
    handleRenders++;
    const handle = mod.useWorkspaceHandle();
    return mod.React.createElement("span", { "data-testid": "handle" }, handle.active);
  }
  function TokenSelector() {
    selRenders++;
    const slice = mod.useWorkspaceSelector(
      (ws) => ({ token: ws.token, writable: ws.writable }),
      mod.shallowEqual,
    );
    return mod.React.createElement("span", { "data-testid": "sel" }, `${slice.token}:${slice.writable}`);
  }

  const noteCard = w.cards.find((c) => c.id === "p-note");
  assert.equal(w.drafts.has(noteCard.sourceId), false);
  const peeked = mod.peekCardDraft(w, noteCard);
  assert.deepEqual(peeked, { value: "原始便签正文", dirty: false });
  assert.equal(w.drafts.has(noteCard.sourceId), false, "peekCardDraft must not mutate w.drafts");

  // Clean stale draft in cache should defer to card.text/card.sourceRevision
  w.drafts.set(noteCard.sourceId, { value: "旧缓存", dirty: false, revision: 1 });
  const updatedCard = { ...noteCard, text: "磁盘新文本", sourceRevision: 2 };
  assert.deepEqual(mod.peekCardDraft(w, updatedCard), { value: "磁盘新文本", dirty: false });
  w.drafts.delete(noteCard.sourceId);

  const mounted = await mountNode(
    mod.React.createElement(
      mod.WorkspaceContext.Provider,
      { value: w },
      mod.React.createElement(HandleReader),
      mod.React.createElement(TokenSelector),
    ),
  );
  assert.equal(handleRenders, 1);
  assert.equal(selRenders, 1);

  // Unrelated notifications should trigger 0 re-renders on both handle and selector
  await mod.act(async () => {
    w.status = "正在同步";
    w.selected = ["p-other"];
    w.busy = true;
    w.notify();
    w.notify();
  });
  assert.equal(handleRenders, 1);
  assert.equal(selRenders, 1);

  // Subscribed field change triggers selector only, never handle
  await mod.act(async () => {
    w.token = "tok-2";
    w.notify();
  });
  assert.equal(handleRenders, 1);
  assert.equal(selRenders, 2);
  assert.equal(mounted.host.querySelector('[data-testid="sel"]')?.textContent, "tok-2:true");

  await mounted.unmount();
});

test("card presenters stay memo-isolated against unrelated updates and structuredClone refresh", async () => {
  const w = buildFixtureWorkspace();
  const cardsById = new Map(w.cards.map((c) => [c.id, c]));
  const otherCard = cardsById.get("p-other");

  const counts = {
    note: 0,
    checklist: 0,
    link: 0,
    image: 0,
    media: 0,
    doc: 0,
    subboard: 0,
    live: 0,
    frame: 0,
    colFrame: 0,
    title: 0,
    editor: 0,
    toolbar: 0,
    toolsHost: 0,
    expansionChild: 0,
  };

  const wrap = (key, Comp, extraProps = {}) =>
    mod.memo(function Wrapped({ card }) {
      counts[key]++;
      return mod.React.createElement(Comp, { card, ...extraProps });
    });

  const MemoNote = wrap("note", mod.NoteCard);
  const MemoChecklist = wrap("checklist", mod.ChecklistCard);
  const MemoLink = wrap("link", mod.LinkCard);
  const MemoImage = wrap("image", mod.ImageCard);
  const MemoMedia = wrap("media", mod.MediaCard);
  const MemoDoc = wrap("doc", mod.DocumentCard);
  const MemoSubBoard = wrap("subboard", mod.SubBoardCard);
  const MemoLive = wrap("live", mod.LiveFrameCard);
  const MemoFrame = wrap("frame", mod.FrameCard);
  const MemoColFrame = wrap("colFrame", mod.FrameCard);
  const MemoTitle = wrap("title", mod.EditableCardTitle);
  const MemoEditor = wrap("editor", mod.NoteRichEditor);
  const MemoToolsHost = mod.memo(function WrappedToolsHost({ cardId }) {
    counts.toolsHost++;
    return mod.React.createElement(
      mod.LinkToolsHost,
      { visible: false, cardId },
      mod.React.createElement("span", null, "tools"),
    );
  });
  const MemoExpansionChild = mod.memo(function ExpansionChild() {
    counts.expansionChild++;
    return mod.React.createElement("span", { "data-testid": "exp-child" }, "ok");
  });

  const fakeEditor = {
    isActive: () => false,
    getAttributes: () => ({}),
    commands: { focus: () => true },
    chain: () => ({ focus: () => ({ toggleBold: () => ({ run: () => true }) }) }),
  };
  const MemoToolbar = mod.memo(function WrappedToolbar() {
    counts.toolbar++;
    return mod.React.createElement(mod.NoteFormatToolbar, {
      editor: fakeEditor,
      cardId: "p-note",
      mode: "dialog-inline",
      popover: null,
      onSetPopover: () => {},
    });
  });

  const shellState = { phase: "idle", dirty: false, readonly: false, workspaceAttention: false };

  const mounted = await mountNode(
    mod.React.createElement(
      mod.WorkspaceContext.Provider,
      { value: w },
      mod.React.createElement(
        mod.NodeExpansion,
        null,
        mod.React.createElement(MemoExpansionChild),
        mod.React.createElement(
          mod.NodeShell,
          { id: "p-note", kind: "note", state: shellState, editable: true },
          mod.React.createElement(MemoNote, { card: cardsById.get("p-note") }),
        ),
        mod.React.createElement(
          mod.NodeShell,
          { id: "p-check", kind: "checklist", state: shellState, editable: true },
          mod.React.createElement(MemoChecklist, { card: cardsById.get("p-check") }),
        ),
        mod.React.createElement(MemoLink, { card: cardsById.get("p-link") }),
        mod.React.createElement(MemoImage, { card: cardsById.get("p-img") }),
        mod.React.createElement(MemoMedia, { card: cardsById.get("p-vid") }),
        mod.React.createElement(MemoDoc, { card: cardsById.get("p-doc") }),
        mod.React.createElement(MemoSubBoard, { card: cardsById.get("p-sub") }),
        mod.React.createElement(MemoLive, { card: cardsById.get("p-live") }),
        mod.React.createElement(
          mod.NodeShell,
          { id: "p-frame", kind: "frame", state: shellState, editable: true },
          mod.React.createElement(MemoFrame, { card: cardsById.get("p-frame") }),
        ),
        mod.React.createElement(
          mod.NodeShell,
          { id: "p-col", kind: "frame", state: shellState, editable: true },
          mod.React.createElement(MemoColFrame, { card: cardsById.get("p-col") }),
        ),
        mod.React.createElement(MemoTitle, { card: cardsById.get("p-note") }),
        mod.React.createElement(MemoEditor, { card: cardsById.get("p-note") }),
        mod.React.createElement(MemoToolbar),
        mod.React.createElement(MemoToolsHost, { cardId: "p-link" }),
      ),
    ),
  );

  try {
    const baseline = { ...counts };
    for (const [k, v] of Object.entries(baseline)) {
      assert.equal(v, 1, `expected initial mount count=1 for ${k}`);
    }

    // Trigger unrelated selection, draft, title draft, status, busy, and structuredClone state refresh
    await mod.act(async () => {
      w.selected = ["p-other"];
      w.status = "处理中";
      w.edit(otherCard, "其他便签改动");
      w.editTitle(otherCard, "其他新标题");
      w.state = structuredClone(w.state);
      w.notify();
    });

    for (const [k, beforeVal] of Object.entries(baseline)) {
      assert.equal(counts[k], beforeVal, `component "${k}" punctured memo() on unrelated change`);
    }

    // Toggle busy separately: free FrameCard & all memo wrappers stay at 1;
    // column FrameCard updates its own "+" button disabled state via its internal selector.
    await mod.act(async () => {
      w.busy = true;
      w.notify();
    });
    for (const [k, beforeVal] of Object.entries(baseline)) {
      assert.equal(counts[k], beforeVal, `component "${k}" punctured memo() on busy toggle`);
    }
    const colAddBtn = mounted.host.querySelector(".yj-col-add");
    assert.ok(colAddBtn);
    assert.equal(colAddBtn.disabled, true, "column frame + button tracks w.busy");
  } finally {
    await mounted.unmount();
  }
});

test("subscribed fields re-render and update DOM accurately without silent misses", async () => {
  const w = buildFixtureWorkspace();
  const noteCard = w.cards.find((c) => c.id === "p-note");
  const checkCard = w.cards.find((c) => c.id === "p-check");
  const linkCard = w.cards.find((c) => c.id === "p-link");
  const liveCard = w.cards.find((c) => c.id === "p-live");
  const colCard = w.cards.find((c) => c.id === "p-col");

  const layoutCalls = [];
  w.layoutGesture = async (placements) => {
    layoutCalls.push(placements);
  };
  w.run = async () => ({
    commandId: "mock",
    generation: 0,
    status: "committed",
    revisions: {},
  });
  let resolveLinkApi;
  w.api = async (path) => {
    if (path === "link-preview") {
      return await new Promise((res) => {
        resolveLinkApi = res;
      });
    }
    return {};
  };

  let triggerExpand;
  function Harness() {
    const expand = mod.useNodeExpansion();
    triggerExpand = expand;
    const state = mod.useWorkspaceSelector((ws) => ws.state);
    void state;
    const cardsById = new Map(w.cards.map((c) => [c.id, c]));
    const shellState = { phase: "idle", dirty: false, readonly: false, workspaceAttention: false };
    return mod.React.createElement(
      mod.React.Fragment,
      null,
      mod.React.createElement(
        mod.NodeShell,
        { id: "p-note", kind: "note", state: shellState, editable: true },
        mod.React.createElement(mod.NoteCard, { card: cardsById.get("p-note") }),
      ),
      mod.React.createElement(
        mod.NodeShell,
        { id: "p-check", kind: "checklist", state: shellState, editable: true },
        mod.React.createElement(mod.ChecklistCard, { card: cardsById.get("p-check") }),
      ),
      mod.React.createElement(mod.LinkCard, {
        card: cardsById.get("p-link"),
        ToolsHost: mod.LinkToolsHost,
      }),
      mod.React.createElement(mod.LiveFrameCard, { card: cardsById.get("p-live") }),
      mod.React.createElement(
        mod.NodeShell,
        { id: "p-col", kind: "frame", state: shellState, editable: true },
        mod.React.createElement(mod.FrameCard, { card: cardsById.get("p-col") }),
      ),
    );
  }

  const mounted = await mountNode(
    mod.React.createElement(
      mod.WorkspaceContext.Provider,
      { value: w },
      mod.React.createElement(mod.NodeExpansion, null, mod.React.createElement(Harness)),
    ),
  );

  try {
    // 1) NoteCard own draft edit updates DOM & dirty badge
    await mod.act(async () => {
      w.edit(noteCard, "更新后的便签内容");
    });
    assert.ok(mounted.host.textContent.includes("更新后的便签内容"));
    assert.ok(mounted.host.textContent.includes("未保存"));

    // 2) ChecklistCard own external update updates progress + deferred height retries when w.busy clears
    w.busy = true;
    await mod.act(async () => {
      const nextText = "- [x] 第一项\n- [ ] 第二项\n- [ ] 第三项\n- [ ] 第四项\n- [ ] 第五项\n- [ ] 第六项";
      w.drafts.delete(checkCard.sourceId);
      w.state = {
        ...w.state,
        sources: w.state.sources.map((s) =>
          s.id === checkCard.sourceId ? { ...s, revision: 2, versionId: "ver-check-2" } : s,
        ),
        versions: [
          ...w.state.versions,
          { id: "ver-check-2", sourceId: checkCard.sourceId, title: "清单1", text: nextText },
        ],
      };
      w.notify();
    });
    assert.ok(mounted.host.textContent.includes("1/6"));
    assert.equal(layoutCalls.length, 0, "must defer auto-height while busy=true");

    await mod.act(async () => {
      w.busy = false;
      w.notify();
    });
    assert.equal(layoutCalls.length, 1, "must retry deferred auto-height as soon as w.busy clears");

    // 3) EditableCardTitle inside NoteCard reacts to editTitle + error
    const titleBtn = mounted.host.querySelector('[aria-label="修改标题"]');
    assert.ok(titleBtn);
    await mod.act(async () => {
      titleBtn.click();
    });
    await mod.act(async () => {
      w.editTitle(noteCard, "改名后便签");
      w.titleDraft(noteCard).error = "标题冲突";
      w.notify();
    });
    assert.equal(mounted.host.querySelector('[aria-label="便签标题"]')?.value, "改名后便签");
    assert.equal(mounted.host.querySelector(".yj-card-title-error")?.textContent, "标题冲突");

    // 4) LinkCard isLinkRefreshing updates status DOM while request is pending
    let refreshPromise;
    await mod.act(async () => {
      refreshPromise = mod.refreshLink(w, linkCard, true, "manual");
    });
    assert.ok(mounted.host.textContent.includes("正在获取预览…"));
    await mod.act(async () => {
      resolveLinkApi?.({ ...linkCard.link, title: "刷新后标题" });
      await refreshPromise;
    });

    // 5) FrameCard column count updates when a placement enters the column
    assert.equal(mounted.host.querySelector(".yj-col-count")?.textContent, "0");
    await mod.act(async () => {
      w.state = {
        ...w.state,
        placements: w.state.placements.map((p) =>
          p.id === "p-note" ? { ...p, frameId: colCard.id } : p,
        ),
      };
      w.notify();
    });
    assert.equal(mounted.host.querySelector(".yj-col-count")?.textContent, "1");

    // 6) LiveFrameCard reacts to writable change
    await mod.act(async () => {
      w.writable = false;
      w.selected = [liveCard.id];
      w.notify();
    });
    assert.equal(mounted.host.querySelector('[aria-label="编辑原文件源码"]'), null);
    await mod.act(async () => {
      w.writable = true;
      w.notify();
    });

    // 7) NodeExpansion stays live while open and updates when edited
    // (NodeExpansion portals into hostPortalRoot() = document.body)
    const dummyTrigger = doc.createElement("button");
    await mod.act(async () => {
      triggerExpand(noteCard.id, dummyTrigger);
    });
    assert.ok(doc.querySelector(".node-dialog"));
    await mod.act(async () => {
      w.writable = false;
      w.edit(noteCard, "展开态实时同步正文");
      w.drafts.delete(noteCard.sourceId);
      w.state = {
        ...w.state,
        sources: w.state.sources.map((s) =>
          s.id === noteCard.sourceId ? { ...s, revision: 2, versionId: "ver-note-2" } : s,
        ),
        versions: [
          ...w.state.versions,
          { id: "ver-note-2", sourceId: noteCard.sourceId, title: "便签1", text: "展开态实时同步正文" },
        ],
      };
      w.notify();
    });
    assert.ok(doc.body.textContent.includes("展开态实时同步正文"));
    await mod.act(async () => {
      w.writable = true;
      triggerExpand(null, dummyTrigger);
    });

    // 8) LinkCard selected toolbar reacts to writable/busy
    await mod.act(async () => {
      w.selected = [linkCard.id];
      w.notify();
    });
    const fitBtn = () => mounted.host.querySelector(".link-fit");
    assert.ok(fitBtn());
    assert.equal(fitBtn().disabled, false);
    await mod.act(async () => {
      w.busy = true;
      w.notify();
    });
    assert.equal(fitBtn().disabled, true);
    await mod.act(async () => {
      w.busy = false;
      w.notify();
    });
    assert.equal(fitBtn().disabled, false);
  } finally {
    await mounted.unmount();
  }
});

test("token-bound readers (ImageReader, MediaReader, DocumentCard, DocumentReader, SubBoardCard) react to token arrival", async () => {
  const w = buildFixtureWorkspace();
  w.token = "";
  fetchUrls = [];
  const byId = new Map(w.cards.map((c) => [c.id, c]));
  const subWithCover = {
    ...byId.get("p-sub"),
    subBoardStats: {
      cardCount: 1,
      subBoardCount: 0,
      icon: "folder",
      accent: "indigo",
      coverStyle: "full",
      coverAttachmentId: "b".repeat(64),
      missing: false,
    },
  };
  const docCompact = {
    ...byId.get("p-doc"),
    id: "p-doc-txt",
    attachmentId: "c".repeat(64),
    file: { schemaVersion: 1, mime: "text/plain", name: "a.txt", size: 32 },
  };
  const mediaCard = {
    ...byId.get("p-vid"),
    attachmentId: "d".repeat(64),
  };
  const imgCard = {
    ...byId.get("p-img"),
    attachmentId: "e".repeat(64),
  };

  const mounted = await mountNode(
    mod.React.createElement(
      mod.WorkspaceContext.Provider,
      { value: w },
      mod.React.createElement(mod.ImageReader, { card: imgCard }),
      mod.React.createElement(mod.MediaReader, { card: mediaCard }),
      mod.React.createElement(mod.DocumentCard, { card: docCompact }),
      mod.React.createElement(mod.DocumentReader, { card: docCompact }),
      mod.React.createElement(mod.SubBoardCard, { card: subWithCover }),
    ),
  );

  // When token transitions from "" -> "tok-live", all token-bound readers must re-run effects
  fetchUrls = [];
  await mod.act(async () => {
    w.token = "tok-live";
    w.notify();
  });
  assert.ok(fetchUrls.length >= 4, `expected token arrival to trigger attachment/preview reads, got ${fetchUrls.length}`);

  await mounted.unmount();
});
