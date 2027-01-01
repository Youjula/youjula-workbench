import { uiText } from "../../shared/index.ts";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { ArrowRight, Sparkles, Square } from "lucide-react";
import { isViewportHost, useWorkspace, type Card } from "../../core/index.ts";
import { subscribeHostResize } from "../../shared/index.ts";
import { useInlineCanvasAi } from "./useInlineCanvasAi.ts";

interface CapsuleAnchor {
  centerX: number;
  top: number;
}

function measureSelectionCapsuleAnchor(
  region: HTMLElement | null,
  targets: readonly Card[],
  view: { x: number; y: number; zoom: number },
  capsuleWidth: number,
  stackHeight: number,
): CapsuleAnchor | null {
  if (!region || targets.length === 0) return null;
  const regionRect = region.getBoundingClientRect();
  if (regionRect.width <= 0 || regionRect.height <= 0) return null;

  let minL = Infinity;
  let minT = Infinity;
  let maxR = -Infinity;
  let maxB = -Infinity;

  const sharedFrameId =
    targets.length > 1 && targets[0].frameId && targets.every((t) => t.frameId === targets[0].frameId)
      ? targets[0].frameId
      : null;

  for (const t of targets) {
    const el = region.querySelector<HTMLElement>(
      `[data-testid="rf__node-${CSS.escape(t.id)}"]`,
    );
    if (el) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        minL = Math.min(minL, r.left - regionRect.left);
        minT = Math.min(minT, r.top - regionRect.top);
        maxR = Math.max(maxR, r.right - regionRect.left);
        maxB = Math.max(maxB, r.bottom - regionRect.top);
      }
    }
  }

  if (sharedFrameId && Number.isFinite(minT)) {
    const frameEl = region.querySelector<HTMLElement>(
      `[data-testid="rf__node-${CSS.escape(sharedFrameId)}"]`,
    );
    if (frameEl) {
      const fr = frameEl.getBoundingClientRect();
      if (fr.width > 0 && fr.height > 0) {
        const frameTop = fr.top - regionRect.top;
        // Lift above the Group Frame header whenever member top is close enough to collide with `.frame-header`
        if (minT - frameTop < stackHeight + 48) {
          minT = Math.min(minT, frameTop);
          minL = Math.min(minL, fr.left - regionRect.left);
          maxR = Math.max(maxR, fr.right - regionRect.left);
        }
      }
    }
  }

  if (!Number.isFinite(minL)) {
    const zoom = view.zoom > 0 ? view.zoom : 1;
    for (const t of targets) {
      minL = Math.min(minL, view.x + t.x * zoom);
      minT = Math.min(minT, view.y + t.y * zoom);
      maxR = Math.max(maxR, view.x + (t.x + t.w) * zoom);
      maxB = Math.max(maxB, view.y + (t.y + t.h) * zoom);
    }
  }

  if (!Number.isFinite(minL)) {
    return {
      centerX: Math.round(regionRect.width / 2),
      top: 76,
    };
  }

  const halfW = capsuleWidth / 2;
  const leftPad = regionRect.width >= 640 ? 78 : 16;
  const rightPad = 16;
  const rawCenter = (minL + maxR) / 2;
  const minCenter = Math.min(regionRect.width / 2, leftPad + halfW);
  const maxCenter = Math.max(minCenter, regionRect.width - rightPad - halfW);
  const centerX = Math.round(Math.max(minCenter, Math.min(rawCenter, maxCenter)));

  // 14px crisp air gap above selected card(s); gracefully flip below if card top sits under top A3 island
  const airGap = 14;
  const topSafeCeiling = 60;
  let top = Math.round(minT - stackHeight - airGap);
  if (top < topSafeCeiling) {
    const belowCandidate = Math.round(maxB + airGap);
    if (belowCandidate + stackHeight <= regionRect.height - 56) {
      top = belowCandidate;
    } else {
      top = topSafeCeiling;
    }
  }
  top = Math.max(topSafeCeiling, Math.min(regionRect.height - stackHeight - 16, top));

  return { centerX, top };
}

