import { viewFrame, viewWindow } from "../application/viewWindow";
// yj-patch: uiLanguage:CockpitInlineEditors
import { tr, uiText } from "../../../shared/index.ts";
// yj-patch: features/CockpitInlineEditors.tsx:cockpitInlineEditors
import { useEffect, useLayoutEffect, useRef, useState, type FocusEvent, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { AlertTriangle, Trash2, X } from "lucide-react";
import type { CockpitEditorStepState, CockpitKpiTone } from "../../shared/domain/cockpitEditor";
import type { CockpitKpiItem, CockpitPipeStep, CockpitPriority } from "../../shared/domain/cockpitMarkdown";

export const PRIORITY_CYCLE: Record<CockpitPriority, CockpitPriority> = { P0: "P1", P1: "P2", P2: "P0" };

export function nextStepState(state: CockpitEditorStepState): CockpitEditorStepState {
  if (state === "ok") return "mid";
  if (state === "mid") return "run";
  if (state === "run") return "wait";
  return "ok";
}

export function formatPipeExpression(steps: CockpitPipeStep[]): string {
  return steps.map((s) => (s.active ? `*${s.text}*` : s.text)).join(" -> ");
}

export function renderStepStatus(state: CockpitEditorStepState) {
  if (state === "ok") return <span className="yj-ck-st is-ok"><span className="yj-ck-dot is-ok" aria-hidden="true" />{tr("通过", "Passed")}</span>;
  if (state === "mid") return <span className="yj-ck-st is-mid"><span className="yj-ck-dot is-mid" aria-hidden="true" />{tr("基础", "Basic")}</span>;
  if (state === "run") return <span className="yj-ck-st is-run">{tr("待验收", "For review")}</span>;
  if (state === "todo") return <span className="yj-ck-st is-todo"><span className="yj-ck-dot is-todo" aria-hidden="true" />{uiText("待办")}</span>;
  return <span className="yj-ck-st is-wait"><span className="yj-ck-dot is-wait" aria-hidden="true" />{tr("待验", "To verify")}</span>;
}

const stopEvt = (e: { stopPropagation: () => void }) => e.stopPropagation();
const keepFocus = (e: { preventDefault: () => void; stopPropagation: () => void }) => {
  e.preventDefault();
  e.stopPropagation();
};

function useCaptureEscape<T extends HTMLElement>(onCancel: () => void) {
  const ref = useRef<T>(null);
  const cancelledRef = useRef(false);
  const submittedRef = useRef(false);
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;

  useEffect(() => {
    const view = viewWindow(ref.current);
    const onWinKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.key !== "Escape") return;
      const el = ref.current;
      if (!el || !el.contains(el.ownerDocument.activeElement)) return;
      e.preventDefault();
      e.stopPropagation();
      cancelledRef.current = true;
      onCancelRef.current();
    };
    view.addEventListener("keydown", onWinKeyDown, true);
    return () => view.removeEventListener("keydown", onWinKeyDown, true);
  }, []);

  const cancel = () => {
    if (cancelledRef.current) return;
    cancelledRef.current = true;
    onCancelRef.current();
  };
  const guardSubmit = (fn: () => void) => {
    if (cancelledRef.current || submittedRef.current) return;
    submittedRef.current = true;
    fn();
  };
  return { ref, cancelledRef, submittedRef, cancel, guardSubmit };
}

