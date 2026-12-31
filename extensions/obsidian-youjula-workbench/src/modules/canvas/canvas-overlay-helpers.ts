import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { isViewportHost, type useWorkspace } from "../../core/index.ts";
import { hostViewportHeight, hostViewportWidth } from "../../shared/index.ts";
import { computeCoexistentFloatPanel } from "./canvas-paste.ts";

export type FloatOverlayFocus = "console" | "unsorted";

type WorkbenchWorkspace = ReturnType<typeof useWorkspace>;

/**
 * Coordinates R4.2 coexistence between persistent `待整理` and floating Console:
 * smart left shift on tray-open / console-expand / switch-to-float (preserving
 * subsequent manual header drags) and click-based z-index focus swapping.
 */
export function useFloatOverlayCoexistence(
  w: WorkbenchWorkspace,
  unsortedOpen: boolean,
  mainRef?: RefObject<HTMLElement | null>,
) {
  const [focusedOverlay, setFocusedOverlay] =
    useState<FloatOverlayFocus>("console");

  const focusConsole = useCallback(() => setFocusedOverlay("console"), []);
  const focusUnsorted = useCallback(() => setFocusedOverlay("unsorted"), []);

  const prevUnsortedRef = useRef(unsortedOpen);
  const prevCollapsedRef = useRef(w.panel.collapsed);
  const prevModeRef = useRef(w.panel.mode);

  useEffect(() => {
    const wasUnsorted = prevUnsortedRef.current;
    const wasCollapsed = prevCollapsedRef.current;
    const prevMode = prevModeRef.current;
    prevUnsortedRef.current = unsortedOpen;
    prevCollapsedRef.current = w.panel.collapsed;
    prevModeRef.current = w.panel.mode;

    const openedTray = !wasUnsorted && unsortedOpen;
    const expandedConsole = wasCollapsed && !w.panel.collapsed;
    const switchedToFloat = prevMode !== "float" && w.panel.mode === "float";

    if (expandedConsole) setFocusedOverlay("console");
    if (openedTray) setFocusedOverlay("unsorted");

    if (openedTray || expandedConsole || switchedToFloat) {
      const anchor =
        mainRef?.current ?? (isViewportHost(w) ? w.getHostRoot?.() ?? null : null);
      const vw = Math.max(420, hostViewportWidth(anchor));
      const shifted = computeCoexistentFloatPanel(w.panel, unsortedOpen, vw);
      if (shifted) {
        void w.setPanel(shifted);
      }
    }
  }, [w, unsortedOpen, w.panel, mainRef]);

  const expandConsoleFromIsland = useCallback(
    (defaultDock: "float" | "left" | "right") => {
      const anchor =
        mainRef?.current ?? (isViewportHost(w) ? w.getHostRoot?.() ?? null : null);
      const vw = Math.max(420, hostViewportWidth(anchor));
      const vh = Math.max(560, hostViewportHeight(anchor));
      const mode = w.view.revision === 0 ? defaultDock : w.panel.mode;
      const basePanel = {
        ...w.panel,
        mode,
        w: Math.min(Math.max(418, w.panel.w), vw),
        h: Math.min(Math.max(640, w.panel.h), vh - 40),
        collapsed: false,
      };
      const nextPanel =
        computeCoexistentFloatPanel(basePanel, unsortedOpen, vw) ?? basePanel;
      setFocusedOverlay("console");
      void w.setPanel(nextPanel);
    },
    [w, unsortedOpen, mainRef],
  );

  return { focusedOverlay, focusConsole, focusUnsorted, expandConsoleFromIsland };
}
