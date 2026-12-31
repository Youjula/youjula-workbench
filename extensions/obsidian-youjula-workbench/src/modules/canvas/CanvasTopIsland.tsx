import { uiText } from "../../shared/index.ts";
import {
  ArrowLeft,
  CalendarClock,
  ChevronDown,
  ChevronRight,
  Layers,
  Search,
  Settings2,
  Sparkles,
} from "lucide-react";
import {
  getBoardAncestors,
  type CanvasPreferences,
  type TrashedPlacementRef,
  type useWorkspace,
} from "../../core/index.ts";
import type { PopoverKind } from "./canvas-types.ts";
import {
  BoardPopover,
  SettingsPopover,
  ViewMenuPopover,
  type ViewOptionsState,
} from "./CanvasPopovers.tsx";

type WorkbenchWorkspace = ReturnType<typeof useWorkspace>;

export function CanvasTopIsland({
  w,
  activeBoardTitle,
  trashItems,
  unsortedOpen = false,
  openPopover,
  togglePopover,
  closePopover,
  onOpenTimeline,
  onOpenSearch,
  expandConsoleFromIsland,
  onCreateSubBoard,
  options,
  setOptions,
  preferences,
  preferencesSaved,
  changePreferences,
}: {
  w: WorkbenchWorkspace;
  activeBoardTitle: string;
  trashItems?: TrashedPlacementRef[];
  unsortedOpen?: boolean;
  openPopover: PopoverKind;
  togglePopover: (kind: Exclude<PopoverKind, null>) => void;
  closePopover: () => void;
  onOpenTimeline?: () => Promise<void>;
  onOpenSearch?: () => void;
  expandConsoleFromIsland: () => void;
  onCreateSubBoard?: () => void;
  options: ViewOptionsState;
  setOptions: (next: ViewOptionsState) => void;
  preferences: CanvasPreferences;
  preferencesSaved: boolean;
  changePreferences: (next: CanvasPreferences) => void;
}) {
  const ancestors = w.active ? getBoardAncestors(w.state.boards, w.active) : [];
  const parentBoard =
    ancestors.length >= 2 ? ancestors[ancestors.length - 2] : null;
  const visiblePrefix =
    ancestors.length >= 4
      ? [ancestors[0], null, ancestors[ancestors.length - 2]]
      : ancestors.slice(0, -1);

  return (
    <div className="yj-a3-island yj-glass nodrag nopan">
      {parentBoard && (
        <>
          <button
            type="button"
            className="yj-island-back-btn"
            aria-label={uiText("返回上一级画板")}
            title={uiText("返回 {} (Alt+↑)", parentBoard.title)}
            onClick={() => w.openBoard(parentBoard.id)}
          >
            <ArrowLeft size={14} />
            <span>{uiText("返回")}</span>
          </button>
          <span className="yj-island-div" />
        </>
      )}

      {ancestors.length >= 2 ? (
        <div className="yj-a3-crumbs" aria-label={uiText("画板层级路径")}>
          {visiblePrefix.map((item) =>
            item === null ? (
              <span key="ellipsis" className="yj-a3-crumb-sep">
                ···
                <ChevronRight size={12} />
              </span>
            ) : (
              <span key={item.id} className="yj-a3-crumb-node">
                <button
                  type="button"
                  className="yj-a3-crumb-btn"
                  title={uiText("返回「{}」", item.title)}
                  onClick={() => w.openBoard(item.id)}
                >
                  {item.title}
                </button>
                <ChevronRight size={12} className="yj-a3-crumb-sep" />
              </span>
            ),
          )}
          <button
            type="button"
            className="yj-a3-board-btn"
            data-yj-trigger="board"
            aria-label={uiText("切换工作台画板")}
            aria-expanded={openPopover === "board"}
            onClick={() => togglePopover("board")}
          >
            <span className="yj-board-swatch" />
            <span className="yj-a3-board-title">{activeBoardTitle}</span>
            <ChevronDown size={13} />
          </button>
        </div>
      ) : (
        <button
          type="button"
          className="yj-a3-board-btn"
          data-yj-trigger="board"
          aria-label={uiText("切换工作台画板")}
          aria-expanded={openPopover === "board"}
          onClick={() => togglePopover("board")}
        >
          <span className="yj-board-swatch" />
          <span className="yj-a3-board-title">{activeBoardTitle}</span>
          <ChevronDown size={13} />
        </button>
      )}

      <span className="yj-island-div" />

      {onOpenSearch && (
        <button
          type="button"
          className="yj-hud-trigger yj-hud-icon search-trigger"
          aria-label={uiText("全局搜索")}
          title={uiText("全局搜索与跨板跳转 (Ctrl+F)")}
          onClick={onOpenSearch}
        >
          <Search size={15} />
        </button>
      )}

      {onOpenTimeline && (
        <button
          type="button"
          className="yj-island-btn"
          onClick={() => void onOpenTimeline()}
        >
          <CalendarClock size={14} />
          <span>{uiText("时间轴")}</span>
        </button>
      )}

      <button
        type="button"
        className={`yj-hud-trigger view-trigger ${openPopover === "view" ? "open" : ""}`}
        data-yj-trigger="view"
        aria-label={uiText("视图")}
        aria-expanded={openPopover === "view"}
        onClick={() => togglePopover("view")}
      >
        <Layers size={15} />
        <span>{uiText("视图")}</span>
        <ChevronDown size={12} />
      </button>

      <button
        type="button"
        className={`yj-hud-trigger yj-hud-icon settings-trigger ${openPopover === "settings" ? "open" : ""}`}
        data-yj-trigger="settings"
        aria-label={uiText("画布设置")}
        aria-expanded={openPopover === "settings"}
        onClick={() => togglePopover("settings")}
      >
        <Settings2 size={16} />
      </button>

      {w.panel.collapsed && (
        <button
          type="button"
          className="yj-hud-trigger yj-ai-island-btn"
          aria-label={uiText("打开 AI 控制台")}
          onClick={expandConsoleFromIsland}
        >
          <Sparkles size={14} />
          <span>AI</span>
        </button>
      )}

      {openPopover === "board" && (
        <BoardPopover
          w={w}
          trashItems={trashItems}
          onClose={closePopover}
          onCreateSubBoard={onCreateSubBoard}
        />
      )}

      {openPopover === "view" && (
        <ViewMenuPopover options={options} setOptions={setOptions} cards={w.cards} />
      )}

      {openPopover === "settings" && (
        <SettingsPopover
          w={w}
          unsortedOpen={unsortedOpen}
          preferences={preferences}
          preferencesSaved={preferencesSaved}
          changePreferences={changePreferences}
          onClose={closePopover}
        />
      )}
    </div>
  );
}
