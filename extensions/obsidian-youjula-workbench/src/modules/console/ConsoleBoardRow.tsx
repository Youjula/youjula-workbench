import { tr, getUiLanguage, subscribeUiLanguage } from "../../shared/index.ts";
import { memo, useSyncExternalStore } from "react";
import { CornerDownRight, Pencil, Trash2 } from "lucide-react";
import type { SubBoardSubtreeSummary } from "../../core/index.ts";
import type { BoardSummaryRow } from "./console-c4-model.ts";

export const ConsoleBoardRow = memo(function ConsoleBoardRow({
  board,
  disabled,
  deleteDisabled,
  onSwitch,
  onStartRename,
  onRecreatePortal,
  onRequestDelete,
}: {
  board: BoardSummaryRow;
  disabled: boolean;
  deleteDisabled: boolean;
  onSwitch: (board: BoardSummaryRow) => void;
  onStartRename: (board: BoardSummaryRow) => void;
  onRecreatePortal: (board: BoardSummaryRow) => void;
  onRequestDelete: (board: BoardSummaryRow) => void;
}) {
  useSyncExternalStore(subscribeUiLanguage, getUiLanguage, getUiLanguage);
  return (
    <div
      className={`yj-c4-board-row ${board.isActive ? "active" : ""}`}
      style={board.depth > 0 ? { paddingLeft: `${8 + board.depth * 14}px` } : undefined}
    >
      <button
        type="button"
        className="yj-c4-board-switch"
        title={board.title}
        onClick={() => onSwitch(board)}
      >
        {board.depth > 0 ? (
          <CornerDownRight size={12} className="yj-c4-tree-branch" aria-hidden="true" />
        ) : (
          <span className="yj-c4-board-dot" aria-hidden="true" />
        )}
        <span className="yj-c4-board-title">{board.title}</span>
      </button>
      <div className="yj-c4-board-right">
        {board.depth > 0 && !board.hasPortal && (
          <>
            <span
              className="yj-c4-orphan-tag"
              title={tr("父画板中暂无此子画板入口卡片，点击仍可直接进入", "You can open this sub-board even though its parent has no portal.")}
            >
              {tr("无入口", "No portal")}
            </span>
            <button
              type="button"
              className="yj-c4-board-action"
              aria-label={(getUiLanguage() === "en" ? `Restore portal to ${board.title}` : `重建入口 ${board.title}`)}
              title={tr("在父画板中重建子画板入口卡片", "Restore this portal on the parent board")}
              disabled={disabled}
              onClick={() => onRecreatePortal(board)}
            >
              {tr("重建入口", "Restore")}
            </button>
          </>
        )}
        <span className="yj-c4-count-pill">
          {board.cardCount} {tr("卡", board.cardCount === 1 ? "card" : "cards")}{board.subBoardCount ? ` · ${board.subBoardCount} ${tr("子", board.subBoardCount === 1 ? "sub-board" : "sub-boards")}` : ""}
        </span>
        <button
          type="button"
          className="yj-c4-icon-btn"
          aria-label={(getUiLanguage() === "en" ? `Rename board ${board.title}` : `重命名画板 ${board.title}`)}
          title={tr("重命名画板", "Rename board")}
          disabled={disabled}
          onClick={() => onStartRename(board)}
        >
          <Pencil size={12} strokeWidth={1.75} />
        </button>
        <button
          type="button"
          className="yj-c4-icon-btn danger"
          aria-label={(getUiLanguage() === "en" ? `Delete board ${board.title}` : `删除画板 ${board.title}`)}
          title={
            board.depth === 0 && deleteDisabled
              ? tr("至少保留一个主画板", "Keep at least one top-level board")
              : tr("删除画板", "Delete board")
          }
          disabled={disabled || deleteDisabled}
          onClick={() => onRequestDelete(board)}
        >
          <Trash2 size={12} strokeWidth={1.75} />
        </button>
      </div>
    </div>
  );
});

export function ConsoleBoardDeleteConfirm({
  title,
  summary,
  trashOrphans,
  busy,
  onToggleTrashOrphans,
  onCancel,
  onConfirm,
}: {
  title: string;
  summary: SubBoardSubtreeSummary;
  trashOrphans: boolean;
  busy: boolean;
  onToggleTrashOrphans: (next: boolean) => void;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <div className="yj-c4-delete-confirm" role="alertdialog" aria-label={tr("确认删除画板", "Confirm board deletion")}>
      <strong>
        {tr(`删除画板「${title}」？含 ${summary.cardCount} 张内部卡`, `Delete “${title}”? It contains ${summary.cardCount} ${summary.cardCount === 1 ? "card" : "cards"}`)}
        {summary.childBoardCount ? tr(`、${summary.childBoardCount} 个子画板`, ` and ${summary.childBoardCount} ${summary.childBoardCount === 1 ? "sub-board" : "sub-boards"}`) : ""}
      </strong>
      {summary.sharedSourceIds.length > 0 && (
        <span className="yj-c4-delete-hint">
          {tr(`其中 ${summary.sharedSourceIds.length} 项跨画板共享资料将自动保留。`, `Shared items on other boards will be kept (${summary.sharedSourceIds.length}).`)}
        </span>
      )}
      <label className="yj-c4-delete-check">
        <input
          type="checkbox"
          checked={trashOrphans}
          onChange={(e) => onToggleTrashOrphans(e.target.checked)}
        />
        <span>{tr("将仅属于此画板的孤立 .md 移入系统回收站", "Move orphaned .md files used only on this board to the system trash")}</span>
      </label>
      <div className="yj-c4-delete-actions">
        <button
          type="button"
          className="yj-c4-secondary-btn"
          onClick={onCancel}
        >
          {tr("取消", "Cancel")}
        </button>
        <button
          type="button"
          className="yj-c4-danger-btn"
          disabled={busy}
          onClick={onConfirm}
        >
          {tr("确认删除", "Delete")}
        </button>
      </div>
    </div>
  );
}
