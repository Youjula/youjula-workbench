// yj-patch: uiLanguage:CockpitBody
import { tr, uiText } from "../../../shared/index.ts";
// yj-patch: features/CockpitBody.tsx:cockpitBody
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { Check, ChevronRight, ExternalLink, FileText, Plus, Shield, SlidersHorizontal } from "lucide-react";
import type { CockpitEditorStepState, CockpitKpiTone } from "../../shared/domain/cockpitEditor";
import type { CockpitActionItem, CockpitExtraSection, CockpitKpiItem, CockpitPipeStep, CockpitPriority, CockpitStepState, CockpitTrackItem, ParsedCockpit } from "../../shared/domain/cockpitMarkdown";
import { detectMixedPlaceholders, detectPendingKpiDrift, detectStaleCockpitActions, type PendingKpiDrift } from "../../shared/domain/cockpitSignals";
import { hasMarkdownTable, markdownToRichHtml } from "../../shared/domain/noteRichText";
import { ExtraSectionSourceEditor, formatPipeExpression, HoverRemoveButton, InlineConfirmDeleteButton, KpiCellInlineEditor, nextStepState, PRIORITY_CYCLE, renderStepStatus, SeamlessInput, SeamlessQuoteEditor, SeamlessTextarea } from "./CockpitInlineEditors";

export interface CockpitMutations {
  toggleAction: (lineIndex: number) => void;
  updateAction: (lineIndex: number, patch: { title?: string; detail?: string; priority?: CockpitPriority }) => void;
  addAction: (input: { title: string; detail?: string; priority?: CockpitPriority }) => void;
  deleteAction: (lineIndex: number) => void;
  updateTrack: (lineIndex: number, patch: { name?: string; summary?: string }) => void;
  addTrack: (input: { name: string; summary?: string }) => void;
  deleteTrack: (lineIndex: number, trackOrdinal: number) => void;
  toggleStep: (lineIndex: number) => void;
  updateStep: (stepLineIndex: number, patch: { label?: string; state?: CockpitEditorStepState }) => void;
  addStep: (trackLineIndex: number, input: { label: string; state?: CockpitEditorStepState }) => void;
  deleteStep: (stepLineIndex: number) => void;
  upsertQuote: (trackLineIndex: number, quoteText: string) => void;
  updatePipeline: (pipelineLine: string) => void;
  updateKpi: (lineIndex: number, patch: { label?: string; value?: string; sub?: string; tone?: CockpitKpiTone }) => void;
  addKpi: (input: { label: string; value: string; sub?: string; tone?: CockpitKpiTone }) => void;
  deleteKpi: (lineIndex: number) => void;
  cleanPlaceholders: () => void;
  updateExtraSection: (lineIndex: number, heading: string, nextBody: string) => void;
}

type RecordEntry =
  | { id: string; kind: "track"; label: string; meta: string; track: CockpitTrackItem; trackIdx: number }
  | { id: string; kind: "metrics"; label: string; meta: string }
  | { id: string; kind: "extra"; label: string; meta: string; section: CockpitExtraSection };
type ActionField = { lineIndex: number; field: "title" | "note" } | null;
type TrackField = { lineIndex: number; field: "name" | "note" } | null;

const PRIO_RANK: Record<CockpitPriority, number> = { P0: 0, P1: 1, P2: 2 };
const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();

const summarizeExtraMeta = (body: string): string => {
  if (hasMarkdownTable(body)) {
    const rows = body.split(/\r?\n/).filter((l) => /^\s*\|.*\|\s*$/.test(l)).length;
    return rows >= 2 ? uiText("{} 行表格", Math.max(1, rows - 2)) : uiText("表格");
  }
  const bullets = body.split(/\r?\n/).filter((l) => /^\s*[-*]\s+/.test(l)).length;
  return bullets >= 2 ? uiText("{} 条", bullets) : uiText("纯阅读");
};

// yj-patch: CockpitBody:tableLayout
function ExtraSectionReader({ body }: { body: string }) {
  // The renderer escapes literal tags. Only actual tables should widen the reader.
  const html = useMemo(() => markdownToRichHtml(body), [body]);
  const hasTable = html.includes("<table ");
  return <div className={`yj-ck-reader-prose yj-note-rich-view${hasTable ? " has-table" : ""}`} dangerouslySetInnerHTML={{ __html: html }} />;
}

const TrackSegBar = ({ segs }: { segs: CockpitStepState[] }) =>
  segs.length === 0 ? null : <span className="yj-ck-seg-bar" aria-hidden="true">{segs.map((seg, i) => <span key={i} className={`yj-ck-seg-unit is-${seg}`} />)}</span>;

const PipeFrags = ({ steps }: { steps: CockpitPipeStep[] }) => (
  <>{steps.map((step, idx) => <span key={`${idx}-${step.text}`} className="yj-ck-pipe-frag">{idx > 0 && <span className="yj-ck-pipe-arr" aria-hidden="true">→</span>}<span className={`yj-ck-pipe-node ${step.active ? "is-active" : ""}`}>{step.text}</span></span>)}</>
);

