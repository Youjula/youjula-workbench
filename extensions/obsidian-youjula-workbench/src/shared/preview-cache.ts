import { hostFetch } from "./host-runtime.ts";
import { detectRasterMime, readRasterDimensions } from "./raster-header.ts";

const MAX_PREVIEW_BYTES = 32 * 1024 * 1024;
const MAX_PREVIEW_CACHE_BYTES = 64 * 1024 * 1024;
const MAX_IMAGE_PIXELS = 40_000_000;
const MAX_PREVIEW_URL_ENTRIES = 160;
const MAX_NEGATIVE_CACHE_ENTRIES = 256;
const ALLOWED_IMAGE_MIME =
  /^image\/(png|jpeg|webp|gif|avif|bmp|x-icon|vnd\.microsoft\.icon)$/i;

interface CachedPreviewEntry {
  objectUrl: string;
  refCount: number;
  size: number;
}

const urlCache = new Map<string, CachedPreviewEntry>();
// Evicted entries that still have mounted consumers (refCount > 0) or pending waiters stay alive.
const retainedEntries = new Map<string, CachedPreviewEntry>();
const negativeCache = new Set<string>();
const inFlightLoads = new Map<string, Promise<string | null>>();
const activeAcquireWaiters = new Map<string, number>();
let totalUrlCacheBytes = 0;
let cacheEpoch = 0;

function markNegativeCached(previewUrl: string): void {
  if (negativeCache.has(previewUrl)) {
    negativeCache.delete(previewUrl);
  } else if (negativeCache.size >= MAX_NEGATIVE_CACHE_ENTRIES) {
    const oldest = negativeCache.values().next().value;
    if (oldest !== undefined) negativeCache.delete(oldest);
  }
  negativeCache.add(previewUrl);
}

function evictOldestUrlCacheEntry(): boolean {
  const oldestKey = urlCache.keys().next().value;
  if (oldestKey === undefined) return false;
  const oldestEntry = urlCache.get(oldestKey);
  urlCache.delete(oldestKey);
  if (oldestEntry) {
    totalUrlCacheBytes = Math.max(0, totalUrlCacheBytes - oldestEntry.size);
    if (
      oldestEntry.refCount > 0 ||
      (activeAcquireWaiters.get(oldestKey) ?? 0) > 0
    ) {
      retainedEntries.set(oldestKey, oldestEntry);
    } else {
      try {
        URL.revokeObjectURL(oldestEntry.objectUrl);
      } catch {}
    }
  }
  return true;
}

function setCachedPreviewEntry(
  previewUrl: string,
  entry: CachedPreviewEntry,
): void {
  negativeCache.delete(previewUrl);
  retainedEntries.delete(previewUrl);
  const existing = urlCache.get(previewUrl);
  if (existing !== undefined) {
    urlCache.delete(previewUrl);
    totalUrlCacheBytes = Math.max(0, totalUrlCacheBytes - existing.size);
    if (existing.objectUrl !== entry.objectUrl) {
      try {
        URL.revokeObjectURL(existing.objectUrl);
      } catch {}
    }
  }
  while (
    urlCache.size >= MAX_PREVIEW_URL_ENTRIES ||
    (urlCache.size > 0 && totalUrlCacheBytes + entry.size > MAX_PREVIEW_CACHE_BYTES)
  ) {
    if (!evictOldestUrlCacheEntry()) break;
  }
  urlCache.set(previewUrl, entry);
  totalUrlCacheBytes += entry.size;
}

function getCachedPreviewEntry(previewUrl: string): CachedPreviewEntry | null {
  if (!previewUrl) return null;
  const cached = urlCache.get(previewUrl);
  if (cached) {
    urlCache.delete(previewUrl);
    urlCache.set(previewUrl, cached);
    return cached;
  }
  const retained = retainedEntries.get(previewUrl);
  if (retained) {
    setCachedPreviewEntry(previewUrl, retained);
    return retained;
  }
  return null;
}

/** Return an already-cached ObjectURL for `previewUrl` and mark it recently used. */
export function getCachedPreviewUrl(previewUrl: string): string | null {
  return getCachedPreviewEntry(previewUrl)?.objectUrl ?? null;
}

/**
 * Fetch, validate, and cache an image preview as an ObjectURL with bounded LRU
 * eviction and deduplicated in-flight loading. Unmounting a single caller must
 * not abort a shared request.
 */
