// yj-patch: uiLanguage:agentHandoff
import { uiText } from "../../../shared/index.ts";
// yj-patch: features/agentHandoff.tsx:sharedAgentHandoff
import {
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { Check, Send } from "lucide-react";
import {
  subscribeHostExternalSourceSync,
  type ExternalSourceSyncEvent,
} from "../../../shared/index.ts";
import type { Card } from "../../shared/domain/model";
import {
  clearCanvasAgentBundlePreview,
  copyWorkspaceCardsForAgent,
  previewCanvasAgentBundle,
} from "../application/agentBundlePreview";
import type { Workspace } from "../application/workspace";

/** Shared "交给外部 AI" state: copies the card bundle and owns the transient copied flag. */
export function useAgentHandoff(
  w: Workspace,
  card: Card,
  anchorRef: RefObject<Element | null>,
) {
  const [copied, setCopied] = useState(false);
  const bundleAnchorRef = useRef<Element | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    bundleAnchorRef.current =
      anchorRef.current?.closest(".youjula-workbench-root") ?? null;
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      clearCanvasAgentBundlePreview(bundleAnchorRef.current);
    };
  }, [anchorRef]);

  const copyForAgent = async () => {
    clearCanvasAgentBundlePreview(bundleAnchorRef.current ?? anchorRef.current);
    const activeBoard = w.state.boards.find((b) => b.id === w.active);
    await copyWorkspaceCardsForAgent({
      boardTitle: activeBoard?.title ?? uiText("当前画板"),
      cards: w.cards,
      selectedIds: [card.id],
      relations: w.relations,
      resolveCardText: (c) => w.draft(c).value,
      anchorEl: anchorRef.current,
      onCopied: () => {
        setCopied(true);
        if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
        copyTimerRef.current = setTimeout(() => {
          copyTimerRef.current = null;
          setCopied(false);
        }, 1600);
      },
      onError: (err) => w.fail(err),
    });
  };

  return { copied, copyForAgent };
}

/** Header button that previews the agent context bundle on hover and copies it on click. */
export function AgentHandoffButton({
  w,
  card,
  copied,
  onCopy,
  title,
  className,
  iconSize = 11,
  children,
}: {
  w: Workspace;
  card: Card;
  copied: boolean;
  onCopy: () => Promise<void>;
  title: string;
  className?: string;
  iconSize?: number;
  children?: ReactNode;
}) {
  return (
    <button
      type="button"
      className={`yj-live-action-btn ${className ? `${className} ` : ""}${copied ? "is-done" : ""}`}
      aria-label={uiText("交给外部 AI")}
      title={title}
      onPointerEnter={(e) =>
        previewCanvasAgentBundle([card.id], w.cards, w.relations, e.currentTarget)
      }
      onPointerLeave={(e) => clearCanvasAgentBundlePreview(e.currentTarget)}
      onBlur={(e) => clearCanvasAgentBundlePreview(e.currentTarget)}
      onClick={(e) => {
        e.stopPropagation();
        void onCopy();
      }}
    >
      {copied ? (
        <Check size={iconSize} strokeWidth={2.2} />
      ) : (
        <Send size={iconSize} strokeWidth={1.9} />
      )}
      {children}
    </button>
  );
}

/**
 * Pulse flag for external (AI/disk) rewrites of a card's source note; ignored while a
 * local draft is dirty or the card pins a historical version.
 */
export function useExternalSyncPulse(
  card: Card,
  draftDirtyRef: RefObject<boolean>,
  onSync: (event: ExternalSourceSyncEvent) => void,
) {
  const [justSynced, setJustSynced] = useState(false);
  const syncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onSyncRef = useRef(onSync);
  onSyncRef.current = onSync;

  useEffect(
    () => () => {
      if (syncTimerRef.current) clearTimeout(syncTimerRef.current);
    },
    [],
  );

  useEffect(() => {
    return subscribeHostExternalSourceSync((event) => {
      if (event.sourceId !== card.sourceId || card.versionId || draftDirtyRef.current) {
        return;
      }
      onSyncRef.current(event);
      setJustSynced(true);
      if (syncTimerRef.current) clearTimeout(syncTimerRef.current);
      syncTimerRef.current = setTimeout(() => {
        syncTimerRef.current = null;
        setJustSynced(false);
      }, 4000);
    });
  }, [card.sourceId, card.versionId, draftDirtyRef]);

  return [justSynced, setJustSynced] as const;
}
