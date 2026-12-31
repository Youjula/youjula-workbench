import { computeColumnStackLayout } from "./frames.ts";
import type { Placement } from "./model.ts";

// yj-patch: columnPolicy:canvasNodeZLadder
/**
 * React Flow node stacking ladder (inside the transformed `.react-flow__viewport`
 * stacking context, so every value sits below node toolbars (35), the HUD
 * (`--yj-z-hud` 48), menus, popovers and `--yj-z-drag-ghost`).
 *
 * - Frames keep their parent-first projection order; values are capped so that
 *   ties beyond the cap fall back to DOM order, which is the same projection
 *   order — identical visual stacking for any frame count.
 * - Every static card shares `card` (members resolve to `max(frame + 1, card)`
 *   in React Flow, i.e. also `card`).
 * - A card being dragged (`.react-flow__node-card.dragging`, see
 *   `obsidian-host.css` / `--yj-z-node-drag`) floats at `dragging`, above all
 *   static frames and cards whether it is a column member or a free card.
 */
export const CANVAS_NODE_Z = {
  frameCeiling: 19,
  card: 20,
  dragging: 30,
  nodeToolbar: 35,
} as const;

export function canvasNodeZIndex(isFrame: boolean, projectionIndex: number): number {
  if (!isFrame) return CANVAS_NODE_Z.card;
  return Math.max(0, Math.min(CANVAS_NODE_Z.frameCeiling, Math.floor(projectionIndex)));
}

// yj-patch: columnPolicy:dropSlotAndFixedHeight
/** Returns a content-derived fixed height for a column member, or `undefined` to keep `h`. */
export type ColumnMemberHeight = (p: Placement) => number | undefined;

const byStackOrder = (a: Placement, b: Placement) => a.y - b.y || a.id.localeCompare(b.id);

/**
 * Pick the insertion slot for a card dropped into (or re-ordered inside) a column.
 *
 * One anchor of the dropped card is compared with each other member's
 * vertical midpoint, so cards of any height (100..450px+) reach every slot:
 * - moving up inside the column: the top edge (top edge in a member's upper
 *   half => take its slot, including slot 0 right under the column header,
 *   which a tall card could never reach by comparing top edges);
 * - moving down inside the column: the bottom edge (insert after every member
 *   whose midpoint lies above it);
 * - entering from outside: the centre, i.e. the same anchor `frameTarget`
 *   uses for membership, so the first and last slots are always reachable
 *   while the card still counts as dropped into the column.
 * A drop that did not move keeps its original slot.
 */
export function columnDropSlot(
  others: readonly Placement[],
  dropped: { id: string; y: number; h: number },
  previous?: { id: string; y: number },
): number {
  let slot = 0;
  if (previous !== undefined && dropped.y === previous.y) {
    for (const o of others) if (o.y < previous.y || (o.y === previous.y && o.id.localeCompare(previous.id) < 0)) slot++;
    return slot;
  }
  const anchor =
    previous === undefined
      ? dropped.y + dropped.h / 2
      : dropped.y > previous.y
        ? dropped.y + dropped.h
        : dropped.y;
  for (const o of others) if (o.y + o.h / 2 < anchor) slot++;
  return slot;
}

/**
 * Normalise a drag result before `applyColumnReflow`:
 * 1. a card dropped into / inside a column takes its content-fixed height
 *    (checklist, compact document, sub-board) so it never lands with an inner
 *    scrollbar;
 * 2. when exactly one independently dragged card lands in a column, the
 *    column is restacked with that card at `columnDropSlot`, emitting explicit
 *    stacked `y` values so the (y,id) sort in `computeColumnStackLayout`
 *    reproduces the chosen order (idempotent, same outline invariants).
 * Frames carried by their own drag, multi-card drops into the same column and
 * free frames keep the previous behaviour.
 */
