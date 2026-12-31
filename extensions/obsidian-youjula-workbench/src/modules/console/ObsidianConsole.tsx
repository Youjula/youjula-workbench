import { memo, useSyncExternalStore, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { consoleTabs, isViewportHost, useWorkspace, type Panel } from "../../core/index.ts";
import { tr, getUiLanguage, subscribeUiLanguage, type AiConsoleSettings } from "../../shared/index.ts";
import { useObsidianConsole } from "./console-context.tsx";
import {
  formatModelsStatus,
  providerDisplayName,
  safeHostLabel,
  type AiProbeResult,
} from "./ai-provider.ts";
import {
  probeGeminiDecisions,
  type GeminiDecisionsProbeResult,
} from "./gemini-decisions.ts";
import { ObsidianAssetsTab, ObsidianProjectsTab } from "./ConsoleC4Tabs.tsx";
import { clampPanel } from "./console-panel-utils.ts";
import { ConsoleHeader } from "./ConsoleHeader.tsx";
import { ConsoleWhisperFooter } from "./ConsoleWhisperFooter.tsx";
import { ConsoleChatTab } from "./ConsoleChatTab.tsx";
import { ConsoleSettingsTab } from "./ConsoleSettingsTab.tsx";
import { ConsoleResizeHandles } from "./ConsoleResizeHandles.tsx";
import { useConsoleDiscussion } from "./useConsoleDiscussion.ts";

export const ObsidianConsole = memo(function ObsidianConsole({
  dragPassThrough = false,
  isFocused = true,
  onFocusOverlay,
}: {
  dragPassThrough?: boolean;
  isFocused?: boolean;
  onFocusOverlay?: () => void;
}) {
  useSyncExternalStore(subscribeUiLanguage, getUiLanguage, getUiLanguage);
  const w = useWorkspace();
  const [hasOpened, setHasOpened] = useState(() => !w.panel.collapsed);

  useEffect(() => {
    if (!w.panel.collapsed && !hasOpened) {
      setHasOpened(true);
    }
  }, [w.panel.collapsed, hasOpened]);

  if (!hasOpened && w.panel.collapsed) return null;
  return (
    <ObsidianConsoleBody
      collapsed={w.panel.collapsed}
      dragPassThrough={dragPassThrough}
      isFocused={isFocused}
      onFocusOverlay={onFocusOverlay}
    />
  );
});

function ObsidianConsoleBody({
  collapsed,
  dragPassThrough,
  isFocused,
  onFocusOverlay,
}: {
  collapsed: boolean;
  dragPassThrough: boolean;
  isFocused: boolean;
  onFocusOverlay?: () => void;
}) {
  const w = useWorkspace();
  const {
    settings,
    onUpdateSettings,
    aiService,
    discussionStore,
    stageRequest,
    onConsumeStageRequest,
    onPulsePlacement,
  } = useObsidianConsole();

  const panelRef = useRef<HTMLElement>(null);
  const panelAnchor =
    panelRef.current ?? (isViewportHost(w) ? w.getHostRoot?.() ?? null : null);
  const p = clampPanel(w.panel, panelAnchor);
  const [canvasTab, setCanvasTab] = useState("chat");
  const [homeTab, setHomeTab] = useState("projects");
  const rawTab = w.screen === "home" ? homeTab : canvasTab;
  const tab = consoleTabs.some((t) => t.id === rawTab) ? rawTab : "chat";
  const setTab = w.screen === "home" ? setHomeTab : setCanvasTab;

  const [ghostJustEnabled, setGhostJustEnabled] = useState(false);
  useEffect(() => {
    if (!p.ghost) setGhostJustEnabled(false);
  }, [p.ghost]);

  const [showSecret, setShowSecret] = useState(false);
  const [probing, setProbing] = useState(false);
  const [probeResult, setProbeResult] = useState<AiProbeResult | null>(null);
  const [availableModels, setAvailableModels] = useState<string[]>([]);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelsStatus, setModelsStatus] = useState("");
  const [fastProbing, setFastProbing] = useState(false);
  const [fastProbe, setFastProbe] = useState<GeminiDecisionsProbeResult | null>(null);
  const probeReqIdRef = useRef(0);
  const fetchReqIdRef = useRef(0);
  const fastProbeReqIdRef = useRef(0);

  const openChatTab = useCallback(() => setCanvasTab("chat"), []);
  const openSystemTab = useCallback(() => setTab("system"), [setTab]);

  const discussion = useConsoleDiscussion({
    aiSettings: settings.ai,
    aiService,
    discussionStore,
    stageRequest,
    panel: p,
    panelRef,
    panelCollapsed: w.panel.collapsed,
    onConsumeStageRequest,
    onOpenChatTab: openChatTab,
    onSetProbeResult: setProbeResult,
  });

  const { dismissUndoToast, setPopover } = discussion;

  const handleUndoExcerpt = useCallback(() => {
    dismissUndoToast();
    void w.undo(false);
  }, [dismissUndoToast, w]);

  const handleSelectTab = useCallback(
    (id: string) => {
      setTab(id);
      setPopover(null);
    },
    [setTab, setPopover],
  );

  const changePanel = (patch: Partial<Panel>) =>
    void w.setPanel(clampPanel({ ...p, ...patch }, panelRef.current ?? panelAnchor));

  const patchAiSettings = (patch: Partial<AiConsoleSettings>) => {
    void onUpdateSettings({
      ...settings,
      ai: { ...settings.ai, ...patch },
    });
  };

  const clearModels = useCallback(() => {
    fetchReqIdRef.current += 1;
    setModelsLoading(false);
    setAvailableModels([]);
    setModelsStatus("");
  }, []);

  const clearProbeResult = useCallback(() => {
    probeReqIdRef.current += 1;
    setProbing(false);
    setProbeResult(null);
  }, []);

  const clearFastProbe = useCallback(() => {
    fastProbeReqIdRef.current += 1;
    setFastProbing(false);
    setFastProbe(null);
  }, []);

  const handleFetchModels = useCallback(
    async (overrideSettings?: AiConsoleSettings) => {
      const reqId = ++fetchReqIdRef.current;
      setModelsLoading(true);
      try {
        const res = await aiService.fetchModels(overrideSettings ?? settings.ai);
        if (reqId !== fetchReqIdRef.current) return;
        setAvailableModels(res.models);
        setModelsStatus(res.detail);
      } finally {
        if (reqId === fetchReqIdRef.current) {
          setModelsLoading(false);
        }
      }
    },
    [aiService, settings.ai],
  );

  const handleRunProbe = async () => {
    const reqId = ++probeReqIdRef.current;
    const targetSettings = settings.ai;
    setProbing(true);
    try {
      const res = await aiService.testConnection(targetSettings);
      if (reqId !== probeReqIdRef.current) return;
      setProbeResult(res);
      if (res.ok && targetSettings.provider !== "hermes-cli" && res.models) {
        fetchReqIdRef.current += 1;
        setModelsLoading(false);
        setAvailableModels(res.models);
        setModelsStatus(formatModelsStatus(res.models));
      }
    } finally {
      if (reqId === probeReqIdRef.current) {
        setProbing(false);
      }
    }
  };

  const handleFastProbe = useCallback(async () => {
    const reqId = ++fastProbeReqIdRef.current;
    setFastProbing(true);
    setFastProbe(null);
    try {
      const res = await probeGeminiDecisions({
        apiKey: settings.ai.geminiApiKey,
        model: settings.ai.geminiDecisionModel,
        timeoutMs: Math.min(settings.ai.timeoutSec * 1000, 30_000),
        httpTransport: aiService.getHttpTransport(),
      });
      if (reqId !== fastProbeReqIdRef.current) return;
      setFastProbe(res);
    } finally {
      if (reqId === fastProbeReqIdRef.current) {
        setFastProbing(false);
      }
    }
  }, [aiService, settings.ai.geminiApiKey, settings.ai.geminiDecisionModel, settings.ai.timeoutSec]);

  const style: CSSProperties =
    p.mode === "float"
      ? {
          left: p.x,
          top: p.y,
          width: p.w,
          height: p.h,
          ...(collapsed ? { display: "none" } : null),
        }
      : {
          [p.mode]: 0,
          top: 0,
          width: p.w,
          height: "100%",
          ...(collapsed ? { display: "none" } : null),
        };

  const defaultEndpointLabel =
    settings.ai.provider === "hermes-gateway"
      ? safeHostLabel(settings.ai.hermesGatewayUrl, tr("未配置", "Not set"))
      : settings.ai.provider === "openai-compatible"
        ? safeHostLabel(settings.ai.openaiBaseUrl, tr("未配置", "Not set"))
        : tr("未检测", "Untested");

  const statusText = discussion.streaming
    ? (getUiLanguage() === "en" ? `${providerDisplayName(settings.ai.provider)} · Generating…` : `${providerDisplayName(settings.ai.provider)} · 正在生成...`)
    : probeResult
      ? probeResult.detail
      : `${providerDisplayName(settings.ai.provider)} · ${defaultEndpointLabel}`;
  const placedCardIdByTitle = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of w.cards) {
      if (c.frame || c.subBoardId) continue;
      const key = c.title.trim();
      if (key && !map.has(key)) map.set(key, c.id);
    }
    return map;
  }, [w.cards]);

  const statusIsOffline = probeResult ? !probeResult.ok : false;

  return (
    <section
      ref={panelRef}
      className={`console yj-cmd-console nodrag nowheel ${p.mode} ${p.ghost ? "ghost" : ""} ${p.ghost && ghostJustEnabled ? "ghost-just-on" : ""} ${isFocused ? "is-focused" : ""} ${p.mode === "float" && dragPassThrough ? "yj-drag-passthrough" : ""}`}
      style={style}
      aria-label={tr("控制台", "Console")}
      aria-hidden={collapsed || undefined}
      onPointerDownCapture={() => onFocusOverlay?.()}
      onPointerLeave={() => {
        if (ghostJustEnabled) setGhostJustEnabled(false);
      }}
    >
      <ConsoleHeader
        panel={p}
        panelRef={panelRef}
        tab={tab}
        onSelectTab={handleSelectTab}
        onChangePanel={changePanel}
        onCommitPanel={(next) => void w.setPanel(next)}
        onSetGhostJustEnabled={setGhostJustEnabled}
      />

      {tab === "chat" && (
        <ConsoleChatTab
          boardData={discussion.boardData}
          activeProvider={settings.ai.provider}
          streaming={discussion.streaming}
          streamingText={discussion.streamingText}
          reasoningActive={discussion.reasoningActive}
          chatError={discussion.chatError}
          undoToast={discussion.undoToast}
          onUndoExcerpt={handleUndoExcerpt}
          chatScrollRef={discussion.chatScrollRef}
          scopeSnapshot={discussion.scopeSnapshot}
          primarySelectionTitles={discussion.primarySelectionTitles}
          pendingImageCount={discussion.pendingImageCount}
          mentionableCards={discussion.mentionableCards}
          parsedSegmentsByMsg={discussion.parsedSegmentsByMsg}
          copiedMsgId={discussion.copiedMsgId}
          popover={discussion.popover}
          onSetPopover={discussion.setPopover}
          draftInput={discussion.draftInput}
          onChangeDraftInput={discussion.setDraftInput}
          maxContextChars={settings.ai.maxContextChars}
          writable={w.writable}
          exporting={discussion.exporting}
          hasActiveCockpit={discussion.hasActiveCockpit}
          placedCardIdByTitle={placedCardIdByTitle}
          statusIsOffline={statusIsOffline}
          statusText={statusText}
          onOpenSystem={openSystemTab}
          onPulsePlacement={onPulsePlacement}
          onClearSelection={discussion.handleClearCanvasSelection}
          onSend={discussion.handleSend}
          onCancelStream={discussion.handleCancelStream}
          onToggleSegment={discussion.handleToggleSegment}
          onCopyMessage={discussion.handleCopyMessage}
          onExportFullNote={discussion.handleExportFullNote}
          onExportSingleProposal={discussion.handleExportSingleProposal}
          onExportMergedNote={discussion.handleExportMergedNote}
          onExportSplitNotes={discussion.handleExportSplitNotes}
          onExportCitation={discussion.handleExportCitation}
          onSendToCockpitDigest={(msg) =>
            discussion.handleSendToCockpitDigest(msg, onPulsePlacement)
          }
          onCreateThread={discussion.handleCreateThread}
          onSwitchThread={discussion.handleSwitchThread}
          onRenameThread={discussion.handleRenameThread}
          onDeleteThread={discussion.handleDeleteThread}
        />
      )}

      {tab === "system" && (
        <ConsoleSettingsTab
          aiSettings={settings.ai}
          panelMode={p.mode}
          showSecret={showSecret}
          onToggleShowSecret={() => setShowSecret((v) => !v)}
          probing={probing}
          probeResult={probeResult}
          availableModels={availableModels}
          modelsLoading={modelsLoading}
          modelsStatus={modelsStatus}
          fastProbing={fastProbing}
          fastProbe={fastProbe}
          discussionsDir={discussionStore.getDirectoryPath()}
          statusIsOffline={statusIsOffline}
          statusText={statusText}
          onOpenSystem={openSystemTab}
          onRunProbe={handleRunProbe}
          onClearProbeResult={clearProbeResult}
          onFetchModels={handleFetchModels}
          onClearModels={clearModels}
          onRunFastProbe={handleFastProbe}
          onClearFastProbe={clearFastProbe}
          onPatchAiSettings={patchAiSettings}
          onChangePanelMode={(modeId) => {
            patchAiSettings({ defaultDock: modeId });
            changePanel({ mode: modeId });
          }}
        />
      )}

      {tab === "assets" && (
        <div className="yj-sys-scroll nowheel">
          <ObsidianAssetsTab
            onPulsePlacement={onPulsePlacement}
            hidden={w.panel.collapsed}
          />
          <ConsoleWhisperFooter
            bordered={true}
            statusIsOffline={statusIsOffline}
            statusText={statusText}
            onOpenSystem={openSystemTab}
          />
        </div>
      )}

      {tab === "projects" && (
        <div className="yj-sys-scroll nowheel">
          <ObsidianProjectsTab
            onPulsePlacement={onPulsePlacement}
            hidden={w.panel.collapsed}
          />
          <ConsoleWhisperFooter
            bordered={true}
            statusIsOffline={statusIsOffline}
            statusText={statusText}
            onOpenSystem={openSystemTab}
          />
        </div>
      )}

      <ConsoleResizeHandles
        panel={p}
        panelRef={panelRef}
        onCommitPanel={(next) => void w.setPanel(next)}
      />
    </section>
  );
}
