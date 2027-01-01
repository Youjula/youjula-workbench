// yj-patch: uiLanguage:linkImport
import { runtimeTimers, uiText } from "../../../shared/index.ts";
import type { Card, Snapshot } from "../../shared/domain/model.ts";
import { applyColumnReflow } from "../../shared/domain/frames.ts";
import { boundedLinkHeight, measuredLinkHeight } from "./linkCardLayout";
import type {
  Action,
  Command,
  Result,
} from "../../shared/contracts/commands.ts";
export interface LinkPort {
  token?: string;
  active?: string;
  gestureEpoch?: number;
  state: Snapshot;
  writable: boolean;
  busy: boolean;
  error: string;
  rejectedDrafts: Command[];
  drafts: Map<string, { dirty: boolean }>;
  api(path: string, body?: unknown): Promise<unknown>;
  run(
    action: Action,
    expected?: Record<string, number>,
    history?: boolean,
    committed?: (result: Result) => void,
  ): Promise<Result | null>;
  fail(error: unknown): void;
  notify(): void;
}
import {
  singleLink,
  unavailableLinkPreview,
  validateLink,
  type LinkMetadata,
} from "../../shared/domain/links.ts";
// Session-only ownership: old/reopened cards are never resized automatically.
const automatic = new WeakMap<LinkPort, Map<string, { version?: string; measuring?: boolean }>>();
export function cancelLinkAutoSize(w: LinkPort, id?: string) {
  if (id) automatic.get(w)?.delete(id);
  else automatic.get(w)?.clear();
}
// yj-patch: linkImport:hasPendingLinkAutoSize
export function hasPendingLinkAutoSize(w: LinkPort, nodes: readonly { id: string }[]) {
  const ids = automatic.get(w);
  if (!ids?.size) return false;
  return nodes.some((n) => ids.has(n.id));
}
export class LinkImport {
  readonly sourceId = crypto.randomUUID();
  readonly placementId = crypto.randomUUID();
  readonly url: string;
  readonly target: {
    boardId: string;
    boardRevision: number;
    x: number;
    y: number;
  };
  sourceConfirmed = false;
  sourceRevision = 0;
  running = false;
  done = false;
  blocked = false;
  error = "";
  constructor(url: string, target: LinkImport["target"]) {
    const valid = singleLink(url);
    if (!valid) throw Error(uiText("请输入单个无凭据的 HTTP(S) 链接"));
    this.url = valid;
    this.target = { ...target };
  }
  async resume(w: LinkPort) {
    if (this.running || this.done || this.blocked || w.busy || !w.writable)
      return;
    this.running = true;
    this.error = "";
    w.notify();
    try {
      this.blocked = w.rejectedDrafts.some(
        (c) =>
          (c.action.type === "source.create" &&
            c.action.id === this.sourceId) ||
          (c.action.type === "layout.patch" &&
            c.action.placements?.some((p) => p.id === this.placementId)),
      );
      if (this.blocked)
        throw Error(
          uiText("原命令已拒绝；请在项目共享来源中明确重新引用，不自动改投主题"),
        );
      if (!this.sourceConfirmed) {
        const title = new URL(this.url).hostname.slice(0, 200);
        const link = unavailableLinkPreview(this.url);
        const result = await w.run(
          {
            type: "source.create",
            id: this.sourceId,
            kind: "link",
            title,
            text: this.url,
            link,
          },
          {},
          false,
          (r) => {
            this.sourceConfirmed = true;
            this.sourceRevision = r.revisions["source:" + this.sourceId];
          },
        );
        if (result?.status !== "committed")
          throw Error(w.error || uiText("请先对账原命令，再继续原主题摆放"));
      }
      const result = await w.run(
        {
          type: "layout.patch",
          boardId: this.target.boardId,
          placements: [
            {
              id: this.placementId,
              boardId: this.target.boardId,
              sourceId: this.sourceId,
              x: this.target.x,
              y: this.target.y,
              w: 360,
              h: 180,
            },
          ],
        },
        {
          ["board:" + this.target.boardId]: this.target.boardRevision,
          ["source:" + this.sourceId]: this.sourceRevision,
        },
        true,
        () => {
          this.done = true;
          const ids = automatic.get(w) ?? new Map<string, { version?: string; measuring?: boolean }>();
          ids.set(this.placementId, {});
          automatic.set(w, ids);
        },
      );
      if (result?.status !== "committed")
        throw Error(w.error || uiText("请先对账原命令，再继续原主题摆放"));
    } catch (e) {
      this.blocked = w.rejectedDrafts.some(
        (c) =>
          (c.action.type === "source.create" &&
            c.action.id === this.sourceId) ||
          (c.action.type === "layout.patch" &&
            c.action.placements?.some((p) => p.id === this.placementId)),
      );
      this.error = uiText("原链接保留；") + String(e);
      w.fail(this.error);
    } finally {
      this.running = false;
      w.notify();
    }
  }
}
// yj-patch: linkImport:preflightLinkPreview
// Paste-time warmup: start the preview request while source.create/layout.patch persist.
// The host service dedups in-flight requests and caches complete results; the pending
// promise is also handed to the import's first refresh so partial results are not refetched.
const preflights = new WeakMap<LinkPort, Map<string, Promise<unknown>>>();
export function preflightLinkPreview(w: LinkPort, url: string): void {
  const valid = singleLink(url);
  if (!valid) return;
  const pending = w.api("link-preview", { url: valid });
  void pending.catch(() => {});
  const map = preflights.get(w) ?? new Map<string, Promise<unknown>>();
  preflights.set(w, map);
  map.delete(valid);
  map.set(valid, pending);
  while (map.size > 8) map.delete(map.keys().next().value as string);
}
function takePreflight(w: LinkPort, url: string): Promise<unknown> | undefined {
  const map = preflights.get(w);
  const pending = map?.get(url);
  map?.delete(url);
  return pending;
}
const requests = new WeakMap<LinkPort, Set<string>>();
// yj-patch: linkImport:isLinkRefreshing
export function isLinkRefreshing(w: LinkPort, sourceId: string): boolean {
  return Boolean(requests.get(w)?.has(sourceId));
}
const stages = new WeakMap<
  LinkPort,
  Map<string, { version: string; link: LinkMetadata }>
