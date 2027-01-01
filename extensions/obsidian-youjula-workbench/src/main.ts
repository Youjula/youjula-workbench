import { tr, resolveUiLanguage, setUiLanguage, subscribeUiLanguage, uiText } from "./shared/index.ts";
import { getLanguage, Component, ItemView, MarkdownRenderer, Notice, Plugin, Scope, TFile, WorkspaceLeaf, loadPdfJs, normalizePath } from "obsidian";
import {
  TimelineViewController, VIEW_TYPE_TIMELINE, VIEW_TYPE_WORKBENCH, WorkbenchViewController, YoujulaWorkbenchSettingTab,
  createElectronDouyinFallback, createObsidianHttpFetcher, createProxyAwareAiHttpTransport, createObsidianLiveBridge,
  createObsidianVaultPort, createProxyAwareHostCheck, createVaultLiveWatcher, clearProxyDirectiveCache, destroyHttpAgents,
  type DouyinFallbackController,
} from "./app/index.ts";
import {
  DEFAULT_SETTINGS, clearLiveSessionStore, clearPreviewUrlCache, normalizeSettings,
  type HostLiveBridge, type YoujulaWorkbenchSettings,
} from "./shared/index.ts";
import {
  AiProviderService, DiscussionStore, clearHydratedImageCache,
  hydrateAndMigrateAiSettings, persistAiSecretsAndStrip, resolveSecretStore, stripSecretsForPersist,
} from "./modules/console/index.ts";
import { LEGACY_STATE_PATH, VaultStore } from "./modules/vault/index.ts";
import { clearCopiedCollection } from "./core/domain.ts";
import {
  LinkPreviewService, assertPublicHost, assertPublicUrl, createBuiltinPlatformResolvers, createLinkReadableFetcher,
} from "./modules/link-preview/index.ts";
import { TimelineApp, TimelineService } from "./modules/timeline/index.ts";

export { VIEW_TYPE_TIMELINE, VIEW_TYPE_WORKBENCH } from "./app/index.ts";

class YoujulaWorkbenchView extends ItemView {
  private readonly controller: WorkbenchViewController;

  constructor(
    leaf: WorkspaceLeaf,
    store: VaultStore,
    aiService: AiProviderService,
    discussionStore: DiscussionStore,
    timelineService: TimelineService,
    plugin: YoujulaWorkbenchPlugin,
  ) {
    super(leaf);
    this.controller = new WorkbenchViewController({
      app: this.app,
      leaf: this.leaf,
      isActive: () => this.app.workspace.getActiveViewOfType(YoujulaWorkbenchView) === this,
      notifySaveFailure: () => new Notice(tr("工作台关闭时保存失败，请检查笔记库写入权限和磁盘空间。", "Workbench could not save on close. Check vault permissions and free space."), 10000),
      containerEl: this.containerEl,
      contentEl: this.contentEl,
      emptyContent: () => this.contentEl.empty(),
      registerEvent: (ref) => this.registerEvent(ref),
      registerWindowKeydown: (cb, options) =>
        this.registerViewEvent("keydown", cb, options),
      registerWindowPaste: (cb) => this.registerViewEvent("paste", cb),
      registerContentPointerUp: (cb) =>
        this.registerDomEvent(this.contentEl, "pointerup", cb),
      store,
      aiService,
      discussionStore,
      timelineService,
      plugin,
    });
    this.scope = new Scope(this.app.scope);
    this.controller.registerFallbackScope(this.scope);
  }

  private registerViewEvent<K extends "keydown" | "paste">(
    type: K, listener: (event: WindowEventMap[K]) => void,
    options?: boolean | AddEventListenerOptions,
  ): void {
    let owner = this.contentEl.win;
    const detach = () => owner.removeEventListener(type, listener, options);
    owner.addEventListener(type, listener, options);
    this.register(this.contentEl.onWindowMigrated((next) => {
      detach();
      owner = next;
      owner.addEventListener(type, listener, options);
    }));
    this.register(detach);
  }

