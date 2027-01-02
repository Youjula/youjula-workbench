import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  Archive,
  Download,
  Moon,
  PanelLeft,
  PanelLeftClose,
  Settings,
  Sun,
} from "lucide-react";
import { ObsidianWorkbenchApp } from "../../../extensions/obsidian-youjula-workbench/src/app/AppBridge.tsx";
import type { ObsidianWorkspace } from "../../../extensions/obsidian-youjula-workbench/src/app/obsidian-workspace.ts";
import {
  clearCopiedCollection,
  createExample,
  isElementTarget,
  ownsCanvasInput,
  recordPendingMarkdownSplit,
  triggerAiCardShimmer,
} from "../../../extensions/obsidian-youjula-workbench/src/core/index.ts";
import {
  computeFlowDropPoint,
  dispatchBoardPaste,
  execArtifactConvergence,
  renderExampleCover,
} from "../../../extensions/obsidian-youjula-workbench/src/modules/canvas/index.ts";
import { clearHydratedImageCache } from "../../../extensions/obsidian-youjula-workbench/src/modules/console/index.ts";
import { TimelineApp } from "../../../extensions/obsidian-youjula-workbench/src/modules/timeline/index.ts";
import {
  DEFAULT_SETTINGS,
  clearLiveSessionStore,
  clearPreviewUrlCache,
  computeSurfaceThemeStyle,
  emitHostResize,
  getUiLanguage,
  resolveUiLanguage,
  setUiLanguage,
  tr,
  uiText,
  type YoujulaWorkbenchSettings,
} from "../../../extensions/obsidian-youjula-workbench/src/shared/index.ts";
import type { DesktopBootState, DesktopThemePreference } from "../shared/ipc-contract.ts";
import {
  DESKTOP_FILE_DRAG_MIME,
  createDesktopWorkspaceSession,
  type DesktopWorkspaceSession,
} from "./desktop-vault-port.ts";
import { DesktopFileSidebar } from "./DesktopFileSidebar.tsx";
import { DesktopNoteDialog } from "./DesktopNoteDialog.tsx";
import { DesktopSettingsDialog } from "./DesktopSettingsDialog.tsx";
import { DesktopWelcome } from "./DesktopWelcome.tsx";
import { DesktopWindowChrome } from "./DesktopWindowChrome.tsx";
import { DesktopWorkspaceSwitcher } from "./DesktopWorkspaceSwitcher.tsx";
import { installTauriDesktopApiIfNeeded } from "./tauri-desktop-api.ts";

const INTERACTIVE_SELECTOR =
  'input,textarea,select,button,a,dialog,aside.yj-dt-sidebar,[contenteditable]:not([contenteditable="false"]),[role="textbox"],[role="dialog"],[role="alertdialog"],[role="menu"],[role="menuitem"],.yj-unsorted-tray,.yj-global-search';

const PASTE_PROTECTED_SELECTOR =
  'input,textarea,select,dialog,aside.yj-dt-sidebar,[contenteditable]:not([contenteditable="false"]),[role="textbox"],[role="dialog"],[role="alertdialog"],[role="menu"],[role="menuitem"],.yj-cmd-console,.yj-unsorted-tray,.yj-trash-drawer,.yj-library-pop,.yj-inline-ai-popover,.yj-live-picker,.yj-global-search,[data-yj-popover]';

const TEXT_VIEWABLE_EXTS = new Set([
  "md",
  "txt",
  "csv",
  "tsv",
  "json",
  "html",
  "htm",
  "yaml",
  "yml",
]);
const IMAGE_VIEWABLE_EXTS = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "svg",
  "avif",
  "bmp",
  "ico",
]);

