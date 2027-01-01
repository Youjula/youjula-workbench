import { viewTimeout, viewWindow } from "../application/viewWindow";
// yj-patch: uiLanguage:LiveFrameBody
import { uiText } from "../../../shared/index.ts";
// yj-patch: features/LiveFrameBody.tsx:liveFrameBody
import { useEffect, useRef, useState, type RefObject } from "react";
import { Clock, ExternalLink, RefreshCw, Send } from "lucide-react";
import { hostOpenLinkText, hostOpenVaultFile } from "../../../shared/index.ts";
import type { LiveFrameFormat } from "../../shared/domain/liveFrame";

function formatMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function InlineSourceEditor({
  savingSource,
  draftSource,
  onChangeDraftSource,
  onCommitInlineEdit,
  onCancelInlineEdit,
}: {
  savingSource: boolean;
  draftSource: string;
  onChangeDraftSource?: (next: string) => void;
  onCommitInlineEdit?: () => void;
  onCancelInlineEdit?: () => void;
}) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const onCommitRef = useRef(onCommitInlineEdit);
  onCommitRef.current = onCommitInlineEdit;
  const onCancelRef = useRef(onCancelInlineEdit);
  onCancelRef.current = onCancelInlineEdit;

  useEffect(() => {
    const view = viewWindow(textareaRef.current);
    const onWindowKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || view.document.activeElement !== textareaRef.current) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onCancelRef.current?.();
      } else if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        onCommitRef.current?.();
      }
    };
    view.addEventListener("keydown", onWindowKeyDown, true);
    return () => view.removeEventListener("keydown", onWindowKeyDown, true);
  }, []);

  return (
    <textarea
      ref={textareaRef}
      autoFocus
      className="yj-live-editor nodrag nopan"
      aria-label={uiText("编辑嵌入文件源码")}
      readOnly={savingSource}
      value={draftSource}
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onChange={(e) => onChangeDraftSource?.(e.target.value)}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
          e.preventDefault();
          e.stopPropagation();
          onCommitInlineEdit?.();
        } else if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          onCancelInlineEdit?.();
        }
      }}
      onBlur={() => {
        onCommitInlineEdit?.();
      }}
    />
  );
}

