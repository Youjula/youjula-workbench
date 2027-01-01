import { uiText } from "../../shared/index.ts";
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { Check, Copy, Send, X } from "lucide-react";
import {
  LinkEntry,
  parseLiveFrameConfig,
  writeClipboardText,
  type Card,
  type ImportTarget,
} from "../../core/index.ts";
import {
  hostWarmLiveFiles,
  subscribeHostAgentCopyFeedback,
} from "../../shared/index.ts";
import { LiveFramePicker } from "./LiveFramePicker.tsx";
import type { LiveFrameTargetPoint, ToastNotice } from "./canvas-types.ts";

/**
 * Renders canvas floating overlays (hidden file picker, link entry modal,
 * live-file picker, bottom toast, and packaged-prompt preview dialog) and
 * warms session live-file baselines whenever the active board's cards load.
 */
export function CanvasFloatingOverlays({
  cards,
  canvasRegionRef,
  fileInputRef,
  fileTargetRef,
  onImportFiles,
  linkTarget,
  setLinkTarget,
  liveFrameTarget,
  setLiveFrameTarget,
  onMountLiveFile,
  onFocusLiveFrameCard,
  onCreatePlaceholder,
  onCreateMermaid,
  onCreateCockpit,
  toast,
  onClearToast,
  pushToast,
}: {
  cards: readonly Card[];
  canvasRegionRef: RefObject<HTMLElement | null>;
  fileInputRef: RefObject<HTMLInputElement | null>;
  fileTargetRef: RefObject<ImportTarget | undefined>;
  onImportFiles: (files: File[], target: ImportTarget) => void;
  linkTarget: ImportTarget | null;
  setLinkTarget: (next: ImportTarget | null) => void;
  liveFrameTarget: LiveFrameTargetPoint | null;
  setLiveFrameTarget: (next: LiveFrameTargetPoint | null) => void;
  onMountLiveFile: (filePath: string, pt: { x: number; y: number }) => Promise<void>;
  onFocusLiveFrameCard: (cardId: string, filePath: string) => void;
  onCreatePlaceholder: (
    fileName: string,
    ext: "md" | "svg" | "html",
    pt: { x: number; y: number },
  ) => Promise<void>;
  onCreateMermaid: (pt: { x: number; y: number }) => Promise<void>;
  onCreateCockpit: (pt: { x: number; y: number }) => Promise<void>;
  toast: ToastNotice | null;
  onClearToast: () => void;
  pushToast: (
    message: string,
    onUndo?: () => Promise<void>,
    undoLabel?: string,
  ) => void;
}) {
  const [promptModalText, setPromptModalText] = useState<string | null>(null);
  const [recopied, setRecopied] = useState(false);
  const cancelRecopyTimer = useRef<(() => void) | null>(null);

  const mountedCardIdByPath = useMemo(() => {
    const map = new Map<string, string>();
    for (const card of cards) {
      if (card.kind !== "live-frame") continue;
      const cfg = parseLiveFrameConfig(card.text);
      if (cfg?.path) {
        map.set(cfg.path.toLowerCase(), card.id);
      }
    }
    return map;
  }, [cards]);

  useEffect(() => {
    const paths = cards
      .filter((c) => c.kind === "live-frame")
      .map((c) => parseLiveFrameConfig(c.text)?.path)
      .filter((p): p is string => Boolean(p));
    if (paths.length > 0) {
      hostWarmLiveFiles(paths, fileInputRef.current);
    }
  }, [cards, fileInputRef]);

  useEffect(() => {
    return subscribeHostAgentCopyFeedback((event) => {
      const myRoot = fileInputRef.current?.closest(".youjula-workbench-root") ?? null;
      if (event.rootEl && myRoot && event.rootEl !== myRoot) return;
      pushToast(
        event.summary,
        async () => {
          setPromptModalText(event.text);
        },
        uiText("查看内容"),
      );
    });
  }, [fileInputRef, pushToast]);

  useEffect(() => {
    if (promptModalText === null) return;
    const view = fileInputRef.current?.ownerDocument.defaultView ?? window;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setPromptModalText(null);
      }
    };
    view.addEventListener("keydown", onKey, true);
    return () => view.removeEventListener("keydown", onKey, true);
  }, [promptModalText, fileInputRef]);

  useEffect(() => () => cancelRecopyTimer.current?.(), []);

  const handleRecopy = async () => {
    if (!promptModalText) return;
    try {
      await writeClipboardText(promptModalText);
      const view = fileInputRef.current?.ownerDocument.defaultView;
      if (!view) return;
      setRecopied(true);
      cancelRecopyTimer.current?.();
      const timer = view.setTimeout(() => {
        cancelRecopyTimer.current = null;
        setRecopied(false);
      }, 1500);
      cancelRecopyTimer.current = () => view.clearTimeout(timer);
    } catch {
      setRecopied(false);
      pushToast(uiText("复制失败；请选中文字手动复制，草稿仍保留"));
    }
  };

  return (
    <>
      <input
        ref={fileInputRef}
        hidden
        type="file"
        multiple
        aria-label={uiText("导入图片与文档")}
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          if (files.length && fileTargetRef.current) {
            onImportFiles(files, fileTargetRef.current);
          }
          e.target.value = "";
        }}
      />

      {linkTarget && (
        <LinkEntry target={linkTarget} close={() => setLinkTarget(null)} />
      )}

      {liveFrameTarget && (
        <LiveFramePicker
          target={liveFrameTarget}
          canvasRegionRef={canvasRegionRef}
          mountedCardIdByPath={mountedCardIdByPath}
          onPickFile={(p) => void onMountLiveFile(p, liveFrameTarget)}
          onFocusCard={onFocusLiveFrameCard}
          onCreatePlaceholder={(name, ext) =>
            void onCreatePlaceholder(name, ext, liveFrameTarget)
          }
          onCreateMermaid={() => void onCreateMermaid(liveFrameTarget)}
          onCreateCockpit={() => void onCreateCockpit(liveFrameTarget)}
          onClose={() => setLiveFrameTarget(null)}
        />
      )}

      {toast && (
        <div className="yj-canvas-toast" role="status">
          <span>{toast.message}</span>
          {toast.onUndo && (
            <button
              type="button"
              className="yj-toast-undo"
              onClick={() => {
                const fn = toast.onUndo;
                onClearToast();
                if (fn) void fn();
              }}
            >
              {toast.undoLabel ?? uiText("撤销")}
            </button>
          )}
        </div>
      )}

      {promptModalText !== null && (
        <div
          className="yj-agent-prompt-backdrop nodrag nopan"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            if (e.target === e.currentTarget) setPromptModalText(null);
          }}
        >
          <div
            className="yj-agent-prompt-modal"
            role="dialog"
            aria-label={uiText("交给外部 AI 的完整内容")}
          >
            <div className="yj-agent-prompt-head">
              <div className="yj-agent-prompt-title">
                <Send size={14} strokeWidth={1.9} />
                <span>{uiText("已打包交给外部 AI 的内容")}</span>
              </div>
              <button
                type="button"
                className="yj-agent-prompt-close"
                aria-label={uiText("关闭内容预览")}
                onClick={() => setPromptModalText(null)}
              >
                <X size={15} strokeWidth={1.9} />
              </button>
            </div>
            <p className="yj-agent-prompt-sub">
              {uiText("外部 AI 只需要读下面这段提示词，按约定的 Vault 路径生成或修改文件即可。")}
            </p>
            <textarea
              readOnly
              className="yj-agent-prompt-text nowheel"
              value={promptModalText}
              aria-label={uiText("提示词正文")}
            />
            <div className="yj-agent-prompt-foot">
              <button
                type="button"
                className="yj-agent-prompt-btn"
                onClick={() => void handleRecopy()}
              >
                {recopied ? (
                  <>
                    <Check size={13} strokeWidth={2.1} />
                    <span>{uiText("已重新复制")}</span>
                  </>
                ) : (
                  <>
                    <Copy size={13} strokeWidth={1.9} />
                    <span>{uiText("再复制一次")}</span>
                  </>
                )}
              </button>
              <button
                type="button"
                className="yj-agent-prompt-btn is-primary"
                onClick={() => setPromptModalText(null)}
              >
                {uiText("关闭")}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