/** Frameless single-line in-place input that inherits exact surrounding typography. */
export function SeamlessInput({
  initialValue,
  placeholder,
  ariaLabel,
  className = "",
  allowEmpty = false,
  onSave,
  onCancel,
}: {
  initialValue: string;
  placeholder?: string;
  ariaLabel: string;
  className?: string;
  allowEmpty?: boolean;
  onSave: (value: string) => void;
  onCancel: () => void;
}) {
  const [val, setVal] = useState(initialValue);
  const f = useCaptureEscape<HTMLInputElement>(onCancel);

  const commit = () => {
    const clean = val.trim();
    if (!clean && !allowEmpty) return f.cancel();
    if (clean === initialValue.trim()) return f.cancel();
    f.guardSubmit(() => onSave(clean));
  };

  return (
    <input
      ref={f.ref}
      type="text"
      autoFocus
      className={`yj-ck-seamless-input nodrag nopan ${className}`}
      value={val}
      placeholder={placeholder}
      aria-label={ariaLabel}
      onPointerDown={stopEvt}
      onMouseDown={stopEvt}
      onClick={stopEvt}
      onChange={(e) => setVal(e.target.value)}
      onKeyDown={(e: ReactKeyboardEvent<HTMLInputElement>) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Enter") {
          e.preventDefault();
          e.stopPropagation();
          commit();
        } else if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          f.cancel();
        }
      }}
      onBlur={commit}
    />
  );
}

/** Frameless inline textarea for track quotes; Ctrl+Enter or blur saves, Escape cancels. */
export function SeamlessQuoteEditor({
  initialQuote,
  onSave,
  onCancel,
}: {
  initialQuote: string;
  onSave: (quoteText: string) => void;
  onCancel: () => void;
}) {
  const [text, setText] = useState(initialQuote);
  const f = useCaptureEscape<HTMLTextAreaElement>(onCancel);

  const commit = () => {
    const clean = text.trim();
    if (clean === initialQuote.trim()) return f.cancel();
    f.guardSubmit(() => onSave(clean));
  };

  return (
    <textarea
      ref={f.ref}
      autoFocus
      rows={2}
      className="yj-ck-seamless-textarea nodrag nopan"
      value={text}
      placeholder={uiText("输入原话依据，留空清除")}
      aria-label={uiText("原话依据")}
      onPointerDown={stopEvt}
      onMouseDown={stopEvt}
      onClick={stopEvt}
      onChange={(e) => setText(e.target.value)}
      onKeyDown={(e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
        if (e.nativeEvent.isComposing) return;
        if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
          e.preventDefault();
          e.stopPropagation();
          commit();
        } else if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          f.cancel();
        }
      }}
      onBlur={commit}
    />
  );
}

/** Hover-only lightweight remove icon (single-click for minor rows). */
export function HoverRemoveButton({ ariaLabel, onClick }: { ariaLabel: string; onClick: () => void }) {
  return (
    <button
      type="button"
      className="yj-ck-hover-del nodrag nopan"
      aria-label={ariaLabel}
      title={ariaLabel}
      onPointerDown={stopEvt}
      onClick={(e) => {
        stopEvt(e);
        onClick();
      }}
    >
      <X size={12} strokeWidth={2} />
    </button>
  );
}

