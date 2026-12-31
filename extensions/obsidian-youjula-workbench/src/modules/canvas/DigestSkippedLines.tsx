import { uiText } from "../../shared/index.ts";
import { useState } from "react";
import { ChevronRight } from "lucide-react";
import type { DecisionSkipReason, DecisionSkippedLine } from "../../core/domain.ts";

const SKIP_LABELS: Record<DecisionSkipReason, string> = {
  get code_block() { return uiText("代码块"); },
  get structure() { return uiText("表格/标题"); },
  get too_short() { return uiText("过短"); },
  get boilerplate() { return uiText("寒暄/套话"); },
  get duplicate() { return uiText("重复"); },
  get low_score() { return uiText("低置信"); },
  get max_limit() { return uiText("超上限"); },
  get model_ignore() { return uiText("模型忽略"); },
  get no_metric_value() { return uiText("无数值"); },
};

export function DigestSkippedLines({ skipped }: { skipped: readonly DecisionSkippedLine[] }) {
  const [open, setOpen] = useState(false);
  if (skipped.length === 0) return null;

  const counts = new Map<DecisionSkipReason, number>();
  for (const item of skipped) {
    counts.set(item.reason, (counts.get(item.reason) ?? 0) + 1);
  }
  const summary = [...counts.entries()]
    .map(([reason, n]) => `${SKIP_LABELS[reason] ?? reason} ${n}`)
    .join(" · ");

  return (
    <div className="yj-digest-skipped">
      <button
        type="button"
        className="yj-digest-skipped-toggle"
        aria-expanded={open}
        title={summary}
        onClick={() => setOpen((v) => !v)}
      >
        <ChevronRight
          size={12}
          strokeWidth={2}
          className={`yj-digest-skipped-chev ${open ? "is-open" : ""}`}
          aria-hidden="true"
        />
        <span>{uiText("已跳过")} {skipped.length} {uiText("句 ·")} {open ? uiText("收起原因") : uiText("查看原因")}</span>
        <span className="yj-digest-skipped-sum">{summary}</span>
      </button>
      {open && (
        <ul className="yj-digest-skipped-list nowheel">
          {skipped.map((item, idx) => (
            <li key={`${item.reason}-${idx}`} className="yj-digest-skipped-row">
              <span className="yj-digest-skipped-tag tnum">
                {SKIP_LABELS[item.reason] ?? item.reason}
                {item.score !== undefined ? ` ${item.score.toFixed(2)}` : ""}
              </span>
              <span className="yj-digest-skipped-text" title={item.text}>
                {item.text}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
