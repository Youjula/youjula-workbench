import offlineLayout from "./offline-layout.json";
import type {
  Board,
  FileMetadata,
  LinkMetadata,
  Placement,
  Relation,
  Result,
  Snapshot,
  Source,
  Version,
  View,
} from "../../core/domain.ts";

// The backup CLI and the isolated host share these historical defaults.
// A running vault supplies its own configDir. Protect the original directory
// as well when a vault has switched to a different configuration.
export const DEFAULT_CONFIG_DIR = offlineLayout.defaultConfigDir;
export const LEGACY_STATE_PATH = offlineLayout.legacyStatePath;

/** Minimal storage port satisfied by Obsidian Vault adapter and offline test stores. */
export interface VaultPort {
  /** Host-provided configuration root. Offline ports can omit it. */
  readonly configDir?: string;
  exists(path: string): Promise<boolean>;
  mkdir(path: string): Promise<void>;
  readText(path: string): Promise<string>;
  writeText(path: string, content: string): Promise<void>;
  readBinary(path: string): Promise<Uint8Array>;
  writeBinary(path: string, data: Uint8Array): Promise<void>;
  remove(path: string): Promise<void>;
  trash?(path: string): Promise<void>;
  rename?(from: string, to: string): Promise<void>;
  list?(dir: string): Promise<{ files: string[]; folders: string[] }>;
  rmdir?(dir: string): Promise<void>;
}

export type LinkPreviewResolver = (
  url: string,
  opts?: { force?: boolean },
) => Promise<LinkMetadata>;

export interface VaultStoreOptions {
  statePath?: string;
  viewStatePath?: string;
  legacyStatePath?: string;
  notesRootDir?: string;
  attachmentsDir?: string;
  linkPreviewResolver?: LinkPreviewResolver;
}

export type Table = "boards" | "sources" | "versions" | "placements" | "relations" | "views";
export type Entity = Board | Source | Version | Placement | Relation | View;

export interface LedgerChange {
  table: Table;
  id: string;
  before: Entity | null;
  after: Entity | null;
}

export interface LedgerEntry {
  commandId: string;
  fingerprint: string;
  result: Result;
  changes: LedgerChange[];
  seq?: number;
}

export interface AttachmentMeta {
  id: string;
  name: string;
  mime: FileMetadata["mime"];
  ext: string;
  size: number;
}

export interface TrashedPlacement {
  trashId: string;
  boardId: string;
  boardTitle: string;
  placement: Placement;
  relations: Relation[];
  sourceKind: string;
  title: string;
  deletedAt: string;
}

export interface TrashEmptyResult {
  clearedCount: number;
  trashedVaultFiles: number;
  protectedCustomNotes: number;
  purgedCommandIds?: string[];
  deletedBoardIds?: string[];
}

export interface PersistedState {
  schemaVersion: 1;
  workspaceId: string;
  snapshot: Snapshot;
  ledger: Record<string, LedgerEntry>;
  attachments: Record<string, AttachmentMeta>;
  sourceNotePaths: Record<string, string>;
  sourceBoardIds?: Record<string, string>;
  sourceCustomDirs?: Record<string, string>;
  trashedPlacements?: TrashedPlacement[];
}

export const MIME_TO_EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/avif": "avif",
  "image/bmp": "bmp",
  "image/x-icon": "ico",
  "audio/wav": "wav",
  "audio/mpeg": "mp3",
  "audio/ogg": "ogg",
  "audio/flac": "flac",
  "audio/mp4": "m4a",
  "audio/aac": "aac",
  "video/mp4": "mp4",
  "video/quicktime": "mov",
  "video/webm": "webm",
  "video/ogg": "ogv",
  "audio/webm": "weba",
  "application/pdf": "pdf",
  "application/json": "json",
  "text/csv": "csv",
  "text/plain": "txt",
  "text/markdown": "md",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
};

export const MAX_PREVIEW_IMAGE_BYTES = 2 * 1024 * 1024;
export const MAX_PREVIEW_CACHE_ENTRIES = 32;
export const MAX_PREVIEW_CACHE_BYTES = 24 * 1024 * 1024;

export interface DiskMoveRecord {
  from: string;
  to: string;
  prevRaw?: string;
}

const WINDOWS_RESERVED_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i;

