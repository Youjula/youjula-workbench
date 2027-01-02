import { getUiLanguage } from "../shared/index.ts";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { WorkspaceContext } from "../core/index.ts";
import { ObsidianWorkbench } from "../modules/canvas/index.ts";
import type { TimelineService } from "../modules/timeline/index.ts";
import {
  DEFAULT_SETTINGS,
  activateHostRuntime,
  computeSurfaceThemeStyle,
  emitHostExternalSourceSync,
  emitHostResize,
  hostViewportHeight,
  onHostWindowChange,
  hostViewportWidth,
  registerHostRuntime,
  type ExternalSourceSyncEvent,
  type HostLiveBridge,
  type YoujulaWorkbenchSettings,
} from "../shared/index.ts";
import {
  AiProviderService,
  DiscussionStore,
  ObsidianConsoleProvider,
  type InlineAiRequest,
  type StageRequest,
} from "../modules/console/index.ts";
import type { VaultStore } from "../modules/vault/index.ts";
import { ObsidianWorkspace } from "./obsidian-workspace.ts";
import { SelectionActionBar } from "./SelectionActionBar.tsx";

export function createRefBackedLiveBridge(
  getLiveBridge: () => HostLiveBridge | undefined,
  store: Pick<
    VaultStore,
    "getSourceNotePath" | "getAttachmentRelPath" | "getSourceIdByPath"
  >,
): Required<HostLiveBridge> {
  return {
    readVaultText: (p) =>
      getLiveBridge()?.readVaultText(p) ?? Promise.resolve(null),
    readVaultBinary: (p) => {
      const lb = getLiveBridge();
      return lb?.readVaultBinary
        ? lb.readVaultBinary(p)
        : Promise.resolve(null);
    },
    statVaultFile: (p) =>
      getLiveBridge()?.statVaultFile(p) ?? Promise.resolve(null),
    writeVaultText: (p, c, opts) =>
      getLiveBridge()?.writeVaultText(p, c, opts) ?? Promise.resolve(),
    openVaultFile: (p) =>
      getLiveBridge()?.openVaultFile(p) ?? Promise.resolve(),
    openLinkText: (linktext, sp) => {
      const lb = getLiveBridge();
      return lb?.openLinkText
        ? lb.openLinkText(linktext, sp)
        : (lb?.openVaultFile(linktext) ?? Promise.resolve());
    },
    listVaultFiles: (exts, scope) =>
      getLiveBridge()?.listVaultFiles(exts, scope) ?? Promise.resolve([]),
    getVaultBasePath: () => getLiveBridge()?.getVaultBasePath() ?? null,
    getAgentOutputDir: () =>
      getLiveBridge()?.getAgentOutputDir?.() ?? "Youjula Workbench/Agent产出",
    getSourceNotePath: (sid) =>
      getLiveBridge()?.getSourceNotePath(sid) ?? store.getSourceNotePath(sid),
    getAttachmentRelPath: (aid) => {
      const lb = getLiveBridge();
      return lb?.getAttachmentRelPath
        ? lb.getAttachmentRelPath(aid)
        : store.getAttachmentRelPath(aid);
    },
    extractPdfContent: (bytes, opts) => {
      const lb = getLiveBridge();
      return lb?.extractPdfContent
        ? lb.extractPdfContent(bytes, opts)
        : Promise.resolve(null);
    },
    getTrackedSourceIdByPath: (p) => {
      const lb = getLiveBridge();
      return lb?.getTrackedSourceIdByPath
        ? lb.getTrackedSourceIdByPath(p)
        : store.getSourceIdByPath(p);
    },
    warmLiveFiles: (paths) => {
      getLiveBridge()?.warmLiveFiles?.(paths);
    },
    hasVaultDragPayload: (dt, strict) => {
      const lb = getLiveBridge();
      return lb?.hasVaultDragPayload
        ? lb.hasVaultDragPayload(dt, strict)
        : false;
    },
    resolveDroppedVaultFiles: (dt) => {
      const lb = getLiveBridge();
      return lb?.resolveDroppedVaultFiles
        ? lb.resolveDroppedVaultFiles(dt)
        : Promise.resolve([]);
    },
    renderMarkdown: (md, containerEl, sp) => {
      const lb = getLiveBridge();
      return lb
        ? lb.renderMarkdown(md, containerEl, sp)
        : Promise.resolve(() => {});
    },
  };
}

