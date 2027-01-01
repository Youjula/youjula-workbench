import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import {
  LIVE_FRAME_EXTENSIONS,
  normalizeVaultRelPath,
  parseLiveFrameConfig,
  resolveAgentOutputDir,
  type Placement,
  type Source,
  type Version,
} from "../../core/index.ts";
import {
  hostListVaultFiles,
  subscribeHostVaultFileChange,
  type LiveFileEntry,
} from "../../shared/index.ts";
import {
  filterUnmountedAiOutputFiles,
  type AiOutputUnsortedItem,
} from "./canvas-paste.ts";

const normalizeLower = (p: string) => (normalizeVaultRelPath(p) || p).toLowerCase();

function mergeAiPaths(prev: Set<string>, toAdd: readonly string[]): Set<string> {
  const next = new Set(prev);
  let changed = false;
  for (const p of toAdd) {
    if (!next.has(p)) {
      next.add(p);
      changed = true;
    }
  }
  return changed ? next : prev;
}

function pruneAiPaths(prev: Set<string>, mounted: Set<string>): Set<string> {
  let dirty = false;
  for (const p of prev) {
    if (mounted.has(p)) {
      dirty = true;
      break;
    }
  }
  if (!dirty) return prev;
  const next = new Set<string>();
  for (const p of prev) {
    if (!mounted.has(p)) next.add(p);
  }
  return next;
}

