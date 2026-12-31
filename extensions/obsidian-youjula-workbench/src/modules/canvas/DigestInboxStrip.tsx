import { uiText } from "../../shared/index.ts";
import { useState } from "react";
import { ChevronRight, Inbox } from "lucide-react";
import type { CockpitInboxItem, CockpitInboxState } from "./useCockpitInbox.ts";

export function DigestInboxStrip({
  inbox,
  loadingInbox,
  running,
  onLoadItem,
}: {
  inbox: CockpitInboxState;
  loadingInbox: boolean;
  running: boolean;
  onLoadItem: (item: CockpitInboxItem) => Promise<void>;
}) {
  const [historyOpen, setHistoryOpen] = useState(false);
  const topInbox = inbox.unreadItems[0] ?? null;
  const historyItems = topInbox
    ? inbox.allItems.filter((item) => item.path !== topInbox.path)
    : inbox.allItems;

  if (!topInbox && historyItems.length === 0) return null;

  return (
    <div className="yj-digest-inbox-wrap">
      {topInbox && (
        <div className="yj-digest-inbox" role="status">
          <span className="yj-digest-inbox-left">
            <Inbox size={13} strokeWidth={1.9} aria-hidden="true" />
            <span className="yj-digest-inbox-text" title={topInbox.path}>
              {uiText("收件箱未读：")}{topInbox.name}{inbox.unreadCount > 1 ? uiText(" 等 {} 份", inbox.unreadCount) : ""}
            </span>
          </span>
          <span className="yj-digest-inbox-actions">
            <button
              type="button"
              className="yj-digest-inbox-btn is-load"
              disabled={loadingInbox || running}
              onClick={() => void onLoadItem(topInbox)}
            >
              {loadingInbox ? uiText("载入中") : uiText("载入")}
            </button>
            <button
              type="button"
              className="yj-digest-link-btn"
              disabled={loadingInbox || running}
              onClick={() => inbox.markSeen(topInbox)}
            >
              {uiText("忽略")}
            </button>
          </span>
        </div>
      )}

      {historyItems.length > 0 && (
        <div className="yj-digest-inbox-history">
          <button
            type="button"
            className="yj-digest-skipped-toggle"
            aria-expanded={historyOpen}
            onClick={() => setHistoryOpen((v) => !v)}
          >
            <ChevronRight
              size={12}
              strokeWidth={2}
              className={`yj-digest-skipped-chev ${historyOpen ? "is-open" : ""}`}
              aria-hidden="true"
            />
            <span>{topInbox ? uiText("其他收件箱文件（{} 份）", historyItems.length) : uiText("收件箱（最近 {} 份）", historyItems.length)}</span>
          </button>
          {historyOpen && (
            <ul className="yj-digest-inbox-list nowheel" aria-label={uiText("收件箱文件列表")}>
              {historyItems.map((item) => {
                const seen = inbox.isSeen(item);
                return (
                  <li key={item.path} className="yj-digest-inbox-row">
                    <span className={`yj-digest-inbox-state ${seen ? "is-seen" : "is-unread"}`}>
                      {seen ? uiText("已读") : uiText("未读")}
                    </span>
                    <span className="yj-digest-inbox-name" title={item.path}>
                      {item.name}
                    </span>
                    <button
                      type="button"
                      className="yj-digest-link-btn"
                      disabled={loadingInbox || running}
                      onClick={() => void onLoadItem(item)}
                    >
                      {uiText("载入")}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
