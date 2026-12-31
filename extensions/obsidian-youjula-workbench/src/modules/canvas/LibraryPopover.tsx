import { uiText } from "../../shared/index.ts";
import { useState } from "react";
import { DEFAULT_PINNED_PALETTE_TOOLS_6 } from "../../shared/index.ts";
import type { PaletteToolId } from "./canvas-types.ts";
import {
  VISIBLE_PALETTE_TOOL_CATALOG,
  type PaletteToolCatalogItem,
} from "./palette-catalog.ts";

export function LibraryPopover({
  pinnedTools,
  onUpdatePinnedTools,
  runCreateTool,
  onPlannedClick,
  pushToast,
  atMaxSubBoardDepth = false,
}: {
  pinnedTools: PaletteToolId[];
  onUpdatePinnedTools: (next: PaletteToolId[], customized: boolean) => void;
  runCreateTool: (kind: PaletteToolId) => void;
  onPlannedClick: (name: string, desc: string) => void;
  pushToast: (message: string) => void;
  atMaxSubBoardDepth?: boolean;
}) {
  const [editing, setEditing] = useState(false);

  const toggleToolPin = (id: PaletteToolId) => {
    if (pinnedTools.includes(id)) {
      if (pinnedTools.length <= 1) {
        pushToast(uiText("左侧栏至少保留 1 项常用积木"));
        return;
      }
      onUpdatePinnedTools(
        pinnedTools.filter((item) => item !== id),
        true,
      );
    } else {
      onUpdatePinnedTools([...pinnedTools, id], true);
    }
  };

  const renderToolRow = (item: PaletteToolCatalogItem) => {
    const isPinned = pinnedTools.includes(item.id);
    const { Icon } = item;

    if (editing) {
      return (
        <div
          key={item.id}
          className={`yj-lib-row is-editing ${item.available3A ? "" : "planned"}`}
        >
          <span className="yj-lib-row-main">
            <Icon size={15} strokeWidth={1.75} />
            <span className="yj-lib-row-label">{item.fullLabel}</span>
          </span>
          {item.available3A ? (
            <button
              type="button"
              role="switch"
              aria-label={uiText("左侧栏显示{}", item.fullLabel)}
              aria-checked={isPinned}
              className={`yj-lib-switch ${isPinned ? "on" : ""}`}
              onClick={() => toggleToolPin(item.id)}
            >
              <span />
            </button>
          ) : (
            <span className="yj-lib-row-sub">{item.sub}</span>
          )}
        </div>
      );
    }

    const depthBlocked = item.id === "subboard" && atMaxSubBoardDepth;
    return (
      <button
        key={item.id}
        type="button"
        disabled={depthBlocked}
        title={depthBlocked ? uiText("已达最大嵌套层级（4 层）") : undefined}
        className={`yj-lib-row ${item.available3A && !depthBlocked ? "" : "planned"}`}
        onClick={() => {
          if (item.available3A) {
            runCreateTool(item.id);
          } else {
            onPlannedClick(item.fullLabel, item.sub);
          }
        }}
      >
        <span className="yj-lib-row-main">
          <Icon size={15} strokeWidth={1.75} />
          <span className="yj-lib-row-label">{item.fullLabel}</span>
        </span>
        <span className="yj-lib-row-right">
          <span className="yj-lib-row-sub">
            {depthBlocked ? uiText("已达 4 层上限") : item.sub}
          </span>
          <span
            className={`yj-lib-dot ${isPinned ? "active" : ""}`}
            aria-hidden="true"
          />
        </span>
      </button>
    );
  };

  const commonItems = VISIBLE_PALETTE_TOOL_CATALOG.filter((i) => i.group === "common");
  const moreItems = VISIBLE_PALETTE_TOOL_CATALOG.filter((i) => i.group === "more");

  return (
    <div
      className="yj-library-pop yj-glass-menu nodrag nopan"
      data-yj-popover="library"
      role="dialog"
      aria-label={uiText("组件库")}
    >
      <div className="yj-lib-head">
        <span>{editing ? uiText("自定义左侧栏") : uiText("组件库")}</span>
        <div className="yj-lib-head-actions">
          {editing && (
            <button
              type="button"
              className="yj-lib-text-btn"
              onClick={() => {
                onUpdatePinnedTools([...DEFAULT_PINNED_PALETTE_TOOLS_6], false);
                pushToast(uiText("已恢复默认左侧工具栏"));
              }}
            >
              {uiText("恢复默认")}
            </button>
          )}
          <button
            type="button"
            className={`yj-lib-mode-btn ${editing ? "active" : ""}`}
            onClick={() => setEditing((v) => !v)}
          >
            {editing ? uiText("完成") : uiText("自定义")}
          </button>
        </div>
      </div>

      <p className="yj-lib-hint">
        {editing
          ? uiText("开关决定哪些积木固定在左侧栏")
          : uiText("点击即创建 · 紫点代表已固定在左侧栏")}
      </p>

      <div className="yj-lib-group-label">{uiText("常用积木")}</div>
      <div className="yj-lib-list">{commonItems.map(renderToolRow)}</div>

      <div className="yj-pop-sep" />

      <div className="yj-lib-group-label">{uiText("更多积木")}</div>
      <div className="yj-lib-list">{moreItems.map(renderToolRow)}</div>
    </div>
  );
}