/** Hover-only destructive delete with inline 2-click confirmation (zero browser dialogs). */
export function InlineConfirmDeleteButton({
  ariaLabel,
  confirmLabel = uiText("删除"),
  onConfirm,
}: {
  ariaLabel: string;
  confirmLabel?: string;
  onConfirm: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  if (confirming) {
    return (
      <span className="yj-ck-inline-confirm nodrag nopan" onClick={stopEvt}>
        <button
          type="button"
          className="yj-ck-mini-btn is-danger nodrag nopan"
          onPointerDown={stopEvt}
          onClick={(e) => {
            stopEvt(e);
            setConfirming(false);
            onConfirm();
          }}
        >
          {confirmLabel}
        </button>
        <button
          type="button"
          className="yj-ck-mini-btn is-ghost nodrag nopan"
          onPointerDown={stopEvt}
          onClick={(e) => {
            stopEvt(e);
            setConfirming(false);
          }}
        >
          {uiText("取消")}
        </button>
      </span>
    );
  }
  return (
    <button
      type="button"
      className="yj-ck-hover-del is-trash nodrag nopan"
      aria-label={ariaLabel}
      title={ariaLabel}
      onPointerDown={stopEvt}
      onClick={(e) => {
        stopEvt(e);
        setConfirming(true);
      }}
    >
      <Trash2 size={11.5} strokeWidth={1.9} />
    </button>
  );
}

/** Strictly in-cell KPI editor (same 1/4 grid footprint, zero row explosion). */
export function KpiCellInlineEditor({
  kpi,
  onSave,
  onCancel,
}: {
  kpi?: CockpitKpiItem;
  onSave: (val: { label: string; value: string; sub: string; tone: CockpitKpiTone }) => void;
  onCancel: () => void;
}) {
  const initTone: CockpitKpiTone = kpi?.warn ? "warn" : "neutral";
  const initPrimary = kpi ? (kpi.warn ? kpi.label : kpi.value) : "";
  const initSecondary = kpi
    ? kpi.warn
      ? kpi.value
      : kpi.sub && kpi.label
        ? `${kpi.label} · ${kpi.sub}`
        : kpi.label || kpi.sub
    : "";

  const [tone, setTone] = useState<CockpitKpiTone>(initTone);
  const [primary, setPrimary] = useState(initPrimary);
  const [secondary, setSecondary] = useState(initSecondary);
  const f = useCaptureEscape<HTMLDivElement>(onCancel);

  const commit = () => {
    const p = primary.trim();
    const s = secondary.trim();
    if (!p && !s) return f.cancel();
    if (tone === "warn") {
      const nextLabel = p || kpi?.label || uiText("警示");
      const nextValue = s || kpi?.value || p;
      if (kpi && tone === initTone && nextLabel === kpi.label && nextValue === kpi.value) return f.cancel();
      f.guardSubmit(() => onSave({ label: nextLabel, value: nextValue, sub: "", tone: "warn" }));
      return;
    }
    const sep = s.indexOf("·");
    const nextLabel = sep >= 0 ? s.slice(0, sep).trim() : s || kpi?.label || uiText("指标");
    const nextSub = sep >= 0 ? s.slice(sep + 1).trim() : "";
    const nextValue = p || kpi?.value || "-";
    if (kpi && tone === initTone && nextLabel === kpi.label && nextValue === kpi.value && nextSub === kpi.sub) {
      return f.cancel();
    }
    f.guardSubmit(() => onSave({ label: nextLabel, value: nextValue, sub: nextSub, tone: "neutral" }));
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      commit();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      f.cancel();
    }
  };

  const onBlur = (e: FocusEvent<HTMLDivElement>) => {
    if (f.cancelledRef.current || f.submittedRef.current) return;
    if (e.relatedTarget && f.ref.current?.contains(e.relatedTarget)) return;
    commit();
  };

  return (
    <div
      ref={f.ref}
      data-cockpit-kpi-editor="true"
      className={`yj-ck-kpi-cell is-inline-editing ${tone === "warn" ? "is-warn" : ""}`}
      onPointerDown={stopEvt}
      onMouseDown={stopEvt}
      onClick={stopEvt}
      onBlur={onBlur}
    >
      <input
        type="text"
        autoFocus
        className="yj-ck-seamless-input yj-ck-kpi-val nodrag nopan"
        value={primary}
        placeholder={tone === "warn" ? uiText("警示标题") : uiText("数值")}
        aria-label={tone === "warn" ? uiText("警示标题") : uiText("指标数值")}
        onChange={(e) => setPrimary(e.target.value)}
        onKeyDown={onKeyDown}
      />
      <input
        type="text"
        className="yj-ck-seamless-input yj-ck-kpi-lbl nodrag nopan"
        value={secondary}
        placeholder={tone === "warn" ? uiText("说明") : uiText("名称 · 副标")}
        aria-label={tone === "warn" ? uiText("警示说明") : uiText("指标名称与副标")}
        onChange={(e) => setSecondary(e.target.value)}
        onKeyDown={onKeyDown}
      />
      <button
        type="button"
        className={`yj-ck-kpi-tone-btn nodrag nopan ${tone === "warn" ? "is-warn" : ""}`}
        aria-label={tone === "warn" ? uiText("切换为普通样式") : uiText("切换为警示样式")}
        title={tone === "warn" ? uiText("切回普通") : uiText("设为警示")}
        onMouseDown={keepFocus}
        onClick={(e) => {
          stopEvt(e);
          const nextTone: CockpitKpiTone = tone === "warn" ? "neutral" : "warn";
          setTone(nextTone);
          const p = primary.trim();
          const s = secondary.trim();
          if (p && s) {
            setPrimary(s);
            setSecondary(p);
          }
        }}
      >
        <AlertTriangle size={10} strokeWidth={2.2} />
      </button>
    </div>
  );
}

