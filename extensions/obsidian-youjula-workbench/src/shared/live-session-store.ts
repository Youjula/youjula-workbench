import { uiText } from "./messages.ts";
const MAX_SESSION_BYTES = 1_500_000;
const MAX_SESSION_ENTRIES = 64;
const ECHO_WINDOW_MS = 5000;

export interface LiveSessionEntry {
  key: string;
  vaultScope: string;
  path: string;
  baselineText: string | null;
  lastContent: string | null;
  prevSnapshot: string | null;
  updatedAt: number | null;
  unacknowledged: boolean;
  hadFileOnce: boolean;
  lastAccessAt: number;
}

export type LiveSessionListener = (changedPath?: string) => void;

const entries = new Map<string, LiveSessionEntry>();
const internalWrites = new Map<string, { content: string; at: number }>();
const listeners = new Set<LiveSessionListener>();

function normalizeScope(vaultScope: string | null | undefined): string {
  const cleaned = (vaultScope ?? "").trim().replaceAll("\\", "/").replace(/\/+$/, "");
  return (cleaned || "default").toLowerCase();
}

function normalizePath(rawPath: string): string {
  const cleaned = rawPath.trim().replaceAll("\\", "/").replace(/\/+/g, "/").replace(/^\/+|\/+$/g, "");
  return cleaned;
}

function makeKey(vaultScope: string | null | undefined, rawPath: string): string {
  return `${normalizeScope(vaultScope)}::${normalizePath(rawPath).toLowerCase()}`;
}

function normalizeLf(text: string): string {
  return text.replace(/\r\n/g, "\n");
}

