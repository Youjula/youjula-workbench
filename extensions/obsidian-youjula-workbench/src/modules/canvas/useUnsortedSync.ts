import { uiText } from "../../shared/index.ts";
import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from "react";
import { normalizeVaultRelPath, sharedLink, type useWorkspace } from "../../core/index.ts";
import { hostOpenVaultFile } from "../../shared/index.ts";
import { filterUnsortedEntries, type UnsortedFilterKind } from "./canvas-paste.ts";
import {
  insertIntoUnsortedOrder,
  reorderUnsortedList,
} from "./unsorted-order.ts";
import {
  loadInboxOrder,
  loadInboxPaths,
  loadInboxViewMode,
  mergeUnifiedUnsortedItems,
  normalizeInboxPath,
  saveInboxOrder,
  saveInboxPaths,
  saveInboxViewMode,
  type UnifiedUnsortedItem,
  type UnsortedViewMode,
} from "./unsorted-storage.ts";
import {
  execPlaceAiOutputFile,
  execPlaceUnsortedEntry,
  execStashCanvasCards,
  safeSiteName,
} from "./unsorted-vault-actions.ts";
import { useAiOutputInbox } from "./useAiOutputInbox.ts";
import type { TimelineEntry } from "../timeline/model.ts";
import type { TimelineService } from "../timeline/index.ts";

type WorkbenchWorkspace = ReturnType<typeof useWorkspace>;

export function formatEntryDateTime(entry: TimelineEntry): string {
  const today = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const todayKey = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;
  return entry.dateKey === todayKey
    ? entry.timeText
    : `${entry.dateKey.slice(5)} ${entry.timeText}`;
}

