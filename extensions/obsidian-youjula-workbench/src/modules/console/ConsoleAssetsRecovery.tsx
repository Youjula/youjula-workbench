import { tr } from "../../shared/index.ts";
import { useWorkspace } from "../../core/index.ts";

export function ConsoleAssetsRecovery({
  onDownloadOriginal,
  onRefresh,
}: {
  onDownloadOriginal: (id: string, name: string) => Promise<void>;
  onRefresh: () => void;
}) {
  const w = useWorkspace();
  const unfinishedLinks = w.linkImports.filter((u) => !u.done);
  const unfinishedUploads = w.uploads.filter((u) => !u.done);
  const recoveryCount = unfinishedLinks.length + unfinishedUploads.length;

  return (
    <div className="yj-c4-scroll nowheel">
      {recoveryCount === 0 ? (
        <div className="yj-c4-empty-card">
          <strong>{tr("当前附件状态完整", "All attachments saved")}</strong>
          <p>{tr("所有已上传的受管原件均已安全保存，暂无挂起或失败的导入任务。", "No failed or pending imports.")}</p>
        </div>
      ) : (
        <div className="yj-c4-recovery-list">
          {unfinishedLinks.map((u) => (
            <div key={u.sourceId} className="yj-c4-recovery-item">
              <div className="yj-c4-recovery-title">{u.url}</div>
              <div className="yj-c4-recovery-desc">
                {u.error || tr("链接解析尚未完成 · 原主题 ", "Link preview pending · Board ") + u.target.boardId}
              </div>
              <div className="yj-c4-recovery-actions">
                <button
                  type="button"
                  className="yj-btn-xs"
                  disabled={u.running || w.busy || u.blocked || !w.writable}
                  onClick={() => void u.resume(w)}
                >
                  {tr("继续原主题摆放", "Resume on original board")}
                </button>
              </div>
            </div>
          ))}
          {unfinishedUploads.map((u) => (
            <div key={u.sourceId} className="yj-c4-recovery-item">
              <div className="yj-c4-recovery-title">{u.file.name}</div>
              <div className="yj-c4-recovery-desc">
                {u.running ? tr("上传/确认中…", "Uploading or confirming…") : u.error || tr("等待继续原主题摆放", "Waiting to resume on the original board")}
              </div>
              <div className="yj-c4-recovery-actions">
                {!u.blocked && (
                  <button
                    type="button"
                    className="yj-btn-xs"
                    disabled={
                      u.running ||
                      w.busy ||
                      !w.writable ||
                      w.uploads.some((item) => item.running)
                    }
                    onClick={() => void u.resume(w)}
                  >
                    {tr("继续原主题摆放", "Resume on original board")}
                  </button>
                )}
                {u.attachmentId && (
                  <button
                    type="button"
                    className="yj-btn-xs"
                    onClick={() =>
                      void onDownloadOriginal(u.attachmentId, u.file.name)
                    }
                  >
                    {tr("下载保留附件", "Download a copy")}
                  </button>
                )}
                {!u.running && !u.attachmentId && (
                  <button
                    type="button"
                    className="yj-btn-xs"
                    onClick={() => {
                      w.uploads = w.uploads.filter((item) => item !== u);
                      w.notify();
                      onRefresh();
                    }}
                  >
                    {tr("移除失败记录", "Dismiss failed import")}
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
      <p className="yj-c4-footnote">
        {tr("单附件上限 32 MiB；PNG / JPEG / WebP / GIF / AVIF / BMP / ICO 直接生成缩略图，其它格式以原件形态安全托管。", "Up to 32 MiB per file. PNG, JPEG, WebP, GIF, AVIF, BMP and ICO include previews. Other files keep their original format.")}
      </p>
    </div>
  );
}
