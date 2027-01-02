import { createHash } from "node:crypto";
import { existsSync, watch, type FSWatcher } from "node:fs";
import {
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  rmdir,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, extname, posix, relative, resolve, sep } from "node:path";
import { MAX_FILE_BYTES } from "../../../extensions/obsidian-youjula-workbench/src/core/domain.ts";
import type {
  DesktopFileChangeEvent,
  DesktopListedFile,
  DesktopStatResult,
  DesktopWorkspaceTree,
  WorkspaceConfigKind,
} from "../../src/shared/ipc-contract.ts";

const WINDOWS_RESERVED_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i;
const ILLEGAL_SEGMENT_CHARS_RE = /[<>:"|?*\x00-\x1f]/;
const WATCHED_EXTS = new Set(["md", "txt", "html", "htm", "svg", "csv", "json"]);
const INTERNAL_WRITE_TTL_MS = 1200;

export function detectWorkspaceConfig(rootPath: string): {
  configDir: ".youjula" | ".obsidian";
  kind: WorkspaceConfigKind;
} {
  const youjulaState = resolve(rootPath, ".youjula/plugins/youjula-workbench/state.json");
  if (existsSync(youjulaState)) {
    return { configDir: ".youjula", kind: "youjula" };
  }
  const obsidianState = resolve(rootPath, ".obsidian/plugins/youjula-workbench/state.json");
  const obsidianDir = resolve(rootPath, ".obsidian");
  if (existsSync(obsidianState) || existsSync(obsidianDir)) {
    return { configDir: ".obsidian", kind: "obsidian" };
  }
  return { configDir: ".youjula", kind: "youjula" };
}

export function normalizeSafeRelPath(raw: string, allowEmpty = false): string {
  if (typeof raw !== "string") {
    throw Error("Invalid workspace path.");
  }
  const trimmed = raw.replaceAll("\\", "/").replace(/^\/+|\/+$/g, "");
  if (!trimmed) {
    if (allowEmpty) return "";
    throw Error("Workspace relative path must not be empty.");
  }
  if (/^[A-Za-z]:/.test(trimmed) || trimmed.includes("//")) {
    throw Error(`Unsafe workspace relative path: ${raw}`);
  }
  const segments = trimmed.split("/");
  for (const seg of segments) {
    if (
      !seg ||
      seg === "." ||
      seg === ".." ||
      ILLEGAL_SEGMENT_CHARS_RE.test(seg) ||
      seg.endsWith(".") ||
      seg.endsWith(" ") ||
      WINDOWS_RESERVED_RE.test(seg)
    ) {
      throw Error(`Unsafe path segment in workspace path: ${raw}`);
    }
  }
  return segments.join("/");
}

function isSkippedWalkSegment(seg: string): boolean {
  const lower = seg.toLowerCase();
  return seg.startsWith(".") || lower === "node_modules" || lower === "回收站";
}

export class WorkspaceSandbox {
  readonly rootRealPath: string;
  readonly configDir: ".youjula" | ".obsidian";
  readonly kind: WorkspaceConfigKind;
  private watcher: FSWatcher | null = null;
  private watchTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private recentInternalWrites = new Map<string, { at: number; sha256: string | null }>();

  private constructor(
    rootRealPath: string,
    configDir: ".youjula" | ".obsidian",
    kind: WorkspaceConfigKind,
  ) {
    this.rootRealPath = rootRealPath;
    this.configDir = configDir;
    this.kind = kind;
  }

  static async open(absDir: string): Promise<WorkspaceSandbox> {
    await mkdir(absDir, { recursive: true });
    const real = await realpath(absDir);
    const info = await stat(real);
    if (!info.isDirectory()) {
      throw Error(`Workspace target is not a directory: ${absDir}`);
    }
    const { configDir, kind } = detectWorkspaceConfig(real);
    await mkdir(resolve(real, configDir, "plugins/youjula-workbench"), { recursive: true });
    return new WorkspaceSandbox(real, configDir, kind);
  }

  private isInsideRoot(candidateReal: string): boolean {
    if (process.platform === "win32") {
      const rootLower = this.rootRealPath.toLowerCase();
      const candLower = candidateReal.toLowerCase();
      return candLower === rootLower || candLower.startsWith(rootLower + sep);
    }
    return candidateReal === this.rootRealPath || candidateReal.startsWith(this.rootRealPath + sep);
  }

  async resolveContained(relPath: string, allowEmpty = false): Promise<{ norm: string; abs: string }> {
    const norm = normalizeSafeRelPath(relPath, allowEmpty);
    const abs = norm ? resolve(this.rootRealPath, ...norm.split("/")) : this.rootRealPath;
    if (!this.isInsideRoot(abs)) {
      throw Error(`Path escapes workspace root: ${relPath}`);
    }
    let probe = abs;
    while (true) {
      try {
        const ls = await lstat(probe);
        if (ls.isSymbolicLink()) {
          const targetReal = await realpath(probe);
          if (!this.isInsideRoot(targetReal)) {
            throw Error(`Symlink escapes workspace root: ${relPath}`);
          }
        }
        const ancestorReal = await realpath(probe);
        if (!this.isInsideRoot(ancestorReal)) {
          throw Error(`Resolved ancestor escapes workspace root: ${relPath}`);
        }
        break;
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
          const parent = dirname(probe);
          if (parent === probe) break;
          probe = parent;
          continue;
        }
        throw err;
      }
    }
    return { norm, abs };
  }

  private markInternalWrite(normRel: string, payload?: string | Uint8Array): void {
    const now = Date.now();
    const sha256 =
      payload !== undefined
        ? createHash("sha256").update(payload).digest("hex")
        : null;
    this.recentInternalWrites.set(normRel.toLowerCase(), { at: now, sha256 });
    if (this.recentInternalWrites.size > 256) {
      for (const [k, rec] of this.recentInternalWrites) {
        if (now - rec.at > INTERNAL_WRITE_TTL_MS * 2) this.recentInternalWrites.delete(k);
      }
    }
  }

  private async isInternalWriteEcho(normRel: string): Promise<boolean> {
    const key = normRel.toLowerCase();
    const rec = this.recentInternalWrites.get(key);
    if (!rec) return false;
    if (Date.now() - rec.at > INTERNAL_WRITE_TTL_MS) {
      this.recentInternalWrites.delete(key);
      return false;
    }
    if (!rec.sha256) {
      // Deletion / rename echo within TTL when file is absent
      const exists = await this.exists(normRel);
      return !exists;
    }
    try {
      const { abs } = await this.resolveContained(normRel);
      const buf = await readFile(abs);
      const diskHash = createHash("sha256").update(buf).digest("hex");
      return diskHash === rec.sha256;
    } catch {
      return false;
    }
  }

  async exists(relPath: string): Promise<boolean> {
    const { abs } = await this.resolveContained(relPath, true);
    try {
      await stat(abs);
      return true;
    } catch {
      return false;
    }
  }

  async mkdir(relPath: string): Promise<void> {
    const { abs } = await this.resolveContained(relPath, true);
    await mkdir(abs, { recursive: true });
  }

  async stat(relPath: string): Promise<DesktopStatResult | null> {
    const { abs } = await this.resolveContained(relPath, true);
    try {
      const st = await stat(abs);
      if (st.isDirectory()) return { type: "folder", mtime: st.mtimeMs, size: st.size };
      if (st.isFile()) return { type: "file", mtime: st.mtimeMs, size: st.size };
      return null;
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return null;
      throw err;
    }
  }

  async readText(relPath: string): Promise<string> {
    const { abs } = await this.resolveContained(relPath);
    const st = await stat(abs);
    if (st.size > MAX_FILE_BYTES) {
      throw Error("File exceeds the 32 MiB safety limit.");
    }
    return await readFile(abs, "utf8");
  }

  async writeText(relPath: string, content: string): Promise<void> {
    const bytes = Buffer.byteLength(content, "utf8");
    if (bytes > MAX_FILE_BYTES) {
      throw Error("Text payload exceeds the 32 MiB safety limit.");
    }
    const { norm, abs } = await this.resolveContained(relPath);
    await mkdir(dirname(abs), { recursive: true });
    this.markInternalWrite(norm, content);
    await writeFile(abs, content, "utf8");
  }

  async readBinary(relPath: string): Promise<Uint8Array> {
    const { abs } = await this.resolveContained(relPath);
    const st = await stat(abs);
    if (st.size > MAX_FILE_BYTES) {
      throw Error("Attachment exceeds the 32 MiB safety limit.");
    }
    const buf = await readFile(abs);
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }

  async writeBinary(relPath: string, data: Uint8Array): Promise<void> {
    if (data.byteLength > MAX_FILE_BYTES) {
      throw Error("Attachment exceeds the 32 MiB safety limit.");
    }
    const { norm, abs } = await this.resolveContained(relPath);
    await mkdir(dirname(abs), { recursive: true });
    this.markInternalWrite(norm, data);
    await writeFile(abs, data);
  }

  async list(relDir: string): Promise<{ files: string[]; folders: string[] }> {
    const { norm, abs } = await this.resolveContained(relDir, true);
    try {
      const entries = await readdir(abs, { withFileTypes: true });
      const files: string[] = [];
      const folders: string[] = [];
      for (const ent of entries) {
        const childRel = norm ? `${norm}/${ent.name}` : ent.name;
        if (ent.isDirectory()) folders.push(childRel);
        else if (ent.isFile()) files.push(childRel);
      }
      files.sort();
      folders.sort();
      return { files, folders };
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
        return { files: [], folders: [] };
      }
      throw err;
    }
  }

  async listRecursive(
    extensions: readonly string[],
    scope?: { directory: string; extraPaths?: readonly string[] },
  ): Promise<DesktopListedFile[]> {
    const wanted = new Set(extensions.map((e) => e.replace(/^\./, "").toLowerCase()));
    const results = new Map<string, DesktopListedFile>();

    const addIfMatch = async (rel: string) => {
      let resolved: { norm: string; abs: string };
      try {
        resolved = await this.resolveContained(rel);
      } catch {
        return;
      }
      const ext = extname(resolved.norm).slice(1).toLowerCase();
      if (!wanted.has(ext)) return;
      try {
        const st = await stat(resolved.abs);
        if (!st.isFile()) return;
        results.set(resolved.norm.toLowerCase(), {
          path: resolved.norm,
          ext,
          name: basename(resolved.norm),
          mtime: st.mtimeMs,
          size: st.size,
        });
      } catch {
        // File disappeared concurrently.
      }
    };

    const walk = async (relDir: string) => {
      let resolved: { norm: string; abs: string };
      try {
        resolved = await this.resolveContained(relDir, true);
      } catch {
        return;
      }
      let entries;
      try {
        entries = await readdir(resolved.abs, { withFileTypes: true });
      } catch {
        return;
      }
      for (const ent of entries) {
        if (isSkippedWalkSegment(ent.name)) continue;
        const childRel = resolved.norm ? `${resolved.norm}/${ent.name}` : ent.name;
        if (ent.isDirectory()) {
          await walk(childRel);
        } else if (ent.isFile()) {
          const ext = extname(ent.name).slice(1).toLowerCase();
          if (!wanted.has(ext)) continue;
          try {
            const st = await stat(resolve(resolved.abs, ent.name));
            if (st.isFile()) {
              results.set(childRel.toLowerCase(), {
                path: childRel,
                ext,
                name: ent.name,
                mtime: st.mtimeMs,
                size: st.size,
              });
            }
          } catch {
            // Skip unreadable entry.
          }
        }
      }
    };

    if (scope) {
      const scopedDir = scope.directory.replaceAll("\\", "/").replace(/^\/+|\/+$/g, "");
      if (scopedDir) await walk(scopedDir);
      for (const extra of scope.extraPaths ?? []) {
        await addIfMatch(extra);
      }
    } else {
      await walk("");
    }

    return [...results.values()].sort((a, b) => b.mtime - a.mtime);
  }

  async listTree(): Promise<DesktopWorkspaceTree> {
    const folders: string[] = [];
    const files: DesktopListedFile[] = [];

    const walk = async (relDir: string) => {
      let resolved: { norm: string; abs: string };
      try {
        resolved = await this.resolveContained(relDir, true);
      } catch {
        return;
      }
      let entries;
      try {
        entries = await readdir(resolved.abs, { withFileTypes: true });
      } catch {
        return;
      }
      for (const ent of entries) {
        if (isSkippedWalkSegment(ent.name)) continue;
        const childRel = resolved.norm ? `${resolved.norm}/${ent.name}` : ent.name;
        if (ent.isDirectory()) {
          folders.push(childRel);
          await walk(childRel);
        } else if (ent.isFile()) {
          try {
            const st = await stat(resolve(resolved.abs, ent.name));
            if (st.isFile()) {
              files.push({
                path: childRel,
                ext: extname(ent.name).slice(1).toLowerCase(),
                name: ent.name,
                mtime: st.mtimeMs,
                size: st.size,
              });
            }
          } catch {
            // Skip unreadable entry.
          }
        }
      }
    };

    await walk("");
    folders.sort((a, b) => a.localeCompare(b, "zh-Hans-CN"));
    files.sort((a, b) => a.path.localeCompare(b.path, "zh-Hans-CN"));
    return { folders, files };
  }

  async remove(relPath: string): Promise<void> {
    const { norm, abs } = await this.resolveContained(relPath);
    this.markInternalWrite(norm);
    try {
      await unlink(abs);
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err;
    }
  }

  async trash(relPath: string): Promise<void> {
    const { norm, abs } = await this.resolveContained(relPath);
    let st;
    try {
      st = await stat(abs);
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return;
      throw err;
    }
    if (!st.isFile()) {
      throw Error("Only files may be moved to trash.");
    }
    const trashDir = resolve(this.rootRealPath, ".trash");
    await mkdir(trashDir, { recursive: true });
    const ext = extname(norm);
    const stem = basename(norm, ext);
    let candidate = resolve(trashDir, `${stem}${ext}`);
    let counter = 2;
    while (existsSync(candidate)) {
      candidate = resolve(trashDir, `${stem}-${counter}${ext}`);
      counter++;
    }
    this.markInternalWrite(norm);
    await rename(abs, candidate);
  }

  async rename(fromRel: string, toRel: string): Promise<void> {
    const from = await this.resolveContained(fromRel);
    const to = await this.resolveContained(toRel);
    if (from.abs === to.abs) return;
    await mkdir(dirname(to.abs), { recursive: true });
    this.markInternalWrite(from.norm);
    this.markInternalWrite(to.norm);
    await rename(from.abs, to.abs);
  }

  async rmdir(relDir: string): Promise<void> {
    const { abs } = await this.resolveContained(relDir);
    try {
      await rmdir(abs);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code !== "ENOENT" && code !== "ENOTEMPTY") throw err;
    }
  }

  startWatching(onChange: (ev: DesktopFileChangeEvent) => void): void {
    this.stopWatching();
    try {
      this.watcher = watch(this.rootRealPath, { recursive: true }, (_eventType, filename) => {
        if (!filename) return;
        const rel = posix.normalize(String(filename).replaceAll("\\", "/")).replace(/^\/+/, "");
        if (!rel || rel.startsWith("..")) return;
        const segs = rel.split("/");
        if (segs.some(isSkippedWalkSegment)) return;
        const ext = extname(rel).slice(1).toLowerCase();
        if (!WATCHED_EXTS.has(ext)) return;

        const key = rel.toLowerCase();
        const prev = this.watchTimers.get(key);
        if (prev) clearTimeout(prev);
        this.watchTimers.set(
          key,
          setTimeout(() => {
            this.watchTimers.delete(key);
            void (async () => {
              if (await this.isInternalWriteEcho(rel)) return;
              const st = await this.stat(rel);
              onChange({ kind: st?.type === "file" ? "modify" : "delete", path: rel });
            })().catch(() => {});
          }, 160),
        );
      });
    } catch {
      // Recursive fs.watch is optional on unsupported filesystems.
    }
  }

  stopWatching(): void {
    for (const timer of this.watchTimers.values()) clearTimeout(timer);
    this.watchTimers.clear();
    try {
      this.watcher?.close();
    } catch {
      // Ignore close errors.
    }
    this.watcher = null;
  }

  relativeFromAbs(absFile: string): string | null {
    const rel = relative(this.rootRealPath, absFile);
    if (!rel || rel.startsWith("..") || resolve(this.rootRealPath, rel) !== resolve(absFile)) {
      return null;
    }
    return rel.replaceAll("\\", "/");
  }
}
