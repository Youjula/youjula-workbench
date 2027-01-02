import { viewWindow } from "../application/viewWindow";
// yj-patch: uiLanguage:NoteFormatToolbar
import { uiText } from "../../../shared/index.ts";
// yj-patch: features/NoteFormatToolbar.tsx:richToolbar
import { createPortal } from "react-dom";
import { useLayoutEffect, useRef, useState } from "react";
import type { Editor } from "@tiptap/react";
import {
  Bold,
  CheckSquare,
  Italic,
  Link2,
  List,
  ListOrdered,
  RemoveFormatting,
  Strikethrough,
  Type,
  Underline,
} from "lucide-react";
import {
  hostClientBottom,
  hostClientLeft,
  hostClientRight,
  hostClientTop,
  hostPortalRoot,
  subscribeHostResize,
} from "../../../shared/index.ts";
// yj-patch: NoteFormatToolbar:handleOnly
import { useWorkspaceHandle } from "../application/context";
import { isViewportHost } from "../application/viewportHost";
import { NoteLinkPopover, NoteStylePopover } from "./NoteFormatPopovers";

export interface NoteFormatToolbarProps {
  editor: Editor;
  cardId: string;
  mode: "canvas-portal" | "dialog-inline";
  popover: "style" | "link" | null;
  onSetPopover: (next: "style" | "link" | null) => void;
  onBlurGuard?: (relatedTarget: EventTarget | null) => void;
}

const POPOVER_WIDTH = 224;

