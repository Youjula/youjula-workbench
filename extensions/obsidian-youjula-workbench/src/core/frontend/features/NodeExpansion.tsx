import { viewWindow, viewTimeout } from "../application/viewWindow";
// yj-patch: uiLanguage:NodeExpansion
import { uiText } from "../../../shared/index.ts";
// yj-patch: features/NodeExpansion.tsx:DialogPortal
import { hostOpenVaultFile, hostPortalRoot } from "../../../shared/index.ts";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Check, Copy, ExternalLink, Link2, X } from "lucide-react";
// yj-patch: NodeExpansion:selectorDecouple
import { useWorkspaceHandle, useWorkspaceSelector } from "../application/context";
import { isViewportHost } from "../application/viewportHost";
import { NoteEditor } from "./NoteCard";
import { ChecklistCard } from "./ChecklistCard";
// yj-patch: NodeExpansion:liveFrame
import { LiveFrameCard } from "./LiveFrameCard";
import { parseLiveFrameConfig } from "../../shared/domain/liveFrame";
import { LinkCard } from "./LinkCard";
import { ImageReader } from "./ImageCard";
import { MediaReader, mediaFormatLabel } from "./MediaCard";
import { DocumentReader } from "./DocumentCard";
import { EditableCardTitle } from "./EditableCardTitle";
import { readAttachment } from "../application/attachmentReader";
import {
  classifyDocumentFormat,
  formatByteSize,
} from "../../shared/domain/documentPreview";
import { plainTextFromMarkdown, writeClipboardText } from "../application/clipboard";
import { markdownToRichHtml } from "../../shared/domain/noteRichText";
import { singleLink } from "../../shared/domain/links";
import { nodeFeedback } from "../application/nodeCapabilities";
import { ExpandedNodeContext } from "../application/expandedNode";

const ExpansionContext = createContext<
  (id: string, trigger: HTMLElement) => void
>(() => {});
export const useNodeExpansion = () => useContext(ExpansionContext);

