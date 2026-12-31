// yj-patch: uiLanguage:ChecklistCard
import { uiText } from "../../../shared/index.ts";
// yj-patch: features/ChecklistCard.tsx:checklist
// yj-patch: ChecklistCard:progressBarAndSyncRevert
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Check, ListTodo, Plus, Undo2, X } from "lucide-react";
import type { Card } from "../../shared/domain/model";
import {
  computeChecklistHeight,
  parseChecklistMarkdown,
  serializeChecklistMarkdown,
  type ChecklistLine,
} from "../../shared/domain/checklist";
import { applyColumnReflow } from "../../shared/domain/frames";
// yj-patch: ChecklistCard:selectorDecouple
import {
  peekCardDraft,
  shallowEqual,
  useWorkspaceHandle,
  useWorkspaceSelector,
} from "../application/context";
import {
  AgentHandoffButton,
  useAgentHandoff,
  useExternalSyncPulse,
} from "./agentHandoff";
import { EditableCardTitle, isDefaultCardTitle } from "./EditableCardTitle";

export function ChecklistCard({
  card,
  expanded = false,
}: {
  card: Card;
  expanded?: boolean;
}) {
  const w = useWorkspaceHandle();
  const [hasPendingHeight, setHasPendingHeight] = useState(false);
  const { writable, value: draftValue, dirty: draftDirty } =
    useWorkspaceSelector((ws) => {
      const d = peekCardDraft(ws, card);
      return { writable: ws.writable, value: d.value, dirty: d.dirty };
    }, shallowEqual);
  const readonly = Boolean(card.versionId) || !writable;
  const draft = { value: draftValue, dirty: draftDirty };

  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const itemRefs = useRef<Map<number, HTMLInputElement>>(new Map());
  const addBtnRef = useRef<HTMLButtonElement>(null);
  const rootElRef = useRef<HTMLDivElement>(null);
  const pendingFocusRef = useRef<{ type: "item"; idx: number } | { type: "add" } | null>(null);
  const pendingHeightRef = useRef<{ targetH: number; growOnly: boolean } | null>(null);
  const draftDirtyRef = useRef(draft.dirty);
  draftDirtyRef.current = draft.dirty;
  const prevExternalTextRef = useRef(draft.value);
  const [externalRollback, setExternalRollback] = useState<string | null>(null);
  const [justSynced, setJustSynced] = useExternalSyncPulse(card, draftDirtyRef, (event) =>
    setExternalRollback(event.prevText),
  );
  const { copied, copyForAgent } = useAgentHandoff(w, card, rootElRef);
  const hasSyncStrip = justSynced || (externalRollback !== null && !readonly);

  useEffect(() => {
    return () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    };
  }, []);

  const applyTargetHeight = (targetH: number, growOnly: boolean): boolean => {
    const p = w.gesturePlacements.find((pl) => pl.id === card.id);
    if (
      !p ||
      Math.abs(p.h - targetH) < 2 ||
      (growOnly && p.h >= targetH - 1)
    ) {
      pendingHeightRef.current = null;
      return true;
    }
    if (!w.gestureWritable || w.busy) {
      return false;
    }
    pendingHeightRef.current = null;
    const boardPlacements = w.gesturePlacements.filter(
      (pl) => pl.boardId === w.active,
    );
    const reflowed = applyColumnReflow(boardPlacements, [{ ...p, h: targetH }]);
    void w.layoutGesture(reflowed);
    return true;
  };

  useEffect(() => {
    if (!hasPendingHeight || expanded || readonly) {
      if (hasPendingHeight) setHasPendingHeight(false);
      return;
    }
    const tryApply = () => {
      const pending = pendingHeightRef.current;
      if (!pending || applyTargetHeight(pending.targetH, pending.growOnly)) {
        setHasPendingHeight(false);
        return true;
      }
      return false;
    };
    if (tryApply()) return;
    return w.subscribe(() => {
      tryApply();
    });
  }, [hasPendingHeight, w, card.id, expanded, readonly]);

  const requestAutoHeight = (
    nextMd: string,
    opts?: { syncStrip?: boolean; growOnly?: boolean },
  ) => {
    if (expanded || readonly) return;
    const growOnly = Boolean(opts?.growOnly);
    const targetH = computeChecklistHeight(nextMd, {
      syncStrip: opts?.syncStrip ?? hasSyncStrip,
    });
    if (!applyTargetHeight(targetH, growOnly)) {
      pendingHeightRef.current = { targetH, growOnly };
      setHasPendingHeight(true);
    }
  };

  useEffect(() => {
    const prevValue = prevExternalTextRef.current;
    prevExternalTextRef.current = draft.value;
    if (expanded || readonly || draft.dirty) return;
    const textChanged = draft.value !== prevValue;
    if (!hasSyncStrip && !textChanged) return;
    requestAutoHeight(draft.value, { syncStrip: hasSyncStrip, growOnly: true });
  }, [draft.value, draft.dirty, hasSyncStrip, expanded, readonly]);

  // yj-patch: ChecklistCard:columnMountFit
  // Inside a column the checklist height is content-fixed (see column resize
  // constraints). Fit once on mount / column entry when a legacy placement is
  // off by >= 2px; applyTargetHeight no-ops when already equal, so no loop.
  useEffect(() => {
    if (!card.frameId || expanded || readonly || draftDirtyRef.current) return;
    const col = w.gesturePlacements.find((pl) => pl.id === card.frameId);
    if (col?.frame?.layout !== "column") return;
    requestAutoHeight(draft.value, { syncStrip: hasSyncStrip });
  }, [card.id, card.frameId, expanded, readonly]);

  const lines = useMemo(
    () => parseChecklistMarkdown(draft.value),
    [draft.value],
  );
  const itemIndices = useMemo(
    () =>
      lines
        .map((line, idx) => (line.type === "item" ? idx : -1))
        .filter((idx) => idx >= 0),
    [lines],
  );
  const doneCount = useMemo(
    () => lines.filter((l) => l.type === "item" && l.checked).length,
    [lines],
  );
  const progressPct =
    itemIndices.length > 0 ? Math.round((doneCount / itemIndices.length) * 100) : 0;

  useLayoutEffect(() => {
    const req = pendingFocusRef.current;
    if (!req) return;
    pendingFocusRef.current = null;
    if (req.type === "add") {
      addBtnRef.current?.focus({ preventScroll: true });
      return;
    }
    const targetInput = itemRefs.current.get(req.idx);
    if (targetInput) {
      targetInput.focus({ preventScroll: true });
      const len = targetInput.value.length;
      targetInput.setSelectionRange(len, len);
    } else {
      addBtnRef.current?.focus({ preventScroll: true });
    }
  });

  const commitLines = (nextLines: ChecklistLine[], immediate = false) => {
    if (readonly) return;
    setExternalRollback(null);
    setJustSynced(false);
    const md = serializeChecklistMarkdown(nextLines);
    w.edit(card, md);
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    if (immediate) {
      void w.saveSource(card);
    } else {
      saveTimerRef.current = setTimeout(() => {
        saveTimerRef.current = null;
        void w.saveSource(card);
      }, 500);
    }
  };

  const toggleItem = (lineIdx: number) => {
    if (readonly) return;
    const next = lines.map((line, i) =>
      i === lineIdx && line.type === "item"
        ? { ...line, checked: !line.checked }
        : line,
    );
    commitLines(next, true);
  };

  const updateItemText = (lineIdx: number, text: string) => {
    if (readonly) return;
    const next = lines.map((line, i) =>
      i === lineIdx && line.type === "item" ? { ...line, text } : line,
    );
    commitLines(next, false);
  };

  const insertItemAfter = (lineIdx: number) => {
    if (readonly) return;
    const next = [...lines];
    const insertAt = lineIdx >= 0 ? lineIdx + 1 : next.length;
    next.splice(insertAt, 0, {
      type: "item",
      id: `new-${Date.now()}`,
      checked: false,
      text: "",
    });
    pendingFocusRef.current = { type: "item", idx: insertAt };
    commitLines(next, false);
    requestAutoHeight(serializeChecklistMarkdown(next), { syncStrip: false });
  };

  const removeItemAt = (lineIdx: number) => {
    if (readonly) return;
    const posInItems = itemIndices.indexOf(lineIdx);
    const next = lines.filter((_, i) => i !== lineIdx);
    if (posInItems > 0) {
      const prevIdx = itemIndices[posInItems - 1];
      pendingFocusRef.current = {
        type: "item",
        idx: prevIdx < lineIdx ? prevIdx : prevIdx - 1,
      };
    } else if (posInItems === 0 && itemIndices.length > 1) {
      const nextIdx = itemIndices[1];
      pendingFocusRef.current = { type: "item", idx: nextIdx - 1 };
    } else {
      pendingFocusRef.current = { type: "add" };
    }
    commitLines(next, true);
    requestAutoHeight(serializeChecklistMarkdown(next), { syncStrip: false });
  };

  const handleRevertExternal = () => {
    if (externalRollback === null || readonly || w.busy || draft.dirty) return;
    const revertText = externalRollback;
    setExternalRollback(null);
    setJustSynced(false);
    commitLines(parseChecklistMarkdown(revertText), true);
    requestAutoHeight(revertText, { syncStrip: false });
  };

  return (
    <div
      ref={rootElRef}
      className={`yj-checklist-card ${expanded ? "is-expanded" : ""} ${
        justSynced ? "is-sync-pulse" : ""
      }`}
      data-default-title={isDefaultCardTitle(card.title) ? "true" : undefined}
      data-empty={itemIndices.length === 0 ? "true" : undefined}
    >
      <header className="yj-checklist-header">
        <EditableCardTitle
          card={card}
          icon={<ListTodo size={14} strokeWidth={1.75} />}
          className="yj-checklist-title-wrap"
          titleClassName="yj-checklist-title"
          inputClassName="yj-checklist-title-input"
          buttonClassName="yj-checklist-title-btn"
          ariaLabel={uiText("待办清单标题")}
          buttonAriaLabel={uiText("重命名清单")}
          doubleClickTitle={uiText("双击修改清单标题")}
        />
        <span className="yj-checklist-header-meta nodrag nopan">
          <AgentHandoffButton
            w={w}
            card={card}
            copied={copied}
            onCopy={copyForAgent}
            title={uiText("打包未完成待办、文件路径与同步约定，交给外部 AI 处理")}
          />
          <span className="yj-checklist-progress" title={uiText("完成进度")}>
            {doneCount}/{itemIndices.length}
          </span>
        </span>
      </header>

      <div className="yj-checklist-bar" aria-hidden="true">
        <div
          className="yj-checklist-bar-fill"
          style={{ width: `${progressPct}%` }}
        />
      </div>

      {hasSyncStrip && (
        <div className="yj-checklist-sync-strip nodrag nopan">
          {justSynced ? (
            <span className="yj-live-sync-pill" role="status">
              <Check size={10} strokeWidth={2.4} />
              <span>{uiText("刚刚同步")}</span>
            </span>
          ) : (
            <span className="yj-checklist-sync-hint">{uiText("已与磁盘变更同步")}</span>
          )}
          {externalRollback !== null && !readonly && (
            <button
              type="button"
              className="yj-live-action-btn is-revert"
              title={uiText("撤销刚刚的外部磁盘同步")}
              onClick={(e) => {
                e.stopPropagation();
                handleRevertExternal();
              }}
            >
              <Undo2 size={11} strokeWidth={2} />
              <span>{uiText("回退")}</span>
            </button>
          )}
        </div>
      )}

      <div className="yj-checklist-rows nodrag nopan">
        {lines.map((line, idx) => {
          if (line.type === "note") {
            if (!line.raw.trim()) return null;
            return (
              <div key={`${line.id}-${idx}`} className="yj-checklist-note-line">
                {line.raw}
              </div>
            );
          }
          return (
            <div
              key={`${line.id}-${idx}`}
              className={`yj-checklist-row ${line.checked ? "is-done" : ""}`}
            >
              <button
                type="button"
                className={`yj-checklist-box ${line.checked ? "checked" : ""}`}
                aria-label={line.checked ? uiText("取消完成") : uiText("标记完成")}
                aria-pressed={line.checked}
                disabled={readonly}
                onClick={(e) => {
                  e.stopPropagation();
                  toggleItem(idx);
                }}
              >
                {line.checked && <Check size={11} strokeWidth={2.5} />}
              </button>
              <input
                ref={(el) => {
                  if (el) itemRefs.current.set(idx, el);
                  else itemRefs.current.delete(idx);
                }}
                type="text"
                className="yj-checklist-item-input"
                aria-label={uiText("待办条目 {}", idx + 1)}
                placeholder={uiText("输入待办事项...")}
                value={line.text}
                readOnly={readonly}
                onChange={(e) => updateItemText(idx, e.target.value)}
                onKeyDown={(e) => {
                  if (readonly || e.nativeEvent.isComposing) return;
                  if (e.key === "Enter") {
                    e.preventDefault();
                    e.stopPropagation();
                    insertItemAfter(idx);
                  } else if (e.key === "Backspace" && line.text === "") {
                    e.preventDefault();
                    e.stopPropagation();
                    removeItemAt(idx);
                  }
                }}
                onBlur={(e) => {
                  if (
                    e.relatedTarget instanceof Node &&
                    rootElRef.current?.contains(e.relatedTarget)
                  ) {
                    return;
                  }
                  if (saveTimerRef.current) {
                    clearTimeout(saveTimerRef.current);
                    saveTimerRef.current = null;
                    void w.saveSource(card);
                  }
                }}
              />
              {!readonly && (
                <button
                  type="button"
                  className="yj-checklist-del"
                  aria-label={uiText("删除此条待办")}
                  onClick={(e) => {
                    e.stopPropagation();
                    removeItemAt(idx);
                  }}
                >
                  <X size={11} strokeWidth={2} />
                </button>
              )}
            </div>
          );
        })}
        {itemIndices.length === 0 && (
          <div className="yj-checklist-empty">{uiText("暂无待办条目")}</div>
        )}
      </div>

      {!readonly && (
        <button
          ref={addBtnRef}
          type="button"
          className="yj-checklist-add nodrag nopan"
          aria-label={uiText("添加待办")}
          onClick={(e) => {
            e.stopPropagation();
            insertItemAfter(itemIndices.at(-1) ?? lines.length - 1);
          }}
        >
          <Plus size={12} strokeWidth={2} />
          <span>{uiText("添加待办")}</span>
        </button>
      )}

      {!expanded && (
        <span
          className={`card-version${draft.dirty ? " is-dirty" : ""}`}
          data-dirty={draft.dirty ? "true" : undefined}
        >
          {draft.dirty ? uiText("未保存") : "v" + card.sourceRevision} ·{" "}
          {card.versionId ? uiText("历史快照") : uiText("共享原件")}
        </span>
      )}
    </div>
  );
}
