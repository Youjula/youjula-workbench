import { tr, getUiLanguage } from "../../shared/index.ts";
import {
  useEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
} from "react";
import { Hash, ImagePlus, MapPin, Pin, Plus, Send, Type, X } from "lucide-react";
import { IMAGE_FILE_ACCEPT } from "../../core/domain.ts";
import type { TimelineEntry } from "./timeline-model.ts";
import type { ComposerImageInput, TimelineService } from "./timeline-service.ts";

interface ComposerAttachment extends ComposerImageInput {
  id: string;
  previewUrl: string;
}

export interface TimelineComposerProps {
  service: TimelineService;
  quickCaptureFocusSignal: number;
  onMemoCreated: (created: TimelineEntry) => Promise<void>;
}

export function TimelineComposer({
  service,
  quickCaptureFocusSignal,
  onMemoCreated,
}: TimelineComposerProps) {
  const [composerOpen, setComposerOpen] = useState(false);
  const [draftTitle, setDraftTitle] = useState("");
  const [showTitleInput, setShowTitleInput] = useState(false);
  const [draftBody, setDraftBody] = useState("");
  const [draftTagInput, setDraftTagInput] = useState("");
  const [showTagInput, setShowTagInput] = useState(false);
  const [draftLocation, setDraftLocation] = useState("");
  const [showLocationInput, setShowLocationInput] = useState(false);
  const [draftPinned, setDraftPinned] = useState(false);
  const [attachments, setAttachments] = useState<ComposerAttachment[]>([]);
  const [savingMemo, setSavingMemo] = useState(false);
  const [composerError, setComposerError] = useState("");

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const attachmentsRef = useRef<ComposerAttachment[]>(attachments);
  attachmentsRef.current = attachments;

  useEffect(() => {
    return () => {
      for (const att of attachmentsRef.current) {
        URL.revokeObjectURL(att.previewUrl);
      }
    };
  }, []);

  useEffect(() => {
    if (quickCaptureFocusSignal > 0) {
      setComposerOpen(true);
      setTimeout(() => textareaRef.current?.focus(), 0);
    }
  }, [quickCaptureFocusSignal]);

  const appendImageFiles = async (files: FileList | File[]) => {
    const next: ComposerAttachment[] = [];
    for (const f of Array.from(files)) {
      if (!f.type.startsWith("image/")) continue;
      const bytes = new Uint8Array(await f.arrayBuffer());
      next.push({
        id: globalThis.crypto.randomUUID(),
        name: f.name || `image-${Date.now()}.png`,
        bytes,
        previewUrl: URL.createObjectURL(f),
      });
    }
    if (next.length > 0) {
      setComposerOpen(true);
      setAttachments((prev) => [...prev, ...next]);
    }
  };

  const handleComposerPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = e.clipboardData?.files;
    if (files && files.length > 0) {
      const hasImg = Array.from(files).some((f) => f.type.startsWith("image/"));
      if (hasImg) {
        e.preventDefault();
        void appendImageFiles(files);
      }
    }
  };

  const handleSaveMemo = async () => {
    if (savingMemo) return;
    setComposerError("");
    setSavingMemo(true);
    try {
      const tags = draftTagInput
        .split(/[\s,，#]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const created = await service.createDailyMemo({
        title: draftTitle,
        body: draftBody,
        tags,
        pinned: draftPinned,
        location: draftLocation,
        images: attachments.map(({ name, bytes }) => ({ name, bytes })),
      });
      // Reset & collapse composer only after disk write succeeded.
      setDraftTitle("");
      setDraftBody("");
      setDraftTagInput("");
      setDraftLocation("");
      setDraftPinned(false);
      setShowTitleInput(false);
      setShowTagInput(false);
      setShowLocationInput(false);
      setComposerOpen(false);
      setAttachments((prev) => {
        prev.forEach((a) => URL.revokeObjectURL(a.previewUrl));
        return [];
      });
      await onMemoCreated(created);
    } catch (err) {
      setComposerOpen(true);
      setComposerError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingMemo(false);
    }
  };

  const handleComposerKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
      e.preventDefault();
      void handleSaveMemo();
    }
  };

  return (
    <section className="yj-composer" aria-label={tr("快速记录闪念", "Capture a quick note")}>
      {!composerOpen ? (
        <button
          type="button"
          className="yj-composer-trigger"
          onClick={() => {
            setComposerOpen(true);
            setTimeout(() => textareaRef.current?.focus(), 0);
          }}
        >
          <span className="yj-composer-trigger-left">
            <Plus size={15} strokeWidth={1.75} />
            <span>{tr("写一句今天的想法、粘贴链接或图片…", "Write a thought, paste a link or add an image…")}</span>
          </span>
          <span className="yj-composer-kbd">Ctrl + Enter</span>
        </button>
      ) : (
        <div className="yj-composer-editor">
          {showTitleInput && (
            <input
              type="text"
              className="yj-composer-title-input"
              placeholder={tr("可选标题（留空将自动取正文首行命名文件）", "Optional title. Leave blank to use the first line as the file name.")}
              value={draftTitle}
              onChange={(e) => setDraftTitle(e.target.value)}
            />
          )}

          <textarea
            ref={textareaRef}
            className="yj-composer-textarea"
            placeholder={tr("记一句闪念、整理灵感，支持 [[双链]]、#标签 与直接粘贴图片（Ctrl+Enter 存入 Vault）…", "Write a note, add [[links]] or #tags, or paste images. Press Ctrl+Enter to save…")}
            value={draftBody}
            onChange={(e) => setDraftBody(e.target.value)}
            onKeyDown={handleComposerKeyDown}
            onPaste={handleComposerPaste}
          />

          {(showTagInput || showLocationInput) && (
            <div className="yj-composer-inline-row">
              {showTagInput && (
                <input
                  type="text"
                  className="yj-composer-mini-input"
                  aria-label={tr("输入标签", "Enter tags")}
                  placeholder={tr("标签，空格分隔（如 阶段4A 灵感）", "Tags separated by spaces, e.g. ideas travel")}
                  value={draftTagInput}
                  onChange={(e) => setDraftTagInput(e.target.value)}
                />
              )}
              {showLocationInput && (
                <input
                  type="text"
                  className="yj-composer-mini-input"
                  aria-label={tr("输入地点", "Enter a location")}
                  placeholder={tr("地点（如 书房）", "Location, e.g. Studio")}
                  value={draftLocation}
                  onChange={(e) => setDraftLocation(e.target.value)}
                />
              )}
            </div>
          )}

          {attachments.length > 0 && (
            <div className="yj-composer-attachments">
              {attachments.map((att) => (
                <div key={att.id} className="yj-composer-thumb">
                  <img src={att.previewUrl} alt={att.name} />
                  <button
                    type="button"
                    className="yj-composer-thumb-remove"
                    aria-label={(getUiLanguage() === "en" ? `Remove ${att.name}` : `移除 ${att.name}`)}
                    onClick={() => {
                      URL.revokeObjectURL(att.previewUrl);
                      setAttachments((prev) =>
                        prev.filter((x) => x.id !== att.id),
                      );
                    }}
                  >
                    <X size={11} strokeWidth={2} />
                  </button>
                </div>
              ))}
            </div>
          )}

          {composerError && (
            <div className="yj-inline-error" role="status">
              {composerError}
            </div>
          )}

          <div className="yj-composer-foot">
            <div className="yj-composer-tools">
              <button
                type="button"
                className={`yj-tool-btn${showTitleInput ? " active" : ""}`}
                onClick={() => setShowTitleInput((v) => !v)}
              >
                <Type size={14} strokeWidth={1.75} />
                <span>{tr("标题", "Title")}</span>
              </button>
              <button
                type="button"
                className={`yj-tool-btn${showTagInput ? " active" : ""}`}
                onClick={() => setShowTagInput((v) => !v)}
              >
                <Hash size={14} strokeWidth={1.75} />
                <span>{tr("标签", "Tags")}</span>
              </button>
              <button
                type="button"
                className={`yj-tool-btn${draftPinned ? " active" : ""}`}
                onClick={() => setDraftPinned((v) => !v)}
              >
                <Pin size={14} strokeWidth={1.75} />
                <span>{tr("置顶", "Pin")}</span>
              </button>
              <button
                type="button"
                className={`yj-tool-btn${showLocationInput ? " active" : ""}`}
                onClick={() => setShowLocationInput((v) => !v)}
              >
                <MapPin size={14} strokeWidth={1.75} />
                <span>{tr("地点", "Location")}</span>
              </button>
              <button
                type="button"
                className="yj-tool-btn"
                onClick={() => fileInputRef.current?.click()}
              >
                <ImagePlus size={14} strokeWidth={1.75} />
                <span>{tr("图片", "Images")}</span>
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept={IMAGE_FILE_ACCEPT}
                multiple
                style={{ display: "none" }}
                onChange={(e) => {
                  if (e.target.files) {
                    void appendImageFiles(e.target.files);
                    e.target.value = "";
                  }
                }}
              />
            </div>

            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <button
                type="button"
                className="yj-pill-btn"
                onClick={() => setComposerOpen(false)}
              >
                {tr("收起", "Collapse")}
              </button>
              <button
                type="button"
                className="yj-btn-accent"
                disabled={savingMemo}
                onClick={() => void handleSaveMemo()}
              >
                <Send size={13} strokeWidth={1.75} />
                <span>{savingMemo ? tr("正在存入…", "Saving…") : tr("存入 Vault", "Save to vault")}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