/** One presentation shell, not a reader or a second draft/storage owner. */
export function NodeExpansion({ children }: { children: ReactNode }) {
  const w = useWorkspaceHandle();
  const [id, setId] = useState<string | null>(null);
  useWorkspaceSelector((ws) => (id === null ? -1 : ws.version()));
  const [copiedKind, setCopiedKind] = useState<"text" | "md" | "url" | null>(
    null,
  );
  const trigger = useRef<HTMLElement | null>(null);
  const triggerId = useRef<string | null>(null);
  const card = id !== null ? w.cards.find((c) => c.id === id) : undefined;
  // yj-patch: NodeExpansion:checklist
  const editable =
    (card?.kind === "note" || card?.kind === "checklist") &&
    !card.versionId &&
    w.writable;

  // yj-patch: NodeExpansion:memoContextAndHtml
  const expand = useCallback((next: string, element: HTMLElement) => {
    trigger.current = element;
    triggerId.current = next;
    setCopiedKind(null);
    setId(next);
  }, []);
  const readonlyNoteMarkdown =
    card?.kind === "note" && !editable ? w.draft(card).value : "";
  const readonlyNoteHtml = useMemo(
    () =>
      readonlyNoteMarkdown.trim()
        ? markdownToRichHtml(readonlyNoteMarkdown)
        : "",
    [readonlyNoteMarkdown],
  );

  useEffect(() => {
    if (copiedKind) return viewTimeout(trigger.current, () => setCopiedKind(null), 1500);
  }, [copiedKind]);

  const copyString = async (
    value: string,
    kind: "text" | "md" | "url",
  ) => {
    try {
      await writeClipboardText(value);
      setCopiedKind(kind);
    } catch {
      w.fail(uiText("复制失败；请选中文字手动复制"));
    }
  };

  const docFormat =
    card?.kind === "document"
      ? classifyDocumentFormat(card.file?.mime, card.file?.name ?? card.title)
      : null;
  const liveConfig =
    card?.kind === "live-frame" ? parseLiveFrameConfig(card.text) : null;
  const expandFormat =
    card?.kind === "document"
      ? docFormat?.id
      : card?.kind === "live-frame"
        ? liveConfig?.format
        : undefined;
  const isTextReadableDoc = Boolean(
    card?.kind === "document" &&
      card.attachmentId &&
      docFormat &&
      (docFormat.id === "csv" ||
        docFormat.id === "tsv" ||
        docFormat.id === "json" ||
        docFormat.id === "md" ||
        docFormat.id === "yaml" ||
        docFormat.id === "txt"),
  );
  const kindPillBase = card
    ? card.kind === "document" && docFormat
      ? [docFormat.badge, formatByteSize(card.file?.size)]
          .filter(Boolean)
          .join(" · ")
      : card.kind === "live-frame"
        ? liveConfig?.format === "md" && liveConfig.view === "cockpit"
          ? uiText("项目控台")
          : liveConfig?.format
            ? liveConfig.format.toUpperCase()
            : uiText("嵌入文件")
        : card.kind === "audio" || card.kind === "video"
          ? mediaFormatLabel(card)
          : card.kind === "image"
            ? uiText("图片")
            : card.kind === "checklist"
              ? uiText("待办")
              : card.kind === "link"
                ? uiText("链接")
                : card.kind === "cast"
                  ? uiText("角色")
                  : card.kind === "citation"
                    ? uiText("引用")
                    : card.kind === "readonly-text"
                      ? uiText("只读")
                      : uiText("便签")
    : "";
  const kindPillLabel = card?.versionId
    ? uiText("{} · 历史快照", kindPillBase)
    : kindPillBase;
  const cardState = card ? w.nodeState(card) : null;
  const feedback = cardState ? nodeFeedback(cardState) : "";
  const showNotice = Boolean(
    cardState &&
      feedback &&
      (cardState.phase !== "idle" ||
        cardState.dirty ||
        cardState.workspaceAttention),
  );

  return (
    <ExpansionContext.Provider value={expand}>
      <ExpandedNodeContext.Provider value={id}>
        {children}
        <Dialog.Root
          open={!!card}
          onOpenChange={(open) => {
            if (!open) {
              // Closing is a save intent, never an ACK. Workspace owns busy
              // continuation, revision checks and conflict preservation.
              if (card && !card.versionId && w.writable) {
                if (editable) void w.saveSource(card);
                void w.saveTitle(card);
              }
              setCopiedKind(null);
              setId(null);
            }
          }}
        >
          <Dialog.Portal
            container={hostPortalRoot(
              trigger.current ?? (isViewportHost(w) ? w.getHostRoot?.() : null),
            )}
          >
            <Dialog.Overlay className="node-dialog-overlay" />
            <Dialog.Content
              className="node-dialog"
              data-expand-kind={card?.kind}
              data-expand-format={expandFormat}
              onKeyDown={(e) => {
                if (e.key !== "Escape") e.stopPropagation();
              }}
              onPointerDownOutside={(e) => {
                if (
                  (e.target as HTMLElement | null)?.closest(
                    "[data-yj-note-toolbar]",
                  )
                ) {
                  e.preventDefault();
                }
              }}
              onInteractOutside={(e) => {
                if (
                  (e.target as HTMLElement | null)?.closest(
                    "[data-yj-note-toolbar]",
                  )
                ) {
                  e.preventDefault();
                }
              }}
              onFocusOutside={(e) => {
                if (
                  (e.target as HTMLElement | null)?.closest(
                    "[data-yj-note-toolbar]",
                  )
                ) {
                  e.preventDefault();
                }
              }}
              onCloseAutoFocus={(e) => {
                e.preventDefault();
                const view = viewWindow(trigger.current);
                const root = hostPortalRoot(trigger.current);
                const target = root.querySelector<HTMLElement>(
                  `[data-expand="${triggerId.current}"]`,
                );
                const closingFocus = view.document.activeElement;
                view.setTimeout(() => {
                  // A later edit owns focus; a delayed close must not blur it.
                  if (
                    view.document.activeElement !== closingFocus &&
                    view.document.activeElement !== view.document.body
                  )
                    return;
                  (target?.isConnected
                    ? target
                    : root.querySelector<HTMLElement>(".canvas")
                  )?.focus({ preventScroll: true });
                }, 50);
              }}
            >
              {/* yj-patch: NodeExpansion:headerActions */}
              <header>
                <div className="yj-dialog-title-area">
                  <Dialog.Title className="yj-dialog-title">
                    {card ? (
                      <EditableCardTitle
                        card={card}
                        ariaLabel={uiText("展开节点标题")}
                        className="yj-card-title-wrap yj-dialog-title-wrap"
                      />
                    ) : null}
                  </Dialog.Title>
                  {kindPillLabel && (
                    <span className="yj-dialog-kind-pill">{kindPillLabel}</span>
                  )}
                </div>
                <div className="yj-dialog-header-actions">
                  {(card?.kind === "note" || card?.kind === "checklist") && (
                    <>
                      <button
                        type="button"
                        className="yj-dialog-action-btn"
                        onClick={() =>
                          void copyString(
                            plainTextFromMarkdown(w.draft(card).value),
                            "text",
                          )
                        }
                      >
                        {copiedKind === "text" ? (
                          <Check size={13} />
                        ) : (
                          <Copy size={13} />
                        )}
                        <span>{copiedKind === "text" ? uiText("已复制") : uiText("复制正文")}</span>
                      </button>
                      <button
                        type="button"
                        className="yj-dialog-action-btn"
                        onClick={() =>
                          void copyString(w.draft(card).value, "md")
                        }
                      >
                        {copiedKind === "md" ? (
                          <Check size={13} />
                        ) : (
                          <Copy size={13} />
                        )}
                        <span>
                          {copiedKind === "md" ? uiText("已复制") : uiText("复制 Markdown")}
                        </span>
                      </button>
                    </>
                  )}
                  {isTextReadableDoc && card?.attachmentId && (
                    <button
                      type="button"
                      className="yj-dialog-action-btn"
                      onClick={() => {
                        if (!card.attachmentId) return;
                        void readAttachment(w.token, card.attachmentId)
                          .then((bytes) => copyString(new TextDecoder("utf-8", { fatal: true }).decode(bytes), "text"))
                          .catch(() => w.fail(uiText("读取或复制文档文本失败")));
                      }}
                    >
                      {copiedKind === "text" ? (
                        <Check size={13} />
                      ) : (
                        <Copy size={13} />
                      )}
                      <span>
                        {copiedKind === "text" ? uiText("已复制") : uiText("复制文本")}
                      </span>
                    </button>
                  )}
                  {card?.kind === "link" && card.link && (
                    <>
                      <button
                        type="button"
                        className="yj-dialog-action-btn"
                        onClick={() => {
                          const url =
                            singleLink(card.link!.originalUrl) ??
                            card.link!.originalUrl;
                          void copyString(url, "url");
                        }}
                      >
                        {copiedKind === "url" ? (
                          <Check size={13} />
                        ) : (
                          <Link2 size={13} />
                        )}
                        <span>{copiedKind === "url" ? uiText("已复制") : uiText("复制网址")}</span>
                      </button>
                      <button
                        type="button"
                        className="yj-dialog-action-btn"
                        onClick={() => {
                          const url =
                            singleLink(card.link!.originalUrl) ??
                            card.link!.originalUrl;
                          const title =
                            card.link!.displayTitle || card.title || url;
                          void copyString(`[${title}](${url})`, "md");
                        }}
                      >
                        {copiedKind === "md" ? (
                          <Check size={13} />
                        ) : (
                          <Copy size={13} />
                        )}
                        <span>
                          {copiedKind === "md" ? uiText("已复制") : uiText("复制 Markdown")}
                        </span>
                      </button>
                    </>
                  )}
                  {card?.kind === "live-frame" && liveConfig?.path && (
                    <button
                      type="button"
                      className="yj-dialog-action-btn"
                      onClick={() =>
                        void hostOpenVaultFile(liveConfig.path, trigger.current)
                      }
                    >
                      <ExternalLink size={13} />
                      <span>{uiText("打开原文件")}</span>
                    </button>
                  )}
                  <Dialog.Close asChild>
                    <button
                      type="button"
                      className="yj-dialog-close-btn"
                      aria-label={uiText("关闭展开")}
                    >
                      <X size={18} />
                    </button>
                  </Dialog.Close>
                </div>
              </header>
              <Dialog.Description className="yj-sr-only">
                {card?.kind === "checklist"
                  ? editable
                    ? uiText("待办清单 · 勾选与编辑自动保存，与卡片共用草稿")
                    : uiText("历史快照只读待办清单")
                  : card?.kind === "live-frame"
                    ? uiText("嵌入文件 · 自动跟随 Vault 原文件热刷新，支持卡内编辑源码")
                    : editable
                      ? uiText("便签正文 · 自动保存，与卡片共用草稿")
                      : card?.kind === "image"
                        ? uiText("原件图片 · 滚轮缩放与拖拽查看 · 可复制或下载原件")
                        : card?.kind === "document"
                          ? uiText("文档只读 · 不运行嵌入内容")
                          : card?.kind === "audio" || card?.kind === "video"
                            ? uiText("原生媒体 · 不支持的编码可主动下载外开")
                            : uiText("只读展开 · 不是网页或文档阅读器")}
              </Dialog.Description>
              {showNotice && (
                <p className="yj-dialog-notice" role="status">
                  {feedback}
                </p>
              )}
              {card &&
                (card.kind === "image" ? (
                  <ImageReader card={card} expanded />
                ) : card.kind === "audio" || card.kind === "video" ? (
                  <MediaReader card={card} expanded />
                ) : card.kind === "document" ? (
                  <DocumentReader key={card.resolvedVersionId} card={card} />
                ) : card.kind === "link" ? (
                  <LinkCard key={card.resolvedVersionId} card={card} />
                ) : card.kind === "checklist" ? (
                  <ChecklistCard card={card} expanded />
                ) : card.kind === "live-frame" ? (
                  <LiveFrameCard card={card} expanded />
                // yj-patch: NodeExpansion:richNote
                ) : editable ? (
                  <NoteEditor card={card} expanded />
                ) : card.kind === "note" ? (
                  <div className="expanded-text" tabIndex={0}>
                    {readonlyNoteMarkdown.trim() ? (
                      <div
                        className="yj-note-rich-view"
                        dangerouslySetInnerHTML={{
                          __html: readonlyNoteHtml,
                        }}
                      />
                    ) : (
                      uiText("暂无正文")
                    )}
                  </div>
                ) : (
                  <div className="expanded-text" tabIndex={0}>
                    {card.text || uiText("暂无正文")}
                  </div>
                ))}
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>
      </ExpandedNodeContext.Provider>
    </ExpansionContext.Provider>
  );
}
