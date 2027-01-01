import { DEFAULT_SETTINGS, getUiLanguage, normalizeLanguage, resolveUiLanguage, setUiLanguage, tr, uiText } from "../src/shared/index.ts";
import { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { ArrowLeft, BookOpen, Download, Languages, Package, Maximize, Minimize, Moon, PanelsTopLeft, RotateCcw, Sun, X } from "lucide-react";
import { ObsidianWorkbenchApp } from "../src/app/AppBridge.tsx";
import type { ObsidianWorkspace } from "../src/app/obsidian-workspace.ts";
import { createExample, EXAMPLES, isElementTarget } from "../src/core/index.ts";
import { renderExampleCover } from "../src/modules/canvas/example-cover.ts";
import { execArtifactConvergence } from "../src/modules/canvas/artifact-convergence-action.ts";
import { TimelineApp } from "../src/modules/timeline/index.ts";
import { createDemoData } from "./data.ts";
import { DemoLinkCards } from "./link-cards.tsx";

declare const __YJ_DEMO_VERSION__: string;
const version = __YJ_DEMO_VERSION__;
const app = window.document.getElementById("app")!;
const pageDoc = app.ownerDocument;
const initialLanguage = normalizeLanguage(new URL(location.href).searchParams.get("lang"));
function applyLanguage(preference: typeof initialLanguage) {
  const language = resolveUiLanguage(preference, navigator.language);
  setUiLanguage(language);
  pageDoc.documentElement.lang = language === "en" ? "en" : "zh-CN";
  pageDoc.querySelector('meta[name="description"]')?.setAttribute("content", tr(
    "在线体验 Youjula Workbench，一款 Obsidian 画布与高级画板插件。用五个示例练习链接卡、跨画板引用和 Markdown 导出。",
    "Try five whiteboards for Obsidian. Connect link cards, reuse notes across boards and export Markdown with sources.",
  ));
}
applyLanguage(initialLanguage);
const sourceLanguage = getUiLanguage();
const releaseUrl = "https://github.com/Youjula/youjula-workbench/releases/latest";
const projectUrl = "https://github.com/Youjula/youjula-workbench";
type Demo = Awaited<ReturnType<typeof createDemoData>>;
const root = createRoot(app);
let activeWorkspace: ObsidianWorkspace | undefined;

function Guide({ close }: { close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return <dialog ref={ref} className="yj-demo-dialog yj-demo-guide" aria-label={uiText("体验指南")} onClose={close}
    onClick={(e) => { if (e.target === ref.current) close(); }}>
    <section>
      <button aria-label={uiText("关闭指南")} onClick={close}><X size={17}/></button>
      <h2>{uiText("试试把灵感整理成稿")}</h2>
      <p>{uiText("从「切换示例」选一个场景。来回切换时，刚才的修改都会保留。")}</p>
      <ol>
        <li><b>{uiText("收集素材")}</b>{" "}{uiText("在时间轴写一条闪念，或在画布空白处粘贴文字和网址。")}</li>
        <li><b>{uiText("整理画板")}</b>{" "}{uiText("拖动卡片，双击便签编辑。从卡片右侧圆点拖向另一张卡，就能建立连线。")}</li>
        <li><b>{uiText("复用资料")}</b>{" "}{uiText("点放大镜搜「{}」，回车跳转，Shift + 回车引用到当前板。", sourceLanguage === "en" ? "eclipse" : "月食")}</li>
        <li><b>{uiText("带走文稿")}</b>{" "}{uiText("选择卡片后导出 Markdown，未选择时导出整张画板。文稿也会复制到剪贴板。")}</li>
      </ol>
      <p>{uiText("内容只在当前页面内，刷新或重置后清空。体验版不连接你的笔记库，不抓取网页或调用 AI。建议使用电脑体验。")}</p>
      <div className="yj-demo-resources">
        <a href={projectUrl} target="_blank" rel="noopener noreferrer">GitHub · v{version}</a>
        <a href={tr("./canvas.html", "./canvas-en.html")} target="_blank" rel="noopener noreferrer">
          {tr("画板功能介绍", "Feature tour")}
        </a>
        <a href={releaseUrl} target="_blank" rel="noopener noreferrer">
          <Package size={15}/>{tr("下载桌面插件", "Download desktop plugin")}
        </a>
      </div>
    </section>
  </dialog>;
}

function DemoApp({ data, events }: { data: Demo; events: EventTarget }) {
  const { store, liveBridge, timeline } = data;
  const [w, setWorkspace] = useState<ObsidianWorkspace>();
  const [settings, setSettings] = useState({ ...DEFAULT_SETTINGS, language: initialLanguage });
  const [dark, setDark] = useState(pageDoc.body.classList.contains("theme-dark"));
  const [full, setFull] = useState(false);
  const [inTimeline, setTimeline] = useState(false);
  const [visits, setVisits] = useState(0);
  const [guide, setGuide] = useState(false);
  const resetDialog = useRef<HTMLDialogElement>(null);
  const [message, setMessage] = useState("");
  const [exporting, setExporting] = useState(false);
  const timer = useRef<number>(0);
  const escapeBoard = useRef<(() => boolean) | null>(null);
  const escapeTimeline = useRef<(() => boolean) | null>(null);
  const notify = useCallback((text: string) => {
    window.clearTimeout(timer.current);
    setMessage(text);
    timer.current = window.setTimeout(() => setMessage(""), 3500);
  }, []);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const showBoard = useCallback(async () => {
    setTimeline(false);
    window.requestAnimationFrame(() => w?.getHostRoot()?.querySelector<HTMLElement>(".canvas")?.focus({ preventScroll: true }));
  }, [w]);
  const updateSettings = async (next: typeof settings) => {
    setSettings(next);
    if (settings.language === next.language) return;
    const previous = getUiLanguage();
    applyLanguage(next.language);
    const url = new URL(location.href);
    if (next.language === "auto") url.searchParams.delete("lang");
    else url.searchParams.set("lang", next.language);
    history.replaceState(null, "", url);
    if (previous === getUiLanguage() || !w) return;
    const active = w.active;
    const key = w.state.boards.find(b => b.id === active)?.example;
    if (key) {
      await w.flush();
      if (w.active === active && w.canNavigate()) await createExample(w, renderExampleCover, key);
    }
  };
  const download = useCallback(async (ids?: string[]) => {
    if (!w || exporting) return;
    if (w.screen !== "canvas") return notify(uiText("请先打开一张画板"));
    const selected = ids ?? (w.selected.length ? w.selected : w.cards.map((c) => c.id));
    if (!selected.length) return notify(uiText("先添加一张卡片，再导出文稿"));
    setExporting(true);
    try {
      const result = await execArtifactConvergence({
        w, rawSelectionIds: selected, anchorEl: w.getHostRoot(), notesRootDir: settings.notesRootDir,
      });
      if (!result.ok) return notify(result.error);
      if (!result.savedPath) return notify(uiText("未能生成文件，文稿已复制到剪贴板"));
      await liveBridge.openVaultFile(result.savedPath);
      notify(uiText("已导出 Markdown 文稿"));
    } catch {
      notify(uiText("未能导出文稿，请重试"));
    } finally {
      setExporting(false);
    }
  }, [w, exporting, liveBridge, settings.notesRootDir, notify]);

  useEffect(() => {
    const host = w?.getHostRoot();
    if (!host || !w) return;
    const controller = new AbortController();
    const { signal } = controller;
    const focus = () => host.querySelector<HTMLElement>(".canvas")?.focus({ preventScroll: true });
    const openLinkedExample = () => {
      const initial = EXAMPLES.find(item => item.key === location.hash.slice(1));
      if (initial && !w.state.boards.some(b => b.id === w.active && b.example === initial.key &&
          (b.exampleLanguage ?? "zh") === getUiLanguage())) {
        setTimeline(false);
        void createExample(w, renderExampleCover, initial.key).then(focus);
      }
      else focus();
    };
    const updateTitle = () => {
      const active = w.state.boards.find(b => b.id === w.active);
      const title = active?.title || uiText("画板首页");
      if (active?.example && location.hash !== "#" + active.example) {
        const url = new URL(location.href);
        url.hash = active.example;
        history.replaceState(null, "", url);
      }
      pageDoc.title = title + tr(" · Obsidian 画板在线体验 · Youjula Workbench", " · Obsidian canvas demo · Youjula Workbench");
    };
    const ready = () => {
      if (signal.aborted) return;
      window.addEventListener("hashchange", openLinkedExample, { signal });
      let previous = w.active;
      updateTitle();
      signal.addEventListener("abort", w.subscribe(() => {
        if (previous === w.active) return;
        previous = w.active;
        updateTitle();
      }));
      focus();
    };
    if (w.writable) ready();
    else {
      const unsub = w.subscribe(() => {
        if (!w.writable) return;
        unsub();
        window.requestAnimationFrame(ready);
      });
      signal.addEventListener("abort", unsub);
    }
    events.addEventListener("notice", e => notify((e as CustomEvent<string>).detail), { signal });
    events.addEventListener("placed", () => {
      void showBoard();
      void w.refresh().then(() => {
        if (w.active && w.openBoard(w.active)) {
          window.requestAnimationFrame(() => host.querySelector<HTMLButtonElement>(uiText("[aria-label=\"适配全部\"]"))?.click());
        }
      });
    }, { signal });
    pageDoc.addEventListener("fullscreenchange", () => setFull(Boolean(pageDoc.fullscreenElement)), { signal });
    return () => controller.abort();
  }, [w, events, notify, showBoard, settings.language]);

  useEffect(() => {
    const host = w?.getHostRoot();
    if (!host || !w) return;
    const controller = new AbortController();
    const { signal } = controller;
    host.addEventListener("yj:frame-ai-action", (e) => {
      const { frameId, mode } = (e as CustomEvent<{frameId: string; mode: string}>).detail;
      if (mode === "converge") void download([frameId]);
    }, { signal });
    window.addEventListener("keydown", (e) => {
      if (e.defaultPrevented || e.isComposing || pageDoc.querySelector("dialog[open]")) return;
      if (e.key === "Escape") {
        if (inTimeline) {
          if (!escapeTimeline.current?.()) void showBoard();
        } else if (!escapeBoard.current?.() && w.selected.length) {
          w.selected = [];
          w.selectedRelations = [];
          w.notify();
        }
        return;
      }
      if (inTimeline || !(e.metaKey || e.ctrlKey) || e.altKey || w.screen !== "canvas") return;
      if (isElementTarget(e.target) && e.target.closest('input,textarea,select,[contenteditable="true"],[role="dialog"]')) return;
      const key = e.key.toLowerCase();
      if (key === "f" && !e.shiftKey) {
        e.preventDefault();
        host.dispatchEvent(new Event("yj:open-global-search"));
      } else if (key === "e" && e.shiftKey) {
        e.preventDefault();
        void download();
      }
    }, { signal });
    host.addEventListener("keydown", (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k" &&
        !e.isComposing && !e.altKey && !e.shiftKey && w.selected.length &&
        !(isElementTarget(e.target) && e.target.closest("input,textarea,[contenteditable=true]"))) {
        e.preventDefault();
        e.stopPropagation();
        notify(uiText("在线体验版未连接 AI 服务"));
      }
    }, { signal, capture: true });
    return () => controller.abort();
  }, [w, download, inTimeline, showBoard]);

  const toggleFull = async () => {
    try {
      if (pageDoc.fullscreenElement) await pageDoc.exitFullscreen();
      else await pageDoc.documentElement.requestFullscreen();
    } catch { notify(uiText("当前浏览器未允许全屏")); }
  };
  return <>
    <header className="yj-demo-bar">
      <img width="27" height="27" src="./icon.svg" alt=""/>
      <strong>Youjula<span> Workbench</span></strong>
      <a className="yj-demo-badge" href={projectUrl} target="_blank" rel="noopener noreferrer"
        title={tr("在 GitHub 查看源码", "View source on GitHub")}>{uiText("在线体验")} · v{version}</a>
      <span className="yj-demo-note">{uiText("仅本页保存，刷新后重置")}</span>
      <div className="yj-demo-actions">
        {inTimeline
          ? <button aria-label={uiText("返回画板")} onClick={() => void showBoard()}><ArrowLeft/>{uiText("返回画板")}</button>
          : <button className="yj-demo-choose" aria-label={uiText("切换示例")} onClick={() => {
              w?.getHostRoot()?.dispatchEvent(new Event("yj:open-examples"));
            }}><PanelsTopLeft/>{uiText("切换示例")}</button>}
        {!inTimeline && <DemoLinkCards w={w} portalRoot={app}/>}
        <button className="yj-demo-language" aria-label={tr("Switch to English", "切换至简体中文")}
          title={tr("Switch to English", "切换至简体中文")}
          onClick={() => void updateSettings({ ...settings, language: getUiLanguage() === "zh" ? "en" : "zh" })}>
          <Languages/>{tr("EN", "中文")}
        </button>
        <button aria-label={uiText("体验指南")} title={uiText("体验指南")} onClick={() => setGuide(true)}><BookOpen/><span>{uiText("体验指南")}</span></button>
        <button aria-label={uiText("切换主题")} title={dark ? uiText("切换浅色") : uiText("切换深色")}
          onClick={() => setDark(pageDoc.body.classList.toggle("theme-dark"))}>{dark ? <Sun/> : <Moon/>}</button>
        {pageDoc.fullscreenEnabled && <button className="yj-demo-full" aria-label={full ? uiText("退出全屏") : uiText("全屏")}
          title={full ? uiText("退出全屏") : uiText("全屏")} onClick={() => void toggleFull()}>{full ? <Minimize/> : <Maximize/>}</button>}
        <button aria-label={uiText("重置示例")} title={uiText("重置全部示例")} aria-haspopup="dialog"
          onClick={() => resetDialog.current?.showModal()}><RotateCcw/><span>{uiText("重置示例")}</span></button>
        {!inTimeline && <button className="yj-demo-download" aria-label={uiText("导出 Markdown")}
          title={uiText("下载选中卡片或整张画板，并复制文稿")} disabled={exporting || !w}
          onClick={() => void download()}><Download/><span>{uiText("导出 Markdown")}</span></button>}
      </div>
    </header>
    <div className="yj-demo-area">
      <div className="yj-demo-board" inert={inTimeline} style={{ visibility: inTimeline ? "hidden" : "visible" }}>
        <ObsidianWorkbenchApp store={store} timelineService={timeline} liveBridge={liveBridge}
          settings={settings} onUpdateSettings={updateSettings}
          onRegisterEscapeHandler={fn => { escapeBoard.current = fn; }}
          onOpenTimeline={async () => { await w?.flush(); setVisits(n => n + 1); setTimeline(true); }}
          onReady={workspace => { activeWorkspace = workspace; setWorkspace(workspace); }} onOpenSourceNote={async id => {
            const path = store.getSourceNotePath(id);
            if (path) await liveBridge.openVaultFile(path);
          }}/>
      </div>
      {visits > 0 && <div className="yj-demo-timeline" hidden={!inTimeline} inert={!inTimeline}>
        <TimelineApp service={timeline} settings={settings} refreshSignal={visits}
        quickCaptureFocusSignal={0} onRegisterEscapeHandler={fn => { escapeTimeline.current = fn; }}
        onUpdateSettings={updateSettings} onOpenWorkbench={showBoard}/>
      </div>}
    </div>
    {guide && <Guide close={() => setGuide(false)}/>}
    <dialog ref={resetDialog} className="yj-demo-dialog" aria-labelledby="yj-reset-title" aria-describedby="yj-reset-note">
      <section>
        <h2 id="yj-reset-title">{uiText("重置全部示例")}</h2>
        <p id="yj-reset-note">{tr("本页的所有修改和新建内容都会丢失。", "All changes and new content on this page will be lost.")}</p>
        <footer>
          <button type="button" onClick={() => resetDialog.current?.close()}>{uiText("取消")}</button>
          <button type="button" className="yj-demo-reset" onClick={() => location.reload()}>{uiText("重置全部示例")}</button>
        </footer>
      </section>
    </dialog>
    {message && <div className="yj-demo-feedback" role="status">{message}</div>}
  </>;
}

pageDoc.body.classList.toggle("theme-dark", matchMedia("(prefers-color-scheme: dark)").matches);
const events = new EventTarget();
createDemoData({
  initialKey: location.hash.slice(1),
  getTargetBoardId: () => activeWorkspace?.active,
  notify: detail => events.dispatchEvent(new CustomEvent("notice", { detail })),
  onActivateWorkbench: async () => { events.dispatchEvent(new Event("placed")); },
}).then(data => root.render(<DemoApp data={data} events={events}/>)).catch(error => {
  console.error(error);
  root.render(<div className="yj-demo-loading" role="alert">
    <strong>{uiText("无法打开示例，请使用新版浏览器通过 HTTPS 访问。")}</strong>
    <button onClick={() => location.reload()}>{uiText("重新加载")}</button>
  </div>);
});
