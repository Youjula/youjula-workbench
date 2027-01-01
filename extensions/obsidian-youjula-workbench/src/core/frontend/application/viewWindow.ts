/** A popout owns its DOM, frame queue, and timer IDs even after focus moves. */
export function viewWindow(anchor?: Node | null) {
  return anchor?.ownerDocument?.defaultView ?? window;
}

/** Capture the scheduling window so cleanup also works after a ref is detached. */
export function viewTimeout(anchor: Node | null, run: () => void, delay: number) {
  const view = viewWindow(anchor);
  const id = view.setTimeout(run, delay);
  return () => view.clearTimeout(id);
}

export function viewFrame(anchor: Node | null, run: () => void) {
  const view = viewWindow(anchor);
  const id = view.requestAnimationFrame(run);
  return () => view.cancelAnimationFrame(id);
}

export function isElementTarget(target: EventTarget | null): target is Element {
  return !!target && "closest" in target && typeof target.closest === "function";
}
