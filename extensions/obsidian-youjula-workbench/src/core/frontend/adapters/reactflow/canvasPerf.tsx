// yj-patch: canvasPerf:gpuGridAndGraphCache
import { memo, useEffect, useRef } from "react";
import { Position, useStoreApi, type Edge, type Node } from "@xyflow/react";
import { titleKey } from "../../application/titleDrafts.ts";
import type { Workspace } from "../../application/workspace";
import type { Card, LayerCategory, Placement, Relation } from "../../../shared/domain/model";

const BASE_DOT_GAP = 20;
const TILE_PAD_PX = 96;

export interface CachedPort {
  id: string;
  type: "source" | "target";
  position: Position;
  percent: number;
}

export const EMPTY_PORTS: CachedPort[] = [];

/**
 * Pure GPU-composited dot grid background.
 * During X/Y canvas panning at constant zoom, updates ONLY `transform: translate3d(modX, modY, 0)`
 * on an oversized tiled layer via direct Zustand store subscription — zero React re-renders,
 * zero SVG <pattern> DOM mutations, and zero Skia background re-rasterization per pan frame.
 */
export const GpuDotBackground = memo(function GpuDotBackground() {
  const storeApi = useStoreApi();
  const tileRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = tileRef.current;
    if (!el) return;
    let lastZoom = Number.NaN;
    let lastRadiusBucket = -1;
    let lastTx = Number.NaN;
    let lastTy = Number.NaN;

    const applyTransform = (transform: [number, number, number]) => {
      const [tx, ty, zoom] = transform;
      if (tx === lastTx && ty === lastTy && zoom === lastZoom) return;
      const step = Math.max(4, BASE_DOT_GAP * zoom);
      if (zoom !== lastZoom) {
        lastZoom = zoom;
        const clamped = Math.max(0.65, Math.min(2.2, zoom));
        const radiusBucket = Math.round(clamped / 0.2);
        if (radiusBucket !== lastRadiusBucket) {
          lastRadiusBucket = radiusBucket;
          const radius = radiusBucket * 0.2;
          el.style.backgroundImage = `radial-gradient(circle, var(--canvas-dot) ${radius.toFixed(2)}px, transparent ${(radius + 0.35).toFixed(2)}px)`;
        }
        el.style.backgroundSize = `${step.toFixed(3)}px ${step.toFixed(3)}px`;
      }
      lastTx = tx;
      lastTy = ty;
      const modX = ((tx % step) + step) % step;
      const modY = ((ty % step) + step) % step;
      el.style.transform = `translate3d(${modX.toFixed(2)}px, ${modY.toFixed(2)}px, 0)`;
    };

    applyTransform(storeApi.getState().transform);
    return storeApi.subscribe((state, prevState) => {
      if (state.transform !== prevState.transform) applyTransform(state.transform);
    });
  }, [storeApi]);

  return (
    <div
      className="react-flow__background yj-gpu-dot-grid-wrap"
      aria-hidden="true"
      style={{
        position: "absolute",
        inset: 0,
        overflow: "hidden",
        pointerEvents: "none",
        zIndex: 0,
        backgroundColor: "var(--canvas)",
      }}
    >
      <div
        ref={tileRef}
        className="yj-gpu-dot-grid"
        style={{
          position: "absolute",
          inset: -TILE_PAD_PX,
          pointerEvents: "none",
          willChange: "transform",
          backfaceVisibility: "hidden",
        }}
      />
    </div>
  );
});

interface CachedVisibleCard {
  rawCard: Card; worldX: number; worldY: number; w: number; h: number; projected: Card;
}

interface CachedDisplayNode<TNode extends Node> {
  contextKey: string; rawNode: TNode; projectedCard: Card; portsSig: string; nodeSig: string;
  selected: boolean; selectable: boolean; className: string | undefined; draggable: boolean;
  zIndex: string | number | undefined; opacity: string; pointerEvents: "none" | undefined;
  flowNode: TNode;
}

