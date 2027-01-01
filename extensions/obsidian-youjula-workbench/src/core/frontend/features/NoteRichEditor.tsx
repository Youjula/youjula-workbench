import { viewTimeout, viewWindow } from "../application/viewWindow";
// yj-patch: uiLanguage:NoteRichEditor
import { uiText } from "../../../shared/index.ts";
// yj-patch: features/NoteRichEditor.tsx:tiptapEditor
import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import { Mark, mergeAttributes } from "@tiptap/core";
import { UndoRedo } from "@tiptap/extensions";
import Document from "@tiptap/extension-document";
import Paragraph from "@tiptap/extension-paragraph";
import Text from "@tiptap/extension-text";
import Blockquote from "@tiptap/extension-blockquote";
import Bold from "@tiptap/extension-bold";
import Code from "@tiptap/extension-code";
import CodeBlock from "@tiptap/extension-code-block";
import HardBreak from "@tiptap/extension-hard-break";
import Heading from "@tiptap/extension-heading";
import HorizontalRule from "@tiptap/extension-horizontal-rule";
import Italic from "@tiptap/extension-italic";
import Strike from "@tiptap/extension-strike";
import Underline from "@tiptap/extension-underline";
import {
  BulletList,
  ListItem,
  ListKeymap,
  OrderedList,
  TaskItem,
  TaskList,
} from "@tiptap/extension-list";
import { Color, TextStyle } from "@tiptap/extension-text-style";
import Highlight from "@tiptap/extension-highlight";

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    link: {
      setLink: (attributes: { href: string }) => ReturnType;
      unsetLink: () => ReturnType;
    };
  }
}
import { hostPortalRoot } from "../../../shared/index.ts";
import type { Card } from "../../shared/domain/model";
import {
  hasMarkdownTable,
  isSafeRichColor,
  isSafeRichHref,
  markdownToRichHtml,
  type RichDocNode,
} from "../../shared/domain/noteRichText";
import { tiptapDocToMarkdown } from "../../shared/domain/noteRichTextSerialize";
// yj-patch: features/NoteRichEditor.tsx:selectorDecouple
import {
  peekCardDraft,
  shallowEqual,
  useWorkspaceHandle,
  useWorkspaceSelector,
} from "../application/context";
import { NoteFormatToolbar } from "./NoteFormatToolbar";

// yj-patch: NoteRichEditor:debouncedEditAndMemo
const EDIT_DEBOUNCE_MS = 180;
const SAVE_DEBOUNCE_MS = 800;

// yj-patch: NoteRichEditor:highlightForeground
// TipTap's inline color: inherit would override the dark ink on light highlights.
const NoteHighlight = Highlight.extend({
  renderHTML({ HTMLAttributes }) {
    const color = isSafeRichColor(String(HTMLAttributes["data-color"] ?? ""));
    return ["mark", color ? { "data-color": color, style: `background-color: ${color}` } : {}, 0];
  },
});

// yj-patch: NoteRichEditor:explicitTiptapAndSafeLink
const SafeLink = Mark.create({
  name: "link",
  priority: 1000,
  keepOnSplit: false,
  inclusive: false,
  addAttributes() {
    return {
      href: { default: null },
      target: { default: "_blank" },
      rel: { default: "noopener noreferrer" },
    };
  },
  parseHTML() {
    return [
      {
        tag: "a[href]",
        getAttrs: (dom) => {
          const href = isSafeRichHref(dom.getAttribute("href") ?? "");
          return href ? { href } : false;
        },
      },
    ];
  },
  renderHTML({ HTMLAttributes }) {
    const href = isSafeRichHref(String(HTMLAttributes.href ?? ""));
    if (!href) return ["span", 0];
    return [
      "a",
      mergeAttributes(
        { rel: "noopener noreferrer", target: "_blank" },
        HTMLAttributes,
        { href },
      ),
      0,
    ];
  },
  addCommands() {
    return {
      setLink:
        (attrs) =>
        ({ commands }) => {
          const href = isSafeRichHref(attrs.href);
          if (!href) return false;
          return commands.setMark(this.name, { href });
        },
      unsetLink:
        () =>
        ({ commands }) =>
          commands.unsetMark(this.name, { extendEmptyMarkRange: true }),
    };
  },
});

