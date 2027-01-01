import { getLocalStorage } from "../../shared/index.ts";
import { normalizeVaultRelPath } from "../../core/domain.ts";
import type { AiOutputUnsortedItem } from "./canvas-paste.ts";
import { normalizeUnsortedOrderKey, sortWithCustomOrder } from "./unsorted-order.ts";
import type { TimelineEntry } from "../timeline/model.ts";

export type UnsortedViewMode = "compact" | "card" | "grid";

export function normalizeInboxPath(raw: string): string {
  return (normalizeVaultRelPath(raw) || raw.trim()).toLowerCase();
}

// Keep the original spelling for direct, case-sensitive file lookups. Older
// installations stored lowercase paths in the same JSON array.
export function loadInboxPaths(key: string): Map<string, string> {
  const paths = new Map<string, string>();
  try {
    const raw = getLocalStorage()?.getItem(key);
    if (!raw) return paths;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return paths;
    for (const item of parsed) {
      const path = typeof item === "string" && normalizeVaultRelPath(item);
      if (path) paths.set(path.toLowerCase(), path);
    }
  } catch { /* Ignore invalid local preferences. */ }
  return paths;
}

export function saveInboxPaths(key: string, values: ReadonlyMap<string, string>): void {
  try {
    const list = [...values.values()].slice(0, 300);
    if (list.length === 0) getLocalStorage()?.removeItem(key);
    else getLocalStorage()?.setItem(key, JSON.stringify(list));
  } catch { /* A read-only storage area leaves this preference in memory for this session. */ }
}

export function loadInboxOrder(key: string): string[] {
  try {
    const raw = getLocalStorage()?.getItem(key);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of parsed) {
      if (typeof item !== "string") continue;
      const norm = normalizeUnsortedOrderKey(item);
      if (norm && !seen.has(norm)) {
        seen.add(norm);
        out.push(norm);
        if (out.length >= 300) break;
      }
    }
    return out;
  } catch {
    return [];
  }
}

export function saveInboxOrder(key: string, order: readonly string[]): void {
  try {
    const list = [...order].slice(0, 300);
    if (list.length === 0) getLocalStorage()?.removeItem(key);
    else getLocalStorage()?.setItem(key, JSON.stringify(list));
  } catch { /* A read-only storage area leaves this preference in memory for this session. */ }
}

export function loadInboxViewMode(key: string): UnsortedViewMode {
  try {
    const raw = getLocalStorage()?.getItem(key);
    if (raw === "compact" || raw === "card" || raw === "grid") return raw;
  } catch { /* Fall back to card view when storage access is restricted. */ }
  return "card";
}

export function saveInboxViewMode(key: string, mode: UnsortedViewMode): void {
  try {
    getLocalStorage()?.setItem(key, mode);
  } catch { /* A read-only storage area leaves this preference in memory for this session. */ }
}

export type UnifiedUnsortedItem =
  | {
      itemKind: "entry";
      id: string;
      entry: TimelineEntry;
      pinned: boolean;
      sortTime: number;
    }
  | {
      itemKind: "ai-output";
      id: string;
      item: AiOutputUnsortedItem;
      pinned: boolean;
      sortTime: number;
    };

/**
 * Merge Vault `待整理` entries and unmounted `AI 产出` / stashed live-frame files
 * into one unified list: newest-first by default, with manual `customOrder` applied
 * across the entire list (no hidden pinned lock bucket).
 */
export function mergeUnifiedUnsortedItems(
  entries: readonly TimelineEntry[],
  aiItems: readonly AiOutputUnsortedItem[],
  filter: "all" | "note" | "link" | "ai-output",
  customOrder: readonly string[] = [],
): UnifiedUnsortedItem[] {
  const merged: UnifiedUnsortedItem[] = [];
  if (filter !== "ai-output") {
    for (const entry of entries) {
      merged.push({
        itemKind: "entry",
        id: entry.id,
        entry,
        pinned: Boolean(entry.pinned),
        sortTime: entry.timestampMs || 0,
      });
    }
  }
  if (filter === "all" || filter === "ai-output") {
    for (const item of aiItems) {
      merged.push({
        itemKind: "ai-output",
        id: item.id,
        item,
        pinned: false,
        sortTime: item.mtime || 0,
      });
    }
  }
  merged.sort((a, b) => b.sortTime - a.sortTime);
  return sortWithCustomOrder(merged, customOrder);
}
