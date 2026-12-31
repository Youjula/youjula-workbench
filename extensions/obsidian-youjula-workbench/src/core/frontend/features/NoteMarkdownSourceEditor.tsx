// yj-patch: uiLanguage:NoteMarkdownSourceEditor
import { uiText } from "../../../shared/index.ts";
// yj-patch: features/NoteMarkdownSourceEditor.tsx:tableSourceEditor
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Table2 } from "lucide-react";
import type { Card } from "../../shared/domain/model";
import {
  peekCardDraft,
  shallowEqual,
  useWorkspaceHandle,
  useWorkspaceSelector,
} from "../application/context";

const EDIT_DEBOUNCE_MS = 180;
const SAVE_DEBOUNCE_MS = 800;

export function NoteMarkdownSourceEditor({
  card,
  expanded = false,
  onFinish,
}: {
  card: Card;
  expanded?: boolean;
  onFinish?: () => void;
}) {
  const w = useWorkspaceHandle();
  const { writable, draftValue } = useWorkspaceSelector(
    (ws) => ({
      writable: ws.writable,
      draftValue: peekCardDraft(ws, card).value,
    }),
    shallowEqual,
  );
  const editable = writable && !card.versionId;

  const [text, setText] = useState(draftValue);
  const textRef = useRef(text);
  textRef.current = text;
  const lastLocalMdRef = useRef(draftValue);
  const pendingEditRef = useRef(false);
  const editTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cardRef = useRef(card);
  cardRef.current = card;
  const editableRef = useRef(editable);
  editableRef.current = editable;
  const onFinishRef = useRef(onFinish);
  onFinishRef.current = onFinish;
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const flushPendingEdit = useCallback((): boolean => {
    if (editTimerRef.current) {
      clearTimeout(editTimerRef.current);
      editTimerRef.current = null;
    }
    if (!pendingEditRef.current || !editableRef.current) {
      pendingEditRef.current = false;
      return false;
    }
    pendingEditRef.current = false;
    const nextMd = textRef.current;
    if (nextMd === lastLocalMdRef.current) return false;
    lastLocalMdRef.current = nextMd;
    w.edit(cardRef.current, nextMd);
    return true;
  }, [w]);

  const scheduleSave = useCallback(() => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      saveTimerRef.current = null;
      void w.saveSource(cardRef.current);
    }, SAVE_DEBOUNCE_MS);
  }, [w]);

  const handleChange = (nextVal: string) => {
    setText(nextVal);
    textRef.current = nextVal;
    if (!editableRef.current) return;
    pendingEditRef.current = true;
    if (editTimerRef.current) clearTimeout(editTimerRef.current);
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    // Leading dirty flush mirrors NoteRichEditor so rapid Escape/close never drops edits
    if (!w.draft(cardRef.current).dirty) {
      editTimerRef.current = null;
      if (flushPendingEdit() || w.draft(cardRef.current).dirty) {
        scheduleSave();
      }
      return;
    }
    editTimerRef.current = setTimeout(() => {
      editTimerRef.current = null;
      if (flushPendingEdit() || w.draft(cardRef.current).dirty) {
        scheduleSave();
      }
    }, EDIT_DEBOUNCE_MS);
  };

  useEffect(() => {
    if (draftValue === lastLocalMdRef.current) return;
    if (editTimerRef.current) {
      clearTimeout(editTimerRef.current);
      editTimerRef.current = null;
    }
    pendingEditRef.current = false;
    lastLocalMdRef.current = draftValue;
    textRef.current = draftValue;
    setText(draftValue);
  }, [draftValue]);

  useLayoutEffect(() => {
    if (!editable) return;
    const applyFocus = () => {
      const el = textareaRef.current;
      if (!el) return;
      if (document.activeElement !== el) {
        el.focus({ preventScroll: true });
      }
      if (!expanded) {
        const end = el.value.length;
        el.setSelectionRange(end, end);
      }
    };
    applyFocus();
    const frame = requestAnimationFrame(applyFocus);
    return () => cancelAnimationFrame(frame);
  }, [editable, expanded]);

  useEffect(() => {
    return () => {
      flushPendingEdit();
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      if (w.draft(cardRef.current).dirty) {
        void w.saveSource(cardRef.current);
      }
    };
  }, [w, flushPendingEdit]);

  const flushAndExit = useCallback(() => {
    flushPendingEdit();
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    if (w.draft(cardRef.current).dirty) {
      void w.saveSource(cardRef.current);
    }
    onFinishRef.current?.();
  }, [w, flushPendingEdit]);

  const flushAndExitRef = useRef(flushAndExit);
  flushAndExitRef.current = flushAndExit;

  // Match LiveFrameBody InlineSourceEditor: capture on window so Obsidian Scope
  // does not swallow Escape / Ctrl+Enter before React's root sees the keydown.
  useEffect(() => {
    const onWindowKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || document.activeElement !== textareaRef.current) return;
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        flushAndExitRef.current();
      } else if (e.key === "Escape" && onFinishRef.current) {
        e.preventDefault();
        e.stopPropagation();
        flushAndExitRef.current();
      }
    };
    window.addEventListener("keydown", onWindowKeyDown, true);
    return () => window.removeEventListener("keydown", onWindowKeyDown, true);
  }, []);

  return (
    <div
      className={
        expanded
          ? "yj-note-dialog-editor yj-note-source-dialog"
          : "yj-note-editor-wrap yj-note-source-wrap nodrag nopan"
      }
      aria-label={uiText("源码编辑 ") + card.title}
      onKeyDownCapture={(e) => {
        if (e.nativeEvent.isComposing) return;
        if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
          e.preventDefault();
          e.stopPropagation();
          flushAndExit();
          return;
        }
        if (e.key === "Escape" && onFinishRef.current) {
          e.preventDefault();
          e.stopPropagation();
          flushAndExit();
        }
      }}
    >
      <div
        className="yj-note-source-bar"
        onMouseDown={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
      >
        <Table2 size={12} strokeWidth={1.9} />
        <span>{uiText("含 Markdown 表格 · 已切至源码模式以保护表格结构")}</span>
      </div>
      <textarea
        ref={textareaRef}
        className="yj-note-source-textarea nodrag nopan"
        readOnly={!editable}
        spellCheck={false}
        value={text}
        aria-label={uiText("编辑含表格的 Markdown 正文")}
        onPointerDown={(e) => e.stopPropagation()}
        onMouseDown={(e) => e.stopPropagation()}
        onChange={(e) => handleChange(e.target.value)}
        onBlur={() => {
          if (onFinishRef.current) {
            flushAndExit();
          } else {
            flushPendingEdit();
            if (w.draft(cardRef.current).dirty) {
              void w.saveSource(cardRef.current);
            }
          }
        }}
      />
    </div>
  );
}