interface CachedDisplayEdge {
  contextKey: string; cardA: Card; cardB: Card; portA: CachedPort; portB: CachedPort;
  source: string; target: string; sh: string; th: string; selected: boolean; selectable: boolean;
  path: string; stroke: string | number; highlighted: boolean; opacity: number;
  hiddenNonInteractive: boolean; edge: Edge;
}

export interface BoardSelectionSummary {
  boardCards: Card[];
  boardRelations: Relation[];
  selectedSet: Set<string>;
  selectedRelSet: Set<string>;
  selectionCount: number;
  selectedDirty: boolean;
  selectedFrames: number;
  memberCountByFrame: Map<string, number>;
  memberSigByFrame: Map<string, string>;
  focus: Set<string>;
  selectedColumnIds: Set<string>;
  carriedFrames: Set<string>;
  targetFrames: Set<string | undefined>;
  leavingFrames: Set<string>;
  contextKey: string;
}

export interface FrameContextOptions {
  focus: boolean;
  ghost: number;
  edges: boolean;
  path: string;
  stroke: string | number;
  layers: Record<LayerCategory, boolean>;
}

/**
 * Preserves strict `===` object identity for stationary `FlowNode`s and unaffected `Edge`s
 * across drag/selection frames so `@xyflow/system`'s `adoptUserNodes` (`checkEquality: true`)
 * skips O(N) internal node re-adoption and avoids re-rendering stationary `NodeWrapper`s.
 */
export class CanvasGraphMemoCache<TNode extends Node> {
  private visibleCards = new Map<string, CachedVisibleCard>();
  private nodes = new Map<string, CachedDisplayNode<TNode>>();
  private edges = new Map<string, CachedDisplayEdge>();
  private lastDisplay: TNode[] = [];
  private lastEdges: Edge[] = [];
  private contextKey = "";
  private boardDataCache: {
    state: unknown; active: string; version: number; geomGen: number; epoch: number;
    cards: Card[]; relations: Relation[]; cardById: Map<string, Card>;
  } | null = null;
  private summaryCache: { contextKey: string; summary: BoardSelectionSummary } | null = null;

