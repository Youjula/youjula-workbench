import { getUiLanguage, uiText } from "../../shared/index.ts";
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { computeChecklistHeight, recordAiTake, triggerAiCardShimmer, useWorkspace, type Card, type Relation } from "../../core/index.ts";
import {
  activeConfiguredModelName, buildAiScopeSnapshot, computeMultiCardPlacements, hydrateAllContextTextCards,
  hydrateContextCardImages, overlayLiveCardDrafts, parseAllProposedCardDrafts, parseProposedCardDraft,
  resolveBoardContextCards, supportsVisionInput, useObsidianConsole,
} from "../console/index.ts";
import { execArtifactConvergence } from "./artifact-convergence-action.ts";
import { buildExternalExtractPrompt, detectThinVideoLinkCard, shouldBlockThinVideoAction } from "./canvas-paste.ts";
import {
  APPEND_CHECKLIST_SYSTEM_PROMPT, assessInlineMediaReadiness, buildInlineQuickVerbs, execExternalSlotDispatch,
  expandInlineTargets, isMissingSourceContentRefusal, normalizeChecklistLines, resolveFreeformMode,
  REWRITE_SYSTEM_PROMPT, targetDisplayTitle, type InlineAiMode,
} from "./inline-ai-helpers.ts";

export type { InlineAiMode, InlineAiQuickVerb } from "./inline-ai-helpers.ts";

