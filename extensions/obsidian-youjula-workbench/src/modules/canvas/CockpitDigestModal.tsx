import { hostReadVaultText, hostWriteVaultText, uiText } from "../../shared/index.ts";
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type RefObject } from "react";
import { createPortal } from "react-dom";
import {
  AlertTriangle, ArrowLeft, Check, Loader2,
  RefreshCw, ShieldCheck, Sparkles, Square, Upload, X, Zap,
} from "lucide-react";
import {
  COCKPIT_DIGEST_SYSTEM_PROMPT, MAX_DIGEST_SOURCE_CHARS, applyDigestProposals, buildCockpitDigestPrompt,
  countCockpitPlaceholders, decisionCandidatesToProposals, stripCockpitPlaceholders,
  detectProposalConflicts, normalizeDigestSource, parseAndVerifyDigestProposalsWithStats,
  type DecisionSkippedLine, type DigestDropReason, type DigestProposal, type DigestSourceFormat, type DigestSourceResult,
} from "../../core/domain.ts";
import { buildAiScopeSnapshot, resolveCockpitFastExtract, useObsidianConsole } from "../console/index.ts";
import { DigestSkippedLines } from "./DigestSkippedLines.tsx";
import { DigestInboxStrip } from "./DigestInboxStrip.tsx";
import { DigestProposalRow } from "./DigestProposalRow.tsx";
import { resolvePendingInboxMark, type CockpitInboxItem, type CockpitInboxState } from "./useCockpitInbox.ts";

const COCKPIT_DIGEST_EVENT = "yj:open-cockpit-digest";
const INBOX_UNREAD_ATTR = "data-yj-cockpit-inbox-unread";
const INBOX_COUNT_EVENT = "yj:cockpit-inbox-count";
const MAX_IMPORT_FILE_BYTES = 2_000_000;
const FILE_ACCEPT = ".md,.txt,.jsonl,text/plain,text/markdown,application/x-ndjson,application/jsonl";

export interface CockpitDigestTarget {
  cardId: string; filePath: string; title: string; currentMd: string;
  initialRawText?: string; initialSourceLabel?: string; seedNonce?: number;
}
type PushToastFn = (message: string, onUndo?: () => Promise<void>, undoLabel?: string) => void;
type ExtractMode = "fast" | "ai";

function formatFromFileName(name: string): DigestSourceFormat {
  const lower = name.toLowerCase();
  return lower.endsWith(".jsonl") ? "jsonl" : lower.endsWith(".md") ? "md" : lower.endsWith(".txt") ? "text" : "auto";
}
const DROP_LABELS: Record<DigestDropReason, string> = {
  get invalid_item() { return uiText("结构异常"); }, get missing_fields() { return uiText("字段缺失"); }, get invalid_payload() { return uiText("参数不合法"); }, get max_limit() { return uiText("超出上限"); },
};
const formatDropReasons = (reasons: Partial<Record<DigestDropReason, number>>): string =>
  (Object.entries(reasons) as Array<[DigestDropReason, number | undefined]>)
    .filter(([, n]) => typeof n === "number" && n > 0).map(([k, n]) => `${DROP_LABELS[k] ?? k} ${n}`).join("、");
const isConflictMessage = (msg: string): boolean => msg.includes("外部更新") || msg.includes("发生变化") || msg.includes("冲突") || msg.includes(uiText("原文件刚被外部更新，为防覆盖已暂停自动写入；请先复制你的改动再取消重开"));

