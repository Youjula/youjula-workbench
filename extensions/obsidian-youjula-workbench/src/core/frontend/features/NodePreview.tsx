// yj-patch: uiLanguage:NodePreview
import { uiText } from "../../../shared/index.ts";
// yj-patch: NodePreview:checklistAndColumn
import type { Card } from "../../shared/domain/model";
import { summarizeChecklist } from "../../shared/domain/checklist";
// yj-patch: NodePreview:liveFrame
import { parseLiveFrameConfig } from "../../shared/domain/liveFrame";

// Gesture-only presentation: no Workspace, reader, editor or resource effects.
export function NodePreview({ card }: { card: Card }) {
  if (card.kind === "live-frame") {
    const cfg = parseLiveFrameConfig(card.text);
    const isCockpit = cfg?.format === "md" && cfg.view === "cockpit";
    return (
      <>
        <header>{card.title}</header>
        <div className="note-body">
          <small>
            {isCockpit
              ? uiText("项目控台 · 单源 Markdown")
              : uiText("嵌入文件 · {}", (cfg?.format ?? "md").toUpperCase())}
          </small>
          <p>{cfg?.path ?? card.text.slice(0, 200)}</p>
        </div>
      </>
    );
  }
  // yj-patch: NodePreview:subboard
  if (card.kind === "subboard") {
    return (
      <>
        <header>{card.title}</header>
        <div className="note-body">
          <small>{uiText("子画板入口")}</small>
        </div>
      </>
    );
  }
  if (card.frame) {
    return (
      <header className="frame-header">
        <span>{card.title}</span>
        {card.frame.layout === "column" && <small>{uiText("分栏")}</small>}
      </header>
    );
  }
  if (card.kind === "checklist") {
    const summary = summarizeChecklist(card.text);
    return (
      <>
        <header>{card.title}</header>
        <div className="note-body">
          <small>
            {uiText("待办清单 ·")} {summary.done}/{summary.total} {uiText("· 引用副本预览")}
          </small>
          <p>
            {summary.items
              .slice(0, 4)
              .map((it) => `${it.checked ? "[x]" : "[ ]"} ${it.text}`)
              .join("\n") || uiText("暂无待办条目")}
          </p>
        </div>
      </>
    );
  }
  return (
    <>
      <header>{card.title}</header>
      <div className="note-body">
        <small>{card.kind} {uiText("· 引用副本预览")}</small>
        <p>{card.text.slice(0, 240)}</p>
      </div>
    </>
  );
}