export function CanvasInlineAiPopover({
  canvasRegionRef,
  pushToast,
}: {
  canvasRegionRef: RefObject<HTMLDivElement | null>;
  pushToast?: (msg: string) => void;
}) {
  const w = useWorkspace();
  const ai = useInlineCanvasAi(canvasRegionRef, pushToast);
  const anchorRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [coords, setCoords] = useState<CapsuleAnchor | null>(null);

  const showWhisper = Boolean(ai.error || ai.hasThinVideoTarget);
  const stackHeight = showWhisper ? 58 : 36;

  // Morph transition: hide .node-toolbar / .youjula-multi-toolbar seamlessly while Form 1 capsule is open
  useLayoutEffect(() => {
    const region = canvasRegionRef.current;
    if (!region) return;
    if (ai.open && ai.targets.length > 0) {
      region.setAttribute("data-inline-ai-open", "true");
    } else {
      region.removeAttribute("data-inline-ai-open");
    }
    return () => {
      region.removeAttribute("data-inline-ai-open");
    };
  }, [ai.open, ai.targets.length, canvasRegionRef]);

  const syncPosition = useCallback(() => {
    const region = canvasRegionRef.current;
    if (!ai.open || ai.targets.length === 0 || !region) {
      setCoords(null);
      return;
    }
    const width = Math.min(404, Math.max(260, region.clientWidth - 32));
    const next = measureSelectionCapsuleAnchor(
      region,
      ai.targets,
      w.view,
      width,
      stackHeight,
    );
    setCoords((prev) =>
      prev && next && prev.centerX === next.centerX && prev.top === next.top
        ? prev
        : next,
    );
  }, [ai.open, ai.targets, canvasRegionRef, stackHeight, w.view]);

  useLayoutEffect(() => {
    syncPosition();
  }, [syncPosition, ai.error, w.cards]);

  useEffect(() => {
    if (!ai.open) return;
    const view = canvasRegionRef.current?.ownerDocument.defaultView ?? window;
    let raf = 0;
    const scheduleSync = () => {
      if (raf) view.cancelAnimationFrame(raf);
      raf = view.requestAnimationFrame(syncPosition);
    };
    const unsubResize = subscribeHostResize(scheduleSync);
    view.addEventListener("resize", scheduleSync);
    const unsubViewport = isViewportHost(w) ? w.subscribeViewport(scheduleSync) : () => {};
    return () => {
      if (raf) view.cancelAnimationFrame(raf);
      unsubResize();
      view.removeEventListener("resize", scheduleSync);
      unsubViewport();
    };
  }, [ai.open, canvasRegionRef, syncPosition, w]);

  useEffect(() => {
    if (!ai.open) return;
    const view = canvasRegionRef.current?.ownerDocument.defaultView ?? window;
    const focusTimer = view.requestAnimationFrame(() => inputRef.current?.focus());
    const onPointerDown = (e: PointerEvent) => {
      if (ai.streaming) return;
      if (
        anchorRef.current &&
        !e.composedPath().includes(anchorRef.current)
      ) {
        ai.closePopover();
      }
    };
    view.addEventListener("pointerdown", onPointerDown);
    return () => {
      view.cancelAnimationFrame(focusTimer);
      view.removeEventListener("pointerdown", onPointerDown);
    };
  }, [ai.open, ai.streaming, ai.closePopover, canvasRegionRef]);

  if (!ai.open || ai.targets.length === 0 || !coords) return null;

  const hasInputText = ai.promptInput.trim().length > 0;
  const visibleVerbs = hasInputText
    ? ai.quickVerbs.filter((v) => v.mode === "dispatch-external")
    : ai.quickVerbs;
  const singleEditable =
    ai.targets.length === 1 &&
    !ai.targets[0].versionId &&
    (ai.targets[0].kind === "note" || ai.targets[0].kind === "checklist");
  const placeholder =
    ai.targets.length > 1
      ? uiText("对已选 {} 张卡下达指令…", ai.targets.length)
      : singleEditable
        ? uiText("写一句要求，回车直接改…")
        : uiText("写一句要求，回车生成卡片…");

  return (
    <div
      ref={anchorRef}
      className="yj-inline-ai-anchor nodrag nopan nowheel"
      style={{ left: coords.centerX, top: coords.top }}
    >
      {showWhisper && (
        <div
          className={`yj-inline-ai-whisper ${ai.error ? "is-err" : ""}`}
          role={ai.error ? "alert" : "status"}
        >
          <span>
            {ai.error || uiText("短视频仅含标题简介")}
          </span>
          {(ai.hasThinVideoTarget || Boolean(ai.externalExtractPrompt) || Boolean(ai.externalHandoffLabel)) && (
            <>
              <span aria-hidden="true"> · </span>
              <button
                type="button"
                onClick={() => void ai.dispatchExternalWithSlot()}
              >
                {ai.externalHandoffLabel || uiText("派外部提取字幕")}
              </button>
            </>
          )}
        </div>
      )}

      <div
        className="yj-inline-ai-capsule yj-inline-ai-popover nodrag nopan nowheel"
        role="dialog"
        aria-label={uiText("画布近身 AI 胶囊")}
      >
        <span
          className={`yj-inline-ai-spark ${ai.streaming ? "is-streaming" : ""}`}
          aria-hidden="true"
        >
          <Sparkles size={13.5} strokeWidth={1.85} />
        </span>

        {ai.streaming ? (
          <>
            <span className="yj-inline-ai-live" role="status">
              {ai.streamStatusText}
            </span>
            <button
              type="button"
              className="yj-inline-ai-enter is-stop"
              onClick={ai.stopStreaming}
              aria-label={uiText("停止生成")}
              title={uiText("停止生成")}
            >
              <Square size={9.5} strokeWidth={2.4} />
            </button>
          </>
        ) : (
          <>
            <input
              ref={inputRef}
              type="text"
              className="yj-inline-ai-input"
              aria-label={uiText("向当前选区下达 AI 指令")}
              placeholder={placeholder}
              value={ai.promptInput}
              onChange={(e) => ai.setPromptInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  ai.closePopover();
                } else if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  e.stopPropagation();
                  if (hasInputText) {
                    void ai.runAction(ai.promptInput, "auto", uiText("AI 整理"));
                  }
                }
              }}
            />

            {visibleVerbs.length > 0 && (
              <div className="yj-inline-ai-ghosts" role="group" aria-label={uiText("快捷动作")}>
                {visibleVerbs.map((verb) => (
                  <button
                    key={verb.id}
                    type="button"
                    className="yj-inline-ai-gverb"
                    disabled={!w.writable || w.busy}
                    title={
                      hasInputText && verb.mode === "dispatch-external"
                        ? uiText("带着当前输入的要求派给外部 AI")
                        : undefined
                    }
                    onClick={() => void ai.runAction(verb.prompt, verb.mode, verb.label)}
                  >
                    {verb.label}
                  </button>
                ))}
              </div>
            )}

            <button
              type="button"
              className={`yj-inline-ai-enter ${hasInputText ? "" : "is-idle"}`}
              disabled={!hasInputText || !w.writable || w.busy}
              onClick={() => void ai.runAction(ai.promptInput, "auto", uiText("AI 整理"))}
              aria-label={uiText("执行 AI 指令")}
              title={uiText("执行 (Enter)")}
            >
              <ArrowRight size={12} strokeWidth={2.2} />
            </button>
          </>
        )}
      </div>
    </div>
  );
}