  getViewType(): string { return VIEW_TYPE_WORKBENCH; }
  getDisplayText(): string { return uiText("Youjula 工作台"); }
  getIcon(): string { return "layout-grid"; }
  bumpConsoleOpen(): void { this.controller.bumpConsoleOpen(); }
  render(): void { this.controller.render(); }
  refreshFromStore(): Promise<void> { return this.controller.refreshFromStore(); }
  onOpen(): Promise<void> { return this.controller.open(); }
  onClose(): Promise<void> { return this.controller.close(); }
}

class YoujulaTimelineView extends ItemView {
  private readonly controller: TimelineViewController;

  constructor(
    leaf: WorkspaceLeaf,
    service: TimelineService,
    plugin: YoujulaWorkbenchPlugin,
  ) {
    super(leaf);
    this.controller = new TimelineViewController({
      app: this.app,
      leaf: this.leaf,
      contentEl: this.contentEl,
      emptyContent: () => this.contentEl.empty(),
      isActive: () => this.app.workspace.getActiveViewOfType(YoujulaTimelineView) === this,
      service,
      plugin,
      TimelineComponent: TimelineApp,
    });
    this.scope = new Scope(this.app.scope);
    this.controller.registerEscapeScope(this.scope);
  }

  getViewType(): string { return VIEW_TYPE_TIMELINE; }
  getDisplayText(): string { return uiText("Youjula 时间轴"); }
  getIcon(): string { return "calendar-clock"; }
  bumpRefresh(): void { this.controller.bumpRefresh(); }
  focusQuickCapture(): void { this.controller.focusQuickCapture(); }
  render(): void { this.controller.render(); }
  onOpen(): Promise<void> { return this.controller.open(); }
  onClose(): Promise<void> { return this.controller.close(); }
}

export default class YoujulaWorkbenchPlugin extends Plugin {
  private store!: VaultStore;
  private previewService!: LinkPreviewService;
  private douyinFallback: DouyinFallbackController | null = null;
  private aiService!: AiProviderService;
  private discussionStore!: DiscussionStore;
  private timelineService!: TimelineService;
  private statusDocument: Document | null = null;
  private timelineRefreshTimer: number | null = null;
  private liveWatcher: ReturnType<typeof createVaultLiveWatcher> | null = null;
  private settingsReadyPromise: Promise<void> | null = null;
  settings: YoujulaWorkbenchSettings = { ...DEFAULT_SETTINGS };

  createLiveBridge(): HostLiveBridge {
    return createObsidianLiveBridge(this.app, this.store, {
      Component,
      MarkdownRenderer,
      Notice,
      TFile,
      normalizePath,
      loadPdfJs,
    });
  }

  ensureSettingsLoaded(): Promise<void> {
    return this.settingsReadyPromise ?? Promise.resolve();
  }