/** Borderless auto-grow textarea for long Chinese titles/notes (Enter saves, Shift+Enter newline, Esc cancels, IME safe). */
export function SeamlessTextarea({
  initialValue,
  placeholder,
  ariaLabel,
  className = "",
  allowEmpty = false,
  onSave,
  onCancel,
}: {
  initialValue: string;
  placeholder?: string;
  ariaLabel: string;
  className?: string;
  allowEmpty?: boolean;
  onSave: (value: string) => void;
  onCancel: () => void;
}) {
  const [val, setVal] = useState(initialValue);
  const f = useCaptureEscape<HTMLTextAreaElement>(onCancel);

  useLayoutEffect(() => {
    const syncHeight = () => {
      const el = f.ref.current;
      if (!el) return;
      el.style.removeProperty("height");
      el.style.height = `${Math.max(el.scrollHeight, 18)}px`;
    };
    syncHeight();
    return viewFrame(f.ref.current, syncHeight);
  }, [val, f.ref]);

  const commit = () => {
    const clean = val.replace(/\s*[\r\n]+\s*/g, " ").trim();
    if (!clean && !allowEmpty) return f.cancel();
    if (clean === initialValue.replace(/\s*[\r\n]+\s*/g, " ").trim()) return f.cancel();
    f.guardSubmit(() => onSave(clean));
  };

  return (
    <textarea
      ref={f.ref}
      rows={1}
      autoFocus
      className={`yj-ck-seamless-ta nodrag nopan ${className}`}
      value={val}
      placeholder={placeholder}
      aria-label={ariaLabel}
      onPointerDown={stopEvt}
      onMouseDown={stopEvt}
      onClick={stopEvt}
      onChange={(e) => setVal(e.target.value)}
      onKeyDown={(e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault();
          e.stopPropagation();
          commit();
        } else if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          f.cancel();
        }
      }}
      onBlur={commit}
    />
  );
}

/** Monospace source editor for a single free `##` section (Ctrl/Cmd+Enter or blur commits; Esc cancels). */
export function ExtraSectionSourceEditor({
  initialBody,
  heading,
  onSave,
  onCancel,
}: {
  initialBody: string;
  heading: string;
  onSave: (body: string) => void;
  onCancel: () => void;
}) {
  const [val, setVal] = useState(initialBody);
  const f = useCaptureEscape<HTMLTextAreaElement>(onCancel);

  const commit = () => {
    const norm = (s: string) => s.replace(/\r\n/g, "\n").replace(/\r/g, "\n").replace(/\n+$/, "");
    if (norm(val) === norm(initialBody)) return f.cancel();
    f.guardSubmit(() => onSave(val));
  };

  return (
    <textarea
      ref={f.ref}
      autoFocus
      className="yj-ck-md-block nodrag nopan"
      value={val}
      aria-label={uiText("编辑 {} Markdown 原文", heading)}
      placeholder={uiText("在此编辑本段 Markdown 原文（表格、列表、代码块均可）")}
      onPointerDown={stopEvt}
      onMouseDown={stopEvt}
      onClick={stopEvt}
      onChange={(e) => setVal(e.target.value)}
      onKeyDown={(e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
        if (e.nativeEvent.isComposing) return;
        if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
          e.preventDefault();
          e.stopPropagation();
          commit();
        } else if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          f.cancel();
        }
      }}
      onBlur={commit}
    />
  );
}
