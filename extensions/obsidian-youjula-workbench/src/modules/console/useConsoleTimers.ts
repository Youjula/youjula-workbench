import { useCallback, useEffect, useRef, type RefObject } from "react";

type Anchor = RefObject<HTMLElement | null>;

// Timer IDs are local to a window. Retain the owner in the cancellation closure
// even when React has already detached the node or a pane has moved.
export function useConsoleTimeout(anchor: Anchor) {
  const pending = useRef<(() => void) | null>(null);
  const cancel = useCallback(() => {
    pending.current?.();
    pending.current = null;
  }, []);
  useEffect(() => cancel, [cancel]);

  const schedule = useCallback((run: () => void, ms: number) => {
    cancel();
    const view = anchor.current?.ownerDocument.defaultView;
    if (!view) return;
    const id = view.setTimeout(() => {
      pending.current = null;
      run();
    }, ms);
    pending.current = () => view.clearTimeout(id);
  }, [anchor, cancel]);
  return { schedule, cancel };
}

// Coalesce per-frame work. Callers read the latest scroll position or reply
// from their refs rather than retaining an old chunk for each notification.
export function useConsoleFrame(anchor: Anchor) {
  const pending = useRef<(() => void) | null>(null);
  const cancel = useCallback(() => {
    pending.current?.();
    pending.current = null;
  }, []);
  useEffect(() => cancel, [cancel]);

  const schedule = useCallback((run: () => void) => {
    if (pending.current) return;
    const view = anchor.current?.ownerDocument.defaultView;
    if (!view) return;
    const id = view.requestAnimationFrame(() => {
      pending.current = null;
      run();
    });
    pending.current = () => view.cancelAnimationFrame(id);
  }, [anchor]);
  return { schedule, cancel };
}
