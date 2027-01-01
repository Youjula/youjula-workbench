import { tr, getUiLanguage } from "../../shared/index.ts";
import {
  applyColumnReflow,
  computeChecklistHeight,
  defaultDocumentPlacementSize,
  frameTarget,
  type Placement,
} from "../../core/domain.ts";
import { ensureStarterBoard } from "../vault/index.ts";
import {
  parseMarkdownEntry,
  type TimelineEntry,
  type TimelineStatus,
} from "./timeline-model.ts";
import {
  isTimelineVaultFile,
  normalizeTimelinePath,
  type TimelineServiceDeps,
} from "./timeline-vault-io.ts";

function buildTimelineExcerptCard(
  entry: TimelineEntry,
  fallbackTitle: string,
): { cardTitle: string; cardText: string } {
  const rawLine =
    entry.title ||
    entry.bodyMarkdown
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find(Boolean) ||
    fallbackTitle;
  const cardTitle = rawLine.slice(0, 80);
  const noExtPath = entry.path.replace(/\.md$/i, "");
  const excerptBody = (entry.bodyMarkdown || entry.rawBody || cardTitle).trim();
  const cardText = (getUiLanguage() === "en" ? `${excerptBody}\n\nTimeline source: [[${noExtPath}]]` : `${excerptBody}\n\n来源时间轴：[[${noExtPath}]]`);
  return { cardTitle, cardText };
}

export async function sendTimelineEntryToCanvas(
  deps: TimelineServiceDeps,
  entry: TimelineEntry,
): Promise<void> {
  const { store, getTargetBoardId, onActivateWorkbench, onRefreshWorkbench } = deps;
  const targetId = getTargetBoardId?.();
  await store.ensureLoaded();
  if (!getTargetBoardId) await ensureStarterBoard(store);

  const snap = store.snapshot();
  const board = getTargetBoardId ? snap.boards.find((b) => b.id === targetId) : snap.boards[0];
  if (!board) {
    const message = getTargetBoardId ? tr("目标画板不可用，请重新选择画板后再发送", "Choose another board and try again.") : tr("找不到可用画板", "No board available");
    deps.notify?.(message);
    throw Error(message);
  }

  const pickFreeSpot = (boardId: string) => {
    const items = snap.placements.filter((p) => p.boardId === boardId && !p.frame);
    if (items.length === 0) return { x: 160, y: 180 };
    const maxRight = items.reduce((m, p) => Math.max(m, p.x + p.w), 160);
    const minTop = items.reduce((m, p) => Math.min(m, p.y), 180);
    return { x: Math.round(maxRight + 40), y: Math.round(minTop) };
  };

  if (entry.sourceId) {
    const existingSrc = snap.sources.find((s) => s.id === entry.sourceId);
    if (existingSrc) {
      const alreadyPlaced = snap.placements.find(
        (p) => !p.frame && p.boardId === board.id && p.sourceId === existingSrc.id,
      );
      if (!alreadyPlaced) {
        const spot = pickFreeSpot(board.id);
        const patchRes = await store.execute({
          commandId: crypto.randomUUID(),
          generation: 1,
          expected: {
            [`board:${board.id}`]: board.revision,
            [`source:${existingSrc.id}`]: existingSrc.revision,
          },
          action: {
            type: "layout.patch",
            boardId: board.id,
            placements: [
              {
                id: `tl-place-${crypto.randomUUID()}`,
                boardId: board.id,
                sourceId: existingSrc.id,
                x: spot.x,
                y: spot.y,
                w: 360,
                h: 260,
              },
            ],
          },
        });
        if (patchRes.status !== "committed") {
          throw Error(patchRes.error ?? tr("放置卡片到画板失败", "Couldn’t place this card on the board"));
        }
        await onRefreshWorkbench();
      }
      await onActivateWorkbench();
      deps.notify?.(tr("已定位到画板中的该资料卡片", "Found this card on the board"));
      return;
    }
  }

  // For daily memos: never move or overwrite the original daily `.md` note.
  const sourceId = `tl-src-${crypto.randomUUID()}`;
  const placementId = `tl-place-${crypto.randomUUID()}`;
  const { cardTitle, cardText } = buildTimelineExcerptCard(entry, tr("时间轴闪念", "Timeline note"));

  const createRes = await store.execute({
    commandId: crypto.randomUUID(),
    generation: 1,
    expected: {},
    action: {
      type: "source.create",
      id: sourceId,
      kind: "note",
      title: cardTitle,
      text: cardText,
    },
  });
  if (createRes.status !== "committed") {
    throw Error(createRes.error ?? tr("创建画布卡片失败", "Couldn’t create the card"));
  }

  const spot = pickFreeSpot(board.id);
  const placeRes = await store.execute({
    commandId: crypto.randomUUID(),
    generation: 1,
    expected: {
      [`board:${board.id}`]: board.revision,
      [`source:${sourceId}`]: 1,
    },
    action: {
      type: "layout.patch",
      boardId: board.id,
      placements: [
        {
          id: placementId,
          boardId: board.id,
          sourceId,
          x: spot.x,
          y: spot.y,
          w: 340,
          h: 240,
        },
      ],
    },
  });
  if (placeRes.status !== "committed") {
    throw Error(placeRes.error ?? tr("摆放卡片到画板失败", "Couldn’t place this card on the board"));
  }

  await onRefreshWorkbench();
  await onActivateWorkbench();
  deps.notify?.(tr("已将闪念摘录送到画布（原时间轴笔记保留不变）", "Excerpt added to the canvas. The original note is unchanged."));
}

