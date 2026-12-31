import { uiText } from "../../shared/index.ts";
import { memo, useSyncExternalStore, type RefObject } from "react";
import {
  Eye,
  EyeOff,
  Map as MapIcon,
  Minus,
  Plus,
  Redo2,
  Scan,
  Undo2,
} from "lucide-react";
import { useWorkspace, type CanvasHandle } from "../../core/index.ts";
import type { CanvasViewportWorkspace } from "./canvas-types.ts";
import type { ViewOptionsState } from "./CanvasPopovers.tsx";

type ViewportAwareWorkspace = ReturnType<typeof useWorkspace> &
  CanvasViewportWorkspace;

const ZoomPercentReadout = memo(function ZoomPercentReadout() {
  const w = useWorkspace() as ViewportAwareWorkspace;
  const subscribe = w.subscribeViewport ?? w.subscribe;
  const getSnapshot = w.viewportVersion ?? w.version;
  useSyncExternalStore(subscribe, getSnapshot);
  return <>{Math.round(w.view.zoom * 100)}%</>;
});

export function CanvasNavDock({
  controlsRef,
  options,
  setOptions,
  minimap,
  setMinimap,
}: {
  controlsRef: RefObject<CanvasHandle | null>;
  options: ViewOptionsState;
  setOptions: (next: ViewOptionsState) => void;
  minimap: boolean;
  setMinimap: (next: boolean | ((prev: boolean) => boolean)) => void;
}) {
  const w = useWorkspace() as ViewportAwareWorkspace;

  const applyViewportPatch = (patch: {
    x?: number;
    y?: number;
    zoom?: number;
  }) => {
    if (w.setViewportImperative) w.setViewportImperative(patch);
    else w.previewView(patch);
    void w.saveView();
  };

  return (
    <div
      className="yj-a3-nav yj-glass nodrag nopan"
      aria-label={uiText("画布导航与缩放")}
    >
      <button
        type="button"
        className="yj-nav-icon"
        aria-label={uiText("撤销")}
        title={uiText("撤销 (Ctrl+Z)")}
        disabled={!w.writable || !w.history.length || w.busy}
        onClick={() => void w.undo()}
      >
        <Undo2 size={14} />
      </button>
      <button
        type="button"
        className="yj-nav-icon"
        aria-label={uiText("重做")}
        title={uiText("重做 (Ctrl+Y)")}
        disabled={!w.writable || !w.redoIds.length || w.busy}
        onClick={() => void w.undo(true)}
      >
        <Redo2 size={14} />
      </button>

      <span className="yj-island-div" />

      <button
        type="button"
        className="yj-nav-icon"
        aria-label={uiText("缩小")}
        title={uiText("缩小")}
        onClick={() =>
          applyViewportPatch({
            zoom: Math.max(0.2, Math.round((w.view.zoom - 0.15) * 100) / 100),
          })
        }
      >
        <Minus size={14} />
      </button>
      <button
        type="button"
        className="yj-nav-zoom mono"
        aria-label={uiText("重置缩放 100%")}
        title={uiText("点击回到原点 100%")}
        onClick={() => applyViewportPatch({ x: 0, y: 0, zoom: 1 })}
      >
        <ZoomPercentReadout />
      </button>
      <button
        type="button"
        className="yj-nav-icon"
        aria-label={uiText("放大")}
        title={uiText("放大")}
        onClick={() =>
          applyViewportPatch({
            zoom: Math.min(2, Math.round((w.view.zoom + 0.15) * 100) / 100),
          })
        }
      >
        <Plus size={14} />
      </button>

      <span className="yj-island-div" />

      <button
        type="button"
        className="yj-nav-icon"
        aria-label={uiText("适配全部")}
        title={uiText("适配全部卡片")}
        onClick={() => controlsRef.current?.fitAll()}
      >
        <Scan size={14} />
      </button>
      <button
        type="button"
        className={`yj-nav-icon ${options.edges ? "active" : ""}`}
        aria-label={uiText("连线开关")}
        aria-pressed={options.edges}
        title={options.edges ? uiText("隐藏连线") : uiText("显示连线")}
        onClick={() => setOptions({ ...options, edges: !options.edges })}
      >
        {options.edges ? <Eye size={14} /> : <EyeOff size={14} />}
      </button>
      <button
        type="button"
        className={`yj-nav-icon ${minimap ? "active" : ""}`}
        aria-label={uiText("小地图开关")}
        aria-pressed={minimap}
        title={minimap ? uiText("隐藏小地图") : uiText("显示小地图")}
        onClick={() => setMinimap((v) => !v)}
      >
        <MapIcon size={14} />
      </button>
    </div>
  );
}
