import type { Placement } from "./model.ts";

// yj-patch: frames:columnLayout
export const COLUMN_LAYOUT = {
  topPadding: 56,
  padX: 14,
  gap: 8,
  padBottom: 16,
  minWidth: 280,
  maxWidth: 680,
  minHeight: 220,
  maxEmptyHeight: 560,
  maxFlexibleMemberHeight: 560,
  defaultWidth: 360,
  defaultHeight: 360,
} as const;

export type ColumnHeightConstraint = {
  minHeight: number;
  fixedHeight?: number;
  maxHeight?: number;
};

export type ColumnResizeConstraints = {
  minWidth?: number;
  maxWidth?: number;
  minHeights?: Readonly<Record<string, number>>;
  maxHeights?: Readonly<Record<string, number>>;
  fixedHeights?: Readonly<Record<string, number>>;
};

export function columnWidthBounds(
  memberMinWidths: readonly number[],
): { minWidth: number; maxWidth: number } {
  const maxMemberMin = memberMinWidths.reduce(
    (max, mw) => Math.max(max, Math.max(180, Math.round(mw)) + COLUMN_LAYOUT.padX * 2),
    COLUMN_LAYOUT.minWidth,
  );
  return {
    minWidth: Math.min(COLUMN_LAYOUT.maxWidth, maxMemberMin),
    maxWidth: COLUMN_LAYOUT.maxWidth,
  };
}

export function columnHeightBounds(
  members: readonly ColumnHeightConstraint[],
): { minHeight: number; maxHeight: number } {
  if (!members.length) {
    return {
      minHeight: COLUMN_LAYOUT.minHeight,
      maxHeight: COLUMN_LAYOUT.maxEmptyHeight,
    };
  }
  const chromeH =
    COLUMN_LAYOUT.topPadding +
    COLUMN_LAYOUT.padBottom +
    (members.length - 1) * COLUMN_LAYOUT.gap;
  let sumMin = 0;
  let sumMax = 0;
  for (const m of members) {
    if (m.fixedHeight !== undefined) {
      const fixed = Math.max(80, Math.round(m.fixedHeight));
      sumMin += fixed;
      sumMax += fixed;
    } else {
      const minH = Math.max(80, Math.round(m.minHeight));
      const maxH = Math.max(
        minH,
        Math.round(m.maxHeight ?? COLUMN_LAYOUT.maxFlexibleMemberHeight),
      );
      sumMin += minH;
      sumMax += maxH;
    }
  }
  return {
    minHeight: Math.max(COLUMN_LAYOUT.minHeight, chromeH + sumMin),
    maxHeight: Math.max(COLUMN_LAYOUT.minHeight, chromeH + sumMax),
  };
}

export function computeColumnStackLayout(
  column: Placement,
  members: Placement[],
): { column: Placement; members: Placement[] } {
  const innerW = Math.max(220, Math.round(column.w - COLUMN_LAYOUT.padX * 2));
  const innerX = Math.round(column.x + COLUMN_LAYOUT.padX);
  const ordered = [...members].sort(
    (a, b) => a.y - b.y || a.id.localeCompare(b.id),
  );
  if (!ordered.length) {
    return {
      column: { ...column, h: COLUMN_LAYOUT.minHeight },
      members: [],
    };
  }
  let curY = Math.round(column.y + COLUMN_LAYOUT.topPadding);
  const nextMembers = ordered.map((m) => {
    const next: Placement = {
      ...m,
      frameId: column.id,
      x: innerX,
      y: curY,
      w: innerW,
    };
    curY += Math.round(m.h) + COLUMN_LAYOUT.gap;
    return next;
  });
  const totalH = Math.max(
    COLUMN_LAYOUT.minHeight,
    curY - COLUMN_LAYOUT.gap + COLUMN_LAYOUT.padBottom - Math.round(column.y),
  );
  return {
    column: { ...column, h: totalH },
    members: nextMembers,
  };
}

