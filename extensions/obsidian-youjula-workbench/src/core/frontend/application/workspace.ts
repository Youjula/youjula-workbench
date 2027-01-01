// yj-patch: uiLanguage:workspace
import { uiText } from "../../../shared/index.ts";
// yj-patch: application/workspace.ts:fetch
import { createDetachedElement, getLocalStorage, hostFetch, hostPortalRoot, runtimeTimers } from "../../../shared/index.ts";
import {
  emptySnapshot,
  project,
  type Snapshot,
  type Card,
  type Panel,
  defaultPanel,
  type View,
  type Placement,
  type Relation,
} from "../../shared/domain/model.ts";
import {
  type Action,
  type Command,
  type Result,
} from "../../shared/contracts/commands.ts";
import {
  getDescendantBoardIds,
  type SubBoardAccentId,
  type SubBoardCoverPresetId,
  type SubBoardCoverStyle,
  type SubBoardIconId,
} from "../../shared/domain/subboards.ts";
import {
  actionTouchedBoardIds,
  buildRecreatePortalPlacement,
  resolveFallbackBoardId,
} from "../../shared/domain/subboardLifecycle.ts";
import {
  COLUMN_LAYOUT,
  applyColumnReflow,
  computeColumnStackLayout,
  fitFrame,
  frameTarget,
} from "../../shared/domain/frames.ts";
import { computeChecklistHeight } from "../../shared/domain/checklist.ts";
import { defaultCardPlacementSize } from "./cockpitNodeLayout.ts";
import { MAX_FILE_BYTES } from "../../shared/domain/files.ts";
import { measuredLinkHeightSync } from "./linkCardLayout.ts";
import { Draft } from "./draft.ts";
import { LinkImport, refreshLink, correctLink, preflightLinkPreview } from "./linkImport.ts";
import { TitleDraft, titleKey } from "./titleDrafts.ts";
import { Upload } from "./upload.ts";
import { parseCollection } from "./collectionClipboard.ts";
import {
  buildCopySelectionPayload,
  buildDuplicateAction,
  buildPastePlan,
  type DuplicateBuildContext,
  type DuplicateMode,
} from "./workspaceDuplicate.ts";
export class Workspace {
  state: Snapshot = emptySnapshot();
  active = "";
  workspaceId = "";
  // yj-patch: workspace:pruneShadowedWebMethods
  private duplicateCtx(): DuplicateBuildContext {
    return {
      state: this.state,
      boardId: this.active,
      workspaceId: this.workspaceId,
      gesturePlacements: this.gesturePlacements,
      cards: this.cards,
      relations: this.relations,
      readSourceText: (sourceId, fallback) =>
        this.drafts.get(sourceId)?.value ?? fallback,
      readSourceTitle: (sourceId, fallback) => {
        for (const [k, d] of this.titleDrafts) {
          if (k === sourceId || k.endsWith(`:${sourceId}`)) return d.value;
        }
        return fallback;
      },
    };
  }
  copySelectionPayload(): { plainText: string; json: string } | null {
    const payload = buildCopySelectionPayload(this.duplicateCtx(), this.selected);
    if (!payload) {
      if (
        this.selected.length > 0 &&
        this.cards.some(
          (c) => this.selected.includes(c.id) && Boolean(c.subBoardId),
        )
      ) {
        this.fail(uiText("子画板入口暂不支持复制副本"), true);
      }
      return null;
    }
    return payload;
  }
  copySelection() {
    return this.copySelectionPayload()?.json ?? null;
  }
  async pasteCollection(text: string, targetPoint?: { x: number; y: number }) {
    try {
      const value = parseCollection(text);
      if (!value) return;
      if (!this.writable || this.busy || this.pending || this.layoutDraining)
        throw Error(uiText("当前只读、正在保存或保存尚未确认，未粘贴"));
      const board = this.active;
      const activeColumnId =
        this.selected.length === 1 ? this.selected[0] : undefined;
      const plan = buildPastePlan(
        this.duplicateCtx(),
        value,
        targetPoint,
        activeColumnId,
      );
      const selected = this.selected;
      const selectedRelations = this.selectedRelations;
      const onCommitted = () => {
        if (
          this.undoRequested ||
          this.active !== board ||
          this.selected !== selected ||
          this.selectedRelations !== selectedRelations
        )
          return;
        this.selected = plan.newPlacementIds;
        this.selectedRelations = [];
      };
      if (plan.action) {
        await this.run(plan.action, undefined, true, onCommitted);
      } else {
        await this.patch(plan.placements, plan.relations, onCommitted);
      }
    } catch (e) {
      this.fail(e, true);
    }
  }
  // Navigation is ephemeral: opening Home never clears the active project.
  screen: "home" | "canvas" = "home";
  canNavigate() {
    if (this.busy || this.hasDirty()) {
      this.error =
        uiText("请先保存或处理当前未保存内容，再离开或创建项目；草稿仍保留在当前画布");
      this.notify();
      return false;
    }
    return true;
  }
  goHome() {
    if (!this.canNavigate()) return false;
    this.screen = "home";
    this.notify();
    return true;
  }
  openBoard(id: string) {
    if (!this.state.boards.some((b) => b.id === id)) {
      this.error = uiText("项目不存在，请刷新后重试");
      this.notify();
      return false;
    }
    if (!this.canNavigate()) return false;
    if (this.active !== id) this.switchBoard(id);
    this.screen = "canvas";
    this.notify();
    return true;
  }
  selected: string[] = [];
  selectedRelations: string[] = [];
  token = "";
  status = uiText("正在读取");
  private feedbackGeneration = 0;
  private operationFeedbackError = "";
  error = "";
  writable = false;
  readReady = false;
  private releaseLock: (() => void) | null = null;
  lockHeld = false;
  close() {
    this.releaseLock?.();
  }
  busy = false;
  generation = 0;
  viewGeneration = 0;
  confirmedViewGeneration = 0;
  tick = 0;
  listeners = new Set<() => void>();
  drafts = new Map<string, Draft>();
  titleDrafts = new Map<string, TitleDraft>();
  // yj-patch: workspace:subboardTitleRename
  titleDraft(card: Card) {
    const key = titleKey(card);
    let draft = this.titleDrafts.get(key);
    if (!draft || (!draft.dirty && !draft.pending)) {
      draft = new TitleDraft(
        card,
        card.subBoardId
          ? this.state.boards.find((b) => b.id === card.subBoardId)?.revision ??
              0
          : card.frame
            ? this.state.boards.find((b) => b.id === card.boardId)?.revision ??
                0
            : card.sourceRevision,
      );
      this.titleDrafts.set(key, draft);
    }
    return draft;
  }
  // yj-patch: workspace:peekTitleDraft
  /** Passive read-only title draft view without allocating TitleDraft / structuredClone. */
  peekTitleDraft(card: Card) {
    const draft = this.titleDrafts.get(titleKey(card));
    if (draft) {
      return {
        value: draft.value,
        dirty: draft.dirty,
        pending: draft.pending,
        error: draft.error,
        intent: draft.intent,
      };
    }
    return {
      value: card.title,
      dirty: false,
      pending: false,
      error: "",
      intent: false,
    };
  }
  // yj-patch: workspace:checklistTitleAndColumn
  // yj-patch: workspace:allCardTitleEdit
  editTitle(card: Card, value: string) {
    if (
      !this.writable ||
      card.versionId ||
      (!card.frame && !card.subBoardId && !card.link && !card.sourceId)
    )
      return;
    this.titleDraft(card).edit(value);
    this.status = uiText("标题草稿仅在本窗口 · 未保存，请勿关闭");
    this.notify();
  }
  cancelTitle(card: Card) {
    const draft = this.titleDrafts.get(titleKey(card));
    if (draft?.pending) {
      this.fail(uiText("标题保存尚未确认，不能取消已发送命令；草稿仍保留"));
      return false;
    }
    this.titleDrafts.delete(titleKey(card));
    this.status = this.hasDirty() ? uiText("有未保存草稿") : uiText("已确认保存");
    this.notify();
    return true;
  }
  async saveTitle(card: Card): Promise<boolean> {
    const draft = this.titleDrafts.get(titleKey(card));
    if (!draft?.dirty) return true;
    if (
      !card.frame &&
      !card.subBoardId &&
      card.sourceId &&
      this.drafts.get(card.sourceId)?.dirty
    ) {
      await this.saveSource(card);
    }
    draft.intent = true;
    if (draft.error || !this.writable) {
      this.fail(draft.error || uiText("标题未保存 · 本窗口只读，草稿保留"));
      return false;
    }
    if (this.busy || draft.pending || this.layoutDraining) {
      this.status = uiText("标题未保存 · 等待当前命令确认，草稿保留");
      this.notify();
      return false;
    }
    await this.drainTitleSaves();
    return !draft.dirty;
  }
  private drainingTitles = false;
  private async drainTitleSaves() {
    if (this.drainingTitles || this.busy || this.pending || this.layoutDraining ||
        !this.writable || this.rejectedDrafts.length) return;
    this.drainingTitles = true;
    try {
      for (const draft of this.titleDrafts.values()) {
        if (!draft.dirty || !draft.intent || draft.pending || draft.error) continue;
        const target = draft.target;
        const placement = this.state.placements.find((p) => p.id === target.id &&
          p.boardId === target.boardId && p.sourceId === target.sourceId);
        if (this.active !== target.boardId || !placement || target.versionId ||
            (!target.frame && !target.subBoardId && this.drafts.get(target.sourceId)?.dirty)) {
          draft.error = uiText("标题未保存 · 原目标已变化或正文有未保存草稿；标题保留，请导出后对照处理");
          this.fail(draft.error);
          continue;
        }
        draft.intent = false;
        draft.pending = true;
        const generation = draft.generation;
        const value = target.frame ? draft.value : draft.value.trim();
        const acknowledged = (result: Result) => {
          const updated = project(this.state, target.boardId).find((c) => c.id === target.id);
          const revision = target.subBoardId
            ? result.revisions["board:" + target.subBoardId]
            : target.frame
              ? result.revisions["board:" + target.boardId]
              : result.revisions["source:" + target.sourceId];
          const currentRevision = target.subBoardId
            ? this.state.boards.find((b) => b.id === target.subBoardId)?.revision
            : target.frame
              ? this.state.boards.find((b) => b.id === target.boardId)?.revision
              : updated?.sourceRevision;
          draft.ack(generation, updated, revision, currentRevision);
          if (draft.error) this.fail(draft.error, true);
        };
        // Keep the original link correction validation/revision contract and retained
        // command callback, including manual reconciliation after an unknown ACK.
        let result: Result | null;
        try {
          result = target.frame
            ? await this.renameFrame(target.id, value, target.boardId, draft.revision, acknowledged)
            : target.subBoardId
              ? await this.run(
                  {
                    type: "board.rename",
                    id: target.subBoardId,
                    title: value || target.title,
                  },
                  { ["board:" + target.subBoardId]: draft.revision },
                  true,
                  acknowledged,
                )
              : target.link
                ? await correctLink({
                    state: this.state, writable: this.writable, busy: this.busy,
                    error: this.error, rejectedDrafts: this.rejectedDrafts, drafts: this.drafts,
                    api: this.api.bind(this), fail: this.fail.bind(this), notify: this.notify.bind(this),
                    run: (action, expected, history) => this.run(action, expected, history, acknowledged),
                  }, target, { displayTitle: value || undefined })
                : await (async () => {
                    const source = this.state.sources.find((s) => s.id === target.sourceId);
                    const version = this.state.versions.find((v) => v.id === source?.versionId);
                    if (!source || !version) throw Error(uiText("原笔记版本不可用"));
                    return this.run(
                      {
                        type: "source.update",
                        id: target.sourceId,
                        title: value || version.title,
                        text: version.text,
                      },
                      { ["source:" + target.sourceId]: draft.revision },
                      true,
                      acknowledged,
                    );
                  })();
        } catch (error) {
          draft.pending = false;
          draft.error = uiText("标题未保存 · ") + String(error);
          this.fail(draft.error);
          continue;
        }
        if (result?.status !== "committed") {
          draft.pending = !!this.pending;
          // Unknown is resumable with the SAME command; a refusal/conflict isn't retried.
          if (!this.pending) draft.error = uiText("标题未保存 · ") + (this.error || result?.error || uiText("请处理保存状态后导出对照"));
          this.status = uiText("标题未保存 · 草稿仍在本窗口，请勿关闭");
          if (this.pending) break;
        }
        if (this.busy || this.pending || this.rejectedDrafts.length) break;
      }
    } finally {
      this.drainingTitles = false;
      this.notify();
    }
  }
  private saveIntents = new Set<string>();
  // Metadata for the existing history, not a second undo stack.
  private historySources = new Map<string, string>();
  private historyBoards = new Map<string, Set<string>>();
  private pausedSources = new Set<string>();
  private pendingSourceUndo: string | null = null;
  private pauseSource(id: string) {
    this.pausedSources.add(id);
    this.saveIntents.delete(id);
    this.drafts
      .get(id)
      ?.reject(
        uiText("正文撤销/重做期间有新草稿；自动保存已暂停，请导出草稿后刷新对照处理。"),
      );
  }
  private sourceDraftMessage(id: string) {
    const source = this.state.sources.find((s) => s.id === id);
    const title =
      this.state.versions.find((v) => v.id === source?.versionId)?.title ?? id;
    return uiText("「{}」共享原件（{}）有未保存草稿；请先保存或导出处理，再撤销/重做。草稿仍保留，所有主题引用共用此保护。", title, id);
  }
  private viewIntent = false;
  private viewBlocked = false;
  private drainingSaves = false;
  private saveTimer: ReturnType<typeof runtimeTimers.setTimeout> | null = null;
  geometryGeneration = 0;
  trashGeneration = 0;
  // yj-patch: workspace:skipIdleScheduleSaves
  private scheduleSaves() {
    if (this.saveTimer) return;
    const hasTitleIntent =
      this.titleDrafts.size > 0 &&
      [...this.titleDrafts.values()].some((d) => d.dirty && d.intent);
    const hasViewWork =
      this.viewIntent && !this.viewBlocked && !this.drainingSaves;
    if (!this.saveIntents.size && !hasTitleIntent && !hasViewWork) return;
    this.saveTimer = runtimeTimers.setTimeout(() => {
      this.saveTimer = null;
      void this.drainSaves();
      if (
        this.viewIntent &&
        !this.viewBlocked &&
        !this.saveIntents.size &&
        !this.drainingSaves
      )
        void this.saveView();
    }, 0);
  }
  linkImports: LinkImport[] = [];
  uploads: Upload[] = [];
  history: string[] = [];
  redoIds: string[] = [];
  pending: Command | null = null;
  private completion: {
    feedbackGeneration: number;
    history: boolean;
    sourceId?: string;
    committed?: (result: Result) => void;
    result?: Result;
  } | null = null;
  rejectedDrafts: Command[] = [];
  undoRequested = false;
  device = (() => {
    try {
      return getLocalStorage()?.getItem("workbench-device") ?? crypto.randomUUID();
    } catch {
      return crypto.randomUUID();
    }
  })();
  view: View = {
    id: "empty",
    boardId: "",
    revision: 0,
    x: 0,
    y: 0,
    zoom: 1,
    panel: defaultPanel(),
  };
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };
  version = () => this.tick;
  notify() {
    this.tick++;
    this.listeners.forEach((f) => f());
  }
  async api<T = unknown>(path: string, body?: unknown): Promise<T> {
    const r = await hostFetch("/api/" + path, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        "Content-Type": "application/json",
        "x-workbench-token": this.token,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      // Preview includes an anonymous worker and image save (server budget: 70s).
      // Do not abandon its first uncached result at the ordinary 10s API limit.
      signal: AbortSignal.timeout(path === "link-preview" ? 75000 : 10000),
    });
    const data: unknown = await r.json();
    if (!r.ok) throw Error(data && typeof data === "object" && "error" in data && typeof data.error === "string" ? data.error : "Request failed");
    return data as T;
  }
  // yj-patch: workspace:directUploadAttachment
  async uploadAttachment(
    bytes: Uint8Array,
    name: string,
  ): Promise<{ id: string }> {
    const chunks: string[] = [];
    for (let offset = 0; offset < bytes.length; offset += 0x8000) {
      chunks.push(
        String.fromCharCode(...bytes.subarray(offset, offset + 0x8000)),
      );
    }
    return this.api<{ id: string }>("attachments", {
      name: name.slice(0, 200),
      base64: btoa(chunks.join("")),
    });
  }
  async init() {
    try {
      const session = await this.api<{ token: string; workspaceId: string }>("session");
      this.token = session.token;
      this.workspaceId = session.workspaceId;
      await this.refresh();
      this.switchBoard(this.state.boards[0]?.id ?? "");
      this.writable = true;
      this.lockHeld = true;
      this.status = uiText("已确认保存");
      this.notify();
    } catch (e) {
      this.fail(e);
    }
  }
  async refresh(ack?: Result) {
    const state = await this.api<Snapshot>("state");
    // Only our own exact acknowledged board revision preserves an active drag.
    const key = "board:" + this.active;
    const expected =
      ack?.status === "committed"
        ? (ack.revisions[key] ??
          this.state.boards.find((b) => b.id === this.active)?.revision)
        : undefined;
    if (
      expected === undefined ||
      state.boards.find((b) => b.id === this.active)?.revision !== expected
    )
      this.gestureEpoch++;
    this.state = state;
    this.readReady = true;
    if (!this.writable && !this.lockHeld) this.status = uiText("只读 · 已读取");
    this.notify();
  }
  switchBoard(id: string) {
    if (this.busy || this.hasDirty(false)) {
      this.error = uiText("请先保存或处理当前未保存内容，再切换主题");
      this.notify();
      return;
    }
    this.gestureEpoch++;
    this.active = id;
    this.viewGeneration = 0;
    this.confirmedViewGeneration = 0;
    this.viewIntent = false;
    this.viewBlocked = false;
    this.selected = [];
    this.selectedRelations = [];
    this.view = this.state.views.find(
      (v) => v.id === this.device + "_" + id,
    ) ?? {
      id: this.device + "_" + id,
      boardId: id,
      revision: 0,
      x: 0,
      y: 0,
      zoom: 1,
      panel: defaultPanel(),
    };
    this.notify();
  }
  private layoutQueue: {
    placements: Placement[];
    board: string;
    expected: Record<string, number>;
    resolve: (result: Result | null) => void;
  }[] = [];
  private layoutDraining = false;
  gestureEpoch = 0;
  get gestureWritable() {
    return this.writable && (!this.busy || this.layoutDraining);
  }
  get gesturePlacements() {
    const placements = new Map(this.state.placements.map((p) => [p.id, p]));
    for (const intent of this.layoutQueue)
      for (const p of intent.placements) placements.set(p.id, p);
    return [...placements.values()];
  }
  get cards() {
    return project(
      { ...this.state, placements: this.gesturePlacements },
      this.active,
    );
  }
  layoutGesture(
    placements: Placement[],
    epoch = this.gestureEpoch,
  ): Promise<Result | null> {
    if (epoch !== this.gestureEpoch) {
      this.geometryGeneration++;
      this.notify();
      return Promise.resolve(null);
    }
    if (!this.gestureWritable || !this.active) {
      this.geometryGeneration++;
      this.fail(uiText("当前保存尚未确认或没有编辑权，移动未提交"));
      return Promise.resolve(null);
    }
    const action: Action = {
      type: "layout.patch",
      boardId: this.active,
      placements,
    };
    const promise = new Promise<Result | null>((resolve) => {
      this.layoutQueue.push({
        placements: structuredClone(placements),
        board: this.active,
        expected: this.expected(action),
        resolve,
      });
    });
    this.geometryGeneration++;
    this.notify();
    if (!this.layoutDraining) void this.drainLayouts();
    return promise;
  }
  private async drainLayouts() {
    this.layoutDraining = true;
    const confirmed: Record<string, number> = {};
    while (this.layoutQueue.length) {
      const intent = this.layoutQueue[0];
      const result = await this.run(
        {
          type: "layout.patch",
          boardId: intent.board,
          placements: intent.placements,
        },
        { ...intent.expected, ...confirmed },
      );
      this.layoutQueue.shift();
      intent.resolve(result);
      if (result?.status !== "committed") {
        this.gestureEpoch++;
        // Unknown ACK retains the original pending command. Never replay dependent intents.
        for (const queued of this.layoutQueue) queued.resolve(null);
        this.layoutQueue = [];
        this.selected = this.selected.filter((id) =>
          this.state.placements.some((p) => p.id === id),
        );
        this.error += uiText("；后续移动已取消，预览已回退，请先处理保存错误");
        this.undoRequested = false;
        break;
      }
      // Only our acknowledged revision may advance the next intent's precondition.
      Object.assign(confirmed, result.revisions);
    }
    this.layoutDraining = false;
    this.geometryGeneration++;
    if (!this.pending && !this.error) {
      if (this.undoRequested) {
        this.undoRequested = false;
        await this.undo();
      }
      this.scheduleSaves();
      if (this.viewIntent) void this.saveView();
      if (!this.busy)
        this.status = this.hasDirty() ? uiText("有未保存草稿") : uiText("已确认保存");
    }
    this.notify();
  }
  fitFrame(id: string) {
    const frame = this.gesturePlacements.find(
      (p) => p.id === id && p.boardId === this.active && p.frame,
    );
    if (!frame) return;
    const members = this.gesturePlacements.filter(
      (p) => p.frameId === id && p.boardId === this.active,
    );
    if (frame.frame?.layout === "column") {
      const cardById = new Map(this.cards.map((c) => [c.id, c]));
      const fitted = members.map((m) => {
        const card = cardById.get(m.id);
        if (!card) return m;
        if (card.kind === "checklist") {
          return { ...m, h: computeChecklistHeight(this.draft(card).value) };
        }
        if (card.kind === "link") {
          return { ...m, h: measuredLinkHeightSync(this, m.id) ?? m.h };
        }
        return m;
      });
      const { column, members: relaid } = computeColumnStackLayout(
        frame,
        fitted,
      );
      return this.layoutGesture([column, ...relaid]);
    }
    return this.layoutGesture([
      fitFrame(frame, this.gesturePlacements),
      ...members,
    ]);
  }
  // yj-patch: workspace:ungroupNoTrash
  ungroupSelection() {
    const ids = this.gesturePlacements
      .filter(
        (p) =>
          p.boardId === this.active && p.frame && this.selected.includes(p.id),
      )
      .map((p) => p.id);
    return this.remove(ids, [], { trashReason: "ungroup" });
  }
  async groupSelection() {
    const selected = this.cards.filter((p) => this.selected.includes(p.id));
    if (!selected.length || selected.some((p) => p.frame)) {
      this.fail(uiText("请选择普通节点成组；暂不支持嵌套分组"));
      return;
    }
    const id = crypto.randomUUID();
    const x = Math.min(...selected.map((p) => p.x)) - 24;
    const y = Math.min(...selected.map((p) => p.y)) - 64;
    const frame: Placement = {
      id,
      sourceId: "",
      boardId: this.active,
      frame: { schemaVersion: 1, title: uiText("分组框") },
      x,
      y,
      w: Math.max(240, Math.max(...selected.map((p) => p.x + p.w)) - x + 24),
      h: Math.max(160, Math.max(...selected.map((p) => p.y + p.h)) - y + 24),
    };
    const boardPlacements = this.gesturePlacements.filter(
      (p) => p.boardId === this.active,
    );
    const grouped = [
      frame,
      ...selected.map((p) => {
        const original = this.gesturePlacements.find((a) => a.id === p.id)!;
        return { ...original, frameId: id };
      }),
    ];
    const promise = this.layoutGesture(
      applyColumnReflow(boardPlacements, grouped),
    );
    // Select the optimistic frame now; ACK must not overwrite a newer selection.
    if (this.layoutQueue.some((q) => q.placements.some((p) => p.id === id))) {
      this.selected = [id];
      this.notify();
    }
    return promise;
  }
  get relations() {
    return this.state.relations.filter((r) => r.boardId === this.active);
  }
  get panel() {
    return this.view.panel;
  }
  hasDirty(includeUploads = true) {
    return (
      (includeUploads &&
        (this.uploads.some((u) => !u.done) ||
          this.linkImports.some((u) => !u.done))) ||
      this.layoutQueue.length > 0 ||
      this.pending !== null ||
      this.rejectedDrafts.length > 0 ||
      this.viewGeneration !== this.confirmedViewGeneration ||
      [...this.titleDrafts.values()].some((d) => d.dirty || d.pending) ||
      [...this.drafts.values()].some((d) => d.dirty)
    );
  }
  fail(e: unknown, operationFeedback = false) {
    // A refused new intent is not a failure of the in-flight command.
    // Transport/reconciliation errors still belong to that command's ACK.
    if (operationFeedback) this.feedbackGeneration++;
    this.error = e instanceof Error ? e.message : String(e);
    if (this.error.includes("Revision conflict"))
      this.error =
        uiText("资料已在别处更改，未覆盖；当前草稿仍在本窗口，请先导出草稿，再刷新对照恢复。") +
        "（" +
        this.error +
        "）";
    if (operationFeedback) this.operationFeedbackError = this.error;
    this.status = uiText("未保存 · 请处理");
    this.notify();
  }
  // yj-patch: workspace:subboardExpectedAndHistory
  expected(action: Action) {
    const e: Record<string, number> = {};
    const boardRev = (id: string) =>
      this.state.boards.find((b) => b.id === id)?.revision ?? 0;
    if (action.type === "layout.patch" || action.type === "board.rename") {
      const id = action.type === "layout.patch" ? action.boardId : action.id;
      e["board:" + id] = boardRev(id);
      if (action.type === "layout.patch")
        for (const p of action.placements ?? []) {
          if (p.subBoardId) e["board:" + p.subBoardId] = boardRev(p.subBoardId);
          else if (!p.frame)
            e["source:" + p.sourceId] =
              this.state.sources.find((s) => s.id === p.sourceId)?.revision ??
              0;
        }
    }
    if (action.type === "subboard.create")
      e["board:" + action.boardId] = boardRev(action.boardId);
    if (action.type === "board.update")
      e["board:" + action.id] = boardRev(action.id);
    if (action.type === "board.delete") {
      e["board:" + action.boardId] = boardRev(action.boardId);
      const delSet = new Set(getDescendantBoardIds(this.state.boards, action.boardId));
      for (const pl of this.state.placements) {
        if (pl.subBoardId && delSet.has(pl.subBoardId) && !delSet.has(pl.boardId)) {
          e["board:" + pl.boardId] = boardRev(pl.boardId);
        }
      }
    }
    if (action.type === "subboard.pack") {
      e["board:" + action.parentBoardId] = boardRev(action.parentBoardId);
      const movedIds = new Set(action.movePlacementIds);
      for (const pl of this.state.placements) {
        if (pl.boardId === action.parentBoardId && movedIds.has(pl.id) && pl.subBoardId) {
          e["board:" + pl.subBoardId] = boardRev(pl.subBoardId);
        }
      }
    }
    if (action.type === "source.excerpt" || action.type === "answer.excerpt")
      e["board:" + action.placement.boardId] = boardRev(action.placement.boardId);
    // yj-patch: workspace:cardsCreateExpected
    if (action.type === "cards.create")
      e["board:" + action.boardId] = boardRev(action.boardId);
    if (action.type === "cards.duplicate") {
      e["board:" + action.boardId] = boardRev(action.boardId);
      const cloned = new Set(action.clonedSources.map((s) => s.id));
      for (const pl of action.placements) {
        if (!pl.frame && !pl.subBoardId && !cloned.has(pl.sourceId)) {
          e["source:" + pl.sourceId] =
            this.state.sources.find((s) => s.id === pl.sourceId)?.revision ?? 0;
        }
      }
    }
    if (action.type === "source.update")
      e["source:" + action.id] =
        this.state.sources.find((s) => s.id === action.id)?.revision ?? 0;
    if (action.type === "view.set")
      e["view:" + action.view.id] =
        this.state.views.find((v) => v.id === action.view.id)?.revision ?? 0;
    return e;
  }
  async run(
    action: Action,
    expected = this.expected(action),
    history = true,
    committed?: (result: Result) => void,
  ): Promise<Result | null> {
    if (!this.writable || this.busy) {
      this.fail(
        !this.writable
          ? uiText("另一窗口正在编辑或尚未取得编辑权，本窗口只读")
          : uiText("有未决命令；当前操作未提交，请稍后重试"),
        true,
      );
      return null;
    }
    const c: Command = {
      commandId: crypto.randomUUID(),
      generation: ++this.generation,
      expected,
      action,
    };
    this.busy = true;
    this.pending = c;
    const source =
      action.type === "source.update"
        ? this.state.sources.find((s) => s.id === action.id)
        : undefined;
    const version = this.state.versions.find((v) => v.id === source?.versionId);
    const sourceId =
      action.type === "source.update" &&
      history &&
      version &&
      (action.title !== version.title || action.text !== version.text) &&
      action.attachmentId === undefined &&
      action.link === undefined &&
      action.linkTarget === undefined
        ? action.id
        : undefined;
    this.status = uiText("正在保存");
    this.error = "";
    this.completion = {
      history,
      committed,
      sourceId,
      feedbackGeneration: this.feedbackGeneration,
    };
    this.notify();
    return this.submitPending(c);
  }
  private async submitPending(c: Command): Promise<Result | null> {
    if (!this.writable || this.pending?.commandId !== c.commandId) return null;
    try {
      let result: Result;
      try {
        result = await this.api<Result>("commands", c);
      } catch {
        this.status = uiText("确认未知 · 正在对账");
        this.notify();
        const known = await this.api<Result | null>("commands/" + c.commandId);
        if (!known)
          throw Error(uiText("确认未知；保留原命令，点击对账，不会新 ID 重发"));
        result = known;
      }
      await this.accept(result);
      return result;
    } catch (e) {
      this.fail(e);
      return null;
    } finally {
      if (!this.pending) this.busy = false;
      this.notify();
    }
  }
  async accept(result: Result) {
    const c = this.pending;
    if (!c) return;
    if (result.commandId !== c.commandId || result.generation !== c.generation)
      throw Error("Confirmation identity mismatch");
    const completion = this.completion;
    if (completion) completion.result = result;
    // Keep command identity and immutable capture until the authoritative read succeeds.
    await this.refresh(result);
    if (this.pending !== c) return;
    // yj-patch: workspace:historyCapAndPrunedUndo
    if (result.status === "rejected") {
      const errMsg = result.error ?? "";
      const isSubboardUndoBlocked = errMsg.startsWith("SUBBOARD_UNDO_BLOCKED:");
      if (
        c.action.type === "undo" &&
        (isSubboardUndoBlocked ||
          /Cannot undo (unknown\/rejected command|board creation|board deletion)/.test(errMsg) ||
          errMsg === "Undo target changed")
      ) {
        const dropped = c.action.targetId;
        this.history = this.history.filter((id) => id !== dropped);
        this.redoIds = this.redoIds.filter((id) => id !== dropped);
        this.historyBoards.delete(dropped);
        this.historySources.delete(dropped);
        this.pending = null;
        this.completion = null;
        this.busy = false;
        this.undoRequested = false;
        this.pendingSourceUndo = null;
        if (isSubboardUndoBlocked) {
          const cleanMsg = errMsg.slice("SUBBOARD_UNDO_BLOCKED:".length);
          this.feedbackGeneration++;
          this.error = cleanMsg;
          this.operationFeedbackError = cleanMsg;
          this.status = cleanMsg;
        } else {
          this.status = uiText("该历史记录已过期，无法撤销");
        }
        this.notify();
        return;
      }
      this.pending = null;
      this.completion = null;
      this.busy = false;
      this.undoRequested = false;
      this.pendingSourceUndo = null;
      // yj-patch: workspace:exampleRetry
      if (c.action.type === "board.delete" || (c.action.type === "board.create" && c.action.exampleCoverId !== undefined)) {
        this.fail(errMsg || (c.action.type === "board.delete" ? uiText("删除画板失败") : uiText("创建示例画板失败")), true);
        return;
      }
      for (const draft of this.titleDrafts.values()) {
        const a = c.action, target = draft.target;
        if (
          draft.pending &&
          ((a.type === "source.update" && a.id === target.sourceId) ||
            ((a.type === "board.rename" || a.type === "board.update") &&
              target.subBoardId === a.id) ||
            (a.type === "layout.patch" &&
              a.boardId === target.boardId &&
              a.placements?.some((p) => p.id === target.id)))
        ) {
          draft.pending = false;
          draft.error = uiText("标题未保存 · ") + result.error;
        }
      }
      this.rejectedDrafts.push(c);
      throw Error(result.error);
    }
    completion?.committed?.(result);
    this.pending = null;
    this.completion = null;
    this.busy = false;
    this.error =
      completion?.feedbackGeneration === this.feedbackGeneration
        ? ""
        : this.error
          ? this.operationFeedbackError
          : "";
    // yj-patch: workspace:cardsCreateHistory
    if (
      completion?.history &&
      ((c.action.type === "layout.patch" && result.revisions["board:" + c.action.boardId] !== c.expected["board:" + c.action.boardId]) ||
        c.action.type === "source.excerpt" ||
        c.action.type === "answer.excerpt" ||
        c.action.type === "cards.create" ||
        c.action.type === "cards.duplicate" ||
        c.action.type === "board.rename" ||
        c.action.type === "subboard.create" ||
        c.action.type === "board.update" ||
        c.action.type === "subboard.pack" ||
        completion.sourceId)
    ) {
      if (completion.sourceId)
        this.historySources.set(c.commandId, completion.sourceId);
      const touchedBoards = actionTouchedBoardIds(c.action);
      if (touchedBoards.length)
        this.historyBoards.set(c.commandId, new Set(touchedBoards));
      this.history.push(c.commandId);
      this.history = this.history.slice(-70);
      this.redoIds = [];
    }
    if (this.pendingSourceUndo === c.commandId) {
      this.pendingSourceUndo = null;
      this.undoRequested = false;
      await this.compensate(c.commandId, false, true);
    }
    this.status = this.error
      ? uiText("操作未完成 · 请查看提示")
      : this.hasDirty()
        ? uiText("有未保存草稿")
        : uiText("已确认保存");
    if (this.pausedSources.size)
      this.error =
        uiText("正文历史操作后仍有草稿；自动续存已暂停（含显式保存）。请导出草稿后刷新对照处理。");
    this.scheduleSaves();
    if (
      this.viewIntent &&
      !this.layoutDraining &&
      !this.error &&
      !this.saveIntents.size &&
      !this.drainingSaves &&
      !this.rejectedDrafts.length
    )
      void this.saveView();
    if (this.undoRequested && !this.layoutDraining) {
      this.undoRequested = false;
      await this.undo();
    }
    this.notify();
  }
  async reconcile() {
    if (!this.pending) return;
    try {
      const r =
        this.completion?.result ??
        (await this.api<Result | null>("commands/" + this.pending.commandId));
      if (r) await this.accept(r);
      else this.fail(uiText("服务端尚无记录；导出草稿后重新加载，未自动重试"));
    } catch (e) {
      this.fail(e);
    }
  }
  // yj-patch: workspace:invalidateHistoryForSources
  invalidateHistoryForSources(sourceIds: readonly string[]) {
    if (!sourceIds.length) return;
    const targetSet = new Set(sourceIds);
    const keep = (cmdId: string) => {
      const sid = this.historySources.get(cmdId);
      if (sid && targetSet.has(sid)) {
        this.historySources.delete(cmdId);
        return false;
      }
      return true;
    };
    const nextHistory = this.history.filter(keep);
    const nextRedo = this.redoIds.filter(keep);
    if (
      nextHistory.length !== this.history.length ||
      nextRedo.length !== this.redoIds.length
    ) {
      this.history = nextHistory;
      this.redoIds = nextRedo;
      this.notify();
    }
  }
  async undo(redo = false) {
    if (this.busy || this.layoutDraining) {
      // Redo cannot target a stable history entry until the pending save settles.
      if (redo) {
        this.status = uiText("保存确认中，重做未执行");
        this.notify();
        return;
      }
      if (this.pending && this.completion?.sourceId)
        this.pendingSourceUndo = this.pending.commandId;
      this.undoRequested = true;
      this.status = uiText("等待确认后撤销");
      this.notify();
      return;
    }
    if (!this.writable) return;
    const list = redo ? this.redoIds : this.history;
    const targetId = list.at(-1);
    if (!targetId) return;
    await this.compensate(targetId, redo);
  }
  private async compensate(
    targetId: string,
    redo: boolean,
    capturedUndo = false,
  ) {
    const list = redo ? this.redoIds : this.history;
    if (list.at(-1) !== targetId) return;
    const sourceId = this.historySources.get(targetId);
    if (sourceId && this.drafts.get(sourceId)?.dirty) {
      if (!capturedUndo) {
        this.fail(this.sourceDraftMessage(sourceId));
        return;
      }
      this.pauseSource(sourceId);
    }
    const expected = Object.fromEntries([
      ...this.state.boards.map((b) => ["board:" + b.id, b.revision] as const),
      ...this.state.sources.map((s) => ["source:" + s.id, s.revision] as const),
    ]);
    await this.run({ type: "undo", targetId }, expected, false, (r) => {
      if (list.at(-1) === targetId) list.pop();
      (redo ? this.history : this.redoIds).push(r.commandId);
      const prevBoards = this.historyBoards.get(targetId);
      if (prevBoards) this.historyBoards.set(r.commandId, prevBoards);
      this.history = this.history.slice(-70);
      this.redoIds = this.redoIds.slice(-70);
      if (sourceId) {
        this.historySources.set(r.commandId, sourceId);
        if (this.drafts.get(sourceId)?.dirty) this.pauseSource(sourceId);
        else {
          const source = this.state.sources.find((s) => s.id === sourceId);
          const version = this.state.versions.find(
            (v) => v.id === source?.versionId,
          );
          const d = this.drafts.get(sourceId);
          if (d && source && version) {
            d.value = version.text;
            d.revision = source.revision;
          }
          for (const [k, td] of this.titleDrafts) {
            if (
              !td.target.frame &&
              td.target.sourceId === sourceId &&
              !td.dirty &&
              !td.pending
            ) {
              this.titleDrafts.delete(k);
            }
          }
        }
      }
    });
  }
  /** Presentation-only projection. No draft allocation, status-text parsing or history mutation. */
  nodeState(card: Card): import("./nodeCapabilities.ts").NodeState {
    const title = this.titleDrafts.get(titleKey(card));
    const sourceId = card.frame || card.versionId ? undefined : card.sourceId;
    const draft = sourceId ? this.drafts.get(sourceId) : undefined;
    const relevant = (c: Command) => {
      const a = c.action;
      if (sourceId && a.type === "source.update") return a.id === sourceId;
      if (sourceId && a.type === "undo")
        return this.historySources.get(a.targetId) === sourceId;
      if (a.type === "layout.patch")
        return (
          a.boardId === card.boardId &&
          (!!a.placements?.some((p) => p.id === card.id) ||
            !!a.removePlacements?.includes(card.id))
        );
      return false;
    };
    const pending =
      this.pending && relevant(this.pending) ? this.pending : undefined;
    const rejected = this.rejectedDrafts.findLast(relevant);
    const paused = !!sourceId && this.pausedSources.has(sourceId);
    return {
      phase: paused
        ? "paused"
        : pending
          ? "unconfirmed"
          : rejected || draft?.error || title?.error
            ? "rejected"
            : draft?.dirty || title?.dirty
              ? "dirty"
              : "idle",
      dirty: !!draft?.dirty || !!title?.dirty,
      readonly: !this.writable || !!card.versionId,
      commandId: pending?.commandId ?? rejected?.commandId,
      reason: title?.error || draft?.error || undefined,
      workspaceAttention: !!this.error,
    };
  }
  draft(card: Card) {
    if (card.versionId) return new Draft(card.text, card.sourceRevision);
    let d = this.drafts.get(card.sourceId);
    if (!d) {
      d = new Draft(card.text, card.sourceRevision);
      this.drafts.set(card.sourceId, d);
    } else if (!d.dirty && d.revision !== card.sourceRevision) {
      d.value = card.text;
      d.revision = card.sourceRevision;
    }
    return d;
  }
  edit(card: Card, text: string) {
    if (card.versionId) {
      this.fail(uiText("历史快照只读；请在跟随最新的摆放编辑原件"));
      return;
    }
    if (!this.writable) {
      this.fail(uiText("另一窗口正在编辑，本窗口只读"));
      return;
    }
    this.draft(card).edit(text);
    this.status = uiText("有未保存草稿");
    this.notify();
  }
  async saveSource(card: Card) {
    if (card.versionId || !this.writable || !this.draft(card).dirty) return;
    if (this.pausedSources.has(card.sourceId)) {
      this.fail(
        this.sourceDraftMessage(card.sourceId) +
          uiText("自动保存已暂停；请导出后刷新对照。"),
      );
      return;
    }
    this.saveIntents.add(card.sourceId);
    if (this.busy) {
      if (!this.error) this.status = uiText("正在保存 · 新输入将自动接续");
      this.notify();
      return;
    }
    await this.drainSaves();
  }
  private async drainSaves() {
    if (this.drainingSaves || !this.writable || this.busy || this.pending)
      return;
    // Rejections require explicit recovery, never rebase or retry a conflict.
    if (this.rejectedDrafts.length) return;
    this.drainingSaves = true;
    try {
      while (this.saveIntents.size && !this.busy && !this.pending) {
        const id = this.saveIntents.values().next().value!;
        this.saveIntents.delete(id);
        const d = this.drafts.get(id);
        if (!d?.dirty || this.pausedSources.has(id)) continue;
        const source = this.state.sources.find((s) => s.id === id);
        const version = this.state.versions.find(
          (v) => v.id === source?.versionId,
        );
        if (!version) {
          this.fail(uiText("原件暂时不可用；草稿仍保留，请导出草稿后处理"));
          break;
        }
        const sent = d.capture();
        const r = await this.run(
          { type: "source.update", id, title: version.title, text: sent.value },
          { ["source:" + id]: sent.revision },
          true,
          (result) => {
            const nextRev = result.revisions["source:" + id];
            d.ack(sent, nextRev);
            if (typeof nextRev === "number") {
              for (const tDraft of this.titleDrafts.values()) {
                if (
                  !tDraft.target.frame &&
                  tDraft.target.sourceId === id &&
                  !tDraft.pending &&
                  tDraft.revision === sent.revision
                ) {
                  tDraft.revision = nextRev;
                }
              }
            }
          },
        );
        if (r?.status !== "committed") {
          d.reject(r?.error ?? this.error);
          break;
        }
      }
      if (
        !this.busy &&
        !this.pending &&
        [...this.titleDrafts.values()].some((d) => d.dirty && d.intent)
      ) {
        await this.drainTitleSaves();
      }
    } finally {
      this.drainingSaves = false;
      if (
        this.viewIntent &&
        !this.error &&
        !this.busy &&
        !this.pending &&
        !this.rejectedDrafts.length
      )
        await this.saveView();
      if (!this.pending && !this.error)
        this.status = this.hasDirty() ? uiText("有未保存草稿") : uiText("已确认保存");
      this.notify();
    }
  }
  async flush() {
    if (!this.writable) return;
    for (const draft of this.titleDrafts.values())
      if (draft.dirty && !draft.error) draft.intent = true;
    for (const [id, d] of this.drafts)
      if (d.dirty && !this.pausedSources.has(id)) this.saveIntents.add(id);
    await this.drainSaves();
    await this.saveView();
  }
  async copyText(card: Card) {
    try {
      await navigator.clipboard.writeText(this.draft(card).value);
    } catch {
      this.fail(uiText("复制失败；请选中文字手动复制，草稿仍保留"));
    }
  }
  async createBoard(title: string) {
    if (!this.writable || !this.canNavigate()) return null;
    const id = crypto.randomUUID();
    const r = await this.run({ type: "board.create", id, title });
    if (r?.status === "committed" && this.openBoard(id)) return id;
    return null;
  }
  async createFrame(x: number, y: number, layout?: "free" | "column") {
    if (!this.active || !this.writable || this.busy) return;
    const id = crypto.randomUUID();
    const isColumn = layout === "column";
    const r = await this.patch([
      {
        id,
        boardId: this.active,
        sourceId: "",
        frame: {
          schemaVersion: 1,
          title: isColumn ? uiText("分栏列") : uiText("分组框"),
          ...(isColumn ? { layout: "column" as const } : {}),
        },
        x,
        y,
        w: isColumn ? COLUMN_LAYOUT.defaultWidth : 600,
        h: isColumn ? COLUMN_LAYOUT.defaultHeight : 400,
      },
    ]);
    if (r?.status === "committed") {
      this.selected = [id];
      this.notify();
    }
  }
  async renameFrame(id: string, title: string, boardId = this.active,
    revision?: number, committed?: (result: Result) => void) {
    const p = this.state.placements.find(
      (p) => p.id === id && p.boardId === boardId,
    );
    if (!p?.frame || boardId !== this.active) return null;
    return this.run({ type: "layout.patch", boardId,
      placements: [{ ...p, frame: { ...p.frame, title } }] },
      revision === undefined ? undefined : { ["board:" + boardId]: revision }, true, committed);
  }
  // yj-patch: workspace:createCardReturn
  async createCard(
    kind = "note",
    x = 100,
    y = 150,
    title?: string,
    text?: string,
    options?: { frameId?: string },
  ): Promise<boolean> {
    if (!this.active || !this.writable || this.busy) return false;
    const resolvedTitle = title ?? (kind === "checklist" ? uiText("待办清单") : uiText("新建便签"));
    const resolvedText = text ?? (kind === "checklist" ? "- [ ] " : "");
    const sourceId = crypto.randomUUID(),
      boardId = this.active;
    if (!boardId) return false;
    const r = await this.run(
      { type: "source.create", id: sourceId, kind, title: resolvedTitle, text: resolvedText },
      undefined,
      false,
    );
    if (r?.status !== "committed") return false;
    const id = crypto.randomUUID();
    const boardPlacements = this.gesturePlacements.filter(
      (p) => p.boardId === boardId,
    );
    // yj-patch: workspace:liveFrameDefaultSize
    const newPlacement: Placement = {
      id,
      boardId,
      sourceId,
      x,
      y,
      ...defaultCardPlacementSize(kind, resolvedText),
    };
    const targetFrame = options?.frameId
      ? boardPlacements.find(
          (p) => p.id === options.frameId && p.boardId === boardId && Boolean(p.frame),
        )
      : frameTarget(newPlacement, boardPlacements);
    if (targetFrame) {
      newPlacement.frameId = targetFrame.id;
      if (options?.frameId && targetFrame.frame?.layout === "column") {
        newPlacement.y =
          Math.max(
            targetFrame.y + COLUMN_LAYOUT.topPadding,
            ...boardPlacements
              .filter((p) => !p.frame && p.frameId === targetFrame.id)
              .map((p) => p.y + p.h),
          ) + 1;
      }
    }
    const nextPlacements = applyColumnReflow(boardPlacements, [newPlacement]);
    const pr = await this.run({
      type: "layout.patch",
      boardId,
      placements: nextPlacements,
    });
    if (pr?.status !== "committed") return false;
    this.selected = [id];
    this.notify();
    return true;
  }
  async importLink(url: string, target = this.captureImport()) {
    // View confirmation after console collapse must not silently lose immediate paste.
    if (target && this.busy && this.panel.collapsed) {
      const until = Date.now() + 5000;
      while (this.busy && Date.now() < until && this.active === target.boardId && this.writable)
        await new Promise((r) => runtimeTimers.setTimeout(r, 20));
      if (this.active !== target.boardId) { this.fail(uiText("粘贴期间已切换画板；未改投其他画板")); return; }
    }
    if (!target || !this.writable || this.busy) {
      this.fail(uiText("请先选择主题并等待保存完成"));
      return;
    }
    try {
      const job = new LinkImport(url, target);
      this.linkImports.push(job);
      // yj-patch: workspace:preflightLinkPreview
      preflightLinkPreview(this, job.url); // network overlaps source.create + layout.patch persistence
      await job.resume(this);
      if (!job.done) return;
      const card = project(this.state, job.target.boardId).find((c) => c.id === job.placementId);
      if (this.active === job.target.boardId) this.selected = [job.placementId];
      // Initial preview is explicit; opening a board never resumes collection work.
      if (card) await refreshLink(this, card, true);
      this.notify();
    } catch (e) {
      this.fail(e);
    }
  }
  captureImport(x = 160, y = 180, imageOnly = false) {
    const board = this.state.boards.find((b) => b.id === this.active);
    return board
      ? { boardId: board.id, boardRevision: board.revision, x, y, imageOnly }
      : undefined;
  }
  async importFiles(files: File[], target = this.captureImport()) {
    if (!target) {
      this.fail(uiText("请先选择主题"));
      return;
    }
    for (const [i, file] of files.entries()) {
      const ok = await this.importFile(file, {
        ...target,
        boardRevision: target.boardRevision + i,
        x: target.x + i * 32,
        y: target.y + i * 32,
      });
      if (!ok) break;
    }
  }
  async importFile(file: File, target = this.captureImport()) {
    if (!this.writable) {
      this.fail(uiText("另一窗口正在编辑，本窗口只读"));
      return;
    }
    if (this.busy) {
      this.fail(uiText("正在保存，请稍后再导入"));
      return;
    }
    // yj-patch: workspace:universalMediaLimit
    if (
      !target ||
      !this.state.boards.some((b) => b.id === target.boardId) ||
      file.size > MAX_FILE_BYTES ||
      !file.size ||
      file.name.length > 200
    ) {
      this.fail(uiText("请选择主题；单附件上限 32 MiB"));
      return;
    }
    const upload = new Upload(
      file,
      target.boardId,
      target.boardRevision,
      target,
    );
    this.uploads.push(upload);
    this.status = uiText("附件处理中 · 尚未确认摆放");
    await upload.resume(this);
    return upload.done;
  }
  async reference(sourceId: string) {
    if (!this.writable) return;
    const id = crypto.randomUUID();
    await this.run({
      type: "layout.patch",
      boardId: this.active,
      placements: [
        { id, boardId: this.active, sourceId, x: 160, y: 180, w: 300, h: 200 },
      ],
    });
    this.selected = [id];
    this.notify();
  }
  async patch(
    placements: Placement[] = [],
    relations: Relation[] = [],
    committed?: (result: Result) => void,
  ) {
    const result = await this.run(
      {
        type: "layout.patch",
        boardId: this.active,
        placements,
        relations,
      },
      undefined,
      true,
      committed,
    );
    if (result?.status !== "committed") {
      // A rejected/unknown gesture must not remain as an apparently saved preview.
      this.geometryGeneration++;
      this.notify();
    }
    return result;
  }
  // yj-patch: workspace:removeTrashOption
  async remove(
    ids = this.selected,
    relationIds = this.selectedRelations,
    options?: { trashReason?: "delete" | "stash" | "ungroup" | "revert" },
  ) {
    if (!this.writable) {
      this.fail(uiText("另一窗口正在编辑，本窗口只读"));
      return;
    }
    const selected = [...ids];
    const relations = relationIds.filter((id) =>
      this.relations.some((e) => e.id === id),
    );
    if (!selected.length && !relations.length) return;
    const dirty = this.cards.filter(
      (c) => selected.includes(c.id) && this.nodeState(c).dirty,
    );
    if (this.busy || dirty.length) {
      for (const card of dirty) {
        void this.saveTitle(card);
        if (!card.frame && !card.subBoardId && card.sourceId) void this.saveSource(card);
      }
      this.error =
        uiText("尚未删除：正在保存或有未保存文字；确认保存后请再删除，草稿仍保留");
      this.notify();
      return;
    }
    const boardPlacements = this.gesturePlacements.filter(
      (p) => p.boardId === this.active,
    );
    const reflowed = applyColumnReflow(boardPlacements, [], new Set(selected));
    const result = await this.run({
      type: "layout.patch",
      boardId: this.active,
      ...(reflowed.length ? { placements: reflowed } : {}),
      removePlacements: selected,
      removeRelations: relations,
      ...(selected.length > 0
        ? { trashReason: options?.trashReason ?? "delete" }
        : {}),
    });
    if (result?.status === "committed") {
      this.selected = this.selected.filter((id) => !selected.includes(id));
      this.selectedRelations = this.selectedRelations.filter(
        (id) => !relations.includes(id),
      );
    }
    this.notify();
  }
  async duplicate(
    offset = { x: 40, y: 40 },
    hitFrames = false,
    ids = this.selected,
    mode: DuplicateMode = "smart",
    inPlace = !hitFrames,
  ) {
    if (!this.writable) return;
    const plan = buildDuplicateAction(this.duplicateCtx(), ids, {
      offset,
      inPlace,
      mode,
    });
    if (!plan) {
      if (
        ids.length > 0 &&
        this.cards.some((c) => ids.includes(c.id) && Boolean(c.subBoardId))
      ) {
        this.fail(uiText("子画板入口暂不支持创建副本"), true);
      }
      return;
    }
    const result = plan.action
      ? await this.run(plan.action, undefined, true)
      : await this.patch(plan.placements, plan.relations);
    if (result?.status === "committed") this.selected = plan.newPlacementIds;
    this.notify();
  }
  previewView(view: Partial<View>) {
    const next = { ...this.view, ...view };
    if (JSON.stringify(next) === JSON.stringify(this.view)) return;
    this.view = next;
    if (this.active) {
      this.viewGeneration++;
      this.viewBlocked = false;
      this.status = uiText("有未保存视图");
    }
    this.notify();
  }
  async saveView() {
    if (
      !this.active ||
      !this.writable ||
      this.viewGeneration === this.confirmedViewGeneration
    )
      return;
    if (this.viewBlocked || this.error) return;
    this.viewIntent = true;
    if (
      this.busy ||
      this.layoutDraining ||
      this.pending ||
      this.drainingSaves ||
      this.rejectedDrafts.length
    )
      return;
    if (this.saveIntents.size) {
      await this.drainSaves();
      return;
    }
    this.viewIntent = false;
    const sent = this.viewGeneration;
    const view = { ...this.view, boardId: this.active };
    const result = await this.run(
      { type: "view.set", view },
      undefined,
      false,
      () => {
        this.confirmedViewGeneration = sent;
      },
    );
    if (result?.status !== "committed") {
      this.viewBlocked = true;
      this.viewIntent = false;
    }
    if (
      this.viewGeneration !== this.confirmedViewGeneration &&
      !this.viewBlocked &&
      !this.error &&
      !this.pending
    ) {
      this.viewIntent = true;
      this.scheduleSaves();
    }
    if (!this.pending && !this.error)
      this.status = this.hasDirty() ? uiText("有未保存草稿或视图") : uiText("已确认保存");
    this.notify();
  }
  async setPanel(panel: Panel) {
    this.previewView({ panel });
    await this.saveView();
  }
  async createSubBoard(
    subBoard: {
      id: string;
      title: string;
      icon?: SubBoardIconId;
      accent?: SubBoardAccentId;
      coverAttachmentId?: string;
      coverPreset?: SubBoardCoverPresetId;
      coverStyle?: SubBoardCoverStyle;
    },
    placement: Placement,
    boardId = this.active,
  ) {
    return this.run(
      {
        type: "subboard.create",
        boardId,
        subBoard,
        placement,
      },
      undefined,
      true,
      () => {
        this.selected = [placement.id];
        this.selectedRelations = [];
      },
    );
  }
  async updateBoard(
    id: string,
    patch: Omit<Extract<Action, { type: "board.update" }>, "type" | "id">,
  ) {
    return this.run({
      type: "board.update",
      id,
      ...patch,
    });
  }
  async packSubBoard(
    action: Omit<Extract<Action, { type: "subboard.pack" }>, "type">,
  ) {
    return this.run(
      {
        type: "subboard.pack",
        ...action,
      },
      undefined,
      true,
      () => {
        this.selected = [action.portalPlacement.id];
        this.selectedRelations = [];
      },
    );
  }
  // yj-patch: workspace:boardDeleteLifecycle
  protected onActiveBoardFallback(
    _boardId: string,
    _hadSavedView: boolean,
    _prevPanel: Panel,
  ) {}
  private pruneDeletedBoardsState(
    deletedBoardIds: readonly string[],
    prevParents: ReadonlyMap<string, string | undefined>,
  ) {
    if (!deletedBoardIds.length) return;
    const deletedSet = new Set(deletedBoardIds);
    const aliveSources = new Set(this.state.sources.map((s) => s.id));
    const keepCmd = (cmdId: string) => {
      const boards = this.historyBoards.get(cmdId);
      if (boards && [...boards].some((id) => deletedSet.has(id))) {
        this.historyBoards.delete(cmdId);
        this.historySources.delete(cmdId);
        return false;
      }
      const sid = this.historySources.get(cmdId);
      if (sid && !aliveSources.has(sid)) {
        this.historyBoards.delete(cmdId);
        this.historySources.delete(cmdId);
        return false;
      }
      return true;
    };
    this.history = this.history.filter(keepCmd);
    this.redoIds = this.redoIds.filter(keepCmd);
    for (const [cmdId, sid] of [...this.historySources]) {
      if (!aliveSources.has(sid)) {
        this.historySources.delete(cmdId);
      }
    }
    for (const [k, td] of this.titleDrafts) {
      if (
        deletedSet.has(td.target.boardId) ||
        (td.target.subBoardId && deletedSet.has(td.target.subBoardId))
      ) {
        this.titleDrafts.delete(k);
      }
    }
    for (const sid of [...this.drafts.keys()]) {
      if (!aliveSources.has(sid)) {
        this.drafts.delete(sid);
        this.saveIntents.delete(sid);
        this.pausedSources.delete(sid);
      }
    }
    if (this.active && !this.state.boards.some((b) => b.id === this.active)) {
      const fallback = resolveFallbackBoardId(this.state.boards, this.active, prevParents);
      const prevPanel = { ...this.view.panel };
      this.gestureEpoch++;
      this.selected = [];
      this.selectedRelations = [];
      this.viewGeneration = 0;
      this.confirmedViewGeneration = 0;
      this.viewIntent = false;
      this.viewBlocked = false;
      if (fallback) {
        this.active = fallback;
        const savedView = this.state.views.find(
          (v) => v.id === this.device + "_" + fallback,
        );
        this.view = savedView ?? {
          id: this.device + "_" + fallback,
          boardId: fallback,
          revision: 0,
          x: 0,
          y: 0,
          zoom: 1,
          panel: prevPanel,
        };
        this.onActiveBoardFallback(fallback, Boolean(savedView), prevPanel);
      } else {
        this.active = "";
        this.screen = "home";
        this.onActiveBoardFallback("", false, prevPanel);
      }
      this.notify();
    }
  }
  async deleteBoard(
    boardId: string,
    options?: { trashOrphanNotes?: boolean },
  ): Promise<Result | null> {
    const prevParents = new Map(
      this.state.boards.map((b) => [b.id, b.parentBoardId]),
    );
    const deletedIds = getDescendantBoardIds(this.state.boards, boardId);
    const res = await this.run(
      {
        type: "board.delete",
        boardId,
        ...(options?.trashOrphanNotes !== undefined
          ? { trashOrphanNotes: options.trashOrphanNotes }
          : {}),
      },
      undefined,
      false,
    );
    if (res?.status === "committed") {
      this.pruneDeletedBoardsState(
        deletedIds.length ? deletedIds : [boardId],
        prevParents,
      );
    }
    return res;
  }
  async emptyTrash(options?: {
    trashOrphanNotes?: boolean;
    deleteSubBoards?: boolean;
  }): Promise<{
    clearedCount: number;
    trashedVaultFiles: number;
    protectedCustomNotes: number;
    purgedCommandIds?: string[];
    deletedBoardIds?: string[];
  }> {
    const prevParents = new Map(
      this.state.boards.map((b) => [b.id, b.parentBoardId]),
    );
    const prevTrashGen = this.trashGeneration;
    const res = await this.api<{
      clearedCount: number;
      trashedVaultFiles: number;
      protectedCustomNotes: number;
      purgedCommandIds?: string[];
      deletedBoardIds?: string[];
    }>("trash/empty", {
      trashOrphanNotes: options?.trashOrphanNotes === true,
      deleteSubBoards: options?.deleteSubBoards === true,
    });
    if (res.deletedBoardIds?.length) {
      this.pruneDeletedBoardsState(res.deletedBoardIds, prevParents);
    }
    if (res.clearedCount > 0 && this.trashGeneration === prevTrashGen) {
      this.trashGeneration++;
      this.notify();
    }
    return res;
  }
  async recreateSubBoardPortal(subBoardId: string): Promise<Result | null> {
    const built = buildRecreatePortalPlacement({
      snapshot: this.state,
      subBoardId,
      placementId: crypto.randomUUID(),
    });
    if (!built.ok) {
      this.fail(built.reason, true);
      return null;
    }
    return this.run(
      {
        type: "layout.patch",
        boardId: built.parentBoardId,
        placements: [built.placement],
      },
      undefined,
      true,
      () => {
        if (this.active === built.parentBoardId) {
          this.selected = [built.placement.id];
          this.selectedRelations = [];
        }
      },
    );
  }
  exportDrafts() {
    const blob = new Blob(
      [
        JSON.stringify(
          {
            titles: [...this.titleDrafts.values()].filter((d) => d.dirty || d.pending),
            sources: [...this.drafts].map(([id, d]) => ({
              sourceId: id,
              ...d,
            })),
            view: this.view,
            rejectedCommands: this.rejectedDrafts,
            pending: this.pending,
            links: this.linkImports
              .filter((u) => !u.done)
              .map((u) => ({
                url: u.url,
                target: u.target,
                sourceId: u.sourceId,
                placementId: u.placementId,
                sourceConfirmed: u.sourceConfirmed,
                error: u.error,
              })),
            uploads: this.uploads
              .filter((u) => !u.done)
              .map((u) => ({
                name: u.file.name,
                boardId: u.boardId,
                boardRevision: u.boardRevision,
                sourceId: u.sourceId,
                placementId: u.placementId,
                attachmentId: u.attachmentId,
                sourceConfirmed: u.sourceConfirmed,
                blocked: u.blocked,
                error: u.error,
              })),
          },
          null,
          2,
        ),
      ],
      { type: "application/json" },
    );
    // yj-patch: workspace:downloadDocument
    const a = createDetachedElement(hostPortalRoot().ownerDocument, "a");
    a.href = URL.createObjectURL(blob);
    a.download = "workbench-unsaved-drafts.json";
    a.click();
    URL.revokeObjectURL(a.href);
  }
}
