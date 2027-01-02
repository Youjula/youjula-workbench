import { viewWindow, isElementTarget } from "../../application/viewWindow";
// yj-patch: uiLanguage:Canvas
import { getUiLanguage, subscribeUiLanguage, uiText } from "../../../../shared/index.ts";
import { hostPortalRoot, hostClientRight, hostClientBottom, hostOpenSourceNote, hostOpenVaultFile, subscribeHostResize } from "../../../../shared/index.ts";
import { IMAGE_FILE_ACCEPT, MEDIA_DOC_FILE_ACCEPT } from "../../../shared/domain/files";
import { isViewportHost } from "../../application/viewportHost";
import {
  createContext,
  useCallback, useState, useSyncExternalStore,
  useContext, useEffect,
  useLayoutEffect, useRef,
  useMemo, useImperativeHandle,
  memo,
  type Ref, type RefObject,
} from "react";
import {
  ReactFlow,
  ReactFlowProvider,
  ViewportPortal,
  Position,
  ConnectionMode,
  MiniMap,
  applyNodeChanges,
  useUpdateNodeInternals,
  SelectionMode,
  type Node,
  type Edge,
  type NodeProps,
  type NodeChange,
  type Connection,
  type ReactFlowInstance,
} from "@xyflow/react";
import {
  Maximize2,
  FileText,
  Link,
  Image,
  Files,
  BoxSelect,
  Columns3,
  ListTodo,
  Copy,
  CopyPlus,
  Inbox,
  Sparkles,
  ExternalLink,
  Download,
  ArrowUpRight,
  FolderKanban,
  Palette,
  Send,
} from "lucide-react";
import { createPortal } from "react-dom";
import { useWorkspace } from "../../application/context";
import { titleKey } from "../../application/titleDrafts.ts";
import type { Workspace } from "../../application/workspace";
import {
  sourceTypes,
  containerTypes,
  portalTypes,
} from "../../composition/registry";
import { SubBoardAppearancePopover } from "../../features/SubBoardAppearancePopover";
import {
  buildSubboardPackAction,
  getBoardDepth,
  MAX_SUBBOARD_DEPTH,
  SUBBOARD_ACCENTS,
  SUBBOARD_DEFAULT_H,
  SUBBOARD_DEFAULT_W,
} from "../../../shared/domain/subboards";
import {
  applyColumnReflow,
  frameProjection,
  frameDrag,
  copyPositions,
} from "../../../shared/domain/frames";
import { canvasNodeZIndex, resolveColumnDrop } from "../../../shared/domain/columnPolicy";
import { columnMemberFixedHeight } from "../../application/columnMembers";
import { createFrameResize, setGestureActive, type FrameResizeSession } from "./columnFrameResize"; import { useMediaAspectSync } from "./useMediaAspectSync";
import { isCockpitLiveFrame, parseLiveFrameConfig } from "../../../shared/domain/liveFrame";
import { resolveCardNodeDimensions, resolveVisibleCardHeight } from "../../application/cockpitNodeLayout";
import { portsFor } from "../../../shared/domain/geometry";
// yj-patch: Canvas:LayerCategoryOptions
import {
  resolveLayerCategory,
  type Card,
  type LayerCategory,
  type Placement,
} from "../../../shared/domain/model";
import { NodeExpansion, useNodeExpansion } from "../../features/NodeExpansion";
import { RelationEdge } from "./RelationEdge";
import { LinkEntry } from "../../features/LinkEntry";
import { singleLink } from "../../../shared/domain/links";
import type { ImportTarget } from "../../application/upload";
import { createInternalsBatch } from "./internalsBatch";
// yj-patch: Canvas:useGraphCacheAndGpuGrid
import { CanvasGraphMemoCache, EMPTY_PORTS, GpuDotBackground } from "./canvasPerf";
import { NodePreview } from "../../features/NodePreview";
import { COLLECTION_MIME, storeCopiedCollection } from "../../application/collectionClipboard";
import { attachCanvasWheelPolicy } from "./canvasWheel";
import {
  ownsCanvasInput,
  createKeyboardMove,
  focusCanvasPane,
} from "./canvasKeyboard";
import { canEditNode, definitionFor } from "../../application/nodeCapabilities";
import {
  plainTextFromMarkdown,
  writeClipboardText,
} from "../../application/clipboard";
import {
  copyImageAttachmentToClipboard,
  downloadAttachment,
} from "../../application/attachmentReader";
import { NodeShell } from "../../features/nodes/NodeShell";
import { LinkCard } from "../../features/LinkCard";
// yj-patch: Canvas:importHasPendingLinkAutoSize
import { cancelLinkAutoSize, hasPendingLinkAutoSize } from "../../application/linkImport";
import { ExpandedNodeContext } from "../../application/expandedNode";
import {
  NodeControls,
  LinkToolsHost,
  NodeMenuAction,
  actionContext,
} from "./NodeControls";
type Port = {
  id: string;
  type: "source" | "target";
  position: Position;
  percent: number;
};
type Data = {
  card: Card;
  ports: Port[];
  portsSig?: string;
  hasLeftEdge?: boolean;
  hasRightEdge?: boolean;
  w: Workspace;
  // yj-patch: Canvas:DataNodeSig
  nodeSig?: string;
  selectionCount?: number;
  selectedDirty?: boolean;
  selectedFrames?: number;
  memberCount?: number;
  internals: ReturnType<typeof createInternalsBatch>;
  frameResize: {
    start: (id: string) => void;
    allowed: () => boolean;
    resize: (r: { x: number; y: number; width: number; height: number }) => void;
    end: (r: { x: number; y: number; width: number; height: number }) => void;
  };
};
type FlowNode = Node<Data, "card" | "frame">;
const positions = {
  left: Position.Left,
  right: Position.Right,
  top: Position.Top,
  bottom: Position.Bottom,
};
// yj-patch: Canvas:quoteCardContext
const QuoteCardContext = createContext<((cardId: string) => void) | undefined>(
  undefined,
);
// yj-patch: Canvas:inlineAiContext
const InlineAiContext = createContext<((cardIds: string[]) => void) | undefined>(
  undefined,
);
// yj-patch: Canvas:copyAgentContext
const CopyForAgentContext = createContext<
  ((cardIds: string[]) => void) | undefined
>(undefined);
// yj-patch: Canvas:subboardSupport
const SubBoardAppearanceContext = createContext<
  { openCardId: string | null; toggle: (cardId: string) => void } | undefined
>(undefined);
// yj-patch: Canvas:structuralMetaCompare
const sameCardRefMeta = (a: Card, b: Card): boolean => (a.file === b.file || (a.file?.name === b.file?.name && a.file?.size === b.file?.size && a.file?.mime === b.file?.mime)) && (a.link === b.link || (Boolean(a.resolvedVersionId && a.resolvedVersionId === b.resolvedVersionId) && a.link?.status === b.link?.status && a.link?.title === b.link?.title && a.link?.displayTitle === b.link?.displayTitle && a.link?.description === b.link?.description && a.link?.coverId === b.link?.coverId && a.link?.manualCoverId === b.link?.manualCoverId));
// yj-patch: Canvas:CardNodeMemoOpen
const CardNode = memo(
  function CardNode({
    data,
    selected,
    dragging,
  }: NodeProps<FlowNode>) {
    useSyncExternalStore(subscribeUiLanguage, getUiLanguage, getUiLanguage);
    const {
      card,
      w,
      ports,
      hasLeftEdge,
      hasRightEdge,
      internals,
      selectionCount,
      selectedDirty,
      selectedFrames,
    } = data;
    const expand = useNodeExpansion();
    const expanded = useContext(ExpandedNodeContext) === card.id;
    const onQuoteCard = useContext(QuoteCardContext);
    const onOpenInlineAi = useContext(InlineAiContext);
    const onCopyForAgent = useContext(CopyForAgentContext);
    const appearance = useContext(SubBoardAppearanceContext);
    const signature = data.portsSig ?? JSON.stringify(ports);
    useEffect(
      () => internals.mark(card.id),
      [card.id, card.w, card.h, signature, internals],
    );
    const Presenter =
      sourceTypes[card.kind as keyof typeof sourceTypes]?.Presenter ??
      portalTypes[card.kind as keyof typeof portalTypes]?.Presenter;
    const selectionSummary =
      selectionCount !== undefined
        ? {
            dirty: Boolean(selectedDirty),
            selectedCount: selectionCount,
            selectedFrames: selectedFrames ?? 0,
          }
        : undefined;
    return (
      <NodeShell
        id={card.id}
        kind={card.kind}
        selected={selected}
        state={w.nodeState(card)}
        editable={canEditNode(
          definitionFor(card.kind),
          actionContext(w, card, undefined, undefined, selectionSummary),
        )}
        expanded={expanded}
      >
        {card.kind === "link" ? (
          <LinkCard card={card} ToolsHost={LinkToolsHost} />
        ) : Presenter ? (
          <Presenter card={card} />
        ) : (
          <div className="note-body">
            {uiText("未知类型 · 只读")} {card.title} {card.text}
          </div>
        )}
        <NodeControls
          card={card}
          w={w}
          selected={selected}
          dragging={dragging}
          ports={ports}
          hasLeftEdge={hasLeftEdge}
          hasRightEdge={hasRightEdge}
          frameResize={data.frameResize}
          expand={expand}
          onQuoteCard={onQuoteCard}
          onOpenInlineAi={onOpenInlineAi}
          onCopyForAgent={onCopyForAgent}
          onToggleSubBoardAppearance={appearance?.toggle}
          appearanceOpen={appearance?.openCardId === card.id}
          selectionSummary={selectionSummary}
        />
      </NodeShell>
    );
  },
  // yj-patch: Canvas:CardNodeMemoClose
  // yj-patch: Canvas:memoNoSelectedBypass
  (prev, next) => {
    if (prev.selected !== next.selected || Boolean(prev.dragging) !== Boolean(next.dragging)) return false;
    if (
      prev.data.card.link?.status === "pending" ||
      next.data.card.link?.status === "pending"
    ) {
      return false;
    }
    return (
      prev.data.nodeSig === next.data.nodeSig &&
      prev.data.hasLeftEdge === next.data.hasLeftEdge &&
      prev.data.hasRightEdge === next.data.hasRightEdge &&
      prev.data.card.versionId === next.data.card.versionId &&
      prev.data.card.title === next.data.card.title &&
      prev.data.card.text === next.data.card.text &&
      sameCardRefMeta(prev.data.card, next.data.card)
    );
  },
);
// yj-patch: Canvas:FrameNodeMemo
const FrameNode = memo(
  function FrameNode({
    data,
    selected,
    dragging,
  }: NodeProps<FlowNode>) {
    useSyncExternalStore(subscribeUiLanguage, getUiLanguage, getUiLanguage);
    const { card, w, selectionCount, selectedDirty, selectedFrames } = data;
    const Presenter = containerTypes.frame.Presenter;
    const expand = useNodeExpansion();
    const onOpenInlineAi = useContext(InlineAiContext);
    const selectionSummary =
      selectionCount !== undefined
        ? {
            dirty: Boolean(selectedDirty),
            selectedCount: selectionCount,
            selectedFrames: selectedFrames ?? 0,
          }
        : undefined;
    return (
      <NodeShell
        id={card.id}
        kind="frame"
        selected={selected}
        state={w.nodeState(card)}
        editable={canEditNode(
          definitionFor(card.kind),
          actionContext(w, card, undefined, undefined, selectionSummary),
        )}
      >
        <Presenter card={card} memberCount={data.memberCount} />
        <NodeControls
          card={card}
          w={w}
          selected={selected}
          dragging={dragging}
          frameResize={data.frameResize}
          expand={expand}
          onOpenInlineAi={onOpenInlineAi}
          selectionSummary={selectionSummary}
        />
      </NodeShell>
    );
  },
  // yj-patch: Canvas:memoNoSelectedBypass
  (prev, next) => {
    if (prev.selected !== next.selected || Boolean(prev.dragging) !== Boolean(next.dragging)) return false;
    return (
      prev.data.nodeSig === next.data.nodeSig &&
      prev.data.card.x === next.data.card.x &&
      prev.data.card.y === next.data.card.y &&
      prev.data.card.title === next.data.card.title &&
      prev.data.frameResize === next.data.frameResize
    );
  },
);
// yj-patch: Canvas:memoExportAndMiniMap
const miniMapNodeColor = (n: Node) =>
  n.selected
    ? "var(--yj-accent, #4f46e5)"
    : (n.data as Data).card.kind === "cast"
      ? "var(--yj-minimap-node-cast, #18181b)"
      : (n.data as Data).card.kind === "subboard"
        ? "var(--yj-edge-start, #6366f1)"
        : "var(--yj-minimap-node, #c7c7d2)";
