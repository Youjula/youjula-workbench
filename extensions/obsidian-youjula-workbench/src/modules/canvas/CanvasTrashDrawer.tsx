import { uiText } from "../../shared/index.ts";
import { useState } from "react";
import { RotateCcw, Trash2, X } from "lucide-react";
import type { SubBoardSubtreeSummary } from "../../core/index.ts";
import type { TrashedPlacement } from "../vault/index.ts";

function formatTrashTime(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "";
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function sourceKindLabel(kind: string, isColumn = false): string {
  switch (kind) {
    case "link":
      return uiText("链接");
    case "checklist":
      return uiText("待办");
    case "live-frame":
      return uiText("嵌入文件");
    case "frame":
      return isColumn ? uiText("分栏") : uiText("分组");
    case "cast":
      return uiText("角色");
    case "image":
    case "audio":
    case "video":
    case "document":
      return uiText("媒体");
    case "citation":
      return uiText("摘录");
    case "subboard":
      return uiText("子画板入口");
    default:
      return uiText("便签");
  }
}

export function CanvasTrashDrawer({
  trashItems,
  subBoardSummaries = {},
  trashOpen,
  setTrashOpen,
  overTrashZone,
  trashDropLabel,
  writable,
  busy,
  onRestore,
  onEmpty,
}: {
  trashItems: TrashedPlacement[];
  subBoardSummaries?: Record<string, SubBoardSubtreeSummary>;
  trashOpen: boolean;
  setTrashOpen: (next: boolean | ((prev: boolean) => boolean)) => void;
  overTrashZone: boolean;
  trashDropLabel?: string;
  writable: boolean;
  busy: boolean;
  onRestore: (trashId: string) => Promise<void>;
  onEmpty: (options: {
    trashOrphanNotes: boolean;
    deleteSubBoards: boolean;
  }) => Promise<void>;
}) {
  const [confirmingEmpty, setConfirmingEmpty] = useState(false);
  const [purgeOrphans, setPurgeOrphans] = useState(true);
  const [deleteSubBoards, setDeleteSubBoards] = useState(true);

  const trashedSubBoards = trashItems.filter(
    (i) => i.sourceKind === "subboard" && i.placement.subBoardId,
  );
  const hasTrashedSubBoards = trashedSubBoards.length > 0;
  const totalSubBoardCards = trashedSubBoards.reduce((sum, item) => {
    const s = item.placement.subBoardId
      ? subBoardSummaries[item.placement.subBoardId]
      : undefined;
    return sum + (s?.cardCount ?? 0);
  }, 0);

  const toggleOpen = () => {
    setConfirmingEmpty(false);
    setPurgeOrphans(true);
    setDeleteSubBoards(true);
    setTrashOpen((v) => !v);
  };

  return (
    <>
      <button
        type="button"
        data-trash-drop="true"
        aria-label={uiText("工作台垃圾桶")}
        aria-expanded={trashOpen}
        className={`yj-trash-pill yj-glass nodrag nopan ${trashOpen ? "open" : ""} ${overTrashZone ? "yj-drop-receive" : ""}`}
        onClick={toggleOpen}
      >
        <Trash2 size={20} strokeWidth={1.75} />
        <span className="yj-trash-label">
          {overTrashZone ? (trashDropLabel || uiText("松手放入")) : uiText("垃圾桶")}
        </span>
        {!overTrashZone && trashItems.length > 0 && (
          <span className="yj-trash-badge">{trashItems.length}</span>
        )}
      </button>

      {trashOpen && (
        <aside
          className="yj-trash-drawer yj-glass-menu nodrag nopan"
          role="dialog"
          aria-label={uiText("工作台垃圾桶抽屉")}
        >
          <div className="yj-trash-head">
            <div>
              <strong>{uiText("工作台垃圾桶")}</strong>
              <p>{uiText("丢入垃圾桶的孤立笔记会自动移入「回收站」目录，放回或撤销时自动还原")}</p>
            </div>
            <button
              type="button"
              className="yj-trash-close"
              aria-label={uiText("关闭垃圾桶")}
              onClick={() => setTrashOpen(false)}
            >
              <X size={14} strokeWidth={1.75} />
            </button>
          </div>

          <div className="yj-trash-list">
            {trashItems.length === 0 ? (
              <div className="yj-trash-empty">{uiText("垃圾桶为空")}</div>
            ) : (
              trashItems.map((item) => {
                const subSummary = item.placement.subBoardId
                  ? subBoardSummaries[item.placement.subBoardId]
                  : undefined;
                return (
                  <div key={item.trashId} className="yj-trash-item">
                    <div className="yj-trash-item-info">
                      <div className="yj-trash-item-title">{item.title}</div>
                      <div className="yj-trash-item-meta">
                        <span>
                          {sourceKindLabel(
                            item.sourceKind,
                            item.placement.frame?.layout === "column",
                          )}
                        </span>
                        {subSummary && (
                          <>
                            <span>·</span>
                            <span>{uiText("含")} {subSummary.cardCount} {uiText("张内部卡")}</span>
                          </>
                        )}
                        <span>·</span>
                        <span className="yj-trash-board">{item.boardTitle}</span>
                        {item.deletedAt && (
                          <>
                            <span>·</span>
                            <span>{formatTrashTime(item.deletedAt)}</span>
                          </>
                        )}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="yj-trash-restore-btn"
                      disabled={!writable || busy}
                      onClick={() => void onRestore(item.trashId)}
                    >
                      <RotateCcw size={12} strokeWidth={1.75} />
                      <span>{uiText("放回原位")}</span>
                    </button>
                  </div>
                );
              })
            )}
          </div>

          {hasTrashedSubBoards && (
            <div className="yj-trash-subboard-note">
              {uiText("子画板入口已在切换器中隐藏，点击「放回原位」可恢复；清空时可一并清理子画板记录。")}
            </div>
          )}

          <div className="yj-trash-foot">
            {!confirmingEmpty ? (
              <button
                type="button"
                className="yj-trash-empty-trigger"
                disabled={!writable || busy || trashItems.length === 0}
                onClick={() => setConfirmingEmpty(true)}
              >
                {uiText("清空垃圾桶")}
              </button>
            ) : (
              <div className="yj-trash-confirm-box">
                {hasTrashedSubBoards && (
                  <label className="yj-trash-confirm-check">
                    <input
                      type="checkbox"
                      checked={deleteSubBoards}
                      onChange={(e) => setDeleteSubBoards(e.target.checked)}
                    />
                    <span>
                      {uiText("同时彻底清理垃圾桶中的")} {trashedSubBoards.length} {uiText("个子画板\n                      （含")} {totalSubBoardCards} {uiText("张内部卡；跨画板共享资料自动保留）")}
                    </span>
                  </label>
                )}
                <label className="yj-trash-confirm-check">
                  <input
                    type="checkbox"
                    checked={purgeOrphans}
                    onChange={(e) => setPurgeOrphans(e.target.checked)}
                  />
                  <span>
                    {uiText("同时将回收站中未被画板引用的孤立 .md 移入 Obsidian 系统回收站\n                    （外部归档笔记自动跳过）")}
                  </span>
                </label>
                <div className="yj-trash-confirm-actions">
                  <button
                    type="button"
                    className="yj-trash-cancel-btn"
                    onClick={() => {
                      setConfirmingEmpty(false);
                      setPurgeOrphans(true);
                      setDeleteSubBoards(true);
                    }}
                  >
                    {uiText("取消")}
                  </button>
                  <button
                    type="button"
                    className="yj-trash-confirm-btn"
                    disabled={!writable || busy}
                    onClick={() => {
                      const shouldPurge = purgeOrphans;
                      const shouldDeleteSubs = deleteSubBoards;
                      setConfirmingEmpty(false);
                      setPurgeOrphans(true);
                      setDeleteSubBoards(true);
                      void onEmpty({
                        trashOrphanNotes: shouldPurge,
                        deleteSubBoards: shouldDeleteSubs,
                      });
                    }}
                  >
                    {uiText("确认清空")}
                  </button>
                </div>
              </div>
            )}
          </div>
        </aside>
      )}
    </>
  );
}
