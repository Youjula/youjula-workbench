import { runtimeTimers, tr, uiText } from "../../shared/index.ts";
import {
  applyColumnReflow,
  basenameOfPath,
  computeChecklistHeight,
  defaultDocumentPlacementSize,
  frameTarget,
  parseLiveFrameConfig,
  serializeLiveFrameConfig,
  type Placement,
  type useWorkspace,
} from "../../core/index.ts";
import { computeStaggeredDropPoint } from "./unsorted-order.ts";
import { normalizeInboxPath } from "./unsorted-storage.ts";
import type { TimelineEntry, TimelineStatus } from "../timeline/model.ts";
import type { TimelineService } from "../timeline/index.ts";

type WorkbenchWorkspace = ReturnType<typeof useWorkspace>;

export function safeSiteName(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.replace(/^www\./i, "");
  } catch {
    return "";
  }
}

export async function waitWorkspaceIdle(
  w: WorkbenchWorkspace,
  maxMs: number,
): Promise<void> {
  const deadline = Date.now() + maxMs;
  while ((w.busy || w.pending) && Date.now() < deadline) {
    await new Promise((r) => runtimeTimers.setTimeout(r, 30));
  }
}

function buildExcerptText(entry: TimelineEntry): { title: string; text: string } {
  const rawLine =
    entry.title ||
    entry.bodyMarkdown
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find(Boolean) ||
    uiText("待整理线索");
  const title = rawLine.slice(0, 80);
  const noExtPath = entry.path.replace(/\.md$/i, "");
  const body = (entry.bodyMarkdown || entry.rawBody || title).trim();
  return { title, text: `${body}\n\n来源时间轴：[[${noExtPath}]]` };
}

/**
 * Place an unsorted entry onto the active board strictly through `Workspace`'s
 * atomic command queue so column reflow and single-step `Ctrl+Z` work identically
 * to native canvas cards (no orphan `unsorted-src-*` sources).
 */
export async function execPlaceUnsortedEntry({
  w,
  timelineService,
  entry,
  flowX,
  flowY,
  stagger,
  reloadUnsorted,
  pushToast,
}: {
  w: WorkbenchWorkspace;
  timelineService?: TimelineService;
  entry: TimelineEntry;
  flowX: number;
  flowY: number;
  stagger?: boolean;
  reloadUnsorted: () => Promise<void>;
  pushToast: (
    message: string,
    onUndo?: () => Promise<void>,
    undoLabel?: string,
  ) => void;
}): Promise<void> {
  if (!w.active || !w.writable) return;
  await waitWorkspaceIdle(w, 2000);
  if (w.busy) {
    pushToast(uiText("画布正在保存上一项修改，请稍后再放入"));
    return;
  }
  const boardId = w.active;
  const boardPlacements = w.state.placements.filter((p) => p.boardId === boardId);
  const dropPt = stagger
    ? computeStaggeredDropPoint(flowX, flowY, boardPlacements)
    : { x: Math.round(flowX), y: Math.round(flowY) };
  const prevStatus = entry.status;

  try {
    if (entry.sourceId) {
      const existingSrc = w.state.sources.find((s) => s.id === entry.sourceId);
      if (existingSrc) {
        const curVer = w.state.versions.find((v) => v.id === existingSrc.versionId);
        const docSize =
          existingSrc.kind === "document"
            ? defaultDocumentPlacementSize(
                curVer?.file?.mime,
                curVer?.file?.name || curVer?.title || entry.title,
              )
            : null;
        const base: Placement = {
          id: `unsorted-place-${crypto.randomUUID()}`,
          boardId,
          sourceId: existingSrc.id,
          x: dropPt.x,
          y: dropPt.y,
          w: docSize
            ? docSize.w
            : existingSrc.kind === "link"
              ? 360
              : existingSrc.kind === "cast"
                ? 350
                : existingSrc.kind === "checklist"
                  ? 300
                  : 340,
          h: docSize
            ? docSize.h
            : existingSrc.kind === "cast"
              ? 400
              : existingSrc.kind === "link"
                ? 320
                : existingSrc.kind === "checklist"
                  ? computeChecklistHeight(curVer?.text ?? "")
                  : 240,
        };
        const hitFrame = frameTarget(base, boardPlacements);
        if (hitFrame) base.frameId = hitFrame.id;
        const res = await w.patch(applyColumnReflow(boardPlacements, [base]), [], () => {
          w.selected = [base.id];
          w.selectedRelations = [];
        });
        if (!res || res.status !== "committed") return;
        await reloadUnsorted();
        pushToast(uiText("已将「{}」放到画布", entry.title || uiText("线索")), async () => {
          await w.undo(false);
          await reloadUnsorted();
        });
        return;
      }
    }

    if (entry.sourceUrl) {
      const target = w.captureImport(dropPt.x, dropPt.y, false);
      await w.importLink(entry.sourceUrl, target);
      if (timelineService && prevStatus === "待整理") {
        try {
          await timelineService.updateStatus(entry, "整理中");
        } catch { /* The link is already on the board. Keep undo available if its source note moved. */ }
      }
      await reloadUnsorted();
      pushToast(uiText("已将「{}」放到画布", entry.title || uiText("链接")), async () => {
        await w.undo(false);
        if (timelineService && prevStatus === "待整理") {
          try {
            await timelineService.restoreNoteStatus(entry.path, "待整理");
          } catch (err) { pushToast(uiText("状态更新失败：") + String(err)); }
        }
        await reloadUnsorted();
      });
      return;
    }

    const sourceId = `unsorted-src-${crypto.randomUUID()}`;
    const placementId = `unsorted-place-${crypto.randomUUID()}`;
    const kind: "note" | "checklist" = entry.kind === "checklist" ? "checklist" : "note";
    const { title, text } = buildExcerptText(entry);
    const base: Placement = {
      id: placementId,
      boardId,
      sourceId,
      x: dropPt.x,
      y: dropPt.y,
      w: kind === "checklist" ? 300 : 340,
      h: kind === "checklist" ? computeChecklistHeight(text) : 240,
    };
    const hitFrame = frameTarget(base, boardPlacements);
    const res = hitFrame
      ? await w.run(
          {
            type: "cards.duplicate",
            boardId,
            clonedSources: [{ id: sourceId, kind, title, text }],
            placements: applyColumnReflow(boardPlacements, [
              { ...base, frameId: hitFrame.id },
            ]),
          },
          undefined,
          true,
          () => {
            w.selected = [placementId];
            w.selectedRelations = [];
          },
        )
      : await w.run(
          {
            type: "cards.create",
            boardId,
            items: [{ id: sourceId, kind, title, text, placement: base }],
          },
          undefined,
          true,
          () => {
            w.selected = [placementId];
            w.selectedRelations = [];
          },
        );
    if (!res || res.status !== "committed") return;
    if (timelineService && prevStatus === "待整理") {
      try {
        await timelineService.updateStatus(entry, "整理中");
      } catch { /* The placement is committed. Refresh from disk even if the source note changed. */ }
    }
    await reloadUnsorted();
    pushToast(uiText("已将「{}」放到画布", title), async () => {
      await w.undo(false);
      if (timelineService && prevStatus === "待整理") {
        try {
          await timelineService.restoreNoteStatus(entry.path, "待整理");
        } catch (err) { pushToast(uiText("状态更新失败：") + String(err)); }
      }
      await reloadUnsorted();
    });
  } catch (err) {
    pushToast(uiText("放到画布失败：") + String(err));
  }
}

