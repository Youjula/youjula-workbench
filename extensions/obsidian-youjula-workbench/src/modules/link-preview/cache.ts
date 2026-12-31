import type { LinkMetadata } from "../../core/domain.ts";

export interface LinkPreviewCacheOptions {
  maxEntries?: number;
  ttlMs?: number;
}

interface CacheEntry {
  value: LinkMetadata;
  expiresAt: number;
}

const DEFAULT_MAX_ENTRIES = 256;
const DEFAULT_TTL_MS = 30 * 60 * 1000;

function cloneMetadata(meta: LinkMetadata): LinkMetadata {
  return {
    ...meta,
    ...(meta.imageIds ? { imageIds: [...meta.imageIds] } : {}),
    ...(meta.resume ? { resume: { ...meta.resume } } : {}),
    ...(meta.karakeep ? { karakeep: { ...meta.karakeep } } : {}),
  };
}

/**
 * Bounded in-memory LRU+TTL cache for successful link previews without
 * partial image-save failures. Never caches blocked or unavailable states.
 */
export class LinkPreviewCache {
  private readonly maxEntries: number;
  private readonly ttlMs: number;
  private readonly entries = new Map<string, CacheEntry>();

  constructor(options?: LinkPreviewCacheOptions) {
    this.maxEntries = Math.max(1, options?.maxEntries ?? DEFAULT_MAX_ENTRIES);
    this.ttlMs = Math.max(1000, options?.ttlMs ?? DEFAULT_TTL_MS);
  }

  get(url: string, now = Date.now()): LinkMetadata | null {
    const entry = this.entries.get(url);
    if (!entry) return null;
    if (entry.expiresAt <= now) {
      this.entries.delete(url);
      return null;
    }
    this.entries.delete(url);
    this.entries.set(url, entry);
    return cloneMetadata(entry.value);
  }

  set(url: string, meta: LinkMetadata, now = Date.now()): boolean {
    if (
      meta.status !== "ready" ||
      (meta.imageSaveFailures ?? 0) > 0 ||
      meta.quality === "partial" ||
      Boolean(meta.reason)
    ) {
      return false;
    }
    if (this.entries.has(url)) {
      this.entries.delete(url);
    } else if (this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) {
        this.entries.delete(oldest);
      }
    }
    this.entries.set(url, {
      value: cloneMetadata(meta),
      expiresAt: now + this.ttlMs,
    });
    return true;
  }

  clear(): void {
    this.entries.clear();
  }

  get size(): number {
    return this.entries.size;
  }
}
