// yj-patch: uiLanguage:useLiveFrameInlineEdit
import { uiText } from "../../../shared/index.ts";
// yj-patch: features/useLiveFrameInlineEdit.ts:inlineSourceEdit
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { hostWriteVaultText } from "../../../shared/index.ts";
import type { LiveFrameFormat } from "../../shared/domain/liveFrame";
import { useNodeMode } from "./nodes/NodeShell";

/**
 * In-place raw source quick-edit hook for `.md` and `.txt` embedded files.
 * Writes directly to the underlying Vault path without injecting plugin frontmatter
 * or card markers, while syncing node toolbar visibility via `useNodeMode`.
 */
export function useLiveFrameInlineEdit({
  filePath,
  format,
  editable,
  expanded,
  missing,
  tooLargeBytes,
  content,
  rootElRef,
  onFail,
}: {
  filePath: string;
  format: LiveFrameFormat;
  editable: boolean;
  expanded: boolean;
  missing: boolean;
  tooLargeBytes: number | null;
  content: string | null;
  rootElRef: RefObject<HTMLDivElement | null>;
  onFail: (err: unknown) => void;
}) {
  const { setMode } = useNodeMode();
  const [editing, setEditing] = useState(false);
  const [draftText, setDraftText] = useState("");
  const [saving, setSaving] = useState(false);

  const editingRef = useRef(editing);
  editingRef.current = editing;
  const draftTextRef = useRef(draftText);
  draftTextRef.current = draftText;
  const contentRef = useRef(content);
  contentRef.current = content;
  const baselineRef = useRef<{ path: string; text: string } | null>(null);
  const savingRef = useRef(false);

  const canInlineEdit =
    (format === "md" || format === "txt") &&
    editable &&
    !missing &&
    tooLargeBytes === null &&
    content !== null &&
    Boolean(filePath);

  useEffect(() => {
    setEditing(false);
    setSaving(false);
    savingRef.current = false;
    baselineRef.current = null;
    if (!expanded) setMode("view");
  }, [filePath, expanded, setMode]);

  useEffect(() => {
    if (!expanded) {
      setMode(editing ? "edit-body" : "view");
    }
  }, [editing, expanded, setMode]);

  useEffect(() => {
    if (!canInlineEdit && editingRef.current) {
      baselineRef.current = null;
      setEditing(false);
    }
  }, [canInlineEdit]);

  const startEdit = useCallback(() => {
    if (!canInlineEdit || savingRef.current) return;
    const base = contentRef.current ?? "";
    baselineRef.current = { path: filePath, text: base };
    setDraftText(base);
    setEditing(true);
  }, [canInlineEdit, filePath]);

  const cancelEdit = useCallback(() => {
    if (savingRef.current) return;
    editingRef.current = false;
    baselineRef.current = null;
    setEditing(false);
  }, []);

  const commitEdit = useCallback(async () => {
    if (!editingRef.current || savingRef.current) return;
    const base = baselineRef.current;
    const nextText = draftTextRef.current;
    if (!filePath || !base || base.path !== filePath || nextText === base.text) {
      editingRef.current = false;
      baselineRef.current = null;
      setEditing(false);
      return;
    }
    if (contentRef.current !== null && contentRef.current !== base.text) {
      onFail(
        Error(uiText("原文件刚被外部更新，为防覆盖未写入；请先复制你的改动再按 Esc 查看新版")),
      );
      return;
    }
    savingRef.current = true;
    setSaving(true);
    try {
      await hostWriteVaultText(filePath, nextText, rootElRef.current, {
        expectedContent: base.text,
      });
      baselineRef.current = null;
      setEditing(false);
    } catch (err) {
      onFail(err);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }, [filePath, rootElRef, onFail]);

  return {
    canInlineEdit,
    editing,
    draftText,
    setDraftText,
    saving,
    startEdit,
    cancelEdit,
    commitEdit,
  };
}