  beginFrame(
    w: Workspace,
    options: FrameContextOptions,
    activeGesture: boolean,
    feedbackSig: string,
    feedback: Placement[],
    gesturePlacements: Placement[] | undefined,
  ): BoardSelectionSummary {
    const version = w.version();
    let bd = this.boardDataCache;
    if (
      !bd || bd.state !== w.state || bd.active !== w.active ||
      bd.version !== version || bd.geomGen !== w.geometryGeneration || bd.epoch !== w.gestureEpoch
    ) {
      const cards = w.cards;
      const relations = w.relations;
      bd = {
        state: w.state, active: w.active, version, geomGen: w.geometryGeneration, epoch: w.gestureEpoch,
        cards, relations, cardById: new Map(cards.map((c) => [c.id, c])),
      };
      this.boardDataCache = bd;
    }

    const layersBits = `${options.layers.note ? 1 : 0}${options.layers.link ? 1 : 0}${options.layers.media ? 1 : 0}${options.layers.citation ? 1 : 0}${options.layers.frame ? 1 : 0}${options.layers.cast ? 1 : 0}${options.layers.subboard ? 1 : 0}`;
    const contextKey = `${version}|${w.active}|${w.geometryGeneration}|${w.gestureEpoch}|${w.busy ? 1 : 0}|${w.writable ? 1 : 0}|${w.gestureWritable ? 1 : 0}|${w.error ? 1 : 0}|${w.selected.join(",")}|${w.selectedRelations.join(",")}|${options.focus ? 1 : 0}|${options.ghost}|${options.edges ? 1 : 0}|${options.path}|${options.stroke}|${layersBits}|${activeGesture ? 1 : 0}|${feedback.length ? feedbackSig : ""}`;
    this.contextKey = contextKey;

    if (
      this.summaryCache &&
      this.summaryCache.contextKey === contextKey &&
      this.summaryCache.summary.boardCards === bd.cards &&
      this.summaryCache.summary.boardRelations === bd.relations
    ) {
      return this.summaryCache.summary;
    }

    const selectedSet = new Set(w.selected);
    const selectedRelSet = new Set(w.selectedRelations);
    const selectionCount = w.selected.length;
    let selectedDirty = false;
    let selectedFrames = 0;
    const memberCountByFrame = new Map<string, number>();
    const memberSigByFrame = new Map<string, string>();
    for (const cardItem of bd.cards) {
      if (selectedSet.has(cardItem.id)) {
        if (cardItem.frame) selectedFrames++;
        if (!selectedDirty && w.nodeState(cardItem).dirty) selectedDirty = true;
      }
      if (!cardItem.frame && cardItem.frameId) {
        memberCountByFrame.set(cardItem.frameId, (memberCountByFrame.get(cardItem.frameId) ?? 0) + 1);
        const dg = w.drafts.get(cardItem.sourceId)?.generation ?? 0;
        memberSigByFrame.set(cardItem.frameId, (memberSigByFrame.get(cardItem.frameId) ?? "") + `${cardItem.id}:${cardItem.h}:${dg},`);
      }
    }
    const focus = new Set(w.selected);
    if (selectionCount > 0) {
      for (const e of bd.relations) {
        if (selectedSet.has(e.from) || selectedSet.has(e.to)) {
          focus.add(e.from);
          focus.add(e.to);
        }
      }
    }
    const selectedColumnIds = new Set<string>();
    for (const sid of selectedSet) {
      const sc = bd.cardById.get(sid);
      if (sc && !sc.frame && sc.frameId && bd.cardById.get(sc.frameId)?.frame?.layout === "column") {
        selectedColumnIds.add(sc.frameId);
      }
    }
    const carriedFrames = feedback.length ? new Set(feedback.filter((p) => p.frame).map((p) => p.id)) : new Set<string>();
    const targetFrames = feedback.length
      ? new Set(feedback.filter((p) => !p.frame && p.frameId && !carriedFrames.has(p.frameId)).map((p) => p.frameId))
      : new Set<string | undefined>();
    const leavingFrames = new Set<string>();
    if (feedback.length && gesturePlacements?.length) {
      const gestureBefore = new Map<string, Placement>();
      for (const a of gesturePlacements) if (!gestureBefore.has(a.id)) gestureBefore.set(a.id, a);
      for (const p of feedback) {
        const before = gestureBefore.get(p.id);
        if (before?.frameId && before.frameId !== p.frameId) leavingFrames.add(before.frameId);
      }
    }

    const summary: BoardSelectionSummary = {
      boardCards: bd.cards, boardRelations: bd.relations, selectedSet, selectedRelSet,
      selectionCount, selectedDirty, selectedFrames, memberCountByFrame, memberSigByFrame,
      focus, selectedColumnIds, carriedFrames, targetFrames, leavingFrames, contextKey,
    };
    this.summaryCache = { contextKey, summary };
    return summary;
  }

  resolveProjectedCard(id: string, rawCard: Card, worldX: number, worldY: number, w: number, h: number): Card {
    const hit = this.visibleCards.get(id);
    if (hit && hit.rawCard === rawCard && hit.worldX === worldX && hit.worldY === worldY && hit.w === w && hit.h === h) {
      return hit.projected;
    }
    const projected: Card = { ...rawCard, x: worldX, y: worldY, w, h };
    this.visibleCards.set(id, { rawCard, worldX, worldY, w, h, projected });
    return projected;
  }

  tryFastNode(id: string, rawNode: TNode, projectedCard: Card, portsSig: string): TNode | null {
    const hit = this.nodes.get(id);
    if (hit && hit.contextKey === this.contextKey && hit.rawNode === rawNode && hit.projectedCard === projectedCard && hit.portsSig === portsSig) {
      return hit.flowNode;
    }
    return null;
  }

