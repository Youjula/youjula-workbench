import { viewFrame } from "../application/viewWindow";
// yj-patch: uiLanguage:NoteFormatPopovers
import { tr, uiText } from "../../../shared/index.ts";
// yj-patch: features/NoteFormatPopovers.tsx:richPopovers
import { useLayoutEffect, useRef, useState, type MouseEvent } from "react";
import type { Editor } from "@tiptap/react";
import {
  NOTE_HIGHLIGHT_COLORS,
  NOTE_TEXT_COLORS,
  isSafeRichColor,
  isSafeRichHref,
} from "../../shared/domain/noteRichText";

export function NoteStylePopover({
  editor,
  popoverSide,
  onKeepFocus,
}: {
  editor: Editor;
  popoverSide: "left" | "right";
  onKeepFocus: (e: MouseEvent) => void;
}) {
  const colorName = (name: string) => tr(name, ({
    默认: "Default", 中灰: "Gray", 红色: "Red", 橙色: "Orange", 绿色: "Green", 蓝色: "Blue",
    紫色: "Purple", 无高亮: "None", 黄色: "Yellow", 粉色: "Pink",
  } as Record<string, string>)[name] ?? name);
  const currentColor =
    isSafeRichColor(String(editor.getAttributes("textStyle").color ?? "")) ?? "";
  const currentHighlight =
    isSafeRichColor(String(editor.getAttributes("highlight").color ?? "")) ?? "";
  const isDefaultHighlight =
    editor.isActive("highlight") && !editor.getAttributes("highlight").color;

  return (
    <div
      className={`yj-note-popover side-${popoverSide}`}
      role="dialog"
      aria-label={uiText("段落与文字颜色")}
    >
      <div className="yj-np-section-title">{uiText("段落与块级格式")}</div>
      <div className="yj-np-block-grid">
        <button
          type="button"
          className={`yj-np-block-btn ${
            !editor.isActive("heading") &&
            !editor.isActive("blockquote") &&
            !editor.isActive("codeBlock")
              ? "active"
              : ""
          }`}
          onMouseDown={onKeepFocus}
          onClick={() => editor.chain().focus().setParagraph().run()}
        >
          {uiText("正文")}
        </button>
        <button
          type="button"
          className={`yj-np-block-btn ${editor.isActive("heading", { level: 1 }) ? "active" : ""}`}
          onMouseDown={onKeepFocus}
          onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()}
        >
          {uiText("H1 标题")}
        </button>
        <button
          type="button"
          className={`yj-np-block-btn ${editor.isActive("heading", { level: 2 }) ? "active" : ""}`}
          onMouseDown={onKeepFocus}
          onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
        >
          {uiText("H2 标题")}
        </button>
        <button
          type="button"
          className={`yj-np-block-btn ${editor.isActive("heading", { level: 3 }) ? "active" : ""}`}
          onMouseDown={onKeepFocus}
          onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()}
        >
          {uiText("H3 标题")}
        </button>
        <button
          type="button"
          className={`yj-np-block-btn ${editor.isActive("blockquote") ? "active" : ""}`}
          onMouseDown={onKeepFocus}
          onClick={() => editor.chain().focus().toggleBlockquote().run()}
        >
          {uiText("引用")}
        </button>
        <button
          type="button"
          className={`yj-np-block-btn ${editor.isActive("codeBlock") ? "active" : ""}`}
          onMouseDown={onKeepFocus}
          onClick={() => editor.chain().focus().toggleCodeBlock().run()}
        >
          {uiText("代码块")}
        </button>
      </div>

      <div className="yj-np-section-title">{uiText("文字颜色")}</div>
      <div className="yj-np-swatch-row">
        {NOTE_TEXT_COLORS.map((sw) => {
          const active = sw.value === currentColor;
          return (
            <button
              key={sw.label}
              type="button"
              title={colorName(sw.label)}
              aria-label={uiText("文字颜色：{}", colorName(sw.label))}
              className={`yj-np-swatch ${sw.value === "" ? "is-reset" : ""} ${active ? "active" : ""}`}
              style={sw.value ? { backgroundColor: sw.value } : undefined}
              onMouseDown={onKeepFocus}
              onClick={() => {
                if (!sw.value) editor.chain().focus().unsetColor().run();
                else editor.chain().focus().setColor(sw.value).run();
              }}
            />
          );
        })}
      </div>

      <div className="yj-np-section-title">{uiText("背景高亮")}</div>
      <div className="yj-np-swatch-row">
        {NOTE_HIGHLIGHT_COLORS.map((sw) => {
          const active =
            sw.value === ""
              ? !editor.isActive("highlight")
              : sw.value === "#fef08a"
                ? currentHighlight === "#fef08a" || isDefaultHighlight
                : currentHighlight === sw.value;
          return (
            <button
              key={sw.label}
              type="button"
              title={colorName(sw.label)}
              aria-label={uiText("背景高亮：{}", colorName(sw.label))}
              className={`yj-np-swatch ${sw.value === "" ? "is-reset" : ""} ${active ? "active" : ""}`}
              style={sw.value ? { backgroundColor: sw.value } : undefined}
              onMouseDown={onKeepFocus}
              onClick={() => {
                if (!sw.value) editor.chain().focus().unsetHighlight().run();
                else editor.chain().focus().toggleHighlight({ color: sw.value }).run();
              }}
            />
          );
        })}
      </div>
    </div>
  );
}