>();
/** Finish only this session's new card, through the existing mounted-card watcher. */
async function fitNewLink(w: LinkPort, card: Card) {
  const owner = automatic.get(w)?.get(card.id);
  if (!owner?.version || owner.measuring || requests.get(w)?.has(card.sourceId) ||
      stages.get(w)?.has(card.sourceId)) return;
  const eligible = () => {
    const placement = w.state.placements.find((p) => p.id === card.id);
    const source = w.state.sources.find((s) => s.id === card.sourceId);
    if (!placement || placement.sourceId !== card.sourceId || placement.boardId !== card.boardId ||
        placement.versionId || placement.w !== 360 || placement.h !== 180 ||
        source?.versionId !== owner.version) {
      cancelLinkAutoSize(w, card.id);
      return undefined;
    }
    // yj-patch: linkImport:fitUnavailableToo
    return automatic.get(w)?.get(card.id) === owner &&
      w.active === card.boardId && w.writable && !w.busy &&
      !w.drafts.get(card.sourceId)?.dirty && !card.versionId &&
      card.resolvedVersionId === owner.version && (card.link?.status === "ready" || card.link?.status === "unavailable")
      ? placement : undefined;
  };
  if (!eligible()) return;
  owner.measuring = true;
  const epoch = w.gestureEpoch;
  try {
    const measured = await measuredLinkHeight(w, card.id, owner.version);
    const placement = eligible();
    const revision = w.state.boards.find((b) => b.id === card.boardId)?.revision;
    if (!placement || measured === undefined || !Number.isFinite(measured) ||
        epoch !== w.gestureEpoch || revision === undefined) return;
    const height = boundedLinkHeight(measured);
    // Exactly one command: an unknown ACK must use normal reconciliation, not replay.
    cancelLinkAutoSize(w, card.id);
    // yj-patch: linkImport:notifyOnSameHeightAutoFit
    if (height !== placement.h) {
      const boardPlacements = w.state.placements.filter(
        (p) => p.boardId === card.boardId,
      );
      const reflowed = applyColumnReflow(boardPlacements, [
        { ...placement, h: height },
      ]);
      await w.run(
        {
          type: "layout.patch",
          boardId: card.boardId,
          placements: reflowed,
        },
        { ["board:" + card.boardId]: revision },
        true,
      );
    } else w.notify();
  } finally {
    owner.measuring = false;
  }
}
export function linkStage(w: LinkPort, card: Card) {
  const stage = stages.get(w)?.get(card.sourceId);
  return stage &&
    !card.versionId &&
    stage.version === card.resolvedVersionId &&
    !w.drafts.get(card.sourceId)?.dirty
    ? stage.link
    : undefined;
}
export function preservePreview(
  previous: LinkMetadata,
  next: LinkMetadata,
): LinkMetadata {
  if (previous.quality === "complete" && next.quality !== "complete")
    return { ...previous, reason: ("更新不完整，保留上次完整预览；" + (next.reason ?? next.quality ?? "未知质量")).slice(0,300) };
  if (previous.targetId && next.targetId !== previous.targetId)
    return { ...previous, reason: "作品身份不一致，保留上次预览" };
  // Failed saves cannot establish image identity or a changed gallery. Keep the
  // old preview intact; new successful attachments remain managed, never deleted.
  if (next.imageSaveFailures && (previous.coverId || previous.imageIds?.length))
    return { ...previous, imageSaveFailures: next.imageSaveFailures,
      reason: ("本次图片部分保存失败，保留上次预览；" + (next.reason ?? "")).slice(0,300) };
  next = {
    ...next,
    originalUrl: previous.originalUrl,
    displayTitle: previous.displayTitle,
    manualCoverId: previous.manualCoverId,
    karakeep: previous.karakeep ?? next.karakeep,
  };
  if (next.status !== "ready") {
    // yj-patch: linkImport:preserveTruncatedHost
    const prevHost = new URL(previous.originalUrl).hostname;
    next = {
      ...next,
      title:
        next.title === prevHost || next.title === prevHost.slice(0, 200)
          ? previous.title
          : next.title,
      description: next.description || previous.description,
      coverId: next.coverId || previous.coverId,
      imageIds: next.imageIds?.length ? next.imageIds : previous.imageIds,
      author: next.author || previous.author,
      karakeep: next.karakeep || previous.karakeep,
    };
  }
  if (previous.status !== "ready") return next;
  if (next.status !== "ready")
    return {
      ...previous,
      resume: next.resume ?? previous.resume,
      reason: (
        "更新失败，保留上次成功预览；" + (next.reason ?? "请求失败")
      ).slice(0, 300),
    };
  if (previous.coverId && !next.coverId)
    return {
      ...next,
      coverId: previous.coverId,
      imageIds: previous.imageIds,
      reason: (
        "保留旧封面（非本次抓取）；" + (next.reason ?? "网站本次未提供封面")
      ).slice(0, 300),
    };
  return next;
}
/** Only original source/version/placement identities may receive this response. Never rebase. */
export async function correctLink(
  w: LinkPort,
  card: Card,
  fields: Pick<LinkMetadata, "displayTitle" | "manualCoverId">,
) {
  if (
    !card.link ||
    card.versionId ||
    !w.writable ||
    w.busy ||
    w.drafts.get(card.sourceId)?.dirty
  )
    return null;
  const link = { ...card.link, ...fields };
  validateLink(link);
  return w.run(
    {
      type: "source.update",
      id: card.sourceId,
      linkTarget: { boardId: card.boardId, placementId: card.id },
      title: link.displayTitle || link.title,
      text: card.text,
      link,
    },
    { ["source:" + card.sourceId]: card.sourceRevision },
    false,
  );
}
export async function refreshLink(
  w: LinkPort,
  card: Card,
  force = false,
  reconcile?: "automatic" | "manual",
) {
  if (!card.link || card.versionId || !w.writable || w.busy) return;
  if (!force && card.link.resume && Date.now() < card.link.resume.nextAt)
    return;
  const active = requests.get(w) ?? new Set<string>();
  requests.set(w, active);
  if (active.has(card.sourceId)) return;
  active.add(card.sourceId);
  w.notify();
  try {
    let link: LinkMetadata;
    try {
      const cached = stages.get(w)?.get(card.sourceId);
      // yj-patch: linkImport:manualForceRefresh
      const fetchPreview = () => w.api("link-preview", {
        url: card.link!.originalUrl,
        ...(reconcile === "manual" ? { force: true } : {}),
      });
      const warm = reconcile === "manual" ? undefined : takePreflight(w, card.link.originalUrl);
      const data =
        cached && cached.version === card.resolvedVersionId
          ? cached.link
          : await (warm ? warm.catch(fetchPreview) : fetchPreview());
      validateLink(data);
      link = data;
      if (
        link.originalUrl !== card.link.originalUrl ||
        (card.link.karakeep &&
          link.karakeep &&
          card.link.karakeep.instanceId !== link.karakeep.instanceId)
      )
        throw Error("Preview identity mismatch");
    } catch {
      link = { ...unavailableLinkPreview(card.link.originalUrl), reason: "预览请求失败；原内容保留，未写入收藏" };
    }
    link = preservePreview(card.link, link);
    const source = w.state.sources.find((s) => s.id === card.sourceId);
    const placement = w.state.placements.find(
      (p) =>
        p.id === card.id &&
        p.boardId === card.boardId &&
        p.sourceId === card.sourceId &&
        !p.versionId,
    );
    if (
      w.active !== card.boardId ||
      !source ||
      !placement ||
      source.revision !== card.sourceRevision ||
      source.versionId !== card.resolvedVersionId
    )
      return;
    if (!w.writable || w.busy || w.drafts.get(card.sourceId)?.dirty) {
      const pending = stages.get(w) ?? new Map<string, { version: string; link: LinkMetadata }>();
      pending.set(card.sourceId, { version: card.resolvedVersionId, link });
      stages.set(w, pending);
      return;
    }
    stages.get(w)?.delete(card.sourceId);
    await w.run(
      {
        type: "source.update",
        linkTarget: { boardId: card.boardId, placementId: card.id },
        id: card.sourceId,
        title:
          link.displayTitle ||
          (card.title !== card.link.title ? card.title : link.title),
        text: card.text,
        link,
      },
      { ["source:" + card.sourceId]: card.sourceRevision },
      false,
      (result) => {
        // Runs after authoritative readback, including later manual reconciliation.
        const owner = automatic.get(w)?.get(card.id);
        const source = w.state.sources.find((s) => s.id === card.sourceId);
        // yj-patch: linkImport:watchUnavailableVersion
        if (owner && source?.revision === result.revisions["source:" + card.sourceId])
          owner.version = (link.status === "ready" || link.status === "unavailable") ? source.versionId : undefined;
      },
    );
  } finally {
    active.delete(card.sourceId);
    w.notify();
  }
}

