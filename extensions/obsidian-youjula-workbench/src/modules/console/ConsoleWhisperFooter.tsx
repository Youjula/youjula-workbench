import { tr } from "../../shared/index.ts";
export function ConsoleWhisperFooter({
  bordered,
  statusIsOffline,
  statusText,
  onOpenSystem,
}: {
  bordered: boolean;
  statusIsOffline: boolean;
  statusText: string;
  onOpenSystem: () => void;
}) {
  return (
    <div className={bordered ? "yj-cmd-footer-bordered" : "yj-cmd-whisper-footer"}>
      <button
        type="button"
        className="yj-whisper-status-btn"
        onClick={onOpenSystem}
        title={tr("点击进入系统设置检查连接", "Open settings to check your connection")}
      >
        <span className={`yj-status-dot ${statusIsOffline ? "offline" : ""}`} />
        <span>{statusText}</span>
      </button>
      <span className="yj-architect-mark">
        Architect <strong>Youjula</strong>
      </span>
    </div>
  );
}
