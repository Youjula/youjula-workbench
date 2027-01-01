import { getLocalStorage, uiText } from "../../shared/index.ts";
import { useCallback, useMemo, useRef, useState } from "react";
import {
  Canvas, Home, MAX_SUBBOARD_DEPTH, defaultVisibleLayers,
  defaultPreferences, getBoardDepth, loadPreferences, parseLiveFrameConfig,
  savePreferences, useWorkspace, type CanvasHandle, type CanvasPreferences, type ImportTarget,
} from "../../core/index.ts";
import { ObsidianConsole, useObsidianConsole } from "../console/index.ts";
import {
  DEFAULT_PINNED_PALETTE_TOOLS_6, VISIBLE_PALETTE_TOOL_IDS, hostOpenVaultFile,
  normalizePinnedPaletteTools, type PaletteToolId,
} from "../../shared/index.ts";
import { copyCardsForAgent } from "./agent-copy.ts";
import { UNSORTED_RAIL_WIDTH } from "./canvas-paste.ts";
import { CanvasFloatingOverlays } from "./CanvasFloatingOverlays.tsx";
import type { LiveFrameTargetPoint, PopoverKind } from "./canvas-types.ts";
import type { ViewOptionsState } from "./CanvasPopovers.tsx";
import { useUnsortedSync } from "./useUnsortedSync.ts";
import { useCanvasActions } from "./useCanvasActions.ts";
import { useCanvasDragDrop } from "./useCanvasDragDrop.ts";
import { useVaultFileDrop } from "./useVaultFileDrop.ts";
import { useCanvasTrash } from "./useCanvasTrash.ts";
import { useWorkbenchShell } from "./useWorkbenchShell.ts";
import { useFloatOverlayCoexistence } from "./canvas-overlay-helpers.ts";
import { CanvasTopIsland } from "./CanvasTopIsland.tsx";
import { CanvasUnsortedTray } from "./CanvasUnsortedTray.tsx";
import { CanvasPaletteDock } from "./CanvasPaletteDock.tsx";
import { ExamplePicker, showExamplePicker } from "./ExamplePicker.tsx";
import { CanvasEmptyHint } from "./CanvasEmptyHint.tsx";
import { CanvasTrashDrawer } from "./CanvasTrashDrawer.tsx";
import { CanvasNavDock } from "./CanvasNavDock.tsx";
import { CanvasDragGhost } from "./CanvasDragGhost.tsx";
import { CanvasRecoveryBanner } from "./CanvasRecoveryBanner.tsx";
import { CanvasInlineAiPopover } from "./CanvasInlineAiPopover.tsx";
import { CanvasSearchModal } from "./CanvasSearchModal.tsx";
import { CockpitDigestHost } from "./CockpitDigestModal.tsx";
import { useCanvasSearch } from "./useCanvasSearch.ts";
import { useCockpitInbox } from "./useCockpitInbox.ts";
import type { TimelineService } from "../timeline/index.ts";
export function ObsidianWorkbench({
  timelineService,
  onOpenTimeline,
  onRegisterEscapeHandler,
}: {
  timelineService?: TimelineService;
  onOpenTimeline?: () => Promise<void>;
  onRegisterEscapeHandler?: (fn: (() => boolean) | null) => void;
}) {
  const w = useWorkspace();
  const openExample = () => showExamplePicker(mainRef.current);
  const { settings, onUpdateSettings, onStageToConsole, onRequestInlineAi, onPulsePlacement } =
    useObsidianConsole();
  const handleQuoteCard = useCallback((cardId: string) => onStageToConsole([cardId]), [onStageToConsole]);
  const mainRef = useRef<HTMLElement>(null);
  const canvasRegionRef = useRef<HTMLDivElement>(null);
  const controlsRef = useRef<CanvasHandle>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const fileTargetRef = useRef<ImportTarget | undefined>(undefined);
  const externalDropCancelRef = useRef(false);
  const [minimap, setMinimap] = useState(false);
  const [openPopover, setOpenPopover] = useState<PopoverKind>(null);
  const [paletteHidden, setPaletteHidden] = useState(false);
  const [unsortedOpen, setUnsortedOpen] = useState(false);
  const [trashOpen, setTrashOpen] = useState(false);
  const [linkTarget, setLinkTarget] = useState<ImportTarget | null>(null);
  const [liveFrameTarget, setLiveFrameTarget] =
    useState<LiveFrameTargetPoint | null>(null);
  const [badgeBump, setBadgeBump] = useState(false);
  const latestSettingsRef = useRef(settings);
  latestSettingsRef.current = settings;
  const pinnedTools = useMemo(
    () =>
      normalizePinnedPaletteTools(
        settings.pinnedPaletteTools,
        settings.pinnedPaletteCustomized,
        VISIBLE_PALETTE_TOOL_IDS,
        DEFAULT_PINNED_PALETTE_TOOLS_6,
      ),
    [settings.pinnedPaletteTools, settings.pinnedPaletteCustomized],
  );

  const handleUpdatePinnedTools = useCallback(
    (next: PaletteToolId[], customized: boolean) => {
      const nextSettings = {
        ...latestSettingsRef.current,
        pinnedPaletteTools: next,
        pinnedPaletteCustomized: customized,
      };
      latestSettingsRef.current = nextSettings;
      void onUpdateSettings(nextSettings);
    },
    [onUpdateSettings],
  );

  const [preferences, setPreferences] = useState<CanvasPreferences>(() => {
    const storage = getLocalStorage();
    return storage ? loadPreferences(storage) : { ...defaultPreferences };
  });
  const [preferencesSaved, setPreferencesSaved] = useState(true);
  const changePreferences = (next: CanvasPreferences) => {
    setPreferences(next);
    const storage = getLocalStorage();
    setPreferencesSaved(!!storage && savePreferences(storage, next));
  };

  const [options, setOptions] = useState<ViewOptionsState>(() => ({
    focus: false,
    ghost: 0.3,
    layers: defaultVisibleLayers(),
    edges: true,
  }));

  const closeLiveFrame = useCallback(() => setLiveFrameTarget(null), []);
  const handleOpeningLiveFrame = useCallback(() => { setOpenPopover(null); setTrashOpen(false); }, []);
  const [searchOpenFlag, setSearchOpenFlag] = useState(false);
  const closeSearchRef = useRef<(() => void) | null>(null);

  const { focusedOverlay, focusConsole, focusUnsorted, expandConsoleFromIsland } =
    useFloatOverlayCoexistence(w, unsortedOpen, mainRef);

  const cockpitInbox = useCockpitInbox({ boardId: w.active, anchorElRef: mainRef, enabled: w.screen === "canvas" });
  const { consoleWidth, canvasOverlay, toast, clearToast, pushToast } = useWorkbenchShell({
    w, mainRef, canvasRegionRef, openPopover, setOpenPopover, trashOpen, setTrashOpen, setPaletteHidden,
    liveFrameOpen: Boolean(liveFrameTarget), onCloseLiveFrame: closeLiveFrame,
    searchOpen: searchOpenFlag, onCloseSearch: () => closeSearchRef.current?.(), onRegisterEscapeHandler,
  });

  const minimapOverlay = useMemo(
    () => ({
      ...canvasOverlay,
      right: canvasOverlay.right + (unsortedOpen ? UNSORTED_RAIL_WIDTH + 12 : 0),
    }),
    [canvasOverlay, unsortedOpen],
  );

  const canvasOptions = useMemo(
    () => ({ ...options, ...preferences }),
    [options, preferences],
  );

  const triggerBadgeBump = useCallback(() => {
    setBadgeBump(false);
    mainRef.current?.ownerDocument.defaultView?.requestAnimationFrame(() => setBadgeBump(true));
  }, []);

  const unsorted = useUnsortedSync({
    w,
    timelineService,
    unsortedOpen,
    notesRootDir: settings.notesRootDir,
    anchorElRef: canvasRegionRef,
    pushToast,
    onBadgeBump: triggerBadgeBump,
  });

  const {
    viewportCenterFlow,
    runCreateTool,
    handleRegionPaste,
    mountLiveFile,
    focusLiveFrameCard,
    createPlaceholderLiveFile,
    createQuickMermaid,
    createQuickCockpit,
  } = useCanvasActions({
    w,
    notesRootDir: settings.notesRootDir,
    canvasRegionRef,
    fileInputRef,
    fileTargetRef,
    setOpenPopover,
    setLinkTarget,
    setLiveFrameTarget,
    onOpeningLiveFrame: handleOpeningLiveFrame,
    pushToast,
  });
  const handleCopyForAgent = useCallback(
    (cardIds: string[]) => void copyCardsForAgent(w, cardIds, pushToast, mainRef.current, settings.notesRootDir),
    [w, pushToast, settings.notesRootDir],
  );

  const {
    trashItems,
    subBoardSummaries,
    trashBusy,
    trashCanvasCard,
    restoreTrashItem,
    emptyTrash,
  } = useCanvasTrash({ w, trashOpen, setTrashOpen, pushToast });

  const trashedSourceIds = useMemo(() => {
    const ids = new Set<string>();
    for (const item of trashItems) {
      if (item.placement?.sourceId) ids.add(item.placement.sourceId);
    }
    return ids;
  }, [trashItems]);

  const search = useCanvasSearch({
    w,
    mainRef,
    controlsRef,
    viewportCenterFlow,
    onPulsePlacement,
    pushToast,
    onBeforeOpen: handleOpeningLiveFrame,
    excludedSourceIds: trashedSourceIds,
    onSearchOpenChange: setSearchOpenFlag,
  });
  closeSearchRef.current = search.closeSearch;

  const {
    dragGhostRef,
    dragPreview,
    overTrashZone,
    trashDropLabel,
    trayDragFeedback,
    beginDragSession,
    handleCanvasRegionPointerDownCapture,
  } = useCanvasDragDrop({
    w,
    mainRef,
    canvasRegionRef,
    unsortedOpen,
    externalDropCancelRef,
    runCreateTool,
    placeUnsortedEntry: unsorted.placeUnsortedEntry,
    placeAiOutputFile: unsorted.placeAiOutputFile,
    reorderUnsortedItems: unsorted.reorderUnsortedItems,
    dismissUnsortedItem: unsorted.dismissUnsortedItem,
    stashCanvasCardsToUnsorted: unsorted.stashCanvasCardsToUnsorted,
    trashCanvasCard,
    pushToast,
  });

  const { handleDragOverCapture, handleDropCapture } = useVaultFileDrop({
    w,
    canvasRegionRef,
    externalDropCancelRef,
    onMountLiveFile: mountLiveFile,
    pushToast,
  });

  const activeBoardTitle =
    w.state.boards.find((b) => b.id === w.active)?.title ?? uiText("未建主题");
  const atMaxSubBoardDepth =
    Boolean(w.active) &&
    getBoardDepth(w.state.boards, w.active) >= MAX_SUBBOARD_DEPTH;

  const hasActiveCockpit = useMemo(
    () => w.cards.some((c) => {
      if (c.kind !== "live-frame") return false;
      const cfg = parseLiveFrameConfig(c.text);
      return Boolean(cfg?.path && cfg.format === "md" && cfg.view === "cockpit");
    }),
    [w.cards],
  );
  const orphanInboxItems = hasActiveCockpit ? [] : cockpitInbox.unreadItems;
  const hotReceiptCount = unsorted.sessionNewAiCount + orphanInboxItems.length;
  const handleOpenHotReceipts = useCallback(() => {
    if (unsorted.sessionNewAiCount > 0) {
      setOpenPopover(null); setLiveFrameTarget(null); setTrashOpen(false);
      unsorted.setUnsortedFilter("ai-output"); setUnsortedOpen(true); focusUnsorted();
      return;
    }
    const latest = orphanInboxItems[0];
    if (!latest) return;
    cockpitInbox.markSeen(latest);
    if (latest.ext.toLowerCase() === "md") void mountLiveFile(latest.path, viewportCenterFlow());
    else void hostOpenVaultFile(latest.path, mainRef.current);
  }, [cockpitInbox, focusUnsorted, mountLiveFile, orphanInboxItems, unsorted, viewportCenterFlow]);

  const togglePopover = useCallback((kind: Exclude<PopoverKind, null>) => {
    setLiveFrameTarget(null);
    setOpenPopover((prev) => (prev === kind ? null : kind));
  }, []);

  const closePopover = useCallback(() => setOpenPopover(null), []);

  return (
    <main
      ref={mainRef}
      onDragOverCapture={(e) => {
        if (w.screen === "home") e.preventDefault();
      }}
      onDropCapture={(e) => {
        if (w.screen === "home") e.preventDefault();
      }}
    >
      {w.screen === "home" && (
        <Home
          boards={w.state.boards}
          ready={w.writable}
          readReady={w.readReady}
          busy={w.busy}
          status={w.status}
          onCreate={() => void w.createBoard(uiText("新建画板"))}
          onOpen={(id) => w.openBoard(id)}
          onExample={openExample}
        />
      )}

      <div
        ref={canvasRegionRef}
        className="canvas-region"
        data-unsorted-open={unsortedOpen ? "true" : undefined}
        inert={w.screen === "home"}
        onPointerDownCapture={handleCanvasRegionPointerDownCapture}
        onDragOverCapture={handleDragOverCapture}
        onDropCapture={handleDropCapture}
        onPaste={handleRegionPaste}
        style={
          {
            visibility: w.screen === "home" ? "hidden" : "visible",
            pointerEvents: w.screen === "home" ? "none" : undefined,
            left: w.panel.mode === "left" ? consoleWidth : 0,
            right: w.panel.mode === "right" ? consoleWidth : 0,
          }
        }
      >
        <Canvas
          options={canvasOptions}
          minimap={minimap}
          overlay={minimapOverlay}
          controls={controlsRef}
          externalDropCancelRef={externalDropCancelRef}
          onQuoteCard={handleQuoteCard}
          onOpenInlineAi={onRequestInlineAi}
          onCopyForAgent={handleCopyForAgent}
          onCanvasPaste={handleRegionPaste}
          onStashToUnsorted={(ids) => void unsorted.stashCanvasCardsToUnsorted(ids)}
        />

        {w.screen === "canvas" && w.active && w.writable && w.cards.length === 0 &&
          !unsortedOpen && !trashOpen && !dragPreview && !searchOpenFlag && !liveFrameTarget && (
            <CanvasEmptyHint busy={w.busy} onCreate={() => runCreateTool("note")} onExample={openExample} />
          )}
        <CanvasInlineAiPopover canvasRegionRef={canvasRegionRef} pushToast={pushToast} />

        <CanvasFloatingOverlays
          cards={w.cards}
          canvasRegionRef={canvasRegionRef}
          fileInputRef={fileInputRef}
          fileTargetRef={fileTargetRef}
          onImportFiles={(files, target) => void w.importFiles(files, target)}
          linkTarget={linkTarget}
          setLinkTarget={setLinkTarget}
          liveFrameTarget={liveFrameTarget}
          setLiveFrameTarget={setLiveFrameTarget}
          onMountLiveFile={mountLiveFile}
          onFocusLiveFrameCard={focusLiveFrameCard}
          onCreatePlaceholder={createPlaceholderLiveFile}
          onCreateMermaid={createQuickMermaid}
          onCreateCockpit={createQuickCockpit}
          toast={toast}
          onClearToast={clearToast}
          pushToast={pushToast}
        />

        <CanvasTopIsland
          w={w}
          activeBoardTitle={activeBoardTitle}
          trashItems={trashItems}
          unsortedOpen={unsortedOpen}
          openPopover={openPopover}
          togglePopover={togglePopover}
          closePopover={closePopover}
          onOpenTimeline={onOpenTimeline}
          onOpenSearch={search.openSearch}
          expandConsoleFromIsland={() => expandConsoleFromIsland(settings.ai.defaultDock)}
          onCreateSubBoard={() => runCreateTool("subboard")}
          options={options}
          setOptions={setOptions}
          preferences={preferences}
          preferencesSaved={preferencesSaved}
          changePreferences={changePreferences}
        />

        <CanvasUnsortedTray
          unsortedOpen={unsortedOpen}
          onToggleUnsorted={() => {
            setOpenPopover(null);
            setLiveFrameTarget(null);
            setTrashOpen(false);
            setUnsortedOpen((v) => {
              const next = !v;
              if (next) focusUnsorted();
              return next;
            });
          }}
          badgeBump={badgeBump}
          unsortedTotalCount={unsorted.unsortedBadgeCount}
          coldUnsortedCount={unsorted.coldUnsortedCount}
          hotReceiptCount={hotReceiptCount}
          onOpenHotReceipts={handleOpenHotReceipts}
          unifiedItems={unsorted.unifiedItems}
          aiOutputCount={unsorted.aiOutputItems.length}
          unsortedFilter={unsorted.unsortedFilter}
          setUnsortedFilter={unsorted.setUnsortedFilter}
          viewMode={unsorted.viewMode}
          setViewMode={unsorted.setViewMode}
          hasCustomOrder={unsorted.hasCustomOrder}
          onResetOrder={unsorted.resetUnsortedOrder}
          quickAddValue={unsorted.quickAddValue}
          setQuickAddValue={unsorted.setQuickAddValue}
          handleQuickAddUnsorted={unsorted.handleQuickAddUnsorted}
          onClose={() => setUnsortedOpen(false)}
          sourceById={unsorted.sourceById}
          versionById={unsorted.versionById}
          token={w.token}
          timelineService={timelineService}
          beginDragSession={beginDragSession}
          onDismissItems={unsorted.dismissUnsortedItems}
          trayDragFeedback={trayDragFeedback}
          justHighlightedId={unsorted.justHighlightedId}
          onOpenEntry={unsorted.openUnsortedEntry}
          onOpenAiFile={unsorted.openAiOutputFile}
          isFocused={focusedOverlay === "unsorted"}
          onFocusOverlay={focusUnsorted}
        />

        <CanvasPaletteDock
          paletteHidden={paletteHidden}
          setPaletteHidden={setPaletteHidden}
          pinnedTools={pinnedTools}
          onUpdatePinnedTools={handleUpdatePinnedTools}
          openPopover={openPopover}
          togglePopover={togglePopover}
          closePopover={closePopover}
          beginDragSession={beginDragSession}
          runCreateTool={runCreateTool}
          pushToast={pushToast}
          atMaxSubBoardDepth={atMaxSubBoardDepth}
        />

        <CanvasTrashDrawer
          trashItems={trashItems}
          subBoardSummaries={subBoardSummaries}
          trashOpen={trashOpen}
          setTrashOpen={(next) => {
            setOpenPopover(null);
            setLiveFrameTarget(null);
            setTrashOpen(next);
          }}
          overTrashZone={overTrashZone}
          trashDropLabel={trashDropLabel}
          writable={w.writable}
          busy={w.busy || trashBusy}
          onRestore={restoreTrashItem}
          onEmpty={emptyTrash}
        />

        <CanvasNavDock
          controlsRef={controlsRef}
          options={options}
          setOptions={setOptions}
          minimap={minimap}
          setMinimap={setMinimap}
        />

        {/* Empty-board welcome overlay */}
        {!w.active && w.screen === "canvas" && (
          <div className="welcome glass">
            <h2>Youjula Workbench</h2>
            <p>{uiText("资料留在本机。先建立空白画板，或创建可编辑示例。")}</p>
            <button type="button" disabled={!w.writable || w.busy} onClick={() => void w.createBoard(uiText("新建画板"))}>
              {uiText("新建空白画板")}
            </button>
            <button type="button" disabled={!w.writable || w.busy} onClick={openExample}>
              {uiText("打开示例画板")}
            </button>
          </div>
        )}
        <CanvasSearchModal search={search} />
      </div>

      {/* Stage 4B AI Console */}
      <ObsidianConsole
        dragPassThrough={Boolean(dragPreview || trayDragFeedback)}
        isFocused={focusedOverlay === "console" || !unsortedOpen}
        onFocusOverlay={focusConsole}
      />

      <CanvasDragGhost
        dragGhostRef={dragGhostRef}
        dragPreview={dragPreview}
        token={w.token}
        timelineService={timelineService}
      />

      <CanvasRecoveryBanner />
      <CockpitDigestHost rootRef={mainRef} boardId={w.active} inbox={cockpitInbox} pushToast={pushToast} />
      <ExamplePicker host={mainRef} />
    </main>
  );
}