export function loadPreviewObjectUrl(
  previewUrl: string,
  token: string,
  options?: { bypassNegativeCache?: boolean },
): Promise<string | null> {
  if (!previewUrl || !token) return Promise.resolve(null);

  const cached = getCachedPreviewUrl(previewUrl);
  if (cached) return Promise.resolve(cached);

  if (options?.bypassNegativeCache) {
    negativeCache.delete(previewUrl);
  }
  if (negativeCache.has(previewUrl)) {
    negativeCache.delete(previewUrl);
    negativeCache.add(previewUrl);
    return Promise.resolve(null);
  }

  const pending = inFlightLoads.get(previewUrl);
  if (pending) return pending;

  const startEpoch = cacheEpoch;
  const promise = (async (): Promise<string | null> => {
    try {
      const res = await hostFetch(previewUrl, {
        headers: { "x-workbench-token": token },
      });
      if (!res.ok) {
        if (
          startEpoch === cacheEpoch &&
          (res.status === 404 || res.status === 415)
        ) {
          markNegativeCached(previewUrl);
        }
        return null;
      }

      const blob = await res.blob();
      if (!blob.size || blob.size > MAX_PREVIEW_BYTES) {
        if (startEpoch === cacheEpoch) markNegativeCached(previewUrl);
        return null;
      }

      if (blob.type && !ALLOWED_IMAGE_MIME.test(blob.type)) {
        if (startEpoch === cacheEpoch) markNegativeCached(previewUrl);
        return null;
      }

      const header = new Uint8Array(
        await blob.slice(0, Math.min(blob.size, 262144)).arrayBuffer(),
      );
      if (!blob.type && !detectRasterMime(header)) {
        if (startEpoch === cacheEpoch) markNegativeCached(previewUrl);
        return null;
      }
      const dims = readRasterDimensions(header);
      if (dims && (dims.width <= 0 || dims.height <= 0 || dims.width * dims.height > MAX_IMAGE_PIXELS)) {
        if (startEpoch === cacheEpoch) markNegativeCached(previewUrl);
        return null;
      }

      let bitmap: ImageBitmap;
      try {
        bitmap = await createImageBitmap(blob);
      } catch {
        if (startEpoch === cacheEpoch) markNegativeCached(previewUrl);
        return null;
      }
      const pixels = bitmap.width * bitmap.height;
      bitmap.close();
      if (pixels > MAX_IMAGE_PIXELS) {
        if (startEpoch === cacheEpoch) markNegativeCached(previewUrl);
        return null;
      }

      if (startEpoch !== cacheEpoch) return null;

      const objectUrl = URL.createObjectURL(blob);
      if (startEpoch !== cacheEpoch) {
        try {
          URL.revokeObjectURL(objectUrl);
        } catch {}
        return null;
      }

      const retained = retainedEntries.get(previewUrl);
      setCachedPreviewEntry(previewUrl, {
        objectUrl,
        refCount: retained?.refCount ?? 0,
        size: blob.size,
      });
      return objectUrl;
    } catch {
      return null;
    }
  })();

  inFlightLoads.set(previewUrl, promise);
  void promise.finally(() => {
    if (inFlightLoads.get(previewUrl) === promise) {
      inFlightLoads.delete(previewUrl);
    }
  });

  return promise;
}

/**
 * Acquire a ref-counted ObjectURL for `previewUrl` so mounted `<img>` tags keep
 * their ObjectURL alive across LRU evictions until `releasePreviewObjectUrl`.
 */
export async function acquirePreviewObjectUrl(
  previewUrl: string,
  token: string,
  options?: { bypassNegativeCache?: boolean },
): Promise<string | null> {
  if (!previewUrl || !token) return null;

  const existing = getCachedPreviewEntry(previewUrl);
  if (existing) {
    existing.refCount++;
    return existing.objectUrl;
  }

  const startEpoch = cacheEpoch;
  activeAcquireWaiters.set(
    previewUrl,
    (activeAcquireWaiters.get(previewUrl) ?? 0) + 1,
  );
  try {
    const url = await loadPreviewObjectUrl(previewUrl, token, options);
    if (!url || startEpoch !== cacheEpoch) return null;

    const entry = getCachedPreviewEntry(previewUrl);
    if (!entry) return null;
    entry.refCount++;
    return entry.objectUrl;
  } finally {
    if (startEpoch === cacheEpoch) {
      const next = (activeAcquireWaiters.get(previewUrl) ?? 1) - 1;
      if (next <= 0) {
        activeAcquireWaiters.delete(previewUrl);
        const retained = retainedEntries.get(previewUrl);
        if (retained && retained.refCount <= 0) {
          retainedEntries.delete(previewUrl);
          try {
            URL.revokeObjectURL(retained.objectUrl);
          } catch {}
        }
      } else {
        activeAcquireWaiters.set(previewUrl, next);
      }
    }
  }
}

/**
 * Release one ref-count held via `acquirePreviewObjectUrl`; revokes immediately
 * if the entry was already evicted from the hot LRU cache.
 */
export function releasePreviewObjectUrl(previewUrl: string): void {
  if (!previewUrl) return;
  const cached = urlCache.get(previewUrl);
  if (cached) {
    cached.refCount = Math.max(0, cached.refCount - 1);
    return;
  }
  const retained = retainedEntries.get(previewUrl);
  if (!retained) return;
  retained.refCount = Math.max(0, retained.refCount - 1);
  if (retained.refCount === 0 && (activeAcquireWaiters.get(previewUrl) ?? 0) === 0) {
    retainedEntries.delete(previewUrl);
    try {
      URL.revokeObjectURL(retained.objectUrl);
    } catch {}
  }
}

/** Revoke all cached preview ObjectURLs and drop pending shared fetches (call on plugin unload). */
export function clearPreviewUrlCache(): void {
  cacheEpoch++;
  for (const entry of urlCache.values()) {
    try {
      URL.revokeObjectURL(entry.objectUrl);
    } catch {}
  }
  for (const entry of retainedEntries.values()) {
    try {
      URL.revokeObjectURL(entry.objectUrl);
    } catch {}
  }
  urlCache.clear();
  retainedEntries.clear();
  negativeCache.clear();
  inFlightLoads.clear();
  activeAcquireWaiters.clear();
  totalUrlCacheBytes = 0;
}