export async function placeTimelineEntryOnBoard(
  deps: TimelineServiceDeps,
  entry: TimelineEntry,
  boardId: string,
  x: number,
  y: number,
  patchNoteFrontmatter: (
    path: string,
    patch: { pinned?: boolean; status?: TimelineStatus },
  ) => Promise<void>,
): Promise<{
  placementId: string;
  sourceId: string;
  reusedExistingSource: boolean;
  prevStatus: TimelineStatus;
}> {
  const { store, onRefreshWorkbench } = deps;
  await store.ensureLoaded();
  await ensureStarterBoard(store);

  const snap = store.snapshot();
  const board =
    snap.boards.find((b) => b.id === boardId) ?? snap.boards[0];
  if (!board) {
    throw Error(tr("找不到可用画板", "No board available"));
  }

  const prevStatus = entry.status;
  const dropX = Math.round(x);
  const dropY = Math.round(y);
  const placementId = `unsorted-place-${crypto.randomUUID()}`;
  const boardPlacements = snap.placements.filter((p) => p.boardId === board.id);
  const buildPlacements = (base: Placement): Placement[] => {
    const targetFrame = frameTarget(base, boardPlacements);
    if (targetFrame) {
      base.frameId = targetFrame.id;
    }
    return applyColumnReflow(boardPlacements, [base]);
  };

  if (entry.sourceId) {
    const existingSrc = snap.sources.find((s) => s.id === entry.sourceId);
    if (existingSrc) {
      const curVer = snap.versions.find((v) => v.id === existingSrc.versionId);
      const docSize =
        existingSrc.kind === "document"
          ? defaultDocumentPlacementSize(
              curVer?.file?.mime,
              curVer?.file?.name || curVer?.title || entry.title,
            )
          : null;
      const res = await store.execute({
        commandId: crypto.randomUUID(),
        generation: 1,
        expected: {
          [`board:${board.id}`]: board.revision,
          [`source:${existingSrc.id}`]: existingSrc.revision,
        },
        action: {
          type: "layout.patch",
          boardId: board.id,
          placements: buildPlacements({
            id: placementId,
            boardId: board.id,
            sourceId: existingSrc.id,
            x: dropX,
            y: dropY,
            w:
              docSize
                ? docSize.w
                : existingSrc.kind === "link"
                  ? 360
                  : existingSrc.kind === "cast"
                    ? 350
                    : existingSrc.kind === "checklist"
                      ? 300
                      : 340,
            h:
              docSize
                ? docSize.h
                : existingSrc.kind === "cast"
                  ? 400
                  : existingSrc.kind === "link"
                    ? 320
                    : existingSrc.kind === "checklist"
                      ? computeChecklistHeight(curVer?.text ?? "")
                      : 240,
          }),
        },
      });
      if (res.status !== "committed") {
        throw Error(res.error ?? tr("放置卡片到画板失败", "Couldn’t place this card on the board"));
      }
      if (entry.status === "待整理") {
        try {
          await patchNoteFrontmatter(entry.path, { status: "整理中" });
        } catch { /* Placement already committed. Keep the board refresh even if the note moved. */ }
      }
      await onRefreshWorkbench();
      return {
        placementId,
        sourceId: existingSrc.id,
        reusedExistingSource: true,
        prevStatus,
      };
    }
  }

  const sourceId = `unsorted-src-${crypto.randomUUID()}`;
  const cardKind = entry.kind === "checklist" ? "checklist" : "note";
  const { cardTitle, cardText } = buildTimelineExcerptCard(entry, tr("待整理线索", "Inbox item"));

  const createRes = await store.execute({
    commandId: crypto.randomUUID(),
    generation: 1,
    expected: {},
    action: {
      type: "source.create",
      id: sourceId,
      kind: cardKind,
      title: cardTitle,
      text: cardText,
    },
  });
  if (createRes.status !== "committed") {
    throw Error(createRes.error ?? tr("创建画布卡片失败", "Couldn’t create the card"));
  }

  const placeRes = await store.execute({
    commandId: crypto.randomUUID(),
    generation: 1,
    expected: {
      [`board:${board.id}`]: board.revision,
      [`source:${sourceId}`]: 1,
    },
    action: {
      type: "layout.patch",
      boardId: board.id,
      placements: buildPlacements({
        id: placementId,
        boardId: board.id,
        sourceId,
        x: dropX,
        y: dropY,
        w: cardKind === "checklist" ? 300 : 340,
        h: cardKind === "checklist" ? computeChecklistHeight(cardText) : 240,
      }),
    },
  });
  if (placeRes.status !== "committed") {
    throw Error(placeRes.error ?? tr("摆放卡片到画板失败", "Couldn’t place this card on the board"));
  }

  if (entry.status === "待整理") {
    try {
      await patchNoteFrontmatter(entry.path, { status: "整理中" });
    } catch { /* Placement already committed. Keep the board refresh even if the note moved. */ }
  }
  try {
    const boardNotePath = await store.ensureSourceNote(sourceId);
    if (boardNotePath) {
      await patchNoteFrontmatter(boardNotePath, { status: "整理中" });
    }
  } catch { /* Placement already committed. Keep the board refresh even if the note moved. */ }
  await onRefreshWorkbench();
  return {
    placementId,
    sourceId,
    reusedExistingSource: false,
    prevStatus,
  };
}

export async function markCanvasSourceUnsorted(
  deps: TimelineServiceDeps,
  sourceId: string,
  patchNoteFrontmatter: (
    path: string,
    patch: { pinned?: boolean; status?: TimelineStatus },
  ) => Promise<void>,
): Promise<{ notePath: string | null; prevStatus: TimelineStatus | null }> {
  const { app, store } = deps;
  if (store.isLiveFrameSource(sourceId)) {
    return { notePath: null, prevStatus: null };
  }
  const notePath = await store.ensureSourceNote(sourceId);
  if (!notePath) {
    return { notePath: null, prevStatus: null };
  }
  const norm = normalizeTimelinePath(notePath);
  if (!norm.toLowerCase().endsWith(".md")) {
    return { notePath: null, prevStatus: null };
  }
  const file = app.vault.getAbstractFileByPath(norm);
  if (!isTimelineVaultFile(file)) {
    return { notePath: null, prevStatus: null };
  }
  const raw = await app.vault.read(file);
  const parsed = parseMarkdownEntry(norm, raw, file.stat.mtime, "board");
  const prevStatus = parsed.status;
  await patchNoteFrontmatter(norm, { status: "待整理" });
  return { notePath: norm, prevStatus };
}
