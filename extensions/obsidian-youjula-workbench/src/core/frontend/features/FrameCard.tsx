// yj-patch: uiLanguage:FrameCard
import { uiText } from "../../../shared/index.ts";
// yj-patch: FrameCard:columnHeader
import { useNodeMode } from "./nodes/NodeShell";
import { BoxSelect, FileText, Pencil, Plus, Send, Sparkles } from "lucide-react";
import type { Card } from "../../shared/domain/model";
// yj-patch: FrameCard:selectorDecouple
import {
  shallowEqual,
  useWorkspaceHandle,
  useWorkspaceSelector,
} from "../application/context";
// yj-patch: FrameCard:peekTitleAndMemberCount
export function FrameCard({
  card,
  memberCount: propMemberCount,
}: {
  card: Card;
  memberCount?: number;
}) {
  const w = useWorkspaceHandle();
  const { mode, setMode, editable } = useNodeMode();
  const editing = mode === "edit-title";
  const isColumn = card.frame?.layout === "column";
  const { writable, titleValue, memberCount, busy } = useWorkspaceSelector(
    (ws) => ({
      writable: ws.writable,
      titleValue: editing ? ws.peekTitleDraft(card).value : "",
      memberCount:
        propMemberCount ??
        ws.state.placements.filter(
          (p) => p.boardId === card.boardId && !p.frame && p.frameId === card.id,
        ).length,
      busy: ws.busy,
    }),
    shallowEqual,
  );
  // yj-patch: FrameCard:groupAiQuickActions
  const triggerGroupAi = (el: HTMLElement, actionMode: "summary" | "converge" | "external") => {
    const scope = el.closest(".youjula-workbench-root");
    if (!scope) return;
    scope.dispatchEvent(
      new CustomEvent("yj:frame-ai-action", {
        bubbles: false,
        detail: { frameId: card.id, mode: actionMode },
      }),
    );
  };
  const saveTitle = async () => {
    if (await w.saveTitle(card)) setMode("view");
  };
  const setEditing = (value: boolean) => setMode(value ? "edit-title" : "view");
  return (
    <>
      <header
        className="frame-header"
        data-empty={isColumn && memberCount === 0 ? "true" : undefined}
        title={
          isColumn
            ? uiText("拖动标题栏移动分栏；拖入/改高自动居中排布")
            : uiText("拖动标题栏移动分组；卡片中心拖入加入、拖出解除")
        }
      >
        {isColumn ? (
          <>
            <div className="yj-col-head-center">
              {editing ? (
                <input
                  autoFocus
                  className="nodrag nopan nowheel"
                  aria-label={uiText("分栏列标题")}
                  maxLength={200}
                  value={titleValue}
                  readOnly={!writable}
                  onChange={(e) => w.editTitle(card, e.target.value)}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing) return;
                    if (e.key === "Enter" || e.key === "Escape") {
                      e.preventDefault();
                      e.stopPropagation();
                      void saveTitle();
                    }
                  }}
                  onBlur={() => void saveTitle()}
                />
              ) : (
                <span
                  className="frame-title"
                  title={uiText("拖动移动 · 双击编辑标题")}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    if (editable) setEditing(true);
                  }}
                >
                  {card.title}
                </span>
              )}
              <span className="yj-col-count">{memberCount}</span>
            </div>
            <button
              type="button"
              className="yj-col-add nodrag nopan"
              aria-label={uiText("在分栏内新建便签")}
              title={uiText("在分栏末尾新增便签")}
              disabled={!writable || busy}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                void w.createCard("note", card.x + 14, card.y + card.h, uiText("新建便签"), "", {
                  frameId: card.id,
                });
              }}
            >
              <Plus size={14} strokeWidth={1.9} />
            </button>
          </>
        ) : (
          <>
            <BoxSelect size={16} />
            {editing ? (
              <input
                autoFocus
                className="nodrag nopan nowheel"
                aria-label={uiText("分组框标题")}
                maxLength={200}
                value={titleValue}
                readOnly={!writable}
                onChange={(e) => w.editTitle(card, e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return;
                  if (e.key === "Enter" || e.key === "Escape") {
                    e.preventDefault();
                    e.stopPropagation();
                    void saveTitle();
                  }
                }}
                onBlur={() => void saveTitle()}
              />
            ) : (
              <>
                <span
                  className="frame-title"
                  title={uiText("拖动移动 · 双击编辑标题")}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    if (editable) setEditing(true);
                  }}
                >
                  {card.title}
                </span>
                {editable && (
                  <button
                    type="button"
                    className="nodrag nopan yj-card-title-btn"
                    aria-label={uiText("重命名分组")}
                    title={uiText("重命名分组")}
                    onPointerDown={(e) => e.stopPropagation()}
                    onMouseDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation();
                      setEditing(true);
                    }}
                  >
                    <Pencil size={11} strokeWidth={1.75} />
                  </button>
                )}
                {editable && memberCount > 0 && (
                  <span className="yj-frame-ai-actions nodrag nopan">
                    <button
                      type="button"
                      className="yj-frame-ai-btn"
                      disabled={!writable || busy}
                      title={uiText("按组内空间与连线顺序一键收束为 Markdown 文稿（自动复制并存盘）")}
                      onPointerDown={(e) => e.stopPropagation()}
                      onMouseDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        triggerGroupAi(e.currentTarget, "converge");
                      }}
                    >
                      <FileText size={11} strokeWidth={1.9} />
                      <span>{uiText("收束成稿")}</span>
                    </button>
                    <button
                      type="button"
                      className="yj-frame-ai-btn"
                      disabled={!writable || busy}
                      title={uiText("汇总本组内所有卡片并生成总结便签")}
                      onPointerDown={(e) => e.stopPropagation()}
                      onMouseDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        triggerGroupAi(e.currentTarget, "summary");
                      }}
                    >
                      <Sparkles size={11} strokeWidth={1.9} />
                      <span>{uiText("汇总本组")}</span>
                    </button>
                    <button
                      type="button"
                      className="yj-frame-ai-btn"
                      disabled={!writable || busy}
                      title={uiText("创建硫酸纸回传占位槽，并打包整组卡片交给外部 AI")}
                      onPointerDown={(e) => e.stopPropagation()}
                      onMouseDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        triggerGroupAi(e.currentTarget, "external");
                      }}
                    >
                      <Send size={10.5} strokeWidth={1.9} />
                      <span>{uiText("整组派外部")}</span>
                    </button>
                  </span>
                )}
              </>
            )}
            <span className="yj-frame-kind-label">{uiText("分组")}</span>
          </>
        )}
      </header>
      {isColumn && memberCount === 0 && (
        <div className="yj-col-empty">{uiText("拖入卡片或点右上角 + 新建")}</div>
      )}
    </>
  );
}
