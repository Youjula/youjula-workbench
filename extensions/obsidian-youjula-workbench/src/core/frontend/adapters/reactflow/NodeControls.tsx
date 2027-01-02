// yj-patch: uiLanguage:NodeControls
import { uiText } from "../../../../shared/index.ts";
import { useEffect, useRef, type MouseEvent, type ReactNode } from "react";
import {
  clearCanvasAgentBundlePreview,
  previewCanvasAgentBundle,
} from "../../application/agentBundlePreview";
import {
  Handle, Position, NodeResizeControl,
  NodeResizer,
  NodeToolbar,
} from "@xyflow/react";
import {
  Copy,
  CopyPlus,
  Maximize2,
  Trash2,
  Sparkles,
  Quote,
  Link,
  ArrowUpRight,
  BoxSelect,
  Palette,
  Send,
} from "lucide-react";
import type { Workspace } from "../../application/workspace";
import type { Card } from "../../../shared/domain/model";
import { NodeTakeToolbarItems } from "./NodeTakeToolbarItems";
export { LinkToolsHost } from "./LinkToolsHost";
import {
  COLUMN_LAYOUT,
  applyColumnReflow,
  columnHeightBounds,
  columnWidthBounds,
} from "../../../shared/domain/frames.ts";
import { computeChecklistHeight } from "../../../shared/domain/checklist.ts";
import { classifyDocumentFormat } from "../../../shared/domain/documentPreview.ts";
import { measuredLinkHeightSync } from "../../application/linkCardLayout";
import { resolveCardResizeConfig, isFreeMediaCard } from "../../application/cockpitNodeLayout"; import { MediaResizeHandles } from "./MediaResizeHandles";
import { useNodeMode } from "../../features/nodes/NodeShell";
import {
  definitionFor,
  resolveNodeAction,
  resolveNodeActions,
  type NodeActionId,
} from "../../application/nodeCapabilities";
export type Port = {
  id: string;
  type: "source" | "target";
  position: Position;
  percent: number;
};
export type FrameResize = {
  start: (id: string) => void;
  allowed: () => boolean;
  resize: (r: { x: number; y: number; width: number; height: number }) => void;
  end: (r: { x: number; y: number; width: number; height: number }) => void;
};
// yj-patch: NodeControls:lazyActionsAndSet
export type SelectionSummary = {
  dirty: boolean;
  selectedCount: number;
  selectedFrames: number;
};
export function actionContext(
  w: Workspace,
  card?: Card,
  canQuote?: boolean,
  canAi?: boolean,
  summary?: SelectionSummary,
  canCopyAgent?: boolean,
) {
  let dirty = summary?.dirty ?? false;
  let selectedFrames = summary?.selectedFrames ?? 0;
  const selectedCount = summary?.selectedCount ?? w.selected.length;
  if (!summary && selectedCount > 0) {
    const selectedSet = new Set(w.selected);
    for (const c of w.cards) {
      if (!selectedSet.has(c.id)) continue;
      if (c.frame) selectedFrames++;
      if (!dirty && w.nodeState(c).dirty) dirty = true;
    }
  }
  return {
    writable: w.writable,
    gestureWritable: w.gestureWritable,
    busy: w.busy,
    dirty,
    snapshot: !!card?.versionId,
    selectedCount,
    selectedFrames,
    canQuote,
    canAi,
    canCopyAgent,
    subBoardMissing: Boolean(card?.subBoardStats?.missing),
  };
}
export function resolvedAction(
  w: Workspace,
  card: Card | undefined,
  id: NodeActionId,
  canQuote?: boolean,
  canAi?: boolean,
  canCopyAgent?: boolean,
) {
  return resolveNodeAction(
    id,
    definitionFor(card?.kind || "frame"),
    actionContext(w, card, canQuote, canAi, undefined, canCopyAgent),
  );
}
// yj-patch: NodeControls:quoteAction
// yj-patch: NodeControls:inlineAiAction
// yj-patch: NodeControls:subboardActions
// yj-patch: NodeControls:copyAgentAction
export function dispatchNodeAction(
  w: Workspace,
  card: Card | undefined,
  id: NodeActionId,
  trigger?: HTMLElement,
  expand?: (id: string, trigger: HTMLElement) => void,
  onQuoteCard?: (cardId: string) => void,
  onOpenInlineAi?: (cardIds: string[]) => void,
  onToggleSubBoardAppearance?: (cardId: string) => void,
  onCopyForAgent?: (cardIds: string[]) => void,
) {
  const action = resolvedAction(
    w,
    card,
    id,
    Boolean(onQuoteCard),
    Boolean(onOpenInlineAi),
    Boolean(onCopyForAgent),
  );
  if (!action.enabled) {
    w.fail(action.reason);
    return;
  }
  switch (id) {
    case "ai":
      if (card) onOpenInlineAi?.([card.id]);
      break;
    case "copy-agent":
      if (card) onCopyForAgent?.([card.id]);
      break;
    case "expand":
      if (card && trigger) expand?.(card.id, trigger);
      break;
    case "quote":
      if (card) onQuoteCard?.(card.id);
      break;
    case "copy-text":
      if (card) void w.copyText(card);
      break;
    case "duplicate":
      void w.duplicate();
      break;
    case "remove":
      void w.remove();
      break;
    case "fit":
      if (card) void w.fitFrame(card.id);
      break;
    case "group":
      void w.groupSelection();
      break;
    case "ungroup":
      trigger?.closest<HTMLElement>(".canvas")?.focus({ preventScroll: true });
      void w.ungroupSelection();
      break;
    case "open-subboard":
      if (card?.subBoardId && !card.subBoardStats?.missing) {
        w.openBoard(card.subBoardId);
      }
      break;
    case "subboard-appearance":
      if (card) onToggleSubBoardAppearance?.(card.id);
      break;
  }
}
const icons = {
  expand: Maximize2,
  ai: Sparkles,
  "copy-agent": Send,
  quote: Quote,
  "copy-text": Copy,
  duplicate: CopyPlus,
  connect: Link,
  remove: Trash2,
  fit: Maximize2,
  ungroup: Trash2,
  group: BoxSelect,
  "open-subboard": ArrowUpRight,
  "subboard-appearance": Palette,
};
export function NodeControls({
  card,
  w,
  selected, dragging,
  ports = [],
  hasLeftEdge = false,
  hasRightEdge = false,
  frameResize,
  expand,
  onQuoteCard,
  onOpenInlineAi,
  onToggleSubBoardAppearance,
  onCopyForAgent,
  appearanceOpen = false,
  selectionSummary,
}: {
  card: Card;
  w: Workspace;
  selected?: boolean; dragging?: boolean;
  ports?: Port[];
  hasLeftEdge?: boolean;
  hasRightEdge?: boolean;
  frameResize: FrameResize;
  expand: (id: string, trigger: HTMLElement) => void;
  onQuoteCard?: (cardId: string) => void;
  onOpenInlineAi?: (cardIds: string[]) => void;
  onToggleSubBoardAppearance?: (cardId: string) => void;
  onCopyForAgent?: (cardIds: string[]) => void;
  appearanceOpen?: boolean;
  selectionSummary?: SelectionSummary;
}) {
  const data = { frameResize };
  // yj-patch: NodeControls:hideTopToolbarInEditBody
  // yj-patch: NodeControls:hideToolbarWhileDragging
  const { mode } = useNodeMode(), definition = definitionFor(card.kind);
  const selectedCount = selectionSummary?.selectedCount ?? w.selected.length;
  const hoverAnchorRef = useRef<Element | null>(null);
  const showToolbar = Boolean(selected && !dragging && selectedCount === 1 && mode !== "edit-body");
  useEffect(() => {
    if (!showToolbar && hoverAnchorRef.current) {
      clearCanvasAgentBundlePreview(hoverAnchorRef.current);
      hoverAnchorRef.current = null;
    }
    return () => {
      if (hoverAnchorRef.current) {
        clearCanvasAgentBundlePreview(hoverAnchorRef.current);
        hoverAnchorRef.current = null;
      }
    };
  }, [showToolbar]);
  const parentColumnId = showToolbar && !card.frame && card.frameId ? w.cards.find((c) => c.id === card.frameId && c.frame?.layout === "column")?.id : undefined;
  const actions = showToolbar
    ? resolveNodeActions(
        definition,
        actionContext(
          w,
          card,
          Boolean(onQuoteCard),
          Boolean(onOpenInlineAi),
          selectionSummary,
          Boolean(onCopyForAgent),
        ),
      )
    : null;
  // yj-patch: NodeControls:singleSelectHiddenResizeHandles
  return (
    <>
      {card.frame ? (
        <>
          {selected && !dragging && selectedCount === 1 && (() => {
            const isCol = card.frame.layout === "column";
            const colMembers = isCol
              ? w.cards.filter((c) => !c.frame && c.frameId === card.id)
              : [];
            const wBounds = isCol
              ? columnWidthBounds(
                  colMembers.map((c) =>
                    Math.max(
                      definitionFor(c.kind).minWidth,
                      c.kind === "link" || c.kind === "cast" ? 260 : 220,
                    ),
                  ),
                )
              : { minWidth: definition.minWidth, maxWidth: undefined };
            const hBounds = isCol
              ? columnHeightBounds(
                  colMembers.map((c) => {
                    const def = definitionFor(c.kind);
                    if (c.kind === "checklist") {
                      return {
                        minHeight: def.minHeight,
                        fixedHeight: computeChecklistHeight(w.draft(c).value),
                      };
                    }
                    if (c.kind === "link") {
                      return {
                        minHeight: measuredLinkHeightSync(w, c.id) ?? c.h,
                        maxHeight: 720,
                      };
                    }
                    if (c.kind === "subboard") {
                      return {
                        minHeight: def.minHeight,
                        fixedHeight: Math.min(180, Math.max(112, c.h)),
                      };
                    }
                    if (
                      c.kind === "document" &&
                      classifyDocumentFormat(c.file?.mime, c.file?.name ?? c.title)
                        .layoutMode === "compact"
                    ) {
                      return {
                        minHeight: def.minHeight,
                        fixedHeight: 100,
                      };
                    }
                    return {
                      minHeight: def.minHeight,
                      maxHeight: COLUMN_LAYOUT.maxFlexibleMemberHeight,
                    };
                  }),
                )
              : { minHeight: definition.minHeight, maxHeight: undefined };
            return (
              <NodeResizer
                minWidth={wBounds.minWidth}
                maxWidth={wBounds.maxWidth}
                minHeight={hBounds.minHeight}
                maxHeight={hBounds.maxHeight}
                lineClassName="yj-frame-resize-line"
                handleClassName="yj-frame-resize-handle"
                onResizeStart={() => data.frameResize.start(card.id)}
                shouldResize={() => data.frameResize.allowed()}
                onResize={(_, r) => data.frameResize.resize(r)}
                onResizeEnd={(_, r) => data.frameResize.end(r)}
              />
            );
          })()}
        </>
      ) : (
        <>
          {/* yj-patch: NodeControls:handleStateProps */}
          <Handle
            type="target"
            position={Position.Left}
            id="in"
            title={uiText("左端口 · 拖动或落点连线")}
            isConnectableStart
            isConnectableEnd
            className={hasLeftEdge ? "yj-handle-connected" : undefined}
          />
          <Handle
            type="source"
            position={Position.Right}
            id="out"
            title={uiText("右端口 · 拖动到目标卡任意位置连线")}
            isConnectableStart
            isConnectableEnd
            className={hasRightEdge ? "yj-handle-connected" : undefined}
          />
          {ports.map((p) => (
            <Handle
              key={p.id}
              id={p.id}
              type={p.type}
              position={p.position}
              isConnectableStart={false}
              className="boundary-port"
              style={
                p.position === Position.Top || p.position === Position.Bottom
                  ? { left: p.percent + "%" }
                  : { top: p.percent + "%" }
              }
            />
          ))}
          {selected && !dragging && selectedCount === 1 && (() => {
            const rz = resolveCardResizeConfig(card, definition);
            return isFreeMediaCard(card) ? <MediaResizeHandles card={card} w={w} minWidth={rz.minWidth} minHeight={rz.minHeight} /> : (
              <NodeResizeControl
                position={rz.position} resizeDirection={rz.resizeDirection} keepAspectRatio={rz.keepAspectRatio}
                minWidth={rz.minWidth}
                minHeight={rz.minHeight}
                className="node-resize"
                shouldResize={() => {
                  if (!w.busy && w.writable) return true;
                  w.fail(uiText("正在保存；尺寸未改变，请保存完成后再调整"));
                  return false;
                }}
                // yj-patch: NodeControls:columnMemberResize
                onResizeEnd={(_, r) => {
                  const p = w.gesturePlacements.find((pl) => pl.id === card.id);
                  if (!p) return;
                  const boardPlacements = w.gesturePlacements.filter((pl) => pl.boardId === w.active);
                  void w.layoutGesture(applyColumnReflow(boardPlacements, [{ ...p, w: r.width, h: rz.nextHeight(p.h, r.height) }]));
                }}
              />
            );
          })()}
        </>
      )}
      {actions && (
        <NodeToolbar nodeId={parentColumnId} position={Position.Top} offset={16} isVisible className="node-toolbar nodrag nopan nowheel">
          {actions.map((a) => {
            const Icon = a.id === "duplicate" && card.frame ? Copy : icons[a.id];
            const title = a.label + (a.reason && a.reason !== a.label ? " · " + a.reason : "");
            // yj-patch: NodeControls:nodeActionId
            return (
              <span
                key={a.id}
                className="node-action"
                data-yj-action={a.id}
                tabIndex={a.enabled ? undefined : 0}
                title={title}
                aria-label={a.enabled ? undefined : title}
              >
                {!card.frame && (a.id === "quote" || a.id === "remove") && (
                  <span className="toolbar-separator" aria-hidden="true" />
                )}
                <button
                  disabled={!a.enabled}
                  className={
                    a.id === "subboard-appearance" && appearanceOpen
                      ? "yj-tb-active"
                      : undefined
                  }
                  title={title}
                  data-expand={a.id === "expand" ? card.id : undefined}
                  onPointerEnter={
                    a.id === "copy-agent" && a.enabled
                      ? (e) => {
                          hoverAnchorRef.current =
                            e.currentTarget.closest(".youjula-workbench-root") ??
                            e.currentTarget;
                          previewCanvasAgentBundle(
                            [card.id],
                            w.cards,
                            w.relations,
                            hoverAnchorRef.current,
                          );
                        }
                      : undefined
                  }
                  onPointerLeave={
                    a.id === "copy-agent"
                      ? (e) => {
                          clearCanvasAgentBundlePreview(
                            hoverAnchorRef.current ?? e.currentTarget,
                          );
                          hoverAnchorRef.current = null;
                        }
                      : undefined
                  }
                  onBlur={
                    a.id === "copy-agent"
                      ? (e) => {
                          clearCanvasAgentBundlePreview(
                            hoverAnchorRef.current ?? e.currentTarget,
                          );
                          hoverAnchorRef.current = null;
                        }
                      : undefined
                  }
                  onClick={(e: MouseEvent<HTMLButtonElement>) => {
                    if (a.id === "copy-agent") {
                      clearCanvasAgentBundlePreview(
                        hoverAnchorRef.current ?? e.currentTarget,
                      );
                      hoverAnchorRef.current = null;
                    }
                    dispatchNodeAction(
                      w,
                      card,
                      a.id,
                      e.currentTarget,
                      expand,
                      onQuoteCard,
                      onOpenInlineAi,
                      onToggleSubBoardAppearance,
                      onCopyForAgent,
                    );
                  }}
                >
                  <Icon strokeWidth={a.id === "ai" ? 2.1 : undefined} />
                </button>
              </span>
            );
          })}
          <NodeTakeToolbarItems card={card} w={w} />
        </NodeToolbar>
      )}
    </>
  );
}
export function NodeMenuAction({
  w,
  card,
  id,
  onToggleSubBoardAppearance,
  onDone,
  children,
}: {
  w: Workspace;
  card?: Card;
  id: NodeActionId;
  onToggleSubBoardAppearance?: (cardId: string) => void;
  onDone: () => void;
  children: ReactNode;
}) {
  const action = resolvedAction(w, card, id);
  const enabled = action.enabled &&
    (!["duplicate", "remove"].includes(id) || w.selected.length > 0);
  return (
    <span
      className="node-menu-action"
      data-yj-action={id}
      tabIndex={action.enabled ? undefined : 0}
      title={action.reason || undefined}
      aria-label={action.enabled ? undefined : action.reason}
    >
      <button
        role="menuitem"
        disabled={!enabled}
        title={action.reason || undefined}
        onClick={(e) => {
          dispatchNodeAction(
            w,
            card,
            id,
            e.currentTarget,
            undefined,
            undefined,
            undefined,
            onToggleSubBoardAppearance,
          );
          onDone();
        }}
      >
        {children}
      </button>
    </span>
  );
}