export function NoteRichEditor({
  card,
  expanded = false,
  onFinish,
  onExternalTableDetected,
}: {
  card: Card;
  expanded?: boolean;
  onFinish?: () => void;
  onExternalTableDetected?: () => void;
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

  const [popover, setPopover] = useState<"style" | "link" | null>(null);
  const [, forceToolbarSync] = useReducer((x: number) => x + 1, 0);

  const wrapperRef = useRef<HTMLDivElement>(null);
  const editTimerRef = useRef<(() => void) | null>(null);
  const timerRef = useRef<(() => void) | null>(null);
  const pendingEditRef = useRef(false);
  const editorRef = useRef<Editor | null>(null);
  const baselineDocMdRef = useRef<string | null>(null);
  const lastLocalMdRef = useRef<string>(draftValue);
  const initialDraftRef = useRef<string>(draftValue);
  const onFinishRef = useRef(onFinish);
  onFinishRef.current = onFinish;
  const onExternalTableRef = useRef(onExternalTableDetected);
  onExternalTableRef.current = onExternalTableDetected;
  const cardRef = useRef(card);
  cardRef.current = card;
  const editableRef = useRef(editable);
  editableRef.current = editable;

  const initialHtml = useMemo(
    () => markdownToRichHtml(initialDraftRef.current),
    [],
  );

  const extensions = useMemo(
    () => [
      Document,
      Paragraph,
      Text,
      Blockquote,
      Bold,
      Code,
      CodeBlock,
      HardBreak,
      Heading.configure({ levels: [1, 2, 3] }),
      HorizontalRule,
      Italic,
      Strike,
      Underline,
      BulletList,
      OrderedList,
      ListItem,
      ListKeymap,
      UndoRedo,
      SafeLink,
      TextStyle,
      Color,
      NoteHighlight.configure({ multicolor: true }),
      TaskList,
      TaskItem.configure({ nested: true }),
    ],
    [],
  );

  const flushPendingEdit = useCallback((): boolean => {
    if (editTimerRef.current) {
      editTimerRef.current();
      editTimerRef.current = null;
    }
    const ed = editorRef.current;
    if (!pendingEditRef.current || !ed || ed.isDestroyed || !editableRef.current) {
      pendingEditRef.current = false;
      return false;
    }
    pendingEditRef.current = false;
    const nextMd = tiptapDocToMarkdown(ed.getJSON() as RichDocNode);
    if (baselineDocMdRef.current !== null && nextMd === baselineDocMdRef.current) {
      return false;
    }
    baselineDocMdRef.current = nextMd;
    lastLocalMdRef.current = nextMd;
    w.edit(cardRef.current, nextMd);
    return true;
  }, [w]);

  const editor = useEditor({
    immediatelyRender: true,
    editable,
    content: initialHtml,
    extensions,
    onCreate: ({ editor: ed }) => {
      editorRef.current = ed;
      baselineDocMdRef.current = tiptapDocToMarkdown(ed.getJSON() as RichDocNode);
      lastLocalMdRef.current = draftValue;
      if (editable) {
        viewWindow(ed.view.dom).requestAnimationFrame(() => {
          if (!ed.isDestroyed) ed.commands.focus(expanded ? "start" : "end");
        });
      }
    },
    // yj-patch: NoteRichEditor:leadingDirtyFlush
    onUpdate: ({ editor: ed, transaction }) => {
      if (!transaction.docChanged || !editable) return;
      editorRef.current = ed;
      pendingEditRef.current = true;
      editTimerRef.current?.();
      timerRef.current?.();
      if (!w.draft(cardRef.current).dirty) {
        editTimerRef.current = null;
        const edited = flushPendingEdit();
        if (!edited && !w.draft(cardRef.current).dirty) return;
        timerRef.current = viewTimeout(wrapperRef.current, () => {
          timerRef.current = null;
          void w.saveSource(cardRef.current);
        }, SAVE_DEBOUNCE_MS);
        return;
      }
      editTimerRef.current = viewTimeout(wrapperRef.current, () => {
        editTimerRef.current = null;
        const edited = flushPendingEdit();
        if (!edited && !w.draft(cardRef.current).dirty) return;
        timerRef.current?.();
        timerRef.current = viewTimeout(wrapperRef.current, () => {
          timerRef.current = null;
          void w.saveSource(cardRef.current);
        }, SAVE_DEBOUNCE_MS);
      }, EDIT_DEBOUNCE_MS);
    },
  });
  editorRef.current = editor;

  useEffect(() => {
    if (!editor) return;
    editor.setEditable(editable);
  }, [editor, editable]);

  useEffect(() => {
    if (!editor) return;
    const sync = () => forceToolbarSync();
    editor.on("transaction", sync);
    return () => {
      editor.off("transaction", sync);
    };
  }, [editor]);

  // yj-patch: NoteRichEditor:externalTableGuard
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    if (draftValue === lastLocalMdRef.current) return;
    if (editTimerRef.current) {
      editTimerRef.current();
      editTimerRef.current = null;
    }
    pendingEditRef.current = false;
    lastLocalMdRef.current = draftValue;
    if (hasMarkdownTable(draftValue) && onExternalTableRef.current) {
      onExternalTableRef.current();
      return;
    }
    editor.commands.setContent(markdownToRichHtml(draftValue), { emitUpdate: false });
    baselineDocMdRef.current = tiptapDocToMarkdown(editor.getJSON() as RichDocNode);
  }, [draftValue, editor]);

  useEffect(() => {
    return () => {
      flushPendingEdit();
      if (timerRef.current) {
        timerRef.current();
        timerRef.current = null;
      }
      if (w.draft(cardRef.current).dirty) {
        void w.saveSource(cardRef.current);
      }
    };
  }, [w, flushPendingEdit]);

  const flushAndExit = () => {
    flushPendingEdit();
    if (timerRef.current) {
      timerRef.current();
      timerRef.current = null;
    }
    void w.saveSource(cardRef.current);
    setPopover(null);
    onFinishRef.current?.();
  };

  const isInsideEditorOrToolbar = (target: EventTarget | null): boolean => {
    const view = viewWindow(wrapperRef.current);
    if (!(target instanceof view.Node)) return false;
    if (wrapperRef.current?.contains(target)) return true;
    // yj-patch: NoteRichEditor:multiToolbarQuery
    const toolbarEls = hostPortalRoot(wrapperRef.current).querySelectorAll<HTMLElement>(
      `[data-yj-note-toolbar="${CSS.escape(card.id)}"]`,
    );
    return Array.from(toolbarEls).some((el) => el.contains(target));
  };

  const handleBlurGuard = (relatedTarget: EventTarget | null) => {
    if (isInsideEditorOrToolbar(relatedTarget)) return;
    const view = viewWindow(wrapperRef.current);
    view.requestAnimationFrame(() => {
      if (!wrapperRef.current || isInsideEditorOrToolbar(view.document.activeElement)) return;
      flushAndExit();
    });
  };

  const editorContentEl = (
    <div
      ref={wrapperRef}
      className={expanded ? "yj-note-dialog-editor" : "yj-note-editor-wrap nodrag nopan"}
      aria-label={uiText("编辑 ") + card.title}
      onKeyDownCapture={(e) => {
        if (e.nativeEvent.isComposing || e.key !== "Escape") return;
        if (popover !== null) {
          e.preventDefault();
          e.stopPropagation();
          setPopover(null);
          editor?.commands.focus();
          return;
        }
        if (onFinishRef.current) {
          e.preventDefault();
          e.stopPropagation();
          flushAndExit();
        }
      }}
      onBlurCapture={(e) => handleBlurGuard(e.relatedTarget)}
    >
      {expanded && editor && editable && (
        <NoteFormatToolbar
          editor={editor}
          cardId={card.id}
          mode="dialog-inline"
          popover={popover}
          onSetPopover={setPopover}
          onBlurGuard={handleBlurGuard}
        />
      )}
      <div className={expanded ? "yj-note-dialog-scroll" : "yj-note-scroll-area"}>
        <EditorContent editor={editor} className="yj-note-tiptap nodrag nopan" />
      </div>
      {!expanded && editor && editable && (
        <NoteFormatToolbar
          editor={editor}
          cardId={card.id}
          mode="canvas-portal"
          popover={popover}
          onSetPopover={setPopover}
          onBlurGuard={handleBlurGuard}
        />
      )}
    </div>
  );

  return editorContentEl;
}