export function resizeColumnWithMembers(
  startColumn: Placement,
  startMembers: Placement[],
  nextRect: { x: number; y: number; w: number; h: number },
  constraints?: ColumnResizeConstraints,
): { column: Placement; members: Placement[] } {
  const minW = Math.max(240, Math.round(constraints?.minWidth ?? COLUMN_LAYOUT.minWidth));
  const maxW = Math.max(minW, Math.round(constraints?.maxWidth ?? COLUMN_LAYOUT.maxWidth));
  const clampedW = Math.max(minW, Math.min(maxW, Math.round(nextRect.w)));
  if (!startMembers.length) {
    const emptyCol: Placement = {
      ...startColumn,
      x: Math.round(nextRect.x),
      y: Math.round(nextRect.y),
      w: clampedW,
      h: Math.max(
        COLUMN_LAYOUT.minHeight,
        Math.min(COLUMN_LAYOUT.maxEmptyHeight, Math.round(nextRect.h)),
      ),
    };
    return { column: emptyCol, members: [] };
  }
  const resizedCol: Placement = {
    ...startColumn,
    x: Math.round(nextRect.x),
    y: Math.round(nextRect.y),
    w: clampedW,
    h: Math.max(COLUMN_LAYOUT.minHeight, Math.round(nextRect.h)),
  };
  const ordered = [...startMembers].sort(
    (a, b) => a.y - b.y || a.id.localeCompare(b.id),
  );
  const heightChanged =
    Math.abs(Math.round(nextRect.h) - Math.round(startColumn.h)) >= 2;
  const nextH = ordered.map((m) => Math.max(80, Math.round(m.h)));
  const flexIndices: number[] = [];
  let fixedSum = 0;

  for (let i = 0; i < ordered.length; i++) {
    const fixed = constraints?.fixedHeights?.[ordered[i].id];
    if (fixed !== undefined) {
      const clampedFixed = Math.max(80, Math.round(fixed));
      nextH[i] = clampedFixed;
      fixedSum += clampedFixed;
    } else {
      flexIndices.push(i);
    }
  }

  if (flexIndices.length > 0 && heightChanged) {
    const chromeH =
      COLUMN_LAYOUT.topPadding +
      COLUMN_LAYOUT.padBottom +
      (ordered.length - 1) * COLUMN_LAYOUT.gap;
    const floors = ordered.map((m) =>
      Math.max(80, Math.round(constraints?.minHeights?.[m.id] ?? 120)),
    );
    const ceilings = ordered.map((m, i) =>
      Math.max(
        floors[i],
        Math.round(
          constraints?.maxHeights?.[m.id] ?? COLUMN_LAYOUT.maxFlexibleMemberHeight,
        ),
      ),
    );
    const weights = ordered.map((m) => Math.max(80, Math.round(m.h)));
    const flexMinSum = flexIndices.reduce((acc, idx) => acc + floors[idx], 0);
    const flexMaxSum = flexIndices.reduce((acc, idx) => acc + ceilings[idx], 0);
    const targetFlexSum = Math.max(
      flexMinSum,
      Math.min(flexMaxSum, Math.round(nextRect.h) - chromeH - fixedSum),
    );

    const locked = new Array<boolean>(ordered.length).fill(false);
    let remaining = targetFlexSum;

    while (true) {
      let freeWeightSum = 0;
      for (const idx of flexIndices) {
        if (!locked[idx]) freeWeightSum += weights[idx];
      }
      if (freeWeightSum <= 0) break;
      const roundRemaining = remaining;
      let hitBound = false;
      // yj-patch: frames:waterFillBreakOnBound
      for (const idx of flexIndices) {
        if (locked[idx]) continue;
        const share = (roundRemaining * weights[idx]) / freeWeightSum;
        if (share <= floors[idx]) {
          nextH[idx] = floors[idx];
          locked[idx] = true;
          remaining -= floors[idx];
          hitBound = true;
          break;
        } else if (share >= ceilings[idx]) {
          nextH[idx] = ceilings[idx];
          locked[idx] = true;
          remaining -= ceilings[idx];
          hitBound = true;
          break;
        }
      }
      if (!hitBound) break;
    }

    const unlocked = flexIndices.filter((idx) => !locked[idx]);
    const freeWeightSum = unlocked.reduce((acc, idx) => acc + weights[idx], 0);
    if (unlocked.length > 0 && freeWeightSum > 0) {
      for (const idx of unlocked) {
        const raw = Math.round((remaining * weights[idx]) / freeWeightSum);
        nextH[idx] = Math.max(floors[idx], Math.min(ceilings[idx], raw));
      }
    }
    const usedTotal = flexIndices.reduce((acc, idx) => acc + nextH[idx], 0);
    let diff = targetFlexSum - usedTotal;
    const adjustTargets = unlocked.length > 0 ? unlocked : flexIndices;
    while (diff !== 0) {
      let progressed = false;
      for (const pool of [adjustTargets, flexIndices]) {
        for (const idx of pool) {
          if (diff > 0 && nextH[idx] < ceilings[idx]) {
            nextH[idx]++;
            diff--;
            progressed = true;
          } else if (diff < 0 && nextH[idx] > floors[idx]) {
            nextH[idx]--;
            diff++;
            progressed = true;
          }
          if (diff === 0) break;
        }
        if (diff === 0 || progressed) break;
      }
      if (!progressed) break;
    }
  }

  const scaled = ordered.map((m, i) => ({ ...m, h: nextH[i] }));
  return computeColumnStackLayout(resizedCol, scaled);
}

