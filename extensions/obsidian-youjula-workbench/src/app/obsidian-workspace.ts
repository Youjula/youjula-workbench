import { uiText } from "../shared/index.ts";
import {
  Workspace,
  type Card,
  type Placement,
  type Relation,
  type View,
  type ViewportHost,
} from "../core/index.ts";
import { getLocalStorage, hostViewportHeight, hostViewportWidth } from "../shared/index.ts";
import { ensureStarterBoard, type VaultStore } from "../modules/vault/index.ts";
import { computeBoardFitViewport } from "./board-viewport.ts";
import { pickInitialBoardId, viewsShallowEqual, writeLastBoardId } from "./workspace-view-helpers.ts";

/**
 * Obsidian-backed Workspace subclass routing all API calls to VaultStore and
 * adapting lock/startup behavior to an Obsidian ItemView tab.
 */
export class ObsidianWorkspace extends Workspace implements ViewportHost {
  private viewportListeners = new Set<() => void>();
  private viewportTick = 0;
  private suppressNotify = false;
  private pendingViewDirty = false;
  private pendingViewsById = new Map<
    string,
    { boardId: string; viewId: string; view: View }
  >();
  private viewSavePromise: Promise<void> | null = null;
  private hostRootGetter: (() => HTMLElement | null) | null = null;
  viewportSyncNonce = 0;

  setHostRootGetter(getter: (() => HTMLElement | null) | null) { this.hostRootGetter = getter; }
  getHostRoot(): HTMLElement | null { return this.hostRootGetter?.() ?? null; }
  private cachedRelations: {
    relations: Relation[];
    active: string;
    result: Relation[];
  } | null = null;
  private cachedGesturePlacements: {
    placements: Placement[];
    geometryGeneration: number;
    queueLen: number;
    queueHead: unknown;
    result: Placement[];
  } | null = null;
  private cachedCards: {
    boards: Workspace["state"]["boards"];
    placements: Placement[];
    sources: Workspace["state"]["sources"];
    versions: Workspace["state"]["versions"];
    active: string;
    geometryGeneration: number;
    queueLen: number;
    queueHead: unknown;
    result: Card[];
  } | null = null;

  constructor(private readonly store: VaultStore) {
    super();
  }

  override get gesturePlacements(): Placement[] {
    const queue = (this as unknown as { layoutQueue?: unknown[] }).layoutQueue ?? [];
    const queueLen = queue.length;
    const queueHead = queue[0];
    const placements = this.state.placements;
    const gen = this.geometryGeneration;
    const cached = this.cachedGesturePlacements;
    if (
      cached &&
      cached.placements === placements &&
      cached.geometryGeneration === gen &&
      cached.queueLen === queueLen &&
      cached.queueHead === queueHead
    ) {
      return cached.result;
    }
    const result = super.gesturePlacements;
    this.cachedGesturePlacements = {
      placements,
      geometryGeneration: gen,
      queueLen,
      queueHead,
      result,
    };
    return result;
  }

  override get cards(): Card[] {
    const queue = (this as unknown as { layoutQueue?: unknown[] }).layoutQueue ?? [];
    const queueLen = queue.length;
    const queueHead = queue[0];
    const { boards, placements, sources, versions } = this.state;
    const active = this.active;
    const gen = this.geometryGeneration;
    const cached = this.cachedCards;
    if (
      cached &&
      cached.boards === boards &&
      cached.placements === placements &&
      cached.sources === sources &&
      cached.versions === versions &&
      cached.active === active &&
      cached.geometryGeneration === gen &&
      cached.queueLen === queueLen &&
      cached.queueHead === queueHead
    ) {
      return cached.result;
    }
    const result = super.cards;
    this.cachedCards = {
      boards,
      placements,
      sources,
      versions,
      active,
      geometryGeneration: gen,
      queueLen,
      queueHead,
      result,
    };
    return result;
  }

  override get relations(): Relation[] {
    const relations = this.state.relations;
    const active = this.active;
    const cached = this.cachedRelations;
    if (
      cached &&
      cached.relations === relations &&
      cached.active === active
    ) {
      return cached.result;
    }
    const result = super.relations;
    this.cachedRelations = { relations, active, result };
    return result;
  }

  override notify() {
    if (this.suppressNotify) return;
    super.notify();
  }

