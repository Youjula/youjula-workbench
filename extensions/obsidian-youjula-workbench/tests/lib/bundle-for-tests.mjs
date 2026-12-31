// Shared esbuild helper for property tests: bundles TypeScript entrypoints into
// a temp dir (Node ESM) with a minimal `obsidian` stub, then imports them.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as esbuild from "esbuild";

export const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

const obsidianStub = {
  name: "stub-obsidian-and-views",
  setup(build) {
    build.onResolve({ filter: /^obsidian$/ }, () => ({ path: "obsidian", namespace: "stub-obsidian" }));
    build.onLoad({ filter: /.*/, namespace: "stub-obsidian" }, () => ({
      contents: `
        export class Plugin {}
        export class PluginSettingTab {}
        export class Setting {}
        export class App {}
        export class Notice {}
        export class TFile {}
        export class Component { load() {} unload() {} }
        export const MarkdownRenderer = { async render() {} };
        export async function requestUrl() { throw new Error("stub requestUrl"); }
        export function normalizePath(p) { return String(p).replace(/\\\\/g, "/").replace(/\\/+/g, "/").replace(/^\\/+|\\/+$/g, ""); }
      `,
      loader: "js",
    }));
    build.onResolve({ filter: /ObsidianWorkbench\.tsx$/ }, () => ({ path: "obsidian-workbench-stub", namespace: "stub-workbench" }));
    build.onLoad({ filter: /.*/, namespace: "stub-workbench" }, () => ({
      contents: `export function ObsidianWorkbench() { return null; }`,
      loader: "js",
    }));
  },
};

/**
 * @param {string} prefix temp-dir prefix
 * @param {Record<string, string>} entries name -> ESM source text re-exporting from absolute TS paths
 * @returns {Promise<{ mods: Record<string, any>, cleanup: () => Promise<void>, dir: string }>}
 */
export async function bundleForTests(prefix, entries) {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  const names = Object.keys(entries);
  await Promise.all(
    names.map((name) =>
      esbuild.build({
        stdin: { contents: entries[name], resolveDir: pluginRoot, loader: "ts" },
        bundle: true,
        platform: "node",
        format: "esm",
        target: "node22",
        jsx: "automatic",
        logLevel: "silent",
        plugins: [obsidianStub],
        outfile: join(dir, `${name}.mjs`),
      }),
    ),
  );
  const mods = {};
  for (const name of names) {
    mods[name] = await import(pathToFileURL(join(dir, `${name}.mjs`)).href);
  }
  return {
    mods,
    dir,
    cleanup: () => rm(dir, { recursive: true, force: true }),
  };
}

export const src = (rel) => JSON.stringify(resolve(pluginRoot, rel));

/** In-memory VaultPort (exists/mkdir/read/write/remove/trash/rename/list). */
export function createMemoryVaultPort() {
  const files = new Map();
  const dirs = new Set([""]);
  const norm = (p) => String(p).replaceAll("\\", "/").replace(/\/+/g, "/").replace(/^\/+|\/+$/g, "");
  const addParents = (p) => {
    const segs = norm(p).split("/");
    for (let i = 1; i < segs.length; i++) dirs.add(segs.slice(0, i).join("/"));
  };
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  const port = {
    files,
    async exists(p) {
      const k = norm(p);
      return files.has(k) || dirs.has(k);
    },
    async mkdir(p) {
      const k = norm(p);
      addParents(k + "/x");
    },
    async readText(p) {
      const k = norm(p);
      if (!files.has(k)) throw Error(`ENOENT ${k}`);
      return dec.decode(files.get(k));
    },
    async writeText(p, content) {
      const k = norm(p);
      addParents(k);
      files.set(k, enc.encode(content));
    },
    async readBinary(p) {
      const k = norm(p);
      if (!files.has(k)) throw Error(`ENOENT ${k}`);
      return new Uint8Array(files.get(k));
    },
    async writeBinary(p, data) {
      const k = norm(p);
      addParents(k);
      files.set(k, new Uint8Array(data));
    },
    async remove(p) {
      files.delete(norm(p));
    },
    async trash(p) {
      files.delete(norm(p));
    },
    async rename(from, to) {
      const a = norm(from);
      const b = norm(to);
      if (!files.has(a)) throw Error(`ENOENT ${a}`);
      addParents(b);
      files.set(b, files.get(a));
      files.delete(a);
    },
    async list(dir) {
      const d = norm(dir);
      const prefix = d ? d + "/" : "";
      const outFiles = [];
      const outFolders = new Set();
      for (const k of files.keys()) {
        if (!k.startsWith(prefix)) continue;
        const rest = k.slice(prefix.length);
        if (!rest.includes("/")) outFiles.push(k);
      }
      for (const k of dirs) {
        if (!k || !k.startsWith(prefix)) continue;
        const rest = k.slice(prefix.length);
        if (rest && !rest.includes("/")) outFolders.add(k);
      }
      return { files: outFiles, folders: [...outFolders] };
    },
    async rmdir(dir) {
      dirs.delete(norm(dir));
    },
  };
  return port;
}