export function applyColumnReflow(
  boardPlacements: Placement[],
  patchedPlacements: Placement[],
  removedIds?: ReadonlySet<string>,
): Placement[] {
  const beforeMap = new Map(boardPlacements.map((p) => [p.id, p]));
  const afterMap = new Map(boardPlacements.map((p) => [p.id, p]));
  const deltaMap = new Map<string, Placement>();
  for (const id of removedIds ?? []) {
    afterMap.delete(id);
  }
  for (const p of patchedPlacements) {
    if (removedIds?.has(p.id)) continue;
    afterMap.set(p.id, p);
    deltaMap.set(p.id, p);
  }
  const affectedColumns = new Set<string>();
  for (const p of patchedPlacements) {
    if (removedIds?.has(p.id)) continue;
    if (p.frame?.layout === "column") affectedColumns.add(p.id);
    const prevParent = beforeMap.get(p.id)?.frameId;
    if (prevParent) affectedColumns.add(prevParent);
    if (p.frameId) affectedColumns.add(p.frameId);
  }
  for (const id of removedIds ?? []) {
    const prevParent = beforeMap.get(id)?.frameId;
    if (prevParent) affectedColumns.add(prevParent);
  }
  // yj-patch: frames:groupedColumnReflow
  // Group column members in one pass instead of rescanning every placement per column.
  // Reflowing column A only rewrites A and A's own members, so other columns' member
  // sets and values are unchanged; insertion order (the stable-sort tiebreak) is kept.
  const membersByColumn = new Map<string, Placement[]>();
  for (const colId of affectedColumns) {
    if (afterMap.get(colId)?.frame?.layout === "column") membersByColumn.set(colId, []);
  }
  if (membersByColumn.size > 0) {
    for (const p of afterMap.values()) {
      if (p.frame || !p.frameId) continue;
      membersByColumn.get(p.frameId)?.push(p);
    }
  }
  for (const colId of affectedColumns) {
    const col = afterMap.get(colId);
    if (!col || col.frame?.layout !== "column") continue;
    const members = membersByColumn.get(colId) ?? [];
    const { column: nextCol, members: nextMembers } = computeColumnStackLayout(
      col,
      members,
    );
    afterMap.set(nextCol.id, nextCol);
    deltaMap.set(nextCol.id, nextCol);
    for (const m of nextMembers) {
      afterMap.set(m.id, m);
      deltaMap.set(m.id, m);
    }
  }
  return [...deltaMap.values()];
}