function byteSize(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

function emit(changedPath?: string): void {
  listeners.forEach((fn) => {
    try {
      fn(changedPath);
    } catch {
      console.warn("Youjula Workbench: an event listener failed. Other listeners will still be notified.");
    }
  });
}

function evictOverflow(): void {
  while (entries.size > MAX_SESSION_ENTRIES) {
    let oldestKey: string | null = null;
    let oldestTime = Infinity;
    for (const [k, v] of entries) {
      if (v.lastAccessAt < oldestTime) {
        oldestTime = v.lastAccessAt;
        oldestKey = k;
      }
    }
    if (!oldestKey) break;
    entries.delete(oldestKey);
  }
}

export function subscribeLiveSession(listener: LiveSessionListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function clearLiveSessionStore(): void {
  entries.clear();
  internalWrites.clear();
  emit();
}

export function getLiveSessionEntry(
  vaultScope: string | null | undefined,
  rawPath: string,
): LiveSessionEntry | null {
  const norm = normalizePath(rawPath);
  if (!norm) return null;
  const key = makeKey(vaultScope, norm);
  const found = entries.get(key);
  if (!found) return null;
  found.lastAccessAt = Date.now();
  return found;
}

export function markLiveFileInternalWrite(
  vaultScope: string | null | undefined,
  rawPath: string,
  content: string,
  now = Date.now(),
): void {
  const norm = normalizePath(rawPath);
  if (!norm) return;
  internalWrites.set(makeKey(vaultScope, norm), { content, at: now });
}

export function seedLiveFileBaseline(
  vaultScope: string | null | undefined,
  rawPath: string,
  content: string,
  now = Date.now(),
): boolean {
  const norm = normalizePath(rawPath);
  if (!norm || byteSize(content) > MAX_SESSION_BYTES) return false;
  const key = makeKey(vaultScope, norm);
  const existing = entries.get(key);
  if (existing) {
    existing.lastAccessAt = now;
    if (existing.lastContent === null && !existing.unacknowledged) {
      existing.baselineText = content;
      existing.lastContent = content;
      existing.hadFileOnce = true;
      emit(norm);
      return true;
    }
    return false;
  }
  entries.set(key, {
    key,
    vaultScope: normalizeScope(vaultScope),
    path: norm,
    baselineText: content,
    lastContent: content,
    prevSnapshot: null,
    updatedAt: null,
    unacknowledged: false,
    hadFileOnce: true,
    lastAccessAt: now,
  });
  evictOverflow();
  return false;
}

export function recordExternalLiveFileContent(
  vaultScope: string | null | undefined,
  rawPath: string,
  nextContent: string,
  now = Date.now(),
): boolean {
  const norm = normalizePath(rawPath);
  if (!norm) return false;
  const key = makeKey(vaultScope, norm);

  const recentWrite = internalWrites.get(key);
  if (recentWrite) {
    if (now - recentWrite.at >= ECHO_WINDOW_MS) {
      internalWrites.delete(key);
    } else if (normalizeLf(recentWrite.content) === normalizeLf(nextContent)) {
      internalWrites.delete(key);
      return false;
    } else {
      internalWrites.delete(key);
    }
  }

  if (byteSize(nextContent) > MAX_SESSION_BYTES) {
    const existing = entries.get(key);
    if (existing) {
      existing.lastContent = null;
      existing.hadFileOnce = true;
      existing.lastAccessAt = now;
      emit(norm);
    }
    return false;
  }

  const existing = entries.get(key);
  if (!existing) {
    entries.set(key, {
      key,
      vaultScope: normalizeScope(vaultScope),
      path: norm,
      baselineText: nextContent,
      lastContent: nextContent,
      prevSnapshot: null,
      updatedAt: now,
      unacknowledged: true,
      hadFileOnce: true,
      lastAccessAt: now,
    });
    evictOverflow();
    emit(norm);
    return true;
  }

  existing.lastAccessAt = now;
  if (
    existing.lastContent !== null &&
    normalizeLf(existing.lastContent) === normalizeLf(nextContent)
  ) {
    existing.hadFileOnce = true;
    return false;
  }

  if (existing.lastContent !== null) {
    if (!existing.unacknowledged) {
      existing.prevSnapshot = existing.lastContent;
      existing.unacknowledged = true;
    } else if (
      existing.prevSnapshot !== null &&
      normalizeLf(existing.prevSnapshot) === normalizeLf(nextContent)
    ) {
      existing.unacknowledged = false;
      existing.prevSnapshot = null;
      existing.baselineText = nextContent;
      existing.updatedAt = null;
      existing.lastContent = nextContent;
      existing.hadFileOnce = true;
      emit(norm);
      return true;
    }
    // Keep existing prevSnapshot intact when multiple unacknowledged writes arrive back-to-back.
    existing.lastContent = nextContent;
    existing.updatedAt = now;
    existing.hadFileOnce = true;
    emit(norm);
    return true;
  }

  // Re-appeared after deletion (or recovered from >1.5MB).
  existing.baselineText = existing.baselineText ?? nextContent;
  existing.lastContent = nextContent;
  existing.updatedAt = now;
  existing.unacknowledged = true;
  existing.hadFileOnce = true;
  emit(norm);
  return true;
}

export function acknowledgeLiveFileUpdate(
  vaultScope: string | null | undefined,
  rawPath: string,
): boolean {
  const norm = normalizePath(rawPath);
  if (!norm) return false;
  const key = makeKey(vaultScope, norm);
  const existing = entries.get(key);
  if (!existing || !existing.unacknowledged) return false;
  existing.unacknowledged = false;
  existing.prevSnapshot = null;
  existing.baselineText = existing.lastContent;
  existing.updatedAt = null;
  existing.lastAccessAt = Date.now();
  emit(norm);
  return true;
}

export function commitLiveFileRevert(
  vaultScope: string | null | undefined,
  rawPath: string,
  revertedContent: string,
  now = Date.now(),
): void {
  const norm = normalizePath(rawPath);
  if (!norm) return;
  const key = makeKey(vaultScope, norm);
  markLiveFileInternalWrite(vaultScope, norm, revertedContent, now);
  const existing = entries.get(key);
  if (existing) {
    existing.baselineText = revertedContent;
    existing.lastContent = revertedContent;
    existing.prevSnapshot = null;
    existing.updatedAt = null;
    existing.unacknowledged = false;
    existing.hadFileOnce = true;
    existing.lastAccessAt = now;
  } else {
    entries.set(key, {
      key,
      vaultScope: normalizeScope(vaultScope),
      path: norm,
      baselineText: revertedContent,
      lastContent: revertedContent,
      prevSnapshot: null,
      updatedAt: null,
      unacknowledged: false,
      hadFileOnce: true,
      lastAccessAt: now,
    });
    evictOverflow();
  }
  emit(norm);
}

export function markLiveFileDeleted(
  vaultScope: string | null | undefined,
  rawPath: string,
): void {
  const norm = normalizePath(rawPath);
  if (!norm) return;
  const key = makeKey(vaultScope, norm);
  const existing = entries.get(key);
  if (!existing) return;
  existing.lastContent = null;
  existing.unacknowledged = false;
  existing.prevSnapshot = null;
  existing.updatedAt = null;
  existing.lastAccessAt = Date.now();
  emit(norm);
}

export function renameLiveSessionEntry(
  vaultScope: string | null | undefined,
  oldRawPath: string,
  newRawPath: string,
): void {
  const oldNorm = normalizePath(oldRawPath);
  const newNorm = normalizePath(newRawPath);
  if (!oldNorm || !newNorm) return;
  const oldKey = makeKey(vaultScope, oldNorm);
  const newKey = makeKey(vaultScope, newNorm);
  const existing = entries.get(oldKey);
  if (existing && (oldKey !== newKey || existing.path !== newNorm)) {
    if (oldKey !== newKey) entries.delete(oldKey);
    existing.key = newKey;
    existing.path = newNorm;
    existing.lastAccessAt = Date.now();
    entries.set(newKey, existing);
  }
  const writeRec = internalWrites.get(oldKey);
  if (writeRec && oldKey !== newKey) {
    internalWrites.delete(oldKey);
    internalWrites.set(newKey, writeRec);
  }
  emit(newNorm);
}

export function formatRelativeAge(ts: number | null, now = Date.now()): string {
  if (!ts || !Number.isFinite(ts)) return "";
  const diff = Math.max(0, now - ts);
  if (diff < 60_000) return uiText("刚刚");
  if (diff < 3_600_000) return uiText("{} 分钟前", Math.floor(diff / 60_000));
  if (diff < 86_400_000) return uiText("{} 小时前", Math.floor(diff / 3_600_000));
  return uiText("{} 天前", Math.floor(diff / 86_400_000));
}
