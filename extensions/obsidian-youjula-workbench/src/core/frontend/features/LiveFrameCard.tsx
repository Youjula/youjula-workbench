// yj-patch: uiLanguage:LiveFrameCard
import { uiText } from "../../../shared/index.ts";
// yj-patch: features/LiveFrameCard.tsx:liveFrame
import { useCallback, useLayoutEffect, useMemo } from "react";
import {
  Check,
  ExternalLink,
  FileCode2,
  FileText,
  Globe,
  Image as ImageIcon,
  LayoutDashboard,
  Lock,
  MousePointerClick,
  Pencil,
  Undo2,
  X,
} from "lucide-react";
import { hostOpenVaultFile } from "../../../shared/index.ts";
import { isCockpitFilePath } from "../../shared/domain/cockpitMarkdown";
import {
  parseLiveFrameConfig,
  serializeLiveFrameConfig,
  type LiveFrameView,
} from "../../shared/domain/liveFrame";
import type { Card } from "../../shared/domain/model";
// yj-patch: features/LiveFrameCard.tsx:selectorDecouple
import {
  peekCardDraft,
  shallowEqual,
  useWorkspaceHandle,
  useWorkspaceSelector,
} from "../application/context";
import { AgentHandoffButton, useAgentHandoff } from "./agentHandoff";
import { CockpitCard } from "./CockpitCard";
import { LiveFrameBody } from "./LiveFrameBody";
import { useNodeExpansion } from "./NodeExpansion";
import { useLiveFrameInlineEdit } from "./useLiveFrameInlineEdit";
import { useLiveFrameSync } from "./useLiveFrameSync";

const FORMAT_ICONS = {
  svg: ImageIcon,
  html: Globe,
  txt: FileText,
  md: FileCode2,
} as const;

