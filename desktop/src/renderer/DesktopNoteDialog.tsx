import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUpRight,
  Check,
  Columns2,
  ExternalLink,
  Eye,
  FileEdit,
  FolderOpen,
  X,
} from "lucide-react";
import { basenameOfPath, normalizeVaultRelPath } from "../../../extensions/obsidian-youjula-workbench/src/core/domain.ts";
import { ConsoleMarkdown } from "../../../extensions/obsidian-youjula-workbench/src/modules/console/ConsoleMarkdown.tsx";
import { dirnamePosix, type VaultStore } from "../../../extensions/obsidian-youjula-workbench/src/modules/vault/index.ts";
import { tr } from "../../../extensions/obsidian-youjula-workbench/src/shared/index.ts";
import type { DesktopVaultIndex } from "./desktop-vault-port.ts";
import { encodeWorkspaceAssetUrl } from "./tauri-desktop-api.ts";

type PreviewBlock =
  | { kind: "markdown"; text: string }
  | { kind: "image"; alt: string; src: string };

function resolveWorkspaceImageSrc(
  rawRef: string,
  sourceRelPath: string,
  index: DesktopVaultIndex,
  store: VaultStore,
): string | null {
  const trimmed = rawRef.trim();
  if (!trimmed) return null;
  if (/^youjula-asset:\/\/workspace\//i.test(trimmed)) return trimmed;
  if (/^https?:\/\/youjula-asset\.localhost\/workspace\//i.test(trimmed)) return trimmed;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;

  const decoded = (() => {
    try {
      return decodeURIComponent(trimmed);
    } catch {
      return trimmed;
    }
  })();

  const directHit = index.resolveLinkpath(decoded, sourceRelPath);
  if (directHit && /\.(png|jpe?g|gif|webp|svg|avif|bmp|ico)$/i.test(directHit.path)) {
    return encodeWorkspaceAssetUrl(directHit.path);
  }

  const parentDir = dirnamePosix(normalizeVaultRelPath(sourceRelPath));
  const relCandidate = normalizeVaultRelPath(parentDir ? `${parentDir}/${decoded}` : decoded);
  if (relCandidate && /\.(png|jpe?g|gif|webp|svg|avif|bmp|ico)$/i.test(relCandidate)) {
    if (index.getFile(relCandidate)) {
      return encodeWorkspaceAssetUrl(relCandidate);
    }
  }

  // Also match original attachment filename in VaultStore (stored as <sha256>.<ext> on disk)
  const wantedName = basenameOfPath(decoded).toLowerCase();
  if (wantedName) {
    for (const att of store.listAttachments()) {
      if (att.name.toLowerCase() === wantedName || `${att.id}`.toLowerCase() === wantedName) {
        const rel = store.getAttachmentRelPath(att.id);
        if (rel && /\.(png|jpe?g|gif|webp|svg|avif|bmp|ico)$/i.test(rel)) {
          return encodeWorkspaceAssetUrl(rel);
        }
      }
    }
  }

  return null;
}

function splitMarkdownWithImages(
  markdown: string,
  sourceRelPath: string,
  index: DesktopVaultIndex,
  store: VaultStore,
): PreviewBlock[] {
  const lines = markdown.split("\n");
  const blocks: PreviewBlock[] = [];
  let mdBuf: string[] = [];
  let inFence = false;

  const flushMd = () => {
    if (mdBuf.length > 0) {
      const joined = mdBuf.join("\n");
      if (joined.trim()) blocks.push({ kind: "markdown", text: joined });
      mdBuf = [];
    }
  };

  const IMG_TOKEN_RE = /!\[\[([^\]|#]+)(?:[|#]([^\]]*))?\]\]|!\[([^\]]*)\]\(([^)\s]+)\)/g;

  for (const line of lines) {
    if (/^\s*(?:```|~~~)/.test(line)) {
      inFence = !inFence;
      mdBuf.push(line);
      continue;
    }
    if (inFence || !line.includes("!")) {
      mdBuf.push(line);
      continue;
    }

    let lastIdx = 0;
    let matchedAny = false;
    IMG_TOKEN_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = IMG_TOKEN_RE.exec(line)) !== null) {
      const isWiki = m[1] !== undefined;
      const target = isWiki ? m[1] : m[4];
      const alt = isWiki ? (m[2]?.trim() || basenameOfPath(m[1])) : (m[3] || basenameOfPath(m[4]));
      const resolvedSrc = resolveWorkspaceImageSrc(target, sourceRelPath, index, store);
      if (!resolvedSrc) continue;

      matchedAny = true;
      const before = line.slice(lastIdx, m.index).trim();
      if (before) mdBuf.push(before);
      flushMd();
      blocks.push({ kind: "image", alt, src: resolvedSrc });
      lastIdx = m.index + m[0].length;
    }

    if (!matchedAny) {
      mdBuf.push(line);
    } else {
      const after = line.slice(lastIdx).trim();
      if (after) mdBuf.push(after);
    }
  }
  flushMd();
  return blocks;
}

export function DesktopNoteDialog({
  relPath,
  mediaKind = "text",
  initialText,
  fileSize,
  vaultIndex,
  store,
  onSave,
  onPlaceOnCanvas,
  onReveal,
  onOpenExternal,
  onClose,
}: {
  relPath: string;
  mediaKind?: "text" | "image";
  initialText: string;
  fileSize?: number;
  vaultIndex: DesktopVaultIndex;
  store: VaultStore;
  onSave: (relPath: string, nextContent: string) => Promise<void>;
  onPlaceOnCanvas: (relPath: string) => void;
  onReveal: (relPath: string) => void;
  onOpenExternal: (relPath: string) => void;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [mode, setMode] = useState<"preview" | "split" | "edit">("split");
  const [draft, setDraft] = useState(initialText);
  const [savedBaseline, setSavedBaseline] = useState(initialText);
  const [saving, setSaving] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [error, setError] = useState("");
  const dirty = mediaKind === "text" && draft !== savedBaseline;

  useEffect(() => {
    setDraft(initialText);
    setSavedBaseline(initialText);
    setConfirmDiscard(false);
  }, [relPath, initialText]);

  useEffect(() => {
    const el = dialogRef.current;
    if (el && !el.open) el.showModal();
  }, []);

  const previewBlocks = useMemo(
    () =>
      mediaKind === "text"
        ? splitMarkdownWithImages(draft, relPath, vaultIndex, store)
        : [],
    [draft, mediaKind, relPath, store, vaultIndex],
  );

  const handleSave = async () => {
    if (saving || !dirty) return;
    setSaving(true);
    setError("");
    try {
      await onSave(relPath, draft);
      setSavedBaseline(draft);
      setConfirmDiscard(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : tr("保存失败", "Could not save file"));
    } finally {
      setSaving(false);
    }
  };

  const requestClose = () => {
    if (dirty && !confirmDiscard) {
      setConfirmDiscard(true);
      return;
    }
    onClose();
  };

  const renderPreviewContent = () => (
    <>
      {previewBlocks.map((blk, i) =>
        blk.kind === "markdown" ? (
          <ConsoleMarkdown key={i} text={blk.text} />
        ) : (
          <figure key={i} className="yj-dt-md-figure">
            <img src={blk.src} alt={blk.alt} />
          </figure>
        ),
      )}
    </>
  );

  return (
    <dialog
      ref={dialogRef}
      className={`yj-dt-modal yj-dt-note-modal ${mode === "split" && mediaKind === "text" ? "is-wide" : ""}`}
      onCancel={(e) => {
        if (dirty && !confirmDiscard) {
          e.preventDefault();
          setConfirmDiscard(true);
        }
      }}
      onClose={onClose}
      onClick={(e) => {
        if (e.target === dialogRef.current && !dirty) onClose();
      }}
    >
      <div className="yj-dt-modal-shell">
        <header className="yj-dt-modal-header">
          <div className="yj-dt-note-path" title={relPath}>
            <div className="yj-dt-note-title-line">
              <strong>{relPath.split("/").pop() ?? relPath}</strong>
              {dirty ? (
                <span className="yj-dt-dirty-pill">{tr("未保存", "Unsaved")}</span>
              ) : null}
            </div>
            <span>
              {relPath}
              {mediaKind === "text"
                ? ` · ${draft.length} ${tr("字符", "chars")}`
                : typeof fileSize === "number"
                  ? ` · ${(fileSize / 1024).toFixed(1)} KB`
                  : ""}
            </span>
          </div>

          <div className="yj-dt-note-toolbar">
            {mediaKind === "text" ? (
              <div className="yj-dt-segmented" role="tablist">
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === "preview"}
                  className={mode === "preview" ? "is-active" : ""}
                  onClick={() => setMode("preview")}
                >
                  <Eye size={14} />
                  <span>{tr("阅读", "Read")}</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === "split"}
                  className={mode === "split" ? "is-active" : ""}
                  onClick={() => setMode("split")}
                  data-testid="dt-note-mode-split"
                >
                  <Columns2 size={14} />
                  <span>{tr("双栏", "Split")}</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === "edit"}
                  className={mode === "edit" ? "is-active" : ""}
                  onClick={() => setMode("edit")}
                >
                  <FileEdit size={14} />
                  <span>{tr("源码", "Source")}</span>
                </button>
              </div>
            ) : null}

            <button
              type="button"
              className="yj-dt-secondary-btn"
              onClick={() => onPlaceOnCanvas(relPath)}
              title={tr("将此文件放到当前画板", "Place file on active board")}
              data-testid="dt-note-place-canvas"
            >
              <ArrowUpRight size={14} />
              <span>{tr("放到画布", "To Canvas")}</span>
            </button>

            <button
              type="button"
              className="yj-dt-icon-btn"
              onClick={() => onReveal(relPath)}
              title={tr("在文件夹中显示", "Reveal in folder")}
            >
              <FolderOpen size={15} />
            </button>
            <button
              type="button"
              className="yj-dt-icon-btn"
              onClick={() => onOpenExternal(relPath)}
              title={tr("用系统默认程序打开", "Open in default app")}
            >
              <ExternalLink size={15} />
            </button>

            {dirty ? (
              <button
                type="button"
                className="yj-dt-primary-btn"
                disabled={saving}
                onClick={() => void handleSave()}
                data-testid="dt-note-save-btn"
              >
                <Check size={14} />
                <span>{saving ? tr("保存中…", "Saving…") : tr("保存 (Ctrl+S)", "Save")}</span>
              </button>
            ) : null}

            <button
              type="button"
              className="yj-dt-icon-btn"
              onClick={requestClose}
              aria-label={tr("关闭", "Close")}
            >
              <X size={16} />
            </button>
          </div>
        </header>

        {confirmDiscard ? (
          <div className="yj-dt-discard-bar" role="alert">
            <span>{tr("当前有未保存的文本修改，确定要放弃修改并关闭吗？", "You have unsaved changes. Discard and close?")}</span>
            <div className="yj-dt-discard-actions">
              <button
                type="button"
                className="yj-dt-secondary-btn"
                onClick={() => setConfirmDiscard(false)}
              >
                {tr("继续编辑", "Keep editing")}
              </button>
              <button
                type="button"
                className="yj-dt-primary-btn"
                onClick={() => void handleSave().then(onClose)}
              >
                {tr("保存并关闭", "Save & close")}
              </button>
              <button
                type="button"
                className="yj-dt-danger-btn"
                onClick={onClose}
              >
                {tr("放弃修改", "Discard")}
              </button>
            </div>
          </div>
        ) : null}

        {error ? <div className="yj-dt-modal-error">{error}</div> : null}

        <div className="yj-dt-note-body">
          {mediaKind === "image" ? (
            <div className="yj-dt-image-stage">
              <img src={encodeWorkspaceAssetUrl(relPath)} alt={relPath} />
            </div>
          ) : mode === "preview" ? (
            <div className="yj-dt-note-preview">{renderPreviewContent()}</div>
          ) : mode === "split" ? (
            <div className="yj-dt-note-split">
              <textarea
                className="yj-dt-note-editor"
                value={draft}
                data-testid="dt-note-textarea"
                onChange={(e) => setDraft(e.target.value)}
                spellCheck={false}
                onKeyDown={(e) => {
                  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
                    e.preventDefault();
                    void handleSave();
                  }
                }}
              />
              <div className="yj-dt-note-preview yj-dt-note-split-preview">
                {renderPreviewContent()}
              </div>
            </div>
          ) : (
            <textarea
              className="yj-dt-note-editor"
              value={draft}
              data-testid="dt-note-textarea"
              onChange={(e) => setDraft(e.target.value)}
              spellCheck={false}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
                  e.preventDefault();
                  void handleSave();
                }
              }}
            />
          )}
        </div>
      </div>
    </dialog>
  );
}
