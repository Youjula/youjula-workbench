import { uiText } from "../../shared/index.ts";
import { useState } from "react";
import { Check, CornerDownRight, LayoutGrid, PanelsTopLeft, Pencil, Trash2, X } from "lucide-react";
import {
  getBoardDepth,
  MAX_SUBBOARD_DEPTH,
  summarizeSubBoardSubtree,
  visibleBoardTreeItems,
  type SubBoardSubtreeSummary,
  type TrashedPlacementRef,
  type useWorkspace,
} from "../../core/index.ts";
import { showExamplePicker } from "./ExamplePicker.tsx";

type WorkbenchWorkspace = ReturnType<typeof useWorkspace>;

export function SubBoardTreePopover({
  w,
  trashItems = [],
  onClose,
  onCreateSubBoard,
}: {
  w: WorkbenchWorkspace;
  trashItems?: TrashedPlacementRef[];
  onClose: () => void;
  onCreateSubBoard?: () => void;
}) {
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [pendingDelete, setPendingDelete] = useState<{
    boardId: string;
    title: string;
    summary: SubBoardSubtreeSummary;
  } | null>(null);
  const [trashOrphanNotes, setTrashOrphanNotes] = useState(true);

  const items = visibleBoardTreeItems(w.state.boards, w.state.placements, trashItems);
  const rootCount = w.state.boards.filter((b) => !b.parentBoardId).length;
  const canAddSubBoard =
    Boolean(w.active) &&
    Boolean(onCreateSubBoard) &&
    getBoardDepth(w.state.boards, w.active) < MAX_SUBBOARD_DEPTH;

  const submitRename = async (boardId: string) => {
    const trimmed = renameDraft.trim();
    if (!trimmed || !w.writable || w.busy) return;
    const res = await w.run({
      type: "board.rename",
      id: boardId,
      title: trimmed.slice(0, 200),
    });
    if (res?.status === "committed") {
      setRenamingId(null);
    }
  };

  const requestDelete = (boardId: string, title: string) => {
    const summary = summarizeSubBoardSubtree(w.state, boardId, trashItems);
    if (summary.isEmpty) {
      void w.deleteBoard(boardId, { trashOrphanNotes: true });
      return;
    }
    setRenamingId(null);
    setTrashOrphanNotes(true);
    setPendingDelete({ boardId, title, summary });
  };

  return (
    <div
      className="yj-pop-board yj-glass-menu nodrag nopan"
      data-yj-popover="board"
      role="dialog"
      aria-label={uiText("切换画板")}
    >
      <div className="yj-pop-head">
        <span>{uiText("工作台画板")}</span>
        <button
          type="button"
          className="yj-pop-create-btn"
          disabled={!w.writable || w.busy || w.hasDirty()}
          onClick={() => {
            if (!w.canNavigate()) return;
            onClose();
            void w.createBoard(uiText("新建画板"));
          }}
        >
          {uiText("+ 新建画板")}
        </button>
      </div>
      <div className="yj-board-list">
        {items.map((item) => {
          const b = item.board;
          const active = b.id === w.active;
          const countLabel = uiText("{} 卡{}", item.cardCount, item.subBoardCount ? uiText(" · {} 子", item.subBoardCount) : "");
          const deleteDisabled =
            !w.writable || w.busy || (item.depth === 0 && rootCount <= 1);
          if (renamingId === b.id) {
            return (
              <form
                key={b.id}
                className="yj-board-tree-rename"
                style={{ paddingLeft: `${9 + item.depth * 14}px` }}
                onSubmit={(e) => {
                  e.preventDefault();
                  void submitRename(b.id);
                }}
              >
                <input
                  aria-label={uiText("重命名画板")}
                  autoFocus
                  maxLength={200}
                  value={renameDraft}
                  onChange={(e) => setRenameDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      e.preventDefault();
                      e.stopPropagation();
                      setRenamingId(null);
                    }
                  }}
                />
                <button
                  type="submit"
                  className="yj-board-tree-edit"
                  aria-label={uiText("保存画板名称")}
                  disabled={!renameDraft.trim() || !w.writable || w.busy}
                >
                  <Check size={12} />
                </button>
                <button
                  type="button"
                  className="yj-board-tree-edit"
                  aria-label={uiText("取消重命名")}
                  onClick={() => setRenamingId(null)}
                >
                  <X size={12} />
                </button>
              </form>
            );
          }
          return (
            <div
              key={b.id}
              className={`yj-board-tree-row ${active ? "active" : ""}`}
            >
              <button
                type="button"
                className={`yj-board-opt yj-board-tree-main ${active ? "active" : ""}`}
                style={{ paddingLeft: `${9 + item.depth * 14}px` }}
                title={b.title}
                onClick={() => {
                  if (w.openBoard(b.id)) onClose();
                }}
              >
                <span className="yj-board-tree-name">
                  {item.depth > 0 && (
                    <CornerDownRight size={12} className="yj-board-tree-branch" />
                  )}
                  <span className="yj-board-tree-title">{b.title}</span>
                </span>
                <span className="yj-board-tree-meta">
                  {item.depth > 0 && !item.hasPortal && (
                    <span
                      className="yj-board-orphan-tag"
                      title={uiText("父画板中暂无此子画板入口卡片，点击仍可直接进入")}
                    >
                      {uiText("无入口")}
                    </span>
                  )}
                  <span>{countLabel}</span>
                  {active && <Check size={12} />}
                </span>
              </button>
              {item.depth > 0 && !item.hasPortal && (
                <button
                  type="button"
                  className="yj-board-tree-action"
                  aria-label={uiText("重建入口 {}", b.title)}
                  title={uiText("在父画板中重建此子画板入口卡片")}
                  disabled={!w.writable || w.busy}
                  onClick={() => void w.recreateSubBoardPortal(b.id)}
                >
                  {uiText("重建入口")}
                </button>
              )}
              <button
                type="button"
                className="yj-board-tree-edit"
                aria-label={uiText("重命名画板 {}", b.title)}
                title={uiText("重命名")}
                disabled={!w.writable || w.busy}
                onClick={() => {
                  setPendingDelete(null);
                  setRenamingId(b.id);
                  setRenameDraft(b.title);
                }}
              >
                <Pencil size={11} />
              </button>
              <button
                type="button"
                className="yj-board-tree-edit danger"
                aria-label={uiText("删除画板 {}", b.title)}
                title={
                  item.depth === 0 && rootCount <= 1
                    ? uiText("至少保留一个主画板")
                    : uiText("删除画板")
                }
                disabled={deleteDisabled}
                onClick={() => requestDelete(b.id, b.title)}
              >
                <Trash2 size={11} />
              </button>
            </div>
          );
        })}
      </div>

      {pendingDelete && (
        <div className="yj-board-delete-confirm" role="alertdialog" aria-label={uiText("确认删除画板")}>
          <strong>
            {uiText("删除画板「")}{pendingDelete.title}{uiText("」？含")} {pendingDelete.summary.cardCount} {uiText("张内部卡")}
            {pendingDelete.summary.childBoardCount
              ? uiText("、{} 个子画板", pendingDelete.summary.childBoardCount)
              : ""}
          </strong>
          {pendingDelete.summary.sharedSourceIds.length > 0 && (
            <span>
              {uiText("其中")} {pendingDelete.summary.sharedSourceIds.length} {uiText("项跨画板共享资料将自动保留。")}
            </span>
          )}
          <label className="yj-board-delete-check">
            <input
              type="checkbox"
              checked={trashOrphanNotes}
              onChange={(e) => setTrashOrphanNotes(e.target.checked)}
            />
            <span>{uiText("将仅属于此画板的孤立 .md 移入系统回收站")}</span>
          </label>
          <div className="yj-board-delete-actions">
            <button
              type="button"
              className="yj-trash-cancel-btn"
              onClick={() => setPendingDelete(null)}
            >
              {uiText("取消")}
            </button>
            <button
              type="button"
              className="yj-trash-confirm-btn"
              disabled={!w.writable || w.busy}
              onClick={() => {
                const { boardId } = pendingDelete;
                const purge = trashOrphanNotes;
                setPendingDelete(null);
                void w.deleteBoard(boardId, { trashOrphanNotes: purge });
              }}
            >
              {uiText("确认删除")}
            </button>
          </div>
        </div>
      )}

      {canAddSubBoard && (
        <button
          type="button"
          className="yj-board-opt"
          disabled={!w.writable || w.busy}
          onClick={() => {
            onClose();
            onCreateSubBoard?.();
          }}
        >
          <span>{uiText("+ 在当前画板新建子画板")}</span>
        </button>
      )}
      <div className="yj-pop-sep" />
      <button
        type="button"
        className="yj-board-opt"
        disabled={!w.writable || w.busy || w.hasDirty()}
        title={uiText("选择示例场景，或继续编辑已打开的示例")}
        onClick={(event) => {
          showExamplePicker(event.currentTarget);
          onClose();
        }}
      >
        <span>{uiText("打开示例画板")}</span>
        <PanelsTopLeft size={14} />
      </button>
      <button
        type="button"
        className="yj-board-opt"
        onClick={() => {
          if (w.goHome()) onClose();
        }}
      >
        <span>{uiText("返回画板首页")}</span>
        <LayoutGrid size={13} />
      </button>
    </div>
  );
}