export function resolveColumnDrop(
  before: readonly Placement[],
  moved: readonly Placement[],
  memberHeight?: ColumnMemberHeight,
): Placement[] {
  const beforeById = new Map(before.map((p) => [p.id, p]));
  const movedById = new Map(moved.map((p) => [p.id, p]));
  const columnOf = (id: string | undefined) => {
    if (!id) return undefined;
    const col = movedById.get(id) ?? beforeById.get(id);
    return col?.frame?.layout === "column" ? col : undefined;
  };
  const droppedByColumn = new Map<string, Placement[]>();
  for (const p of moved) {
    if (p.frame || !p.frameId || movedById.has(p.frameId) || !columnOf(p.frameId)) continue;
    const list = droppedByColumn.get(p.frameId) ?? [];
    list.push(p);
    droppedByColumn.set(p.frameId, list);
  }
  if (!droppedByColumn.size) return [...moved];
  const out = new Map(moved.map((p) => [p.id, p]));
  for (const [colId, dropped] of droppedByColumn) {
    const column = columnOf(colId)!;
    const sized = dropped.map((p) => {
      const fixed = memberHeight?.(p);
      return fixed !== undefined && Number.isFinite(fixed) && fixed > 0
        ? { ...p, h: Math.max(80, Math.round(fixed)) }
        : p;
    });
    for (const p of sized) out.set(p.id, p);
    if (sized.length !== 1) continue;
    const card = sized[0];
    const others: Placement[] = [];
    const seen = new Set<string>([card.id]);
    for (const p of [...moved, ...before]) {
      if (seen.has(p.id)) continue;
      seen.add(p.id);
      const cur = out.get(p.id) ?? p;
      if (!cur.frame && cur.frameId === colId && cur.boardId === column.boardId) others.push(cur);
    }
    others.sort(byStackOrder);
    const prev = beforeById.get(card.id);
    const slot = columnDropSlot(others, card, prev?.frameId === colId ? prev : undefined);
    const ordered = [...others.slice(0, slot), card, ...others.slice(slot)].map((p, i) => ({
      ...p,
      y: column.y + i,
    }));
    for (const p of computeColumnStackLayout(column, ordered).members) out.set(p.id, p);
  }
  return [...out.values()];
}

// yj-patch: columnPolicy:pushRightNeighbors
export const COLUMN_NEIGHBOR_GAP = 24;

type Span = { id: string; top: number; bottom: number; origRight: number; newRight: number };

const overlapsVertically = (a: { top: number; bottom: number }, b: Placement) =>
  a.top < b.y + b.h && b.y < a.bottom;

/**
 * Collision avoidance for a widening column (live preview and the committed
 * `layout.patch` share this function).
 *
 * Every top-level frame (column or group frame) on the same board that lay
 * entirely to the right of the column's starting right edge and overlaps the
 * resized column vertically is pushed right just enough to keep
 * `min(gap, original gap)` of clearance; pushed frames push their own right
 * neighbours (chain). Members move rigidly with their frame. Pushes are
 * strictly rightward and continuous: at the starting width nothing moves, and
 * shrinking back returns neighbours to their original `x`.
 */
export function pushColumnNeighbors(
  board: readonly Placement[],
  startColumn: Placement,
  resizedColumn: Placement,
  gap: number = COLUMN_NEIGHBOR_GAP,
): Placement[] {
  const startRight = startColumn.x + startColumn.w;
  const newRight = resizedColumn.x + resizedColumn.w;
  if (!(newRight > startRight)) return [];
  const candidates = board
    .filter(
      (p) =>
        p.frame &&
        !p.frameId &&
        p.id !== startColumn.id &&
        p.boardId === startColumn.boardId &&
        p.x >= startRight,
    )
    .sort((a, b) => a.x - b.x || a.id.localeCompare(b.id));
  if (!candidates.length) return [];
  const pushers: Span[] = [
    {
      id: startColumn.id,
      top: resizedColumn.y,
      bottom: resizedColumn.y + resizedColumn.h,
      origRight: startRight,
      newRight,
    },
  ];
  const shifts = new Map<string, number>();
  for (const f of candidates) {
    let dx = 0;
    for (const p of pushers) {
      if (f.x < p.origRight || !overlapsVertically(p, f)) continue;
      const keep = Math.min(gap, f.x - p.origRight);
      dx = Math.max(dx, p.newRight + keep - f.x);
    }
    if (dx <= 0) continue;
    dx = Math.ceil(dx);
    shifts.set(f.id, dx);
    pushers.push({ id: f.id, top: f.y, bottom: f.y + f.h, origRight: f.x + f.w, newRight: f.x + f.w + dx });
  }
  if (!shifts.size) return [];
  const out: Placement[] = [];
  for (const p of board) {
    const dx = shifts.get(p.id) ?? (p.frameId ? shifts.get(p.frameId) : undefined);
    if (dx && p.boardId === startColumn.boardId) out.push({ ...p, x: p.x + dx });
  }
  return out;
}
