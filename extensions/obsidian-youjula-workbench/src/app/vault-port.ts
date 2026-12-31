import { normalizePath, type Plugin } from "obsidian";
import type { VaultPort } from "../modules/vault/index.ts";

function isHiddenVaultPath(normPath: string): boolean {
  return normPath.split("/").some((seg) => seg.startsWith("."));
}

export function createObsidianVaultPort(plugin: Plugin): VaultPort {
  const adapter = plugin.app.vault.adapter;
  const ensureOneFolder = async (norm: string): Promise<void> => {
    if (
      !isHiddenVaultPath(norm) &&
      !plugin.app.vault.getAbstractFileByPath(norm)
    ) {
      try {
        await plugin.app.vault.createFolder(norm);
        return;
      } catch {}
    }
    if (!(await adapter.exists(norm))) {
      await adapter.mkdir(norm);
    }
  };

  return {
    exists: (path) => adapter.exists(normalizePath(path)),
    mkdir: (path) => ensureOneFolder(normalizePath(path)),
    readText: (path) => adapter.read(normalizePath(path)),
    writeText: (path, content) => adapter.write(normalizePath(path), content),
    readBinary: async (path) =>
      new Uint8Array(await adapter.readBinary(normalizePath(path))),
    writeBinary: (path, data) => {
      const exact = data.buffer.slice(
        data.byteOffset,
        data.byteOffset + data.byteLength,
      ) as ArrayBuffer;
      return adapter.writeBinary(normalizePath(path), exact);
    },
    remove: (path) => adapter.remove(normalizePath(path)),
    trash: async (path) => {
      const norm = normalizePath(path);
      const existing = plugin.app.vault.getAbstractFileByPath(norm);
      if (existing) {
        await plugin.app.vault.trash(existing, false);
        return;
      }
      if (await adapter.exists(norm)) {
        const trashLocal = (
          adapter as { trashLocal?: (p: string) => Promise<void> }
        ).trashLocal;
        if (typeof trashLocal === "function") {
          await trashLocal.call(adapter, norm);
        } else {
          await adapter.remove(norm);
        }
      }
    },
    rename: async (from, to) => {
      const normFrom = normalizePath(from);
      const normTo = normalizePath(to);
      const slash = normTo.lastIndexOf("/");
      if (slash > 0) {
        const parts = normTo.slice(0, slash).split("/").filter(Boolean);
        let cur = "";
        for (const part of parts) {
          cur = cur ? `${cur}/${part}` : part;
          if (!(await adapter.exists(cur))) {
            await ensureOneFolder(cur);
          }
        }
      }
      const existing = plugin.app.vault.getAbstractFileByPath(normFrom);
      if (existing) {
        await plugin.app.fileManager.renameFile(existing, normTo);
      } else if (await adapter.exists(normFrom)) {
        await adapter.rename(normFrom, normTo);
      }
    },
    list: (dir) => adapter.list(normalizePath(dir)),
    rmdir: async (dir) => {
      const norm = normalizePath(dir);
      if (await adapter.exists(norm)) {
        await adapter.rmdir(norm, false);
      }
    },
  };
}