export interface StashedCardRecord {
  cardId: string;
  sourceId: string;
  notePath: string | null;
  prevStatus: TimelineStatus | null;
  externalLivePath?: string;
}

/**
 * Stash one or multiple canvas cards (including `live-frame` cards) back into
 * `待整理` in one atomic `Workspace.remove` step while preserving original files.
 */
export async function execStashCanvasCards({
  w,
  timelineService,
  cardIds,
  agentDirPrefix,
  onAddStashedLivePaths,
  onRemoveStashedLivePaths,
  reloadUnsorted,
  pushToast,
  onBadgeBump,
  onAfterStashKeys,
}: {
  w: WorkbenchWorkspace;
  timelineService?: TimelineService;
  cardIds: readonly string[];
  agentDirPrefix: string;
  onAddStashedLivePaths: (paths: readonly string[]) => void;
  onRemoveStashedLivePaths: (paths: readonly string[]) => void;
  reloadUnsorted: () => Promise<void>;
  pushToast: (
    message: string,
    onUndo?: () => Promise<void>,
    undoLabel?: string,
  ) => void;
  onBadgeBump: () => void;
  onAfterStashKeys?: (keys: readonly string[]) => void;
}): Promise<boolean> {
  if (!w.active || !w.writable || cardIds.length === 0) return false;
  const boardId = w.active;
  const uniqueIds = [...new Set(cardIds)];
  const candidates = uniqueIds
    .map((id) => w.cards.find((c) => c.id === id))
    .filter((c): c is NonNullable<typeof c> => Boolean(c));
  const skippedSubboard = candidates.some((c) => Boolean(c.subBoardId));
  const stashable = candidates.filter((c) => !c.frame && !c.subBoardId);
  if (stashable.length === 0) {
    if (skippedSubboard) {
      pushToast(uiText("子画板入口暂不支持收进待整理；如需移除请拖入左下角垃圾桶"));
    }
    return false;
  }

  const savingMessage = uiText("画布正在保存上一项移动，请稍后再收进待整理");
  const saveFailed = tr("有修改未能保存，已取消移入待整理。", "Some changes could not be saved. The cards remain on the board.");
  await waitWorkspaceIdle(w, 2500);
  if (w.busy || w.pending || w.active !== boardId || !w.writable) {
    pushToast(savingMessage);
    return false;
  }
  if (w.hasDirty()) {
    try {
      await w.flush();
    } catch {
      pushToast(saveFailed);
      return false;
    }
    // Draft conflicts and failed view saves can leave flush resolved with edits pending.
    await waitWorkspaceIdle(w, 1500);
    if (w.busy || w.pending || w.hasDirty() || w.error) {
      pushToast(saveFailed);
      return false;
    }
  }

  const stashIds = stashable.map((c) => c.id);
  if (w.active !== boardId || !w.writable || stashIds.some((id) => !w.cards.some((c) => c.id === id))) {
    pushToast(tr("画板已变更，请重新选择卡片。", "The board changed. Select the cards again."));
    return false;
  }
  w.selected = stashIds;
  w.selectedRelations = [];
  await w.remove(stashIds, [], { trashReason: "stash" });
  if (w.state.placements.some((p) => stashIds.includes(p.id))) {
    pushToast(w.error || savingMessage);
    return false;
  }

  const records: StashedCardRecord[] = [];
  let statusFailed = false;
  const addedLivePaths: string[] = [];
  for (const card of stashable) {
    if (card.kind === "live-frame") {
      const cfg = parseLiveFrameConfig(card.text);
      if (cfg?.path) {
        const norm = normalizeInboxPath(cfg.path);
        if (!norm.startsWith(agentDirPrefix)) {
          addedLivePaths.push(cfg.path);
        }
        records.push({
          cardId: card.id,
          sourceId: card.sourceId,
          notePath: null,
          prevStatus: null,
          externalLivePath: !norm.startsWith(agentDirPrefix) ? cfg.path : undefined,
        });
      }
      continue;
    }
    if (timelineService && card.sourceId) {
      try {
        const meta = await timelineService.markSourceUnsorted(card.sourceId);
        records.push({
          cardId: card.id,
          sourceId: card.sourceId,
          notePath: meta.notePath,
          prevStatus: meta.prevStatus,
        });
      } catch {
        statusFailed = true;
      }
    }
  }
  if (addedLivePaths.length > 0) onAddStashedLivePaths(addedLivePaths);
  if (onAfterStashKeys) {
    const stashKeys = records
      .map((r) => (r.notePath ? r.notePath : r.externalLivePath ? `ai-output:${r.externalLivePath}` : ""))
      .filter(Boolean);
    if (stashKeys.length > 0) onAfterStashKeys(stashKeys);
  }

  await reloadUnsorted();
  onBadgeBump();

  const label =
    stashable.length === 1
      ? `「${stashable[0].link?.displayTitle || stashable[0].title || uiText("卡片")}」`
      : uiText("{} 张卡片", stashable.length);
  const skipNote = skippedSubboard ? uiText("（已跳过子画板入口）") : "";
  const message = statusFailed
    ? tr("卡片已移出画板，部分笔记状态未更新。", "Cards removed from the board. Some note statuses could not be updated.")
    : uiText("已将{}收进待整理{}", label, skipNote);
  pushToast(message, async () => {
    await w.undo(false);
    if (timelineService) {
      for (const rec of records) {
        if (rec.notePath && rec.prevStatus) {
          try {
            await timelineService.restoreNoteStatus(rec.notePath, rec.prevStatus);
          } catch (err) { pushToast(uiText("状态更新失败：") + String(err)); }
        }
      }
    }
    if (addedLivePaths.length > 0) onRemoveStashedLivePaths(addedLivePaths);
    await reloadUnsorted();
  });
  return true;
}

