import { uiText } from "../../shared/index.ts";
import { useWorkspace } from "../../core/index.ts";

export function CanvasRecoveryBanner() {
  const w = useWorkspace();
  if (!w.error) return null;
  return (
    <div className="error-banner">
      <span>{w.error}</span>
      <button type="button" onClick={() => w.exportDrafts()}>
        {uiText("导出草稿")}
      </button>
      {w.pending && (
        <button type="button" onClick={() => void w.reconcile()}>
          {uiText("对账原命令")}
        </button>
      )}
      <button
        type="button"
        onClick={() => {
          w.error = "";
          w.notify();
        }}
      >
        {uiText("关闭提示")}
      </button>
    </div>
  );
}
