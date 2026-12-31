import { uiText } from "../../shared/index.ts";
import type { PointerEvent as ReactPointerEvent } from "react";
import { PanelLeftClose, PanelLeftOpen, Plus } from "lucide-react";
import type {
  ActiveDragSession,
  PaletteToolId,
  PopoverKind,
} from "./canvas-types.ts";
import { LibraryPopover } from "./LibraryPopover.tsx";
import { PALETTE_TOOL_BY_ID } from "./palette-catalog.ts";

export function CanvasPaletteDock({
  paletteHidden,
  setPaletteHidden,
  pinnedTools,
  onUpdatePinnedTools,
  openPopover,
  togglePopover,
  closePopover,
  beginDragSession,
  runCreateTool,
  pushToast,
  atMaxSubBoardDepth = false,
}: {
  paletteHidden: boolean;
  setPaletteHidden: (hidden: boolean) => void;
  pinnedTools: PaletteToolId[];
  onUpdatePinnedTools: (next: PaletteToolId[], customized: boolean) => void;
  openPopover: PopoverKind;
  togglePopover: (kind: Exclude<PopoverKind, null>) => void;
  closePopover: () => void;
  beginDragSession: (
    e: ReactPointerEvent<HTMLElement>,
    session: Omit<ActiveDragSession, "startX" | "startY" | "active">,
  ) => void;
  runCreateTool: (kind: PaletteToolId) => void;
  pushToast: (message: string) => void;
  atMaxSubBoardDepth?: boolean;
}) {
  if (paletteHidden) {
    return (
      <div className="yj-spine-unfold nodrag nopan">
        <div className="yj-tip-wrap">
          <button
            type="button"
            className="yj-a3-palette-reveal yj-glass"
            aria-label={uiText("展开工具盘")}
            title={uiText("展开工具盘 (快捷键 [ )")}
            onClick={() => setPaletteHidden(false)}
          >
            <PanelLeftOpen size={18} strokeWidth={1.75} />
            <span className="yj-a3-tool-label">{uiText("展开")}</span>
          </button>
          <span className="yj-spine-tip">{uiText("展开工具栏 [")}</span>
        </div>
      </div>
    );
  }

  return (
    <div className="yj-spine-wrap nodrag nopan">
      <div className="yj-spine-collapse-bridge">
        <div className="yj-tip-wrap">
          <button
            type="button"
            className="yj-a3-palette-hide yj-glass"
            aria-label={uiText("隐藏工具盘")}
            title={uiText("隐藏工具盘 (快捷键 [ )")}
            onClick={() => {
              if (openPopover === "library") closePopover();
              setPaletteHidden(true);
            }}
          >
            <PanelLeftClose size={15} strokeWidth={1.75} />
          </button>
          <span className="yj-spine-tip">{uiText("收起工具栏 [")}</span>
        </div>
      </div>

      <div
        className="yj-a3-palette yj-glass-palette"
        role="toolbar"
        aria-label={uiText("组件工具盘")}
      >
        {pinnedTools.map((toolId) => {
          const item = PALETTE_TOOL_BY_ID.get(toolId);
          if (!item || !item.available3A) return null;
          const { label, fullLabel, title, Icon } = item;
          const isSubBoardBlocked = toolId === "subboard" && atMaxSubBoardDepth;
          return (
            <div key={toolId} className="yj-tip-wrap">
              <button
                type="button"
                className="yj-a3-tool"
                disabled={isSubBoardBlocked}
                aria-label={label}
                title={
                  isSubBoardBlocked
                    ? uiText("已达最大嵌套层级（4 层）")
                    : uiText("{}（点击或拖到画布）", title)
                }
                draggable={false}
                onDragStart={(e) => e.preventDefault()}
                onPointerDown={(e) => {
                  if (isSubBoardBlocked) return;
                  beginDragSession(e, {
                    source: "palette",
                    paletteKind: toolId,
                    title,
                    excerpt: uiText("拖到画布任意位置创建"),
                    barKind: toolId === "link" ? "link" : "note",
                  });
                }}
              >
                <Icon size={20} strokeWidth={1.75} />
                <span className="yj-a3-tool-label">{label}</span>
              </button>
              <span className="yj-spine-tip">
                {isSubBoardBlocked ? uiText("已达最大嵌套层级（4 层）") : fullLabel}
              </span>
            </div>
          );
        })}

        <span className="yj-spine-div" />

        <div className="yj-tip-wrap">
          <button
            type="button"
            className={`yj-a3-tool yj-a3-lib-btn ${openPopover === "library" ? "open" : ""}`}
            data-yj-trigger="library"
            aria-label={uiText("组件库")}
            aria-expanded={openPopover === "library"}
            onClick={() => togglePopover("library")}
          >
            <Plus size={20} strokeWidth={1.9} />
            <span className="yj-a3-tool-label">{uiText("组件库")}</span>
          </button>
          <span className="yj-spine-tip">{uiText("组件库")}</span>
        </div>
      </div>

      {openPopover === "library" && (
        <LibraryPopover
          pinnedTools={pinnedTools}
          onUpdatePinnedTools={onUpdatePinnedTools}
          runCreateTool={runCreateTool}
          onPlannedClick={(name, desc) => {
            closePopover();
            pushToast(uiText("{}（{}）· 后续阶段接入", name, desc));
          }}
          pushToast={pushToast}
          atMaxSubBoardDepth={atMaxSubBoardDepth}
        />
      )}
    </div>
  );
}