export function LiveFrameBody({
  format,
  filePath,
  title,
  missing,
  isPlaceholderWaiting,
  tooLargeBytes,
  content,
  svgBlobUrl,
  svgError,
  htmlInteractive,
  canInlineEdit = false,
  editingSource = false,
  draftSource = "",
  savingSource = false,
  mdHostRef,
  rootElRef,
  onRetry,
  onSvgError,
  onCopyForAgent,
  onStartInlineEdit,
  onChangeDraftSource,
  onCommitInlineEdit,
  onCancelInlineEdit,
}: {
  format: LiveFrameFormat;
  filePath: string;
  title: string;
  missing: boolean;
  isPlaceholderWaiting: boolean;
  tooLargeBytes: number | null;
  content: string | null;
  svgBlobUrl: string | null;
  svgError: boolean;
  htmlInteractive: boolean;
  canInlineEdit?: boolean;
  editingSource?: boolean;
  draftSource?: string;
  savingSource?: boolean;
  mdHostRef: RefObject<HTMLDivElement | null>;
  rootElRef: RefObject<HTMLDivElement | null>;
  onRetry: () => void;
  onSvgError: () => void;
  onCopyForAgent?: () => void;
  onStartInlineEdit?: () => void;
  onChangeDraftSource?: (next: string) => void;
  onCommitInlineEdit?: () => void;
  onCancelInlineEdit?: () => void;
}) {
  const [lockedHint, setLockedHint] = useState(false);
  const hintTimerRef = useRef<(() => void) | null>(null);
  const pointerDownRef = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    if (htmlInteractive) setLockedHint(false);
  }, [htmlInteractive]);

  useEffect(() => {
    return () => {
      hintTimerRef.current?.();
    };
  }, []);

  const flashLockedHint = () => {
    setLockedHint(true);
    hintTimerRef.current?.();
    hintTimerRef.current = viewTimeout(rootElRef.current, () => {
      hintTimerRef.current = null;
      setLockedHint(false);
    }, 2200);
  };

  return (
    <div
      className={
        format === "html"
          ? `yj-live-body is-html${htmlInteractive ? " nodrag nopan" : ""}`
          : "yj-live-body nopan"
      }
      onPointerDown={(e) => {
        if (format === "html" && !htmlInteractive && !missing && tooLargeBytes === null) {
          pointerDownRef.current = { x: e.clientX, y: e.clientY };
        }
      }}
      onClick={(e) => {
        if (format === "html" && !htmlInteractive && !missing && tooLargeBytes === null) {
          const down = pointerDownRef.current;
          pointerDownRef.current = null;
          if (down) {
            const dist = Math.hypot(e.clientX - down.x, e.clientY - down.y);
            if (dist < 6) flashLockedHint();
          }
        }
      }}
    >
      {missing ? (
        isPlaceholderWaiting ? (
          <div className="yj-live-empty is-waiting">
            <span className="yj-live-waiting-icon" aria-hidden="true">
              <Clock size={18} strokeWidth={1.75} />
            </span>
            <div className="yj-live-empty-title">{uiText("等待外部 AI 生成此文件")}</div>
            <div className="yj-live-empty-path">{filePath || uiText("未绑定有效 Vault 路径")}</div>
            <div className="yj-live-empty-sub">
              {uiText("点「交给外部 AI」把路径发给它，文件写出后这里会自动展示")}
            </div>
            <div className="yj-live-empty-actions">
              {onCopyForAgent && (
                <button
                  type="button"
                  className="yj-live-retry-btn is-primary nodrag nopan"
                  onClick={(e) => {
                    e.stopPropagation();
                    onCopyForAgent();
                  }}
                >
                  <Send size={12} strokeWidth={1.9} />
                  <span>{uiText("交给外部 AI")}</span>
                </button>
              )}
              {filePath && (
                <button
                  type="button"
                  className="yj-live-retry-btn nodrag nopan"
                  onClick={(e) => {
                    e.stopPropagation();
                    onRetry();
                  }}
                >
                  <RefreshCw size={12} strokeWidth={1.9} />
                  <span>{uiText("检查文件")}</span>
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="yj-live-empty">
            <div className="yj-live-empty-title">{uiText("原文件不存在或已移动")}</div>
            <div className="yj-live-empty-path">{filePath || uiText("未绑定有效 Vault 路径")}</div>
            {filePath && (
              <button
                type="button"
                className="yj-live-retry-btn nodrag nopan"
                onClick={(e) => {
                  e.stopPropagation();
                  onRetry();
                }}
              >
                <RefreshCw size={12} strokeWidth={1.9} />
                <span>{uiText("重新读取")}</span>
              </button>
            )}
          </div>
        )
      ) : tooLargeBytes !== null ? (
        <div className="yj-live-empty">
          <div className="yj-live-empty-title">
            {uiText("文件较大（")}{formatMb(tooLargeBytes)}{uiText("），为保持画布流畅未自动内嵌")}
          </div>
          <div className="yj-live-empty-path">{filePath}</div>
          <button
            type="button"
            className="yj-live-retry-btn nodrag nopan"
            onClick={(e) => {
              e.stopPropagation();
              void hostOpenVaultFile(filePath, rootElRef.current);
            }}
          >
            <ExternalLink size={12} strokeWidth={1.9} />
            <span>{uiText("打开原文件")}</span>
          </button>
        </div>
      ) : content === null ? (
        <div className="yj-live-loading">{uiText("正在读取")} {filePath}...</div>
      ) : format === "md" ? (
        <>
          {editingSource && (
            <InlineSourceEditor
              savingSource={savingSource}
              draftSource={draftSource}
              onChangeDraftSource={onChangeDraftSource}
              onCommitInlineEdit={onCommitInlineEdit}
              onCancelInlineEdit={onCancelInlineEdit}
            />
          )}
          <div
            ref={mdHostRef}
            hidden={editingSource}
            className="yj-live-md markdown-rendered"
            title={canInlineEdit ? uiText("双击正文直接编辑源码") : undefined}
            onDoubleClick={(e) => {
              if (!canInlineEdit || (e.target as Element | null)?.closest("a")) return;
              e.stopPropagation();
              onStartInlineEdit?.();
            }}
            onClick={(e) => {
              const link = (e.target as Element | null)?.closest("a.internal-link");
              if (!link) return;
              e.preventDefault();
              e.stopPropagation();
              const targetHref =
                link.getAttribute("data-href") || link.getAttribute("href") || "";
              if (targetHref) {
                void hostOpenLinkText(targetHref, filePath, rootElRef.current);
              }
            }}
          />
        </>
      ) : editingSource ? (
        <InlineSourceEditor
          savingSource={savingSource}
          draftSource={draftSource}
          onChangeDraftSource={onChangeDraftSource}
          onCommitInlineEdit={onCommitInlineEdit}
          onCancelInlineEdit={onCancelInlineEdit}
        />
      ) : format === "svg" ? (
        svgError ? (
          <div className="yj-live-empty">
            <div className="yj-live-empty-title">{uiText("SVG 渲染失败，可能存在语法错误")}</div>
            <div className="yj-live-empty-path">{filePath}</div>
            <button
              type="button"
              className="yj-live-retry-btn nodrag nopan"
              onClick={(e) => {
                e.stopPropagation();
                void hostOpenVaultFile(filePath, rootElRef.current);
              }}
            >
              <ExternalLink size={12} strokeWidth={1.9} />
              <span>{uiText("打开原文件")}</span>
            </button>
          </div>
        ) : (
          <div className="yj-live-svg-wrap">
            {svgBlobUrl ? (
              <img
                src={svgBlobUrl}
                alt={title}
                className="yj-live-svg-img"
                draggable={false}
                onError={onSvgError}
              />
            ) : null}
          </div>
        )
      ) : format === "html" ? (
        <>
          <iframe
            className="yj-live-iframe"
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
            srcDoc={content}
            title={title}
          />
          {lockedHint && !htmlInteractive && (
            <div className="yj-live-locked-hint" role="status">
              {uiText("当前为拖拽保护模式 · 点右上角「交互」或双击顶栏即可点击网页")}
            </div>
          )}
        </>
      ) : (
        <pre
          className="yj-live-pre"
          title={canInlineEdit ? uiText("双击正文直接编辑源码") : undefined}
          onDoubleClick={(e) => {
            if (!canInlineEdit) return;
            e.stopPropagation();
            onStartInlineEdit?.();
          }}
        >
          {content}
        </pre>
      )}
    </div>
  );
}
