import { isElementTarget } from "../../application/viewWindow";
const OVERLAY_WHEEL_SELECTOR = [
  ".yj-cmd-console",
  ".yj-unsorted-tray",
  ".yj-inline-ai-popover",
  ".yj-ai-review-pill",
  ".yj-digest-inline",
  ".yj-sb-appearance-pop",
  ".yj-live-picker-list",
  ".context-menu",
  ".node-toolbar",
  '[role="dialog"]',
  '[role="menu"]',
  ".yj-note-toolbar--portal",
  ".yj-note-popover-portal",
  ".yj-combo-pop",
].join(",");

const EDITABLE_SCROLL_SELECTOR =
  'textarea, [contenteditable="true"], .yj-note-editor-wrap, .yj-live-editor, .yj-ck-seamless-textarea, .yj-ck-seamless-ta';

function isVerticallyScrollable(el: Element): boolean {
  if (el.scrollHeight <= el.clientHeight + 1) return false;
  const view = el.ownerDocument.defaultView;
  if (!view) return false;
  const style = view.getComputedStyle(el);
  const oy = style.overflowY;
  return oy === "auto" || oy === "scroll" || oy === "overlay";
}

function findScrollableInsideNode(
  target: Element,
  nodeEl: HTMLElement,
): Element | null {
  let cur: Element | null = target;
  while (cur && cur !== nodeEl) {
    if (isVerticallyScrollable(cur)) {
      return cur;
    }
    cur = cur.parentElement;
  }
  return null;
}

/**
 * Unified canvas wheel policy (matches Obsidian Canvas mental model):
 * - Ctrl/Meta + wheel (or trackpad pinch) always zooms the canvas.
 * - Floating chrome/overlays keep native scroll and never zoom the canvas.
 * - Unselected cards always let wheel zoom the canvas (no invisible scroll traps).
 * - Selected or actively editing cards consume wheel ONLY when their inner
 *   scroll container genuinely overflows; short cards still zoom the canvas.
 * - No boundary bubbling jump into canvas zoom when hitting top/bottom of a
 *   selected long card, avoiding sudden accidental zoom-out shocks.
 */
export function shouldCardConsumeCanvasWheel(event: WheelEvent): boolean {
  if (event.ctrlKey || event.metaKey) return false;
  const target = event.target;
  if (!isElementTarget(target)) return false;
  if (target.closest(OVERLAY_WHEEL_SELECTOR)) return false;

  const nodeEl = target.closest<HTMLElement>(".react-flow__node");
  if (!nodeEl) return false;

  const isSelected = nodeEl.classList.contains("selected");
  const isEditing = Boolean(target.closest(EDITABLE_SCROLL_SELECTOR));
  if (!isSelected && !isEditing) return false;

  return findScrollableInsideNode(target, nodeEl) !== null;
}

export function attachCanvasWheelPolicy(container: HTMLElement): () => void {
  const onWheelCapture = (event: WheelEvent) => {
    if (shouldCardConsumeCanvasWheel(event)) {
      event.stopPropagation();
    }
  };
  container.addEventListener("wheel", onWheelCapture, {
    capture: true,
    passive: true,
  });
  return () => {
    container.removeEventListener("wheel", onWheelCapture, {
      capture: true,
    });
  };
}