  subscribeViewport = (fn: () => void) => {
    this.viewportListeners.add(fn);
    return () => {
      this.viewportListeners.delete(fn);
    };
  };

  viewportVersion = () => this.viewportTick;

  private emitViewport() {
    this.viewportTick++;
    this.viewportListeners.forEach((f) => f());
  }

  override previewView(view: Partial<View>) {
    const next = { ...this.view, ...view };
    if (viewsShallowEqual(next, this.view)) return;
    this.view = next;
    if (this.active) {
      this.pendingViewDirty = true;
    }
    this.notify();
  }

  /**
   * Update viewport coordinates in memory during pan/zoom without calling `this.notify()`
   * or dirtying global save status, preventing UI flicker during canvas motion.
   */
  previewViewportSilent(v: { x: number; y: number; zoom: number }) {
    if (
      Math.abs(v.x - this.view.x) < 1e-4 &&
      Math.abs(v.y - this.view.y) < 1e-4 &&
      Math.abs(v.zoom - this.view.zoom) < 1e-4
    ) {
      return;
    }
    this.view = { ...this.view, x: v.x, y: v.y, zoom: v.zoom };
    if (this.active) {
      this.pendingViewDirty = true;
    }
    this.emitViewport();
  }

  /**
   * Persist viewport/panel layout silently via VaultStore's fast `view.set` path
   * without setting `busy`/`pending` or broadcasting full-tree `notify()`.
   */
  override async saveView() {
    if (!this.active || !this.writable || !this.pendingViewDirty) return;
    const boardId = this.active;
    const viewId = this.view.id || `${this.device}_${boardId}`;
    const snapshotView: View = {
      ...this.view,
      id: viewId,
      boardId,
    };
    this.pendingViewDirty = false;
    this.pendingViewsById.set(viewId, {
      boardId,
      viewId,
      view: snapshotView,
    });
    if (this.viewSavePromise) {
      await this.viewSavePromise;
      return;
    }
    const drain = async () => {
      await this.store.ensureLoaded();
      while (this.pendingViewsById.size > 0) {
        const nextKey = this.pendingViewsById.keys().next().value;
        if (nextKey === undefined) break;
        const pending = this.pendingViewsById.get(nextKey)!;
        this.pendingViewsById.delete(nextKey);
        if (!this.store.hasBoard(pending.boardId)) continue;
        const currentRev = this.store.getViewRevision(pending.viewId);
        const res = await this.store.execute({
          commandId: crypto.randomUUID(),
          generation: 1,
          expected: { [`view:${pending.viewId}`]: currentRev },
          action: { type: "view.set", view: pending.view },
        });
        if (res.status === "committed") {
          const nextRev =
            res.revisions[`view:${pending.viewId}`] ?? currentRev + 1;
          const storedView: View = { ...pending.view, revision: nextRev };
          if (
            this.active === pending.boardId &&
            (!this.view.id || this.view.id === pending.viewId)
          ) {
            this.view = { ...this.view, id: pending.viewId, revision: nextRev };
          }
          const idx = this.state.views.findIndex(
            (v) => v.id === pending.viewId,
          );
          if (idx >= 0) {
            this.state.views[idx] = storedView;
          } else {
            this.state.views.push(storedView);
          }
        }
      }
    };
    const promise = drain().finally(() => {
      if (this.viewSavePromise === promise) {
        this.viewSavePromise = null;
      }
    });
    this.viewSavePromise = promise;
    await promise;
  }

  /**
   * Imperatively move/zoom the uncontrolled React Flow instance (for zoom pills / reset).
   */
  setViewportImperative(patch: Partial<Pick<View, "x" | "y" | "zoom">>) {
    this.previewView(patch);
    this.viewportSyncNonce++;
    this.emitViewport();
  }

  private syncBoardViewport(id: string, hadSavedView: boolean, prevPanel: View["panel"] | null) {
    if (id && !hadSavedView) {
      if (prevPanel) this.view.panel = prevPanel;
      const items = this.state.placements.filter((p) => p.boardId === id);
      if (items.length > 0) {
        const rootEl = this.getHostRoot();
        const docked = prevPanel && !prevPanel.collapsed && prevPanel.mode !== "float";
        const canvasWidth = docked && rootEl?.querySelector<HTMLElement>(".canvas-region")?.clientWidth;
        const vw = canvasWidth || (typeof window !== "undefined" ? hostViewportWidth(rootEl) : 1280);
        const vh = typeof window !== "undefined" ? hostViewportHeight(rootEl) : 800;
        const fit = computeBoardFitViewport(items, vw, vh, this.state.boards.some(b => b.id === id && !!b.example));
        if (fit) Object.assign(this.view, fit);
      }
    }
    this.pendingViewDirty = false;
    this.viewportSyncNonce++;
    this.emitViewport();
  }

