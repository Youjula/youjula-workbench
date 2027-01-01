// yj-patch: uiLanguage:NoteCard
import { uiText } from "../../../shared/index.ts";
// yj-patch: features/NoteCard.tsx:wysiwyg
// yj-patch: features/NoteCard.tsx:editableTitles
// yj-patch: features/NoteCard.tsx:externalSyncAndAgentCopy
import { useEffect, useMemo, useRef, useState } from "react";
import { useNodeMode } from "./nodes/NodeShell";
import { Check, FileText, Quote, Undo2, UserRound } from "lucide-react";
import type { Card } from "../../shared/domain/model";
import { hasMarkdownTable, markdownToRichHtml } from "../../shared/domain/noteRichText";
// yj-patch: features/NoteCard.tsx:selectorDecouple
import {
  peekCardDraft,
  shallowEqual,
  useWorkspaceHandle,
  useWorkspaceSelector,
} from "../application/context";
import {
  AgentHandoffButton,
  useAgentHandoff,
  useExternalSyncPulse,
} from "./agentHandoff";
import { EditableCardTitle, isDefaultCardTitle } from "./EditableCardTitle";
import { NoteMarkdownSourceEditor } from "./NoteMarkdownSourceEditor";
import { NoteRichEditor } from "./NoteRichEditor";

// yj-patch: features/NoteCard.tsx:tableSourceFallback
export function NoteEditor({
  card,
  expanded = false,
  onFinish,
}: {
  card: Card;
  expanded?: boolean;
  onFinish?: () => void;
}) {
  const w = useWorkspaceHandle();
  const [editorMode, setEditorMode] = useState<"source" | "rich">(() =>
    hasMarkdownTable(peekCardDraft(w, card).value) ? "source" : "rich",
  );
  useEffect(() => {
    setEditorMode(
      hasMarkdownTable(peekCardDraft(w, card).value) ? "source" : "rich",
    );
  }, [w, card.id, card.sourceId, card.versionId]);

  if (editorMode === "source") {
    return (
      <NoteMarkdownSourceEditor
        card={card}
        expanded={expanded}
        onFinish={onFinish}
      />
    );
  }
  return (
    <NoteRichEditor
      card={card}
      expanded={expanded}
      onFinish={onFinish}
      onExternalTableDetected={() => setEditorMode("source")}
    />
  );
}