export function NoteLinkPopover({
  editor,
  popoverSide,
  onKeepFocus,
  onClose,
}: {
  editor: Editor;
  popoverSide: "left" | "right";
  onKeepFocus: (e: MouseEvent) => void;
  onClose: () => void;
}) {
  const linkInputRef = useRef<HTMLInputElement>(null);
  const [linkUrl, setLinkUrl] = useState("");
  const [linkError, setLinkError] = useState("");

  useLayoutEffect(() => {
    const currentHref = String(editor.getAttributes("link").href ?? "");
    setLinkUrl(currentHref);
    setLinkError("");
    return viewFrame(linkInputRef.current, () => linkInputRef.current?.focus());
  }, [editor]);

  const applyLink = () => {
    const safe = isSafeRichHref(linkUrl);
    if (!safe) {
      setLinkError(uiText("仅支持 http(s)://、mailto:、# 或 / 链接"));
      return;
    }
    setLinkError("");
    editor.chain().focus().extendMarkRange("link").setLink({ href: safe }).run();
    onClose();
  };

  return (
    <div
      className={`yj-note-popover side-${popoverSide}`}
      role="dialog"
      aria-label={uiText("编辑链接")}
    >
      <div className="yj-np-section-title">{uiText("链接地址")}</div>
      <form
        className="yj-np-link-form"
        onSubmit={(e) => {
          e.preventDefault();
          applyLink();
        }}
      >
        <input
          ref={linkInputRef}
          className="yj-np-link-input"
          aria-label={uiText("链接地址")}
          placeholder="https://..."
          value={linkUrl}
          onChange={(e) => {
            setLinkUrl(e.target.value);
            if (linkError) setLinkError("");
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              onClose();
              editor.commands.focus();
            }
          }}
        />
        {linkError && <div className="yj-np-link-err">{linkError}</div>}
        <div className="yj-np-link-actions">
          <button
            type="submit"
            className="yj-np-link-apply"
            onMouseDown={onKeepFocus}
          >
            {uiText("应用")}
          </button>
          {editor.isActive("link") && (
            <button
              type="button"
              className="yj-np-link-remove"
              onMouseDown={onKeepFocus}
              onClick={() => {
                editor.chain().focus().unsetLink().run();
                onClose();
              }}
            >
              {uiText("移除")}
            </button>
          )}
        </div>
      </form>
    </div>
  );
}