export function useAiOutputInbox({
  screen,
  unsortedOpen,
  placements,
  notesRootDir,
  sourceById,
  versionById,
  anchorElRef,
  extraStashedPaths,
  dismissedPaths,
  onBadgeBump,
}: {
  screen: string;
  unsortedOpen: boolean;
  placements: readonly Placement[];
  notesRootDir?: string;
  sourceById: Map<string, Source>;
  versionById: Map<string, Version>;
  anchorElRef?: RefObject<Element | null>;
  extraStashedPaths?: ReadonlyMap<string, string>;
  dismissedPaths?: ReadonlyMap<string, string>;
  onBadgeBump: () => void;
}): {
  aiOutputItems: AiOutputUnsortedItem[];
  sessionNewAiCount: number;
  agentDirPrefix: string;
  clearSessionNewAiPath: (filePath: string) => void;
} {
  const [vaultFiles, setVaultFiles] = useState<LiveFileEntry[]>([]);
  const [sessionNewAiPaths, setSessionNewAiPaths] = useState<Set<string>>(() => new Set());

  const agentOutputDir = useMemo(() => resolveAgentOutputDir(notesRootDir), [notesRootDir]);
  const agentDirPrefix = useMemo(
    () => `${(normalizeVaultRelPath(agentOutputDir) || "Youjula Workbench/Agent产出").toLowerCase()}/`,
    [agentOutputDir],
  );

  const mountedLivePaths = useMemo(() => {
    const set = new Set<string>();
    for (const p of placements) {
      if (p.frame || !p.sourceId) continue;
      const src = sourceById.get(p.sourceId);
      if (!src || src.kind !== "live-frame") continue;
      const cfg = parseLiveFrameConfig(versionById.get(src.versionId)?.text ?? "");
      if (cfg?.path) set.add(cfg.path.toLowerCase());
    }
    return set;
  }, [placements, sourceById, versionById]);

  const mountedLivePathsRef = useRef(mountedLivePaths);
  mountedLivePathsRef.current = mountedLivePaths;
  const aiListSeqRef = useRef(0);
  const scannedDirRef = useRef<string | null>(null);
  const knownSeenAiPathsRef = useRef<Set<string>>(new Set());

  const reloadVaultAiFiles = useCallback(async () => {
    const seq = ++aiListSeqRef.current;
    try {
      const list = await hostListVaultFiles(LIVE_FRAME_EXTENSIONS, anchorElRef?.current ?? null, {
        directory: agentOutputDir, extraPaths: extraStashedPaths && [...extraStashedPaths.values()],
      });
      if (seq !== aiListSeqRef.current) return;
      setVaultFiles(list);
      const currentAi = new Set<string>();
      for (const f of list) {
        const lower = normalizeLower(f.path);
        if (lower.startsWith(agentDirPrefix)) currentAi.add(lower);
      }
      if (scannedDirRef.current !== agentDirPrefix) {
        scannedDirRef.current = agentDirPrefix;
        knownSeenAiPathsRef.current = currentAi;
        return;
      }
      const added: string[] = [];
      for (const p of currentAi) {
        if (!knownSeenAiPathsRef.current.has(p) && !mountedLivePathsRef.current.has(p)) {
          added.push(p);
        }
      }
      knownSeenAiPathsRef.current = currentAi;
      if (added.length > 0) {
        setSessionNewAiPaths((prev) => mergeAiPaths(prev, added));
        onBadgeBump();
      }
    } catch { /* A failed vault scan must not discard the last known inbox or mark all files new. */ }
  }, [anchorElRef, agentDirPrefix, agentOutputDir, extraStashedPaths, onBadgeBump]);

  useEffect(() => {
    if (screen === "canvas") void reloadVaultAiFiles();
  }, [screen, unsortedOpen, reloadVaultAiFiles, anchorElRef]);

  useEffect(() => {
    if (screen !== "canvas" || !unsortedOpen || typeof window === "undefined") return;
    const view = anchorElRef?.current?.ownerDocument.defaultView ?? window;
    const refresh = () => {
      if (!view.document.hidden) void reloadVaultAiFiles();
    };
    view.addEventListener("focus", refresh);
    const timer = view.setInterval(refresh, 12000);
    return () => {
      view.removeEventListener("focus", refresh);
      view.clearInterval(timer);
    };
  }, [screen, unsortedOpen, reloadVaultAiFiles, anchorElRef]);

  useEffect(() => {
    setSessionNewAiPaths((prev) => pruneAiPaths(prev, mountedLivePaths));
  }, [mountedLivePaths]);

  const knownVaultPathsRef = useRef<Set<string>>(new Set());
  knownVaultPathsRef.current = useMemo(
    () => new Set(vaultFiles.map((f) => f.path.toLowerCase())),
    [vaultFiles],
  );

  useEffect(() => {
    const view = anchorElRef?.current?.ownerDocument.defaultView ?? window;
    let debounceTimer: number | null = null;
    const scheduleReload = () => {
      if (debounceTimer !== null) view.clearTimeout(debounceTimer);
      debounceTimer = view.setTimeout(() => {
        debounceTimer = null;
        void reloadVaultAiFiles();
      }, 180);
    };
    const unsub = subscribeHostVaultFileChange((event) => {
      const lower = normalizeVaultRelPath(event.path).toLowerCase();
      const oldLower = event.oldPath ? normalizeVaultRelPath(event.oldPath).toLowerCase() : "";
      if (!lower.startsWith(agentDirPrefix) && !oldLower.startsWith(agentDirPrefix)) return;

      if (event.kind === "create") {
        knownSeenAiPathsRef.current.add(lower);
        if (!mountedLivePathsRef.current.has(lower)) {
          setSessionNewAiPaths((prev) => mergeAiPaths(prev, [lower]));
          onBadgeBump();
        }
        scheduleReload();
      } else if (event.kind === "delete") {
        knownSeenAiPathsRef.current.delete(lower);
        setSessionNewAiPaths((prev) => pruneAiPaths(prev, new Set([lower])));
        scheduleReload();
      } else if (event.kind === "rename") {
        if (oldLower) knownSeenAiPathsRef.current.delete(oldLower);
        if (lower.startsWith(agentDirPrefix)) knownSeenAiPathsRef.current.add(lower);
        setSessionNewAiPaths((prev) => {
          if (!oldLower || !prev.has(oldLower)) return prev;
          const next = new Set(prev);
          next.delete(oldLower);
          if (lower.startsWith(agentDirPrefix) && !mountedLivePathsRef.current.has(lower)) {
            next.add(lower);
          }
          return next;
        });
        scheduleReload();
      } else if (event.kind === "modify" && !knownVaultPathsRef.current.has(lower)) {
        scheduleReload();
      }
    });
    return () => {
      if (debounceTimer !== null) view.clearTimeout(debounceTimer);
      unsub();
    };
  }, [agentDirPrefix, onBadgeBump, reloadVaultAiFiles, anchorElRef]);

  const aiOutputItems = useMemo(() => {
    const base = filterUnmountedAiOutputFiles(
      vaultFiles,
      agentOutputDir,
      placements,
      sourceById,
      versionById,
      sessionNewAiPaths,
    );
    const combined = (() => {
      if (!extraStashedPaths || extraStashedPaths.size === 0) return base;
      const seen = new Set(base.map((it) => normalizeLower(it.path)));
      const extras: AiOutputUnsortedItem[] = [];
      for (const file of vaultFiles) {
        const lower = normalizeLower(file.path);
        if (!extraStashedPaths.has(lower) || seen.has(lower) || mountedLivePaths.has(lower)) {
          continue;
        }
        seen.add(lower);
        extras.push({
          itemKind: "ai-output",
          id: `ai-output:${lower}`,
          path: normalizeVaultRelPath(file.path) || file.path,
          name: file.name,
          ext: file.ext.toLowerCase(),
          mtime: file.mtime,
          isSessionNew: sessionNewAiPaths.has(lower),
        });
      }
      return [...base, ...extras].sort((a, b) => b.mtime - a.mtime);
    })();
    if (!dismissedPaths || dismissedPaths.size === 0) return combined;
    return combined.filter((it) => !dismissedPaths.has(normalizeLower(it.path)));
  }, [vaultFiles, agentOutputDir, placements, sourceById, versionById, sessionNewAiPaths, extraStashedPaths, dismissedPaths, mountedLivePaths]);

  const sessionNewAiCount = useMemo(
    () => aiOutputItems.filter((item) => item.isSessionNew).length,
    [aiOutputItems],
  );

  const clearSessionNewAiPath = useCallback((filePath: string) => {
    const lower = normalizeVaultRelPath(filePath).toLowerCase();
    setSessionNewAiPaths((prev) => {
      if (!prev.has(lower)) return prev;
      const next = new Set(prev);
      next.delete(lower);
      return next;
    });
  }, []);

  return { aiOutputItems, sessionNewAiCount, agentDirPrefix, clearSessionNewAiPath };
}