  protected override onActiveBoardFallback(id: string, hadSavedView: boolean, prevPanel: View["panel"]) {
    writeLastBoardId(this.workspaceId, this.state.boards, id);
    this.syncBoardViewport(id, hadSavedView, prevPanel);
  }

  override switchBoard(id: string) {
    if (this.active && this.active !== id && this.pendingViewDirty) {
      void this.saveView();
    }
    const prevPanel = this.active ? { ...this.view.panel } : null;
    const hadSavedView = this.state.views.some((v) => v.id === this.device + "_" + id);
    super.switchBoard(id);
    writeLastBoardId(this.workspaceId, this.state.boards, id);
    this.syncBoardViewport(id, hadSavedView, prevPanel);
  }

  override async flush() {
    await super.flush();
    await this.saveView();
    await this.store.flushPendingSave();
  }

  private pruneHistoryCommands(commandIds?: readonly string[]): void {
    if (!commandIds?.length) return;
    const drop = new Set(commandIds);
    this.history = this.history.filter((id) => !drop.has(id));
    this.redoIds = this.redoIds.filter((id) => !drop.has(id));
  }

  private ownCmdIds = new Set<string>();
  private ownTrashDepth = 0;
  ownsMutation(info: { actionType: string; commandId?: string }): boolean {
    return Boolean((info.commandId && this.ownCmdIds.has(info.commandId)) || (this.ownTrashDepth > 0 && (info.actionType === "trash.restore" || info.actionType === "trash.empty")));
  }

  override async api<T = unknown>(path: string, body?: unknown): Promise<T> {
    if (!path.includes("?") && !path.includes("#")) {
      if (path === "state" && body === undefined) { await this.store.ensureLoaded(); return this.store.snapshot() as T; }
      if (path === "session" && body === undefined) return (await this.store.getSessionInfo()) as T;
      if (path === "attachments" && body === undefined) { await this.store.ensureLoaded(); return this.store.listAttachments() as T; }
      if (path === "commands" && body !== undefined) {
        const cid = typeof (body as { commandId?: unknown })?.commandId === "string" ? (body as { commandId: string }).commandId : "";
        if (cid) this.ownCmdIds.add(cid);
        const res = await this.store.executeCommandDirect(body).finally(() => { if (cid) this.ownCmdIds.delete(cid); });
        if (res.status >= 400) {
          const errPayload = res.payload as { error?: string } | null;
          throw Error(errPayload?.error ?? "Request failed");
        }
        return res.payload as T;
      }
      if (path.startsWith("commands/") && body === undefined) return (await this.store.getCommandResult(path.slice("commands/".length))) as T;
      if (path === "trash" && body === undefined) return (await this.store.listTrash()) as T;
      if (path === "trash/restore" && body !== undefined) {
        const req = body as { trashId?: string; fallbackBoardId?: string };
        if (typeof req.trashId !== "string" || !req.trashId) throw Error(uiText("缺少垃圾桶条目 ID"));
        this.ownTrashDepth++;
        const res = await this.store.restoreTrash(req.trashId, req.fallbackBoardId).finally(() => { this.ownTrashDepth--; });
        this.pruneHistoryCommands(res.invalidatedCommandIds);
        this.trashGeneration++;
        await this.refresh();
        return res as T;
      }
      if (path === "trash/empty" && body !== undefined) {
        const req = body as { trashOrphanNotes?: boolean; deleteSubBoards?: boolean };
        this.ownTrashDepth++;
        const res = await this.store.emptyTrash({ trashOrphanNotes: req?.trashOrphanNotes === true, deleteSubBoards: req?.deleteSubBoards === true }).finally(() => { this.ownTrashDepth--; });
        this.pruneHistoryCommands(res.purgedCommandIds);
        if (res.clearedCount > 0) this.trashGeneration++;
        if (req?.trashOrphanNotes === true || req?.deleteSubBoards === true || (res.deletedBoardIds?.length ?? 0) > 0) {
          await this.refresh();
        } else if (res.clearedCount > 0 || res.purgedCommandIds?.length) {
          this.notify();
        }
        return res as T;
      }
    }
    const response = await this.store.handleFetch(
      "/api/" + path,
      body === undefined
        ? { method: "GET" }
        : {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          },
    );
    const data: unknown = await response.json();
    if (!response.ok) {
      const msg = data && typeof data === "object" && "error" in data ? data.error : undefined;
      throw Error(typeof msg === "string" ? msg : "Request failed");
    }
    return data as T;
  }

