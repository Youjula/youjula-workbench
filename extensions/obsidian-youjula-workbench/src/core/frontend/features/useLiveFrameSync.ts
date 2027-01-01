import { viewTimeout, viewWindow } from "../application/viewWindow";
// yj-patch: features/useLiveFrameSync.ts:liveFrameSync
import { useCallback, useEffect, useRef, useState } from "react";
import {
  acknowledgeLiveFileUpdate,
  createDetachedElement,
  formatRelativeAge,
  getLiveSessionEntry,
  hostReadVaultText,
  hostRenderMarkdown,
  hostStatVaultFile,
  hostVaultBasePath,
  hostWriteVaultText,
  recordExternalLiveFileContent,
  seedLiveFileBaseline,
  subscribeHostVaultFileChange,
  subscribeLiveSession,
  type LiveSessionEntry,
} from "../../../shared/index.ts";
import {
  normalizeVaultRelPath,
  type LiveFrameFormat,
} from "../../shared/domain/liveFrame";

export const MAX_LIVE_FILE_BYTES = 1_500_000;

function normalizeLf(text: string): string {
  return text.replace(/\r\n/g, "\n");
}

interface SyncSnapshot {
  content: string | null;
  missing: boolean;
  tooLargeBytes: number | null;
  prevSnapshot: string | null;
  updatedAt: number | null;
  fileMtimeMs: number | null;
  unacknowledged: boolean;
  hadFileOnce: boolean;
}