// Resize only the container. Persisted member coordinates are always world-space.
export function fitFrame(frame: Placement, placements: Placement[]): Placement {
  const members = placements.filter(
    (p) => p.frameId === frame.id && p.boardId === frame.boardId,
  );
  if (frame.frame?.layout === "column") {
    return computeColumnStackLayout(frame, members).column;
  }
  if (!members.length) return { ...frame, w: 320, h: 240 };
  // yj-patch: frames:fitFrameSinglePass
  let minX = Infinity;
  let minY = Infinity;
  let maxR = -Infinity;
  let maxB = -Infinity;
  for (const p of members) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxR = Math.max(maxR, p.x + p.w);
    maxB = Math.max(maxB, p.y + p.h);
  }
  const x = minX - 24;
  const y = minY - 64;
  return {
    ...frame,
    x,
    y,
    w: Math.max(240, maxR - x + 24),
    h: Math.max(160, maxB - y + 24),
  };
}
export type FramePosition = {
  id: string;
  parentId?: string;
  position: { x: number; y: number };
};
// Parent-first stable order is also the overlap hit-test/z-index order.
export function frameProjection(placements: Placement[]): FramePosition[] {
  const byId = new Map(placements.map((p) => [p.id, p]));
  return [...placements]
    .sort(
      (a, b) =>
        Number(!!b.frame) - Number(!!a.frame) || a.id.localeCompare(b.id),
    )
    .map((p) => {
      const parent = p.frameId ? byId.get(p.frameId) : undefined;
      return {
        id: p.id,
        ...(parent ? { parentId: parent.id } : {}),
        position: { x: p.x - (parent?.x ?? 0), y: p.y - (parent?.y ?? 0) },
      };
    });
}
export function worldPosition(node: FramePosition, nodes: FramePosition[]) {
  const parent = node.parentId
    ? nodes.find((p) => p.id === node.parentId)
    : undefined;
  return {
    x: node.position.x + (parent?.position.x ?? 0),
    y: node.position.y + (parent?.position.y ?? 0),
  };
}
// yj-patch: frames:presortedFrameTarget
function findFrameTargetSorted(
  placement: Placement,
  sortedFrames: readonly Placement[],
): Placement | undefined {
  const cx = placement.x + placement.w / 2;
  const cy = placement.y + placement.h / 2;
  return sortedFrames.find(
    (f) =>
      f.boardId === placement.boardId &&
      cx >= f.x &&
      cx <= f.x + f.w &&
      cy >= f.y + 48 &&
      cy <= f.y + f.h,
  );
}
// Shared by live feedback and the final move/copy transaction.
// yj-patch: frames:linearFrameTarget
// Equivalent to `filter(frame && sameBoard).sort(desc id).find(contains)`: the first match in
// descending-id order is the containing frame with the greatest id (earliest index on ties,
// matching the stable sort), found in one O(F) pass without sorting per call.
export function frameTarget(placement: Placement, frames: Placement[]) {
  const cx = placement.x + placement.w / 2;
  const cy = placement.y + placement.h / 2;
  let best: Placement | undefined;
  for (const f of frames) {
    if (
      !f.frame ||
      f.boardId !== placement.boardId ||
      !(cx >= f.x && cx <= f.x + f.w && cy >= f.y + 48 && cy <= f.y + f.h)
    )
      continue;
    if (!best || f.id.localeCompare(best.id) > 0) best = f;
  }
  return best;
}
export function copyPositions(
  placements: Placement[],
  ids: string[],
  offset: { x: number; y: number },
) {
  // yj-patch: frames:skipSubboardInCopyPositions
  const selected = new Set(ids);
  const copies = placements.filter(
    (p) =>
      !p.subBoardId &&
      (selected.has(p.id) || (!!p.frameId && selected.has(p.frameId))),
  );
  const sortedFrames = placements
    .filter((f) => f.frame)
    .sort((a, b) => b.id.localeCompare(a.id));
  return copies.map((p) => {
    const next = { ...p, x: p.x + offset.x, y: p.y + offset.y };
    if (!p.frame && !(p.frameId && selected.has(p.frameId))) {
      const target = findFrameTargetSorted(next, sortedFrames);
      if (target) next.frameId = target.id;
      else delete next.frameId;
    }
    return next;
  });
}
export function frameDrag(
  placements: Placement[],
  dragged: FramePosition[],
): Placement[] {
  const moves = new Map(dragged.map((n) => [n.id, n.position]));
  const byId = new Map(placements.map((p) => [p.id, p]));
  const frames = placements
    .filter((p) => p.frame)
    .map((p) => ({ ...p, ...moves.get(p.id) }))
    .sort((a, b) => b.id.localeCompare(a.id));
  return placements
    .filter((p) => moves.has(p.id) || (!!p.frameId && moves.has(p.frameId)))
    .map((p) => {
      const parent = p.frameId ? byId.get(p.frameId) : undefined;
      const parentPosition = parent
        ? (moves.get(parent.id) ?? parent)
        : undefined;
      const local = moves.get(p.id);
      const next = {
        ...p,
        x: local
          ? local.x + (parentPosition?.x ?? 0)
          : p.x + (parentPosition?.x ?? 0) - (parent?.x ?? 0),
        y: local
          ? local.y + (parentPosition?.y ?? 0)
          : p.y + (parentPosition?.y ?? 0) - (parent?.y ?? 0),
      };
      // A parent's gesture carries its members; only independently dragged cards hit-test.
      if (!p.frame && !(p.frameId && moves.has(p.frameId))) {
        const target = findFrameTargetSorted(next, frames);
        if (target) next.frameId = target.id;
        else delete next.frameId;
      }
      return next;
    });
}