export async function execPlaceAiOutputFile({
  w,
  filePath,
  flowX,
  flowY,
  stagger,
  wasStashed,
  clearSessionNewAiPath,
  onRemoveStashedLivePaths,
  onAddStashedLivePaths,
  pushToast,
}: {
  w: WorkbenchWorkspace;
  filePath: string;
  flowX: number;
  flowY: number;
  stagger?: boolean;
  wasStashed?: boolean;
  clearSessionNewAiPath: (filePath: string) => void;
  onRemoveStashedLivePaths?: (paths: readonly string[]) => void;
  onAddStashedLivePaths?: (paths: readonly string[]) => void;
  pushToast: (
    message: string,
    onUndo?: () => Promise<void>,
    undoLabel?: string,
  ) => void;
}): Promise<void> {
  if (!w.active || !w.writable) return;
  await waitWorkspaceIdle(w, 2000);
  if (w.busy) {
    pushToast(uiText("画布正在保存上一项修改，请稍后再放入"));
    return;
  }
  const boardId = w.active;
  const dropPt = stagger
    ? computeStaggeredDropPoint(
        flowX,
        flowY,
        w.state.placements.filter((p) => p.boardId === boardId),
      )
    : { x: Math.round(flowX), y: Math.round(flowY) };
  const created = await w.createCard(
    "live-frame",
    dropPt.x,
    dropPt.y,
    basenameOfPath(filePath),
    serializeLiveFrameConfig({ path: filePath }),
  );
  if (created) {
    clearSessionNewAiPath(filePath);
    onRemoveStashedLivePaths?.([filePath]);
    pushToast(uiText("已将「{}」放到画布", basenameOfPath(filePath)), async () => {
      await w.undo(false);
      if (wasStashed) onAddStashedLivePaths?.([filePath]);
    });
  }
}
