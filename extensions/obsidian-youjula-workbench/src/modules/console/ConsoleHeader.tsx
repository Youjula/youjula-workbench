import { useEffect, useRef, useState, type RefObject } from "react";
import {
  Box,
  Eye,
  EyeOff,
  FolderOpen,
  LayoutTemplate,
  MessageSquare,
  Minimize2,
  PanelLeft,
  PanelRight,
  Settings,
} from "lucide-react";
import { consoleTabs, type Panel } from "../../core/index.ts";
import { tr, hostPortalRoot } from "../../shared/index.ts";
import { clampPanel } from "./console-panel-utils.ts";

function getTabIcon(id: string) {
  if (id === "chat") return MessageSquare;
  if (id === "assets") return Box;
  if (id === "system") return Settings;
  return FolderOpen;
}

export function ConsoleHeader({
  panel,
  panelRef,
  tab,
  onSelectTab,
  onChangePanel,
  onCommitPanel,
  onSetGhostJustEnabled,
}: {
  panel: Panel;
  panelRef: RefObject<HTMLElement | null>;
  tab: string;
  onSelectTab: (id: string) => void;
  onChangePanel: (patch: Partial<Panel>) => void;
  onCommitPanel: (next: Panel) => void;
  onSetGhostJustEnabled: (next: boolean) => void;
}) {
  const [dragging, setDragging] = useState(false);
  const dragCleanup = useRef<(() => void) | null>(null);
  useEffect(() => () => dragCleanup.current?.(), []);

  return (
    <header
      className={`yj-cmd-header${dragging ? " dragging" : ""}`}
      onPointerDown={(e) => {
        const view = e.currentTarget.ownerDocument.defaultView;
        if (
          !view ||
          panel.mode !== "float" ||
          e.button !== 0 ||
          !e.isPrimary ||
          (e.target instanceof view.Element && e.target.closest("button")) ||
          dragCleanup.current
        ) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        const header = e.currentTarget;
        const { pointerId, clientX, clientY } = e;
        header.setPointerCapture(pointerId);
        setDragging(true);
        let latestPanel = panel;
        const move = (event: PointerEvent) => {
          if (event.pointerId !== pointerId) return;
          event.preventDefault();
          event.stopPropagation();
          latestPanel = clampPanel({
            ...panel,
            x: panel.x + event.clientX - clientX,
            y: panel.y + event.clientY - clientY,
          }, panelRef.current ?? header);
          if (panelRef.current) {
            panelRef.current.style.left = `${latestPanel.x}px`;
            panelRef.current.style.top = `${latestPanel.y}px`;
          }
        };
        const finish = () => {
          header.removeEventListener("pointermove", move);
          header.removeEventListener("pointerup", end);
          header.removeEventListener("pointercancel", end);
          header.removeEventListener("lostpointercapture", end);
          view.removeEventListener("blur", finish);
          dragCleanup.current = null;
          if (header.hasPointerCapture(pointerId)) {
            header.releasePointerCapture(pointerId);
          }
          setDragging(false);
          onCommitPanel(latestPanel);
        };
        const end = (event: PointerEvent) => {
          if (event.pointerId === pointerId) finish();
        };
        dragCleanup.current = finish;
        header.addEventListener("pointermove", move);
        header.addEventListener("pointerup", end);
        header.addEventListener("pointercancel", end);
        header.addEventListener("lostpointercapture", end);
        view.addEventListener("blur", finish);
      }}
    >
      <div className="yj-cmd-tabs" role="tablist" aria-label={tr("控制台功能切换", "Console tabs")}>
        {consoleTabs.map((t) => {
          const Icon = getTabIcon(t.id);
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-label={t.label}
              aria-selected={active}
              className={`yj-cmd-tab ${active ? "active" : ""}`}
              title={t.label}
              onClick={() => onSelectTab(t.id)}
            >
              <Icon size={14} strokeWidth={1.75} />
              <span className="yj-cmd-tab-label">{t.label}</span>
            </button>
          );
        })}
      </div>

      <div className="yj-win-cluster">
        <button
          type="button"
          className={`yj-win-btn ${panel.ghost ? "active" : ""}`}
          title={panel.ghost ? tr("关闭半透观察模式", "Turn off translucent mode") : tr("半透观察模式（透视下方画布）", "Make the console translucent to see the canvas")}
          aria-label="Ghost"
          onClick={(ev) => {
            ev.currentTarget.blur();
            const nextGhost = !panel.ghost;
            onSetGhostJustEnabled(nextGhost);
            onChangePanel({ ghost: nextGhost });
          }}
        >
          {panel.ghost ? (
            <EyeOff size={14} strokeWidth={1.75} />
          ) : (
            <Eye size={14} strokeWidth={1.75} />
          )}
        </button>
        <span className="yj-win-sep" aria-hidden="true" />
        <button
          type="button"
          className={`yj-win-btn ${panel.mode === "left" ? "active" : ""}`}
          title={tr("停靠左侧", "Dock left")}
          aria-label="Dock Left"
          onClick={() => onChangePanel({ mode: "left" })}
        >
          <PanelLeft size={14} strokeWidth={1.75} />
        </button>
        <button
          type="button"
          className={`yj-win-btn ${panel.mode === "float" ? "active" : ""}`}
          title={tr("自由悬浮", "Float")}
          aria-label="Float"
          onClick={() => onChangePanel({ mode: "float" })}
        >
          <LayoutTemplate size={14} strokeWidth={1.75} />
        </button>
        <button
          type="button"
          className={`yj-win-btn ${panel.mode === "right" ? "active" : ""}`}
          title={tr("停靠右侧", "Dock right")}
          aria-label="Dock Right"
          onClick={() => onChangePanel({ mode: "right" })}
        >
          <PanelRight size={14} strokeWidth={1.75} />
        </button>
        <span className="yj-win-sep" aria-hidden="true" />
        <button
          type="button"
          className="yj-win-btn"
          title={tr("收起到顶部 AI 按钮", "Collapse to AI button")}
          aria-label="Minimize"
          onClick={(e) => {
            const anchor = panelRef.current ?? e.currentTarget;
            onChangePanel({ collapsed: true });
            hostPortalRoot(anchor)
              .querySelector<HTMLElement>(".canvas")
              ?.focus({ preventScroll: true });
          }}
        >
          <Minimize2 size={14} strokeWidth={1.75} />
        </button>
      </div>
    </header>
  );
}
