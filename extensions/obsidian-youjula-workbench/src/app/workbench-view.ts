import type { App, EventRef, Scope, WorkspaceLeaf } from "obsidian";
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  ownsCanvasInput,
} from "../core/domain.ts";
import {
  isElementTarget,
  recordPendingMarkdownSplit,
  triggerAiCardShimmer,
} from "../core/index.ts";
import {
  computeFlowDropPoint,
  dispatchBoardPaste,
} from "../modules/canvas/model.ts";
import type { AiProviderService, DiscussionStore } from "../modules/console/model.ts";
import type { TimelineService } from "../modules/timeline/index.ts";
import type { VaultStore } from "../modules/vault/index.ts";
import {
  activateHostRuntime,
  type HostLiveBridge,
  type YoujulaWorkbenchSettings,
} from "../shared/index.ts";
import { ObsidianWorkbenchApp } from "./AppBridge.tsx";
import type { ObsidianWorkspace } from "./obsidian-workspace.ts";

export const VIEW_TYPE_WORKBENCH = "youjula-workbench";

const INTERACTIVE_SELECTOR =
  'input,textarea,select,button,a,[contenteditable]:not([contenteditable="false"]),[role="textbox"],[role="dialog"],[role="alertdialog"],[role="menu"],[role="menuitem"],.yj-unsorted-tray,.yj-global-search';

export const PASTE_PROTECTED_SELECTOR =
  'input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="textbox"],[role="dialog"],[role="alertdialog"],[role="menu"],[role="menuitem"],.yj-cmd-console,.yj-unsorted-tray,.yj-trash-drawer,.yj-library-pop,.yj-inline-ai-popover,.yj-live-picker,.yj-global-search,[data-yj-popover]';

export interface WorkbenchHostPlugin {
  settings: YoujulaWorkbenchSettings;
  ensureSettingsLoaded(): Promise<void>;
  activateTimelineView(): Promise<void>;
  updateSettings(next: YoujulaWorkbenchSettings): Promise<void>;
  openSourceNote(sourceId: string): Promise<void>;
  createLiveBridge(): HostLiveBridge;
}

export interface WorkbenchViewDeps {
  app: App;
  leaf: WorkspaceLeaf;
  containerEl: HTMLElement;
  contentEl: HTMLElement;
  isActive: () => boolean;
  notifySaveFailure: () => void;
  emptyContent: () => void;
  registerEvent: (ref: EventRef) => void;
  registerWindowKeydown: (
    cb: (evt: KeyboardEvent) => void,
    options?: boolean | AddEventListenerOptions,
  ) => void;
  registerWindowPaste?: (cb: (evt: ClipboardEvent) => void) => void;
  registerContentPointerUp: (cb: (evt: PointerEvent) => void) => void;
  store: VaultStore;
  aiService: AiProviderService;
  discussionStore: DiscussionStore;
  timelineService: TimelineService;
  plugin: WorkbenchHostPlugin;
}

export class WorkbenchViewController {
  private root: Root | null = null;
  private cancelFocus: (() => void) | null = null;
  private workspaceRef: ObsidianWorkspace | null = null;
  private consoleOpenSignal = 0;
  private unsubInitFocus: (() => void) | null = null;
  private initialCanvasFocused = false;
  private escapeOverlayHandler: (() => boolean) | null = null;

  constructor(private readonly deps: WorkbenchViewDeps) {}