const nodeTypes = { card: CardNode, frame: FrameNode },
  edgeTypes = { relation: RelationEdge };
export type CanvasOptions =
  import("../../application/canvasPreferences").CanvasPreferences & {
    focus: boolean;
    ghost: number;
    layers: Record<LayerCategory, boolean>;
    edges: boolean;
  };
export type CanvasHandle = { fitAll: () => void; centerOn?: (fx: number, fy: number, zoom?: number) => void };
type CanvasProps = {
  options: CanvasOptions;
  minimap: boolean;
  overlay: { right: number; bottom: number };
  controls: Ref<CanvasHandle>;
  externalDropCancelRef?: RefObject<boolean>;
  onQuoteCard?: (cardId: string) => void;
  onOpenInlineAi?: (cardIds: string[]) => void;
  onCopyForAgent?: (cardIds: string[]) => void;
  onCanvasPaste?: (e: React.ClipboardEvent<HTMLDivElement>, flowPoint?: { x: number; y: number } | null) => boolean;
  onStashToUnsorted?: (cardIds: string[]) => void;
};
function FlowCanvas({ options, minimap, controls, overlay, externalDropCancelRef, onOpenInlineAi, onCopyForAgent, onCanvasPaste, onStashToUnsorted }: CanvasProps) {
  const w = useWorkspace();
  const expand = useNodeExpansion();
  const update = useUpdateNodeInternals();
  const internals = useMemo(() => createInternalsBatch(update), [update]);
  useEffect(() => {
    const el = container.current;
    const detach = el ? attachCanvasWheelPolicy(el) : undefined;
    return () => { detach?.(); internals.clear(); };
  }, [internals]);
  const [nodes, setNodes] = useState<FlowNode[]>([]);
  const [keyboardPreview, setKeyboardPreview] = useState<Placement[] | null>(null);
  const keyboard = useMemo(() => createKeyboardMove(w, setKeyboardPreview), [w]);
  useEffect(() => {
    const view = viewWindow(container.current);
    const up = (e: KeyboardEvent) => keyboard.keyup(e.key);
    const blur = () => keyboard.finish();
    view.addEventListener("keyup", up);
    view.addEventListener("blur", blur);
    return () => {
      view.removeEventListener("keyup", up);
      view.removeEventListener("blur", blur);
      keyboard.cancel();
    };
  }, [keyboard]);
  // yj-patch: Canvas:keyboardValidateDeps
  useEffect(() => {
    keyboard.validate();
  }, [keyboard, w.active, w.state, w.screen, w.writable, w.busy, w.selected]);
  const instance = useRef<ReactFlowInstance<FlowNode, Edge> | null>(null);
  // yj-patch: Canvas:centerOnHandle
  useImperativeHandle(controls, () => ({
    fitAll: () => { void instance.current?.fitView({ padding: 0.2 }); },
    centerOn: (fx, fy, z) => {
      const targetZoom = z ?? Math.max(0.75, instance.current?.getZoom() ?? 1);
      void instance.current?.setCenter(fx, fy, { zoom: targetZoom, duration: 200 });
    },
  }), []);
  const container = useRef<HTMLDivElement>(null);
  const lastPointerRef = useRef<{ x: number; y: number } | null>(null);
  // yj-patch: Canvas:magneticWiringAndHandles
  // yj-patch: Canvas:rafMagneticHitTest
  type FlowCardRect = { id: string; x: number; y: number; w: number; h: number };
  const connectingFromRef = useRef<{
    nodeId: string;
    handleId: string | null;
  } | null>(null);
  const didConnectRef = useRef(false);
  const magnetDomRef = useRef<HTMLElement | null>(null);
  const magnetIdRef = useRef<string | null>(null);
  const wireTargetRectsRef = useRef<FlowCardRect[]>([]);
  const wireMoveCleanupRef = useRef<(() => void) | null>(null);
  const collectCardFlowRects = (excludeNodeId: string): FlowCardRect[] => {
    const rfNodes = instance.current?.getNodes();
    if (!rfNodes?.length) return [];
    const byNodeId = new Map(rfNodes.map((n) => [n.id, n]));
    const absCache = new Map<string, { x: number; y: number }>();
    const getAbsPos = (node: FlowNode): { x: number; y: number } => {
      const cached = absCache.get(node.id);
      if (cached) return cached;
      let x = node.position.x;
      let y = node.position.y;
      let pid = node.parentId;
      if (pid) {
        const seen = new Set<string>([node.id]);
        while (pid && !seen.has(pid)) {
          seen.add(pid);
          const parent = byNodeId.get(pid);
          if (!parent) break;
          const parentCached = absCache.get(parent.id);
          if (parentCached) {
            x += parentCached.x;
            y += parentCached.y;
            break;
          }
          x += parent.position.x;
          y += parent.position.y;
          pid = parent.parentId;
        }
      }
      const pos = { x, y };
      absCache.set(node.id, pos);
      return pos;
    };
    const rects: FlowCardRect[] = [];
    for (const n of rfNodes) {
      if (
        n.id === excludeNodeId ||
        n.type === "frame" ||
        n.data.card.frame ||
        n.style?.pointerEvents === "none"
      ) {
        continue;
      }
      const pos = getAbsPos(n);
      const width = n.measured?.width ?? n.width ?? n.data.card.w;
      const height = n.measured?.height ?? n.height ?? n.data.card.h;
      rects.push({ id: n.id, x: pos.x, y: pos.y, w: width, h: height });
    }
    return rects;
  };
  const findTargetCardIdAt = (
    clientX: number,
    clientY: number,
    excludeNodeId: string,
    rects?: FlowCardRect[],
  ): string | null => {
    const rf = instance.current;
    if (!rf) return null;
    const pt = rf.screenToFlowPosition({ x: clientX, y: clientY });
    const candidates = rects ?? collectCardFlowRects(excludeNodeId);
    for (let i = candidates.length - 1; i >= 0; i--) {
      const r = candidates[i];
      if (
        r.id !== excludeNodeId &&
        pt.x >= r.x &&
        pt.x <= r.x + r.w &&
        pt.y >= r.y &&
        pt.y <= r.y + r.h
      ) {
        return r.id;
      }
    }
    return null;
  };
  const clearWireMagnet = () => {
    if (magnetDomRef.current) {
      magnetDomRef.current.classList.remove("yj-wire-magnet");
      magnetDomRef.current = null;
    }
    magnetIdRef.current = null;
    wireTargetRectsRef.current = [];
    container.current?.removeAttribute("data-yj-connecting");
    wireMoveCleanupRef.current?.();
    wireMoveCleanupRef.current = null;
  };
  useEffect(() => clearWireMagnet, []);
  // yj-patch: Canvas:regionHelpers
  const regionRef = useRef<Element | null>(null);
  const lastZoomTierRef = useRef<string>("");
  const isMovingRef = useRef(false);
  const pointerPanRef = useRef(false);
  const wheelSettleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearWheelSettle = () => {
    if (wheelSettleTimerRef.current !== null) {
      clearTimeout(wheelSettleTimerRef.current);
      wheelSettleTimerRef.current = null;
    }
  };
  const scheduleWheelSettle = () => {
    clearWheelSettle();
    wheelSettleTimerRef.current = setTimeout(() => {
      wheelSettleTimerRef.current = null;
      if (!pointerPanRef.current) setMovingAttr(false);
      void w.saveView();
    }, 160);
  };
  const getRegion = () => {
    if (!regionRef.current || !regionRef.current.isConnected) {
      regionRef.current = container.current?.closest(".canvas-region") ?? null;
    }
    return regionRef.current;
  };
  const syncZoomTier = (zoom: number) => {
    const tier = zoom < 0.45 ? "far" : zoom < 0.78 ? "mid" : "near";
    if (lastZoomTierRef.current === tier) return;
    const region = getRegion();
    if (!region) return;
    lastZoomTierRef.current = tier;
    region.setAttribute("data-yj-zoom-tier", tier);
  };
  const syncView = (v: { x: number; y: number; zoom: number }) => {
    syncZoomTier(v.zoom);
    if (isViewportHost(w)) w.previewViewportSilent(v);
    else w.previewView(v);
  };
  const setMovingAttr = (moving: boolean) => {
    if (isMovingRef.current === moving) return;
    const region = getRegion();
    isMovingRef.current = moving;
    if (moving) {
      region?.setAttribute("data-yj-moving", "true");
    } else {
      region?.removeAttribute("data-yj-moving");
    }
  };
  const setPointerPan = (activePan: boolean) => {
    if (pointerPanRef.current === activePan) return;
    pointerPanRef.current = activePan;
    const region = getRegion();
    if (activePan) region?.setAttribute("data-yj-pointer-pan", "true");
    else region?.removeAttribute("data-yj-pointer-pan");
  };
  useEffect(() => () => {
    if (wheelSettleTimerRef.current !== null) {
      clearTimeout(wheelSettleTimerRef.current);
      wheelSettleTimerRef.current = null;
      void w.saveView();
    }
    setPointerPan(false);
    setMovingAttr(false);
  }, [w]);
  const [linkTarget, setLinkTarget] = useState<ImportTarget | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const fileTarget = useRef<ImportTarget | undefined>(undefined);
  const menuElement = useRef<HTMLDivElement>(null);
  const [appearanceCardId, setAppearanceCardId] = useState<string | null>(null);
  const appearanceCtx = useMemo(
    () => ({
      openCardId: appearanceCardId,
      toggle: (cardId: string) =>
        setAppearanceCardId((prev) => (prev === cardId ? null : cardId)),
    }),
    [appearanceCardId],
  );
  const activeBoardForAppearance = w.active;
  useEffect(() => {
    setAppearanceCardId(null);
  }, [activeBoardForAppearance]);
  const selectedForAppearance = w.selected.join(",");
  useEffect(() => {
    if (
      appearanceCardId &&
      (w.selected.length !== 1 || w.selected[0] !== appearanceCardId)
    ) {
      setAppearanceCardId(null);
    }
  }, [appearanceCardId, selectedForAppearance]);
  useEffect(() => {
    if (!appearanceCardId) return;
    const view = viewWindow(container.current);
    const closeOnEsc = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      setAppearanceCardId(null);
    };
    view.addEventListener("keydown", closeOnEsc, true);
    return () => view.removeEventListener("keydown", closeOnEsc, true);
  }, [appearanceCardId]);
  // yj-patch: Canvas:twoTierContextMenu
  const [menu, setMenu] = useState<{
    mode: "pane" | "node";
    targetCardId?: string;
    x: number;
    y: number;
    wx: number;
    wy: number;
  } | null>(null);
  const openMenu = (
    e: {
      preventDefault: () => void;
      stopPropagation: () => void;
      clientX: number;
      clientY: number;
      target: EventTarget | null;
    },
    mode: "pane" | "node" = "pane",
    targetCardId?: string,
  ) => {
    // yj-patch: Canvas:menuIgnoreNewControls
    if (
      isElementTarget(e.target) &&
      e.target.closest(
        'input, textarea, [contenteditable="true"], .yj-spine-wrap, .yj-spine-unfold, .yj-trash-pill, .yj-trash-drawer, .yj-unsorted-trigger-fixed, .yj-unsorted-tray, .yj-a3-island, .yj-a3-nav, .yj-library-pop, .yj-inline-ai-pop, [data-yj-popover]',
      )
    )
      return;
    e.preventDefault();
    e.stopPropagation();
    setAppearanceCardId(null);
    if (!container.current || !instance.current) return;
    const r = container.current.getBoundingClientRect();
    const p = instance.current.screenToFlowPosition({
      x: e.clientX,
      y: e.clientY,
    });
    setMenu({
      mode,
      targetCardId,
      x: e.clientX - r.x,
      y: e.clientY - r.y,
      wx: p.x,
      wy: p.y,
    });
  };
  useLayoutEffect(() => {
    if (!menu || !menuElement.current || !container.current) return;
    const element = menuElement.current;
    const place = () => {
      const bounds = container.current!.getBoundingClientRect();
      const width = Math.min(bounds.width, hostClientRight(container.current) - bounds.left);
      const height = Math.min(bounds.height, hostClientBottom(container.current) - bounds.top);
      element.style.left = `${Math.max(8, Math.min(menu.x, width - element.offsetWidth - 8))}px`;
      element.style.top = `${Math.max(8, Math.min(menu.y, height - element.offsetHeight - 8))}px`;
    };
    place();
    element.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
    // yj-patch: Canvas:menuHostResize
    const view = viewWindow(element);
    const unsubHostResize = subscribeHostResize(place);
    view.addEventListener("resize", place);
    return () => {
      unsubHostResize();
      view.removeEventListener("resize", place);
    };
  }, [menu]);
  const gesture = useRef<{
    epoch: number;
    copy: boolean;
    cancelled: boolean;
    board: string;
    start: { x: number; y: number };
    ids: string[];
    nodes: FlowNode[];
    placements: Placement[];
  } | null>(null);
  const [feedback, setFeedback] = useState<Placement[]>([]);
  const [copyPreview, setCopyPreview] = useState(false);
  // yj-patch: Canvas:gestureActiveAttr (media/iframe must not swallow pointerup mid-gesture)
  useEffect(() => {
    const el = container.current;
    const view = viewWindow(el);
    const cancel = (e: KeyboardEvent) => {
      const g = gesture.current;
      if (e.key !== "Escape" || !g) return;
      e.preventDefault();
      e.stopPropagation();
      g.cancelled = true;
      setGestureActive(container.current, false);
      setNodes(g.nodes);
      setFeedback((prev) => (prev.length ? [] : prev));
      setCopyPreview(false);
    };
    view.addEventListener("keydown", cancel, true);
    return () => { view.removeEventListener("keydown", cancel, true); setGestureActive(el, false); };
  }, []);
  // yj-patch: Canvas:externalDropCancel
  const beginDrag = (e: { altKey: boolean }, dragged: FlowNode[]) => {
    if (!dragged[0]) return;
    if (externalDropCancelRef) externalDropCancelRef.current = false;
    const positions = new Map(frameProjection(w.cards).map((p) => [p.id, p]));
    const baseline = nodes.map((n) => ({ ...n, ...positions.get(n.id) }));
    gesture.current = {
      epoch: w.gestureEpoch,
      copy: e.altKey,
      cancelled: false,
      board: w.active,
      start: { ...positions.get(dragged[0].id)!.position },
      ids: dragged.map((n) => n.id),
      nodes: baseline,
      placements: w.gesturePlacements.filter((p) => p.boardId === w.active),
    };
    setGestureActive(container.current, true);
    setCopyPreview(e.altKey && dragged.some((n) => !n.data.card.subBoardId));
  };
  // yj-patch: Canvas:previewDragDedup
  const feedbackSig = useRef("");
  const previewDrag = (dragged: FlowNode[]) => {
    const g = gesture.current;
    if (!g || g.epoch !== w.gestureEpoch || g.cancelled || !dragged[0]) return;
    const nextFeedback = g.copy
      ? copyPositions(g.placements, g.ids, {
          x: dragged[0].position.x - g.start.x,
          y: dragged[0].position.y - g.start.y,
        })
      : frameDrag(g.placements, dragged);
    const sig = g.copy
      ? "copy:" + Math.round(dragged[0].position.x) + "," + Math.round(dragged[0].position.y)
      : nextFeedback.map((p) => p.id + ":" + (p.frameId || "")).join("|");
    if (feedbackSig.current === sig) return;
    feedbackSig.current = sig;
    setFeedback(nextFeedback);
  };
  const finishDrag = (dragged: FlowNode[]) => {
    const g = gesture.current;
    gesture.current = null;
    setGestureActive(container.current, false);
    feedbackSig.current = "";
    setFeedback((prev) => (prev.length ? [] : prev));
    setCopyPreview(false);
    if (!g || g.board !== w.active || !dragged[0]) return;
    if (externalDropCancelRef?.current) {
      externalDropCancelRef.current = false;
      setNodes(g.nodes);
      return;
    }
    if (g.epoch !== w.gestureEpoch) {
      // Reproject even if native dragging moved again after invalidation.
      w.geometryGeneration++;
      w.notify();
      return;
    }
    if (g.cancelled) {
      setNodes(g.nodes);
      return;
    }
    if (g.copy) {
      setNodes(g.nodes);
      void w.duplicate(
        {
          x: dragged[0].position.x - g.start.x,
          y: dragged[0].position.y - g.start.y,
        },
        true,
        g.ids,
        "smart",
        false,
      );
    } else {
      // yj-patch: Canvas:columnDropSlotAndFixedHeight
      const moved = resolveColumnDrop(g.placements, frameDrag(g.placements, dragged), (p) => columnMemberFixedHeight(w, p));
      void w.layoutGesture(applyColumnReflow(g.placements, moved), g.epoch);
    }
  };
  const active = w.active;
  // yj-patch: Canvas:syncViewportEffect
  useEffect(() => {
    void instance.current?.setViewport({ x: w.view.x, y: w.view.y, zoom: w.view.zoom });
    syncZoomTier(w.view.zoom);
  }, [active, isViewportHost(w) ? w.viewportSyncNonce : undefined]);
  // yj-patch: Canvas:frameResizeModule
  const resize = useRef<FrameResizeSession | null>(null);
  const frameResize = useMemo(() => createFrameResize(w, internals, setNodes, resize, (on) => setGestureActive(container.current, on)), [w, internals]);
  const graphCache = useMemo(() => new CanvasGraphMemoCache<FlowNode>(), [w, internals, frameResize]);
  useMediaAspectSync(setNodes, internals);
  useEffect(() => {
    // An ACK may arrive during the next native drag. Do not replace its positions.
    if (gesture.current?.epoch === w.gestureEpoch || resize.current?.epoch === w.gestureEpoch) return;
    setFeedback((prev) => (prev.length ? [] : prev));
    setCopyPreview(false);
    // yj-patch: Canvas:setNodesLookup
    const cards = w.cards;
    const cardById = new Map(cards.map((c) => [c.id, c]));
    setNodes((prev) => {
      const prevById = new Map(prev.map((n) => [n.id, n]));
      return frameProjection(cards).map((projected, index) => {
        const card = cardById.get(projected.id)!;
        const prevNode = prevById.get(projected.id);
        return {
          ...projected,
          ...resolveCardNodeDimensions(card, prevNode),
          type: card.frame ? "frame" : "card",
          dragHandle: card.frame ? ".frame-header" : undefined,
          // yj-patch: Canvas:boundedNodeZLadder
          zIndex: canvasNodeZIndex(Boolean(card.frame), index),
          data: { card, ports: [], w, internals, frameResize },
        };
      });
    });
  }, [
    w.state,
    active,
    w,
    w.geometryGeneration,
    w.gestureEpoch,
    internals,
    frameResize,
  ]);
  const renderNodes =
    gesture.current?.epoch === w.gestureEpoch &&
    (gesture.current?.copy || gesture.current?.cancelled)
      ? gesture.current.nodes
      : keyboardPreview
        ? (() => {
            const moved = new Map(keyboardPreview.map((p) => [p.id, p]));
            const projected = new Map(
              frameProjection(w.cards.map((p) => moved.get(p.id) ?? p)).map(
                (p) => [p.id, p],
              ),
            );
            return nodes.map((n) => ({ ...n, ...projected.get(n.id) }));
          })()
        : nodes;
  const activeGesture = Boolean((gesture.current && !gesture.current.cancelled) || resize.current || keyboardPreview);
  // yj-patch: Canvas:hoistedSelectionSummary
  // yj-patch: Canvas:gestureBeforeMap (first-wins id map; was placements.find per feedback item per drag frame)
  // yj-patch: Canvas:columnReflowAndMenu
  const {
    boardCards,
    boardRelations,
    selectedSet,
    selectedRelSet,
    selectionCount,
    selectedDirty,
    selectedFrames,
    memberCountByFrame,
    memberSigByFrame,
    focus,
    selectedColumnIds,
    carriedFrames,
    targetFrames,
    leavingFrames,
  } = graphCache.beginFrame(w, options, activeGesture, feedbackSig.current, feedback, gesture.current?.placements);
  // yj-patch: Canvas:worldPositionMap
  let renderNodeById: Map<string, FlowNode> | undefined;
  let worldPosCache: Map<string, { x: number; y: number }> | undefined;
  const resolveWorldPos = (node: FlowNode): { x: number; y: number } => {
    if (!node.parentId) return node.position;
    worldPosCache ??= new Map();
    const cached = worldPosCache.get(node.id);
    if (cached) return cached;
    renderNodeById ??= new Map(renderNodes.map((n) => [n.id, n]));
    let x = node.position.x;
    let y = node.position.y;
    let parentId: string | undefined = node.parentId;
    const seen = new Set<string>([node.id]);
    while (parentId && !seen.has(parentId)) {
      seen.add(parentId);
      const parent = renderNodeById.get(parentId);
      if (!parent) break;
      const parentCached = worldPosCache.get(parent.id);
      if (parentCached) {
        x += parentCached.x;
        y += parentCached.y;
        break;
      }
      x += parent.position.x;
      y += parent.position.y;
      parentId = parent.parentId;
    }
    const pos = { x, y };
    worldPosCache.set(node.id, pos);
    return pos;
  };
  const visible = renderNodes.map((n) => {
    const wp = resolveWorldPos(n);
    return graphCache.resolveProjectedCard(
      n.id,
      n.data.card,
      wp.x,
      wp.y,
      n.width ?? n.data.card.w,
      resolveVisibleCardHeight(n),
    );
  });
  const byId = new Map(visible.map((c) => [c.id, c]));
  const ports = new Map<string, Port[]>();
  const pushPort = (cardId: string, pt: Port) => {
    let list = ports.get(cardId);
    if (!list) {
      list = [];
      ports.set(cardId, list);
    }
    list.push(pt);
  };
  const nextEdges: Edge[] = [];
  if (options.edges) {
    for (const e of boardRelations) {
      const a = byId.get(e.from),
        b = byId.get(e.to);
      if (!a || !b) continue;
      const fastEdge = graphCache.tryFastEdge(e.id, a, b);
      if (fastEdge) {
        pushPort(a.id, fastEdge.portA);
        pushPort(b.id, fastEdge.portB);
        nextEdges.push(fastEdge.edge);
        continue;
      }
      // yj-patch: Canvas:layerVisibilityAndProtection
      const layerHidden = [a, b].some(
        (card) => !options.layers[resolveLayerCategory(card.kind)],
      );
      const dim =
        (options.focus &&
          selectionCount > 0 &&
          !selectedSet.has(a.id) &&
          !selectedSet.has(b.id)) ||
        layerHidden;
      const hiddenNonInteractive = layerHidden && options.ghost === 0;
      const p = portsFor(a, b);
      const sh = e.id + "-s",
        th = e.id + "-t";
      const sp = activeGesture ? 50 : p.sourcePercent;
      const tp = activeGesture ? 50 : p.targetPercent;
      const portA: Port = { id: sh, type: "source", position: positions[p.source], percent: sp };
      const portB: Port = { id: th, type: "target", position: positions[p.target], percent: tp };
      pushPort(a.id, portA);
      pushPort(b.id, portB);
      nextEdges.push(
        graphCache.resolveEdge(
          e.id,
          a,
          b,
          portA,
          portB,
          e.from,
          e.to,
          sh,
          th,
          selectedRelSet.has(e.id),
          !hiddenNonInteractive,
          options.path,
          options.stroke,
          selectedSet.has(a.id) && selectedSet.has(b.id),
          dim ? options.ghost * 0.5 : 0.8,
          hiddenNonInteractive,
        ),
      );
    }
  }
  const edges: Edge[] = graphCache.finalizeEdges(nextEdges);
  // yj-patch: Canvas:dragPresentation
  let nodeDragging = false;
  const display = graphCache.finalizeNodes(
    renderNodes.map((n) => {
      if (n.dragging) nodeDragging = true;
      const card = byId.get(n.id)!;
      const nodePorts = ports.get(n.id) ?? EMPTY_PORTS;
      const pSig =
        nodePorts.length === 0
          ? ""
          : nodePorts.length === 1
            ? `${nodePorts[0].id}:${nodePorts[0].position}:${Math.round(nodePorts[0].percent)}`
            : nodePorts.map((pt) => `${pt.id}:${pt.position}:${Math.round(pt.percent)}`).join(",");
      const fastNode = graphCache.tryFastNode(n.id, n, card, pSig);
      if (fastNode) return fastNode;
      const isColumn = card.frame?.layout === "column";
      const isColMember = !card.frame && !!card.frameId && byId.get(card.frameId)?.frame?.layout === "column";
      const layerHidden = !options.layers[resolveLayerCategory(card.kind)];
      const dim = (options.focus && selectionCount > 0 && !focus.has(n.id)) || layerHidden;
      const dropClass = targetFrames.has(n.id) ? "frame-drop-target" : leavingFrames.has(n.id) ? "frame-drop-leaving" : "";
      const isSelected = selectedSet.has(n.id);
      const isColPeerSelected = isColMember && !isSelected && selectedColumnIds.has(card.frameId!);
      const combinedClass = [dropClass, layerHidden ? "yj-layer-hidden" : "", isColumn ? "yj-column-frame" : "", isColMember ? "yj-column-member" : "", isColPeerSelected ? "yj-col-peer-selected" : ""].filter(Boolean).join(" ") || undefined;
      const hasLeftEdge = nodePorts.some((pt) => pt.position === Position.Left);
      const hasRightEdge = nodePorts.some((pt) => pt.position === Position.Right);
      const ns = w.nodeState(card);
      const mc = memberCountByFrame.get(n.id) ?? 0;
      const fl = card.frame?.layout ?? "free";
      const dg = card.frame ? 0 : (w.drafts.get(card.sourceId)?.generation ?? 0);
      const tg = w.titleDrafts.get(titleKey(card))?.generation ?? 0;
      const selSummarySig = isSelected ? `|sc:${selectionCount}|sd:${selectedDirty ? 1 : 0}|sf:${selectedFrames}${isColumn ? `|ms:${memberSigByFrame.get(n.id) ?? ""}` : ""}` : "";
      const sb = card.subBoardStats;
      const sbSig = sb ? `|sb:${sb.cardCount},${sb.subBoardCount},${sb.icon},${sb.accent},${sb.coverAttachmentId ?? ""},${sb.coverPreset ?? ""},${sb.coverStyle},${sb.missing ? 1 : 0}` : "";
      // yj-patch: Canvas:unselectedNoBusyBust
      const busySig = isSelected || ns.dirty ? `|busy:${w.busy ? 1 : 0}|gw:${w.gestureWritable ? 1 : 0}` : "";
      const nodeSig = `${card.w}x${card.h}|r${card.sourceRevision}|v${card.resolvedVersionId ?? ""}|${ns.phase}|${ns.dirty ? 1 : 0}|${ns.readonly ? 1 : 0}|${ns.workspaceAttention ? 1 : 0}|sel1:${selectionCount === 1 && w.selected[0] === n.id ? 1 : 0}${busySig}|d:${dim ? 1 : 0}|hl:${hasLeftEdge ? 1 : 0}|hr:${hasRightEdge ? 1 : 0}|mc:${mc}|fl:${fl}|fid:${card.frameId ?? ""}|dg:${dg}|tg:${tg}${sbSig}${selSummarySig}|${pSig}`;
      const selectableVal = !layerHidden;
      const draggableVal = !dim && w.gestureWritable;
      const zIndexVal = card.frame ? n.zIndex : `var(--yj-card-z, ${n.zIndex})`;
      const opacityVal = `var(--yj-tray-node-opacity, ${dim ? options.ghost : 1})`;
      const peVal = dim ? ("none" as const) : undefined;
      return graphCache.resolveNode(
        n.id,
        n,
        card,
        pSig,
        nodeSig,
        isSelected,
        selectableVal,
        combinedClass,
        draggableVal,
        zIndexVal,
        opacityVal,
        peVal,
        () => ({
          ...n,
          selected: isSelected,
          selectable: selectableVal,
          className: combinedClass,
          draggable: draggableVal,
          style: { ...n.style, zIndex: zIndexVal, opacity: opacityVal, pointerEvents: peVal },
          // yj-patch: Canvas:displayNodeSig
          data: {
            card,
            ports: nodePorts,
            portsSig: pSig,
            hasLeftEdge,
            hasRightEdge,
            w,
            selectionCount: isSelected ? selectionCount : 0,
            selectedDirty: isSelected ? selectedDirty : false,
            selectedFrames: isSelected ? selectedFrames : 0,
            memberCount: card.frame ? mc : undefined,
            nodeSig,
            internals,
            frameResize,
          },
        }),
      );
    }),
  );
  // yj-patch: Canvas:clearHiddenLayerSelection
  useEffect(() => {
    if (!w.selected.length && !w.selectedRelations.length) return;
    const cardMap = new Map(boardCards.map((c) => [c.id, c]));
    const nextSelected = w.selected.filter((id) => {
      const card = cardMap.get(id);
      return !card || options.layers[resolveLayerCategory(card.kind)];
    });
    const relMap = new Map(
      w.state.relations
        .filter((r) => r.boardId === w.active)
        .map((r) => [r.id, r]),
    );
    const nextSelectedRelations = !options.edges
      ? []
      : options.ghost <= 0
        ? w.selectedRelations.filter((relId) => {
            const rel = relMap.get(relId);
            if (!rel) return true;
            const fromCard = cardMap.get(rel.from);
            const toCard = cardMap.get(rel.to);
            if (fromCard && !options.layers[resolveLayerCategory(fromCard.kind)]) {
              return false;
            }
            if (toCard && !options.layers[resolveLayerCategory(toCard.kind)]) {
              return false;
            }
            return true;
          })
        : w.selectedRelations;
    if (
      nextSelected.length !== w.selected.length ||
      nextSelectedRelations.length !== w.selectedRelations.length
    ) {
      w.selected = nextSelected;
      w.selectedRelations = nextSelectedRelations;
      w.notify();
    }
  }, [
    w,
    w.active,
    w.selected,
    w.selectedRelations,
    boardCards,
    w.state.relations,
    options.layers,
    options.edges,
    options.ghost,
  ]);
  const changes = (changes: NodeChange<FlowNode>[]) => {
    setNodes((ns) => applyNodeChanges(changes, ns));
    const set = new Set(w.selected);
    let changed = false;
    for (const c of changes)
      if (c.type === "select") {
        if (c.selected) set.add(c.id);
        else set.delete(c.id);
        changed = true;
      }
    if (changed) {
      w.selected = [...set];
      w.notify();
    }
  };
  const connect = (c: Connection, id?: string) => {
    if (!c.source || !c.target || c.source === c.target) return;
    const reverseFromLeft = !id && c.sourceHandle === "in";
    const from = reverseFromLeft ? c.target : c.source;
    const to = reverseFromLeft ? c.source : c.target;
    if (!id) {
      const dup = w.relations.some(
        (r) =>
          r.boardId === active &&
          ((r.from === from && r.to === to) || (r.from === to && r.to === from)),
      );
      if (dup) return;
    }
    void w.patch(
      [],
      [
        {
          id: id ?? crypto.randomUUID(),
          boardId: active,
          from,
          to,
          fromPort: "out",
          toPort: "in",
        },
      ],
    );
  };
  const miniMapStyle = useMemo(
    () => ({
      width: 202,
      height: 152,
      position: "absolute" as const,
      right: overlay.right,
      bottom: overlay.bottom,
      zIndex: 28,
      margin: 0,
    }),
    [overlay.right, overlay.bottom],
  );
  const miniMapOnClick = useCallback(
    (_: unknown, p: { x: number; y: number }) => {
      void instance.current?.setCenter(p.x, p.y, {
        zoom: w.view.zoom,
      });
    },
    [w],
  );
  // yj-patch: Canvas:onlyRenderVisibleElements
  // yj-patch: Canvas:MiniMapPortal
  // yj-patch: Canvas:MiniMapPosition
  // yj-patch: Canvas:OpenObsidianNoteMenu
  // yj-patch: Canvas:onInitViewport
  // yj-patch: Canvas:uncontrolledViewportPerf
  // yj-patch: Canvas:innerWidth
  // yj-patch: Canvas:innerHeight
  return (
    <div
      className="canvas"
      data-yj-node-dragging={nodeDragging || undefined}
      data-link-geometry-active={activeGesture}
      ref={container}
      tabIndex={-1}
      onPointerMove={(e) => { lastPointerRef.current = { x: e.clientX, y: e.clientY }; }}
      onPointerLeave={() => { lastPointerRef.current = null; }}
      onPointerDownCapture={(e) => {
        // Only an explicit resize owns this card's dimensions; clicks/moves do not.
        if (isElementTarget(e.target) && e.target.closest(".react-flow__resize-control")) {
          const id = e.target.closest<HTMLElement>(".react-flow__node")?.dataset.id;
          if (id) cancelLinkAutoSize(w, id);
        }
        keyboard.cancel();
        // Chromium's native media controls can swallow even window capture
        // mouseup. Own only an Alt drag started on non-interactive card chrome;
        // native controls keep their ordinary pointer behavior.
        if (!e.altKey || e.button !== 0 || !isElementTarget(e.target))
          return;
        if (
          e.target.closest(
            'audio, video, input, textarea, button, a, [contenteditable="true"], .nodrag, .react-flow__handle, .react-flow__resize-control',
          )
        )
          return;
        const node = e.target.closest<HTMLElement>(".react-flow__node");
        if (node && w.gestureWritable) node.setPointerCapture(e.pointerId);
      }}
      onBlurCapture={(e) => {
        if (!ownsCanvasInput(e.relatedTarget, container.current))
          keyboard.finish();
      }}
      onKeyDownCapture={(e) => {
        if (
          w.screen !== "canvas" ||
          e.defaultPrevented ||
          e.nativeEvent.isComposing ||
          !ownsCanvasInput(e.target, container.current)
        )
          return;
        if (gesture.current || resize.current) return;
        const modifier = e.ctrlKey || e.metaKey;
        const key = e.key.toLowerCase();
        if (!modifier && !e.altKey && e.key.startsWith("Arrow")) {
          e.preventDefault();
          e.stopPropagation();
          keyboard.keydown(e.key, e.shiftKey, options.snap);
          return;
        }
        if (e.key === "Escape" && keyboard.active()) {
          e.preventDefault();
          e.stopPropagation();
          keyboard.cancel();
          return;
        }
        if (modifier && key === "a") {
          e.preventDefault();
          e.stopPropagation();
          keyboard.cancel();
          w.selected = display
            .filter(
              (n) => n.style?.pointerEvents !== "none" && n.selectable !== false,
            )
            .map((n) => n.id);
          w.selectedRelations = [];
          w.notify();
          return;
        }
        if (modifier && key === "k" && w.selected.length > 0 && onOpenInlineAi) {
          e.preventDefault();
          e.stopPropagation();
          if (keyboard.active()) keyboard.finish();
          const selectedKeys = new Set(w.selected);
          const ids = w.cards
            .filter((c) => selectedKeys.has(c.id))
            .map((c) => c.id);
          if (ids.length > 0) onOpenInlineAi(ids);
          return;
        }
        if (
          (modifier && ["d", "z", "y", "g"].includes(key)) ||
          e.key === "Delete" ||
          e.key === "Backspace"
        ) {
          e.preventDefault();
          e.stopPropagation();
          // Do not interleave another command with an uncommitted key gesture.
          if (keyboard.active()) {
            keyboard.finish();
            return;
          }
          if (modifier && key === "g" && !e.shiftKey) void w.groupSelection();
          else if (modifier && key === "g") {
            container.current?.focus({ preventScroll: true });
            void w.ungroupSelection();
          } else if (modifier && key === "d") void w.duplicate();
          else if (modifier && (key === "z" || key === "y"))
            void w.undo(key === "y" || e.shiftKey);
          else {
            container.current?.focus({ preventScroll: true });
            void w.remove();
          }
        }
      }}
      // yj-patch: Canvas:dropChatNote
      onDragOver={(e) => {
        if (
          e.dataTransfer.types.includes("Files") ||
          e.dataTransfer.types.includes("application/x-youjula-chat-note")
        ) {
          e.preventDefault();
          e.dataTransfer.dropEffect = "copy";
        }
      }}
      onDrop={(e) => {
        const chatPayload = e.dataTransfer.getData("application/x-youjula-chat-note");
        if (chatPayload) {
          e.preventDefault();
          e.stopPropagation();
          const point = instance.current?.screenToFlowPosition({
            x: e.clientX,
            y: e.clientY,
          });
          if (!point || !w.active || !w.writable || w.busy) return;
          try {
            const parsed = JSON.parse(chatPayload) as { title?: string; text?: string; kind?: string; sourceTitles?: string[] };
            const title = (parsed.title || uiText("AI 对话记录")).trim().slice(0, 80);
            const rawText = (parsed.text || "").trim();
            if (!rawText) return;
            const sources = Array.isArray(parsed.sourceTitles)
              ? parsed.sourceTitles.map((s) => s.trim()).filter(Boolean)
              : [];
            const fullText =
              parsed.kind !== "checklist" && sources.length > 0
                ? uiText("{}\n\n---\n来源卡片：{}", rawText, sources.map((t) => `[[${t}]]`).join(" "))
                : rawText;
            const sourceId = crypto.randomUUID();
            const placementId = crypto.randomUUID();
            void w.run(
              {
                type: "cards.create",
                boardId: w.active,
                items: [
                  {
                    id: sourceId,
                    kind: parsed.kind === "checklist" ? "checklist" : "note",
                    title,
                    text: fullText,
                    placement: {
                      id: placementId,
                      sourceId,
                      boardId: w.active,
                      x: Math.round(point.x - 160),
                      y: Math.round(point.y - 60),
                      w: 320,
                      h: 220,
                    },
                  },
                ],
              },
              undefined,
              true,
              () => {
                w.selected = [placementId];
                w.selectedRelations = [];
              },
            );
          } catch (error) { w.fail(error); }
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        const files = Array.from(e.dataTransfer.files);
        if (!files.length) return;
        const point = instance.current?.screenToFlowPosition({
          x: e.clientX,
          y: e.clientY,
        });
        if (point)
          void w.importFiles(files, w.captureImport(point.x, point.y, false));
      }}
      onCopy={(e) => {
        if (e.defaultPrevented || !ownsCanvasInput(e.target, container.current))
          return;
        try {
          if (gesture.current || resize.current || keyboard.active())
            throw Error(uiText("请结束移动或缩放后再复制"));
          const payload = w.copySelectionPayload();
          if (!payload) return;
          e.clipboardData.setData("text/plain", payload.plainText);
          e.clipboardData.setData(COLLECTION_MIME, payload.json);
          storeCopiedCollection(payload.plainText, payload.json);
          e.preventDefault();
          e.stopPropagation();
        } catch (error) {
          w.fail(uiText("复制失败：") + String(error));
        }
      }}
      onPaste={(e) => {
        if (e.defaultPrevented || container.current?.ownerDocument.getSelection()?.isCollapsed === false || !ownsCanvasInput(e.target, container.current)) return;
        if (gesture.current || resize.current || keyboard.active()) { e.preventDefault(); e.stopPropagation(); w.fail(uiText("请结束移动或缩放后再粘贴")); return; }
        const r = container.current!.getBoundingClientRect();
        const pt = instance.current?.screenToFlowPosition(lastPointerRef.current ?? { x: r.x + r.width / 2, y: r.y + r.height / 2 });
        if (onCanvasPaste) { onCanvasPaste(e, pt ?? null); e.stopPropagation(); }
      }}
    >
      {linkTarget && (
        <LinkEntry target={linkTarget} close={() => setLinkTarget(null)} />
      )}
      <input
        ref={fileInput}
        hidden
        type="file"
        multiple
        accept={IMAGE_FILE_ACCEPT}
        aria-label={uiText("选择本地图片")}
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          if (files.length && fileTarget.current)
            void w.importFiles(files, fileTarget.current);
          e.target.value = "";
        }}
      />
      <span className="image-import-hint">
        {uiText("文件 ≤32 MiB · 粘贴网址或含唯一网址的分享文本 · 最多四图，不写入收藏")}
      </span>
      <SubBoardAppearanceContext.Provider value={appearanceCtx}>
        <ReactFlow<FlowNode, Edge>
        onlyRenderVisibleElements={
          display.length > 180 &&
          !display.some((n) => n.data.card.link?.status === "pending") &&
          !(w.writable && hasPendingLinkAutoSize(w, display))
        }
        connectionMode={ConnectionMode.Loose}
        elevateNodesOnSelect={false}
        nodes={display}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onInit={(rf) => { instance.current = rf; void rf.setViewport({ x: w.view.x, y: w.view.y, zoom: w.view.zoom }); syncZoomTier(w.view.zoom); }}
        onNodesChange={changes}
        onEdgesChange={(edgeChanges) => {
          const selected = new Set(w.selectedRelations);
          let changed = false;
          for (const c of edgeChanges) {
            if (c.type === "select" && selected.has(c.id) !== c.selected) {
              if (c.selected) selected.add(c.id);
              else selected.delete(c.id);
              changed = true;
            }
          }
          if (changed) {
            w.selectedRelations = [...selected];
            w.notify();
          }
        }}
        onConnectStart={(_, params) => {
          if (!params.nodeId) return;
          didConnectRef.current = false;
          connectingFromRef.current = {
            nodeId: params.nodeId,
            handleId: params.handleId ?? null,
          };
          clearWireMagnet();
          const startId = params.nodeId;
          wireTargetRectsRef.current = collectCardFlowRects(startId);
          container.current?.setAttribute("data-yj-connecting", "true");
          const view = viewWindow(container.current);
          let pendingFrame: number | undefined;
          let lastX = 0;
          let lastY = 0;
          const applyMagnetAt = () => {
            pendingFrame = undefined;
            const hitId = findTargetCardIdAt(
              lastX,
              lastY,
              startId,
              wireTargetRectsRef.current,
            );
            if (magnetIdRef.current === hitId) return;
            magnetDomRef.current?.classList.remove("yj-wire-magnet");
            magnetIdRef.current = hitId;
            if (!hitId) {
              magnetDomRef.current = null;
              return;
            }
            const el =
              container.current?.querySelector<HTMLElement>(
                `.react-flow__node[data-id="${CSS.escape(hitId)}"]`,
              ) ?? null;
            magnetDomRef.current = el;
            el?.classList.add("yj-wire-magnet");
          };
          const onWireMove = (ev: PointerEvent) => {
            lastX = ev.clientX;
            lastY = ev.clientY;
            pendingFrame ??= view.requestAnimationFrame(applyMagnetAt);
          };
          const onWireAbort = () => {
            connectingFromRef.current = null;
            didConnectRef.current = false;
            clearWireMagnet();
          };
          view.addEventListener("pointermove", onWireMove);
          view.addEventListener("pointercancel", onWireAbort);
          view.addEventListener("blur", onWireAbort);
          wireMoveCleanupRef.current = () => {
            if (pendingFrame !== undefined) view.cancelAnimationFrame(pendingFrame);
            view.removeEventListener("pointermove", onWireMove);
            view.removeEventListener("pointercancel", onWireAbort);
            view.removeEventListener("blur", onWireAbort);
          };
        }}
        onConnect={(c) => {
          didConnectRef.current = true;
          connect(c);
        }}
        onConnectEnd={(event) => {
          const start = connectingFromRef.current;
          const cachedRects = wireTargetRectsRef.current;
          connectingFromRef.current = null;
          clearWireMagnet();
          if (!didConnectRef.current && start?.nodeId) {
            const pt =
              "changedTouches" in event && event.changedTouches[0]
                ? event.changedTouches[0]
                : (event as MouseEvent);
            const targetId = findTargetCardIdAt(
              pt.clientX,
              pt.clientY,
              start.nodeId,
              cachedRects,
            );
            if (targetId && targetId !== start.nodeId) {
              connect({
                source: start.nodeId,
                target: targetId,
                sourceHandle: start.handleId,
                targetHandle: null,
              });
            }
          }
          didConnectRef.current = false;
        }}
        onReconnect={(e, c) => connect(c, e.id)}
        onEdgeDoubleClick={(_, e) => {
          if (e.selectable === false) return;
          void w.run({
            type: "layout.patch",
            boardId: active,
            removeRelations: [e.id],
          });
        }}
        onNodeDragStart={(e, n, dragged) =>
          beginDrag(e, [n, ...dragged.filter((a) => a.id !== n.id)])
        }
        onSelectionDragStart={(e, selected) => beginDrag(e, selected)}
        onNodeDrag={(_, n, dragged) =>
          previewDrag([n, ...dragged.filter((a) => a.id !== n.id)])
        }
        onSelectionDrag={(_, selected) => previewDrag(selected)}
        onSelectionDragStop={(_, selected) => finishDrag(selected)}
        onNodeDragStop={(_, n, dragged) =>
          finishDrag([n, ...dragged.filter((a) => a.id !== n.id)])
        }
        defaultViewport={{ x: w.view.x, y: w.view.y, zoom: w.view.zoom }}
        onMoveStart={(evt) => {
          const t = evt?.type;
          if (t === "wheel") clearWheelSettle();
          if (t === "mousedown" || t === "touchstart") {
            clearWheelSettle();
            setPointerPan(true);
            evt?.view?.addEventListener(
              t === "mousedown" ? "mouseup" : "touchend",
              () => {
                setPointerPan(false);
              },
              { capture: true, once: true },
            );
          }
          setMovingAttr(true);
        }}
        onMove={(_, v) => {
          if (pointerPanRef.current) setMovingAttr(true);
          syncView(v);
        }}
        onMoveEnd={(evt, v) => {
          if (evt?.type === "wheel" && pointerPanRef.current) return;
          syncView(v);
          if (evt?.type === "wheel") {
            scheduleWheelSettle();
            return;
          }
          clearWheelSettle();
          setPointerPan(false);
          setMovingAttr(false);
          void w.saveView();
        }}
        minZoom={0.2}
        maxZoom={2}
        snapToGrid={options.snap}
        snapGrid={[20, 20]}
        selectionOnDrag
        selectionMode={SelectionMode.Partial}
        selectionKeyCode={null}
        multiSelectionKeyCode="Shift"
        panOnDrag={[1]}
        panActivationKeyCode="Space"
        deleteKeyCode={null}
        onPaneClick={(e) => {
          focusCanvasPane(e.target, container.current);
          w.selected = [];
          w.selectedRelations = [];
          w.notify();
          setMenu(null);
          setAppearanceCardId(null);
        }}
        onPaneContextMenu={(e) => openMenu(e, "pane")}
        onNodeContextMenu={(event, node) => {
          if (isElementTarget(event.target) &&
            event.target.closest('input, textarea, [contenteditable="true"]')) return;
          if (!w.selected.includes(node.id)) {
            w.selected = [node.id];
            w.selectedRelations = [];
            w.notify();
          }
          openMenu(event, "node", node.id);
        }}
        onSelectionContextMenu={(e) => openMenu(e, "node", w.selected[0])}
      >
        {options.grid && <GpuDotBackground />}
        {copyPreview && (
          <ViewportPortal>
            {feedback.map((p) => {
              const card = byId.get(p.id) ?? w.cards.find((c) => c.id === p.id)!;
              return (
                <div
                  key={p.id}
                  data-copy-preview={p.id}
                  inert
                  aria-hidden="true"
                  className="copy-preview"
                  style={{
                    transform: `translate(${p.x}px, ${p.y}px)`,
                    width: p.w,
                    height: p.h,
                  }}
                >
                  <article className={`card ${card.kind}`}>
                    <NodePreview card={card} />
                    {(p.frame ||
                      !p.frameId ||
                      !carriedFrames.has(p.frameId)) && (
                      <span className="copy-preview-label">
                        {uiText("引用副本 · 松手创建 · Esc取消")}
                      </span>
                    )}
                  </article>
                </div>
              );
            })}
          </ViewportPortal>
        )}
        {minimap &&
          w.screen === "canvas" &&
          createPortal(
            <MiniMap
              pannable
              zoomable
              bgColor="var(--yj-bg-card, var(--card, #ffffff))"
              maskColor="var(--yj-minimap-mask, rgba(240, 240, 240, 0.6))"
              maskStrokeColor="transparent"
              nodeStrokeColor="transparent"
              onClick={miniMapOnClick}
              nodeColor={miniMapNodeColor}
              nodeBorderRadius={8}
              ariaLabel={uiText("画布小地图")}
              style={miniMapStyle}
            />,
            hostPortalRoot(container.current ?? (isViewportHost(w) ? w.getHostRoot?.() : null)),
          )}
      </ReactFlow>
      </SubBoardAppearanceContext.Provider>
      {gesture.current && !gesture.current.cancelled && (
        <div className="drag-feedback" role="status">
          {copyPreview
            ? uiText("复制模式（拖动开始前 Alt 决定，中途松开不切换）")
            : uiText("移动")}
          {targetFrames.size > 0
            ? uiText(" · 松手加入高亮分组（按卡片中心）")
            : leavingFrames.size > 0
              ? uiText(" · 松手移出分组")
              : ""}
        </div>
      )}
      {menu && (() => {
        const targetCard =
          menu.mode === "node"
            ? w.cards.find((c) => c.id === menu.targetCardId) ??
              w.cards.find((c) => c.id === w.selected[0])
            : undefined;
        const multiCount = menu.mode === "node" ? w.selected.length : 0;
        const isMulti = multiCount > 1;
        const linkUrl =
          targetCard?.kind === "link" && targetCard.link
            ? (singleLink(targetCard.link.originalUrl) ??
              targetCard.link.originalUrl)
            : "";
        const linkTitle =
          targetCard?.link?.displayTitle || targetCard?.title || linkUrl;
        const menuTitle =
          menu.mode === "pane"
            ? uiText("创建节点")
            : isMulti
              ? uiText("已选 {} 张卡片", multiCount)
              : targetCard?.kind === "link"
                ? uiText("链接卡片")
                : targetCard?.kind === "image"
                  ? uiText("图片卡片")
                  : targetCard?.kind === "video"
                    ? uiText("视频卡片")
                  : targetCard?.kind === "checklist"
                    ? uiText("待办清单")
                    : targetCard?.kind === "live-frame"
                      ? isCockpitLiveFrame(targetCard) ? uiText("项目控台") : uiText("嵌入文件")
                      : targetCard?.kind === "note"
                        ? uiText("便签卡片")
                      : targetCard?.kind === "subboard"
                        ? uiText("子画板")
                        : targetCard?.frame
                          ? targetCard.frame.layout === "column"
                            ? uiText("分栏列")
                            : uiText("分组框")
                          : uiText("卡片操作");
        return (
          <div
            className="context-menu"
            ref={menuElement}
            role="menu"
            aria-label={menuTitle}
            style={{ left: menu.x, top: menu.y }}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                setMenu(null);
                container.current?.focus({ preventScroll: true });
              }
            }}
          >
            <strong>{menuTitle}</strong>
            <span className="context-separator" />
            {menu.mode === "pane" ? (
              <>
                <button
                  role="menuitem"
                  onClick={() => {
                    void w.createCard("note", menu.wx, menu.wy);
                    setMenu(null);
                  }}
                >
                  <FileText />
                  {uiText("便签")}
                </button>
                <button
                  role="menuitem"
                  onClick={() => {
                    void w.createCard("checklist", menu.wx, menu.wy);
                    setMenu(null);
                  }}
                >
                  <ListTodo />
                  {uiText("待办清单")}
                </button>
                <button
                  role="menuitem"
                  disabled={!w.writable || w.busy}
                  onClick={() => {
                    setLinkTarget(w.captureImport(menu.wx, menu.wy) ?? null);
                    setMenu(null);
                  }}
                >
                  <Link /> {uiText("链接")}
                </button>
                <button
                  role="menuitem"
                  disabled={!w.writable || w.busy}
                  onClick={() => {
                    void w.createFrame(menu.wx, menu.wy, "column");
                    setMenu(null);
                  }}
                >
                  <Columns3 /> {uiText("分栏列")}
                </button>
                <button
                  role="menuitem"
                  disabled={!w.writable || w.busy}
                  onClick={() => {
                    void w.createFrame(menu.wx, menu.wy);
                    setMenu(null);
                  }}
                >
                  <BoxSelect /> {uiText("分组框")}
                </button>
                <button
                  role="menuitem"
                  title={uiText("选择本地图片 · PNG/JPEG/WebP/GIF/AVIF/BMP/ICO · 每份上限 32 MiB")}
                  disabled={!w.writable || w.busy}
                  onClick={() => {
                    fileTarget.current = w.captureImport(menu.wx, menu.wy, true);
                    if (fileInput.current) {
                      fileInput.current.accept = IMAGE_FILE_ACCEPT;
                      fileInput.current.click();
                    }
                    setMenu(null);
                  }}
                >
                  <Image /> {uiText("图片")}
                </button>
                <button
                  role="menuitem"
                  disabled={!w.writable || w.busy}
                  title={uiText("本地媒体与文档 · 每份上限 32 MiB")}
                  onClick={() => {
                    fileTarget.current = w.captureImport(menu.wx, menu.wy, false);
                    if (fileInput.current) {
                      fileInput.current.accept = MEDIA_DOC_FILE_ACCEPT;
                      fileInput.current.click();
                    }
                    setMenu(null);
                  }}
                >
                  <Files /> {uiText("媒体与文档")}
                </button>
                {(() => {
                  // yj-patch: Canvas:hideLegacyCastMenuItem
                  const canCreateSubBoard =
                    getBoardDepth(w.state.boards, w.active) <
                    MAX_SUBBOARD_DEPTH;
                  const siblingCount = w.state.boards.filter(
                    (b) => b.parentBoardId === w.active,
                  ).length;
                  return (
                    <button
                      role="menuitem"
                      disabled={!w.writable || w.busy || !canCreateSubBoard}
                      title={
                        canCreateSubBoard
                          ? uiText("在当前位置新建子画板")
                          : uiText("已达最大嵌套层级（{} 层）", MAX_SUBBOARD_DEPTH + 1)
                      }
                      onClick={() => {
                        const id = crypto.randomUUID();
                        const pid = crypto.randomUUID();
                        const accent =
                          SUBBOARD_ACCENTS[
                            siblingCount % SUBBOARD_ACCENTS.length
                          ];
                        void w.createSubBoard(
                          {
                            id,
                            title: uiText("子画板 {}", siblingCount + 1),
                            icon: "folder",
                            accent,
                          },
                          {
                            id: pid,
                            sourceId: "",
                            boardId: w.active,
                            subBoardId: id,
                            x: Math.round(menu.wx - SUBBOARD_DEFAULT_W / 2),
                            y: Math.round(menu.wy - SUBBOARD_DEFAULT_H / 2),
                            w: SUBBOARD_DEFAULT_W,
                            h: SUBBOARD_DEFAULT_H,
                          },
                        );
                        setMenu(null);
                      }}
                    >
                      <FolderKanban />
                      {uiText("子画板")}
                    </button>
                  );
                })()}
              </>
            ) : (
              <>
                {(onOpenInlineAi || onCopyForAgent) &&
                  (() => {
                    const selectedKeys = isMulti ? new Set(w.selected) : null;
                    const ids = selectedKeys
                      ? w.cards
                          .filter(
                            (c) => selectedKeys.has(c.id) && !c.subBoardId,
                          )
                          .map((c) => c.id)
                      : targetCard && !targetCard.subBoardId
                        ? [targetCard.id]
                        : [];
                    const agentIds = selectedKeys
                      ? w.cards
                          .filter(
                            (c) =>
                              selectedKeys.has(c.id) &&
                              !c.subBoardId &&
                              !c.frame,
                          )
                          .map((c) => c.id)
                      : targetCard && !targetCard.subBoardId && !targetCard.frame
                        ? [targetCard.id]
                        : [];
                    if (ids.length === 0 && agentIds.length === 0) return null;
                    // yj-patch: Canvas:desktopInlineAiAction
                    return (
                      <>
                        {onOpenInlineAi && ids.length > 0 && (
                          <button
                            role="menuitem"
                            data-yj-action="ai"
                            onClick={() => {
                              onOpenInlineAi(ids);
                              setMenu(null);
                            }}
                          >
                            <Sparkles />
                            {isMulti
                              ? uiText("让 AI 联合处理 ({})", ids.length)
                              : uiText("让 AI 处理")}
                          </button>
                        )}
                        {onCopyForAgent && agentIds.length > 0 && (
                          <button
                            role="menuitem"
                            onClick={() => {
                              onCopyForAgent(agentIds);
                              setMenu(null);
                            }}
                          >
                            <Send />
                            {isMulti
                              ? uiText("交给外部 AI ({})", agentIds.length)
                              : uiText("交给外部 AI")}
                          </button>
                        )}
                        <span className="context-separator" />
                      </>
                    );
                  })()}
                {!isMulti && targetCard?.kind === "live-frame" && (() => {
                  const cfg = parseLiveFrameConfig(targetCard.text);
                  return (
                    <>
                      <button
                        role="menuitem"
                        onClick={(e) => {
                          expand(targetCard.id, e.currentTarget);
                          setMenu(null);
                        }}
                      >
                        <Maximize2 /> {uiText("展开查看")}
                      </button>
                      {cfg?.path && (
                        <button
                          role="menuitem"
                          onClick={() => {
                            void hostOpenVaultFile(cfg.path, container.current);
                            setMenu(null);
                          }}
                        >
                          <FileText /> {uiText("打开 Obsidian 原文件")}
                        </button>
                      )}
                    </>
                  );
                })()}
                {!isMulti && targetCard?.kind === "link" && (
                  <>
                    <button
                      role="menuitem"
                      disabled={!linkUrl}
                      onClick={() => {
                        if (linkUrl) {
                          void writeClipboardText(linkUrl).catch((err) =>
                            w.fail(err),
                          );
                        }
                        setMenu(null);
                      }}
                    >
                      <Copy /> {uiText("复制链接地址")}
                    </button>
                    <button
                      role="menuitem"
                      disabled={!linkUrl}
                      onClick={() => {
                        if (linkUrl) {
                          void writeClipboardText(
                            `[${linkTitle}](${linkUrl})`,
                          ).catch((err) => w.fail(err));
                        }
                        setMenu(null);
                      }}
                    >
                      <Link /> {uiText("复制 Markdown 链接")}
                    </button>
                    <button
                      role="menuitem"
                      disabled={!linkUrl}
                      onClick={() => {
                        if (linkUrl) {
                          viewWindow(container.current).open(linkUrl, "_blank", "noopener,noreferrer");
                        }
                        setMenu(null);
                      }}
                    >
                      <ExternalLink /> {uiText("在浏览器中打开")}
                    </button>
                    <span className="context-separator" />
                    <button
                      role="menuitem"
                      onClick={(e) => {
                        expand(targetCard.id, e.currentTarget);
                        setMenu(null);
                      }}
                    >
                      <Maximize2 /> {uiText("展开链接卡")}
                    </button>
                    <button
                      role="menuitem"
                      onClick={() => {
                        void hostOpenSourceNote(targetCard.sourceId, container.current);
                        setMenu(null);
                      }}
                    >
                      <FileText /> {uiText("打开 Obsidian 笔记")}
                    </button>
                  </>
                )}
                {!isMulti && targetCard?.kind === "image" && (
                  <>
                    <button
                      role="menuitem"
                      disabled={!targetCard.attachmentId}
                      onClick={() => {
                        if (targetCard.attachmentId) {
                          void copyImageAttachmentToClipboard(
                            w.token,
                            targetCard.attachmentId,
                          ).catch((err) => w.fail(err));
                        }
                        setMenu(null);
                      }}
                    >
                      <Copy /> {uiText("复制图片")}
                    </button>
                    <button
                      role="menuitem"
                      disabled={!targetCard.attachmentId}
                      onClick={() => {
                        if (targetCard.attachmentId) {
                          void downloadAttachment(
                            w.token,
                            targetCard.attachmentId,
                            targetCard.file?.name ?? targetCard.title,
                          ).catch((err) => w.fail(err));
                        }
                        setMenu(null);
                      }}
                    >
                      <Download /> {uiText("下载原件")}
                    </button>
                    <button
                      role="menuitem"
                      onClick={(e) => {
                        expand(targetCard.id, e.currentTarget);
                        setMenu(null);
                      }}
                    >
                      <Maximize2 /> {uiText("展开缩放查看")}
                    </button>
                  </>
                )}
                {!isMulti && targetCard?.kind === "video" && (
                  <>
                    <button role="menuitem" disabled={!targetCard.attachmentId} onClick={() => { if (targetCard.attachmentId) void downloadAttachment(w.token, targetCard.attachmentId, targetCard.file?.name ?? targetCard.title).catch((err) => w.fail(err)); setMenu(null); }}><Download /> {uiText("下载原件")}</button>
                    <button role="menuitem" onClick={(e) => { expand(targetCard.id, e.currentTarget); setMenu(null); }}><Maximize2 /> {uiText("展开播放")}</button>
                  </>
                )}
                {!isMulti &&
                  (targetCard?.kind === "note" ||
                    targetCard?.kind === "checklist") && (
                    <>
                      <button
                        role="menuitem"
                        onClick={() => {
                          void writeClipboardText(
                            plainTextFromMarkdown(w.draft(targetCard).value),
                          ).catch((err) => w.fail(err));
                          setMenu(null);
                        }}
                      >
                        <Copy /> {uiText("复制正文")}
                      </button>
                      <button
                        role="menuitem"
                        onClick={() => {
                          void writeClipboardText(
                            w.draft(targetCard).value,
                          ).catch((err) => w.fail(err));
                          setMenu(null);
                        }}
                      >
                        <FileText /> {uiText("复制 Markdown")}
                      </button>
                      <span className="context-separator" />
                      <button
                        role="menuitem"
                        onClick={(e) => {
                          expand(targetCard.id, e.currentTarget);
                          setMenu(null);
                        }}
                      >
                        <Maximize2 /> {uiText("展开编辑")}
                      </button>
                      <button
                        role="menuitem"
                        onClick={() => {
                          void hostOpenSourceNote(targetCard.sourceId, container.current);
                          setMenu(null);
                        }}
                      >
                        <FileText /> {uiText("打开 Obsidian 笔记")}
                      </button>
                    </>
                  )}
                {!isMulti && targetCard?.frame && (
                  <>
                    <NodeMenuAction
                      w={w}
                      card={targetCard}
                      id="fit"
                      onDone={() => setMenu(null)}
                    >
                      <Maximize2 /> {uiText("适应内容")}
                    </NodeMenuAction>
                    <NodeMenuAction
                      w={w}
                      card={targetCard}
                      id="ungroup"
                      onDone={() => {
                        setMenu(null);
                        container.current?.focus({ preventScroll: true });
                      }}
                    >
                      <BoxSelect /> {uiText("解组 · Ctrl/Cmd+Shift+G")}
                    </NodeMenuAction>
                  </>
                )}
                {!isMulti && targetCard?.kind === "subboard" && (
                  <>
                    <NodeMenuAction
                      w={w}
                      card={targetCard}
                      id="open-subboard"
                      onDone={() => setMenu(null)}
                    >
                      <ArrowUpRight /> {uiText("进入画板")}
                    </NodeMenuAction>
                    <NodeMenuAction
                      w={w}
                      card={targetCard}
                      id="subboard-appearance"
                      onToggleSubBoardAppearance={appearanceCtx.toggle}
                      onDone={() => setMenu(null)}
                    >
                      <Palette /> {uiText("外观与封面")}
                    </NodeMenuAction>
                  </>
                )}
                {isMulti && (
                  <>
                    <NodeMenuAction
                      w={w}
                      card={targetCard}
                      id="group"
                      onDone={() => setMenu(null)}
                    >
                      <BoxSelect /> {uiText("选中节点成组 · Ctrl/Cmd+G")}
                    </NodeMenuAction>
                    {(() => {
                      const packPreview = buildSubboardPackAction({
                        snapshot: w.state,
                        parentBoardId: w.active,
                        selectedIds: w.selected,
                        newSubBoardId: "preview-sb",
                        portalPlacementId: "preview-pl",
                      });
                      const enabled = w.writable && !w.busy && packPreview.ok;
                      return (
                        <button
                          role="menuitem"
                          disabled={!enabled}
                          title={
                            packPreview.ok
                              ? uiText("将所选内容打包进新子画板")
                              : packPreview.reason
                          }
                          onClick={() => {
                            const built = buildSubboardPackAction({
                              snapshot: w.state,
                              parentBoardId: w.active,
                              selectedIds: w.selected,
                              newSubBoardId: crypto.randomUUID(),
                              portalPlacementId: crypto.randomUUID(),
                            });
                            setMenu(null);
                            if (!built.ok) {
                              w.fail(built.reason, true);
                              return;
                            }
                            void w.packSubBoard(built.action);
                          }}
                        >
                          <FolderKanban /> {uiText("打包为子画板")}
                        </button>
                      );
                    })()}
                  </>
                )}
                <span className="context-separator" />
                {(isMulti || targetCard?.kind !== "subboard") && (
                  <NodeMenuAction
                    w={w}
                    card={targetCard}
                    id="duplicate"
                    onDone={() => {
                      setMenu(null);
                      container.current?.focus({ preventScroll: true });
                    }}
                  >
                    <CopyPlus /> {uiText("创建副本 · Ctrl/Cmd+D")}
                  </NodeMenuAction>
                )}
                {!isMulti && targetCard && (targetCard.kind === "note" || targetCard.kind === "checklist") && (
                  <button role="menuitem" disabled={!w.writable || w.busy} onClick={() => { void w.duplicate(undefined, false, [targetCard.id], "reference", true); setMenu(null); container.current?.focus({ preventScroll: true }); }}>
                    <Copy /> {uiText("再放一处（共享引用）")}
                  </button>
                )}
                {onStashToUnsorted && (isMulti || (targetCard && !targetCard.frame && targetCard.kind !== "subboard")) && (
                  <button role="menuitem" disabled={!w.writable || w.busy} onClick={() => { onStashToUnsorted(isMulti ? [...w.selected] : [targetCard!.id]); setMenu(null); }}><Inbox /> {uiText("收进待整理")}</button>
                )}
                <NodeMenuAction
                  w={w}
                  card={targetCard}
                  id="remove"
                  onDone={() => {
                    setMenu(null);
                    container.current?.focus({ preventScroll: true });
                  }}
                >
                  {uiText("删除摆放 · Backspace")}
                </NodeMenuAction>
              </>
            )}
          </div>
        );
      })()}
      {(() => {
        const activeAppearanceCard = appearanceCardId
          ? w.cards.find(
              (c) => c.id === appearanceCardId && c.kind === "subboard",
            )
          : undefined;
        return activeAppearanceCard ? (
          <SubBoardAppearancePopover
            card={activeAppearanceCard}
            anchorEl={container.current}
            onClose={() => setAppearanceCardId(null)}
          />
        ) : null;
      })()}
    </div>
  );
}
// yj-patch: Canvas:memoExportAndMiniMap
export const Canvas = memo(function Canvas({
  onQuoteCard,
  onOpenInlineAi,
  onCopyForAgent,
  ...props
}: CanvasProps) {
  useSyncExternalStore(subscribeUiLanguage, getUiLanguage, getUiLanguage);
  return (
    <QuoteCardContext.Provider value={onQuoteCard}>
      <InlineAiContext.Provider value={onOpenInlineAi}>
        <CopyForAgentContext.Provider value={onCopyForAgent}>
          <ReactFlowProvider>
            <NodeExpansion>
              <FlowCanvas
                onOpenInlineAi={onOpenInlineAi}
                onCopyForAgent={onCopyForAgent}
                {...props}
              />
            </NodeExpansion>
          </ReactFlowProvider>
        </CopyForAgentContext.Provider>
      </InlineAiContext.Provider>
    </QuoteCardContext.Provider>
  );
});
