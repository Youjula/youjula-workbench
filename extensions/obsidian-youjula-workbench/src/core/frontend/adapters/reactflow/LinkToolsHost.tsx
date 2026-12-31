import {
  hostClientBottom,
  hostClientLeft,
  hostClientRight,
  hostClientTop,
  hostPortalRoot,
  subscribeHostResize,
} from "../../../../shared/index.ts";
import { isViewportHost } from "../../application/viewportHost";
import { useLayoutEffect, useRef } from "react";
// yj-patch: NodeControls:handleOnly
import { useWorkspaceHandle } from "../../application/context";
import { NodeToolbar, Position } from "@xyflow/react";
import type { ToolsHostProps } from "../../features/LinkCard";

export function LinkToolsHost({
  children,
  visible,
  cardId,
  onCloseIntent,
}: ToolsHostProps) {
  const element = useRef<HTMLDivElement>(null);
  const offsetRef = useRef<{ dx: number; dy: number }>({ dx: 0, dy: 0 });
  const w = useWorkspaceHandle();
  useLayoutEffect(() => {
    const el = element.current;
    if (!visible || !el) return;
    if (!el.style.transform) {
      offsetRef.current = { dx: 0, dy: 0 };
    }
    // yj-patch: NodeControls:clampAndOffscreen
    // yj-patch: NodeControls:innerWidth
    // yj-patch: NodeControls:innerHeight
    // yj-patch: NodeControls:rafClampNoReflow
    const clampLinkTools = () => {
      const portalRoot = hostPortalRoot(el);
      const canvasEl = portalRoot.querySelector<HTMLElement>(".canvas") ?? portalRoot;
      const canvasRect = canvasEl.getBoundingClientRect();
      const vLeft = canvasRect.width > 0 ? canvasRect.left : hostClientLeft(el);
      const vTop = canvasRect.height > 0 ? canvasRect.top : hostClientTop(el);
      const vRight = canvasRect.width > 0 ? canvasRect.right : hostClientRight(el);
      const vBottom = canvasRect.height > 0 ? canvasRect.bottom : hostClientBottom(el);
      const anchor = cardId
        ? portalRoot
            .querySelector<HTMLElement>(`[data-node="${CSS.escape(cardId)}"]`)
            ?.getBoundingClientRect()
        : undefined;
      const editingInput = el.contains(document.activeElement);
      const inView = anchor
        ? Math.min(anchor.right, vRight) - Math.max(anchor.left, vLeft) >= 24 &&
          Math.min(anchor.bottom, vBottom) - Math.max(anchor.top, vTop) >= 24
        : true;
      if (anchor && !inView && !editingInput) {
        if (el.dataset.offscreen !== "true") {
          el.style.visibility = "hidden";
          el.style.pointerEvents = "none";
          el.dataset.offscreen = "true";
        }
        return;
      }
      const r = el.getBoundingClientRect();
      const baseLeft = r.left - offsetRef.current.dx;
      const baseTop = r.top - offsetRef.current.dy;
      let left = Math.max(vLeft + 8, Math.min(baseLeft, vRight - r.width - 8));
      let top = Math.max(vTop + 8, baseTop);
      if (anchor && top + r.height > vBottom - 8) {
        if (anchor.right + 12 + r.width <= vRight - 8) {
          left = anchor.right + 12;
          top = Math.max(vTop + 8, Math.min(anchor.top, vBottom - r.height - 8));
        } else if (anchor.left - 12 - r.width >= vLeft + 8) {
          left = anchor.left - 12 - r.width;
          top = Math.max(vTop + 8, Math.min(anchor.top, vBottom - r.height - 8));
        } else if (anchor.top - r.height - 56 >= vTop + 8) {
          top = anchor.top - r.height - 56;
        }
      }
      if (el.dataset.offscreen === "true" || el.style.visibility === "hidden") {
        el.style.visibility = "";
        el.style.pointerEvents = "";
        delete el.dataset.offscreen;
      }
      const dx = Math.round((left - baseLeft) * 100) / 100;
      const dy = Math.round((top - baseTop) * 100) / 100;
      if (
        Math.abs(dx - offsetRef.current.dx) > 0.25 ||
        Math.abs(dy - offsetRef.current.dy) > 0.25
      ) {
        offsetRef.current = { dx, dy };
        el.style.transform = `translate(${dx}px, ${dy}px)`;
      }
    };
    let rafId = 0;
    const scheduleClamp = () => {
      if (rafId) return;
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        clampLinkTools();
      });
    };
    clampLinkTools();
    const resize = new ResizeObserver(scheduleClamp);
    resize.observe(el);
    const position = new MutationObserver(scheduleClamp);
    if (el.parentElement)
      position.observe(el.parentElement, {
        attributes: true,
        attributeFilter: ["style"],
      });
    const unsubHostResize = subscribeHostResize(scheduleClamp);
    const unsubViewport = isViewportHost(w) ? w.subscribeViewport(scheduleClamp) : undefined;
    window.addEventListener("resize", scheduleClamp);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      offsetRef.current = { dx: 0, dy: 0 };
      resize.disconnect();
      position.disconnect();
      unsubHostResize();
      unsubViewport?.();
      window.removeEventListener("resize", scheduleClamp);
    };
  }, [visible, cardId, w]);
  return (
    <NodeToolbar position={Position.Bottom} offset={12} isVisible={visible}>
      <div
        ref={element}
        className="link-tools nodrag nopan nowheel"
        onKeyDown={(event) => {
          if (event.key === "Escape" && !event.nativeEvent.isComposing) {
            event.preventDefault();
            event.stopPropagation();
            void (async () => {
              if (onCloseIntent && !(await onCloseIntent())) return;
              w.selected = [];
              w.notify();
              // yj-patch: NodeControls:canvasFocus
              hostPortalRoot(event.currentTarget)
                .querySelector<HTMLElement>(".canvas")
                ?.focus();
            })();
          }
        }}
      >
        {children}
      </div>
    </NodeToolbar>
  );
}