  private dispatchCanvasPaste(evt: ClipboardEvent): boolean {
    if (evt.defaultPrevented) return false;
    if (!this.deps.isActive()) return false;
    const w = this.workspaceRef;
    const canvas = this.deps.contentEl.querySelector<HTMLElement>(".canvas");
    if (
      !w ||
      !canvas ||
      w.screen !== "canvas" ||
      !w.writable ||
      w.busy ||
      this.deps.contentEl.ownerDocument.querySelector(".modal-container") ||
      canvas.dataset.linkGeometryActive === "true" ||
      this.deps.contentEl.ownerDocument.getSelection()?.isCollapsed === false
    ) {
      return false;
    }

    const target = evt.target;
    if (isElementTarget(target)) {
      if (target.closest(PASTE_PROTECTED_SELECTOR)) return false;
      const onDocRoot =
        target === this.deps.contentEl.ownerDocument.body || target === this.deps.contentEl.ownerDocument.documentElement;
      if (!onDocRoot && !this.deps.containerEl.contains(target)) {
        return false;
      }
    } else if (target !== this.deps.contentEl.win && target !== this.deps.contentEl.ownerDocument) {
      return false;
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
        triggerAiCardShimmer(newIds, this.deps.contentEl);
      },
      onSplitCandidateCommitted: (sourceId, expectedBody, splitDrafts) => {
        recordPendingMarkdownSplit(sourceId, expectedBody, splitDrafts);
      },
    });
    if (res.handled) {
      evt.preventDefault();
      evt.stopPropagation();
    }
    return res.handled;
  }

  private resolveActiveCanvas(
    evt: KeyboardEvent,
  ): { w: ObsidianWorkspace; canvas: HTMLElement } | null {
    if (evt.defaultPrevented) return null;
    if (!this.deps.isActive()) return null;
    const w = this.workspaceRef;
    const canvas = this.deps.contentEl.querySelector<HTMLElement>(".canvas");
    if (
      !w ||
      !canvas ||
      w.screen !== "canvas" ||
      evt.isComposing ||
      this.deps.contentEl.ownerDocument.querySelector(".modal-container") ||
      canvas.dataset.linkGeometryActive === "true"
    ) {
      return null;
    }
    const target = evt.target;
    if (isElementTarget(target)) {
      if (target.closest(INTERACTIVE_SELECTOR)) return null;
      const inView =
        ownsCanvasInput(target, canvas) || this.deps.containerEl.contains(target);
      const onDocRoot =
        target === this.deps.contentEl.ownerDocument.body || target === this.deps.contentEl.ownerDocument.documentElement;
      if (!inView && !onDocRoot) return null;
    } else if (target !== this.deps.contentEl.win && target !== this.deps.contentEl.ownerDocument) {
      return null;
    }
    return { w, canvas };
  }

  private dispatchCanvasShortcut(evt: KeyboardEvent): boolean {
    const ctx = this.resolveActiveCanvas(evt);
    if (!ctx) return false;
    const { w, canvas } = ctx;
    const mod = evt.ctrlKey || evt.metaKey;
    const key = evt.key.toLowerCase();
    if (evt.altKey) return false;

    if (mod && key === "f" && !evt.shiftKey) {
      const rootEl =
        this.deps.contentEl.querySelector(".youjula-workbench-root") ??
        this.deps.contentEl;
      rootEl.dispatchEvent(new CustomEvent("yj:open-global-search"));
      return true;
    }
    if (mod && key === "e" && evt.shiftKey) {
      if (w.selected.length === 0) return false;
      const rootEl =
        this.deps.contentEl.querySelector(".youjula-workbench-root") ??
        this.deps.contentEl;
      rootEl.dispatchEvent(new CustomEvent("yj:converge-selection"));
      return true;
    }
    if (mod && key === "g" && !evt.shiftKey) {
      void w.groupSelection();
      return true;
    }
    if (mod && key === "g" && evt.shiftKey) {
      canvas.focus({ preventScroll: true });
      void w.ungroupSelection();
      return true;
    }
    if (mod && key === "d" && !evt.shiftKey) {
      void w.duplicate();
      return true;
    }
    if (mod && key === "z" && !evt.shiftKey) {
      void w.undo(false);
      return true;
    }
    if (mod && (key === "y" || (key === "z" && evt.shiftKey))) {
      void w.undo(true);
      return true;
    }
    if (mod && key === "a" && !evt.shiftKey) {
      const hiddenIds = new Set(
        Array.from(
          canvas.querySelectorAll<HTMLElement>(
            ".react-flow__node.yj-layer-hidden",
          ),
        )
          .map((el) => el.dataset.id)
          .filter((id): id is string => Boolean(id)),
      );
      w.selected = w.cards.filter((c) => !hiddenIds.has(c.id)).map((c) => c.id);
      w.selectedRelations = [];
      w.notify();
      return true;
    }
    if (!mod && (evt.key === "Backspace" || evt.key === "Delete")) {
      canvas.focus({ preventScroll: true });
      void w.remove();
      return true;
    }
    return false;
  }

  registerFallbackScope(scope: Scope | null | undefined): void {
    if (!scope) return;
    const guard = (evt: KeyboardEvent): false | undefined => {
      if (evt.defaultPrevented) return false;
      return this.dispatchCanvasShortcut(evt) ? false : undefined;
    };
    for (const key of ["d", "z", "y", "g", "a", "f"]) {
      scope.register(["Mod"], key, guard);
    }
    for (const key of ["z", "g", "e"]) {
      scope.register(["Mod", "Shift"], key, guard);
    }
    scope.register(null, "Backspace", guard);
    scope.register(null, "Delete", guard);
    scope.register(null, "Escape", (evt: KeyboardEvent) => this.handleEscape(evt));
  }

  private handleEscape(evt: KeyboardEvent): false | undefined {
    if (!this.deps.isActive()) return undefined;
    if (this.deps.contentEl.ownerDocument.querySelector(".modal-container, .prompt")) return undefined;
    if (this.deps.contentEl.querySelector(".node-dialog, .link-entry")) {
      return undefined;
    }
    if (evt.defaultPrevented) return false;
    if (this.escapeOverlayHandler?.()) {
      evt.preventDefault();
      this.focusCanvasIfActive(true);
      return false;
    }
    const activeEl = this.deps.contentEl.ownerDocument.activeElement;
    const inInteractive =
      Boolean(activeEl?.closest(INTERACTIVE_SELECTOR));
    if (
      !inInteractive &&
      this.workspaceRef &&
      (this.workspaceRef.selected.length > 0 ||
        this.workspaceRef.selectedRelations.length > 0)
    ) {
      this.workspaceRef.selected = [];
      this.workspaceRef.selectedRelations = [];
      this.workspaceRef.notify();
      evt.preventDefault();
      this.focusCanvasIfActive(true);
      return false;
    }
    // Keep focus inside Workbench instead of letting Obsidian's global Escape handler bounce activeLeaf.
    if (
      this.deps.contentEl.contains(activeEl) ||
      activeEl === this.deps.contentEl.ownerDocument.body ||
      activeEl === this.deps.contentEl.ownerDocument.documentElement
    ) {
      return false;
    }
    return undefined;
  }

  private scheduleFocus(): void {
    this.cancelFocus?.();
    const owner = this.deps.contentEl.win;
    const frame = owner.requestAnimationFrame(() => {
      this.cancelFocus = null;
      this.focusCanvasIfActive();
    });
    this.cancelFocus = () => owner.cancelAnimationFrame(frame);
  }

  private focusCanvasIfActive(force = false): void {
    if (!this.deps.isActive()) return;
    if (this.workspaceRef?.screen !== "canvas") return;
    if (this.deps.contentEl.ownerDocument.querySelector(".modal-container")) return;
    const active = this.deps.contentEl.ownerDocument.activeElement;
    if (!force && active && this.deps.contentEl.contains(active)) return;
    this.deps.contentEl
      .querySelector<HTMLElement>(".canvas")
      ?.focus({ preventScroll: true });
  }

  bumpConsoleOpen(): void {
    this.consoleOpenSignal++;
    this.render();
  }

  render(): void {
    if (!this.root) return;
    this.root.render(
      createElement(ObsidianWorkbenchApp, {
        store: this.deps.store,
        settings: this.deps.plugin.settings,
        aiService: this.deps.aiService,
        discussionStore: this.deps.discussionStore,
        consoleOpenSignal: this.consoleOpenSignal,
        timelineService: this.deps.timelineService,
        onOpenTimeline: () => this.deps.plugin.activateTimelineView(),
        onUpdateSettings: (next) => this.deps.plugin.updateSettings(next),
        onReady: (w) => {
          this.workspaceRef = w;
          w.setHostRootGetter(
            () =>
              this.deps.contentEl.querySelector<HTMLElement>(
                ".youjula-workbench-root",
              ) ?? this.deps.contentEl,
          );
          this.unsubInitFocus?.();
          this.unsubInitFocus = null;
          this.initialCanvasFocused = false;
          if (w.screen === "canvas") {
            this.initialCanvasFocused = true;
            this.scheduleFocus();
          } else {
            this.unsubInitFocus = w.subscribe(() => {
              if (w.screen === "canvas" && !this.initialCanvasFocused) {
                this.initialCanvasFocused = true;
                this.unsubInitFocus?.();
                this.unsubInitFocus = null;
                this.scheduleFocus();
              }
            });
          }
        },
        onOpenSourceNote: (sourceId) => this.deps.plugin.openSourceNote(sourceId),
        liveBridge: this.deps.plugin.createLiveBridge(),
        onRegisterEscapeHandler: (fn) => {
          this.escapeOverlayHandler = fn;
        },
      }),
    );
  }

  async refreshFromStore(): Promise<void> {
    if (this.workspaceRef) {
      await this.workspaceRef.refresh();
    }
  }

  async open(): Promise<void> {
    await this.deps.plugin.ensureSettingsLoaded();
    this.deps.emptyContent();
    this.root = createRoot(this.deps.contentEl);
    this.render();

    this.deps.registerEvent(
      this.deps.app.workspace.on("active-leaf-change", (leaf) => {
        if (leaf === this.deps.leaf) {
          const rootEl = this.deps.contentEl.querySelector<HTMLElement>(
            ".youjula-workbench-root",
          );
          activateHostRuntime(rootEl ?? this.deps.contentEl);
          this.scheduleFocus();
        }
      }),
    );

    this.deps.registerWindowKeydown(
      (evt: KeyboardEvent) => {
        if (this.dispatchCanvasShortcut(evt)) {
          evt.preventDefault();
          evt.stopImmediatePropagation();
        }
      },
      { capture: true },
    );

    this.deps.registerWindowPaste?.((evt: ClipboardEvent) => {
      this.dispatchCanvasPaste(evt);
    });

    this.deps.registerContentPointerUp((evt: PointerEvent) => {
      if (!this.deps.isActive()) return;
      if (this.deps.contentEl.ownerDocument.querySelector(".modal-container")) return;
      if (
        isElementTarget(evt.target) &&
        evt.target.closest(INTERACTIVE_SELECTOR)
      ) {
        return;
      }
      const sel = this.deps.contentEl.ownerDocument.getSelection();
      if (sel && !sel.isCollapsed) return;
      this.deps.contentEl
        .querySelector<HTMLElement>(".canvas")
        ?.focus({ preventScroll: true });
    });

    if (!this.cancelFocus) {
      const owner = this.deps.contentEl.win;
      const timer = owner.setTimeout(() => {
        this.cancelFocus = null;
        this.focusCanvasIfActive();
      }, 80);
      this.cancelFocus = () => owner.clearTimeout(timer);
    }
  }

  async close(): Promise<void> {
    this.cancelFocus?.();
    this.cancelFocus = null;
    this.escapeOverlayHandler = null;
    this.unsubInitFocus?.();
    this.unsubInitFocus = null;
    this.initialCanvasFocused = false;
    const ws = this.workspaceRef;
    this.workspaceRef = null;
    if (ws) {
      try {
        await ws.flush();
      } catch {
        this.deps.notifySaveFailure();
      }
    }
    this.root?.unmount();
    this.root = null;
    ws?.close();
    this.deps.emptyContent();
  }
}