// yj-patch: linkImport:idleZeroInterval
export function hasWatchableLinkWork(w: LinkPort, card: Card): boolean {
  if (card.versionId) return false;
  return Boolean(
    stages.get(w)?.has(card.sourceId) ||
    automatic.get(w)?.has(card.id) ||
    requests.get(w)?.has(card.sourceId),
  );
}

/** Shared by the mounted card and deterministic local regression tests. No manual retry required. */
export function watchLink(
  w: LinkPort,
  current: () => Card | undefined,
  // yj-patch: linkImport:watchLinkInterval120
  interval = 120,
) {
  // A+B boundary: do not replay legacy resume/reconcile work on board entry.
  // Only finish an already received, locally staged result when writable.
  let timer: ReturnType<typeof runtimeTimers.setInterval> | undefined;
  let stopped = false;
  const stop = () => {
    stopped = true;
    if (timer !== undefined) {
      runtimeTimers.clearInterval(timer);
      timer = undefined;
    }
  };
  const settleCheck = () => {
    if (stopped) return;
    const card = current();
    if (!card || !hasWatchableLinkWork(w, card)) {
      stop();
    }
  };
  const tick = () => {
    if (stopped) return;
    const card = current();
    if (!card || !hasWatchableLinkWork(w, card)) {
      stop();
      return;
    }
    if (
      w.active !== card.boardId ||
      card.versionId ||
      w.busy ||
      !w.writable ||
      w.drafts.get(card.sourceId)?.dirty
    ) {
      return;
    }
    if (stages.get(w)?.has(card.sourceId)) {
      void refreshLink(w, card, true).catch((error) => w.fail(error)).finally(settleCheck);
    } else {
      void fitNewLink(w, card)
        .catch((error) => w.fail(error))
        .finally(settleCheck);
    }
  };
  tick();
  if (!stopped) {
    timer = runtimeTimers.setInterval(tick, interval);
  }
  return stop;
}
