import { normalizeVaultRelPath } from "../../core/domain.ts";

const MAX_UNSORTED_ORDER_ITEMS = 300;
const AI_OUTPUT_PREFIX = "ai-output:";

export function normalizeUnsortedOrderKey(id: string): string {
  const trimmed = id.trim();
  if (!trimmed) return "";
  if (trimmed.toLowerCase().startsWith(AI_OUTPUT_PREFIX)) {
    const rel = trimmed.slice(AI_OUTPUT_PREFIX.length);
    const norm = normalizeVaultRelPath(rel) || rel;
    return `${AI_OUTPUT_PREFIX}${norm.toLowerCase()}`;
  }
  return (normalizeVaultRelPath(trimmed) || trimmed).toLowerCase();
}

function dedupeOrderKeys(keys: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of keys) {
    const key = normalizeUnsortedOrderKey(raw);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(key);
    if (out.length >= MAX_UNSORTED_ORDER_ITEMS) break;
  }
  return out;
}

/**
 * Sort `items` (assumed to be in default newest-first order) according to `customOrder`.
 * Newly created items that have not been positioned in `customOrder` stay at the top
 * in their default order; positioned items follow in ascending `customOrder` index.
 */
export function sortWithCustomOrder<T extends { id: string }>(
  items: readonly T[],
  customOrder: readonly string[],
): T[] {
  if (customOrder.length === 0 || items.length <= 1) {
    return [...items];
  }
  const indexMap = new Map<string, number>();
  let orderIdx = 0;
  for (const raw of customOrder) {
    const key = normalizeUnsortedOrderKey(raw);
    if (key && !indexMap.has(key)) {
      indexMap.set(key, orderIdx++);
    }
  }
  if (indexMap.size === 0) return [...items];

  const unranked: T[] = [];
  const ranked: Array<{ item: T; rank: number }> = [];
  for (const item of items) {
    const key = normalizeUnsortedOrderKey(item.id);
    const rank = key ? indexMap.get(key) : undefined;
    if (rank === undefined) {
      unranked.push(item);
    } else {
      ranked.push({ item, rank });
    }
  }
  ranked.sort((a, b) => a.rank - b.rank);
  return [...unranked, ...ranked.map((r) => r.item)];
}

/**
 * Reorder `draggedId` within `visibleIds` so it lands at slot `insertBeforeIndex`
 * (measured BEFORE removal, i.e., `0..visibleIds.length`), preserving any hidden/filtered
 * keys already tracked in `customOrder`.
 */
export function reorderUnsortedList(
  visibleIds: readonly string[],
  customOrder: readonly string[],
  draggedId: string,
  insertBeforeIndex: number,
): string[] {
  const draggedKey = normalizeUnsortedOrderKey(draggedId);
  const visibleKeys = visibleIds
    .map((id) => normalizeUnsortedOrderKey(id))
    .filter(Boolean);
  const fromIndex = visibleKeys.indexOf(draggedKey);
  const clampedInsert = Math.max(
    0,
    Math.min(visibleKeys.length, Math.round(insertBeforeIndex)),
  );
  if (
    !draggedKey ||
    fromIndex < 0 ||
    clampedInsert === fromIndex ||
    clampedInsert === fromIndex + 1
  ) {
    return dedupeOrderKeys(customOrder);
  }

  const nextVisible = [...visibleKeys];
  nextVisible.splice(fromIndex, 1);
  const targetIdx = clampedInsert > fromIndex ? clampedInsert - 1 : clampedInsert;
  nextVisible.splice(targetIdx, 0, draggedKey);

  const visibleSet = new Set(nextVisible);
  const preservedTail = customOrder
    .map((id) => normalizeUnsortedOrderKey(id))
    .filter((key) => key && !visibleSet.has(key));
  return dedupeOrderKeys([...nextVisible, ...preservedTail]);
}

/**
 * Insert or move `insertedId` (e.g. a card stashed back from the canvas) into `visibleIds`
 * at `insertBeforeIndex` (`null` prepends to index `0`), preserving non-visible keys.
 */
export function insertIntoUnsortedOrder(
  visibleIds: readonly string[],
  customOrder: readonly string[],
  insertedId: string,
  insertBeforeIndex: number | null,
): string[] {
  const insertedKey = normalizeUnsortedOrderKey(insertedId);
  if (!insertedKey) return dedupeOrderKeys(customOrder);

  const visibleKeys = visibleIds
    .map((id) => normalizeUnsortedOrderKey(id))
    .filter((key) => key && key !== insertedKey);

  const slot =
    insertBeforeIndex === null
      ? 0
      : Math.max(0, Math.min(visibleKeys.length, Math.round(insertBeforeIndex)));
  visibleKeys.splice(slot, 0, insertedKey);

  const visibleSet = new Set(visibleKeys);
  const preservedTail = customOrder
    .map((id) => normalizeUnsortedOrderKey(id))
    .filter((key) => key && !visibleSet.has(key));
  return dedupeOrderKeys([...visibleKeys, ...preservedTail]);
}

/**
 * Compute insertion slot `0..itemRects.length` inside a vertical list given `pointerY`.
 */
export function computeListInsertionIndex(
  itemRects: readonly { top: number; height: number }[],
  pointerY: number,
): number {
  for (let i = 0; i < itemRects.length; i++) {
    const r = itemRects[i];
    if (pointerY < r.top + r.height / 2) {
      return i;
    }
  }
  return itemRects.length;
}

export function computeGridOrListInsertionIndex(
  itemRects: readonly { top: number; bottom: number; height: number; left?: number; width?: number }[],
  pointerX: number,
  pointerY: number,
  isGrid: boolean,
): number {
  if (!isGrid || itemRects.length === 0) return computeListInsertionIndex(itemRects, pointerY);
  for (let i = 0; i < itemRects.length; i++) {
    const r = itemRects[i];
    if (pointerY < r.top) return i;
    if (pointerY <= r.bottom) {
      const left = r.left ?? 0;
      const width = r.width ?? 0;
      if (width > 0 && pointerX < left + width / 2) return i;
      if (i + 1 < itemRects.length && Math.abs(itemRects[i + 1].top - r.top) < 8) {
        if (pointerX <= (itemRects[i + 1].left ?? left + width)) return i + 1;
        continue;
      }
      return i + 1;
    }
  }
  return itemRects.length;
}

/**
 * Offset `(baseX, baseY)` diagonally by `step` px if an existing non-frame placement
 * already sits within `16px` on both axes so repeated quick-placements cascade cleanly.
 */
export function computeStaggeredDropPoint(
  baseX: number,
  baseY: number,
  existingPlacements: readonly { x: number; y: number; frame?: unknown }[],
  step = 28,
): { x: number; y: number } {
  let x = Math.round(baseX);
  let y = Math.round(baseY);
  const cards = existingPlacements.filter((p) => !p.frame);
  for (let attempt = 0; attempt < 10; attempt++) {
    const collides = cards.some(
      (p) => Math.abs(p.x - x) < 16 && Math.abs(p.y - y) < 16,
    );
    if (!collides) break;
    x += step;
    y += step;
  }
  return { x, y };
}
