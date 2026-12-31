import { uiText } from "../../shared/index.ts";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from "react";
import { isViewportHost, type useWorkspace } from "../../core/index.ts";
import { hostViewportWidth, subscribeHostResize } from "../../shared/index.ts";
import type { PopoverKind, ToastNotice } from "./canvas-types.ts";

type WorkbenchWorkspace = ReturnType<typeof useWorkspace>;

export function useWorkbenchShell({
  w,
  mainRef,
  canvasRegionRef,
  openPopover,
  setOpenPopover,
  trashOpen,
  setTrashOpen,
  setPaletteHidden,
  liveFrameOpen = false,
  onCloseLiveFrame,
  searchOpen = false,
  onCloseSearch,
  onRegisterEscapeHandler,
}: {
  w: WorkbenchWorkspace;
  mainRef: RefObject<HTMLElement | null>;
  canvasRegionRef: RefObject<HTMLDivElement | null>;
  openPopover: PopoverKind;
  setOpenPopover: Dispatch<SetStateAction<PopoverKind>>;
  trashOpen: boolean;
  setTrashOpen: Dispatch<SetStateAction<boolean>>;
  setPaletteHidden: Dispatch<SetStateAction<boolean>>;
  liveFrameOpen?: boolean;
  onCloseLiveFrame?: () => void;
  searchOpen?: boolean;
  onCloseSearch?: () => void;
  onRegisterEscapeHandler?: (fn: (() => boolean) | null) => void;
}) {
  // Warn before closing window with unsaved drafts.
  useEffect(() => {
    const before = (e: BeforeUnloadEvent) => {
      if (w.busy || w.hasDirty()) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", before);
    return () => window.removeEventListener("beforeunload", before);
  }, [w]);

  // Measure console dock geometry so canvas-region & minimap stay flush without overlap.
  const [geometry, setGeometry] = useState(() => {
    const anchor =
      mainRef.current ?? (isViewportHost(w) ? w.getHostRoot?.() ?? null : null);
    const vw = hostViewportWidth(anchor);
    return {
      viewport: vw,
      width: w.panel.collapsed ? 0 : Math.min(Math.max(300, w.panel.w), vw),
    };
  });

  useLayoutEffect(() => {
    if (w.panel.collapsed) {
      const vw = hostViewportWidth(
        mainRef.current ?? (isViewportHost(w) ? w.getHostRoot?.() ?? null : null),
      );
      setGeometry((prev) =>
        prev.width === 0 && prev.viewport === vw
          ? prev
          : { width: 0, viewport: vw },
      );
      return;
    }
    const panelEl =
      mainRef.current?.querySelector<HTMLElement>(":scope > .console");
    if (!panelEl) return;
    const measure = () => {
      const vw = hostViewportWidth(mainRef.current ?? panelEl);
      const pw = panelEl.getBoundingClientRect().width;
      setGeometry((prev) =>
        prev.width === pw && prev.viewport === vw
          ? prev
          : { width: pw, viewport: vw },
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(panelEl);
    const unsubHostResize = subscribeHostResize(measure);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      unsubHostResize();
      window.removeEventListener("resize", measure);
    };
  }, [mainRef, w.panel.mode, w.panel.collapsed, w.panel.w]);

  useLayoutEffect(() => {
    const region = canvasRegionRef.current;
    if (!region) return;
    const updateClasses = () => {
      const width = region.clientWidth;
      region.classList.toggle("yj-compact", width > 0 && width <= 780);
      region.classList.toggle("yj-narrow", width > 0 && width <= 580);
    };
    updateClasses();
    const observer = new ResizeObserver(updateClasses);
    observer.observe(region);
    return () => observer.disconnect();
  }, [canvasRegionRef]);

  // Register Obsidian Scope Escape handler so closing drawers/selections never bounces activeLeaf.
  useEffect(() => {
    if (!onRegisterEscapeHandler) return;
    onRegisterEscapeHandler(() => {
      let dismissed = false;
      if (searchOpen) {
        onCloseSearch?.();
        return true;
      }
      if (openPopover) {
        setOpenPopover(null);
        dismissed = true;
      }
      if (liveFrameOpen) {
        onCloseLiveFrame?.();
        dismissed = true;
      }
      if (trashOpen) {
        setTrashOpen(false);
        dismissed = true;
      }
      return dismissed;
    });
    return () => onRegisterEscapeHandler(null);
  }, [
    onRegisterEscapeHandler,
    searchOpen,
    onCloseSearch,
    openPopover,
    liveFrameOpen,
    onCloseLiveFrame,
    trashOpen,
    setOpenPopover,
    setTrashOpen,
  ]);

  // Close popovers on outside pointerdown or Escape; `[` toggles bottom palette.
  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Element | null;
      if (!target) return;
      if (
        openPopover &&
        !target.closest("[data-yj-popover]") &&
        !target.closest("[data-yj-trigger]")
      ) {
        setOpenPopover(null);
      }
      if (
        liveFrameOpen &&
        !target.closest('[data-yj-popover="live-file"]') &&
        !target.closest(".yj-a3-palette") &&
        !target.closest(".yj-library-pop")
      ) {
        onCloseLiveFrame?.();
      }
      if (
        trashOpen &&
        !target.closest(".yj-trash-drawer") &&
        !target.closest(".yj-trash-pill") &&
        !target.closest(".react-flow__node") &&
        !target.closest(".yj-canvas-toast")
      ) {
        setTrashOpen(false);
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (openPopover) setOpenPopover(null);
        if (liveFrameOpen) onCloseLiveFrame?.();
        if (trashOpen) setTrashOpen(false);
        return;
      }
      if (
        e.altKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.shiftKey &&
        e.key === "ArrowUp" &&
        w.screen === "canvas" &&
        !e.isComposing
      ) {
        const target = e.target;
        if (
          target instanceof Element &&
          target.closest(
            'input,textarea,select,[contenteditable]:not([contenteditable="false"])',
          )
        ) {
          return;
        }
        if (document.querySelector(".modal-container, .prompt")) return;
        const cur = w.state.boards.find((b) => b.id === w.active);
        if (cur?.parentBoardId) {
          e.preventDefault();
          w.openBoard(cur.parentBoardId);
        }
        return;
      }
      if (e.key !== "[" || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.isComposing || w.screen !== "canvas") return;
      const target = e.target;
      if (
        target instanceof Element &&
        target.closest(
          'input,textarea,select,[contenteditable]:not([contenteditable="false"])',
        )
      ) {
        return;
      }
      if (document.querySelector(".modal-container, .prompt")) return;
      e.preventDefault();
      setPaletteHidden((prev) => {
        if (!prev && openPopover === "library") setOpenPopover(null);
        return !prev;
      });
    };

    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [
    openPopover,
    liveFrameOpen,
    onCloseLiveFrame,
    trashOpen,
    w.screen,
    setOpenPopover,
    setTrashOpen,
    setPaletteHidden,
  ]);

  const [toast, setToast] = useState<ToastNotice | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const pushToast = useCallback(
    (
      message: string,
      onUndo?: () => Promise<void>,
      undoLabel = uiText("撤销"),
    ) => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      setToast({ message, onUndo, undoLabel });
      toastTimerRef.current = window.setTimeout(() => {
        setToast(null);
      }, onUndo ? 4500 : 2400);
    },
    [],
  );

  const clearToast = useCallback(() => setToast(null), []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const consoleWidth = w.panel.collapsed ? 0 : geometry.width;
  const canvasOverlay = useMemo(
    () => ({
      right: (w.panel.mode === "right" ? consoleWidth : 0) + 16,
      bottom: 72,
    }),
    [w.panel.mode, consoleWidth],
  );

  return { consoleWidth, canvasOverlay, toast, clearToast, pushToast };
}