const KpiDisplay = ({ kpi }: { kpi: CockpitKpiItem }) => (
  <>
    <span className="yj-ck-metric-val">{kpi.warn ? kpi.label : kpi.value}</span>
    <span className="yj-ck-metric-lbl">{kpi.warn ? kpi.value : kpi.sub && kpi.label ? `${kpi.label} · ${kpi.sub}` : kpi.sub || kpi.label}</span>
  </>
);

function ActionRow({
  item: a, editable, editMode, isActive, editingField, onActivate, onStartField, onClearField, mutations,
}: {
  item: CockpitActionItem; editable: boolean; editMode: boolean; isActive: boolean;
  editingField: "title" | "note" | null;
  onActivate: () => void; onStartField: (field: "title" | "note") => void; onClearField: () => void;
  mutations: CockpitMutations;
}) {
  if (!editMode) {
    return (
      <button type="button" disabled={!editable} aria-pressed={a.done} data-cockpit-action={a.lineIndex} className={`yj-ck-todo nodrag nopan ${a.done ? "is-done" : ""}`} onPointerDown={stop} onClick={(e) => { stop(e); mutations.toggleAction(a.lineIndex); }}>
        <span className="yj-ck-chk-box" aria-hidden="true">{a.done && <Check size={10.5} strokeWidth={2.5} />}</span>
        <span className="yj-ck-todo-copy">
          <span className="yj-ck-todo-lead">{a.title}</span>
          {a.note && <span className="yj-ck-todo-sub" title={a.note}>{a.note}</span>}
        </span>
      </button>
    );
  }
  return (
    <div
      data-cockpit-action={a.lineIndex}
      className={`yj-ck-todo is-edit ${isActive ? "is-active" : ""} ${a.done ? "is-done" : ""}`}
      onPointerDown={stop}
      onClick={() => onActivate()}
    >
      <button type="button" className="yj-ck-chk-toggle nodrag nopan" aria-label={a.done ? uiText("标记未完成") : uiText("标记已完成")} aria-pressed={a.done} onPointerDown={stop} onClick={(e) => { stop(e); mutations.toggleAction(a.lineIndex); }}>
        <span className="yj-ck-chk-box" aria-hidden="true">{a.done && <Check size={10.5} strokeWidth={2.5} />}</span>
      </button>
      <div className="yj-ck-todo-copy">
        {editingField === "title" ? (
          <SeamlessTextarea initialValue={a.title} placeholder={uiText("行动标题")} ariaLabel={uiText("行动标题")} className="yj-ck-todo-lead" onSave={(title) => { onClearField(); mutations.updateAction(a.lineIndex, { title }); }} onCancel={onClearField} />
        ) : (
          <button type="button" className="yj-ck-text-slot yj-ck-todo-lead nodrag nopan" onPointerDown={stop} onClick={(e) => { stop(e); onActivate(); onStartField("title"); }}>{a.title}</button>
        )}
        {editingField === "note" ? (
          <SeamlessTextarea initialValue={a.note} placeholder={uiText("补充备注（留空清除）")} ariaLabel={uiText("行动备注")} allowEmpty className="yj-ck-todo-sub is-wrap" onSave={(detail) => { onClearField(); mutations.updateAction(a.lineIndex, { detail }); }} onCancel={onClearField} />
        ) : a.note ? (
          <button type="button" className={`yj-ck-text-slot yj-ck-todo-sub nodrag nopan ${isActive ? "is-wrap" : ""}`} title={a.note} onPointerDown={stop} onClick={(e) => { stop(e); onActivate(); onStartField("note"); }}>{a.note}</button>
        ) : isActive ? (
          <button type="button" className="yj-ck-note-placeholder nodrag nopan" onPointerDown={stop} onClick={(e) => { stop(e); onActivate(); onStartField("note"); }}>{uiText("添加备注…")}</button>
        ) : null}
      </div>
      <span className="yj-ck-aplus-rail">
        <button type="button" className={`yj-ck-prio-flat is-${a.prio.toLowerCase()} nodrag nopan`} title={uiText("切换优先级")} aria-label={uiText("切换优先级，当前 {}", a.prio)} onPointerDown={stop} onClick={(e) => { stop(e); onClearField(); mutations.updateAction(a.lineIndex, { priority: PRIORITY_CYCLE[a.prio] }); }}>{a.prio}</button>
        <HoverRemoveButton ariaLabel={uiText("删除行动")} onClick={() => { onClearField(); mutations.deleteAction(a.lineIndex); }} />
      </span>
    </div>
  );
}