  async onload(): Promise<void> {
    this.settings = { ...DEFAULT_SETTINGS };
    setUiLanguage(resolveUiLanguage("auto", getLanguage()));

    const statePath = normalizePath(
      `${this.app.vault.configDir}/plugins/${this.manifest.id}/state.json`,
    );
    const discussionsDir = normalizePath(
      `${this.app.vault.configDir}/plugins/${this.manifest.id}/discussions`,
    );
    const vaultPort = createObsidianVaultPort(this);
    this.store = new VaultStore(vaultPort, {
      statePath,
      legacyStatePath: LEGACY_STATE_PATH,
      notesRootDir: this.settings.notesRootDir,
      attachmentsDir: this.settings.attachmentsDir,
    });
    this.aiService = new AiProviderService({
      httpTransport: createProxyAwareAiHttpTransport(),
    });
    this.discussionStore = new DiscussionStore(vaultPort, discussionsDir);
    const proxyAwareHostCheck = createProxyAwareHostCheck(assertPublicHost);
    this.douyinFallback = createElectronDouyinFallback({
      assertHost: proxyAwareHostCheck,
    });
    const httpFetcher = createObsidianHttpFetcher({ assertPublicUrl, assertPublicHost });
    this.previewService = new LinkPreviewService({
      fetcher: httpFetcher,
      hostCheck: proxyAwareHostCheck,
      store: this.store,
      platforms: createBuiltinPlatformResolvers({
        douyinBrowserFallback: this.douyinFallback.fallback,
      }),
      timeoutMs: 35000,
      maxConcurrent: 6,
      maxQueueSize: 32,
    });
    this.store.setLinkPreviewResolver((url, opts) =>
      this.previewService.preview(url, opts),
    );
    this.store.setLinkReadableResolver(
      createLinkReadableFetcher({ fetcher: httpFetcher, hostCheck: proxyAwareHostCheck }),
    );

    this.timelineService = new TimelineService({
      app: this.app,
      store: this.store,
      getSettings: () => this.settings,
      onActivateWorkbench: () => this.activateView(),
      onRefreshWorkbench: () => this.refreshWorkbenchViews(),
      notify: (msg) => { new Notice(msg); },
    });

    this.addSettingTab(new YoujulaWorkbenchSettingTab(this.app, this));

    const scheduleTimelineRefresh = () => {
      if (this.timelineRefreshTimer) {
        window.clearTimeout(this.timelineRefreshTimer);
      }
      this.timelineRefreshTimer = window.setTimeout(() => {
        for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_TIMELINE)) {
          if (leaf.view instanceof YoujulaTimelineView) {
            leaf.view.bumpRefresh();
          }
        }
      }, 250);
    };

    this.store.setPathInvalidator((path) => {
      this.timelineService.invalidatePath(path);
      scheduleTimelineRefresh();
    });

    const isRelevantTimelinePath = (path: string): boolean => {
      const norm = normalizePath(path);
      const lower = norm.toLowerCase();
      if (!lower.endsWith(".md")) return false;
      const dailyPrefix = normalizePath(this.settings.dailyNotesDir)
        .replace(/^\/+|\/+$/g, "")
        .toLowerCase();
      if (dailyPrefix && lower.startsWith(`${dailyPrefix}/`)) return true;
      const notesPrefix = normalizePath(this.settings.notesRootDir)
        .replace(/^\/+|\/+$/g, "")
        .toLowerCase();
      if (notesPrefix && lower.startsWith(`${notesPrefix}/`)) return true;
      return this.store.hasTrackedSourcePath(norm);
    };

    this.liveWatcher = createVaultLiveWatcher(this.app, this.store, {
      TFile,
      normalizePath,
    });
    this.registerEvent(
      this.app.vault.on("rename", (file, oldPath) => {
        if (file instanceof TFile) {
          this.liveWatcher?.handleRename(file, oldPath);
          const hitOld = isRelevantTimelinePath(oldPath);
          const hitNew = file.extension === "md" && isRelevantTimelinePath(file.path);
          void this.store.handleExternalRename(oldPath, file.path);
          if (hitOld || hitNew) {
            if (hitOld) this.timelineService.invalidatePath(oldPath);
            if (hitNew) this.timelineService.invalidatePath(file.path);
            scheduleTimelineRefresh();
          }
        }
      }),
    );

    this.registerEvent(
      this.app.vault.on("create", (file) => {
        this.liveWatcher?.handleCreate(file);
        if (
          file instanceof TFile &&
          file.extension === "md" &&
          isRelevantTimelinePath(file.path)
        ) {
          this.timelineService.invalidatePath(file.path);
          scheduleTimelineRefresh();
        }
      }),
    );

    this.registerEvent(
      this.app.vault.on("modify", (file) => {
        this.liveWatcher?.handleModify(file);
        if (
          file instanceof TFile &&
          file.extension === "md" &&
          isRelevantTimelinePath(file.path)
        ) {
          this.timelineService.invalidatePath(file.path);
          scheduleTimelineRefresh();
        }
      }),
    );

    this.registerEvent(
      this.app.vault.on("delete", (file) => {
        this.liveWatcher?.handleDelete(file);
        if (
          file instanceof TFile &&
          file.extension === "md" &&
          isRelevantTimelinePath(file.path)
        ) {
          this.timelineService.invalidatePath(file.path);
          scheduleTimelineRefresh();
        }
      }),
    );

    this.registerView(
      VIEW_TYPE_WORKBENCH,
      (leaf) =>
        new YoujulaWorkbenchView(
          leaf,
          this.store,
          this.aiService,
          this.discussionStore,
          this.timelineService,
          this,
        ),
    );

    this.registerView(
      VIEW_TYPE_TIMELINE,
      (leaf) => new YoujulaTimelineView(leaf, this.timelineService, this),
    );

    const syncStatusBar = () => {
      const active = this.app.workspace.getActiveViewOfType(YoujulaWorkbenchView);
      const current = active?.contentEl.ownerDocument ?? null;
      if (this.statusDocument !== current) this.statusDocument?.body.classList.remove("yj-workbench-active");
      current?.body.classList.add("yj-workbench-active");
      this.statusDocument = current;
    };
    this.registerEvent(this.app.workspace.on("active-leaf-change", syncStatusBar));
    this.registerEvent(this.app.workspace.on("layout-change", () => syncStatusBar()));
    this.app.workspace.onLayoutReady(() => syncStatusBar());
    syncStatusBar();

    const shortcuts = [
      ["open-workbench", "打开 Youjula 工作台", () => void this.activateView(), "layout-grid"],
      ["open-youjula-console", "打开 Youjula AI 控制台", () => void this.activateView(true)],
      ["open-youjula-timeline", "打开 Youjula 时间轴", () => void this.activateTimelineView(), "calendar-clock"],
      ["quick-capture-timeline", "快速记录一条时间轴闪念", () => void this.activateTimelineView(true)],
    ] as const;
    for (const [id, label, callback, icon] of shortcuts) {
      const ribbon = icon ? this.addRibbonIcon(icon, uiText(label), callback) : null;
      const command = this.addCommand({ id, name: uiText(label), callback });
      this.register(subscribeUiLanguage(() => {
        command.name = uiText(label);
        ribbon?.setAttribute("aria-label", command.name);
      }));
    }

    this.settingsReadyPromise = (async () => {
      const saved = (await this.loadData()) as Partial<YoujulaWorkbenchSettings> | null;
      const normalized = normalizeSettings(saved);
      const { settings: ai, migratedPlaintext } = hydrateAndMigrateAiSettings(normalized.ai, resolveSecretStore(this.app));
      this.settings = { ...normalized, ai };
      setUiLanguage(resolveUiLanguage(normalized.language, getLanguage()));
      if (migratedPlaintext) await this.saveData({ ...this.settings, ai: stripSecretsForPersist(ai) });
      this.store.updateDirectories(
        this.settings.notesRootDir,
        this.settings.attachmentsDir,
      );
      this.timelineService.invalidateAll();
    })();
    await this.settingsReadyPromise;
  }

  onunload(): void {
    clearCopiedCollection();
    this.statusDocument?.body.classList.remove("yj-workbench-active");
    this.statusDocument = null;
    this.settingsReadyPromise = null;
    this.liveWatcher?.dispose();
    this.liveWatcher = null;
    if (this.timelineRefreshTimer) {
      window.clearTimeout(this.timelineRefreshTimer);
      this.timelineRefreshTimer = null;
    }
    void this.douyinFallback?.dispose().catch(() => {});
    this.douyinFallback = null;
    clearPreviewUrlCache();
    clearHydratedImageCache();
    clearLiveSessionStore();
    clearProxyDirectiveCache();
    destroyHttpAgents();
    this.store.dispose();
    void this.store.flushPendingSave().catch(() => {
      new Notice(tr("工作台卸载时保存失败，请检查笔记库写入权限和磁盘空间。", "Workbench could not save on unload. Check vault permissions and free space."), 10000);
    });
  }

  async updateSettings(next: YoujulaWorkbenchSettings): Promise<void> {
    const prevNotesDir = this.settings.notesRootDir;
    const prevAttachmentsDir = this.settings.attachmentsDir;
    const prevDailyDir = this.settings.dailyNotesDir;
    const normalized = normalizeSettings(next);
    const { hydrated, persisted } = persistAiSecretsAndStrip(this.settings.ai, normalized.ai, resolveSecretStore(this.app));
    this.settings = { ...normalized, ai: hydrated };
    setUiLanguage(resolveUiLanguage(normalized.language, getLanguage()));
    const savePromise = this.saveData({ ...this.settings, ai: persisted });
    const storeDirsChanged =
      this.settings.notesRootDir !== prevNotesDir ||
      this.settings.attachmentsDir !== prevAttachmentsDir;
    const timelineDirsChanged =
      storeDirsChanged || this.settings.dailyNotesDir !== prevDailyDir;
    if (storeDirsChanged) {
      this.previewService.clearCache();
      this.store.updateDirectories(
        this.settings.notesRootDir,
        this.settings.attachmentsDir,
      );
    }
    if (timelineDirsChanged) {
      this.timelineService.invalidateAll();
    }
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_WORKBENCH)) {
      if (leaf.view instanceof YoujulaWorkbenchView) {
        leaf.view.render();
      }
    }
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_TIMELINE)) {
      if (leaf.view instanceof YoujulaTimelineView) {
        leaf.view.bumpRefresh();
      }
    }
    await savePromise;
  }

  async refreshWorkbenchViews(): Promise<void> {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_WORKBENCH)) {
      if (leaf.view instanceof YoujulaWorkbenchView) {
        await leaf.view.refreshFromStore();
      }
    }
  }

  async openSourceNote(sourceId: string): Promise<void> {
    const notePath = await this.store.ensureSourceNote(sourceId);
    if (!notePath) {
      new Notice(uiText("未找到对应资料笔记"));
      return;
    }
    const normalized = normalizePath(notePath);
    const file = this.app.vault.getAbstractFileByPath(normalized);
    if (!(file instanceof TFile)) {
      await this.createLiveBridge().openVaultFile(normalized);
      return;
    }
    const leaf = this.app.workspace.getLeaf("tab");
    await leaf.openFile(file);
    await this.app.workspace.revealLeaf(leaf);
  }

  async activateView(expandConsole = false): Promise<void> {
    await this.ensureSettingsLoaded();
    const { workspace } = this.app;
    let leaf = workspace.getLeavesOfType(VIEW_TYPE_WORKBENCH)[0];
    if (!leaf) {
      leaf = workspace.getLeaf("tab");
      await leaf.setViewState({ type: VIEW_TYPE_WORKBENCH, active: true });
    }
    workspace.setActiveLeaf(leaf, { focus: true });
    await workspace.revealLeaf(leaf);
    if (expandConsole && leaf.view instanceof YoujulaWorkbenchView) {
      leaf.view.bumpConsoleOpen();
    }
  }

  async activateTimelineView(focusComposer = false): Promise<void> {
    await this.ensureSettingsLoaded();
    const { workspace } = this.app;
    let leaf = workspace.getLeavesOfType(VIEW_TYPE_TIMELINE)[0];
    if (!leaf) {
      leaf = workspace.getLeaf("tab");
      await leaf.setViewState({ type: VIEW_TYPE_TIMELINE, active: true });
    }
    workspace.setActiveLeaf(leaf, { focus: true });
    await workspace.revealLeaf(leaf);
    if (focusComposer && leaf.view instanceof YoujulaTimelineView) {
      leaf.view.contentEl.win.setTimeout(() => {
        if (leaf.view instanceof YoujulaTimelineView) {
          leaf.view.focusQuickCapture();
        }
      }, 60);
    }
  }
}