export function useLiveFrameSync({
  filePath,
  format,
  isSelected,
  expanded,
  renderMd = true,
  cardId,
  onSelectCard,
  onFail,
}: {
  filePath: string;
  format: LiveFrameFormat;
  isSelected: boolean;
  expanded: boolean;
  renderMd?: boolean;
  cardId: string;
  onSelectCard: (id: string) => void;
  onFail: (err: unknown) => void;
}) {
  const rootElRef = useRef<HTMLDivElement>(null);
  const mdHostRef = useRef<HTMLDivElement>(null);
  const pulseTimerRef = useRef<(() => void) | null>(null);
  const loadSeqRef = useRef(0);

  const [reloadNonce, setReloadNonce] = useState(0);
  const [syncPulse, setSyncPulse] = useState(false);
  const [svgBlobUrl, setSvgBlobUrl] = useState<string | null>(null);
  const [svgError, setSvgError] = useState(false);
  const [interactive, setInteractive] = useState(false);
  const [, setAgeTick] = useState(0);

  const [state, setState] = useState<SyncSnapshot>(() => {
    const scope = hostVaultBasePath(rootElRef.current);
    const cached = filePath ? getLiveSessionEntry(scope, filePath) : null;
    if (cached) {
      return {
        content: cached.lastContent,
        missing: cached.lastContent === null,
        tooLargeBytes: null,
        prevSnapshot: cached.prevSnapshot,
        updatedAt: cached.updatedAt,
        fileMtimeMs: null,
        unacknowledged: cached.unacknowledged,
        hadFileOnce: cached.hadFileOnce,
      };
    }
    return {
      content: null,
      missing: !filePath,
      tooLargeBytes: null,
      prevSnapshot: null,
      updatedAt: null,
      fileMtimeMs: null,
      unacknowledged: false,
      hadFileOnce: false,
    };
  });

  const applySessionEntry = useCallback(
    (entry: LiveSessionEntry | null, pulseOnSync = false) => {
      if (!entry) return;
      setState((prev) => {
        const becameUpdated =
          pulseOnSync &&
          entry.unacknowledged &&
          (entry.updatedAt !== prev.updatedAt || entry.lastContent !== prev.content);
        if (becameUpdated) {
          setSyncPulse(true);
          pulseTimerRef.current?.();
          pulseTimerRef.current = viewTimeout(rootElRef.current, () => {
            pulseTimerRef.current = null;
            setSyncPulse(false);
          }, 1600);
        }
        return {
          content: entry.lastContent,
          missing: entry.lastContent === null,
          tooLargeBytes: prev.tooLargeBytes,
          prevSnapshot: entry.prevSnapshot,
          updatedAt: entry.updatedAt,
          fileMtimeMs: prev.fileMtimeMs,
          unacknowledged: entry.unacknowledged,
          hadFileOnce: entry.hadFileOnce,
        };
      });
    },
    [],
  );

  useEffect(() => {
    return () => {
      pulseTimerRef.current?.();
    };
  }, []);

  useEffect(() => {
    if (!state.unacknowledged) return;
    const view = viewWindow(rootElRef.current);
    const timer = view.setInterval(() => {
      setAgeTick((t) => t + 1);
    }, 30_000);
    return () => view.clearInterval(timer);
  }, [state.unacknowledged]);

  useEffect(() => {
    if (!interactive) return;
    if (expanded || format !== "html" || !isSelected) {
      setInteractive(false);
      return;
    }
    const view = viewWindow(rootElRef.current);
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (target && rootElRef.current?.contains(target)) return;
      setInteractive(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setInteractive(false);
      }
    };
    view.addEventListener("pointerdown", onPointerDown, true);
    view.addEventListener("keydown", onKeyDown, true);
    return () => {
      view.removeEventListener("pointerdown", onPointerDown, true);
      view.removeEventListener("keydown", onKeyDown, true);
    };
  }, [interactive, isSelected, format, expanded]);

  useEffect(() => {
    if (!filePath) {
      setState({
        content: null,
        missing: true,
        tooLargeBytes: null,
        prevSnapshot: null,
        updatedAt: null,
        fileMtimeMs: null,
        unacknowledged: false,
        hadFileOnce: false,
      });
      return;
    }
    let active = true;
    const scope = hostVaultBasePath(rootElRef.current);
    const cached = getLiveSessionEntry(scope, filePath);
    if (cached) {
      applySessionEntry(cached, false);
    }

    const loadFile = async (allowPulse: boolean) => {
      const seq = ++loadSeqRef.current;
      const vaultScope = hostVaultBasePath(rootElRef.current);
      const st = await hostStatVaultFile(filePath, rootElRef.current);
      if (!active || seq !== loadSeqRef.current) return;
      if (!st) {
        setState((prev) => ({
          ...prev,
          content: null,
          missing: true,
          tooLargeBytes: null,
          fileMtimeMs: null,
        }));
        return;
      }
      if (st.size > MAX_LIVE_FILE_BYTES) {
        setState((prev) => ({
          ...prev,
          content: null,
          missing: false,
          tooLargeBytes: st.size,
          hadFileOnce: true,
        }));
        return;
      }
      const next = await hostReadVaultText(filePath, rootElRef.current);
      if (!active || seq !== loadSeqRef.current) return;
      if (next === null) {
        setState((prev) => ({
          ...prev,
          content: null,
          missing: true,
          tooLargeBytes: null,
          fileMtimeMs: null,
        }));
        return;
      }
      const curEntry = getLiveSessionEntry(vaultScope, filePath);
      if (!curEntry) {
        if (allowPulse) {
          recordExternalLiveFileContent(vaultScope, filePath, next);
        } else {
          seedLiveFileBaseline(vaultScope, filePath, next);
        }
      } else if (
        curEntry.lastContent === null ||
        normalizeLf(curEntry.lastContent) !== normalizeLf(next)
      ) {
        recordExternalLiveFileContent(vaultScope, filePath, next);
      }
      const latest = getLiveSessionEntry(vaultScope, filePath);
      if (latest) {
        setState((prev) => {
          const becameUpdated =
            allowPulse &&
            latest.unacknowledged &&
            (latest.updatedAt !== prev.updatedAt ||
              latest.lastContent !== prev.content);
          if (becameUpdated) {
            setSyncPulse(true);
            pulseTimerRef.current?.();
            pulseTimerRef.current = viewTimeout(rootElRef.current, () => {
              pulseTimerRef.current = null;
              setSyncPulse(false);
            }, 1600);
          }
          return {
            content: latest.lastContent,
            missing: latest.lastContent === null,
            tooLargeBytes: null,
            prevSnapshot: latest.prevSnapshot,
            updatedAt: latest.updatedAt,
            fileMtimeMs: st.mtime,
            unacknowledged: latest.unacknowledged,
            hadFileOnce: latest.hadFileOnce,
          };
        });
      } else {
        setState({
          content: next,
          missing: false,
          tooLargeBytes: null,
          prevSnapshot: null,
          updatedAt: null,
          fileMtimeMs: st.mtime,
          unacknowledged: false,
          hadFileOnce: true,
        });
      }
    };

    void loadFile(false);

    const targetLower = filePath.toLowerCase();
    const unsubSession = subscribeLiveSession((changedPath) => {
      if (
        changedPath &&
        normalizeVaultRelPath(changedPath).toLowerCase() !== targetLower
      ) {
        return;
      }
      const vaultScope = hostVaultBasePath(rootElRef.current);
      const nextEntry = getLiveSessionEntry(vaultScope, filePath);
      if (nextEntry) {
        applySessionEntry(nextEntry, true);
      }
    });

    const unsubVault = subscribeHostVaultFileChange((event) => {
      const normPath = normalizeVaultRelPath(event.path).toLowerCase();
      const normOld = event.oldPath
        ? normalizeVaultRelPath(event.oldPath).toLowerCase()
        : "";
      if (event.kind === "delete" && normPath === targetLower) {
        loadSeqRef.current++;
        setState((prev) => ({ ...prev, content: null, missing: true }));
        return;
      }
      if (normPath === targetLower || (event.kind === "rename" && normOld === targetLower)) {
        void loadFile(true);
      }
    });

    return () => {
      active = false;
      loadSeqRef.current++;
      unsubSession();
      unsubVault();
    };
  }, [filePath, reloadNonce, applySessionEntry]);

  useEffect(() => {
    if (
      !renderMd ||
      format !== "md" ||
      state.content === null ||
      state.missing ||
      state.tooLargeBytes !== null
    ) {
      return;
    }
    const hostEl = mdHostRef.current;
    if (!hostEl) return;
    let active = true;
    let cleanup: (() => void) | null = null;
    // yj-patch: useLiveFrameSync:detachedPreview
    const stage = createDetachedElement(hostEl.ownerDocument, "div");
    void hostRenderMarkdown(state.content, stage, filePath, rootElRef.current)
      .then((dispose) => {
        if (!active || !mdHostRef.current) {
          dispose();
          return;
        }
        mdHostRef.current.replaceChildren(stage);
        cleanup = dispose;
      })
      .catch(() => {
        if (active && mdHostRef.current) {
          const fallback = createDetachedElement(mdHostRef.current.ownerDocument, "pre");
          fallback.className = "yj-live-pre";
          fallback.textContent = state.content ?? "";
          mdHostRef.current.replaceChildren(fallback);
        }
      });
    return () => {
      active = false;
      cleanup?.();
    };
  }, [renderMd, format, state.content, state.missing, state.tooLargeBytes, filePath]);

  useEffect(() => {
    setSvgError(false);
    if (
      format !== "svg" ||
      state.content === null ||
      state.missing ||
      state.tooLargeBytes !== null
    ) {
      setSvgBlobUrl(null);
      return;
    }
    const blob = new Blob([state.content], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    setSvgBlobUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [format, state.content, state.missing, state.tooLargeBytes]);

  const handleAcknowledge = useCallback(() => {
    if (!filePath) return;
    const vaultScope = hostVaultBasePath(rootElRef.current);
    acknowledgeLiveFileUpdate(vaultScope, filePath);
    setSyncPulse(false);
  }, [filePath]);

  const handleRevert = useCallback(async () => {
    if (state.prevSnapshot === null || !filePath) return;
    const revertText = state.prevSnapshot;
    try {
      await hostWriteVaultText(filePath, revertText, rootElRef.current);
      setSyncPulse(false);
    } catch (err) {
      onFail(err);
    }
  }, [state.prevSnapshot, filePath, onFail]);

  const toggleInteractive = useCallback(() => {
    const next = !interactive;
    if (next && !isSelected) {
      onSelectCard(cardId);
    } else if (!next) {
      const canvasEl = rootElRef.current
        ?.closest(".youjula-workbench-root")
        ?.querySelector<HTMLElement>(".canvas");
      if (canvasEl) viewWindow(canvasEl).setTimeout(() => canvasEl.focus({ preventScroll: true }), 0);
    }
    setInteractive(next);
  }, [interactive, isSelected, onSelectCard, cardId]);

  const relativeAgeText = state.updatedAt ? formatRelativeAge(state.updatedAt) : "";

  return {
    rootElRef,
    mdHostRef,
    content: state.content,
    missing: state.missing,
    tooLargeBytes: state.tooLargeBytes,
    prevSnapshot: state.prevSnapshot,
    unacknowledged: state.unacknowledged,
    hadFileOnce: state.hadFileOnce,
    fileMtimeMs: state.fileMtimeMs,
    relativeAgeText,
    syncPulse,
    svgBlobUrl,
    svgError,
    setSvgError,
    interactive,
    toggleInteractive,
    handleAcknowledge,
    handleRevert,
    triggerReload: () => setReloadNonce((n) => n + 1),
  };
}
