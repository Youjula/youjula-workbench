import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { normalizeVaultRelPath } from "../../core/domain.ts";
import { getLocalStorage, hostListVaultFiles, hostReadVaultText, hostStatVaultFile, subscribeHostVaultFileChange } from "../../shared/index.ts";

export const COCKPIT_INBOX_DIR = "Youjula Workbench/对话收件箱";
const INBOX_EXTENSIONS = ["md", "txt", "jsonl"] as const;
const MAX_INBOX_SCAN_FILES = 30;
const INBOX_PREFIX = `${COCKPIT_INBOX_DIR.toLowerCase()}/`;

export interface CockpitInboxItem { path: string; name: string; ext: string; mtime: number; size: number; sig: string; }
export interface CockpitInboxState {
  dirPath: string;
  allItems: CockpitInboxItem[];
  unreadItems: CockpitInboxItem[];
  unreadCount: number;
  scanning: boolean;
  isSeen: (item: CockpitInboxItem) => boolean;
  refresh: () => Promise<void>;
  markSeen: (item: CockpitInboxItem, targetBoardId?: string) => void;
  markAllSeen: () => void;
  readItem: (item: CockpitInboxItem) => Promise<string | null>;
}

const seenStorageKey = (boardId: string): string => `yj-cockpit-inbox-seen:${boardId || "default"}`;

export function isInboxItemSeen(seenMap: Record<string, string>, item: Pick<CockpitInboxItem, "path" | "sig">): boolean {
  return seenMap[item.path] === item.sig;
}

export function markInboxItemSeenInMap(
  seenMap: Record<string, string>,
  item: Pick<CockpitInboxItem, "path" | "sig">,
): Record<string, string> {
  if (seenMap[item.path] === item.sig) return seenMap;
  return { ...seenMap, [item.path]: item.sig };
}

export function resolvePendingInboxMark(
  bound: { item: CockpitInboxItem; boardId: string } | null,
  currentSource: "inbox" | "manual" | "file" | "drop",
): { item: CockpitInboxItem; boardId: string } | null {
  return currentSource === "inbox" && bound ? bound : null;
}

function loadSeenMap(boardId: string): Record<string, string> {
  try {
    const raw = getLocalStorage()?.getItem(seenStorageKey(boardId));
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) if (typeof k === "string" && typeof v === "string") out[k] = v;
    return out;
  } catch {
    return {};
  }
}

function saveSeenMap(boardId: string, map: Record<string, string>): void {
  try { getLocalStorage()?.setItem(seenStorageKey(boardId), JSON.stringify(map)); }
  catch { /* The React state still tracks seen items until the view closes. */ }
}

function isInsideInbox(rawPath: string): string | null {
  const normalized = normalizeVaultRelPath(rawPath);
  return normalized && normalized.toLowerCase().startsWith(INBOX_PREFIX) ? normalized : null;
}