export function NoteFormatToolbar({
  editor,
  cardId,
  mode,
  popover,
  onSetPopover,
  onBlurGuard,
}: NoteFormatToolbarProps) {
  const w = useWorkspaceHandle();
  const toolbarRef = useRef<HTMLDivElement>(null);
  const [coords, setCoords] = useState<{
    left: number;
    top: number;
    visible: boolean;
    popoverSide: "left" | "right";
  }>({ left: 0, top: 0, visible: mode === "dialog-inline", popoverSide: "right" });

  // yj-patch: NoteFormatToolbar:dialogPortalPopover
  const [dialogPopoverCoords, setDialogPopoverCoords] = useState<{
    left: number;
    top: number;
    side: "left" | "right";
    ready: boolean;
  }>({ left: 0, top: 0, side: "left", ready: false });

  useLayoutEffect(() => {
    if (mode !== "dialog-inline" || popover === null) {
      setDialogPopoverCoords((prev) => (prev.ready ? { ...prev, ready: false } : prev));
      return;
    }
    const tb = toolbarRef.current;
    if (!tb) return;

    const placePopover = () => {
      const portalRoot = hostPortalRoot(tb);
      const portalRect = portalRoot.getBoundingClientRect();
      const tbRect = tb.getBoundingClientRect();
      const dialogEl = tb.closest<HTMLElement>(".node-dialog");
      const dialogRect = dialogEl?.getBoundingClientRect();
      const safeLeft = Math.max(hostClientLeft(tb), portalRect.left) + 8;
      const safeRight = Math.min(hostClientRight(tb), portalRect.right) - 8;
      const safeTop = Math.max(hostClientTop(tb), portalRect.top) + 8;
      const safeBottom = Math.min(hostClientBottom(tb), portalRect.bottom) - 8;

      const leftCandidate = dialogRect
        ? dialogRect.left - POPOVER_WIDTH - 10
        : tbRect.left - POPOVER_WIDTH - 10;
      let screenLeft: number;
      let side: "left" | "right" = "left";
      if (leftCandidate >= safeLeft) {
        screenLeft = leftCandidate;
      } else if (tbRect.right + 10 + POPOVER_WIDTH <= safeRight) {
        side = "right";
        screenLeft = tbRect.right + 10;
      } else {
        screenLeft = Math.max(safeLeft, safeRight - POPOVER_WIDTH);
      }

      const estHeight = popover === "style" ? 316 : 128;
      const screenTop = Math.max(
        safeTop,
        Math.min(tbRect.top, safeBottom - estHeight),
      );
      const relLeft = Math.round(screenLeft - portalRect.left);
      const relTop = Math.round(screenTop - portalRect.top);
      setDialogPopoverCoords((prev) =>
        prev.ready && prev.left === relLeft && prev.top === relTop && prev.side === side
          ? prev
          : { left: relLeft, top: relTop, side, ready: true },
      );
    };

    placePopover();
    const view = viewWindow(tb);
    const ro = new view.ResizeObserver(placePopover);
    ro.observe(tb);
    const dialogEl = tb.closest<HTMLElement>(".node-dialog");
    if (dialogEl) ro.observe(dialogEl);
    const unsubHost = subscribeHostResize(placePopover);
    view.addEventListener("resize", placePopover);
    return () => {
      ro.disconnect();
      unsubHost();
      view.removeEventListener("resize", placePopover);
    };
  }, [mode, popover]);

  useLayoutEffect(() => {
    if (mode !== "canvas-portal") return;
    const tb = toolbarRef.current;
    if (!tb) return;

    const reposition = () => {
      const portalRoot = hostPortalRoot(tb);
      const portalRect = portalRoot.getBoundingClientRect();
      const canvasEl = portalRoot.querySelector<HTMLElement>(".canvas") ?? portalRoot;
      const canvasRect = canvasEl.getBoundingClientRect();
      const vLeft = canvasRect.width > 0 ? canvasRect.left : hostClientLeft(tb);
      const vTop = canvasRect.height > 0 ? canvasRect.top : hostClientTop(tb);
      const vRight = canvasRect.width > 0 ? canvasRect.right : hostClientRight(tb);
      const vBottom = canvasRect.height > 0 ? canvasRect.bottom : hostClientBottom(tb);

      const cardEl = portalRoot.querySelector<HTMLElement>(
        `[data-node="${CSS.escape(cardId)}"]`,
      );
      if (!cardEl) {
        setCoords((prev) => (prev.visible ? { ...prev, visible: false } : prev));
        return;
      }
      const cardRect = cardEl.getBoundingClientRect();
      const inView =
        Math.min(cardRect.right, vRight) - Math.max(cardRect.left, vLeft) >= 24 &&
        Math.min(cardRect.bottom, vBottom) - Math.max(cardRect.top, vTop) >= 24;
      if (!inView) {
        setCoords((prev) => (prev.visible ? { ...prev, visible: false } : prev));
        return;
      }

      const dockEl = portalRoot.querySelector<HTMLElement>(
        ".yj-a3-palette, .yj-a3-palette-reveal",
      );
      const dockRect = dockEl?.getBoundingClientRect();
      const dockVisible = Boolean(dockRect && dockRect.width > 0 && dockRect.height > 0);
      const safeLeft = Math.max(
        vLeft + 8,
        dockVisible && dockRect ? dockRect.right + 10 : vLeft + 8,
      );
      const safeRight = vRight - 8;

      const tbRect = tb.getBoundingClientRect();
      const tbW = Math.max(36, tbRect.width || 38);
      const tbH = Math.max(180, tbRect.height || 308);

      let side: "left" | "right" = "left";
      let screenLeft = cardRect.left - tbW - 10;
      if (screenLeft < safeLeft && cardRect.right + 10 + tbW <= safeRight) {
        side = "right";
        screenLeft = cardRect.right + 10;
      }
      screenLeft = Math.max(safeLeft, Math.min(screenLeft, safeRight - tbW));
      const screenTop = Math.max(
        vTop + 8,
        Math.min(cardRect.top + 8, vBottom - tbH - 8),
      );

      let popoverSide: "left" | "right" = side === "left" ? "left" : "right";
      if (popoverSide === "left" && screenLeft - POPOVER_WIDTH - 8 < safeLeft) {
        popoverSide = "right";
      } else if (
        popoverSide === "right" &&
        screenLeft + tbW + 8 + POPOVER_WIDTH > safeRight
      ) {
        popoverSide = "left";
      }

      const relLeft = Math.round(screenLeft - portalRect.left);
      const relTop = Math.round(screenTop - portalRect.top);
      setCoords((prev) =>
        prev.left === relLeft &&
        prev.top === relTop &&
        prev.visible === true &&
        prev.popoverSide === popoverSide
          ? prev
          : { left: relLeft, top: relTop, visible: true, popoverSide },
      );
    };

    reposition();
    const portalRoot = hostPortalRoot(tb);
    const cardTarget = portalRoot.querySelector<HTMLElement>(
      `[data-node="${CSS.escape(cardId)}"]`,
    );
    const canvasTarget = portalRoot.querySelector<HTMLElement>(".canvas");
    const view = viewWindow(tb);
    // yj-patch: NoteFormatToolbar:rafViewportCoalesce
    let pendingRaf: number | null = null;
    const scheduleReposition = () => {
      if (pendingRaf !== null) return;
      pendingRaf = view.requestAnimationFrame(() => {
        pendingRaf = null;
        reposition();
      });
    };
    const ro = new view.ResizeObserver(scheduleReposition);
    ro.observe(tb);
    if (cardTarget) ro.observe(cardTarget);
    if (canvasTarget) ro.observe(canvasTarget);
    const unsubHost = subscribeHostResize(scheduleReposition);
    const unsubVp = isViewportHost(w) ? w.subscribeViewport(scheduleReposition) : undefined;
    view.addEventListener("resize", scheduleReposition);
    return () => {
      if (pendingRaf !== null) view.cancelAnimationFrame(pendingRaf);
      ro.disconnect();
      unsubHost();
      unsubVp?.();
      view.removeEventListener("resize", scheduleReposition);
    };
  }, [mode, cardId, w]);

  const keepEditorFocus = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
  };

  const activePopoverSide =
    mode === "dialog-inline" ? dialogPopoverCoords.side : coords.popoverSide;

  const popoverNode =
    popover === "style" ? (
      <NoteStylePopover
        editor={editor}
        popoverSide={activePopoverSide}
        onKeepFocus={keepEditorFocus}
      />
    ) : popover === "link" ? (
      <NoteLinkPopover
        editor={editor}
        popoverSide={activePopoverSide}
        onKeepFocus={keepEditorFocus}
        onClose={() => onSetPopover(null)}
      />
    ) : null;

  const toolbarBody = (
    <div
      ref={toolbarRef}
      data-yj-note-toolbar={cardId}
      className={`yj-note-toolbar ${
        mode === "canvas-portal"
          ? "yj-note-toolbar--portal nodrag nopan nowheel"
          : "yj-note-toolbar--inline"
      }`}
      style={
        mode === "canvas-portal"
          ? {
              left: `${coords.left}px`,
              top: `${coords.top}px`,
              visibility: coords.visible ? "visible" : "hidden",
              pointerEvents: coords.visible ? "auto" : "none",
            }
          : undefined
      }
      onMouseDown={(e) => {
        const target = e.target as HTMLElement | null;
        if (target?.closest("input, textarea, select")) return;
        e.preventDefault();
        e.stopPropagation();
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !e.nativeEvent.isComposing && popover !== null) {
          e.preventDefault();
          e.stopPropagation();
          onSetPopover(null);
          editor.commands.focus();
        }
      }}
      onBlurCapture={(e) => onBlurGuard?.(e.relatedTarget)}
    >
      <button
        type="button"
        className={`yj-nt-btn ${popover === "style" ? "active" : ""}`}
        aria-label={uiText("文字样式与颜色")}
        title={uiText("样式、标题与颜色")}
        onMouseDown={keepEditorFocus}
        onClick={() => onSetPopover(popover === "style" ? null : "style")}
      >
        <Type size={14} strokeWidth={1.85} />
      </button>

      <span className="yj-nt-sep" aria-hidden="true" />

      <button
        type="button"
        className={`yj-nt-btn ${editor.isActive("bold") ? "active" : ""}`}
        aria-label={uiText("加粗")}
        title={uiText("加粗 (Ctrl+B)")}
        onMouseDown={keepEditorFocus}
        onClick={() => editor.chain().focus().toggleBold().run()}
      >
        <Bold size={14} strokeWidth={1.85} />
      </button>
      <button
        type="button"
        className={`yj-nt-btn ${editor.isActive("italic") ? "active" : ""}`}
        aria-label={uiText("斜体")}
        title={uiText("斜体 (Ctrl+I)")}
        onMouseDown={keepEditorFocus}
        onClick={() => editor.chain().focus().toggleItalic().run()}
      >
        <Italic size={14} strokeWidth={1.85} />
      </button>
      <button
        type="button"
        className={`yj-nt-btn ${editor.isActive("underline") ? "active" : ""}`}
        aria-label={uiText("下划线")}
        title={uiText("下划线 (Ctrl+U)")}
        onMouseDown={keepEditorFocus}
        onClick={() => editor.chain().focus().toggleUnderline().run()}
      >
        <Underline size={14} strokeWidth={1.85} />
      </button>
      <button
        type="button"
        className={`yj-nt-btn ${editor.isActive("strike") ? "active" : ""}`}
        aria-label={uiText("删除线")}
        title={uiText("删除线")}
        onMouseDown={keepEditorFocus}
        onClick={() => editor.chain().focus().toggleStrike().run()}
      >
        <Strikethrough size={14} strokeWidth={1.85} />
      </button>

      <span className="yj-nt-sep" aria-hidden="true" />

      <button
        type="button"
        className={`yj-nt-btn ${editor.isActive("bulletList") ? "active" : ""}`}
        aria-label={uiText("无序列表")}
        title={uiText("无序列表")}
        onMouseDown={keepEditorFocus}
        onClick={() => editor.chain().focus().toggleBulletList().run()}
      >
        <List size={14} strokeWidth={1.85} />
      </button>
      <button
        type="button"
        className={`yj-nt-btn ${editor.isActive("orderedList") ? "active" : ""}`}
        aria-label={uiText("有序列表")}
        title={uiText("有序列表")}
        onMouseDown={keepEditorFocus}
        onClick={() => editor.chain().focus().toggleOrderedList().run()}
      >
        <ListOrdered size={14} strokeWidth={1.85} />
      </button>
      <button
        type="button"
        className={`yj-nt-btn ${editor.isActive("taskList") ? "active" : ""}`}
        aria-label={uiText("任务清单")}
        title={uiText("任务清单")}
        onMouseDown={keepEditorFocus}
        onClick={() => editor.chain().focus().toggleTaskList().run()}
      >
        <CheckSquare size={14} strokeWidth={1.85} />
      </button>

      <span className="yj-nt-sep" aria-hidden="true" />

      <button
        type="button"
        className={`yj-nt-btn ${popover === "link" || editor.isActive("link") ? "active" : ""}`}
        aria-label={uiText("插入或编辑链接")}
        title={uiText("插入或编辑链接")}
        onMouseDown={keepEditorFocus}
        onClick={() => onSetPopover(popover === "link" ? null : "link")}
      >
        <Link2 size={14} strokeWidth={1.85} />
      </button>
      <button
        type="button"
        className="yj-nt-btn"
        aria-label={uiText("清除格式")}
        title={uiText("清除行内格式与颜色")}
        onMouseDown={keepEditorFocus}
        onClick={() => editor.chain().focus().unsetAllMarks().run()}
      >
        <RemoveFormatting size={14} strokeWidth={1.85} />
      </button>

      {mode === "canvas-portal" && popoverNode}
    </div>
  );

  if (mode === "dialog-inline") {
    return (
      <>
        {toolbarBody}
        {popoverNode &&
          dialogPopoverCoords.ready &&
          createPortal(
            <div
              data-yj-note-toolbar={cardId}
              className="yj-note-popover-portal nodrag nopan nowheel"
              style={{
                left: `${dialogPopoverCoords.left}px`,
                top: `${dialogPopoverCoords.top}px`,
              }}
              onMouseDown={(e) => {
                const target = e.target as HTMLElement | null;
                if (target?.closest("input, textarea, select")) return;
                e.preventDefault();
                e.stopPropagation();
              }}
              onKeyDown={(e) => {
                if (e.key === "Escape" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  e.stopPropagation();
                  onSetPopover(null);
                  editor.commands.focus();
                }
              }}
              onBlurCapture={(e) => onBlurGuard?.(e.relatedTarget)}
            >
              {popoverNode}
            </div>,
            hostPortalRoot(
              toolbarRef.current ??
                (isViewportHost(w) ? w.getHostRoot?.() : null),
            ),
          )}
      </>
    );
  }
  return createPortal(
    toolbarBody,
    hostPortalRoot(
      toolbarRef.current ?? (isViewportHost(w) ? w.getHostRoot?.() : null),
    ),
  );
}