export function NoteCard({ card }: { card: Card }) {
  const w = useWorkspaceHandle();
  const { mode, setMode, editable } = useNodeMode();
  const editing = mode === "edit-body";
  const setEditing = (value: boolean) => setMode(value ? "edit-body" : "view");
  const draft = useWorkspaceSelector(
    (ws) => peekCardDraft(ws, card),
    shallowEqual,
  );
  const viewHtml = useMemo(() => markdownToRichHtml(draft.value), [draft.value]);

  const [externalSync, setExternalSync] = useState<{
    prevText: string;
    revision?: number;
  } | null>(null);
  const headerRef = useRef<HTMLElement>(null);
  const draftDirtyRef = useRef(draft.dirty);
  draftDirtyRef.current = draft.dirty;
  const [justSynced, setJustSynced] = useExternalSyncPulse(
    card,
    draftDirtyRef,
    headerRef,
    (event) => setExternalSync({ prevText: event.prevText, revision: event.revision }),
  );
  const { copied, copyForAgent } = useAgentHandoff(w, card, headerRef);

  useEffect(() => {
    setExternalSync(null);
    setJustSynced(false);
  }, [card.id, card.sourceId, card.versionId]);

  useEffect(() => {
    if (draft.dirty) {
      setExternalSync(null);
      setJustSynced(false);
    }
  }, [draft.dirty]);

  useEffect(() => {
    if (
      externalSync?.revision !== undefined &&
      card.sourceRevision > externalSync.revision
    ) {
      setExternalSync(null);
      setJustSynced(false);
    }
  }, [card.sourceRevision, externalSync]);

  const showExternalSyncStrip =
    externalSync !== null &&
    !editing &&
    (externalSync.revision === undefined ||
      card.sourceRevision === externalSync.revision);

  const handleRevertExternal = async () => {
    if (!externalSync || !editable || w.busy || draft.dirty) return;
    if (
      externalSync.revision !== undefined &&
      card.sourceRevision !== externalSync.revision
    ) {
      return;
    }
    w.edit(card, externalSync.prevText);
    await w.saveSource(card);
    if (!w.draft(card).dirty && !w.error) {
      setExternalSync(null);
      setJustSynced(false);
    }
  };

  return (
    <>
      <header
        ref={headerRef}
        data-default-title={isDefaultCardTitle(card.title) ? "true" : undefined}
      >
        <EditableCardTitle
          card={card}
          icon={<FileText size={14} />}
          ariaLabel={uiText("便签标题")}
        />
        <span className="yj-note-header-meta nodrag nopan" data-copied={copied || undefined}>
          <AgentHandoffButton
            w={w}
            card={card}
            copied={copied}
            onCopy={copyForAgent}
            className="yj-note-agent-btn"
            title={uiText("打包便签路径、正文与连线上下文，交给外部 AI 处理")}
          />
          <small className="yj-card-kind-tag">NOTE</small>
        </span>
      </header>
      {showExternalSyncStrip && (
        <div
          className={`yj-live-sync-strip nodrag nopan ${justSynced ? "is-sync-pulse" : ""}`}
        >
          <span className="yj-live-sync-pill" role="status">
            <Check size={11} strokeWidth={2.4} />
            <span>{uiText("AI 已更新")}</span>
          </span>
          <span className="yj-live-sync-actions">
            {editable && (
              <button
                type="button"
                className="yj-live-action-btn is-revert"
                title={uiText("退回到本轮外部修改前的上一版便签正文")}
                onClick={(e) => {
                  e.stopPropagation();
                  void handleRevertExternal();
                }}
              >
                <Undo2 size={11} strokeWidth={1.9} />
                <span>{uiText("退回上一版")}</span>
              </button>
            )}
            <button
              type="button"
              className="yj-live-action-btn is-ack"
              title={uiText("确认已查阅，收起更新提示")}
              onClick={(e) => {
                e.stopPropagation();
                setExternalSync(null);
                setJustSynced(false);
              }}
            >
              <Check size={11} strokeWidth={2.2} />
              <span>{uiText("收到")}</span>
            </button>
          </span>
        </div>
      )}
      {editing ? (
        <NoteEditor card={card} onFinish={() => setEditing(false)} />
      ) : (
        <div
          className="note-body nopan"
          tabIndex={0}
          onClick={(e) => {
            if ((e.target as HTMLElement).closest("a")) {
              e.stopPropagation();
            }
          }}
          onDoubleClick={() => {
            if (editable) setEditing(true);
          }}
        >
          {draft.value.trim() ? (
            <div
              className="yj-note-rich-view"
              dangerouslySetInnerHTML={{ __html: viewHtml }}
            />
          ) : (
            <span className="yj-note-placeholder">{uiText("双击写下想法…")}</span>
          )}
        </div>
      )}
      <span
        className={`card-version${draft.dirty ? " is-dirty" : ""}`}
        data-dirty={draft.dirty ? "true" : undefined}
      >
        {draft.dirty ? uiText("未保存") : "v" + card.sourceRevision} ·{" "}
        {card.versionId ? uiText("历史快照") : uiText("共享原件")}
      </span>
    </>
  );
}

export function CastCard({ card }: { card: Card }) {
  return (
    <>
      <div className="portrait">
        <UserRound size={84} />
      </div>
      <div className="cast-caption nopan" tabIndex={0}>
        <small>PROTAGONIST</small>
        <EditableCardTitle
          card={card}
          asHeading="h2"
          className="yj-card-title-wrap yj-cast-title-wrap"
          ariaLabel={uiText("角色标题")}
        />
        <p>{card.text}</p>
      </div>
    </>
  );
}

export function CitationCard({ card }: { card: Card }) {
  return (
    <>
      <header>
        <EditableCardTitle
          card={card}
          icon={<Quote size={14} />}
          ariaLabel={uiText("引用标题")}
        />
        <small className="yj-card-kind-tag">{uiText("引用")}</small>
      </header>
      <div className="note-body nopan" tabIndex={0}>
        {card.text}
      </div>
    </>
  );
}
