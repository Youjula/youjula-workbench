import {
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rm,
  rmdir,
  rename,
  writeFile,
} from "node:fs/promises";
import { dirname, resolve } from "node:path";
import * as esbuild from "esbuild";
import { assertSafeVaultPaths, isWithinDir } from "./protected-vaults.mjs";
export { assertDistinctBackupOutput } from "./protected-vaults.mjs";

export async function realpathNearest(targetPath) {
  let cur = resolve(targetPath);
  const tail = [];
  while (true) {
    try {
      const st = await lstat(cur);
      if (st.isSymbolicLink()) {
        throw Error(`拒绝符号链接或 Junction 路径：${cur}`);
      }
      const real = await realpath(cur);
      return tail.length ? resolve(real, ...tail.reverse()) : real;
    } catch (err) {
      if (err && err.code === "ENOENT") {
        const parent = dirname(cur);
        if (parent === cur) return resolve(targetPath);
        tail.push(cur.slice(parent.length).replace(/^[\\/]+/, ""));
        cur = parent;
        continue;
      }
      throw err;
    }
  }
}

export async function assertNotProductionVault(targetPath, allowProduction = false) {
  const paths = Array.isArray(targetPath) ? targetPath : [targetPath];
  assertSafeVaultPaths(paths, { allowProduction });
}

function normalizeRel(rel) {
  return String(rel ?? "")
    .replaceAll("\\", "/")
    .replace(/^\/+|\/+$/g, "");
}

async function resolveSafeTarget(rootReal, relPath, mustExist = false) {
  const norm = normalizeRel(relPath);
  if (
    !norm &&
    relPath !== "" &&
    relPath !== "."
  ) {
    throw Error(`非法相对路径：${String(relPath)}`);
  }
  const segs = norm ? norm.split("/").filter(Boolean) : [];
  for (const seg of segs) {
    if (seg === "." || seg === ".." || /[<>:"|?*\u0000-\u001f]/.test(seg)) {
      throw Error(`非法路径片段：${relPath}`);
    }
  }
  let cur = rootReal;
  for (let i = 0; i < segs.length; i++) {
    cur = resolve(cur, segs[i]);
    try {
      const st = await lstat(cur);
      if (st.isSymbolicLink()) {
        throw Error(`安全拦截：路径包含符号链接或 Junction：${cur}`);
      }
    } catch (err) {
      if (err && err.code === "ENOENT") {
        if (mustExist) throw err;
        break;
      }
      throw err;
    }
  }
  const full = segs.length ? resolve(rootReal, ...segs) : rootReal;
  const fullReal = await realpathNearest(full);
  if (!isWithinDir(rootReal, fullReal)) {
    throw Error(`路径逃逸出受控根目录：${relPath}`);
  }
  return full;
}

export async function createSafeNodeVaultPort(rootDir, opts = {}) {
  await realpathNearest(rootDir);
  const createIfMissing = opts.createIfMissing === true;
  if (createIfMissing) {
    await mkdir(rootDir, { recursive: true });
  }
  const rootStat = await lstat(rootDir);
  if (rootStat.isSymbolicLink()) {
    throw Error(`安全拦截：根目录不可为符号链接或 Junction：${rootDir}`);
  }
  if (!rootStat.isDirectory()) {
    throw Error(`根目录不是文件夹：${rootDir}`);
  }
  const rootReal = await realpath(rootDir);

  return {
    async exists(rel) {
      try {
        const full = await resolveSafeTarget(rootReal, rel, true);
        await lstat(full);
        return true;
      } catch (err) {
        if (err && err.code === "ENOENT") return false;
        throw err;
      }
    },
    async mkdir(rel) {
      const norm = normalizeRel(rel);
      if (!norm) return;
      const segs = norm.split("/").filter(Boolean);
      let cur = "";
      for (const seg of segs) {
        cur = cur ? `${cur}/${seg}` : seg;
        const full = await resolveSafeTarget(rootReal, cur, false);
        try {
          const st = await lstat(full);
          if (st.isSymbolicLink()) {
            throw Error(`安全拦截：目录为符号链接或 Junction：${full}`);
          }
          if (!st.isDirectory()) {
            throw Error(`期望目录但遇到文件：${cur}`);
          }
        } catch (err) {
          if (err && err.code === "ENOENT") {
            await mkdir(full);
          } else {
            throw err;
          }
        }
      }
    },
    async readText(rel) {
      const full = await resolveSafeTarget(rootReal, rel, true);
      return readFile(full, "utf8");
    },
    async writeText(rel, content) {
      const full = await resolveSafeTarget(rootReal, rel, false);
      const dirRel = normalizeRel(dirname(rel));
      if (dirRel && dirRel !== ".") {
        await this.mkdir(dirRel);
      }
      await writeFile(full, content, "utf8");
    },
    async readBinary(rel) {
      const full = await resolveSafeTarget(rootReal, rel, true);
      return new Uint8Array(await readFile(full));
    },
    async writeBinary(rel, data) {
      const full = await resolveSafeTarget(rootReal, rel, false);
      const dirRel = normalizeRel(dirname(rel));
      if (dirRel && dirRel !== ".") {
        await this.mkdir(dirRel);
      }
      await writeFile(full, data);
    },
    async remove(rel) {
      const full = await resolveSafeTarget(rootReal, rel, false);
      await rm(full, { force: true });
    },
    async rename(fromRel, toRel) {
      const fromFull = await resolveSafeTarget(rootReal, fromRel, true);
      const toFull = await resolveSafeTarget(rootReal, toRel, false);
      const dirRel = normalizeRel(dirname(toRel));
      if (dirRel && dirRel !== ".") {
        await this.mkdir(dirRel);
      }
      await rename(fromFull, toFull);
    },
    async list(rel) {
      const norm = normalizeRel(rel);
      const full = await resolveSafeTarget(rootReal, norm, true);
      const entries = await readdir(full, { withFileTypes: true });
      const files = [];
      const folders = [];
      for (const ent of entries) {
        const entryFull = resolve(full, ent.name);
        const st = await lstat(entryFull);
        if (st.isSymbolicLink()) {
          throw Error(`安全拦截：目录下存在符号链接或 Junction：${entryFull}`);
        }
        const childRel = norm ? `${norm}/${ent.name}` : ent.name;
        if (st.isDirectory()) folders.push(childRel);
        else if (st.isFile()) files.push(childRel);
      }
      return { files: files.sort(), folders: folders.sort() };
    },
    async rmdir(rel) {
      const full = await resolveSafeTarget(rootReal, rel, true);
      await rmdir(full);
    },
  };
}

export async function loadVaultBackupModule(pluginRoot) {
  const result = await esbuild.build({
    entryPoints: [resolve(pluginRoot, "src/modules/vault/index.ts")],
    bundle: true,
    write: false,
    platform: "node",
    format: "esm",
    target: "node22",
  });
  const code = result.outputFiles[0].text;
  const encoded = Buffer.from(code, "utf8").toString("base64");
  return import(`data:text/javascript;base64,${encoded}`);
}
