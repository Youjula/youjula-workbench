// yj-patch: uiLanguage:CockpitHeader
import { uiText } from "../../../shared/index.ts";
// yj-patch: features/CockpitHeader.tsx:cockpitHeader
import { useEffect, useRef, useState, type RefObject } from "react";
import { Check, ExternalLink, FileText, Flag, MoreHorizontal, Send, Undo2 } from "lucide-react";
import type { Card } from "../../shared/domain/model";
import type { Workspace } from "../application/workspace";
import type { useLiveFrameSync } from "./useLiveFrameSync";

const INBOX_UNREAD_ATTR = "data-yj-cockpit-inbox-unread";
const INBOX_COUNT_EVENT = "yj:cockpit-inbox-count";

export function useCockpitInboxUnread(rootElRef: RefObject<HTMLElement | null>): number {
  const [unread, setUnread] = useState(0);
  useEffect(() => {
    const scope = rootElRef.current?.closest<HTMLElement>(".youjula-workbench-root") ?? rootElRef.current?.closest<HTMLElement>("main") ?? null;
    if (!scope) return;
    const readAttr = () => {
      const raw = Number(scope.getAttribute(INBOX_UNREAD_ATTR) ?? "0");
      setUnread(Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 0);
    };
    readAttr();
    const onCount = (ev: Event) => {
      const count = (ev as CustomEvent<{ count?: unknown }>).detail?.count;
      if (typeof count === "number" && Number.isFinite(count)) setUnread(count > 0 ? Math.floor(count) : 0);
      else readAttr();
    };
    scope.addEventListener(INBOX_COUNT_EVENT, onCount);
    return () => scope.removeEventListener(INBOX_COUNT_EVENT, onCount);
  }, [rootElRef]);
  return unread;
}

const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();