export function useUnsortedSync({
  w,
  timelineService,
  unsortedOpen,
  notesRootDir,
  anchorElRef,
  pushToast,
  onBadgeBump,
}: {
  w: WorkbenchWorkspace;
  timelineService?: TimelineService;
  unsortedOpen: boolean;
  notesRootDir?: string;
  anchorElRef?: RefObject<Element | null>;
  pushToast: (
    message: string,
    onUndo?: () => Promise<void>,
    undoLabel?: string,
  ) => void;
  onBadgeBump: () => void;
}) {
  const [unsortedFilter, setUnsortedFilter] = useState<UnsortedFilterKind>("all");
  const [allEntries, setAllEntries] = useState<TimelineEntry[]>([]);
  const [quickAddValue, setQuickAddValue] = useState("");
  const [justHighlightedId, setJustHighlightedId] = useState<string | null>(null);

  const wsKey = w.workspaceId || "default";
  const stashedLiveStorageKey = `yj-unsorted-stashed-live:${wsKey}`;
  const dismissedAiStorageKey = `yj-unsorted-dismissed-ai:${wsKey}`;
  const orderStorageKey = `yj-unsorted-order:${wsKey}`;
  const viewModeStorageKey = `yj-unsorted-view:${wsKey}`;

  const [stashedLivePaths, setStashedLivePaths] = useState(() => loadInboxPaths(stashedLiveStorageKey));
  const [dismissedAiPaths, setDismissedAiPaths] = useState(() => loadInboxPaths(dismissedAiStorageKey));
  const [customOrder, setCustomOrder] = useState<string[]>(() => loadInboxOrder(orderStorageKey));
  const [viewMode, setViewModeState] = useState<UnsortedViewMode>(() => loadInboxViewMode(viewModeStorageKey));

  useEffect(() => { setStashedLivePaths(loadInboxPaths(stashedLiveStorageKey)); }, [stashedLiveStorageKey]);
  useEffect(() => { setDismissedAiPaths(loadInboxPaths(dismissedAiStorageKey)); }, [dismissedAiStorageKey]);
  useEffect(() => { setCustomOrder(loadInboxOrder(orderStorageKey)); }, [orderStorageKey]);
  useEffect(() => { setViewModeState(loadInboxViewMode(viewModeStorageKey)); }, [viewModeStorageKey]);

  const setViewMode = useCallback((next: UnsortedViewMode) => { setViewModeState(next); saveInboxViewMode(viewModeStorageKey, next); }, [viewModeStorageKey]);
  const commitCustomOrder = useCallback((next: string[]) => { setCustomOrder(next); saveInboxOrder(orderStorageKey, next); }, [orderStorageKey]);

  const cancelHighlight = useRef<(() => void) | null>(null);
  const triggerHighlight = useCallback((id: string) => {
    const key = normalizeInboxPath(id);
    if (!key) return;
    cancelHighlight.current?.();
    setJustHighlightedId(key);
    const view = anchorElRef?.current?.ownerDocument.defaultView ?? window;
    const timer = view.setTimeout(() => {
      cancelHighlight.current = null;
      setJustHighlightedId(null);
    }, 1400);
    cancelHighlight.current = () => view.clearTimeout(timer);
  }, [anchorElRef]);
  useEffect(() => () => cancelHighlight.current?.(), []);

  const cachedEntriesRef = useRef<TimelineEntry[] | null>(null);
  const lastServiceRef = useRef<TimelineService | undefined>(undefined);
  const loadedEpochRef = useRef<number | null>(null);
  const reloadSeqRef = useRef(0);

  const reloadUnsorted = useCallback(async () => {
    if (!timelineService) return;
    const seq = ++reloadSeqRef.current;
    try {
      const epoch = (
        timelineService as { getCacheEpoch?: () => number }
      ).getCacheEpoch?.();
      const entries = await timelineService.loadEntries();
      if (seq !== reloadSeqRef.current) return;
      cachedEntriesRef.current = entries;
      lastServiceRef.current = timelineService;
      loadedEpochRef.current = typeof epoch === "number" ? epoch : null;
      setAllEntries(entries);
    } catch {
      if (seq === reloadSeqRef.current) loadedEpochRef.current = null;
    }
  }, [timelineService]);

  const prevScreenRef = useRef(w.screen);
  const prevUnsortedOpenRef = useRef(unsortedOpen);

  // Recheck the index on board count changes so deleted notes do not reappear as unplaced.
  useEffect(() => {
    const prevScreen = prevScreenRef.current;
    const prevOpen = prevUnsortedOpenRef.current;
    prevScreenRef.current = w.screen;
    prevUnsortedOpenRef.current = unsortedOpen;
    if (w.screen !== "canvas" || !timelineService) return;

    const serviceChanged = lastServiceRef.current !== timelineService;
    const needsInitial = cachedEntriesRef.current === null || serviceChanged;
    const openedTray = !prevOpen && unsortedOpen;
    const enteredCanvas = prevScreen !== "canvas";
    const currentEpoch = (
      timelineService as { getCacheEpoch?: () => number }
    ).getCacheEpoch?.();
    const epochChanged =
      typeof currentEpoch === "number" && currentEpoch !== loadedEpochRef.current;
    const trayNeedsReload =
      openedTray && (typeof currentEpoch === "number" ? epochChanged : true);
    const canvasEntryNeedsReload =
      enteredCanvas && (typeof currentEpoch === "number" ? epochChanged : true);

    if (needsInitial || epochChanged || trayNeedsReload || canvasEntryNeedsReload) {
      void reloadUnsorted();
    }
  }, [w.screen, w.state.boards.length, unsortedOpen, timelineService, reloadUnsorted]);

  // A1: Global clearing — placing a source on ANY board removes it from `待整理` everywhere.
  const placedSourceIds = useMemo(() => {
    return new Set(
      w.state.placements
        .filter((p) => !p.frame && p.sourceId)
        .map((p) => p.sourceId),
    );
  }, [w.state.placements]);

  const unsortedTotal = useMemo(
    () => filterUnsortedEntries(allEntries, placedSourceIds, "all"),
    [allEntries, placedSourceIds],
  );

  const unsortedFilteredEntries = useMemo(
    () => filterUnsortedEntries(allEntries, placedSourceIds, unsortedFilter),
    [allEntries, placedSourceIds, unsortedFilter],
  );

  const sourceById = useMemo(() => {
    const map = new Map<string, (typeof w.state.sources)[number]>();
    for (const s of w.state.sources) map.set(s.id, s);
    return map;
  }, [w.state.sources]);

  const versionById = useMemo(() => {
    const map = new Map<string, (typeof w.state.versions)[number]>();
    for (const v of w.state.versions) map.set(v.id, v);
    return map;
  }, [w.state.versions]);

  const { aiOutputItems, sessionNewAiCount, agentDirPrefix, clearSessionNewAiPath } = useAiOutputInbox({
    screen: w.screen,
    unsortedOpen,
    placements: w.state.placements,
    notesRootDir,
    sourceById,
    versionById,
    anchorElRef,
    extraStashedPaths: stashedLivePaths,
    dismissedPaths: dismissedAiPaths,
    onBadgeBump,
  });

  // A3: Honest persistent total matching every item shown in `全部`; cold count excludes hot session-new AI deliveries.
  const unsortedBadgeCount = unsortedTotal.length + aiOutputItems.length;
  const coldUnsortedCount = Math.max(0, unsortedBadgeCount - sessionNewAiCount);

  const unifiedItems = useMemo(
    () => mergeUnifiedUnsortedItems(unsortedFilteredEntries, aiOutputItems, unsortedFilter, customOrder),
    [unsortedFilteredEntries, aiOutputItems, unsortedFilter, customOrder],
  );
  const hasCustomOrder = customOrder.length > 0;
  const resetUnsortedOrder = useCallback(() => {
    if (customOrder.length === 0) return;
    commitCustomOrder([]);
    pushToast(uiText("已恢复按最新时间排序"));
  }, [customOrder.length, commitCustomOrder, pushToast]);
  const reorderUnsortedItems = useCallback(
    (_group: "entry" | "ai-output", draggedId: string, insertBeforeIndex: number) => {
      const visibleIds = unifiedItems.map((it) => it.id);
      const next = reorderUnsortedList(visibleIds, customOrder, draggedId, insertBeforeIndex);
      if (next.length === customOrder.length && next.every((k, i) => k === customOrder[i])) return;
      commitCustomOrder(next);
      triggerHighlight(draggedId);
    },
    [unifiedItems, customOrder, commitCustomOrder, triggerHighlight],
  );

  const patchPathSet = useCallback(
    (
      setter: Dispatch<SetStateAction<Map<string, string>>>,
      key: string,
      paths: readonly string[],
      mode: "add" | "remove",
    ) => {
      setter((prev) => {
        const next = new Map(prev);
        let changed = false;
        for (const p of paths) {
          const path = normalizeVaultRelPath(p);
          if (!path) continue;
          const norm = path.toLowerCase();
          if (mode === "add" && next.get(norm) !== path) {
            next.set(norm, path);
            changed = true;
          } else if (mode === "remove" && next.delete(norm)) {
            changed = true;
          }
        }
        if (changed) saveInboxPaths(key, next);
        return changed ? next : prev;
      });
    },
    [],
  );

  const addStashedLivePaths = useCallback(
    (paths: readonly string[]) => {
      patchPathSet(setStashedLivePaths, stashedLiveStorageKey, paths, "add");
      patchPathSet(setDismissedAiPaths, dismissedAiStorageKey, paths, "remove");
    },
    [patchPathSet, stashedLiveStorageKey, dismissedAiStorageKey],
  );
  const removeStashedLivePaths = useCallback(
    (paths: readonly string[]) => {
      patchPathSet(setStashedLivePaths, stashedLiveStorageKey, paths, "remove");
    },
    [patchPathSet, stashedLiveStorageKey],
  );
  const removeDismissedAiPaths = useCallback(
    (paths: readonly string[]) => {
      patchPathSet(setDismissedAiPaths, dismissedAiStorageKey, paths, "remove");
    },
    [patchPathSet, dismissedAiStorageKey],
  );

  const placeUnsortedEntry = useCallback(
    (
      entry: TimelineEntry,
      flowX: number,
      flowY: number,
      options?: { stagger?: boolean },
    ) =>
      execPlaceUnsortedEntry({
        w,
        timelineService,
        entry,
        flowX,
        flowY,
        stagger: options?.stagger,
        reloadUnsorted,
        pushToast,
      }),
    [w, timelineService, reloadUnsorted, pushToast],
  );

  const stashCanvasCardsToUnsorted = useCallback(
    (cardIds: readonly string[], insertBeforeIndex: number | null = null) =>
      execStashCanvasCards({
        w,
        timelineService,
        cardIds,
        agentDirPrefix,
        onAddStashedLivePaths: addStashedLivePaths,
        onRemoveStashedLivePaths: removeStashedLivePaths,
        reloadUnsorted,
        pushToast,
        onBadgeBump,
        onAfterStashKeys: (keys) => {
          if (insertBeforeIndex !== null) {
            let nextOrder = customOrder;
            const baseIds = unifiedItems.map((it) => it.id);
            [...keys].reverse().forEach((k) => {
              nextOrder = insertIntoUnsortedOrder(baseIds, nextOrder, k, insertBeforeIndex);
            });
            commitCustomOrder(nextOrder);
          }
          triggerHighlight(keys[0]);
        },
      }),
    [w, timelineService, agentDirPrefix, addStashedLivePaths, removeStashedLivePaths, reloadUnsorted, pushToast, onBadgeBump, customOrder, unifiedItems, commitCustomOrder, triggerHighlight],
  );

  // Listen for SelectionActionBar `收进待整理` button without adding React context coupling.
  useEffect(() => {
    const handler = (evt: Event) => {
      const ids = (evt as CustomEvent<{ cardIds?: string[] }>).detail?.cardIds;
      if (Array.isArray(ids) && ids.length > 0 && w.screen === "canvas") {
        void stashCanvasCardsToUnsorted(ids);
      }
    };
    window.addEventListener("yj:stash-cards", handler);
    return () => window.removeEventListener("yj:stash-cards", handler);
  }, [w.screen, stashCanvasCardsToUnsorted]);

  const placeAiOutputFile = useCallback(
    (
      filePath: string,
      flowX: number,
      flowY: number,
      options?: { stagger?: boolean },
    ) =>
      execPlaceAiOutputFile({
        w,
        filePath,
        flowX,
        flowY,
        stagger: options?.stagger,
        wasStashed: stashedLivePaths.has(normalizeInboxPath(filePath)),
        clearSessionNewAiPath,
        onAddStashedLivePaths: addStashedLivePaths,
        onRemoveStashedLivePaths: (paths) => {
          removeStashedLivePaths(paths);
          removeDismissedAiPaths(paths);
        },
        pushToast,
      }),
    [w, stashedLivePaths, clearSessionNewAiPath, addStashedLivePaths, removeStashedLivePaths, removeDismissedAiPaths, pushToast],
  );

  const dismissUnsortedItems = useCallback(
    async (items: readonly UnifiedUnsortedItem[]) => {
      if (items.length === 0) return;
      const entryRecords: Array<{ path: string; prevStatus: TimelineEntry["status"] }> = [];
      const aiDismissed: string[] = [];
      const aiRestash: string[] = [];
      for (const item of items) {
        if (item.itemKind === "entry") {
          if (!timelineService) continue;
          try {
            await timelineService.updateStatus(item.entry, "已完成");
            entryRecords.push({ path: item.entry.path, prevStatus: item.entry.status });
          } catch (err) {
            pushToast(uiText("状态更新失败：") + String(err));
          }
        } else {
          const norm = normalizeInboxPath(item.item.path);
          if (stashedLivePaths.has(norm)) aiRestash.push(item.item.path);
          aiDismissed.push(item.item.path);
        }
      }
      if (aiRestash.length > 0) removeStashedLivePaths(aiRestash);
      if (aiDismissed.length > 0) patchPathSet(setDismissedAiPaths, dismissedAiStorageKey, aiDismissed, "add");
      if (entryRecords.length > 0) await reloadUnsorted();
      const total = entryRecords.length + aiDismissed.length;
      if (total === 0) return;
      const label =
        total === 1
          ? `「${items[0].itemKind === "entry" ? items[0].entry.title || uiText("线索") : items[0].item.name}」`
          : uiText("{} 项", total);
      const suffix = entryRecords.length > 0 && aiDismissed.length === 0 ? uiText("（保留在时间轴）") : uiText("（原文件保留）");
      pushToast(uiText("已从待整理移出{}{}", label, suffix), async () => {
        if (aiDismissed.length > 0) removeDismissedAiPaths(aiDismissed);
        if (aiRestash.length > 0) patchPathSet(setStashedLivePaths, stashedLiveStorageKey, aiRestash, "add");
        if (timelineService) {
          for (const rec of entryRecords) {
            try { await timelineService.restoreNoteStatus(rec.path, rec.prevStatus); }
            catch (err) { pushToast(uiText("状态更新失败：") + String(err)); }
          }
        }
        if (entryRecords.length > 0) await reloadUnsorted();
      });
    },
    [timelineService, stashedLivePaths, removeStashedLivePaths, removeDismissedAiPaths, patchPathSet, dismissedAiStorageKey, stashedLiveStorageKey, reloadUnsorted, pushToast],
  );

  const dismissUnsortedItem = useCallback(
    async (session: { unsortedEntry?: TimelineEntry; unsortedAiItem?: { path: string; name: string } }) => {
      if (session.unsortedEntry) {
        await dismissUnsortedItems([{ itemKind: "entry", id: session.unsortedEntry.id, entry: session.unsortedEntry, pinned: Boolean(session.unsortedEntry.pinned), sortTime: session.unsortedEntry.timestampMs || 0 }]);
      } else if (session.unsortedAiItem) {
        const ai = session.unsortedAiItem;
        await dismissUnsortedItems([{ itemKind: "ai-output", id: `ai-output:${normalizeInboxPath(ai.path)}`, item: { itemKind: "ai-output", id: `ai-output:${normalizeInboxPath(ai.path)}`, path: ai.path, name: ai.name, ext: "", mtime: 0, isSessionNew: false }, pinned: false, sortTime: 0 }]);
      }
    },
    [dismissUnsortedItems],
  );

  const openUnsortedEntry = useCallback(
    (entry: TimelineEntry) => {
      if (timelineService) void timelineService.openNote(entry.path);
    },
    [timelineService],
  );

  const openAiOutputFile = useCallback(
    (filePath: string) => {
      void hostOpenVaultFile(filePath, anchorElRef?.current ?? null);
    },
    [anchorElRef],
  );

  const handleQuickAddUnsorted = useCallback(async () => {
    const trimmed = quickAddValue.trim();
    if (!trimmed || !timelineService) return;
    try {
      const detectedUrl = sharedLink(trimmed);
      const lines = trimmed.split(/\r?\n/);
      const firstLine = lines[0]?.trim() || trimmed;
      const siteName = detectedUrl ? safeSiteName(detectedUrl) : "";
      const title =
        detectedUrl && firstLine === detectedUrl
          ? siteName || detectedUrl
          : firstLine;
      const body = lines.slice(1).join("\n").trim() || trimmed;
      const created = await timelineService.createDailyMemo({
        title,
        body,
        tags: ["待整理"],
        pinned: false,
        location: "",
        images: [],
        ...(detectedUrl ? { sourceUrl: detectedUrl, siteName } : {}),
      });
      setQuickAddValue("");
      if (detectedUrl && unsortedFilter === "note") {
        setUnsortedFilter("all");
      } else if (!detectedUrl && (unsortedFilter === "link" || unsortedFilter === "ai-output")) {
        setUnsortedFilter("all");
      }
      await reloadUnsorted();
      triggerHighlight(created.id);
      pushToast(uiText("已记入「{}」到待整理", title));
    } catch (err) {
      pushToast(uiText("添加失败：") + String(err));
    }
  }, [quickAddValue, timelineService, unsortedFilter, reloadUnsorted, triggerHighlight, pushToast]);

  return {
    unsortedFilter,
    setUnsortedFilter,
    viewMode,
    setViewMode,
    hasCustomOrder,
    resetUnsortedOrder,
    reorderUnsortedItems,
    quickAddValue,
    setQuickAddValue,
    unsortedTotal,
    unsortedFilteredEntries,
    unifiedItems,
    unsortedBadgeCount,
    coldUnsortedCount,
    sessionNewAiCount,
    aiOutputItems,
    justHighlightedId,
    sourceById,
    versionById,
    placeUnsortedEntry,
    placeAiOutputFile,
    stashCanvasCardsToUnsorted,
    dismissUnsortedItems,
    dismissUnsortedItem,
    openUnsortedEntry,
    openAiOutputFile,
    handleQuickAddUnsorted,
  };
}