/** Strictly Vault-internal watcher for `Youjula Workbench/对话收件箱`. Zero polling, zero writes. */
export function useCockpitInbox({
  boardId, anchorElRef, enabled = true,
}: {
  boardId: string; anchorElRef: RefObject<Element | null>; enabled?: boolean;
}): CockpitInboxState {
  const [items, setItems] = useState<CockpitInboxItem[]>([]);
  const [seenMap, setSeenMap] = useState<Record<string, string>>(() => loadSeenMap(boardId));
  const [scanning, setScanning] = useState(false);

  const scanSeqRef = useRef(0);
  const boardIdRef = useRef(boardId);
  boardIdRef.current = boardId;

  useEffect(() => { setSeenMap(loadSeenMap(boardId)); }, [boardId]);

  const refresh = useCallback(async () => {
    if (!enabled) return;
    const seq = ++scanSeqRef.current;
    setScanning(true);
    try {
      const anchor = anchorElRef.current;
      const entries = await hostListVaultFiles(INBOX_EXTENSIONS, anchor, { directory: COCKPIT_INBOX_DIR });
      if (seq !== scanSeqRef.current) return;
      const matched = entries
        .map((entry) => { const safePath = isInsideInbox(entry.path); return safePath ? { entry, safePath } : null; })
        .filter((v): v is { entry: (typeof entries)[number]; safePath: string } => v !== null)
        .sort((a, b) => b.entry.mtime - a.entry.mtime)
        .slice(0, MAX_INBOX_SCAN_FILES);
      const resolved = await Promise.all(
        matched.map(async ({ entry, safePath }): Promise<CockpitInboxItem> => {
          const stat = await hostStatVaultFile(safePath, anchor).catch(() => null);
          const mtime = stat?.mtime ?? entry.mtime;
          const size = stat?.size ?? 0;
          return { path: safePath, name: entry.name, ext: entry.ext, mtime, size, sig: `${mtime}:${size}` };
        }),
      );
      if (seq !== scanSeqRef.current) return;
      setItems(resolved);
    } catch {
      if (seq === scanSeqRef.current) setItems([]);
    } finally {
      if (seq === scanSeqRef.current) setScanning(false);
    }
  }, [anchorElRef, enabled]);

  // Scan on mount, board switch, and window focus (zero setInterval).
  useEffect(() => { if (enabled) void refresh(); }, [enabled, boardId, refresh]);

  useEffect(() => {
    if (!enabled || typeof window === "undefined") return;
    const view = anchorElRef.current?.ownerDocument.defaultView ?? window;
    const onFocus = () => { if (!view.document.hidden) void refresh(); };
    view.addEventListener("focus", onFocus);
    return () => view.removeEventListener("focus", onFocus);
  }, [enabled, refresh, anchorElRef]);

  // React immediately to Obsidian Vault events strictly inside the inbox folder.
  useEffect(() => {
    if (!enabled) return;
    const view = anchorElRef.current?.ownerDocument.defaultView ?? window;
    let timer: number | null = null;
    const unsub = subscribeHostVaultFileChange((event) => {
      if (!isInsideInbox(event.path) && !(event.oldPath && isInsideInbox(event.oldPath))) return;
      if (timer !== null) view.clearTimeout(timer);
      timer = view.setTimeout(() => { timer = null; void refresh(); }, 250);
    });
    return () => { if (timer !== null) view.clearTimeout(timer); unsub(); };
  }, [enabled, refresh, anchorElRef]);

  const isSeen = useCallback((item: CockpitInboxItem) => isInboxItemSeen(seenMap, item), [seenMap]);
  const unreadItems = useMemo(() => items.filter((item) => !isInboxItemSeen(seenMap, item)), [items, seenMap]);

  const markSeen = useCallback((item: CockpitInboxItem, targetBoardId?: string) => {
    const keyBoard = targetBoardId ?? boardIdRef.current;
    if (keyBoard !== boardIdRef.current) {
      const otherMap = loadSeenMap(keyBoard);
      const nextOther = markInboxItemSeenInMap(otherMap, item);
      if (nextOther !== otherMap) saveSeenMap(keyBoard, nextOther);
      return;
    }
    setSeenMap((prev) => {
      const next = markInboxItemSeenInMap(prev, item);
      if (next !== prev) saveSeenMap(keyBoard, next);
      return next;
    });
  }, []);

  const markAllSeen = useCallback(() => {
    const keyBoard = boardIdRef.current;
    setSeenMap((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const item of items) if (next[item.path] !== item.sig) { next[item.path] = item.sig; changed = true; }
      if (!changed) return prev;
      saveSeenMap(keyBoard, next);
      return next;
    });
  }, [items]);

  const readItem = useCallback(async (item: CockpitInboxItem): Promise<string | null> => {
    const safePath = isInsideInbox(item.path);
    return safePath ? hostReadVaultText(safePath, anchorElRef.current) : null;
  }, [anchorElRef]);

  return { dirPath: COCKPIT_INBOX_DIR, allItems: items, unreadItems, unreadCount: unreadItems.length, scanning, isSeen, refresh, markSeen, markAllSeen, readItem };
}
