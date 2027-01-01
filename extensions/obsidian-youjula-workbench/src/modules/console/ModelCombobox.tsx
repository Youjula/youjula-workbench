import { tr } from "../../shared/index.ts";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Loader2, RefreshCw } from "lucide-react";

export function ModelCombobox({
  label,
  value,
  ariaLabel,
  placeholder,
  models,
  loading,
  statusText,
  onChange,
  onFetchModels,
}: {
  label: string;
  value: string;
  ariaLabel: string;
  placeholder?: string;
  models: string[];
  loading: boolean;
  statusText: string;
  onChange: (nextValue: string) => void;
  onFetchModels: () => Promise<void>;
}) {
  const inputId = useId();
  const listId = useId();
  const wrapRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [filterMode, setFilterMode] = useState<"all" | "query">("all");
  const [activeIdx, setActiveIdx] = useState(0);

  const visibleModels = useMemo(() => {
    if (filterMode === "all") return models;
    const q = value.trim().toLowerCase();
    if (!q) return models;
    return models.filter((id) => id.toLowerCase().includes(q));
  }, [filterMode, models, value]);

  useEffect(() => {
    const wrap = wrapRef.current;
    if (!open || !wrap) return;
    const doc = wrap.ownerDocument;
    const view = doc.defaultView;
    const onPointerDown = (e: PointerEvent) => {
      if (!e.composedPath().includes(wrap)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing) return;
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      inputRef.current?.focus();
    };
    doc.addEventListener("pointerdown", onPointerDown, true);
    view?.addEventListener("keydown", onKeyDown, true);
    return () => {
      doc.removeEventListener("pointerdown", onPointerDown, true);
      view?.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const selIdx = visibleModels.indexOf(value);
    setActiveIdx(selIdx >= 0 ? selIdx : 0);
  }, [open, visibleModels, value]);

  const handleToggleMenu = () => {
    setFilterMode("all");
    setOpen((prev) => {
      const next = !prev;
      if (next) inputRef.current?.focus();
      return next;
    });
  };

  const handleSelect = (id: string) => {
    onChange(id);
    setOpen(false);
    inputRef.current?.focus();
  };

  const trimmedValue = value.trim();
  const hasExactMatch = visibleModels.some((id) => id === trimmedValue);

  return (
    <div className="yj-set-field">
      <div className="yj-field-row">
        <label className="yj-field-label" htmlFor={inputId}>
          {label}
        </label>
        {statusText && (
          <span className="yj-field-hint tnum" title={statusText}>
            {statusText}
          </span>
        )}
      </div>
      <div className="yj-set-combo">
        <div ref={wrapRef} className="yj-combo-wrap">
          <input
            ref={inputRef}
            id={inputId}
            className="yj-input yj-mono has-eye"
            type="text"
            role="combobox"
            aria-label={ariaLabel}
            aria-expanded={open}
            aria-controls={open ? listId : undefined}
            aria-autocomplete="list"
            autoComplete="off"
            spellCheck={false}
            placeholder={placeholder}
            value={value}
            onChange={(e) => {
              onChange(e.target.value);
              setFilterMode("query");
              if (models.length > 0) setOpen(true);
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                if (!open) {
                  setFilterMode("all");
                  setOpen(true);
                  return;
                }
                if (visibleModels.length > 0) {
                  setActiveIdx((i) => (i + 1) % visibleModels.length);
                }
              } else if (e.key === "ArrowUp" && open && visibleModels.length > 0) {
                e.preventDefault();
                setActiveIdx((i) => (i - 1 + visibleModels.length) % visibleModels.length);
              } else if (e.key === "Enter" && open) {
                if (visibleModels.length > 0 && visibleModels[activeIdx]) {
                  e.preventDefault();
                  handleSelect(visibleModels[activeIdx]);
                } else {
                  setOpen(false);
                }
              }
            }}
          />
          <button
            type="button"
            className={`yj-eye-btn yj-combo-chev ${open ? "is-open" : ""}`}
            aria-label={tr("展开模型列表", "Show model list")}
            title={tr("展开全部已拉取模型", "Show all available models")}
            onClick={handleToggleMenu}
          >
            <ChevronDown size={14} strokeWidth={1.8} aria-hidden="true" />
          </button>

          {open && (
            <div
              id={listId}
              className="yj-combo-pop nowheel"
              role="listbox"
              aria-label={tr("可选模型列表", "Available models")}
            >
              {models.length === 0 ? (
                <div className="yj-combo-empty">
                  <span>{loading ? tr("正在拉取模型…", "Fetching models…") : tr("暂无已拉取模型", "No models loaded")}</span>
                  <button
                    type="button"
                    className="yj-combo-fetch-btn"
                    disabled={loading}
                    onClick={() => void onFetchModels()}
                  >
                    {loading && (
                      <Loader2 size={11} strokeWidth={2} className="yj-spin" aria-hidden="true" />
                    )}
                    <span>{loading ? tr("拉取中", "Loading") : tr("获取模型", "Get models")}</span>
                  </button>
                </div>
              ) : visibleModels.length === 0 ? (
                <button
                  type="button"
                  role="option"
                  aria-selected={true}
                  className="yj-combo-opt is-active"
                  onClick={() => handleSelect(trimmedValue)}
                >
                  <span className="yj-combo-opt-label yj-mono">
                    {tr("使用自定义模型 “", "Use custom model “")}{trimmedValue}”
                  </span>
                </button>
              ) : (
                <>
                  {visibleModels.map((id, idx) => {
                    const selected = id === value;
                    const active = idx === activeIdx;
                    return (
                      <button
                        key={id}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        className={`yj-combo-opt ${active ? "is-active" : ""} ${selected ? "is-selected" : ""}`}
                        onMouseEnter={() => setActiveIdx(idx)}
                        onClick={() => handleSelect(id)}
                      >
                        <span className="yj-combo-opt-label yj-mono">{id}</span>
                        {selected && (
                          <Check
                            size={13}
                            strokeWidth={2}
                            className="yj-combo-check"
                            aria-hidden="true"
                          />
                        )}
                      </button>
                    );
                  })}
                  {filterMode === "query" && trimmedValue && !hasExactMatch && (
                    <button
                      type="button"
                      role="option"
                      aria-selected={false}
                      className="yj-combo-opt yj-combo-custom"
                      onClick={() => handleSelect(trimmedValue)}
                    >
                      <span className="yj-combo-opt-label yj-mono">
                        {tr("保留自定义 “", "Keep custom model “")}{trimmedValue}”
                      </span>
                    </button>
                  )}
                </>
              )}
            </div>
          )}
        </div>
        <button
          type="button"
          className="yj-set-icon-btn"
          aria-label={tr("刷新模型列表", "Refresh models")}
          title={tr("刷新模型列表", "Refresh models")}
          disabled={loading}
          onClick={() => void onFetchModels()}
        >
          <RefreshCw
            size={13}
            strokeWidth={1.75}
            aria-hidden="true"
            className={loading ? "yj-spin" : undefined}
          />
        </button>
      </div>
    </div>
  );
}