function TrackReaderPane({
  track: t, trackIdx, editable, editMode, editingTrackField, editingStep, addingStep, editingQuote,
  onStartTrackField, onClearTrackField, onSetEditingStep, onSetAddingStep, onSetEditingQuote, onResetAll, mutations,
}: {
  track: CockpitTrackItem; trackIdx: number; editable: boolean; editMode: boolean;
  editingTrackField: "name" | "note" | null; editingStep: number | null; addingStep: boolean; editingQuote: boolean;
  onStartTrackField: (field: "name" | "note") => void; onClearTrackField: () => void;
  onSetEditingStep: (line: number | null) => void; onSetAddingStep: (v: boolean) => void;
  onSetEditingQuote: (v: boolean) => void; onResetAll: () => void; mutations: CockpitMutations;
}) {
  return (
    <div className="yj-ck-reader-content" data-cockpit-part="tracks" data-cockpit-track={t.name}>
      <div className="yj-ck-reader-head">
        <div className="yj-ck-reader-title-wrap">
          {editMode && editingTrackField === "name" ? (
            <SeamlessTextarea initialValue={t.name} placeholder={uiText("推进项名称")} ariaLabel={uiText("推进项名称")} className="yj-ck-reader-title" onSave={(name) => { onClearTrackField(); mutations.updateTrack(t.lineIndex, { name }); }} onCancel={onClearTrackField} />
          ) : editMode ? (
            <button type="button" className="yj-ck-text-slot yj-ck-reader-title nodrag nopan" onPointerDown={stop} onClick={(e) => { stop(e); onStartTrackField("name"); }}>{t.name}</button>
          ) : <h3 className="yj-ck-reader-title">{t.name}</h3>}
        </div>
        <div className="yj-ck-reader-head-meta">
          {t.score && <span className="yj-ck-reader-meta">{t.score}</span>}
          {editMode && <InlineConfirmDeleteButton ariaLabel={uiText("删除推进项")} confirmLabel={uiText("删除")} onConfirm={() => { onResetAll(); mutations.deleteTrack(t.lineIndex, trackIdx); }} />}
        </div>
      </div>

      {editMode ? (
        <div className="yj-ck-track-summary-row">
          {editingTrackField === "note" ? (
            <SeamlessTextarea initialValue={t.note} placeholder={uiText("简述")} ariaLabel={uiText("推进项简述")} allowEmpty className="yj-ck-reader-summary" onSave={(summary) => { onClearTrackField(); mutations.updateTrack(t.lineIndex, { summary }); }} onCancel={onClearTrackField} />
          ) : t.note ? (
            <button type="button" className="yj-ck-text-slot yj-ck-reader-summary nodrag nopan" onPointerDown={stop} onClick={(e) => { stop(e); onStartTrackField("note"); }}>{t.note}</button>
          ) : (
            <button type="button" className="yj-ck-quiet-add nodrag nopan" onPointerDown={stop} onClick={(e) => { stop(e); onStartTrackField("note"); }}><Plus size={11} strokeWidth={2} /><span>{uiText("简述")}</span></button>
          )}
        </div>
      ) : t.note ? <p className="yj-ck-reader-summary">{t.note}</p> : null}

      <TrackSegBar segs={t.segs} />

      {editMode ? (
        <div className="yj-ck-edit-stack">
          <div className="yj-ck-step-list is-editing">
            {t.steps.map((st) => (
              <div key={st.lineIndex} data-cockpit-step={st.lineIndex} className="yj-ck-step-edit-row">
                <button type="button" className="yj-ck-st-btn nodrag nopan" title={uiText("切换状态")} onPointerDown={stop} onClick={(e) => { stop(e); mutations.updateStep(st.lineIndex, { state: nextStepState(st.state) }); }}>{renderStepStatus(st.state)}</button>
                {editingStep === st.lineIndex ? (
                  <SeamlessTextarea initialValue={st.label} placeholder={uiText("子步骤")} ariaLabel={uiText("子步骤")} className="yj-ck-step-label" onSave={(label) => { onSetEditingStep(null); mutations.updateStep(st.lineIndex, { label }); }} onCancel={() => onSetEditingStep(null)} />
                ) : (
                  <button type="button" className="yj-ck-text-slot yj-ck-step-label nodrag nopan" onPointerDown={stop} onClick={(e) => { stop(e); onSetEditingStep(st.lineIndex); }}>{st.label}</button>
                )}
                <HoverRemoveButton ariaLabel={uiText("删除步骤")} onClick={() => { onSetEditingStep(null); mutations.deleteStep(st.lineIndex); }} />
              </div>
            ))}
            {addingStep && (
              <div className="yj-ck-step-edit-row">
                <span className="yj-ck-st is-wait">{tr("待验", "To verify")}</span>
                <SeamlessTextarea initialValue="" placeholder={uiText("输入步骤，回车添加")} ariaLabel={uiText("新增子步骤")} className="yj-ck-step-label" onSave={(label) => { onSetAddingStep(false); mutations.addStep(t.lineIndex, { label, state: "wait" }); }} onCancel={() => onSetAddingStep(false)} />
              </div>
            )}
          </div>
          {editingQuote ? (
            <SeamlessQuoteEditor initialQuote={t.quote} onSave={(q) => { onSetEditingQuote(false); mutations.upsertQuote(t.lineIndex, q); }} onCancel={() => onSetEditingQuote(false)} />
          ) : t.quote ? (
            <div className="yj-ck-quote has-divider is-edit-row">
              <button type="button" className="yj-ck-text-slot yj-ck-quote-text nodrag nopan" onPointerDown={stop} onClick={(e) => { stop(e); onSetEditingQuote(true); }}><span>{t.quote}</span>{t.quoteSource && <span className="yj-ck-quote-src">{t.quoteSource}</span>}</button>
              <HoverRemoveButton ariaLabel={uiText("清除原话")} onClick={() => mutations.upsertQuote(t.lineIndex, "")} />
            </div>
          ) : null}
          <div className="yj-ck-inline-meta-links">
            {!addingStep && <button type="button" className="yj-ck-quiet-add nodrag nopan" onPointerDown={stop} onClick={(e) => { stop(e); onSetEditingStep(null); onSetAddingStep(true); }}><Plus size={11} strokeWidth={2} /><span>{uiText("添加步骤")}</span></button>}
            {!t.quote && !editingQuote && <button type="button" className="yj-ck-quiet-add nodrag nopan" onPointerDown={stop} onClick={(e) => { stop(e); onSetEditingQuote(true); }}><Plus size={11} strokeWidth={2} /><span>{uiText("原话依据")}</span></button>}
          </div>
        </div>
      ) : t.steps.length > 0 || t.quote ? (
        <div className="yj-ck-reader-sections">
          {t.steps.length > 0 && (
            <div className="yj-ck-step-list">
              {t.steps.map((st) => (
                <button key={st.lineIndex} type="button" disabled={!editable} data-cockpit-step={st.lineIndex} className="yj-ck-step-row nodrag nopan" onPointerDown={stop} onClick={(e) => { stop(e); mutations.toggleStep(st.lineIndex); }}>
                  <span className="yj-ck-step-label">{st.label}</span>{renderStepStatus(st.state)}
                </button>
              ))}
            </div>
          )}
          {t.quote && (
            <div className={`yj-ck-quote ${t.steps.length > 0 ? "has-divider" : ""}`}><div>{t.quote}</div>{t.quoteSource && <div className="yj-ck-quote-src">{t.quoteSource}</div>}</div>
          )}
        </div>
      ) : <p className="yj-ck-empty-detail">{t.note || uiText("后续补充子步骤或原话出处后将在此呈现。")}</p>}
    </div>
  );
}