export function LiveFrameCard({
  card,
  expanded = false,
}: {
  card: Card;
  expanded?: boolean;
}) {
  const w = useWorkspaceHandle();
  const expand = useNodeExpansion();
  const { isSelected, writable, configText } = useWorkspaceSelector(
    (ws) => ({
      isSelected: ws.selected.includes(card.id),
      writable: ws.writable,
      configText: peekCardDraft(ws, card).value,
    }),
    shallowEqual,
  );
  const config = useMemo(() => parseLiveFrameConfig(configText), [configText]);
  const format = config?.format ?? "md";
  const filePath = config?.path ?? "";
  const isCockpitView = format === "md" && config?.view === "cockpit";
  const canSwitchToCockpit =
    format === "md" && !isCockpitView && (config?.view === "document" || isCockpitFilePath(filePath));

  const sync = useLiveFrameSync({
    filePath,
    format,
    isSelected,
    expanded,
    renderMd: !isCockpitView,
    cardId: card.id,
    onSelectCard: (id) => {
      w.selected = [id];
      w.selectedRelations = [];
      w.notify();
    },
    onFail: (err) => w.fail(err),
  });

  const editable = writable && !card.versionId;
  const inlineEdit = useLiveFrameInlineEdit({
    filePath,
    format,
    editable,
    expanded,
    missing: sync.missing,
    tooLargeBytes: sync.tooLargeBytes,
    content: sync.content,
    rootElRef: sync.rootElRef,
    onFail: (err) => w.fail(err),
  });

  const { copied, copyForAgent } = useAgentHandoff(w, card, sync.rootElRef);

  // yj-patch: features/LiveFrameCard.tsx:cockpitViewSwitch
  const switchView = useCallback(
    (nextView: LiveFrameView) => {
      if (!editable || !filePath || format !== "md") return;
      const nextCfg = serializeLiveFrameConfig({
        path: filePath,
        format: "md",
        placeholder: config?.placeholder,
        view: nextView,
      });
      w.edit(card, nextCfg);
      void w.saveSource(card);
    },
    [editable, filePath, format, config?.placeholder, w, card],
  );

  const FormatIcon = FORMAT_ICONS[format];
  const headerTitle = expanded ? filePath || card.title : card.title;
  const headerTip = expanded
    ? headerTitle
    : inlineEdit.canInlineEdit
      ? uiText("{} · 双击正文编辑源码 · 双击顶栏放大", filePath || card.title)
      : uiText("{} · 双击放大预览", filePath || card.title);
  const htmlInteractive = format === "html" && (sync.interactive || expanded);
  const isPlaceholderWaiting =
    sync.missing && Boolean(config?.placeholder && !sync.hadFileOnce);

  // yj-patch: LiveFrameCard:vellumPlaceholderAttr
  useLayoutEffect(() => {
    const outerCard = sync.rootElRef.current?.closest<HTMLElement>(".card.live-frame");
    if (!outerCard) return;
    outerCard.toggleAttribute("data-placeholder-waiting", isPlaceholderWaiting);
    outerCard.toggleAttribute("data-cockpit", isCockpitView);
    outerCard.toggleAttribute("data-cockpit-auto-height", isCockpitView && !card.frameId && !expanded);
    return () => {
      outerCard.removeAttribute("data-placeholder-waiting");
      outerCard.removeAttribute("data-cockpit");
      outerCard.removeAttribute("data-cockpit-auto-height");
    };
  }, [isPlaceholderWaiting, isCockpitView, card.frameId, expanded, sync.rootElRef]);

  if (isCockpitView) {
    return (
      <CockpitCard
        w={w}
        card={card}
        filePath={filePath}
        expanded={expanded}
        editable={editable}
        autoHeight={!card.frameId}
        isPlaceholderWaiting={isPlaceholderWaiting}
        sync={sync}
        inlineEdit={inlineEdit}
        copied={copied}
        onCopyForAgent={copyForAgent}
        onExpand={expand}
        onSwitchToDocument={() => switchView("document")}
        onFail={(err) => w.fail(err)}
      />
    );
  }

  return (
    <div
      ref={sync.rootElRef}
      data-interactive={sync.interactive ? "true" : "false"}
      className={`yj-live-card ${expanded ? "is-expanded" : ""} ${
        sync.syncPulse ? "is-sync-pulse" : ""
      } ${sync.unacknowledged ? "has-unack" : ""}`}
    >
      <header
        className="yj-live-header"
        title={headerTip}
        onDoubleClick={(e) => {
          if (expanded || (e.target as Element | null)?.closest(".yj-live-actions, button")) {
            return;
          }
          e.stopPropagation();
          expand(card.id, e.currentTarget);
        }}
      >
        <span className="yj-live-title-wrap">
          <FormatIcon size={14} strokeWidth={1.75} />
          <span className="yj-live-title">{headerTitle}</span>
          <span className="yj-live-ext yj-card-kind-tag">{format.toUpperCase()}</span>
        </span>
        <span className="yj-live-actions nodrag nopan">
          {inlineEdit.canInlineEdit &&
            (inlineEdit.editing ? (
              <>
                <button
                  type="button"
                  className="yj-live-action-btn is-interactive"
                  disabled={inlineEdit.saving}
                  aria-label={uiText("保存源码")}
                  title={uiText("保存修改到原文件 (Ctrl+Enter)")}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={(e) => {
                    e.stopPropagation();
                    void inlineEdit.commitEdit();
                  }}
                >
                  <Check size={12} strokeWidth={2.2} />
                  <span>{inlineEdit.saving ? uiText("保存中") : uiText("保存")}</span>
                </button>
                <button
                  type="button"
                  className="yj-live-action-btn is-interactive"
                  disabled={inlineEdit.saving}
                  aria-label={uiText("取消编辑源码")}
                  title={uiText("放弃本轮源码修改 (Esc)")}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={(e) => {
                    e.stopPropagation();
                    inlineEdit.cancelEdit();
                  }}
                >
                  <X size={12} strokeWidth={2.1} />
                  <span>{uiText("取消")}</span>
                </button>
              </>
            ) : (
              <>
                {editable && canSwitchToCockpit && (
                  <button
                    type="button"
                    className="yj-live-action-btn"
                    aria-label={uiText("切换为项目控台视图")}
                    title={uiText("以项目控台分区视图展示此态势文件")}
                    onClick={(e) => {
                      e.stopPropagation();
                      switchView("cockpit");
                    }}
                  >
                    <LayoutDashboard size={12} strokeWidth={1.9} />
                  </button>
                )}
                <button
                  type="button"
                  className="yj-live-action-btn"
                  aria-label={uiText("编辑原文件源码")}
                  title={uiText("在卡片内直接编辑原文件内容（不注入插件属性）")}
                  onClick={(e) => {
                    e.stopPropagation();
                    inlineEdit.startEdit();
                  }}
                >
                  <Pencil size={12} strokeWidth={1.9} />
                </button>
              </>
            ))}
          {format === "html" && !expanded && (
            <button
              type="button"
              data-live-interactive-toggle="true"
              className={`yj-live-action-btn ${sync.interactive ? "is-interactive" : ""}`}
              aria-pressed={sync.interactive}
              title={
                sync.interactive
                  ? uiText("点击锁定，或点击卡片外空白处退出交互（支持拖动节点）")
                  : uiText("点击解锁网页交互")
              }
              onClick={(e) => {
                e.stopPropagation();
                sync.toggleInteractive();
              }}
            >
              {sync.interactive ? (
                <Lock size={11} strokeWidth={2} />
              ) : (
                <MousePointerClick size={11} strokeWidth={2} />
              )}
              <span>{sync.interactive ? uiText("锁定") : uiText("交互")}</span>
            </button>
          )}
          <AgentHandoffButton
            w={w}
            card={card}
            copied={copied}
            onCopy={copyForAgent}
            title={uiText("打包路径与连线上下文，交给外部 AI 处理")}
            iconSize={12}
          >
            {(expanded || copied) && <span>{copied ? uiText("已复制") : uiText("交给外部 AI")}</span>}
          </AgentHandoffButton>
          {!expanded && filePath && !isPlaceholderWaiting && (
            <button
              type="button"
              className="yj-live-action-btn"
              aria-label={uiText("打开原文件")}
              title={uiText("在 Obsidian 打开 {}", filePath)}
              onClick={(e) => {
                e.stopPropagation();
                void hostOpenVaultFile(filePath, sync.rootElRef.current);
              }}
            >
              <ExternalLink size={12} strokeWidth={1.9} />
            </button>
          )}
        </span>
      </header>

      {sync.unacknowledged && (
        <div className="yj-live-sync-strip nodrag nopan">
          <span className="yj-live-sync-pill" role="status">
            <Check size={11} strokeWidth={2.4} />
            <span>
              {sync.prevSnapshot !== null ? uiText("AI 已更新") : uiText("AI 已生成")}
              {sync.relativeAgeText ? ` · ${sync.relativeAgeText}` : ""}
            </span>
          </span>
          <span className="yj-live-sync-actions">
            {editable && sync.prevSnapshot !== null && (
              <button
                type="button"
                className="yj-live-action-btn is-revert"
                title={uiText("退回到本轮 AI 修改前的上一版内容")}
                onClick={(e) => {
                  e.stopPropagation();
                  void sync.handleRevert();
                }}
              >
                <Undo2 size={12} strokeWidth={1.9} />
                <span>{uiText("退回上一版")}</span>
              </button>
            )}
            <button
              type="button"
              className="yj-live-action-btn is-ack"
              title={uiText("确认已查阅，收起更新提示")}
              onClick={(e) => {
                e.stopPropagation();
                sync.handleAcknowledge();
              }}
            >
              <Check size={12} strokeWidth={2.2} />
              <span>{uiText("收到")}</span>
            </button>
          </span>
        </div>
      )}

      {format === "html" && sync.interactive && !expanded && (
        <div className="yj-live-interactive-strip nodrag nopan" role="status">
          <span>{uiText("交互已解锁 · 点右上「锁定」或画布空白处恢复拖拽")}</span>
        </div>
      )}

      <LiveFrameBody
        format={format}
        filePath={filePath}
        title={card.title}
        missing={sync.missing}
        isPlaceholderWaiting={isPlaceholderWaiting}
        tooLargeBytes={sync.tooLargeBytes}
        content={sync.content}
        svgBlobUrl={sync.svgBlobUrl}
        svgError={sync.svgError}
        htmlInteractive={htmlInteractive}
        canInlineEdit={inlineEdit.canInlineEdit}
        editingSource={inlineEdit.editing}
        draftSource={inlineEdit.draftText}
        savingSource={inlineEdit.saving}
        mdHostRef={sync.mdHostRef}
        rootElRef={sync.rootElRef}
        onRetry={sync.triggerReload}
        onSvgError={() => sync.setSvgError(true)}
        onCopyForAgent={() => void copyForAgent()}
        onStartInlineEdit={inlineEdit.startEdit}
        onChangeDraftSource={inlineEdit.setDraftText}
        onCommitInlineEdit={() => void inlineEdit.commitEdit()}
        onCancelInlineEdit={inlineEdit.cancelEdit}
      />
    </div>
  );
}
