import { uiText } from "../../shared/index.ts";
import { FileText, Link2, PanelsTopLeft, Plus } from "lucide-react";

/** A viewport hint only. The blank board owns no sample sources or attachments. */
export function CanvasEmptyHint({ busy, onCreate, onExample }: {
  busy: boolean;
  onCreate: () => void;
  onExample: () => void;
}) {
  return (
    <div className="yj-empty-canvas">
      <div className="yj-empty-guide">
        <div className="yj-empty-sketch" aria-hidden="true">
          <span><Link2 size={20} strokeWidth={1.75} /></span>
          <span><FileText size={23} strokeWidth={1.6} /></span>
        </div>
        <strong>{uiText("从第一张卡片开始")}</strong>
        <span>{uiText("粘贴文字或链接，也可以直接拖入文件")}</span>
        <div className="yj-empty-actions nodrag nopan">
          <button type="button" disabled={busy} onClick={onCreate}>
            <Plus size={16} strokeWidth={2} aria-hidden="true" />
            {uiText("新建便签")}
          </button>
          <button type="button" className="yj-empty-example" disabled={busy} onClick={onExample}
            title={uiText("选择示例场景，首次打开会新建独立画板")}>
            <PanelsTopLeft size={15} strokeWidth={1.75} aria-hidden="true" />
            {uiText("打开示例画板")}
          </button>
        </div>
      </div>
    </div>
  );
}