  override captureImport(x = 160, y = 180, imageOnly = false) {
    const base = super.captureImport(x, y, imageOnly);
    if (!base) return undefined;
    const placements = this.gesturePlacements.filter(
      (p) => p.boardId === base.boardId && !p.frame,
    );
    const cardW = 360;
    const cardH = 260;
    const gap = 24;
    const overlaps = (cx: number, cy: number) =>
      placements.some(
        (p) =>
          !(
            cx + cardW + gap <= p.x ||
            cx >= p.x + p.w + gap ||
            cy + cardH + gap <= p.y ||
            cy >= p.y + p.h + gap
          ),
      );
    if (!overlaps(base.x, base.y)) {
      return base;
    }
    const maxRight = placements.reduce((m, p) => Math.max(m, p.x + p.w), base.x);
    const minTop = placements.reduce((m, p) => Math.min(m, p.y), base.y);
    const candidates: Array<{ x: number; y: number }> = [];
    for (let step = 1; step <= 8; step++) {
      candidates.push({ x: base.x + step * 40, y: base.y + step * 40 });
    }
    for (let row = 0; row < 4; row++) {
      for (let col = 0; col < 4; col++) {
        candidates.push({
          x: Math.round(maxRight + 40 + col * (cardW + gap)),
          y: Math.round(minTop + row * (cardH + gap)),
        });
      }
    }
    const free = candidates.find((c) => !overlaps(c.x, c.y));
    return free
      ? { ...base, x: free.x, y: free.y }
      : { ...base, x: Math.round(maxRight + 40), y: Math.round(minTop) };
  }

  override async uploadAttachment(
    bytes: Uint8Array,
    name: string,
  ): Promise<{ id: string }> {
    const meta = await this.store.putAttachment(bytes, name.slice(0, 200));
    return { id: meta.id };
  }

  override async init() {
    try {
      await this.store.reload();
      await ensureStarterBoard(this.store);
      this.token = this.store.token;
      this.workspaceId = this.store.workspaceId;
      this.device = "obsidian-" + this.store.workspaceId.slice(0, 8);
      try {
        const draftPrefix = `workbench-draft:${this.workspaceId}:`;
        const answerKey = `workbench-answer:${this.workspaceId}`;
        const storage = getLocalStorage();
        for (let i = (storage?.length ?? 0) - 1; storage && i >= 0; i--) {
          const k = storage.key(i);
          if (k && (k.startsWith(draftPrefix) || k === answerKey)) {
            storage.removeItem(k);
          }
        }
      } catch {
        // Legacy drafts are optional. A blocked preferences store must not block the vault.
      }
      await this.refresh();
      const firstBoardId = pickInitialBoardId(this.workspaceId, this.state.boards);
      if (firstBoardId) {
        this.switchBoard(firstBoardId);
        if (!this.state.views.some((v) => v.id === this.device + "_" + firstBoardId)) {
          const rootEl = this.getHostRoot();
          const width = hostViewportWidth(rootEl);
          const height = hostViewportHeight(rootEl);
          const panelH = Math.min(500, Math.max(250, height - 180));
          this.view.panel = {
            ...this.view.panel,
            mode: "right",
            x: 84,
            y: 120,
            w: Math.min(440, Math.max(300, width - 32)),
            h: panelH,
            collapsed: true,
          };
        }
        this.screen = "canvas";
        this.viewportSyncNonce++;
        this.emitViewport();
      }
      this.writable = true;
      this.lockHeld = true;
      this.status = uiText("已连接 Vault · 已保存");
      this.notify();
    } catch (err) {
      this.fail(err);
    }
  }
}
