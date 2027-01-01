import type { App, Scope, WorkspaceLeaf } from "obsidian";
import { createElement, type ComponentType } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { TimelineAppProps, TimelineService } from "../modules/timeline/index.ts";
import type { YoujulaWorkbenchSettings } from "../shared/index.ts";

export const VIEW_TYPE_TIMELINE = "youjula-timeline";

export interface TimelineHostPlugin {
  settings: YoujulaWorkbenchSettings;
  ensureSettingsLoaded(): Promise<void>;
  updateSettings(next: YoujulaWorkbenchSettings): Promise<void>;
  activateView(expandConsole?: boolean): Promise<void>;
}

export interface TimelineViewDeps {
  app: App;
  leaf: WorkspaceLeaf;
  contentEl: HTMLElement;
  isActive: () => boolean;
  emptyContent: () => void;
  service: TimelineService;
  plugin: TimelineHostPlugin;
  TimelineComponent: ComponentType<TimelineAppProps>;
}

export class TimelineViewController {
  private root: Root | null = null;
  private cancelFocus: (() => void) | null = null;
  private refreshSignal = 0;
  private quickCaptureFocusSignal = 0;
  private closeLightboxHandler: (() => boolean) | null = null;

  constructor(private readonly deps: TimelineViewDeps) {}

  registerEscapeScope(scope: Scope | null | undefined): void {
    scope?.register(null, "Escape", (evt: KeyboardEvent) => this.handleEscape(evt));
  }

  private handleEscape(evt: KeyboardEvent): false | undefined {
    if (!this.deps.isActive()) return undefined;
    if (this.deps.contentEl.ownerDocument.querySelector(".modal-container, .prompt")) return undefined;
    if (this.closeLightboxHandler?.()) {
      evt.preventDefault();
      this.deps.contentEl
        .querySelector<HTMLElement>(".youjula-timeline-root")
        ?.focus({ preventScroll: true });
      return false;
    }
    // Keep focus inside Timeline instead of letting Obsidian's global Escape handler bounce activeLeaf.
    if (this.deps.contentEl.contains(this.deps.contentEl.ownerDocument.activeElement)) {
      return false;
    }
    return undefined;
  }

  bumpRefresh(): void {
    this.refreshSignal++;
    this.render();
  }

  focusQuickCapture(): void {
    this.quickCaptureFocusSignal++;
    this.render();
  }

  render(): void {
    if (!this.root) return;
    this.root.render(
      createElement(this.deps.TimelineComponent, {
        service: this.deps.service,
        settings: this.deps.plugin.settings,
        refreshSignal: this.refreshSignal,
        quickCaptureFocusSignal: this.quickCaptureFocusSignal,
        onUpdateSettings: (next) => this.deps.plugin.updateSettings(next),
        onOpenWorkbench: () => this.deps.plugin.activateView(),
        onRegisterEscapeHandler: (fn) => {
          this.closeLightboxHandler = fn;
        },
      }),
    );
  }

  async open(): Promise<void> {
    await this.deps.plugin.ensureSettingsLoaded();
    this.deps.emptyContent();
    this.root = createRoot(this.deps.contentEl);
    this.render();
    const owner = this.deps.contentEl.win;
    const timer = owner.setTimeout(() => {
      this.cancelFocus = null;
      if (this.deps.isActive()) {
        this.deps.contentEl
          .querySelector<HTMLElement>(".youjula-timeline-root")
          ?.focus({ preventScroll: true });
      }
    }, 60);
    this.cancelFocus = () => owner.clearTimeout(timer);
  }

  async close(): Promise<void> {
    this.cancelFocus?.();
    this.cancelFocus = null;
    this.closeLightboxHandler = null;
    this.root?.unmount();
    this.root = null;
    this.deps.emptyContent();
  }
}
