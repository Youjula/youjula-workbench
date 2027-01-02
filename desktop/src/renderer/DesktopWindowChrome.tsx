import { useEffect, useRef, useState } from "react";
import { Copy, Minus, Square, X } from "lucide-react";
import { tr } from "../../../extensions/obsidian-youjula-workbench/src/shared/index.ts";

interface TauriWindowHandle {
  minimize(): Promise<void>;
  toggleMaximize(): Promise<void>;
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

const HINT_KEY = "yj-dt-window-hint-v1";

/**
 * Borderless window chrome: an invisible top-edge strip (drag + double-click maximize)
 * that reveals minimize / maximize / close at the top-right only while hovered.
 */
export function DesktopWindowChrome() {
  const [win] = useState(currentWindow);
  const [maximized, setMaximized] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const [hint, setHint] = useState(false);
  const hideTimerRef = useRef(0);

  useEffect(() => {
    if (!win) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    const sync = () => {
      void win
        .isMaximized()
        .then((v) => {
          if (!disposed) setMaximized(v);
        })
        .catch(() => {});
    };
    sync();
    void win
      .onResized(sync)
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [win]);

  useEffect(() => {
    if (!win) return;
    try {
      if (window.localStorage.getItem(HINT_KEY)) return;
      window.localStorage.setItem(HINT_KEY, "1");
    } catch {
      return;
    }
    setHint(true);
    const t = window.setTimeout(() => setHint(false), 4200);
    return () => window.clearTimeout(t);
  }, [win]);

  useEffect(() => () => window.clearTimeout(hideTimerRef.current), []);

  const isOpen = Boolean(win) && (revealed || hint);
  useEffect(() => {
    if (isOpen) {
      document.body.dataset.windowCtrls = "open";
    } else {
      delete document.body.dataset.windowCtrls;
    }
    return () => {
      delete document.body.dataset.windowCtrls;
    };
  }, [isOpen]);

  if (!win) return null;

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
        data-tauri-drag-region
        aria-hidden="true"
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
          title={maximized ? tr("还原", "Restore") : tr("最大化", "Maximize")}
          aria-label={maximized ? tr("还原", "Restore") : tr("最大化", "Maximize")}
        >
          {maximized ? <Copy size={12} strokeWidth={1.6} /> : <Square size={12} strokeWidth={1.6} />}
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
