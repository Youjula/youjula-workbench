import { useEffect, useMemo, useRef, useState } from "react";
import { computeChecklistHeight, parseLiveFrameConfig } from "../../core/domain.ts";
import { isViewportHost, useWorkspace, type Citation, type Relation } from "../../core/index.ts";
import { tr, getUiLanguage, hostReadVaultText, type AiConsoleSettings } from "../../shared/index.ts";
import { providerDisplayName } from "./ai-provider.ts";
import { computeNextExcerptPlacement } from "./console-panel-utils.ts";
import {
  buildCitationExcerpt,
  buildExportCardFromMessage,
  buildMergedNoteCard,
  buildSplitNoteCards,
  computeMultiCardPlacements,
  parseAllProposedCardDrafts,
  splitReplyProseAndProposals,
  type ProposedCardDraft,
} from "./console-export.ts";
import { parseAnswerSegments } from "./console-segments.ts";
import type { DiscussionMessage } from "./discussion-store.ts";

function pickSegmentsForMsg(msg: DiscussionMessage) {
  const segs = parseAnswerSegments(msg.text);
  const pickedIndices = msg.pickedSegments?.length ? msg.pickedSegments : [0];
  return segs.filter((s) => pickedIndices.includes(s.index));
}

function computeExportCardSize(
  kind: "note" | "checklist",
  text: string,
): { w: number; h: number } {
  if (kind === "checklist") {
    return { w: 340, h: computeChecklistHeight(text) };
  }
  const hasTable = /^\|.+\|$/m.test(text);
  const lineCount = text.split(/\r?\n/).length;
  if (hasTable || text.length >= 520 || lineCount >= 14) {
    return { w: 440, h: 360 };
  }
  if (text.length >= 220 || lineCount >= 6) {
    return { w: 360, h: 280 };
  }
  return { w: 320, h: 220 };
}