function CockpitDigestInlinePanel({ target, boardId, scopeEl, inbox, onClose, pushToast }: {
  target: CockpitDigestTarget; boardId: string; scopeEl: HTMLElement | null;
  inbox: CockpitInboxState; onClose: () => void; pushToast: PushToastFn;
}) {
  const { settings, aiService } = useObsidianConsole();
  const [step, setStep] = useState<"input" | "review">("input");
  const [extractMode, setExtractMode] = useState<ExtractMode>("ai");
  const [sourceLabel, setSourceLabel] = useState(target.initialSourceLabel ?? "");
  const [rawText, setRawText] = useState(target.initialRawText ?? "");
  const [format, setFormat] = useState<DigestSourceFormat>("auto");
  const [dragOver, setDragOver] = useState(false);
  const [baseMd, setBaseMd] = useState(target.currentMd);
  const [running, setRunning] = useState(false);
  const [loadingInbox, setLoadingInbox] = useState(false);
  const [applying, setApplying] = useState(false);
  const [statusNote, setStatusNote] = useState("");
  const [dropNote, setDropNote] = useState("");
  const [fastModelLabel, setFastModelLabel] = useState(uiText("本地规则 · 零联网"));
  const [fastModeUsed, setFastModeUsed] = useState<"rule" | "gemini">("rule");
  const [fastSkipped, setFastSkipped] = useState<DecisionSkippedLine[]>([]);
  const [fastScoreMap, setFastScoreMap] = useState<ReadonlyMap<string, string>>(() => new Map());
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);
  const [activeSource, setActiveSource] = useState<DigestSourceResult | null>(null);
  const [proposals, setProposals] = useState<DigestProposal[]>([]);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [cleanPlaceholders, setCleanPlaceholders] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const loadedInboxRef = useRef<{ item: CockpitInboxItem; boardId: string } | null>(null);
  const reviewInboxRef = useRef<{ item: CockpitInboxItem; boardId: string } | null>(null);
  const inputOriginRef = useRef<"inbox" | "manual" | "file" | "drop">("manual");

  const liveSource = useMemo(() => normalizeDigestSource({ sourceLabel: sourceLabel.trim() || uiText("手动粘贴"), rawText, format }), [format, rawText, sourceLabel]);
  const channelScope = useMemo(() => buildAiScopeSnapshot(boardId, [], settings.ai, "selected"), [boardId, settings.ai]);
  const placeholderCount = useMemo(() => countCockpitPlaceholders(baseMd), [baseMd]);
  const conflicts = useMemo(() => (step === "review" ? detectProposalConflicts(baseMd, proposals) : {}), [baseMd, proposals, step]);
  const preview = useMemo(() => {
    if (step !== "review") return { nextMd: baseMd, applied: [], skipped: [], removedPlaceholders: 0 };
    const cleaned = cleanPlaceholders && placeholderCount > 0 ? stripCockpitPlaceholders(baseMd) : { nextMd: baseMd, removedCount: 0 };
    return { ...applyDigestProposals(cleaned.nextMd, proposals, selectedIds), removedPlaceholders: cleaned.removedCount };
  }, [baseMd, cleanPlaceholders, placeholderCount, proposals, selectedIds, step]);

  useEffect(() => { setBaseMd(target.currentMd); }, [target.currentMd, target.cardId, target.filePath]);
  useEffect(() => {
    if (typeof target.initialRawText === "string" && target.initialRawText) {
      abortRef.current?.abort(); abortRef.current = null;
      reviewInboxRef.current = null; loadedInboxRef.current = null; inputOriginRef.current = "manual";
      setFormat("auto"); setConflict(false); setDropNote("");
      setFastSkipped([]); setFastScoreMap(new Map()); setProposals([]); setSelectedIds(new Set()); setActiveSource(null);
      setRawText(target.initialRawText); setSourceLabel(target.initialSourceLabel ?? uiText("AI 对话结论"));
      setStep("input"); setError(""); setStatusNote(uiText("已带入右侧对话结论，点「快筛」或「AI 提炼」即可审阅更新"));
    }
  }, [target.seedNonce, target.initialRawText, target.initialSourceLabel]);
  useEffect(() => {
    if (step !== "input") return;
    const view = textareaRef.current?.ownerDocument.defaultView ?? window;
    const frame = view.requestAnimationFrame(() => textareaRef.current?.focus({ preventScroll: true }));
    return () => view.cancelAnimationFrame(frame);
  }, [step]);
  useEffect(() => {
    const view = panelRef.current?.ownerDocument.defaultView ?? window;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing) return;
      const active = view.document.activeElement;
      if (!panelRef.current || (active && !panelRef.current.contains(active) && active !== view.document.body)) return;
      e.preventDefault(); e.stopPropagation(); abortRef.current?.abort(); onClose();
    };
    view.addEventListener("keydown", onKey, true);
    return () => { view.removeEventListener("keydown", onKey, true); abortRef.current?.abort(); };
  }, [onClose]);

  const enterReview = useCallback((parsed: DigestProposal[], mode: ExtractMode, source: DigestSourceResult) => {
    const foundConflicts = detectProposalConflicts(baseMd, parsed);
    const nextSelected = new Set(parsed.filter((p) => p.defaultSelected && !foundConflicts[p.id]).map((p) => p.id));
    reviewInboxRef.current = resolvePendingInboxMark(loadedInboxRef.current, inputOriginRef.current);
    setExtractMode(mode); setActiveSource(source); setProposals(parsed); setSelectedIds(nextSelected);
    setCleanPlaceholders(countCockpitPlaceholders(baseMd) > 0 && nextSelected.size > 0);
    setStep("review");
  }, [baseMd]);

  const importFile = useCallback(async (file: File) => {
    setError(""); setStatusNote("");
    if (!/\.(md|txt|jsonl)$/i.test(file.name)) { setError(uiText("仅支持导入 .md、.txt 或 .jsonl 文件")); return; }
    if (file.size > MAX_IMPORT_FILE_BYTES) { setError(uiText("文件超过 2 MB，请截取相关片段后导入")); return; }
    try {
      setRawText(await file.text());
      loadedInboxRef.current = null; inputOriginRef.current = "file";
      setFormat(formatFromFileName(file.name));
      if (!sourceLabel.trim()) setSourceLabel(file.name);
    } catch (err) {
      setError(uiText("读取文件失败：{}", err instanceof Error ? err.message : String(err)));
    }
  }, [sourceLabel]);

  const handleLoadInboxItem = useCallback(async (item: CockpitInboxItem) => {
    if (loadingInbox || running) return;
    setError(""); setStatusNote(""); setLoadingInbox(true);
    try {
      const text = await inbox.readItem(item);
      if (text === null) { setError(uiText("无法读取收件箱文件：{}", item.name)); return; }
      setRawText(text); setFormat(formatFromFileName(item.name)); setSourceLabel(item.name);
      loadedInboxRef.current = { item, boardId }; inputOriginRef.current = "inbox";
      setStatusNote(uiText("已载入收件箱：{}（应用或点忽略后消未读）", item.name));
    } catch (err) { setError(uiText("读取收件箱失败：{}", err instanceof Error ? err.message : String(err))); } finally { setLoadingInbox(false); }
  }, [boardId, inbox, loadingInbox, running]);

  const handleDrop = useCallback((e: DragEvent<HTMLDivElement>) => {
    e.preventDefault(); e.stopPropagation(); setDragOver(false);
    const file = e.dataTransfer?.files?.[0];
    if (file) { void importFile(file); return; }
    const droppedText = e.dataTransfer?.getData("text/plain");
    if (droppedText) {
      loadedInboxRef.current = null; inputOriginRef.current = "drop";
      setRawText((prev) => (prev ? `${prev}\n${droppedText}` : droppedText));
    }
  }, [importFile]);

  const useGeminiFast = settings.ai.decisionProvider === "gemini-decisions" && settings.ai.geminiApiKey.trim().length > 0;
  const handleFastExtract = useCallback(async () => {
    if (running || !liveSource.chunk.text.trim()) return;
    setError(""); setStatusNote(""); setDropNote(""); setConflict(false);
    const controller = new AbortController();
    abortRef.current = controller;
    setRunning(true);
    try {
      const res = await resolveCockpitFastExtract(liveSource.chunk, settings.ai, {
        signal: controller.signal,
        httpTransport: aiService.getHttpTransport(),
      });
      if (controller.signal.aborted) return;
      setFastModeUsed(res.mode);
      setFastModelLabel(res.modelLabel);
      setFastSkipped(res.skipped ?? []);
      const prefix = res.mode === "gemini" ? "Gemini" : uiText("本地");
      setFastScoreMap(new Map(res.candidates.map((c) => [c.verbatimLine, `${prefix} ${c.score.toFixed(2)}`])));
      const parsed = decisionCandidatesToProposals(res.candidates, baseMd, liveSource.chunk);
      if (res.fallbackReason) setStatusNote(uiText("Gemini 快筛不可用，已回退本地规则：{}", res.fallbackReason));
      if (parsed.length === 0) {
        setError(uiText("快筛未命中明确变更线索，可补充关键词或改用「AI 提炼」"));
        return;
      }
      enterReview(parsed, "fast", liveSource);
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") setStatusNote(uiText("已取消快筛"));
      else setError(err instanceof Error ? err.message : String(err));
    } finally { if (abortRef.current === controller) abortRef.current = null; setRunning(false); }
  }, [aiService, baseMd, enterReview, liveSource, running, settings.ai]);

  const handleAiExtract = useCallback(async () => {
    if (running || !liveSource.chunk.text.trim()) return;
    setError(""); setStatusNote(""); setDropNote(""); setFastSkipped([]); setFastScoreMap(new Map()); setConflict(false);
    const controller = new AbortController();
    abortRef.current = controller;
    setRunning(true);
    try {
      const prompt = buildCockpitDigestPrompt(baseMd, liveSource.chunk);
      const reply = await aiService.sendChat({
        question: prompt, scope: channelScope, history: [], settings: settings.ai, signal: controller.signal,
        systemPromptOverride: COCKPIT_DIGEST_SYSTEM_PROMPT, rawUserTurn: true,
      });
      if (controller.signal.aborted) return;
      const stats = parseAndVerifyDigestProposalsWithStats(reply.text, liveSource.chunk);
      if (stats.parseError) {
        setError(uiText("模型返回格式解析失败（非有效 JSON 数组），请重试或改用「快筛（免模型）」"));
        return;
      }
      if (stats.rawCount === 0) {
        setStatusNote(uiText("这段内容没有需要改动当前态势的新变化，可保持原状（未修改文件）"));
        return;
      }
      const detail = formatDropReasons(stats.dropReasons);
      if (stats.proposals.length === 0) {
        setError(uiText("模型返回 {} 条，已全部过滤{}，请补充上下文或重试", stats.rawCount, detail ? `（${detail}）` : ""));
        return;
      }
      setDropNote(stats.droppedCount > 0 ? uiText("模型返回 {} 条，已过滤 {} 条无效项{}", stats.rawCount, stats.droppedCount, detail ? `（${detail}）` : "") : "");
      enterReview(stats.proposals, "ai", liveSource);
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") setStatusNote(uiText("已取消提炼"));
      else setError(err instanceof Error ? err.message : String(err));
    } finally { if (abortRef.current === controller) abortRef.current = null; setRunning(false); }
  }, [aiService, baseMd, channelScope, enterReview, liveSource, running, settings.ai]);

  const toggleProposal = useCallback((id: string) => {
    setSelectedIds((prev) => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  }, []);

  const handleReloadLatest = useCallback(async () => {
    setError("");
    try {
      const latest = await hostReadVaultText(target.filePath, scopeEl);
      if (latest === null) { setError(uiText("无法读取最新原文件，请确认文件仍存在")); return; }
      setBaseMd(latest); setConflict(false); setStatusNote(uiText("已同步最新原文件，请确认后重新应用"));
    } catch (err) { setError(uiText("读取最新文件失败：{}", err instanceof Error ? err.message : String(err))); }
  }, [scopeEl, target.filePath]);

  const totalChanges = preview.applied.length + preview.removedPlaceholders;

  const handleApply = useCallback(async () => {
    if (applying || totalChanges === 0) return;
    setError(""); setStatusNote(""); setConflict(false); setApplying(true);
    const prevMd = baseMd, nextMd = preview.nextMd;
    const appliedCount = preview.applied.length, removedCount = preview.removedPlaceholders;
    const summary = removedCount > 0
      ? uiText("已更新「{}」· 应用 {} 项，清理 {} 条占位", target.title, appliedCount, removedCount)
      : uiText("已更新「{}」· 应用 {} 项", target.title, appliedCount);
    try {
      await hostWriteVaultText(target.filePath, nextMd, scopeEl, { expectedContent: prevMd });
      const pendingInbox = reviewInboxRef.current;
      if (pendingInbox) {
        inbox.markSeen(pendingInbox.item, pendingInbox.boardId);
        reviewInboxRef.current = null;
        loadedInboxRef.current = null;
      }
      onClose();
      pushToast(summary, async () => {
        try {
          await hostWriteVaultText(target.filePath, prevMd, scopeEl, { expectedContent: nextMd });
          pushToast(uiText("已退回「{}」上一版", target.title));
        } catch (undoErr) {
          pushToast(uiText("退回失败：{}", undoErr instanceof Error ? undoErr.message : String(undoErr)));
        }
      }, uiText("退回上一版"));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const latest = await hostReadVaultText(target.filePath, scopeEl).catch(() => null);
      if ((latest !== null && latest !== prevMd) || isConflictMessage(msg)) {
        setConflict(true);
        setError(uiText("原文件已发生变化，本次应用已中止，未覆盖最新内容。"));
      } else {
        setError(uiText("写入失败：{}", msg));
      }
    } finally {
      setApplying(false);
    }
  }, [applying, baseMd, inbox, onClose, preview.applied.length, preview.nextMd, preview.removedPlaceholders, pushToast, scopeEl, target.filePath, target.title, totalChanges]);

  const noticeSource = step === "review" && activeSource ? activeSource : liveSource;
  const hasVerifiedSafe = proposals.some((p) => p.quoteVerified && !conflicts[p.id]);

  return (
    <div
      ref={panelRef}
      className={`yj-digest-inline nodrag nopan nowheel ${dragOver ? "is-drag-over" : ""}`}
      role="region"
      aria-label={uiText("从对话提炼更新")}
      onPointerDown={(e) => e.stopPropagation()}
      onDragOver={(e) => { e.preventDefault(); e.stopPropagation(); setDragOver(true); }}
      onDragLeave={(e) => { if (!panelRef.current?.contains(e.relatedTarget as Node | null)) setDragOver(false); }}
      onDrop={handleDrop}
    >
      <div className="yj-digest-bar">
        <div className="yj-digest-bar-left">
          {extractMode === "fast" && step === "review" ? <Zap size={13} strokeWidth={1.9} /> : <Sparkles size={13} strokeWidth={1.9} />}
          <span>{step === "input" ? uiText("从对话提炼更新") : uiText("审阅提案（{} 条）", proposals.length)}</span>
          {step === "review" && extractMode === "fast" && <span className="yj-digest-mode-pill">{fastModeUsed === "gemini" ? uiText("Gemini 快筛") : uiText("免模型快筛")}</span>}
          {step === "review" && <button type="button" className="yj-digest-link-btn" disabled={applying} onClick={() => { setStep("input"); setError(""); setConflict(false); setStatusNote(""); setDropNote(""); setFastSkipped([]); setFastScoreMap(new Map()); }}><ArrowLeft size={12} strokeWidth={1.9} /><span>{uiText("重输")}</span></button>}
        </div>
        <div className="yj-digest-bar-right">
          {step === "review" && proposals.length > 1 && (
            <>
              {hasVerifiedSafe && (
                <button type="button" className="yj-digest-link-btn" disabled={applying} onClick={() => setSelectedIds(new Set(proposals.filter((p) => p.quoteVerified && !conflicts[p.id]).map((p) => p.id)))}>
                  {uiText("全选无冲突")}
                </button>
              )}
              <button type="button" className="yj-digest-link-btn" disabled={applying} onClick={() => setSelectedIds(new Set())}>{uiText("清空")}</button>
            </>
          )}
          {step === "input" && (
            <button type="button" className="yj-digest-close" aria-label={uiText("刷新收件箱")} title={uiText("刷新 {}", inbox.dirPath)} disabled={running || inbox.scanning} onClick={() => void inbox.refresh()}><RefreshCw size={12} strokeWidth={1.9} className={inbox.scanning ? "yj-digest-spin" : undefined} /></button>
          )}
          <button type="button" className="yj-digest-close" aria-label={uiText("收起提炼面板")} disabled={applying} onClick={() => { abortRef.current?.abort(); onClose(); }}><X size={13} strokeWidth={2} /></button>
        </div>
      </div>

      {step === "input" && (
        <DigestInboxStrip
          inbox={inbox}
          loadingInbox={loadingInbox}
          running={running}
          onLoadItem={handleLoadInboxItem}
        />
      )}

      {step === "input" ? (
        <textarea
          ref={textareaRef}
          className="yj-digest-textarea nowheel"
          placeholder={uiText("粘贴对话片段、会议结论，或直接拖入 .md / .txt / .jsonl 文件（Ctrl+Enter AI 提炼）")}
          value={rawText}
          disabled={running}
          onChange={(e) => {
            loadedInboxRef.current = null; inputOriginRef.current = "manual";
            setRawText(e.target.value); setFormat("auto");
          }}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault(); void handleAiExtract();
            }
          }}
        />
      ) : (
        <div className="yj-digest-list nowheel">
          {dropNote && <div className="yj-digest-filter-note" role="status">{dropNote}</div>}
          {proposals.map((p) => (
            <DigestProposalRow key={p.id} proposal={p} conflictReason={conflicts[p.id]} scoreTag={extractMode === "fast" ? fastScoreMap.get(p.verbatimQuote) : undefined} checked={selectedIds.has(p.id)} disabled={applying} onToggle={toggleProposal} />
          ))}
          {placeholderCount > 0 && (
            <label className={`yj-digest-clean-row ${cleanPlaceholders ? "is-selected" : ""}`}>
              <input type="checkbox" className="yj-digest-item-input" checked={cleanPlaceholders} disabled={applying} onChange={(e) => setCleanPlaceholders(e.target.checked)} />
              <span className="yj-digest-checkbox">
                {cleanPlaceholders && <Check size={10} strokeWidth={2.8} aria-hidden="true" />}
              </span>
              <span>{uiText("顺便清理")} {placeholderCount} {uiText("条初始模板占位项")}</span>
            </label>
          )}
          {preview.skipped.length > 0 && (
            <div className="yj-digest-skip-note">{uiText("跳过")} {preview.skipped.length} {uiText("项：")}{preview.skipped.map((s) => s.reason).join("；")}</div>
          )}
          {extractMode === "fast" && <DigestSkippedLines skipped={fastSkipped} />}
        </div>
      )}

      {noticeSource.redactedCount > 0 && (
        <div className="yj-digest-notice is-safe" role="status">
          <ShieldCheck size={13} strokeWidth={1.9} />
          <span>{uiText("已自动脱敏")} {noticeSource.redactedCount} {uiText("处疑似密钥或令牌，未发送原文。")}</span>
        </div>
      )}
      {noticeSource.truncated && (
        <div className="yj-digest-notice is-warn" role="status">
          <AlertTriangle size={13} strokeWidth={1.9} />
          <span>{uiText("内容超过")} {MAX_DIGEST_SOURCE_CHARS} {uiText("字符，已截取前段用于提炼。")}</span>
        </div>
      )}
      {statusNote && !error && <div className="yj-digest-notice" role="status"><span>{statusNote}</span></div>}
      {error && (
        <div className="yj-digest-notice is-error" role="alert">
          <div className="yj-digest-error-row"><AlertTriangle size={13} strokeWidth={1.9} /><span>{error}</span></div>
          {conflict && (
            <div className="yj-digest-error-actions">
              <button type="button" className="yj-digest-btn" onClick={() => void handleReloadLatest()}><RefreshCw size={12} strokeWidth={1.9} /><span>{uiText("重新读取最新文件")}</span></button>
              <button type="button" className="yj-digest-btn" onClick={onClose}>{uiText("收起")}</button>
            </div>
          )}
        </div>
      )}
      {step === "input" && fastSkipped.length > 0 && <DigestSkippedLines skipped={fastSkipped} />}

      <div className="yj-digest-foot">
        {step === "input" && (
          <div className="yj-digest-foot-source">
            <input
              type="text" className="yj-digest-src-inline" aria-label={uiText("来源标签")} placeholder={uiText("来源（可选）")}
              title={sourceLabel || undefined}
              value={sourceLabel} disabled={running} onChange={(e) => setSourceLabel(e.target.value)}
            />
            <button type="button" className="yj-digest-link-btn" disabled={running} onClick={() => fileInputRef.current?.click()}>
              <Upload size={12} strokeWidth={1.9} /><span>{uiText("导入")}</span>
            </button>
            <input ref={fileInputRef} hidden type="file" accept={FILE_ACCEPT} onChange={(e) => { const f = e.target.files?.[0]; if (f) void importFile(f); e.target.value = ""; }} />
          </div>
        )}
        <div className="yj-digest-foot-bar">
          <span className="yj-digest-channel" title={channelScope.destinationLabel}>
            {step === "review" && extractMode === "fast" ? fastModelLabel : channelScope.destinationLabel}
          </span>
          <div className="yj-digest-foot-actions">
            {step === "input" ? (
              running ? <button type="button" className="yj-digest-btn" onClick={() => abortRef.current?.abort()}><Square size={11} strokeWidth={2} /><span>{uiText("停止")}</span></button> : (
                <>
                  <button
                    type="button"
                    className="yj-digest-btn"
                    title={useGeminiFast ? uiText("使用 Gemini Decisions 快筛分拣") : uiText("本地规则快筛（如需 Gemini 请在控制台「系统 → 快筛分拣」切换并填写密钥）")}
                    disabled={!liveSource.chunk.text.trim()}
                    onClick={() => void handleFastExtract()}
                  ><Zap size={12} strokeWidth={1.9} /><span>{useGeminiFast ? uiText("快筛（Gemini）") : uiText("快筛（免模型）")}</span></button>
                  <button type="button" className="yj-digest-btn is-primary" disabled={!liveSource.chunk.text.trim()} onClick={() => void handleAiExtract()}><Sparkles size={12} strokeWidth={2} /><span>{uiText("AI 提炼")}</span></button>
                </>
              )
            ) : (
              <button type="button" className="yj-digest-btn is-primary" disabled={applying || totalChanges === 0} onClick={() => void handleApply()}>
                {applying && <Loader2 size={12} strokeWidth={2} className="yj-digest-spin" />}
                <span>{uiText("应用")}{preview.applied.length > 0 ? uiText(" {} 项", preview.applied.length) : ""}{preview.removedPlaceholders > 0 ? uiText("（清 {} 占位）", preview.removedPlaceholders) : ""}</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

export function CockpitDigestHost({ rootRef, boardId, inbox, pushToast }: {
  rootRef: RefObject<HTMLElement | null>; boardId: string; inbox: CockpitInboxState; pushToast: PushToastFn;
}) {
  const [target, setTarget] = useState<CockpitDigestTarget | null>(null);
  const [slotEl, setSlotEl] = useState<HTMLElement | null>(null);
  const scopeEl = rootRef.current?.closest<HTMLElement>(".youjula-workbench-root") ?? rootRef.current;

  useEffect(() => {
    const host = rootRef.current?.closest<HTMLElement>(".youjula-workbench-root") ?? rootRef.current;
    if (!host) return;
    host.setAttribute(INBOX_UNREAD_ATTR, String(inbox.unreadCount));
    host.dispatchEvent(new CustomEvent(INBOX_COUNT_EVENT, { detail: { count: inbox.unreadCount } }));
  }, [inbox.unreadCount, rootRef]);

  useEffect(() => {
    const host = rootRef.current?.closest<HTMLElement>(".youjula-workbench-root") ?? rootRef.current;
    if (!host) return;
    const onOpen = (ev: Event) => {
      const detail = (ev as CustomEvent<Partial<CockpitDigestTarget>>).detail;
      if (!detail || typeof detail.cardId !== "string" || typeof detail.filePath !== "string" || typeof detail.currentMd !== "string") return;
      const { cardId, filePath, currentMd, title, initialRawText, initialSourceLabel } = detail;
      const slot = host.querySelector<HTMLElement>(`[data-cockpit-digest-slot="${CSS.escape(cardId)}"]`);
      if (!slot) return;
      setSlotEl(slot);
      const hasPrefill = typeof initialRawText === "string" && initialRawText.trim().length > 0;
      setTarget((prev) =>
        !hasPrefill && prev && prev.cardId === cardId && prev.filePath === filePath
          ? null
          : {
              cardId, filePath, currentMd,
              title: typeof title === "string" && title.trim() ? title : uiText("项目控台"),
              ...(hasPrefill ? { initialRawText, initialSourceLabel: typeof initialSourceLabel === "string" ? initialSourceLabel : uiText("AI 对话结论"), seedNonce: Date.now() } : {}),
            },
      );
    };
    host.addEventListener(COCKPIT_DIGEST_EVENT, onOpen);
    return () => host.removeEventListener(COCKPIT_DIGEST_EVENT, onOpen);
  }, [rootRef]);

  useEffect(() => { setTarget(null); setSlotEl(null); }, [boardId]);

  if (!target || !slotEl || !slotEl.isConnected) return null;
  return createPortal(
    <CockpitDigestInlinePanel
      key={`${target.cardId}:${target.filePath}`}
      target={target}
      boardId={boardId}
      scopeEl={scopeEl}
      inbox={inbox}
      onClose={() => { setTarget(null); setSlotEl(null); }}
      pushToast={pushToast}
    />,
    slotEl,
  );
}