function MetricsReaderPane({
  parsed, normalKpis, editMode, editingPipe, editingKpi, addingKpi, kpiDrift,
  onSetEditingPipe, onSetEditingKpi, onSetAddingKpi, mutations,
}: {
  parsed: ParsedCockpit; normalKpis: readonly CockpitKpiItem[]; editMode: boolean;
  editingPipe: boolean; editingKpi: number | null; addingKpi: boolean; kpiDrift: PendingKpiDrift | null;
  onSetEditingPipe: (v: boolean) => void; onSetEditingKpi: (line: number | null) => void;
  onSetAddingKpi: (v: boolean) => void; mutations: CockpitMutations;
}) {
  const kpisToShow = editMode ? parsed.kpis : normalKpis;
  return (
    <div className="yj-ck-reader-content" data-cockpit-part="strip">
      <div className="yj-ck-reader-head">
        <h3 className="yj-ck-reader-title">{uiText("管线与指标")}</h3>
        {editMode && !addingKpi && <button type="button" className="yj-ck-quiet-add nodrag nopan" onPointerDown={stop} onClick={(e) => { stop(e); onSetEditingKpi(null); onSetAddingKpi(true); }}><Plus size={11.5} strokeWidth={2} /><span>{uiText("指标")}</span></button>}
      </div>
      {editMode ? (
        <div className="yj-ck-pipe is-editable">
          {editingPipe ? (
            <SeamlessInput initialValue={formatPipeExpression(parsed.pipe)} placeholder={uiText("环节A -> *当前环节* -> 环节B")} ariaLabel={uiText("管线流程")} allowEmpty className="is-mono" onSave={(line) => { onSetEditingPipe(false); mutations.updatePipeline(line); }} onCancel={() => onSetEditingPipe(false)} />
          ) : (
            <button type="button" className="yj-ck-text-slot is-pipe nodrag nopan" onPointerDown={stop} onClick={(e) => { stop(e); onSetEditingPipe(true); }}>{parsed.pipe.length > 0 ? <PipeFrags steps={parsed.pipe} /> : <span className="yj-ck-muted-hint">{uiText("设置管线流程")}</span>}</button>
          )}
        </div>
      ) : parsed.pipe.length > 0 ? <div className="yj-ck-pipe"><PipeFrags steps={parsed.pipe} /></div> : null}

      {(kpisToShow.length > 0 || (editMode && addingKpi)) && (
        <div className={`yj-ck-metrics-row ${parsed.pipe.length > 0 ? "has-pipe" : ""}`}>
          {kpisToShow.map((kpi) =>
            editMode && editingKpi === kpi.lineIndex ? (
              <KpiCellInlineEditor key={kpi.lineIndex} kpi={kpi} onSave={(val) => { onSetEditingKpi(null); mutations.updateKpi(kpi.lineIndex, val); }} onCancel={() => onSetEditingKpi(null)} />
            ) : editMode ? (
              <div key={kpi.lineIndex} data-cockpit-kpi={kpi.lineIndex} className={`yj-ck-kpi-cell is-editable ${kpi.warn ? "is-warn" : ""}`}>
                <button type="button" className="yj-ck-kpi-edit-btn nodrag nopan" onPointerDown={stop} onClick={(e) => { stop(e); onSetEditingKpi(kpi.lineIndex); }}><KpiDisplay kpi={kpi} /></button>
                <HoverRemoveButton ariaLabel={uiText("删除指标")} onClick={() => { onSetEditingKpi(null); mutations.deleteKpi(kpi.lineIndex); }} />
              </div>
            ) : (
              <div key={kpi.lineIndex} data-cockpit-kpi={kpi.lineIndex} className={`yj-ck-kpi-cell ${kpiDrift?.kpiLineIndex === kpi.lineIndex ? "has-drift" : ""}`}>
                <KpiDisplay kpi={kpi} />
                {kpiDrift?.kpiLineIndex === kpi.lineIndex && (
                  <button type="button" className="yj-ck-kpi-drift-btn nodrag nopan" onPointerDown={stop} onClick={(e) => { stop(e); mutations.updateKpi(kpiDrift.kpiLineIndex, { value: kpiDrift.suggestedValue }); }}>{uiText("同步为")} {kpiDrift.actualOpenCount} {uiText("项")}</button>
                )}
              </div>
            ),
          )}
          {editMode && addingKpi && <KpiCellInlineEditor onSave={(val) => { onSetAddingKpi(false); mutations.addKpi(val); }} onCancel={() => onSetAddingKpi(false)} />}
        </div>
      )}
    </div>
  );
}

