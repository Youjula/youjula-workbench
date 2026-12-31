import { tr, getUiLanguage, subscribeUiLanguage } from "../../shared/index.ts";
import { memo, useSyncExternalStore, useEffect, useMemo, useRef, useState } from "react";
import {
  Crosshair,
  Eye,
  Plus,
  Send,
  Slash,
  SlidersHorizontal,
  Square,
  X,
} from "lucide-react";
import type { AiScopeSnapshot } from "./ai-provider.ts";
import { formatK, SLASH_PROMPTS } from "./console-panel-utils.ts";
import { ConsoleWhisperFooter } from "./ConsoleWhisperFooter.tsx";

const EMPTY_MENTIONS: Array<{ placementId: string; title: string; kind: string }> = [];
const MAX_COMPOSER_CHARS = 100_000;
const MENTION_SCAN_WINDOW_CHARS = 64;
const imageCountLabel = (n: number) => tr(`含 ${n} 张图`, `${n} ${n === 1 ? "image" : "images"}`);

export const ConsoleComposerDeck = memo(function ConsoleComposerDeck({
  activeBrand,
  streaming,
  scopeSnapshot,
  primarySelectionTitles,
  pendingImageCount,
  mentionableCards,
  popover,
  onSetPopover,
  draftInput,
  onChangeDraftInput,
  maxContextChars,
  statusIsOffline,
  statusText,
  onOpenSystem,
  onPulsePlacement,
  onClearSelection,
  onSend,
  onCancelStream,
  onCreateThread,
}: {
  activeBrand: string;
  streaming: boolean;
  scopeSnapshot: AiScopeSnapshot;
  primarySelectionTitles: string[];
  pendingImageCount: number;
  mentionableCards: Array<{ placementId: string; title: string; kind: string }>;
  popover: "scope" | "slash" | null;
  onSetPopover: (next: "scope" | "slash" | null) => void;
  draftInput: string;
  onChangeDraftInput: (val: string) => void;
  maxContextChars: number;
  statusIsOffline: boolean;
  statusText: string;
  onOpenSystem: () => void;
  onPulsePlacement: (placementId: string) => void;
  onClearSelection: () => void;
  onSend: (overrideQuestion?: string) => Promise<void>;
  onCancelStream: () => void;
  onCreateThread: () => Promise<void>;
}) {
  useSyncExternalStore(subscribeUiLanguage, getUiLanguage, getUiLanguage);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const [localDraft, setLocalDraft] = useState(draftInput);
  const [cursorPos, setCursorPos] = useState(draftInput.length);
  const [mentionIdx, setMentionIdx] = useState(0);
  const [mentionDismissed, setMentionDismissed] = useState(false);

  const lastSyncedRef = useRef(draftInput);
  const syncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (syncTimerRef.current !== null) {
        clearTimeout(syncTimerRef.current);
        syncTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (draftInput !== lastSyncedRef.current) {
      lastSyncedRef.current = draftInput;
      setLocalDraft(draftInput);
      setCursorPos(draftInput.length);
    }
  }, [draftInput]);

  const syncDraftNow = (val: string) => {
    if (syncTimerRef.current !== null) {
      clearTimeout(syncTimerRef.current);
      syncTimerRef.current = null;
    }
    if (val === lastSyncedRef.current) return;
    lastSyncedRef.current = val;
    onChangeDraftInput(val);
  };

  const scheduleDraftSync = (val: string) => {
    if (syncTimerRef.current !== null) clearTimeout(syncTimerRef.current);
    const hasAt =
      val.length <= 16000 &&
      (val.includes("@") || lastSyncedRef.current.includes("@"));
    syncTimerRef.current = setTimeout(() => {
      syncTimerRef.current = null;
      if (val === lastSyncedRef.current) return;
      lastSyncedRef.current = val;
      onChangeDraftInput(val);
    }, hasAt ? 180 : 450);
  };

  const clampedCursor = Math.min(cursorPos, localDraft.length);
  const scanStart = Math.max(0, clampedCursor - MENTION_SCAN_WINDOW_CHARS);
  const mentionWindow = localDraft.slice(scanStart, clampedCursor);
  const atMatch = mentionWindow.match(/@([^@\s]{0,30})$/);
  const mentionQuery = atMatch && !mentionDismissed ? atMatch[1].toLowerCase() : null;

  const filteredMentions = useMemo(() => {
    if (mentionQuery === null) return EMPTY_MENTIONS;
    const out: typeof mentionableCards = [];
    for (const c of mentionableCards) {
      if (!mentionQuery || c.title.toLowerCase().includes(mentionQuery)) {
        out.push(c);
        if (out.length >= 6) break;
      }
    }
    return out;
  }, [mentionableCards, mentionQuery]);

  const mentionOpen = filteredMentions.length > 0;
  const activeMentionIdx = Math.min(
    mentionIdx,
    Math.max(0, filteredMentions.length - 1),
  );

  const applyMention = (title: string) => {
    if (!atMatch) return;
    const start = clampedCursor - atMatch[0].length;
    const inserted = `@${title} `;
    const nextValue = (
      localDraft.slice(0, start) +
      inserted +
      localDraft.slice(clampedCursor)
    ).slice(0, MAX_COMPOSER_CHARS);
    const nextPos = Math.min(start + inserted.length, nextValue.length);
    setLocalDraft(nextValue);
    setCursorPos(nextPos);
    setMentionIdx(0);
    setMentionDismissed(true);
    syncDraftNow(nextValue);
    requestAnimationFrame(() => {
      taRef.current?.focus();
      taRef.current?.setSelectionRange(nextPos, nextPos);
    });
  };

  const submitComposer = () => {
    if (streaming || !localDraft.trim()) return;
    const textToSend = localDraft;
    setLocalDraft("");
    setCursorPos(0);
    setMentionIdx(0);
    setMentionDismissed(false);
    syncDraftNow("");
    void onSend(textToSend);
  };

  const inlineChips =
    primarySelectionTitles.length > 0
      ? scopeSnapshot.cards.slice(0, Math.min(3, primarySelectionTitles.length))
      : scopeSnapshot.cards.slice(0, 3);
  const extraCount = Math.max(
    0,
    primarySelectionTitles.length - inlineChips.length,
  );

  return (
    <div className="yj-cn-bottom-zone">
      {popover === "scope" && (
        <div className="yj-cn-popover" role="dialog" aria-label={tr("发送范围预览", "Preview context")}>
          <div className="yj-pop-head">
            <strong>
              {scopeSnapshot.scopeMode === "selected"
                ? tr("发送范围预览（已选卡片 + 关联邻卡）", "Selected cards and their neighbors")
                : tr("发送范围预览（当前画板全部卡片）", "All cards on this board")}
            </strong>
            <div className="yj-pop-head-right">
              <span className="yj-mono yj-meta-muted">
                {scopeSnapshot.totalChars.toLocaleString()} /{" "}
                {scopeSnapshot.maxChars.toLocaleString()} {tr("字", "chars")}
              </span>
              <button
                type="button"
                className="yj-btn-soft-pill yj-btn-close-sm"
                onClick={() => onSetPopover(null)}
                aria-label={tr("关闭预览", "Close preview")}
              >
                <X size={11} strokeWidth={1.75} />
              </button>
            </div>
          </div>
          <div className="yj-budget-bar">
            <div
              className="yj-budget-fill"
              style={{
                width: `${Math.min(100, Math.round((scopeSnapshot.totalChars / scopeSnapshot.maxChars) * 100))}%`,
              }}
            />
          </div>
          <div className="yj-chips-wrap">
            {scopeSnapshot.cards.length > 0 ? (
              scopeSnapshot.cards.map((c) => (
                <span key={c.placementId} className="yj-ctx-chip">
                  <button
                    type="button"
                    className="yj-ctx-chip-title"
                    onClick={() => onPulsePlacement(c.placementId)}
                    title={tr("点击定位画布卡片", "Find this card on the canvas")}
                  >
                    {c.title}
                  </button>
                  {c.kind === "image" && (
                    <span className="yj-img-count-pill">{tr("图", "Img")}</span>
                  )}
                </span>
              ))
            ) : (
              <span className="yj-meta-muted">{tr("当前画板暂无内容卡片", "No cards on this board")}</span>
            )}
          </div>
          {scopeSnapshot.truncatedCount > 0 && (
            <div className="yj-meta-muted">
              {tr(`已按 ${maxContextChars} 字上限截断 ${scopeSnapshot.truncatedCount} 张超出卡片。`, `Cards trimmed to fit the ${maxContextChars} character limit · ${scopeSnapshot.truncatedCount}`)}
            </div>
          )}
          <div className="yj-pop-meta-row">
            <span>{tr("通道：", "Via ")}{scopeSnapshot.destinationLabel}</span>
            <span>
              {scopeSnapshot.reusePersona
                ? tr("R15：仅当前画板 · 可结合个人偏好", "This board and personal preferences")
                : tr("R15：仅当前画板（禁用偏好）", "This board only")}
            </span>
          </div>
        </div>
      )}

      {popover === "slash" && (
        <div className="yj-cn-popover" role="menu" aria-label={tr("画布常用提问", "Quick prompts")}>
          <div className="yj-pop-head">
            <span className="yj-meta-muted">{tr("画布常用提问", "Quick prompts")}</span>
            <button
              type="button"
              className="yj-btn-soft-pill yj-btn-close-sm"
              onClick={() => onSetPopover(null)}
              aria-label={tr("关闭指令菜单", "Close prompt menu")}
            >
              <X size={11} strokeWidth={1.75} />
            </button>
          </div>
          {SLASH_PROMPTS.map((sp) => (
            <button
              key={sp.title}
              type="button"
              role="menuitem"
              className="yj-slash-row"
              onClick={() => void onSend(sp.question)}
            >
              <strong>{sp.title}</strong>
              <span>{sp.desc}</span>
            </button>
          ))}
        </div>
      )}

      {mentionOpen && (
        <div
          className="yj-cn-popover yj-mention-popover"
          role="listbox"
          aria-label={tr("提及画布卡片", "Mention a card")}
        >
          <div className="yj-pop-head">
            <span className="yj-meta-muted">{tr("选择要 @ 聚焦的画布卡片", "Choose a card to mention")}</span>
            <span className="yj-mono yj-meta-muted">{tr("Enter 确认", "Enter to select")}</span>
          </div>
          {filteredMentions.map((c, idx) => (
            <button
              key={c.placementId}
              type="button"
              role="option"
              aria-selected={idx === activeMentionIdx}
              className={`yj-mention-row ${idx === activeMentionIdx ? "active" : ""}`}
              onMouseDown={(e) => {
                e.preventDefault();
                applyMention(c.title);
              }}
            >
              <span className="yj-mention-title">{c.title}</span>
              <span className="yj-meta-muted">{c.kind}</span>
            </button>
          ))}
        </div>
      )}

      <div className="yj-cn-composer-card">
        <div className="yj-cn-card-top-band">
          <div className="yj-chips-wrap">
            {scopeSnapshot.scopeMode === "selected" ? (
              <>
                <span className="yj-scope-pill selected">
                  <Crosshair size={12} strokeWidth={1.75} />
                  <span>{tr("正在看选中：", "Selected ")}</span>
                </span>
                {inlineChips.map((c) => (
                  <span key={c.placementId} className="yj-ctx-chip">
                    <button
                      type="button"
                      className="yj-ctx-chip-title"
                      onClick={() => onPulsePlacement(c.placementId)}
                      title={tr("点击定位画布卡片", "Find this card on the canvas")}
                    >
                      {c.title}
                    </button>
                  </span>
                ))}
                {extraCount > 0 && (
                  <span className="yj-meta-muted">+{extraCount} {tr("项", "more")}</span>
                )}
                {pendingImageCount > 0 && (
                  <span className="yj-img-count-pill">{imageCountLabel(pendingImageCount)}</span>
                )}
                <button
                  type="button"
                  className="yj-scope-clear-btn"
                  onClick={onClearSelection}
                  title={tr("取消选中，自动改回参阅整个当前画板", "Clear selection and use the whole board")}
                >
                  {tr("放开", "Clear")}
                </button>
              </>
            ) : (
              <>
                <span className="yj-scope-pill board">
                  <Eye size={12} strokeWidth={1.75} />
                  <span>
                    {tr(`未单选 · 自动参阅本画板（${scopeSnapshot.cards.length} 张卡）`, `Whole board (${scopeSnapshot.cards.length})`)}
                  </span>
                </span>
                {pendingImageCount > 0 && (
                  <span className="yj-img-count-pill">{imageCountLabel(pendingImageCount)}</span>
                )}
              </>
            )}
          </div>
          <div className="yj-band-actions">
            <button
              type="button"
              className={`yj-btn-soft-pill yj-btn-icon-sm ${popover === "scope" ? "active" : ""}`}
              title={tr("发送范围预览", "Preview context")}
              aria-label={tr("发送范围预览", "Preview context")}
              onClick={() =>
                onSetPopover(popover === "scope" ? null : "scope")
              }
            >
              <SlidersHorizontal size={11} strokeWidth={1.75} />
            </button>
            <button
              type="button"
              className="yj-btn-soft-pill yj-btn-icon-sm"
              title={tr("新建会话", "Start new chat")}
              aria-label={tr("新会话", "New chat")}
              disabled={streaming}
              onClick={() => void onCreateThread()}
            >
              <Plus size={12} strokeWidth={1.75} />
            </button>
          </div>
        </div>

        <textarea
          ref={taRef}
          className="yj-cn-ta"
          maxLength={MAX_COMPOSER_CHARS}
          aria-label={tr("向 AI 控制台提问", "Ask the AI assistant")}
          placeholder={(getUiLanguage() === "en" ? `Ask ${activeBrand} about this board. Enter to send, Shift+Enter for a new line, @ to mention a card…` : `围绕当前画布向 ${activeBrand} 提问（Enter 发送 · Shift+Enter 换行 · @ 提及卡片）...`)}
          value={localDraft}
          onChange={(e) => {
            const raw = e.target.value;
            const val = raw.length > MAX_COMPOSER_CHARS ? raw.slice(0, MAX_COMPOSER_CHARS) : raw;
            setLocalDraft(val);
            setCursorPos(Math.min(e.target.selectionStart ?? val.length, val.length));
            setMentionIdx(0);
            setMentionDismissed(false);
            scheduleDraftSync(val);
          }}
          onBlur={() => syncDraftNow(localDraft)}
          onClick={(e) => {
            setCursorPos(e.currentTarget.selectionStart ?? 0);
          }}
          onKeyUp={(e) => {
            if (
              e.key !== "ArrowUp" &&
              e.key !== "ArrowDown" &&
              e.key !== "Escape" &&
              e.key !== "Enter"
            ) {
              setCursorPos(e.currentTarget.selectionStart ?? 0);
            }
          }}
          onKeyDown={(e) => {
            if (mentionOpen) {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setMentionIdx((i) => (i + 1) % filteredMentions.length);
                return;
              }
              if (e.key === "ArrowUp") {
                e.preventDefault();
                setMentionIdx(
                  (i) => (i - 1 + filteredMentions.length) % filteredMentions.length,
                );
                return;
              }
              if (
                (e.key === "Enter" || e.key === "Tab") &&
                !e.nativeEvent.isComposing
              ) {
                e.preventDefault();
                applyMention(filteredMentions[activeMentionIdx].title);
                return;
              }
              if (e.key === "Escape") {
                e.preventDefault();
                setMentionDismissed(true);
                return;
              }
            }
            if (
              e.key === "Enter" &&
              !e.shiftKey &&
              !e.nativeEvent.isComposing
            ) {
              e.preventDefault();
              submitComposer();
            }
          }}
        />

        <div className="yj-cn-card-bottom-bar">
          <div className="yj-cn-bar-left">
            <button
              type="button"
              className={`yj-btn-soft-pill ${popover === "slash" ? "active" : ""}`}
              onClick={() =>
                onSetPopover(popover === "slash" ? null : "slash")
              }
            >
              <Slash size={11} strokeWidth={1.75} />
              <span>{tr("指令", "Prompts")}</span>
            </button>
            <span className="yj-mono yj-meta-muted">
              {formatK(scopeSnapshot.totalChars)}/{maxContextChars / 1000}k
            </span>
          </div>
          {streaming ? (
            <button
              type="button"
              className="yj-btn-stop"
              onClick={onCancelStream}
            >
              <Square size={11} strokeWidth={1.75} />
              <span>{tr("停止", "Stop")}</span>
            </button>
          ) : (
            <button
              type="button"
              className="yj-btn-send"
              disabled={!localDraft.trim()}
              onClick={submitComposer}
            >
              <Send size={12} strokeWidth={1.75} />
              <span>{tr("发送", "Send")}</span>
            </button>
          )}
        </div>
      </div>

      <ConsoleWhisperFooter
        bordered={false}
        statusIsOffline={statusIsOffline}
        statusText={statusText}
        onOpenSystem={onOpenSystem}
      />
    </div>
  );
});
