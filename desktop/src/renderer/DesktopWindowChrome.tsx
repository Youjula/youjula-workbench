import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { Copy, Minus, Square, X } from "lucide-react";
import { tr } from "../../../extensions/obsidian-youjula-workbench/src/shared/index.ts";

interface TauriWindowHandle {
  minimize(): Promise<void>;
  toggleMaximize(): Promise<void>;
  startDragging(): Promise<void>;
  close(): Promise<void>;
  isMaximized(): Promise<boolean>;
  onResized(cb: () => void): Promise<() => void>;
}

function currentWindow(): TauriWindowHandle | null {
  const g = window as unknown as {
    __TAURI__?: { window?: { getCurrentWindow?: () => TauriWindowHandle } };
  };
  return g.__TAURI__?.window?.getCurrentWindow?.() ?? null;
}

function estimateInitialMaximized(): boolean {
  if (typeof window === "undefined" || !window.screen) return false;
  return (
    window.outerWidth >= window.screen.availWidth - 8 &&
    window.outerHeight >= window.screen.availHeight - 8
  );
}

const HINT_KEY = "yj-dt-window-hint-v1";

/**
 * Adaptive borderless window chrome (Scheme C):
 * - Windowed (!maximized): renders a dedicated 30px canvas-tinted top drag strip
 *   with flush Minimize / Maximize / Close controls so dragging never collides with
 *   Win32's 5px HTTOP resize border or the React Flow canvas pane.
 * - Maximized: collapses the 30px strip to 0px for a pure full-bleed canvas, keeping
 *   an invisible 6px top-edge trigger that slides down window controls on hover.
 */
export function DesktopWindowChrome() {
  const [win] = useState(currentWindow);
  const [maximized, setMaximized] = useState(estimateInitialMaximized);
  const [revealed, setRevealed] = useState(false);
  const [hint, setHint] = useState(false);
  const hideTimerRef = useRef(0);
  const lastDownRef = useRef({ time: 0, screenX: 0, screenY: 0 });

  useEffect(() => {
    if (!win) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    const sync = () => {
      void win
        .isMaximized()
        .then((v) => {
          if (!disposed) {
            setMaximized(v);
            if (!v) setRevealed(false);
          }
        })
        .catch(() => {});
    };
    sync();
    window.addEventListener("resize", sync);
    void win
      .onResized(sync)
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      window.removeEventListener("resize", sync);
      unlisten?.();
    };
  }, [win]);

  useEffect(() => {
    if (!win || !maximized) return;
    try {
      if (window.localStorage.getItem(HINT_KEY)) return;
      window.localStorage.setItem(HINT_KEY, "1");
    } catch {
      return;
    }
    setHint(true);
    const t = window.setTimeout(() => setHint(false), 4200);
    return () => window.clearTimeout(t);
  }, [win, maximized]);

  useEffect(() => () => window.clearTimeout(hideTimerRef.current), []);

  useEffect(() => {
    if (!win) return;
    document.body.dataset.windowState = maximized ? "maximized" : "windowed";
    return () => {
      delete document.body.dataset.windowState;
    };
  }, [win, maximized]);

  const hoverCtrlsOpen = Boolean(win) && maximized && (revealed || hint);
  useEffect(() => {
    if (hoverCtrlsOpen) {
      document.body.dataset.windowCtrls = "open";
    } else {
      delete document.body.dataset.windowCtrls;
    }
    return () => {
      delete document.body.dataset.windowCtrls;
    };
  }, [hoverCtrlsOpen]);

  if (!win) return null;

  const handleDragMouseDown = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement | null)?.closest("button")) return;
    e.preventDefault();
    const now = performance.now();
    const prev = lastDownRef.current;
    const isDouble =
      e.detail >= 2 ||
      (now - prev.time <= 380 &&
        Math.hypot(e.screenX - prev.screenX, e.screenY - prev.screenY) <= 8);
    if (isDouble) {
      lastDownRef.current = { time: 0, screenX: 0, screenY: 0 };
      void win.toggleMaximize();
      return;
    }
    lastDownRef.current = { time: now, screenX: e.screenX, screenY: e.screenY };
    void win.startDragging();
  };

  if (!maximized) {
    return (
      <div
        className="yj-dt-window-strip"
        data-testid="dt-window-strip"
        onMouseDown={handleDragMouseDown}
      >
        <div className="yj-dt-window-strip-btns" data-testid="dt-window-ctrls">
          <button
            type="button"
            className="yj-dt-window-btn"
            onClick={() => void win.minimize()}
            title={tr("最小化", "Minimize")}
            aria-label={tr("最小化", "Minimize")}
          >
            <Minus size={15} strokeWidth={1.6} />
          </button>
          <button
            type="button"
            className="yj-dt-window-btn"
            onClick={() => void win.toggleMaximize()}
            title={tr("最大化", "Maximize")}
            aria-label={tr("最大化", "Maximize")}
          >
            <Square size={12} strokeWidth={1.6} />
          </button>
          <button
            type="button"
            className="yj-dt-window-btn is-close"
            onClick={() => void win.close()}
            title={tr("关闭", "Close")}
            aria-label={tr("关闭", "Close")}
          >
            <X size={16} strokeWidth={1.6} />
          </button>
        </div>
      </div>
    );
  }

  const show = () => {
    window.clearTimeout(hideTimerRef.current);
    setRevealed(true);
  };
  const scheduleHide = () => {
    window.clearTimeout(hideTimerRef.current);
    hideTimerRef.current = window.setTimeout(() => setRevealed(false), 650);
  };

  return (
    <>
      <div
        className="yj-dt-window-edge"
        data-testid="dt-window-edge"
        aria-hidden="true"
        onMouseDown={handleDragMouseDown}
        onMouseEnter={show}
        onMouseLeave={scheduleHide}
      />
      <div
        className={`yj-dt-window-ctrls${revealed || hint ? " is-revealed" : ""}`}
        data-testid="dt-window-ctrls"
        onMouseEnter={show}
        onMouseLeave={scheduleHide}
      >
        {hint ? (
          <span className="yj-dt-window-hint">
            {tr("鼠标移到窗口顶边即可呼出", "Move to the top edge to show these")}
          </span>
        ) : null}
        <button
          type="button"
          className="yj-dt-window-btn"
          onClick={() => void win.minimize()}
          title={tr("最小化", "Minimize")}
          aria-label={tr("最小化", "Minimize")}
        >
          <Minus size={15} strokeWidth={1.6} />
        </button>
        <button
          type="button"
          className="yj-dt-window-btn"
          onClick={() => void win.toggleMaximize()}
          title={tr("还原", "Restore")}
          aria-label={tr("还原", "Restore")}
        >
          <Copy size={12} strokeWidth={1.6} />
        </button>
        <button
          type="button"
          className="yj-dt-window-btn is-close"
          onClick={() => void win.close()}
          title={tr("关闭", "Close")}
          aria-label={tr("关闭", "Close")}
        >
          <X size={16} strokeWidth={1.6} />
        </button>
      </div>
    </>
  );
}