export function CockpitBody({
  rawContent, lastModifiedMs, parsed, openActionCount, editable, editMode, canOpenRaw,
  selectedRecordId, onSelectRecord, onToggleEditMode, onSwitchToDocument, onOpenRawFile, mutations,
}: {
  rawContent: string; lastModifiedMs?: number | null; parsed: ParsedCockpit; openActionCount: number;
  editable: boolean; editMode: boolean; canOpenRaw: boolean;
  selectedRecordId: string; onSelectRecord: (id: string) => void; onToggleEditMode: () => void;
  onSwitchToDocument: () => void; onOpenRawFile: () => void; mutations: CockpitMutations;
}) {
  const [actionField, setActionField] = useState<ActionField>(null);
  const [activeTodoLine, setActiveTodoLine] = useState<number | null>(null);
  const [addingAction, setAddingAction] = useState(false);
  const [newActionPrio, setNewActionPrio] = useState<CockpitPriority>("P0");
  const [showOtherTodos, setShowOtherTodos] = useState(false);
  const [editingGuardLine, setEditingGuardLine] = useState<number | null>(null);
  const [trackField, setTrackField] = useState<TrackField>(null);
  const [addingTrack, setAddingTrack] = useState(false);
  const [editingStep, setEditingStep] = useState<number | null>(null);
  const [addingStep, setAddingStep] = useState(false);
  const [editingQuote, setEditingQuote] = useState(false);
  const [editingPipe, setEditingPipe] = useState(false);
  const [editingKpi, setEditingKpi] = useState<number | null>(null);
  const [addingKpi, setAddingKpi] = useState(false);
  const [extraSourceMode, setExtraSourceMode] = useState<"preview" | "source">("preview");
  const navBtnsRef = useRef<Array<HTMLButtonElement | null>>([]);

  const resetAll = () => {
    setActionField(null); setAddingAction(false); setEditingGuardLine(null); setTrackField(null); setAddingTrack(false);
    setEditingStep(null); setAddingStep(false); setEditingQuote(false); setEditingPipe(false); setEditingKpi(null); setAddingKpi(false); setExtraSourceMode("preview");
  };
  useEffect(() => { if (!editMode) { resetAll(); setActiveTodoLine(null); } }, [editMode]);
  useEffect(() => { setTrackField(null); setEditingStep(null); setAddingStep(false); setEditingQuote(false); setEditingPipe(false); setEditingKpi(null); setAddingKpi(false); setExtraSourceMode("preview"); }, [selectedRecordId]);

  const kpiDrift = useMemo(() => (editable && !editMode && rawContent ? detectPendingKpiDrift(rawContent) : null), [editable, editMode, rawContent]);
  const mixedPlaceholders = useMemo(() => (editable && !editMode && rawContent ? detectMixedPlaceholders(rawContent) : null), [editable, editMode, rawContent]);
  const staleHint = useMemo(() => (editable && !editMode && rawContent ? detectStaleCockpitActions(rawContent, lastModifiedMs) : null), [editable, editMode, rawContent, lastModifiedMs]);
  const sortedActions = useMemo(() => [...parsed.actions].sort((a, b) => PRIO_RANK[a.prio] - PRIO_RANK[b.prio] || a.lineIndex - b.lineIndex), [parsed.actions]);
  const { primaryActions, secondaryActions } = useMemo(() => {
    const p0 = sortedActions.filter((a) => a.prio === "P0");
    if (p0.length > 0) return { primaryActions: p0, secondaryActions: sortedActions.filter((a) => a.prio !== "P0") };
    return { primaryActions: sortedActions.slice(0, 3), secondaryActions: sortedActions.slice(3) };
  }, [sortedActions]);
  useEffect(() => {
    if (editMode && activeTodoLine === null && primaryActions[0]) setActiveTodoLine(primaryActions[0].lineIndex);
  }, [editMode, activeTodoLine, primaryActions]);

  const guardKpis = useMemo(() => parsed.kpis.filter((k) => k.warn), [parsed.kpis]);
  const normalKpis = useMemo(() => parsed.kpis.filter((k) => !k.warn), [parsed.kpis]);
  const records = useMemo<RecordEntry[]>(() => {
    const list: RecordEntry[] = parsed.tracks.map((track, trackIdx) => ({ id: `track:${trackIdx}`, kind: "track", label: track.name, meta: track.score || (track.steps.length > 0 ? uiText("{} 步", track.steps.length) : ""), track, trackIdx }));
    if (parsed.pipe.length > 0 || normalKpis.length > 0 || (editMode && parsed.kpis.length > 0)) list.push({ id: "metrics", kind: "metrics", label: uiText("管线与指标"), meta: normalKpis.length > 0 ? uiText("{} 项指标", normalKpis.length) : uiText("流程") });
    for (const section of parsed.extraSections ?? []) list.push({ id: `extra:${section.lineIndex}`, kind: "extra", label: section.heading, meta: summarizeExtraMeta(section.body), section });
    return list;
  }, [editMode, normalKpis.length, parsed.extraSections, parsed.kpis.length, parsed.pipe.length, parsed.tracks]);

  const activeRecord = useMemo(() => records.find((r) => r.id === selectedRecordId) ?? records[0] ?? null, [records, selectedRecordId]);
  const hasReader = records.length > 0 || editMode;
  const handleNavKey = (e: ReactKeyboardEvent<HTMLButtonElement>, idx: number) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault(); e.stopPropagation();
    const nextIdx = e.key === "ArrowDown" ? (idx + 1) % records.length : (idx - 1 + records.length) % records.length;
    onSelectRecord(records[nextIdx].id);
    navBtnsRef.current[nextIdx]?.focus();
  };

  if (!parsed.hasStructuredContent && !editMode) {
    return (
      <div className="yj-ck-anchor-plane yj-ck-fallback-plane">
        <div className="yj-cockpit-empty nodrag nopan">
          <div className="yj-live-empty-title">{uiText("当前文件暂未包含控台标准分区")}</div>
          <div className="yj-live-empty-sub">{uiText("使用")} <code>## 行动</code> / <code>## 推进项</code> / <code>## 管线</code> / <code>## 指标</code> {uiText("或任意")} <code>{uiText("## 标题")}</code> {uiText("即可呈现。")}</div>
          <div className="yj-live-empty-actions">
            {editable && <button type="button" className="yj-live-retry-btn is-primary" onClick={onToggleEditMode}><SlidersHorizontal size={12} strokeWidth={1.9} /><span>{uiText("整理控台")}</span></button>}
            {editable && <button type="button" className="yj-live-retry-btn" onClick={onSwitchToDocument}><FileText size={12} strokeWidth={1.9} /><span>{uiText("切为文档")}</span></button>}
            {canOpenRaw && <button type="button" className="yj-live-retry-btn" onClick={onOpenRawFile}><ExternalLink size={12} strokeWidth={1.9} /><span>{uiText("打开原文")}</span></button>}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={`yj-cockpit-body ${hasReader ? "is-split" : "is-single-plane"}`}>
      <aside className="yj-ck-anchor-plane" data-cockpit-part="actions">
        <div className="yj-ck-pane-head">
          <span className="yj-ck-pane-label">{uiText("待办")}</span>
          {editMode ? (
            <button type="button" className="yj-ck-add-inline nodrag nopan" onPointerDown={stop} onClick={(e) => { stop(e); setActionField(null); setAddingAction(true); }}>{uiText("+ 行动")}</button>
          ) : parsed.actions.length > 0 ? (
            <span className="yj-ck-pane-count" aria-label={uiText("剩余 {} 项待办", openActionCount)}>{openActionCount}</span>
          ) : null}
        </div>

        {mixedPlaceholders?.hasMix ? (
          <div className="yj-ck-signal-bar nodrag nopan" role="status">
            <span className="yj-ck-signal-text">{uiText("含")} {mixedPlaceholders.placeholderCount} {uiText("条初始模板占位项")}</span>
            <button type="button" className="yj-ck-signal-link" onPointerDown={stop} onClick={(e) => { stop(e); mutations.cleanPlaceholders(); }}>{uiText("清掉")} {mixedPlaceholders.placeholderCount} {uiText("条占位")}</button>
          </div>
        ) : staleHint ? (
          <div className="yj-ck-signal-bar is-stale nodrag nopan" role="status">
            <span className="yj-ck-signal-text">{staleHint.openHighCount} {uiText("项重点待办已")} {staleHint.staleDays} {uiText("天未更新")}</span>
          </div>
        ) : null}

        {(sortedActions.length > 0 || editMode) && (
          <div className="yj-ck-todos-group">
            {editMode && addingAction && (
              <div className="yj-ck-todo is-edit is-active yj-ck-add-inline-row">
                <button type="button" className={`yj-ck-prio-flat is-${newActionPrio.toLowerCase()} nodrag nopan`} title={uiText("切换优先级")} onMouseDown={(e) => e.preventDefault()} onClick={(e) => { stop(e); setNewActionPrio((p) => PRIORITY_CYCLE[p]); }}>{newActionPrio}</button>
                <SeamlessTextarea initialValue="" placeholder={uiText("输入待办，回车添加")} ariaLabel={uiText("新增行动标题")} className="yj-ck-todo-lead" onSave={(title) => { const p = newActionPrio; resetAll(); if (p !== "P0") setShowOtherTodos(true); mutations.addAction({ title, priority: p }); }} onCancel={() => setAddingAction(false)} />
              </div>
            )}
            {primaryActions.length > 0 && (
              <div className="yj-ck-todos">
                {primaryActions.map((a) => (
                  <ActionRow key={a.lineIndex} item={a} editable={editable} editMode={editMode} isActive={activeTodoLine === a.lineIndex} editingField={actionField?.lineIndex === a.lineIndex ? actionField.field : null} onActivate={() => setActiveTodoLine(a.lineIndex)} onStartField={(field) => setActionField({ lineIndex: a.lineIndex, field })} onClearField={() => setActionField(null)} mutations={mutations} />
                ))}
              </div>
            )}
            {secondaryActions.length > 0 && (
              <>
                <button type="button" className="yj-ck-more-todos nodrag nopan" aria-expanded={showOtherTodos} onPointerDown={stop} onClick={(e) => { stop(e); setShowOtherTodos((v) => !v); }}>
                  <ChevronRight size={12} strokeWidth={2} className={`yj-ck-more-chev ${showOtherTodos ? "is-open" : ""}`} aria-hidden="true" />
                  <span>{showOtherTodos ? uiText("收起其余待办") : uiText("其余 {} 项（P1 / P2）", secondaryActions.length)}</span>
                </button>
                {showOtherTodos && (
                  <div className="yj-ck-todos is-secondary">
                    {secondaryActions.map((a) => (
                      <ActionRow key={a.lineIndex} item={a} editable={editable} editMode={editMode} isActive={activeTodoLine === a.lineIndex} editingField={actionField?.lineIndex === a.lineIndex ? actionField.field : null} onActivate={() => setActiveTodoLine(a.lineIndex)} onStartField={(field) => setActionField({ lineIndex: a.lineIndex, field })} onClearField={() => setActionField(null)} mutations={mutations} />
                    ))}
                  </div>
                )}
              </>
            )}
            {sortedActions.length === 0 && !addingAction && <div className="yj-ck-edit-section-empty">{uiText("暂无活待办")}</div>}
          </div>
        )}

        <div className="yj-ck-pane-spacer" aria-hidden="true" />

        {guardKpis.length > 0 && (
          <div className="yj-ck-guard-list">
            {guardKpis.map((g) => (
              <div key={g.lineIndex} className={`yj-ck-guard ${editMode ? "is-editable" : ""}`} data-cockpit-kpi={g.lineIndex}>
                <Shield size={12.5} strokeWidth={1.85} aria-hidden="true" />
                {editMode && editingGuardLine === g.lineIndex ? (
                  <SeamlessTextarea initialValue={g.value} placeholder={uiText("底线说明")} ariaLabel={uiText("{}内容", g.label)} className="yj-ck-guard-ta" onSave={(value) => { setEditingGuardLine(null); mutations.updateKpi(g.lineIndex, { label: g.label, value, tone: "warn" }); }} onCancel={() => setEditingGuardLine(null)} />
                ) : editMode ? (
                  <button type="button" className="yj-ck-text-slot yj-ck-guard-btn nodrag nopan" onPointerDown={stop} onClick={(e) => { stop(e); setEditingGuardLine(g.lineIndex); }}>{g.label}：{g.value}</button>
                ) : (
                  <span>{g.label}：{g.value}</span>
                )}
              </div>
            ))}
          </div>
        )}

        {(records.length > 0 || editMode) && (
          <nav className="yj-ck-index" aria-label={uiText("项目记录目录")}>
            {records.map((r, idx) => {
              const isActive = activeRecord?.id === r.id;
              return (
                <button key={r.id} ref={(el) => { navBtnsRef.current[idx] = el; }} type="button" data-record-id={r.id} aria-pressed={isActive} className={`yj-ck-idx-row nodrag nopan ${isActive ? "is-active" : ""}`} onPointerDown={stop} onKeyDown={(e) => handleNavKey(e, idx)} onClick={(e) => { stop(e); onSelectRecord(r.id); }}>
                  <span className="yj-ck-idx-label">{r.label}</span>
                  {r.meta && <span className="yj-ck-idx-meta">{r.meta}</span>}
                </button>
              );
            })}
            {editMode && (addingTrack ? (
              <div className="yj-ck-add-inline-row">
                <SeamlessTextarea initialValue="" placeholder={uiText("输入推进项名称，回车添加")} ariaLabel={uiText("新增推进项名称")} className="yj-ck-track-name" onSave={(name) => { resetAll(); mutations.addTrack({ name }); }} onCancel={() => setAddingTrack(false)} />
              </div>
            ) : (
              <button type="button" className="yj-ck-quiet-add nodrag nopan" onPointerDown={stop} onClick={(e) => { stop(e); setTrackField(null); setAddingTrack(true); }}><Plus size={11.5} strokeWidth={2} /><span>{uiText("推进项")}</span></button>
            ))}
          </nav>
        )}
      </aside>

      {hasReader && (
        <section className="yj-ck-reader-plane" aria-label={uiText("记录详情")}>
          {activeRecord?.kind === "track" ? (
            <TrackReaderPane track={activeRecord.track} trackIdx={activeRecord.trackIdx} editable={editable} editMode={editMode} editingTrackField={trackField?.lineIndex === activeRecord.track.lineIndex ? trackField.field : null} editingStep={editingStep} addingStep={addingStep} editingQuote={editingQuote} onStartTrackField={(field) => setTrackField({ lineIndex: activeRecord.track.lineIndex, field })} onClearTrackField={() => setTrackField(null)} onSetEditingStep={setEditingStep} onSetAddingStep={setAddingStep} onSetEditingQuote={setEditingQuote} onResetAll={resetAll} mutations={mutations} />
          ) : activeRecord?.kind === "metrics" ? (
            <MetricsReaderPane parsed={parsed} normalKpis={normalKpis} editMode={editMode} editingPipe={editingPipe} editingKpi={editingKpi} addingKpi={addingKpi} kpiDrift={kpiDrift} onSetEditingPipe={setEditingPipe} onSetEditingKpi={setEditingKpi} onSetAddingKpi={setAddingKpi} mutations={mutations} />
          ) : activeRecord?.kind === "extra" ? (
            <div className="yj-ck-reader-content" data-cockpit-extra={activeRecord.section.heading}>
              <div className="yj-ck-reader-head">
                <h3 className="yj-ck-reader-title">{activeRecord.section.heading}</h3>
                {editMode ? (
                  <div className="yj-ck-block-mode nodrag nopan" role="group" aria-label={uiText("段落视图切换")}>
                    <button type="button" className={`yj-ck-bm-btn ${extraSourceMode === "preview" ? "is-active" : ""}`} aria-pressed={extraSourceMode === "preview"} onPointerDown={stop} onClick={(e) => { stop(e); setExtraSourceMode("preview"); }}>{uiText("预览")}</button>
                    <button type="button" className={`yj-ck-bm-btn ${extraSourceMode === "source" ? "is-active" : ""}`} aria-pressed={extraSourceMode === "source"} onPointerDown={stop} onClick={(e) => { stop(e); setExtraSourceMode("source"); }}>{uiText("改原文")}</button>
                  </div>
                ) : activeRecord.meta ? <span className="yj-ck-reader-meta">{activeRecord.meta}</span> : null}
              </div>
              {editMode && extraSourceMode === "source" ? (
                <>
                  <p className="yj-ck-reader-summary is-compact">{uiText("只编辑这一段自由 ## 内容，切回预览即可核对表格与排版（Ctrl+Enter 保存）。")}</p>
                  <ExtraSectionSourceEditor key={`${activeRecord.section.lineIndex}:${activeRecord.section.heading}`} initialBody={activeRecord.section.body} heading={activeRecord.section.heading} onSave={(body) => mutations.updateExtraSection(activeRecord.section.lineIndex, activeRecord.section.heading, body)} onCancel={() => setExtraSourceMode("preview")} />
                </>
              ) : (
                <ExtraSectionReader body={activeRecord.section.body} />
              )}
            </div>
          ) : (
            <div className="yj-ck-reader-content"><p className="yj-ck-empty-detail">{uiText("点击左侧「推进项」或新增自由二级标题段落，即可在此展开阅读。")}</p></div>
          )}
        </section>
      )}
    </div>
  );
}