function resolveEffectiveDark(pref: DesktopThemePreference): boolean {
  if (pref === "dark") return true;
  if (pref === "light") return false;
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

function DesktopRootApp() {
  const api = window.youjulaDesktop;
  const [boot, setBoot] = useState<DesktopBootState | null>(null);
  const [session, setSession] = useState<DesktopWorkspaceSession | null>(null);
  const [workspace, setWorkspace] = useState<ObsidianWorkspace | null>(null);
  const [settings, setSettings] = useState<YoujulaWorkbenchSettings>(DEFAULT_SETTINGS);
  const [uiTheme, setUiTheme] = useState<DesktopThemePreference>("system");
  const [isDark, setIsDark] = useState(() => resolveEffectiveDark("system"));
  const [, setLangRevision] = useState(0);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [treeRefreshTick, setTreeRefreshTick] = useState(0);
  const [inTimeline, setInTimeline] = useState(false);
  const [timelineRefreshTick, setTimelineRefreshTick] = useState(0);
  const [timelineMounted, setTimelineMounted] = useState(false);
  const [settingsModalTab, setSettingsModalTab] = useState<"general" | "backup" | "ai" | null>(null);
  const [noteModal, setNoteModal] = useState<{
    relPath: string;
    mediaKind: "text" | "image";
    text: string;
    fileSize?: number;
  } | null>(null);
  const [busySwitching, setBusySwitching] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [welcomeError, setWelcomeError] = useState("");
  const [toastMsg, setToastMsg] = useState("");

  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const workspaceRef = useRef<ObsidianWorkspace | null>(null);
  workspaceRef.current = workspace;
  const sessionRef = useRef<DesktopWorkspaceSession | null>(null);
  sessionRef.current = session;
  const inTimelineRef = useRef(inTimeline);
  inTimelineRef.current = inTimeline;
  const timelineDirtyWhileHiddenRef = useRef(false);
  const treeDebounceRef = useRef<number>(0);
  const escapeBoardRef = useRef<(() => boolean) | null>(null);
  const escapeTimelineRef = useRef<(() => boolean) | null>(null);
  const toastTimerRef = useRef<number>(0);

  const notify = useCallback((text: string) => {
    window.clearTimeout(toastTimerRef.current);
    setToastMsg(text);
    toastTimerRef.current = window.setTimeout(() => setToastMsg(""), 3600);
  }, []);

  useEffect(() => () => window.clearTimeout(toastTimerRef.current), []);

  useLayoutEffect(() => {
    emitHostResize();
  }, [sidebarOpen]);

  const applyThemeToDom = useCallback((pref: DesktopThemePreference) => {
    const dark = resolveEffectiveDark(pref);
    document.body.classList.toggle("theme-dark", dark);
    document.body.classList.toggle("theme-light", !dark);
    setIsDark(dark);
  }, []);

  useEffect(() => {
    applyThemeToDom(uiTheme);
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const listener = () => {
      if (uiTheme === "system") applyThemeToDom("system");
    };
    mq.addEventListener("change", listener);
    return () => mq.removeEventListener("change", listener);
  }, [uiTheme, applyThemeToDom]);

  const applyLanguage = useCallback((pref: YoujulaWorkbenchSettings["language"]) => {
    const lang = resolveUiLanguage(pref, navigator.language);
    setUiLanguage(lang);
    document.documentElement.lang = lang === "en" ? "en" : "zh-CN";
    setLangRevision((n) => n + 1);
  }, []);

  const openFileModalByRelPath = useCallback(
    async (relPath: string, explicitExt?: string) => {
      const curSession = sessionRef.current;
      if (!curSession) return;
      const ext = (
        explicitExt ??
        (relPath.includes(".") ? relPath.slice(relPath.lastIndexOf(".") + 1) : "")
      ).toLowerCase();

      try {
        if (IMAGE_VIEWABLE_EXTS.has(ext) && ext !== "svg") {
          const st = await api.fsStat(relPath);
          setNoteModal({
            relPath,
            mediaKind: "image",
            text: "",
            fileSize: st?.size,
          });
          return;
        }
        if (TEXT_VIEWABLE_EXTS.has(ext) || ext === "svg") {
          const text = (await curSession.port.exists(relPath))
            ? await curSession.port.readText(relPath)
            : "";
          setNoteModal({ relPath, mediaKind: "text", text });
          return;
        }
        await api.openInDefaultApp(relPath);
      } catch (err) {
        notify(err instanceof Error ? err.message : tr("无法读取文件", "Could not read file"));
      }
    },
    [api, notify],
  );

  const placeWorkspaceFileOnCanvas = useCallback(
    async (relPath: string) => {
      if (inTimeline) {
        setInTimeline(false);
        await new Promise<void>((r) => window.requestAnimationFrame(() => r()));
      }
      const hostRoot = workspaceRef.current?.getHostRoot();
      const region = hostRoot?.querySelector<HTMLElement>(".canvas-region");
      if (!region) {
        notify(uiText("请先打开一张画板"));
        return;
      }
      const rect = region.getBoundingClientRect();
      const dt = new DataTransfer();
      dt.setData(DESKTOP_FILE_DRAG_MIME, relPath);
      const dropEvent = new DragEvent("drop", {
        bubbles: true,
        cancelable: true,
        clientX: Math.round(rect.left + rect.width * 0.5),
        clientY: Math.round(rect.top + rect.height * 0.45),
        dataTransfer: dt,
      });
      region.dispatchEvent(dropEvent);
    },
    [inTimeline, notify],
  );

  const mountWorkspaceFromBoot = useCallback(
    async (nextBoot: DesktopBootState) => {
      setBoot(nextBoot);
      setUiTheme(nextBoot.uiTheme);
      applyThemeToDom(nextBoot.uiTheme);

      if (!nextBoot.activeWorkspace) {
        setSession(null);
        setWorkspace(null);
        setNoteModal(null);
        setInTimeline(false);
        setTimelineMounted(false);
        document.title = "Youjula Workbench";
        return;
      }

      let timelineDebounce = 0;
      const newSession = await createDesktopWorkspaceSession({
        api,
        descriptor: nextBoot.activeWorkspace,
        secrets: nextBoot.secrets,
        getSettings: () => settingsRef.current,
        getTargetBoardId: () => workspaceRef.current?.active,
        notify,
        onActivateWorkbench: async () => {
          setInTimeline(false);
          window.requestAnimationFrame(() => {
            workspaceRef.current
              ?.getHostRoot()
              ?.querySelector<HTMLElement>(".canvas")
              ?.focus({ preventScroll: true });
          });
        },
        onOpenNoteModal: (rel) => openFileModalByRelPath(rel),
        onTimelineInvalidated: () => {
          window.clearTimeout(timelineDebounce);
          timelineDebounce = window.setTimeout(() => {
            if (inTimelineRef.current) {
              setTimelineRefreshTick((n) => n + 1);
            } else {
              timelineDirtyWhileHiddenRef.current = true;
            }
            setTreeRefreshTick((n) => n + 1);
          }, 180);
        },
      });

      setSettings(newSession.initialSettings);
      applyLanguage(newSession.initialSettings.language);
      setNoteModal(null);
      setInTimeline(false);
      setTimelineMounted(false);
      setTimelineRefreshTick(1);
      setTreeRefreshTick((n) => n + 1);
      setWorkspace(null);
      setSession(newSession);
      document.title = `${nextBoot.activeWorkspace.name} — Youjula Workbench`;
      window.setTimeout(() => {
        if (sessionRef.current === newSession) {
          void newSession.timeline.loadEntries().catch(() => {});
        }
      }, 450);
    },
    [api, applyLanguage, applyThemeToDom, notify, openFileModalByRelPath],
  );

  useEffect(() => {
    void api
      .getBootState()
      .then((initialBoot) => mountWorkspaceFromBoot(initialBoot))
      .catch((err) => {
        setWelcomeError(err instanceof Error ? err.message : String(err));
      });
  }, [api, mountWorkspaceFromBoot]);

  useEffect(() => {
    const suppressBrowserUnloadPrompt = (e: BeforeUnloadEvent) => {
      e.stopImmediatePropagation();
    };
    window.addEventListener("beforeunload", suppressBrowserUnloadPrompt, true);
    return () => window.removeEventListener("beforeunload", suppressBrowserUnloadPrompt, true);
  }, []);

  useEffect(() => {
    return api.onBeforeCloseFlush(async () => {
      const w = workspaceRef.current;
      if (!w) return { ok: true };
      try {
        await w.flush();
        return { ok: !w.hasDirty() };
      } catch {
        return { ok: false };
      }
    });
  }, [api]);

  useEffect(() => {
    return api.onWorkspaceFileChanged((ev) => {
      const cur = sessionRef.current;
      if (!cur) return;
      if (ev.sessionToken && cur.descriptor.sessionToken && ev.sessionToken !== cur.descriptor.sessionToken) {
        return;
      }
      void cur.handleExternalFileChange(ev.kind, ev.path);
      window.clearTimeout(treeDebounceRef.current);
      treeDebounceRef.current = window.setTimeout(() => {
        setTreeRefreshTick((n) => n + 1);
      }, 100);
    });
  }, [api]);

  const flushBeforeSwitch = useCallback(async () => {
    try {
      await workspaceRef.current?.flush();
    } catch {
      // Do not trap user if current workspace directory vanished.
    }
    sessionRef.current?.dispose();
    clearPreviewUrlCache();
    clearLiveSessionStore();
    clearHydratedImageCache();
    clearCopiedCollection();
  }, []);

  const handlePickWorkspace = useCallback(
    async (mode: "create" | "open") => {
      if (busySwitching) return;
      setBusySwitching(true);
      setWelcomeError("");
      try {
        await flushBeforeSwitch();
        const nextBoot = await api.pickAndOpenWorkspace(mode);
        if (nextBoot) {
          await mountWorkspaceFromBoot(nextBoot);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setWelcomeError(msg);
        notify(msg);
      } finally {
        setBusySwitching(false);
      }
    },
    [api, busySwitching, flushBeforeSwitch, mountWorkspaceFromBoot, notify],
  );

  const handleOpenRecentWorkspace = useCallback(
    async (absPath: string) => {
      if (busySwitching) return;
      setBusySwitching(true);
      setWelcomeError("");
      try {
        await flushBeforeSwitch();
        const nextBoot = await api.openWorkspacePath(absPath);
        await mountWorkspaceFromBoot(nextBoot);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setWelcomeError(msg);
        notify(msg);
      } finally {
        setBusySwitching(false);
      }
    },
    [api, busySwitching, flushBeforeSwitch, mountWorkspaceFromBoot, notify],
  );

  const handleCloseToWelcome = useCallback(async () => {
    if (busySwitching) return;
    setBusySwitching(true);
    try {
      await flushBeforeSwitch();
      const nextBoot = await api.closeWorkspace();
      await mountWorkspaceFromBoot(nextBoot);
    } finally {
      setBusySwitching(false);
    }
  }, [api, busySwitching, flushBeforeSwitch, mountWorkspaceFromBoot]);

  const handleRemoveRecent = useCallback(
    async (absPath: string) => {
      const nextBoot = await api.removeRecentWorkspace(absPath);
      setBoot(nextBoot);
    },
    [api],
  );

  const handleChangeUiTheme = useCallback(
    (next: DesktopThemePreference) => {
      setUiTheme(next);
      applyThemeToDom(next);
      void api.setUiTheme(next);
    },
    [api, applyThemeToDom],
  );

  const handleToggleThemeQuick = useCallback(() => {
    handleChangeUiTheme(isDark ? "light" : "dark");
  }, [handleChangeUiTheme, isDark]);

  const handleUpdateSettings = useCallback(
    async (next: YoujulaWorkbenchSettings) => {
      const curSession = sessionRef.current;
      const prevLang = getUiLanguage();
      applyLanguage(next.language);
      if (!curSession) {
        setSettings(next);
        return;
      }
      const saved = await curSession.saveSettings(next);
      setSettings(saved);
      const w = workspaceRef.current;
      if (w && prevLang !== getUiLanguage()) {
        const activeId = w.active;
        const exampleKey = w.state.boards.find((b) => b.id === activeId)?.example;
        if (exampleKey) {
          await w.flush();
          if (w.active === activeId && w.canNavigate()) {
            await createExample(w, renderExampleCover, exampleKey);
          }
        }
      }
    },
    [applyLanguage],
  );

  const handleToggleLanguageQuick = useCallback(() => {
    const nextLang = getUiLanguage() === "zh" ? "en" : "zh";
    void handleUpdateSettings({ ...settingsRef.current, language: nextLang });
  }, [handleUpdateSettings]);

  const handleExportMarkdown = useCallback(
    async (overrideIds?: string[]) => {
      const w = workspaceRef.current;
      const curSession = sessionRef.current;
      if (!w || !curSession || exporting) return;
      if (w.screen !== "canvas") {
        notify(uiText("请先打开一张画板"));
        return;
      }
      const selected =
        overrideIds ?? (w.selected.length ? w.selected : w.cards.map((c) => c.id));
      if (!selected.length) {
        notify(uiText("先添加一张卡片，再导出文稿"));
        return;
      }
      setExporting(true);
      try {
        const result = await execArtifactConvergence({
          w,
          rawSelectionIds: selected,
          anchorEl: w.getHostRoot(),
          notesRootDir: settingsRef.current.notesRootDir,
        });
        if (!result.ok) {
          notify(result.error);
          return;
        }
        if (result.savedPath) {
          setTreeRefreshTick((n) => n + 1);
          notify(tr(`已导出至 ${result.savedPath}`, `Exported to ${result.savedPath}`));
          await openFileModalByRelPath(result.savedPath, "md");
        } else {
          notify(uiText("已导出 Markdown 文稿"));
        }
      } catch {
        notify(uiText("未能导出文稿，请重试"));
      } finally {
        setExporting(false);
      }
    },
    [exporting, notify, openFileModalByRelPath],
  );

  useEffect(() => {
    if (!session || !workspace) return;
    const hostRoot = workspace.getHostRoot();
    if (!hostRoot) return;
    const controller = new AbortController();
    const { signal } = controller;

    hostRoot.addEventListener(
      "yj:frame-ai-action",
      (e) => {
        const detail = (e as CustomEvent<{ frameId: string; mode: string }>).detail;
        if (detail?.mode === "converge") void handleExportMarkdown([detail.frameId]);
      },
      { signal },
    );

    hostRoot.addEventListener(
      "yj:converge-selection",
      () => {
        void handleExportMarkdown();
      },
      { signal },
    );

    window.addEventListener(
      "paste",
      (evt) => {
        if (evt.defaultPrevented || inTimeline) return;
        if (document.querySelector("dialog[open]")) return;
        const w = workspaceRef.current;
        const canvas = hostRoot.querySelector<HTMLElement>(".canvas");
        if (
          !w ||
          !canvas ||
          w.screen !== "canvas" ||
          !w.writable ||
          w.busy ||
          canvas.dataset.linkGeometryActive === "true" ||
          document.getSelection()?.isCollapsed === false
        ) {
          return;
        }
        if (isElementTarget(evt.target) && evt.target.closest(PASTE_PROTECTED_SELECTOR)) {
          return;
        }
        const text = evt.clipboardData?.getData("text/plain") ?? "";
        const files = Array.from(evt.clipboardData?.files ?? []);
        const rect = canvas.getBoundingClientRect();
        const point = computeFlowDropPoint(
          rect.left + rect.width / 2,
          rect.top + rect.height / 2,
          rect,
          w.view,
        );
        const res = dispatchBoardPaste({
          text,
          files,
          point,
          workspace: w,
          clipboardData: evt.clipboardData,
          noteOffset: { x: -150, y: -100 },
          onBatchPlacementCommitted: (newIds) => {
            triggerAiCardShimmer(newIds, hostRoot);
          },
          onSplitCandidateCommitted: (sourceId, expectedBody, splitDrafts) => {
            recordPendingMarkdownSplit(sourceId, expectedBody, splitDrafts);
          },
        });
        if (res.handled) {
          evt.preventDefault();
          evt.stopPropagation();
        }
      },
      { signal },
    );

    window.addEventListener(
      "keydown",
      (evt) => {
        if (evt.defaultPrevented || evt.isComposing) return;
        if (document.querySelector("dialog[open]")) return;

        const mod = evt.ctrlKey || evt.metaKey;
        const key = evt.key.toLowerCase();

        // Global Ctrl+B toggles the Left File Tree Explorer
        if (mod && key === "b" && !evt.shiftKey && !evt.altKey) {
          if (
            !isElementTarget(evt.target) ||
            !evt.target.closest('input,textarea,[contenteditable]:not([contenteditable="false"])')
          ) {
            evt.preventDefault();
            setSidebarOpen((v) => !v);
            return;
          }
        }

        if (evt.key === "Escape") {
          if (inTimeline) {
            if (!escapeTimelineRef.current?.()) {
              setInTimeline(false);
              evt.preventDefault();
            }
            return;
          }
          if (hostRoot.querySelector(".node-dialog, .link-entry")) return;
          if (escapeBoardRef.current?.()) {
            evt.preventDefault();
            return;
          }
          const activeEl = document.activeElement;
          if (
            !activeEl?.closest(INTERACTIVE_SELECTOR) &&
            (workspace.selected.length > 0 || workspace.selectedRelations.length > 0)
          ) {
            workspace.selected = [];
            workspace.selectedRelations = [];
            workspace.notify();
            evt.preventDefault();
          }
          return;
        }

        if (inTimeline) return;
        const canvas = hostRoot.querySelector<HTMLElement>(".canvas");
        if (!canvas || workspace.screen !== "canvas" || canvas.dataset.linkGeometryActive === "true") {
          return;
        }
        if (isElementTarget(evt.target)) {
          if (evt.target.closest(INTERACTIVE_SELECTOR)) return;
          const onDocRoot = evt.target === document.body || evt.target === document.documentElement;
          if (!onDocRoot && !ownsCanvasInput(evt.target, canvas) && !hostRoot.contains(evt.target)) {
            return;
          }
        }
        if (evt.altKey) return;

        if (mod && key === "f" && !evt.shiftKey) {
          evt.preventDefault();
          hostRoot.dispatchEvent(new CustomEvent("yj:open-global-search"));
          return;
        }
        if (mod && key === "e" && evt.shiftKey) {
          evt.preventDefault();
          void handleExportMarkdown();
          return;
        }
        if (mod && key === "g" && !evt.shiftKey) {
          evt.preventDefault();
          void workspace.groupSelection();
          return;
        }
        if (mod && key === "g" && evt.shiftKey) {
          evt.preventDefault();
          canvas.focus({ preventScroll: true });
          void workspace.ungroupSelection();
          return;
        }
        if (mod && key === "d" && !evt.shiftKey) {
          evt.preventDefault();
          void workspace.duplicate();
          return;
        }
        if (mod && key === "z" && !evt.shiftKey) {
          evt.preventDefault();
          void workspace.undo(false);
          return;
        }
        if (mod && (key === "y" || (key === "z" && evt.shiftKey))) {
          evt.preventDefault();
          void workspace.undo(true);
          return;
        }
        if (mod && key === "a" && !evt.shiftKey) {
          evt.preventDefault();
          const hiddenIds = new Set(
            Array.from(canvas.querySelectorAll<HTMLElement>(".react-flow__node.yj-layer-hidden"))
              .map((el) => el.dataset.id)
              .filter((id): id is string => Boolean(id)),
          );
          workspace.selected = workspace.cards
            .filter((c) => !hiddenIds.has(c.id))
            .map((c) => c.id);
          workspace.selectedRelations = [];
          workspace.notify();
          return;
        }
        if (!mod && (evt.key === "Backspace" || evt.key === "Delete")) {
          evt.preventDefault();
          canvas.focus({ preventScroll: true });
          void workspace.remove();
        }
      },
      { signal },
    );

    return () => controller.abort();
  }, [handleExportMarkdown, inTimeline, session, workspace]);

  const shellStyle = computeSurfaceThemeStyle(settings, isDark);

  if (!boot) {
    return (
      <div className="yj-dt-shell youjula-surface" style={shellStyle}>
        <DesktopWindowChrome />
        <div className="yj-dt-loading">{tr("正在启动 Youjula Workbench…", "Starting Youjula Workbench…")}</div>
      </div>
    );
  }

  if (!session || !boot.activeWorkspace) {
    return (
      <div className="yj-dt-shell youjula-surface" style={shellStyle}>
        <DesktopWindowChrome />
        <DesktopWelcome
          appVersion={boot.appVersion}
          isDark={isDark}
          recentWorkspaces={boot.recentWorkspaces}
          busy={busySwitching}
          errorMsg={welcomeError}
          onCreateWorkspace={() => void handlePickWorkspace("create")}
          onOpenWorkspace={() => void handlePickWorkspace("open")}
          onSelectRecent={(p) => void handleOpenRecentWorkspace(p)}
          onRemoveRecent={(p) => void handleRemoveRecent(p)}
          onToggleTheme={handleToggleThemeQuick}
          onToggleLanguage={handleToggleLanguageQuick}
        />
        {toastMsg ? (
          <div className="yj-dt-toast" role="status">
            {toastMsg}
          </div>
        ) : null}
      </div>
    );
  }

  const switchToTimeline = async () => {
    const w = workspaceRef.current;
    const hadDirty = Boolean(w?.hasDirty());
    const neededRefresh = timelineDirtyWhileHiddenRef.current || !timelineMounted;
    timelineDirtyWhileHiddenRef.current = false;
    setTimelineMounted(true);
    if (neededRefresh) {
      setTimelineRefreshTick((n) => n + 1);
    }
    setInTimeline(true);
    if (w) {
      void w
        .flush()
        .then(() => {
          if (hadDirty) {
            setTimelineRefreshTick((n) => n + 1);
          }
        })
        .catch(() => {});
    }
  };

  const switchToBoard = async () => {
    setInTimeline(false);
    window.requestAnimationFrame(() => {
      workspaceRef.current
        ?.getHostRoot()
        ?.querySelector<HTMLElement>(".canvas")
        ?.focus({ preventScroll: true });
    });
  };

  return (
    <div
      className="yj-dt-shell youjula-surface"
      style={shellStyle}
      data-gradient={settings.signatureGradient ? "on" : "off"}
    >
      <DesktopWindowChrome />
      <div className={`yj-dt-body-grid ${sidebarOpen ? "with-sidebar" : ""}`}>
        {sidebarOpen ? (
          <DesktopFileSidebar
            session={session}
            refreshSignal={treeRefreshTick}
            activeFilePath={noteModal?.relPath ?? null}
            onOpenFile={(rel, ext) => void openFileModalByRelPath(rel, ext)}
            onPlaceOnCanvas={(rel) => void placeWorkspaceFileOnCanvas(rel)}
            onNotify={notify}
            header={
              <div className="yj-dt-sidebar-top">
                <DesktopWorkspaceSwitcher
                  descriptor={session.descriptor}
                  recentWorkspaces={boot.recentWorkspaces}
                  onReveal={() => void api.revealInExplorer()}
                  onOpenBackup={() => setSettingsModalTab("backup")}
                  onPickWorkspace={(mode) => void handlePickWorkspace(mode)}
                  onOpenRecent={(p) => void handleOpenRecentWorkspace(p)}
                  onCloseToWelcome={() => void handleCloseToWelcome()}
                />
                <button
                  type="button"
                  className="yj-dt-icon-btn yj-dt-sidebar-collapse"
                  onClick={() => setSidebarOpen(false)}
                  title={tr("收起侧边栏 (Ctrl+B)", "Collapse sidebar (Ctrl+B)")}
                  aria-label={tr("收起侧边栏", "Collapse sidebar")}
                  data-testid="dt-collapse-sidebar"
                >
                  <PanelLeftClose size={16} />
                </button>
              </div>
            }
            footerActions={
              <>
                <button
                  type="button"
                  className="yj-dt-icon-btn"
                  disabled={exporting || !workspace || inTimeline}
                  onClick={() => void handleExportMarkdown()}
                  title={tr("将选中卡片或整张画板导出成 Markdown 文稿 (Ctrl+Shift+E)", "Export Markdown draft (Ctrl+Shift+E)")}
                  aria-label={tr("导出成稿", "Export draft")}
                  data-testid="dt-export-md"
                >
                  <Download size={15} />
                </button>
                <button
                  type="button"
                  className="yj-dt-icon-btn"
                  onClick={() => setSettingsModalTab("backup")}
                  title={tr("数据备份与恢复", "Backup & Restore")}
                  aria-label={tr("数据备份与恢复", "Backup & Restore")}
                  data-testid="dt-open-backup"
                >
                  <Archive size={15} />
                </button>
                <button
                  type="button"
                  className="yj-dt-icon-btn"
                  onClick={handleToggleThemeQuick}
                  title={isDark ? tr("切换浅色模式", "Switch to light mode") : tr("切换深色模式", "Switch to dark mode")}
                  aria-label={isDark ? tr("切换浅色模式", "Switch to light mode") : tr("切换深色模式", "Switch to dark mode")}
                  data-testid="dt-toggle-theme"
                >
                  {isDark ? <Sun size={15} /> : <Moon size={15} />}
                </button>
                <button
                  type="button"
                  className="yj-dt-icon-btn"
                  onClick={() => setSettingsModalTab("general")}
                  title={tr("工作台设置（语言、外观、AI）", "Settings (language, appearance, AI)")}
                  aria-label={tr("工作台设置", "Settings")}
                  data-testid="dt-open-settings"
                >
                  <Settings size={15} />
                </button>
              </>
            }
          />
        ) : null}

        <main className="yj-dt-stage">
          {!sidebarOpen ? (
            <button
              type="button"
              className="yj-dt-sidebar-fab"
              onClick={() => setSidebarOpen(true)}
              title={tr("展开目录侧边栏 (Ctrl+B)", "Open sidebar (Ctrl+B)")}
              aria-label={tr("展开目录侧边栏", "Open sidebar")}
              data-testid="dt-toggle-sidebar"
            >
              <PanelLeft size={17} />
            </button>
          ) : null}
          <div
            className="yj-dt-pane"
            inert={inTimeline}
            style={{ visibility: inTimeline ? "hidden" : "visible" }}
          >
            <ObsidianWorkbenchApp
              key={session.descriptor.path}
              store={session.store}
              settings={settings}
              onUpdateSettings={handleUpdateSettings}
              aiService={session.aiService}
              discussionStore={session.discussionStore}
              timelineService={session.timeline}
              liveBridge={session.liveBridge}
              onOpenTimeline={switchToTimeline}
              onRegisterEscapeHandler={(fn) => {
                escapeBoardRef.current = fn;
              }}
              onReady={(w) => {
                setWorkspace(w);
              }}
              onOpenSourceNote={async (sourceId) => {
                const relPath = session.store.getSourceNotePath(sourceId);
                if (relPath) {
                  await openFileModalByRelPath(relPath, "md");
                }
              }}
            />
          </div>

          {timelineMounted ? (
            <div className="yj-dt-pane" hidden={!inTimeline} inert={!inTimeline}>
              <TimelineApp
                key={`tl:${session.descriptor.path}`}
                service={session.timeline}
                settings={settings}
                refreshSignal={timelineRefreshTick}
                quickCaptureFocusSignal={0}
                onRegisterEscapeHandler={(fn) => {
                  escapeTimelineRef.current = fn;
                }}
                onUpdateSettings={handleUpdateSettings}
                onOpenWorkbench={switchToBoard}
              />
            </div>
          ) : null}
        </main>
      </div>

      {settingsModalTab ? (
        <DesktopSettingsDialog
          workspace={session.descriptor}
          settings={settings}
          uiTheme={uiTheme}
          initialTab={settingsModalTab}
          onChangeUiTheme={handleChangeUiTheme}
          onSaveSettings={handleUpdateSettings}
          onFlushWorkspace={async () => {
            await workspaceRef.current?.flush();
          }}
          onOpenRestoredWorkspace={(absPath) => handleOpenRecentWorkspace(absPath)}
          onRevealWorkspace={() => void api.revealInExplorer()}
          onClose={() => setSettingsModalTab(null)}
        />
      ) : null}

      {noteModal ? (
        <DesktopNoteDialog
          relPath={noteModal.relPath}
          mediaKind={noteModal.mediaKind}
          initialText={noteModal.text}
          fileSize={noteModal.fileSize}
          vaultIndex={session.index}
          store={session.store}
          onSave={async (relPath, nextText) => {
            await session.liveBridge.writeVaultText(relPath, nextText);
            setNoteModal((prev) => (prev ? { ...prev, text: nextText } : null));
            setTreeRefreshTick((n) => n + 1);
            notify(tr("已保存笔记修改", "Saved note changes"));
          }}
          onPlaceOnCanvas={(relPath) => {
            setNoteModal(null);
            void placeWorkspaceFileOnCanvas(relPath);
          }}
          onReveal={(relPath) => void api.revealInExplorer(relPath)}
          onOpenExternal={(relPath) => void api.openInDefaultApp(relPath)}
          onClose={() => setNoteModal(null)}
        />
      ) : null}

      {toastMsg ? (
        <div className="yj-dt-toast" role="status">
          {toastMsg}
        </div>
      ) : null}
    </div>
  );
}

void installTauriDesktopApiIfNeeded().then(() => {
  const appRoot = document.getElementById("app")!;
  createRoot(appRoot).render(<DesktopRootApp />);
});
