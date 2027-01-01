import { viewFrame } from "../application/viewWindow";
// yj-patch: uiLanguage:CockpitCard
import { uiText } from "../../../shared/index.ts";
// yj-patch: features/CockpitCard.tsx:cockpitZone
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useUpdateNodeInternals } from "@xyflow/react";
import { hostOpenVaultFile, hostWriteVaultText } from "../../../shared/index.ts";
import {
  addCockpitAction,
  addCockpitKpi,
  addCockpitStep,
  addCockpitTrack,
  deleteCockpitAction,
  deleteCockpitKpi,
  deleteCockpitStep,
  deleteCockpitTrack,
  updateCockpitAction,
  updateCockpitKpi,
  updateCockpitPipeline,
  updateCockpitStep,
  updateCockpitTrack,
  upsertCockpitTrackQuote,
} from "../../shared/domain/cockpitEditor";
import {
  stripCockpitPlaceholders,
} from "../../shared/domain/cockpitDigest";
import {
  parseCockpitMarkdown,
  toggleCockpitActionLine,
  toggleCockpitStepLine,
  updateCockpitExtraSection,
} from "../../shared/domain/cockpitMarkdown";
import type { Card } from "../../shared/domain/model";
import type { Workspace } from "../application/workspace";
import { CockpitBody, type CockpitMutations } from "./CockpitBody";
import { CockpitHeader, useCockpitInboxUnread } from "./CockpitHeader";
import { LiveFrameBody } from "./LiveFrameBody";
import { useNodeMode } from "./nodes/NodeShell";
import type { useLiveFrameInlineEdit } from "./useLiveFrameInlineEdit";
import type { useLiveFrameSync } from "./useLiveFrameSync";