export function CockpitHeader({
  w: _w, card, titleText, stageText, inboxUnread, hasTracks, milestonesActive,
  expanded, editable, editMode, showFallbackBody, writingCount, copied, canOpenRaw, sync,
  onCopyForAgent, onExpand, onOpenDigest, onSwitchToDocument, onToggleEditMode, onOpenRawFile, onSelectMilestones,
}: {
  w: Workspace; card: Card; titleText: string; stageText: string; inboxUnread: number;
  hasTracks: boolean; milestonesActive: boolean;
  expanded: boolean; editable: boolean; editMode: boolean; showFallbackBody: boolean;
  writingCount: number; copied: boolean; canOpenRaw: boolean;
  sync: ReturnType<typeof useLiveFrameSync>;
  onCopyForAgent: () => Promise<void>; onExpand: (id: string, trigger: HTMLElement) => void;
  onOpenDigest: () => void; onSwitchToDocument: () => void; onToggleEditMode: () => void;
  onOpenRawFile: () => void; onSelectMilestones: () => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuWrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (editMode) setMenuOpen(false);
  }, [editMode]);

  useEffect(() => {
    const doc = menuWrapRef.current?.ownerDocument;
    if (!menuOpen || !doc) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!menuWrapRef.current?.contains(e.target as Node)) setMenuOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.stopPropagation(); setMenuOpen(false); }
    };
    doc.addEventListener("pointerdown", onPointerDown, true);
    doc.addEventListener("keydown", onKeyDown, true);
    return () => {
      doc.removeEventListener("pointerdown", onPointerDown, true);
      doc.removeEventListener("keydown", onKeyDown, true);
    };
  }, [menuOpen]);

  const digestLabel = inboxUnread > 0 ? uiText("提炼 · {}", inboxUnread) : uiText("提炼");
  const digestTitle = inboxUnread > 0 ? uiText("对话收件箱有 {} 条未读，点击提炼更新", inboxUnread) : uiText("导入对话片段并提炼更新");
  const stageLabel = stageText || uiText("进行中");

  return (
    <div className="yj-ck-head-group">
      <header
        className="yj-ck-topbar"
        onDoubleClick={(e) => {
          if (expanded || (e.target as Element | null)?.closest(".yj-ck-bar-right, .yj-ck-stage-anchor, button")) return;
          e.stopPropagation();
          onExpand(card.id, e.currentTarget);
        }}
      >
        <h2 className="yj-cockpit-title" title={titleText}>{titleText}</h2>

        {hasTracks && !showFallbackBody ? (
          <button
            type="button"
            className={`yj-ck-stage-anchor nodrag nopan ${milestonesActive ? "is-active" : ""}`}
            aria-pressed={milestonesActive}
            title={uiText("点击切回里程碑进度")}
            onPointerDown={stop}
            onClick={(e) => { stop(e); onSelectMilestones(); }}
          >
            <Flag size={11.5} strokeWidth={1.85} aria-hidden="true" />
            <span className="yj-ck-stage-anchor-text">{stageLabel}</span>
          </button>
        ) : (
          <span className="yj-ck-stage-anchor is-static" title={stageLabel}>
            <Flag size={11.5} strokeWidth={1.85} aria-hidden="true" />
            <span className="yj-ck-stage-anchor-text">{stageLabel}</span>
          </span>
        )}

        <div className="yj-ck-bar-right nodrag nopan">
          {editMode ? (
            <>
              <span className="yj-ck-save-meta" role="status">
                <span className={`yj-ck-save-dot ${writingCount > 0 ? "is-saving" : "is-saved"}`} aria-hidden="true" />
                <span>{writingCount > 0 ? uiText("保存中…") : uiText("已保存")}</span>
              </span>
              <button
                type="button"
                className="yj-ck-bar-btn is-soft-done"
                aria-pressed={true}
                aria-label={uiText("完成控台编辑")}
                onPointerDown={stop}
                onClick={(e) => { stop(e); onToggleEditMode(); }}
              >
                {uiText("完成")}
              </button>
            </>
          ) : (
            <>
              {editable && !showFallbackBody && (
                <button
                  type="button"
                  className={`yj-ck-bar-btn ${inboxUnread > 0 ? "has-inbox" : ""}`}
                  data-cockpit-inbox-unread={inboxUnread > 0 ? inboxUnread : undefined}
                  aria-label={digestTitle}
                  title={digestTitle}
                  onPointerDown={stop}
                  onClick={(e) => { stop(e); onOpenDigest(); }}
                >
                  {digestLabel}
                </button>
              )}
              {editable && !showFallbackBody && (
                <button
                  type="button"
                  className="yj-ck-bar-btn"
                  aria-pressed={false}
                  aria-label={uiText("编辑项目控台")}
                  onPointerDown={stop}
                  onClick={(e) => { stop(e); onToggleEditMode(); }}
                >
                  {uiText("编辑")}
                </button>
              )}
              <div className="yj-ck-more-wrap" ref={menuWrapRef}>
                <button
                  type="button"
                  className={`yj-ck-bar-btn is-icon ${menuOpen ? "is-open" : ""}`}
                  aria-label={uiText("更多操作")}
                  aria-haspopup="menu"
                  aria-expanded={menuOpen}
                  title={uiText("更多操作")}
                  onPointerDown={stop}
                  onClick={(e) => { stop(e); setMenuOpen((v) => !v); }}
                >
                  <MoreHorizontal size={15} strokeWidth={1.85} aria-hidden="true" />
                </button>
                {menuOpen && (
                  <div className="yj-ck-more-menu" role="menu" aria-label={uiText("控台更多操作")} onPointerDown={stop} onClick={stop}>
                    <button
                      type="button"
                      role="menuitem"
                      className="yj-ck-more-item"
                      onClick={() => { setMenuOpen(false); void onCopyForAgent(); }}
                    >
                      <Send size={13} strokeWidth={1.8} aria-hidden="true" />
                      <span>{copied ? uiText("已复制交接包") : uiText("交给外部 AI")}</span>
                    </button>
                    {editable && !showFallbackBody && (
                      <button
                        type="button"
                        role="menuitem"
                        className="yj-ck-more-item"
                        onClick={() => { setMenuOpen(false); onSwitchToDocument(); }}
                      >
                        <FileText size={13} strokeWidth={1.8} aria-hidden="true" />
                        <span>{uiText("切为普通文档")}</span>
                      </button>
                    )}
                    {canOpenRaw && (
                      <button
                        type="button"
                        role="menuitem"
                        className="yj-ck-more-item"
                        onClick={() => { setMenuOpen(false); onOpenRawFile(); }}
                      >
                        <ExternalLink size={13} strokeWidth={1.8} aria-hidden="true" />
                        <span>{uiText("打开原文")}</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </header>

      {sync.unacknowledged && (
        <div className="yj-live-sync-strip nodrag nopan">
          <span className="yj-live-sync-pill" role="status">
            <Check size={11} strokeWidth={2.4} />
            <span>{sync.prevSnapshot !== null ? uiText("AI 已更新") : uiText("AI 已生成")}{sync.relativeAgeText ? ` · ${sync.relativeAgeText}` : ""}</span>
          </span>
          <span className="yj-live-sync-actions">
            {editable && sync.prevSnapshot !== null && (
              <button type="button" className="yj-live-action-btn is-revert" onClick={(e) => { e.stopPropagation(); void sync.handleRevert(); }}>
                <Undo2 size={12} strokeWidth={1.9} /><span>{uiText("退回上一版")}</span>
              </button>
            )}
            <button type="button" className="yj-live-action-btn is-ack" onClick={(e) => { e.stopPropagation(); sync.handleAcknowledge(); }}>
              <Check size={12} strokeWidth={2.2} /><span>{uiText("收到")}</span>
            </button>
          </span>
        </div>
      )}
    </div>
  );
}