export function ObsidianWorkbenchApp({
  store,
  onReady,
  onOpenSourceNote,
  settings = DEFAULT_SETTINGS,
  onUpdateSettings = async () => {},
  aiService,
  discussionStore,
  consoleOpenSignal = 0,
  timelineService,
  onOpenTimeline,
  onRegisterEscapeHandler,
  liveBridge,
}: {
  store: VaultStore;
  onReady: (w: ObsidianWorkspace) => void;
  onOpenSourceNote: (sourceId: string) => Promise<void>;
  settings?: YoujulaWorkbenchSettings;
  onUpdateSettings?: (next: YoujulaWorkbenchSettings) => Promise<void>;
  aiService?: AiProviderService;
  discussionStore?: DiscussionStore;
  consoleOpenSignal?: number;
  timelineService?: TimelineService;
  onOpenTimeline?: () => Promise<void>;
  onRegisterEscapeHandler?: (fn: (() => boolean) | null) => void;
  liveBridge?: HostLiveBridge;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;
  const onOpenNoteRef = useRef(onOpenSourceNote);
  onOpenNoteRef.current = onOpenSourceNote;
  const liveBridgeRef = useRef(liveBridge);
  liveBridgeRef.current = liveBridge;
  const onUpdateSettingsRef = useRef(onUpdateSettings);
  onUpdateSettingsRef.current = onUpdateSettings;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const [workspace] = useState(() => new ObsidianWorkspace(store));
  const [fallbackAi] = useState(() => new AiProviderService());
  const [fallbackDiscussion] = useState(
    () =>
      new DiscussionStore({
        exists: async () => false,
        mkdir: async () => {},
        readText: async () => "",
        writeText: async () => {},
        readBinary: async () => new Uint8Array(),
        writeBinary: async () => {},
        remove: async () => {},
      }),
  );
  const [stageRequest, setStageRequest] = useState<StageRequest>({
    nonce: 0,
    placementIds: [],
    openChat: false,
  });
  const [inlineAiRequest, setInlineAiRequest] = useState<InlineAiRequest>({
    nonce: 0,
    placementIds: [],
  });
  const [isDark, setIsDark] = useState(() =>
    workspace.getHostRoot()?.ownerDocument.body.classList.contains("theme-dark") ?? false,
  );

  const expandedSignalRef = useRef(0);
  useEffect(() => {
    if (consoleOpenSignal <= expandedSignalRef.current) return;
    const tryExpand = () => {
      if (
        consoleOpenSignal > expandedSignalRef.current &&
        workspace.active &&
        workspace.writable
      ) {
        expandedSignalRef.current = consoleOpenSignal;
        const p = workspace.panel;
        if (p.collapsed) {
          const vw = Math.max(420, hostViewportWidth(rootRef.current));
          const vh = Math.max(560, hostViewportHeight(rootRef.current));
          const mode =
            workspace.view.revision === 0
              ? settings.ai.defaultDock
              : p.mode;
          void workspace.setPanel({
            ...p,
            mode,
            w: Math.min(Math.max(418, p.w), vw),
            h: Math.min(Math.max(660, p.h), vh - 40),
            collapsed: false,
          });
        }
        return true;
      }
      return false;
    };
    if (tryExpand()) return;
    const unsub = workspace.subscribe(() => {
      if (tryExpand()) unsub();
    });
    return unsub;
  }, [consoleOpenSignal, settings.ai.defaultDock, workspace]);

  const handleStageToConsole = useCallback(
    (placementIds: string[]) => {
      if (workspace.panel.collapsed && workspace.active && workspace.writable) {
        const p = workspace.panel;
        const vw = Math.max(420, hostViewportWidth(rootRef.current));
        const vh = Math.max(560, hostViewportHeight(rootRef.current));
        const mode =
          workspace.view.revision === 0
            ? settingsRef.current.ai.defaultDock
            : p.mode;
        void workspace.setPanel({
          ...p,
          mode,
          w: Math.min(Math.max(418, p.w), vw),
          h: Math.min(Math.max(640, p.h), vh - 40),
          collapsed: false,
        });
      }
      setStageRequest((prev) => ({
        nonce: prev.nonce + 1,
        placementIds,
        openChat: true,
      }));
    },
    [workspace],
  );

  const handleConsumeStageRequest = useCallback((nonce: number) => {
    setStageRequest((prev) =>
      prev.nonce <= nonce && prev.placementIds.length > 0
        ? { nonce: prev.nonce, placementIds: [], openChat: false }
        : prev,
    );
  }, []);

  const handleRequestInlineAi = useCallback((placementIds: string[]) => {
    if (placementIds.length === 0) return;
    setInlineAiRequest((prev) => ({
      nonce: prev.nonce + 1,
      placementIds,
    }));
  }, []);

  const handleConsumeInlineAiRequest = useCallback((nonce: number) => {
    setInlineAiRequest((prev) =>
      prev.nonce <= nonce && prev.placementIds.length > 0
        ? { nonce: prev.nonce, placementIds: [] }
        : prev,
    );
  }, []);

  const handleUpdateSettings = useCallback(
    (next: YoujulaWorkbenchSettings) => onUpdateSettingsRef.current(next),
    [],
  );

  const handleOpenSourceNote = useCallback(
    (id: string) => onOpenNoteRef.current(id),
    [],
  );

  const cancelPulse = useRef<(() => void) | null>(null);
  useEffect(() => () => cancelPulse.current?.(), []);

  const handlePulsePlacement = useCallback(
    (placementId: string) => {
      cancelPulse.current?.();
      cancelPulse.current = null;
      workspace.selected = [placementId];
      workspace.selectedRelations = [];
      workspace.notify();
      const applyPulse = (attempt = 0) => {
        const root = rootRef.current;
        const owner = root?.ownerDocument.defaultView;
        if (!root || !owner) return;
        const node = root.querySelector<HTMLElement>(
          `[data-testid="rf__node-${CSS.escape(placementId)}"]`,
        );
        if (node) {
          node.classList.remove("yj-node-pulse");
          void node.offsetWidth;
          node.classList.add("yj-node-pulse");
          const timer = owner.setTimeout(() => {
            cancelPulse.current = null;
            node.classList.remove("yj-node-pulse");
          }, 1200);
          cancelPulse.current = () => {
            owner.clearTimeout(timer);
            node.classList.remove("yj-node-pulse");
          };
        } else if (attempt < 3) {
          const frame = owner.requestAnimationFrame(() => applyPulse(attempt + 1));
          cancelPulse.current = () => owner.cancelAnimationFrame(frame);
        }
      };
      applyPulse();
    },
    [workspace],
  );

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const syncTheme = () => setIsDark(root.ownerDocument.body.classList.contains("theme-dark"));
    const obs = new MutationObserver(syncTheme);
    const observeTheme = () => {
      obs.disconnect();
      obs.observe(root.ownerDocument.body, { attributes: true, attributeFilter: ["class"] });
      syncTheme();
    };
    observeTheme();
    const unsubscribeMigration = onHostWindowChange(root, observeTheme);
    return () => {
      unsubscribeMigration?.();
      obs.disconnect();
    };
  }, []);

  useLayoutEffect(() => {
    const el = rootRef.current;
    const unregister = el
      ? registerHostRuntime(
          el,
          (input, init) => store.handleFetch(input, init),
          (sourceId) => onOpenNoteRef.current(sourceId),
          createRefBackedLiveBridge(() => liveBridgeRef.current, store),
        )
      : () => {};
    let active = true;
    let pendingExternalRefresh = false;
    const pendingSyncEvents = new Map<string, ExternalSourceSyncEvent>();
    const runRefreshAndEmitSyncs = () => {
      pendingExternalRefresh = false;
      const batch = [...pendingSyncEvents.values()];
      pendingSyncEvents.clear();
      void workspace.refresh().then(() => {
        if (!active || batch.length === 0) return;
        for (const ev of batch) {
          emitHostExternalSourceSync(ev);
        }
      });
    };
    const flushExternalRefresh = () => {
      if (
        !pendingExternalRefresh ||
        workspace.busy ||
        workspace.pending ||
        workspace.hasDirty()
      ) {
        return;
      }
      runRefreshAndEmitSyncs();
    };
    const unsubWorkspace = workspace.subscribe(flushExternalRefresh);
    const unsubMutation = store.subscribeMutation((info) => {
      if (info.actionType === "view.set" || workspace.ownsMutation(info)) return;
      if (info.actionType === "source.external-sync" && info.sourceId) {
        workspace.invalidateHistoryForSources([info.sourceId]);
        if (typeof info.prevText === "string") {
          const prev = pendingSyncEvents.get(info.sourceId);
          pendingSyncEvents.set(info.sourceId, {
            sourceId: info.sourceId,
            prevText: prev ? prev.prevText : info.prevText,
            revision: info.revision,
          });
        }
      }
      if (!workspace.busy && !workspace.pending && !workspace.hasDirty()) {
        runRefreshAndEmitSyncs();
      } else {
        pendingExternalRefresh = true;
      }
    });
    workspace.setHostRootGetter(() => rootRef.current);
    onReadyRef.current(workspace);
    void workspace.init();

    let observer: ResizeObserver | undefined;
    if (el) {
      let lastW = el.clientWidth;
      let lastH = el.clientHeight;
      observer = new ResizeObserver(() => {
        if (el.clientWidth !== lastW || el.clientHeight !== lastH) {
          lastW = el.clientWidth;
          lastH = el.clientHeight;
          emitHostResize();
        }
      });
      observer.observe(el);
    }

    return () => {
      active = false;
      pendingSyncEvents.clear();
      observer?.disconnect();
      unsubMutation();
      unsubWorkspace();
      workspace.close();
      workspace.setHostRootGetter(null);
      unregister();
    };
  }, [store, workspace]);

  const surfaceThemeStyle = useMemo(
    () => computeSurfaceThemeStyle(settings, isDark),
    [settings.accentHue, settings.signatureGradient, isDark],
  );

  const resolvedAiService = aiService ?? fallbackAi;
  const resolvedDiscussionStore = discussionStore ?? fallbackDiscussion;

  const consoleContextValue = useMemo(
    () => ({
      settings,
      onUpdateSettings: handleUpdateSettings,
      aiService: resolvedAiService,
      discussionStore: resolvedDiscussionStore,
      onOpenSourceNote: handleOpenSourceNote,
      stageRequest,
      onStageToConsole: handleStageToConsole,
      onConsumeStageRequest: handleConsumeStageRequest,
      inlineAiRequest,
      onRequestInlineAi: handleRequestInlineAi,
      onConsumeInlineAiRequest: handleConsumeInlineAiRequest,
      pulsedPlacementId: null,
      onPulsePlacement: handlePulsePlacement,
    }),
    [
      settings,
      handleUpdateSettings,
      resolvedAiService,
      resolvedDiscussionStore,
      handleOpenSourceNote,
      stageRequest,
      handleStageToConsole,
      handleConsumeStageRequest,
      inlineAiRequest,
      handleRequestInlineAi,
      handleConsumeInlineAiRequest,
      handlePulsePlacement,
    ],
  );

  return (
    <div
      lang={getUiLanguage() === "en" ? "en" : "zh-CN"}
      ref={rootRef}
      className="youjula-workbench-root youjula-surface"
      data-gradient={settings.signatureGradient ? "on" : "off"}
      style={surfaceThemeStyle}
      onPointerDownCapture={() => activateHostRuntime(rootRef.current)}
      onFocusCapture={() => activateHostRuntime(rootRef.current)}
    >
      <ObsidianConsoleProvider value={consoleContextValue}>
        <WorkspaceContext.Provider value={workspace}>
          <ObsidianWorkbench
            timelineService={timelineService}
            onOpenTimeline={onOpenTimeline}
            onRegisterEscapeHandler={onRegisterEscapeHandler}
          />
          <SelectionActionBar
            onStageToConsole={handleStageToConsole}
            onRequestInlineAi={handleRequestInlineAi}
          />
        </WorkspaceContext.Provider>
      </ObsidianConsoleProvider>
    </div>
  );
}