export function CockpitCard({
  w,
  card,
  filePath,
  expanded,
  editable,
  autoHeight,
  isPlaceholderWaiting,
  sync,
  inlineEdit: _inlineEdit,
  copied,
  onCopyForAgent,
  onExpand,
  onSwitchToDocument,
  onFail,
}: {
  w: Workspace;
  card: Card;
  filePath: string;
  expanded: boolean;
  editable: boolean;
  autoHeight: boolean;
  isPlaceholderWaiting: boolean;
  sync: ReturnType<typeof useLiveFrameSync>;
  inlineEdit: ReturnType<typeof useLiveFrameInlineEdit>;
  copied: boolean;
  onCopyForAgent: () => Promise<void>;
  onExpand: (id: string, trigger: HTMLElement) => void;
  onSwitchToDocument: () => void;
  onFail: (err: unknown) => void;
}) {
  const updateNodeInternals = useUpdateNodeInternals();
  const { setMode } = useNodeMode();
  const [editMode, setEditMode] = useState(false);
  const [selectedRecordId, setSelectedRecordId] = useState("track:0");
  const [optimisticContent, setOptimisticContent] = useState<string | null>(null);
  const [writingCount, setWritingCount] = useState(0);
  const syncContentRef = useRef<string | null>(sync.content);
  syncContentRef.current = sync.content;
  const localContentRef = useRef<string | null>(sync.content);
  const inFlightWritesRef = useRef(0);
  const writeEpochRef = useRef(0);
  const writeChainRef = useRef<Promise<void>>(Promise.resolve());
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      writeEpochRef.current += 1;
    };
  }, []);

  useEffect(() => {
    if (inFlightWritesRef.current === 0) {
      localContentRef.current = sync.content;
      setOptimisticContent(null);
    }
  }, [sync.content]);

  useEffect(() => {
    writeEpochRef.current += 1;
    inFlightWritesRef.current = 0;
    setWritingCount(0);
    localContentRef.current = syncContentRef.current;
    setOptimisticContent(null);
    setSelectedRecordId("track:0");
    setEditMode(false);
  }, [card.id, filePath]);

  const effectiveContent = optimisticContent ?? sync.content;
  const parsed = useMemo(() => parseCockpitMarkdown(effectiveContent ?? ""), [effectiveContent]);
  const showFallbackBody =
    sync.missing || sync.tooLargeBytes !== null || effectiveContent === null;

  useEffect(() => {
    if (!editable || showFallbackBody) {
      setEditMode(false);
    }
  }, [editable, showFallbackBody]);

  useEffect(() => {
    if (!expanded) {
      setMode(editMode ? "edit-body" : "view");
    }
    return () => {
      if (!expanded) setMode("view");
    };
  }, [editMode, expanded, setMode]);

  const stepTotal = useMemo(
    () => parsed.tracks.reduce((sum, t) => sum + t.steps.length, 0),
    [parsed.tracks],
  );
  const inboxUnread = useCockpitInboxUnread(sync.rootElRef);
  const stageText = useMemo(() => {
    const activePipe = parsed.pipe.find((p) => p.active)?.text;
    const stageKpi = parsed.kpis.find((k) => !k.warn && /阶段/.test(k.label))?.value;
    return stageKpi || activePipe || (parsed.tracks[0]?.note ? parsed.tracks[0].note.slice(0, 28) : uiText("进行中"));
  }, [parsed.kpis, parsed.pipe, parsed.tracks]);
  const openActionCount = useMemo(() => parsed.actions.filter((a) => !a.done).length, [parsed.actions]);
  useEffect(() => {
    if (expanded || !autoHeight) return;
    return viewFrame(sync.rootElRef.current, () => updateNodeInternals(card.id));
  }, [
    expanded,
    autoHeight,
    card.id,
    editMode,
    selectedRecordId,
    parsed.actions.length,
    parsed.tracks.length,
    parsed.pipe.length,
    parsed.kpis.length,
    parsed.extraSections?.length ?? 0,
    stepTotal,
    sync.unacknowledged,
    sync.rootElRef,
    updateNodeInternals,
  ]);

  const enqueueCockpitMutation = useCallback(
    (mutator: (current: string) => string | null): boolean => {
      if (!editable || !filePath) return false;
      const base = localContentRef.current;
      if (base === null) return false;
      const next = mutator(base);
      if (next === null || next === base) return false;

      const targetPath = filePath;
      const anchorEl = sync.rootElRef.current;
      const expectedBefore = base;
      const snapshotToWrite = next;
      const epoch = writeEpochRef.current;

      localContentRef.current = snapshotToWrite;
      setOptimisticContent(snapshotToWrite);
      inFlightWritesRef.current += 1;
      setWritingCount(inFlightWritesRef.current);

      writeChainRef.current = writeChainRef.current
        .then(async () => {
          if (epoch !== writeEpochRef.current) return;
          await hostWriteVaultText(targetPath, snapshotToWrite, anchorEl, {
            expectedContent: expectedBefore,
          });
        })
        .catch((err) => {
          if (epoch !== writeEpochRef.current) return;
          writeEpochRef.current += 1;
          inFlightWritesRef.current = 0;
          if (mountedRef.current) {
            setWritingCount(0);
            localContentRef.current = syncContentRef.current;
            setOptimisticContent(null);
          }
          onFail(err);
        })
        .finally(() => {
          if (epoch !== writeEpochRef.current) return;
          inFlightWritesRef.current = Math.max(0, inFlightWritesRef.current - 1);
          if (!mountedRef.current) return;
          setWritingCount(inFlightWritesRef.current);
          if (inFlightWritesRef.current === 0) {
            const latest = syncContentRef.current;
            if (latest === snapshotToWrite || latest !== expectedBefore) {
              localContentRef.current = latest;
              setOptimisticContent(null);
            }
          }
        });
      return true;
    },
    [editable, filePath, sync.rootElRef, onFail],
  );

  const openRawFile = useCallback(() => {
    if (!filePath) return;
    void hostOpenVaultFile(filePath, sync.rootElRef.current);
  }, [filePath, sync.rootElRef]);

  const parsedTracksLenRef = useRef(parsed.tracks.length);
  parsedTracksLenRef.current = parsed.tracks.length;

  const mutations = useMemo<CockpitMutations>(
    () => ({
      toggleAction: (lineIndex) =>
        enqueueCockpitMutation((cur) => toggleCockpitActionLine(cur, lineIndex)),
      updateAction: (lineIndex, patch) =>
        enqueueCockpitMutation((cur) => updateCockpitAction(cur, lineIndex, patch)),
      addAction: (input) => enqueueCockpitMutation((cur) => addCockpitAction(cur, input)),
      deleteAction: (lineIndex) =>
        enqueueCockpitMutation((cur) => deleteCockpitAction(cur, lineIndex)),
      updateTrack: (lineIndex, patch) =>
        enqueueCockpitMutation((cur) => updateCockpitTrack(cur, lineIndex, patch)),
      addTrack: (input) => {
        const nextIdx = parsedTracksLenRef.current;
        if (enqueueCockpitMutation((cur) => addCockpitTrack(cur, input))) {
          setSelectedRecordId(`track:${nextIdx}`);
        }
      },
      deleteTrack: (lineIndex, trackOrdinal) => {
        if (enqueueCockpitMutation((cur) => deleteCockpitTrack(cur, lineIndex))) {
          setSelectedRecordId((prev) => {
            if (!prev.startsWith("track:")) return prev;
            const idx = Number(prev.slice(6));
            if (idx === trackOrdinal) return "track:0";
            if (idx > trackOrdinal) return `track:${idx - 1}`;
            return prev;
          });
        }
      },
      toggleStep: (lineIndex) =>
        enqueueCockpitMutation((cur) => toggleCockpitStepLine(cur, lineIndex)),
      updateStep: (stepLineIndex, patch) =>
        enqueueCockpitMutation((cur) => updateCockpitStep(cur, stepLineIndex, patch)),
      addStep: (trackLineIndex, input) =>
        enqueueCockpitMutation((cur) => addCockpitStep(cur, trackLineIndex, input)),
      deleteStep: (stepLineIndex) =>
        enqueueCockpitMutation((cur) => deleteCockpitStep(cur, stepLineIndex)),
      upsertQuote: (trackLineIndex, quoteText) =>
        enqueueCockpitMutation((cur) => upsertCockpitTrackQuote(cur, trackLineIndex, quoteText)),
      updatePipeline: (pipelineLine) =>
        enqueueCockpitMutation((cur) => updateCockpitPipeline(cur, pipelineLine)),
      updateKpi: (lineIndex, patch) =>
        enqueueCockpitMutation((cur) => updateCockpitKpi(cur, lineIndex, patch)),
      addKpi: (input) => enqueueCockpitMutation((cur) => addCockpitKpi(cur, input)),
      deleteKpi: (lineIndex) =>
        enqueueCockpitMutation((cur) => deleteCockpitKpi(cur, lineIndex)),
      cleanPlaceholders: () =>
        enqueueCockpitMutation((cur) => {
          const r = stripCockpitPlaceholders(cur);
          return r.removedCount > 0 ? r.nextMd : null;
        }),
      updateExtraSection: (lineIndex, heading, nextBody) =>
        enqueueCockpitMutation((cur) => updateCockpitExtraSection(cur, lineIndex, heading, nextBody)),
    }),
    [enqueueCockpitMutation],
  );

  const titleText = parsed.title || card.title || uiText("项目控台区");
  const canOpenRaw = Boolean(filePath && !isPlaceholderWaiting);
  const openDigest = useCallback(() => {
    const el = sync.rootElRef.current;
    if (!el || !filePath || effectiveContent === null) return;
    el.dispatchEvent(new CustomEvent("yj:open-cockpit-digest", {
      bubbles: true,
      detail: { cardId: card.id, filePath, title: titleText, currentMd: effectiveContent },
    }));
  }, [card.id, effectiveContent, filePath, sync.rootElRef, titleText]);

  const headerNode = (
    <CockpitHeader
      w={w}
      card={card}
      titleText={titleText}
      stageText={stageText}
      inboxUnread={inboxUnread}
      hasTracks={parsed.tracks.length > 0}
      milestonesActive={selectedRecordId === "track:0"}
      expanded={expanded}
      editable={editable}
      editMode={editMode}
      showFallbackBody={showFallbackBody}
      writingCount={writingCount}
      copied={copied}
      canOpenRaw={canOpenRaw}
      sync={sync}
      onCopyForAgent={onCopyForAgent}
      onExpand={onExpand}
      onOpenDigest={openDigest}
      onSwitchToDocument={onSwitchToDocument}
      onToggleEditMode={() => setEditMode((v) => !v)}
      onOpenRawFile={openRawFile}
      onSelectMilestones={() => setSelectedRecordId("track:0")}
    />
  );

  return (
    <div
      ref={sync.rootElRef}
      data-cockpit="true"
      data-cockpit-auto={autoHeight && !expanded ? "true" : "false"}
      data-cockpit-edit={editMode ? "true" : "false"}
      className={`yj-live-card yj-cockpit-zone ${expanded ? "is-expanded" : ""} ${
        autoHeight && !expanded ? "is-auto-height" : ""
      } ${editMode ? "is-editing" : ""} ${sync.syncPulse ? "is-sync-pulse" : ""} ${
        sync.unacknowledged ? "has-unack" : ""
      }`}
    >
      {headerNode}
      <div className="yj-ck-digest-slot nodrag nopan" data-cockpit-digest-slot={card.id} />

      {showFallbackBody ? (
        <div className="yj-ck-anchor-plane yj-ck-fallback-plane">
          <LiveFrameBody
            format="md"
            filePath={filePath}
            title={titleText}
            missing={sync.missing}
            isPlaceholderWaiting={isPlaceholderWaiting}
            tooLargeBytes={sync.tooLargeBytes}
            content={effectiveContent}
            svgBlobUrl={null}
            svgError={false}
            htmlInteractive={false}
            canInlineEdit={false}
            editingSource={false}
            draftSource=""
            savingSource={false}
            mdHostRef={sync.mdHostRef}
            rootElRef={sync.rootElRef}
            onRetry={sync.triggerReload}
            onSvgError={() => {}}
            onCopyForAgent={() => void onCopyForAgent()}
          />
        </div>
      ) : (
        <CockpitBody
          rawContent={effectiveContent ?? ""}
          lastModifiedMs={sync.fileMtimeMs}
          parsed={parsed}
          openActionCount={openActionCount}
          editable={editable}
          editMode={editMode}
          canOpenRaw={canOpenRaw}
          selectedRecordId={selectedRecordId}
          onSelectRecord={setSelectedRecordId}
          onToggleEditMode={() => setEditMode((v) => !v)}
          onSwitchToDocument={onSwitchToDocument}
          onOpenRawFile={openRawFile}
          mutations={mutations}
        />
      )}
    </div>
  );
}