export function useConsoleExport({
  aiSettings,
  activeThreadId,
  onSetChatError,
}: {
  aiSettings: AiConsoleSettings;
  activeThreadId: string | undefined;
  onSetChatError: (msg: string) => void;
}) {
  const w = useWorkspace();
  const [undoToast, setUndoToast] = useState<{ message: string } | null>(null);
  const [exporting, setExporting] = useState(false);
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
    };
  }, []);

  const activeCockpit = useMemo(() => {
    for (const c of w.cards) {
      if (c.kind !== "live-frame") continue;
      const cfg = parseLiveFrameConfig(c.text);
      if (cfg?.path && cfg.format === "md" && cfg.view === "cockpit") {
        return { cardId: c.id, filePath: cfg.path, title: c.title || tr("项目控台", "Project dashboard") };
      }
    }
    return null;
  }, [w.cards, getUiLanguage()]);

  const showUndoToast = (message: string) => {
    setUndoToast({ message });
    if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
    undoTimerRef.current = setTimeout(() => setUndoToast(null), 6500);
  };

  const exportNoteCards = async (
    msg: DiscussionMessage,
    cards: Array<{ title: string; text: string; kind?: "note" | "checklist" }>,
    toastMessage: string,
  ) => {
    if (!w.active || !w.writable || w.busy || exporting || cards.length === 0) return;
    const sourceIds = cards.map(() => globalThis.crypto.randomUUID());
    const sizeHints = cards.map((c) => computeExportCardSize(c.kind ?? "note", c.text));
    const placements = computeMultiCardPlacements(
      w.active,
      sourceIds,
      w.state.placements,
      (msg.sources ?? []).map((s) => s.placementId),
      sizeHints,
    );
    const items = cards.map((c, idx) => {
      const kind = c.kind ?? ("note" as const);
      const pl = placements[idx];
      return {
        id: sourceIds[idx],
        kind,
        title: c.title,
        text: c.text,
        placement: kind === "checklist" ? { ...pl, h: computeChecklistHeight(c.text) } : pl,
      };
    });
    const activeCardsById = new Map(
      w.cards.filter((c) => !c.frame && !c.subBoardId).map((c) => [c.id, c]),
    );
    const primarySourceId = (msg.sources ?? [])
      .map((s) => activeCardsById.get(s.placementId))
      .filter((c): c is NonNullable<typeof c> => Boolean(c))
      .sort((a, b) => b.x + b.w - (a.x + a.w))[0]?.id;
    const relations: Relation[] = primarySourceId
      ? placements.map((pl) => ({
          id: globalThis.crypto.randomUUID(),
          boardId: w.active!,
          from: primarySourceId,
          to: pl.id,
          fromPort: "out",
          toPort: "in",
        }))
      : [];

    setExporting(true);
    try {
      const res = await w.run(
        {
          type: "cards.create",
          boardId: w.active,
          items,
          relations: relations.length > 0 ? relations : undefined,
        },
        undefined,
        true,
        () => {
          w.selected = placements.map((p) => p.id);
          w.selectedRelations = [];
        },
      );
      if (res?.status !== "committed") {
        onSetChatError(w.error || tr("生成便签卡片失败", "Couldn’t create note"));
        return;
      }
      onSetChatError("");
      showUndoToast(toastMessage);
    } catch (err) {
      onSetChatError(err instanceof Error ? err.message : String(err));
    } finally {
      setExporting(false);
    }
  };

  const handleExportMergedNote = async (msg: DiscussionMessage) => {
    const pickedSegs = pickSegmentsForMsg(msg);
    if (pickedSegs.length === 0) return;
    const card = buildMergedNoteCard(
      pickedSegs,
      (msg.sources ?? []).map((s) => s.title),
      providerDisplayName(msg.provider ?? aiSettings.provider),
    );
    await exportNoteCards(msg, [card], tr("已生成可编辑便签到画布", "Added an editable note to the canvas"));
  };

  const handleExportSplitNotes = async (msg: DiscussionMessage) => {
    const pickedSegs = pickSegmentsForMsg(msg);
    if (pickedSegs.length === 0) return;
    const cards = buildSplitNoteCards(
      pickedSegs,
      (msg.sources ?? []).map((s) => s.title),
      providerDisplayName(msg.provider ?? aiSettings.provider),
    );
    await exportNoteCards(
      msg,
      cards,
      (getUiLanguage() === "en" ? `Added ${cards.length} editable notes to the canvas` : `已拆分生成 ${cards.length} 张可编辑便签到画布`),
    );
  };

  const handleExportCitation = async (msg: DiscussionMessage) => {
    if (!activeThreadId || !w.active || !w.writable || w.busy || exporting) return;
    const pickedSegs = pickSegmentsForMsg(msg);
    if (pickedSegs.length === 0) return;

    const built = buildCitationExcerpt(
      pickedSegs,
      msg.text,
      (msg.sources ?? []).map((s) => s.title),
      providerDisplayName(msg.provider ?? aiSettings.provider),
    );
    const newSourceId = globalThis.crypto.randomUUID();
    const placement = computeNextExcerptPlacement(
      w.active,
      newSourceId,
      w.state.placements,
      (msg.sources ?? []).map((s) => s.placementId),
    );
    const citation: Extract<Citation, { kind: "ai-excerpt" }> = {
      kind: "ai-excerpt",
      messageId: msg.id,
      snapshotId: msg.snapshotId || `snap-${msg.id}`,
      taskId: msg.taskId || `task-${msg.id}`,
      anchor: { start: built.anchorStart, end: built.anchorEnd },
      text: built.citationText,
    };

    setExporting(true);
    try {
      const res = await w.run(
        {
          type: "answer.excerpt",
          id: newSourceId,
          title: built.title,
          workspaceId: w.workspaceId,
          threadId: activeThreadId,
          placement,
          citation,
        },
        undefined,
        true,
        () => {
          w.selected = [placement.id];
          w.selectedRelations = [];
        },
      );
      if (res?.status !== "committed") {
        onSetChatError(w.error || tr("生成只读引用卡失败", "Couldn’t create citation card"));
        return;
      }
      onSetChatError("");
      showUndoToast(tr("已生成 AI 引用卡到画布", "Added a citation card to the canvas"));
    } catch (err) {
      onSetChatError(err instanceof Error ? err.message : String(err));
    } finally {
      setExporting(false);
    }
  };

  const normalizeProposalChecklist = (rawBody: string): string => {
    const lines = rawBody
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith("---") && !l.startsWith("```"));
    const items = lines.map((l) => {
      const tm = l.match(/^[-*+]\s*\[([ xX])\]\s+(.+)$/);
      if (tm) return `- [${tm[1].toLowerCase() === "x" ? "x" : " "}] ${tm[2].trim()}`;
      const bm = l.match(/^(?:[-*•]|\d+[.)])\s+(.+)$/);
      return `- [ ] ${(bm ? bm[1] : l).trim()}`;
    });
    return items.length > 0 ? items.join("\n") : `- [ ] ${rawBody.trim() || tr("待办事项", "To-do")}`;
  };

  const formatProposalCard = (draft: ProposedCardDraft) => ({
    title: draft.title,
    kind: draft.kind,
    text:
      draft.kind === "checklist"
        ? normalizeProposalChecklist(draft.body)
        : draft.body.trim(),
  });

  const handleExportSingleProposal = async (
    msg: DiscussionMessage,
    proposal: ProposedCardDraft,
  ) => {
    const item = formatProposalCard(proposal);
    await exportNoteCards(
      msg,
      [item],
      proposal.kind === "checklist" ? tr("已建为待办清单卡片到画布", "Added a checklist to the canvas") : tr("已将卡片提案放到画布", "Added a suggested card to the canvas"),
    );
  };

  const handleExportFullNote = async (msg: DiscussionMessage) => {
    const cleanText = msg.text.trim();
    if (!cleanText) return;
    const explicitProposals = parseAllProposedCardDrafts(cleanText).filter((d) => d.isProposal);
    if (explicitProposals.length >= 1) {
      const existingTitles = new Set(
        w.cards.filter((c) => !c.frame && !c.subBoardId).map((c) => c.title.trim()),
      );
      const pending = explicitProposals.filter((p) => !existingTitles.has(p.title.trim()));
      const targetProposals = pending.length > 0 ? pending : explicitProposals;
      const cards = targetProposals.map((p) => formatProposalCard(p));
      const toastMsg =
        cards.length >= 2
          ? (getUiLanguage() === "en" ? `Added ${cards.length} suggested cards to the canvas` : `已将 ${cards.length} 张提案卡片放到画布`)
          : cards[0].kind === "checklist"
            ? tr("已建为待办清单卡片到画布", "Added a checklist to the canvas")
            : tr("已将卡片提案放到画布", "Added a suggested card to the canvas");
      await exportNoteCards(msg, cards, toastMsg);
      return;
    }
    const card = buildExportCardFromMessage(
      cleanText,
      (msg.sources ?? []).map((s) => s.title),
      providerDisplayName(msg.provider ?? aiSettings.provider),
    );
    const toastMsg =
      card.kind === "checklist"
        ? tr("已建为待办清单卡片到画布", "Added a checklist to the canvas")
        : card.isProposal
          ? tr("已将卡片提案放到画布", "Added a suggested card to the canvas")
          : tr("已贴为便签卡片到画布", "Added a note to the canvas");
    await exportNoteCards(
      msg,
      [{ title: card.title, text: card.text, kind: card.kind }],
      toastMsg,
    );
  };

  const handleSendToCockpitDigest = async (
    msg: DiscussionMessage,
    anchorEl?: Element | null,
    onPulsePlacement?: (placementId: string) => void,
  ) => {
    if (!activeCockpit) return;
    const host =
      anchorEl?.closest<HTMLElement>(".youjula-workbench-root") ??
      (isViewportHost(w) ? w.getHostRoot?.() ?? null : null);
    if (!host) return;
    try {
      const currentMd = await hostReadVaultText(activeCockpit.filePath, host);
      if (currentMd === null) {
        onSetChatError((getUiLanguage() === "en" ? `Couldn’t read the project file · ${activeCockpit.filePath}` : `无法读取项目态势文件：${activeCockpit.filePath}`));
        return;
      }
      const { prose, proposals } = splitReplyProseAndProposals(msg.text);
      const cleanDigestText =
        proposals.length > 0
          ? [
              prose,
              ...proposals.map((p) => `## ${p.title}\n${p.body.trim()}`),
            ]
              .filter(Boolean)
              .join("\n\n")
          : msg.text.trim();
      onPulsePlacement?.(activeCockpit.cardId);
      host.dispatchEvent(
        new CustomEvent("yj:open-cockpit-digest", {
          bubbles: true,
          detail: {
            cardId: activeCockpit.cardId,
            filePath: activeCockpit.filePath,
            title: activeCockpit.title,
            currentMd,
            initialRawText: cleanDigestText,
            initialSourceLabel: (getUiLanguage() === "en" ? `AI chat · ${providerDisplayName(msg.provider ?? aiSettings.provider)}` : `AI 对话 · ${providerDisplayName(msg.provider ?? aiSettings.provider)}`),
          },
        }),
      );
    } catch (err) {
      onSetChatError(err instanceof Error ? err.message : String(err));
    }
  };

  return {
    exporting,
    undoToast,
    hasActiveCockpit: Boolean(activeCockpit),
    dismissUndoToast: () => setUndoToast(null),
    handleExportFullNote,
    handleExportSingleProposal,
    handleExportMergedNote,
    handleExportSplitNotes,
    handleExportCitation,
    handleSendToCockpitDigest,
  };
}