export function useInlineCanvasAi(
  anchorRef?: RefObject<Element | null>,
  pushToast?: (msg: string) => void,
) {
  const w = useWorkspace();
  const {
    settings,
    aiService,
    inlineAiRequest,
    onConsumeInlineAiRequest,
  } = useObsidianConsole();

  const [open, setOpen] = useState(false);
  const [targetIds, setTargetIds] = useState<string[]>([]);
  const [promptInput, setPromptInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [reasoningActive, setReasoningActive] = useState(false);
  const [streamPreview, setStreamPreview] = useState("");
  const [error, setError] = useState("");
  const [externalExtractPrompt, setExternalExtractPrompt] = useState("");
  const [externalHandoffLabel, setExternalHandoffLabel] = useState("");
  const abortRef = useRef<AbortController | null>(null);
  const blockedPromptRef = useRef("");
  const handledNonceRef = useRef(0);
  const streamRafRef = useRef<number | null>(null);
  const streamLatestRef = useRef("");

  const cancelStreamRaf = useCallback(() => {
    if (streamRafRef.current !== null && typeof cancelAnimationFrame !== "undefined") {
      cancelAnimationFrame(streamRafRef.current);
      streamRafRef.current = null;
    }
  }, []);

  const scheduleStreamPreview = useCallback((full: string) => {
    streamLatestRef.current = full;
    if (typeof requestAnimationFrame === "undefined") {
      setReasoningActive(false);
      setStreamPreview(full);
      return;
    }
    if (streamRafRef.current !== null) return;
    streamRafRef.current = requestAnimationFrame(() => {
      streamRafRef.current = null;
      setReasoningActive(false);
      setStreamPreview(streamLatestRef.current);
    });
  }, []);

  useEffect(() => {
    if (
      inlineAiRequest.nonce <= handledNonceRef.current ||
      inlineAiRequest.placementIds.length === 0
    ) {
      return;
    }
    handledNonceRef.current = inlineAiRequest.nonce;
    onConsumeInlineAiRequest(inlineAiRequest.nonce);
    const expanded = expandInlineTargets(w.cards, inlineAiRequest.placementIds);
    if (expanded.length === 0) return;
    abortRef.current?.abort();
    abortRef.current = null;
    cancelStreamRaf();
    setTargetIds(expanded.map((c) => c.id));
    setPromptInput("");
    setStreamPreview("");
    setReasoningActive(false);
    setError("");
    setExternalExtractPrompt("");
    setExternalHandoffLabel("");
    blockedPromptRef.current = "";
    setStreaming(false);
    setOpen(true);
  }, [cancelStreamRaf, inlineAiRequest, onConsumeInlineAiRequest, w.cards]);

  useEffect(() => {
    return () => {
      cancelStreamRaf();
      abortRef.current?.abort();
    };
  }, [cancelStreamRaf, w.active]);

  const targets = useMemo(() => expandInlineTargets(w.cards, targetIds), [w.cards, targetIds]);
  const language = getUiLanguage();
  const quickVerbs = useMemo(() => buildInlineQuickVerbs(targets), [targets, language]);
  const hasThinVideoTarget = useMemo(
    () => targets.some((c) => detectThinVideoLinkCard(c) !== null),
    [targets],
  );

  const closePopover = useCallback(() => {
    cancelStreamRaf();
    abortRef.current?.abort();
    abortRef.current = null;
    setStreaming(false);
    setReasoningActive(false);
    setStreamPreview("");
    setError("");
    setExternalExtractPrompt("");
    setExternalHandoffLabel("");
    blockedPromptRef.current = "";
    setOpen(false);
  }, [cancelStreamRaf]);

  const stopStreaming = useCallback(() => {
    cancelStreamRaf();
    abortRef.current?.abort();
    abortRef.current = null;
    setStreaming(false);
    setReasoningActive(false);
  }, [cancelStreamRaf]);

  const dispatchExternalWithSlot = useCallback(
    async (overrideTargets?: Card[], labelOverride?: string, explicitTaskPrompt?: string) => {
      const effective = overrideTargets ?? targets;
      const rawTask = explicitTaskPrompt ?? (promptInput.trim() || blockedPromptRef.current);
      const res = await execExternalSlotDispatch({
        w,
        targets: effective,
        anchorEl: anchorRef?.current ?? null,
        notesRootDir: settings.notesRootDir,
        labelOverride,
        taskPrompt: rawTask,
      });
      if (!res.ok) {
        setError(res.error);
        return;
      }
      closePopover();
    },
    [anchorRef, closePopover, promptInput, settings.notesRootDir, targets, w],
  );

  const runAction = useCallback(
    async (
      promptText: string,
      rawMode: InlineAiMode = "auto",
      actionLabel = uiText("AI 整理"),
      overrideTargets?: Card[],
    ) => {
      const effectiveTargets = overrideTargets ?? targets;
      const mode =
        rawMode === "auto" ? resolveFreeformMode(promptText, effectiveTargets) : rawMode;
      if (mode === "dispatch-external") {
        await dispatchExternalWithSlot(effectiveTargets, undefined, promptText.trim() || promptInput.trim());
        return;
      }
      if (mode === "converge-doc") {
        const res = await execArtifactConvergence({
          w,
          rawSelectionIds: effectiveTargets.map((t) => t.id),
          anchorEl: anchorRef?.current ?? null,
          notesRootDir: settings.notesRootDir,
          pushToast,
        });
        if (!res.ok) {
          setError(res.error);
          return;
        }
        closePopover();
        return;
      }

      const cleanPrompt = promptText.trim();
      if (!cleanPrompt || streaming || !w.active || !w.writable || w.busy) return;
      if (effectiveTargets.length === 0) return;

      const stubMatches = effectiveTargets.map(detectThinVideoLinkCard);
      if (
        stubMatches.every((m) => m !== null) &&
        shouldBlockThinVideoAction(cleanPrompt, actionLabel)
      ) {
        blockedPromptRef.current = cleanPrompt;
        setExternalExtractPrompt(buildExternalExtractPrompt(stubMatches));
        setExternalHandoffLabel(uiText("派外部提取字幕"));
        setError(uiText("该视频链接仅含标题简介，建议直接派给外部 AI 提取字幕"));
        return;
      }

      const boardId = w.active;
      const controller = new AbortController();
      abortRef.current = controller;
      setStreaming(true);
      setReasoningActive(false);
      setStreamPreview("");
      setError("");
      setExternalExtractPrompt("");
      setExternalHandoffLabel("");
      blockedPromptRef.current = "";

      try {
        const liveCards = overlayLiveCardDrafts(w.cards, {
          readBody: (c) => (c.sourceId ? w.drafts.get(c.sourceId)?.value : undefined),
          readTitle: (c) => {
            const td = w.peekTitleDraft(c);
            return td.dirty ? td.value : undefined;
          },
        });
        const ids = effectiveTargets.map((c) => c.id);
        const resolved = resolveBoardContextCards(liveCards, w.relations, ids);
        const anchorEl = anchorRef?.current ?? null;
        const visionEnabled = supportsVisionInput(settings.ai);
        const textHydrated = await hydrateAllContextTextCards(resolved.cards, liveCards, {
          anchorEl,
          token: w.token,
          signal: controller.signal,
          visionEnabled,
        });
        const hydrated = await hydrateContextCardImages(
          textHydrated,
          w.token,
          controller.signal,
          visionEnabled,
          activeConfiguredModelName(settings.ai),
        );
        const readiness = assessInlineMediaReadiness(hydrated, ids, cleanPrompt, settings.ai);
        if (!readiness.ok) {
          blockedPromptRef.current = cleanPrompt;
          setExternalHandoffLabel(readiness.externalLabel || uiText("派外部处理"));
          setError(readiness.reason || uiText("当前模型无法直接读取该媒体文件，建议派外部处理"));
          return;
        }
        const snapshot = buildAiScopeSnapshot(boardId, hydrated, settings.ai, "selected");
        const systemPromptOverride =
          mode === "rewrite-inplace"
            ? REWRITE_SYSTEM_PROMPT
            : mode === "append-checklist"
              ? APPEND_CHECKLIST_SYSTEM_PROMPT
              : undefined;

        const reply = await aiService.sendChat({
          question: cleanPrompt,
          scope: snapshot,
          history: [],
          settings: settings.ai,
          signal: controller.signal,
          systemPromptOverride,
          onReasoningDelta: () => {
            if (!streamLatestRef.current) setReasoningActive(true);
          },
          onDelta: (_delta, full) => scheduleStreamPreview(full),
        });

        if (w.active !== boardId) return;
        if (isMissingSourceContentRefusal(reply.text)) {
          blockedPromptRef.current = cleanPrompt;
          setExternalHandoffLabel(uiText("派外部读取"));
          setError(uiText("模型未读到该文件的有效正文，已拦截生成空废卡"));
          return;
        }
        const primaryTarget = effectiveTargets[0];
        const rootEl = anchorEl?.closest(".youjula-workbench-root");

        if (
          (mode === "rewrite-inplace" || mode === "append-checklist") &&
          primaryTarget &&
          !primaryTarget.versionId
        ) {
          const prevTitle = primaryTarget.title;
          const prevText = w.draft(primaryTarget).value;
          const draft = parseProposedCardDraft(reply.text);
          const nextTitle =
            mode === "rewrite-inplace" && draft?.isProposal && draft.title
              ? draft.title
              : prevTitle;
          const nextText =
            mode === "append-checklist"
              ? (() => {
                  const appended = normalizeChecklistLines(reply.text);
                  const existing = prevText.trimEnd();
                  return existing ? `${existing}\n${appended}` : appended;
                })()
              : (draft?.body ?? reply.text).trim();

          if (!nextText) {
            setError(uiText("模型返回内容为空，未改动原卡"));
            return;
          }

          const upd = await w.run(
            {
              type: "source.update",
              id: primaryTarget.sourceId,
              title: nextTitle,
              text: nextText,
            },
            undefined,
            true,
            () => {
              w.selected = [primaryTarget.id];
              w.selectedRelations = [];
            },
          );
          if (upd?.status !== "committed") {
            setError(w.error || uiText("更新当前卡片失败"));
            return;
          }
          recordAiTake({
            sourceId: primaryTarget.sourceId,
            v1Title: prevTitle,
            v1Text: prevText,
            v2Title: nextTitle,
            v2Text: nextText,
          });
          triggerAiCardShimmer([primaryTarget.id], rootEl);
          closePopover();
          return;
        }

        const proposedDrafts = parseAllProposedCardDrafts(reply.text);
        const cardDrafts: Array<{
          kind: "note" | "checklist";
          title: string;
          body: string;
        }> =
          proposedDrafts.length > 0
            ? proposedDrafts.map((d) => ({
                kind: mode === "spawn-checklist" ? "checklist" : d.kind,
                title: d.title,
                body:
                  mode === "spawn-checklist" || d.kind === "checklist"
                    ? normalizeChecklistLines(d.body)
                    : d.body.trim(),
              }))
            : [
                {
                  kind: mode === "spawn-checklist" ? "checklist" : "note",
                  title: `${actionLabel} · ${targetDisplayTitle(primaryTarget).slice(0, 22)}`,
                  body:
                    mode === "spawn-checklist"
                      ? normalizeChecklistLines(reply.text)
                      : reply.text.trim(),
                },
              ];

        const sourceIds = cardDrafts.map(() => globalThis.crypto.randomUUID());
        const placements = computeMultiCardPlacements(
          boardId,
          sourceIds,
          w.state.placements,
          ids,
        );
        const items = cardDrafts.map((d, idx) => {
          const pl = placements[idx];
          return {
            id: sourceIds[idx],
            kind: d.kind,
            title: d.title,
            text: d.body,
            placement:
              d.kind === "checklist"
                ? { ...pl, h: computeChecklistHeight(d.body) }
                : pl,
          };
        });
        const relations: Relation[] = items.map((it) => ({
          id: globalThis.crypto.randomUUID(),
          boardId,
          from: primaryTarget.id,
          to: it.placement.id,
          fromPort: "out",
          toPort: "in",
        }));
        const createdIds = items.map((it) => it.placement.id);

        const created = await w.run(
          { type: "cards.create", boardId, items, relations },
          undefined,
          true,
          () => {
            w.selected = createdIds;
            w.selectedRelations = [];
          },
        );
        if (created?.status !== "committed") {
          setError(w.error || uiText("创建画布结果卡失败"));
          return;
        }
        triggerAiCardShimmer(createdIds, rootEl);
        closePopover();
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") {
          setStreamPreview("");
        } else {
          setError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        cancelStreamRaf();
        streamLatestRef.current = "";
        if (abortRef.current === controller) abortRef.current = null;
        setStreaming(false);
        setReasoningActive(false);
      }
    },
    [aiService, anchorRef, cancelStreamRaf, closePopover, dispatchExternalWithSlot, pushToast, scheduleStreamPreview, settings.ai, settings.notesRootDir, streaming, targets, w],
  );

  // Scheme C Highlight #1: Group Frame header quick AI actions (`汇总本组 / 整组派外部`)
  useEffect(() => {
    const scope = anchorRef?.current?.closest<HTMLElement>(".youjula-workbench-root");
    if (!scope) return;
    const onFrameAi = (ev: Event) => {
      const detail = (
        ev as CustomEvent<{ frameId?: string; mode?: "summary" | "converge" | "external" }>
      ).detail;
      if (
        !detail?.frameId ||
        (detail.mode !== "summary" && detail.mode !== "converge" && detail.mode !== "external")
      ) {
        return;
      }
      const frameCard = w.cards.find((c) => c.id === detail.frameId && c.frame);
      const members = expandInlineTargets(w.cards, [detail.frameId]);
      if (members.length === 0) return;
      w.selected = [detail.frameId];
      w.selectedRelations = [];
      w.notify();
      if (detail.mode === "converge") {
        void execArtifactConvergence({
          w,
          rawSelectionIds: [detail.frameId],
          anchorEl: anchorRef?.current ?? null,
          notesRootDir: settings.notesRootDir,
          docTitleOverride: frameCard?.frame?.title || frameCard?.title || undefined,
          pushToast,
        });
        return;
      }
      if (detail.mode === "external") {
        void dispatchExternalWithSlot(members, frameCard?.title || uiText("分组汇总"), "");
      } else {
        setTargetIds(members.map((m) => m.id));
        setPromptInput("");
        setError("");
        setOpen(true);
        void runAction(
          uiText("请综合提炼分组「{}」内全部 {} 张卡片的核心结论与关联，输出清晰精炼的一张总结便签。", frameCard?.title || uiText("本组"), members.length),
          "spawn-note",
          uiText("组汇总 · {}", frameCard?.title || uiText("本组")),
          members,
        );
      }
    };
    const onConvergeShortcut = () => {
      if (w.selected.length === 0) {
        pushToast?.(uiText("请先框选卡片或分组后再按 Ctrl+Shift+E 收束成稿"));
        return;
      }
      void execArtifactConvergence({
        w,
        rawSelectionIds: w.selected,
        anchorEl: anchorRef?.current ?? null,
        notesRootDir: settings.notesRootDir,
        pushToast,
      }).then((res) => {
        if (!res.ok) pushToast?.(res.error);
      });
    };
    scope.addEventListener("yj:frame-ai-action", onFrameAi);
    scope.addEventListener("yj:converge-selection", onConvergeShortcut);
    return () => {
      scope.removeEventListener("yj:frame-ai-action", onFrameAi);
      scope.removeEventListener("yj:converge-selection", onConvergeShortcut);
    };
  }, [anchorRef, dispatchExternalWithSlot, pushToast, runAction, settings.notesRootDir, w]);

  const streamStatusText = streamPreview
    ? streamPreview.replace(/\s+/g, " ").trim().slice(-42)
    : reasoningActive
      ? uiText("正在思考推理…")
      : uiText("正在处理…");

  return {
    open, targets, quickVerbs, hasThinVideoTarget, promptInput, setPromptInput,
    streaming, reasoningActive, streamPreview, streamStatusText, error,
    externalExtractPrompt, externalHandoffLabel, closePopover, stopStreaming, runAction, dispatchExternalWithSlot,
  };
}
