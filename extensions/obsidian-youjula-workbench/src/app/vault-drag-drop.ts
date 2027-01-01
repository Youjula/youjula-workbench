import type { App } from "obsidian";
import { extractObsidianVaultRelPaths } from "../core/domain.ts";
import { trashNotesRootDir, type VaultStore } from "../modules/vault/index.ts";
import type { DroppedVaultFile } from "../shared/index.ts";
import {
  extOf,
  isLiveWatchedExt,
  normalizeRel,
  type ObsidianLiveRuntime,
} from "./live-watcher.ts";

const ATTACHMENT_DROP_EXTS = new Set([
  "png",
  "jpg",
  "jpeg",
  "webp",
  "gif",
  "avif",
  "bmp",
  "ico",
  "mp3",
  "wav",
  "flac",
  "ogg",
  "oga",
  "opus",
  "m4a",
  "aac",
  "weba",
  "mp4",
  "m4v",
  "mov",
  "webm",
  "ogv",
  "pdf",
  "docx",
  "json",
  "csv",
  "tsv",
  "yaml",
  "yml",
]);

interface ObsidianDragManagerLike {
  draggable?: {
    type?: unknown;
    file?: { path?: unknown } | null;
    files?: Array<{ path?: unknown } | null>;
  } | null;
}

function getObsidianDraggable(app: App): ObsidianDragManagerLike["draggable"] {
  return (app as { dragManager?: ObsidianDragManagerLike }).dragManager?.draggable ?? null;
}

function resolveExpectedVaultName(app: App): string | null {
  const getter = (app.vault as { getName?: () => unknown }).getName;
  if (typeof getter === "function") {
    const name = getter.call(app.vault);
    if (typeof name === "string" && name.trim()) return name.trim();
  }
  const adapter = app.vault.adapter as { basePath?: unknown };
  if (typeof adapter.basePath === "string" && adapter.basePath.trim()) {
    const clean = adapter.basePath.trim().replace(/[\\/]+$/, "");
    const idx = Math.max(clean.lastIndexOf("/"), clean.lastIndexOf("\\"));
    return idx >= 0 ? clean.slice(idx + 1) : clean;
  }
  return null;
}

function isSkippedVaultDropPath(
  norm: string,
  attachmentsDir: string,
  notesRootDir: string,
  normalizePathFn: (path: string) => string,
): boolean {
  if (!norm) return true;
  for (const seg of norm.split("/")) {
    if (!seg) continue;
    const lower = seg.toLowerCase();
    if (seg.startsWith(".") || lower === "node_modules" || lower === "回收站") {
      return true;
    }
  }
  const lower = norm.toLowerCase();
  const excluded = [
    normalizeRel(normalizePathFn, attachmentsDir).toLowerCase(),
    normalizeRel(normalizePathFn, trashNotesRootDir(notesRootDir)).toLowerCase(),
  ].filter(Boolean);
  return excluded.some((prefix) => lower === prefix || lower.startsWith(`${prefix}/`));
}

export function isSupportedVaultDropExt(path: string): boolean {
  const ext = extOf(path);
  return isLiveWatchedExt(path) || ATTACHMENT_DROP_EXTS.has(ext);
}

function readDragText(transfer: DataTransfer, type: string): string {
  try {
    return transfer.getData(type) || "";
  } catch {
    return ""; // Protected drag data may be unreadable until drop.
  }
}

/**
 * Synchronous check safe to call during `dragover` (when Chromium blocks `getData`).
 * Returns true for Obsidian file-explorer drags (`dragManager.draggable`) and non-file
 * text/uri drags so the canvas can show a copy drop target.
 * When `strict` is true (e.g. on `drop`), non-file text drops only intercept if
 * `text/uri-list` or `text/plain` actually contains an `obsidian://open` URI.
 */
export function hasVaultDragPayload(
  dataTransfer: DataTransfer | null,
  app: App,
  strict = false,
): boolean {
  if (!dataTransfer) return false;
  const types = Array.from(dataTransfer.types ?? []);
  if (types.includes("application/x-youjula-chat-note")) return false;
  const draggable = getObsidianDraggable(app);
  if (draggable && (draggable.type === "file" || draggable.type === "files")) {
    return true;
  }
  if (types.includes("Files")) return false;
  if (strict) {
    const uriText = readDragText(dataTransfer, "text/uri-list");
    const plainText = readDragText(dataTransfer, "text/plain");
    return /obsidian:\/\/open\b/i.test(`${uriText}\n${plainText}`);
  }
  return types.includes("text/uri-list") || types.includes("text/plain");
}

/**
 * Resolve Obsidian file-explorer dragged items into validated relative Vault paths,
 * reading `dataTransfer.getData` and `app.dragManager?.draggable` synchronously before
 * awaiting filesystem checks.
 */
export async function resolveDroppedVaultFiles(
  dataTransfer: DataTransfer | null,
  app: App,
  store: VaultStore,
  obs: Pick<ObsidianLiveRuntime, "normalizePath">,
): Promise<DroppedVaultFile[]> {
  if (!dataTransfer) return [];
  const { normalizePath } = obs;
  const draggable = getObsidianDraggable(app);
  const candidateRaw: string[] = [];

  if (draggable) {
    if (draggable.type === "file" && typeof draggable.file?.path === "string") {
      candidateRaw.push(draggable.file.path);
    } else if (draggable.type === "files" && Array.isArray(draggable.files)) {
      for (const item of draggable.files) {
        if (item && typeof item.path === "string") {
          candidateRaw.push(item.path);
        }
      }
    }
  }

  const uriText = readDragText(dataTransfer, "text/uri-list");
  const plainText = readDragText(dataTransfer, "text/plain");

  const vaultName = resolveExpectedVaultName(app);
  for (const p of extractObsidianVaultRelPaths(uriText, vaultName)) {
    candidateRaw.push(p);
  }
  for (const p of extractObsidianVaultRelPaths(plainText, vaultName)) {
    candidateRaw.push(p);
  }

  if (candidateRaw.length === 0) return [];

  const deduped = new Map<string, DroppedVaultFile>();
  for (const raw of candidateRaw) {
    const norm = normalizeRel(normalizePath, raw);
    if (!norm) continue;
    let resolved = norm;
    let st = await app.vault.adapter.stat(resolved).catch(() => null);
    if (!st || st.type !== "file") {
      const base = resolved.split("/").pop() ?? "";
      if (!base.includes(".")) {
        const mdPath = `${resolved}.md`;
        const mdStat = await app.vault.adapter.stat(mdPath).catch(() => null);
        if (mdStat && mdStat.type === "file") {
          resolved = mdPath;
          st = mdStat;
        }
      }
    }
    if (!st || st.type !== "file") continue;
    if (
      isSkippedVaultDropPath(
        resolved,
        store.attachmentsDir,
        store.notesRootDir,
        normalizePath,
      )
    ) {
      continue;
    }
    if (!isSupportedVaultDropExt(resolved)) continue;
    const key = resolved.toLowerCase();
    if (deduped.has(key)) continue;
    deduped.set(key, {
      path: resolved,
      ext: extOf(resolved),
      trackedSourceId: store.getSourceIdByPath(resolved),
      size: st.size,
    });
  }

  return [...deduped.values()];
}