  resolveNode(
    id: string, rawNode: TNode, projectedCard: Card, portsSig: string, nodeSig: string,
    selected: boolean, selectable: boolean, className: string | undefined, draggable: boolean,
    zIndex: string | number | undefined, opacity: string, pointerEvents: "none" | undefined,
    build: () => TNode,
  ): TNode {
    const hit = this.nodes.get(id);
    if (
      hit && hit.rawNode === rawNode && hit.projectedCard === projectedCard &&
      hit.portsSig === portsSig && hit.nodeSig === nodeSig && hit.selected === selected &&
      hit.selectable === selectable && hit.className === className && hit.draggable === draggable &&
      hit.zIndex === zIndex && hit.opacity === opacity && hit.pointerEvents === pointerEvents
    ) {
      hit.contextKey = this.contextKey;
      return hit.flowNode;
    }
    const flowNode = build();
    this.nodes.set(id, {
      contextKey: this.contextKey, rawNode, projectedCard, portsSig, nodeSig,
      selected, selectable, className, draggable, zIndex, opacity, pointerEvents, flowNode,
    });
    return flowNode;
  }

  finalizeNodes(next: TNode[]): TNode[] {
    if (this.nodes.size > next.length * 2 + 32) {
      const alive = new Set(next.map((n) => n.id));
      for (const k of this.nodes.keys()) if (!alive.has(k)) this.nodes.delete(k);
      for (const k of this.visibleCards.keys()) if (!alive.has(k)) this.visibleCards.delete(k);
    }
    if (next.length === this.lastDisplay.length && next.every((n, idx) => n === this.lastDisplay[idx])) {
      return this.lastDisplay;
    }
    this.lastDisplay = next;
    return next;
  }

  tryFastEdge(id: string, cardA: Card, cardB: Card): { edge: Edge; portA: CachedPort; portB: CachedPort } | null {
    const hit = this.edges.get(id);
    if (hit && hit.contextKey === this.contextKey && hit.cardA === cardA && hit.cardB === cardB) {
      return { edge: hit.edge, portA: hit.portA, portB: hit.portB };
    }
    return null;
  }

  resolveEdge(
    id: string, cardA: Card, cardB: Card, portA: CachedPort, portB: CachedPort,
    source: string, target: string, sh: string, th: string, selected: boolean, selectable: boolean,
    path: string, stroke: string | number, highlighted: boolean, opacity: number, hiddenNonInteractive: boolean,
  ): Edge {
    const hit = this.edges.get(id);
    if (
      hit && hit.source === source && hit.target === target && hit.sh === sh && hit.th === th &&
      hit.selected === selected && hit.selectable === selectable && hit.path === path &&
      hit.stroke === stroke && hit.highlighted === highlighted && hit.opacity === opacity &&
      hit.hiddenNonInteractive === hiddenNonInteractive
    ) {
      hit.contextKey = this.contextKey;
      hit.cardA = cardA;
      hit.cardB = cardB;
      hit.portA = portA;
      hit.portB = portB;
      return hit.edge;
    }
    const edge: Edge = {
      id, selected, selectable, source, target, sourceHandle: sh, targetHandle: th,
      type: "relation", data: { path, stroke, highlighted, opacity },
      style: hiddenNonInteractive ? { pointerEvents: "none" as const } : undefined,
      reconnectable: !hiddenNonInteractive,
    };
    this.edges.set(id, {
      contextKey: this.contextKey, cardA, cardB, portA, portB, source, target, sh, th,
      selected, selectable, path, stroke, highlighted, opacity, hiddenNonInteractive, edge,
    });
    return edge;
  }

  finalizeEdges(next: Edge[]): Edge[] {
    if (this.edges.size > next.length * 2 + 32) {
      const alive = new Set(next.map((e) => e.id));
      for (const k of this.edges.keys()) if (!alive.has(k)) this.edges.delete(k);
    }
    if (next.length === this.lastEdges.length && next.every((e, idx) => e === this.lastEdges[idx])) {
      return this.lastEdges;
    }
    this.lastEdges = next;
    return next;
  }
}

export { titleKey };