export function sanitizeFilename(
  raw: string,
  fallback: string,
  maxLen = 60,
): string {
  let cleaned = raw
    .replace(/[<>:"/\\|?*]|[^\u0020-\uffff]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/g, "")
    .slice(0, maxLen)
    .replace(/[. ]+$/g, "")
    .trim();
  if (!cleaned || cleaned === "." || cleaned === "..") return fallback;
  if (WINDOWS_RESERVED_RE.test(cleaned)) {
    cleaned = `_${cleaned}`.slice(0, maxLen).replace(/[. ]+$/g, "").trim();
  }
  return !cleaned || cleaned === "." || cleaned === ".." ? fallback : cleaned;
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", copy);
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

export function parseRequestJson(body: BodyInit | null | undefined): unknown {
  if (body != null && typeof body !== "string") throw Error("请求体必须是 JSON 文本");
  return JSON.parse(body ?? "{}") as unknown;
}

export function decodeBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function normalizeRelPath(p: string): string {
  return p.replaceAll("\\", "/").replace(/^\/+|\/+$/g, "");
}

export function dirnamePosix(p: string): string {
  const norm = normalizeRelPath(p);
  const idx = norm.lastIndexOf("/");
  return idx >= 0 ? norm.slice(0, idx) : "";
}

export function relativePosixPath(fromDir: string, toPath: string): string {
  const fromParts = normalizeRelPath(fromDir).split("/").filter(Boolean);
  const toParts = normalizeRelPath(toPath).split("/").filter(Boolean);
  let common = 0;
  while (
    common < fromParts.length &&
    common < toParts.length &&
    fromParts[common] === toParts[common]
  ) {
    common++;
  }
  const ups = Array<string>(fromParts.length - common).fill("..");
  const rel = [...ups, ...toParts.slice(common)].join("/");
  return rel.replace(/ /g, "%20").replace(/\(/g, "%28").replace(/\)/g, "%29");
}

export function formatMinuteTimestamp(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function cloneClean<T>(value: T): T {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) {
    return value.map((item: unknown) => cloneClean(item)) as T;
  }
  const out: Record<string, unknown> = {};
  const src = value as Record<string, unknown>;
  // Same own-enumerable string keys/order as Object.entries, without per-key tuple allocation.
  for (const k of Object.keys(src)) {
    const v = src[k];
    if (v !== undefined) {
      out[k] = cloneClean(v);
    }
  }
  return out as T;
}

export function tableList(data: PersistedState, table: Table): Entity[] {
  return data.snapshot[table];
}

export function getEntity<T extends Entity>(
  data: PersistedState,
  table: Table,
  id: string,
): T | undefined {
  return tableList(data, table).find((item) => item.id === id) as T | undefined;
}

/**
 * Per-command id->index lookup for `tableList` arrays with exact `findIndex` (first-wins)
 * semantics. Lookups stay linear until the scanned elements exceed twice the table length
 * (so short patches never pay for an index); then a Map is built and kept in sync with
 * pushes. A splice, array replacement or length drift falls back to rebuild/linear scans.
 */
export function createTableIndexer() {
  type Index = { list: unknown[]; length: number; byId: Map<string, number> };
  const indexes = new Map<Table, Index | null>();
  const scanned = new Map<Table, number>();
  const linear = (list: { id: string }[], id: string) => list.findIndex((item) => item.id === id);
  return {
    indexOf(table: Table, list: { id: string }[], id: string): number {
      let idx = indexes.get(table);
      if (idx === null) return linear(list, id);
      if (!idx && (scanned.get(table) ?? 0) <= list.length * 2) {
        const at = linear(list, id);
        scanned.set(table, (scanned.get(table) ?? 0) + (at < 0 ? list.length : at + 1));
        return at;
      }
      if (!idx || idx.list !== list || idx.length !== list.length) {
        const byId = new Map<string, number>();
        for (let i = 0; i < list.length; i++) {
          const item = list[i];
          // Corrupt rows (null) must throw exactly where findIndex would: stay linear forever.
          if (item == null) return indexes.set(table, null), linear(list, id);
          if (!byId.has(item.id)) byId.set(item.id, i);
        }
        idx = { list, length: list.length, byId };
        indexes.set(table, idx);
      }
      const hit = idx.byId.get(id);
      if (hit === undefined) return -1;
      return list[hit]?.id === id ? hit : linear(list, id);
    },
    pushed(table: Table, list: { id: string }[], id: string): void {
      const idx = indexes.get(table);
      if (!idx || idx.list !== list || idx.length !== list.length - 1) return;
      idx.length = list.length;
      if (!idx.byId.has(id)) idx.byId.set(id, list.length - 1);
    },
    spliced(table: Table): void {
      indexes.set(table, null);
    },
  };
}

export function setEntity(
  data: PersistedState,
  table: Table,
  id: string,
  value: Entity | null,
): void {
  const list = tableList(data, table);
  const idx = list.findIndex((item) => item.id === id);
  if (value === null) {
    if (idx >= 0) list.splice(idx, 1);
  } else if (idx >= 0) {
    list[idx] = value;
  } else {
    list.push(value);
  }
}
