import { uiText } from "../../shared/index.ts";
import {
  useCallback,
  type DragEvent as ReactDragEvent,
  type RefObject,
} from "react";
import {
  COLUMN_LAYOUT,
  MAX_FILE_BYTES,
  applyColumnReflow,
  basenameOfPath,
  computeChecklistHeight,
  frameTarget,
  parseLiveFrameConfig,
  type Placement,
  type useWorkspace,
} from "../../core/index.ts";
import {
  hostHasVaultDragPayload,
  hostReadVaultBinary,
  hostResolveDroppedVaultFiles,
  type DroppedVaultFile,
} from "../../shared/index.ts";
import { computeFlowDropPoint } from "./canvas-paste.ts";

type WorkbenchWorkspace = ReturnType<typeof useWorkspace>;

const DROP_BYPASS_SELECTOR =
  'input,textarea,select,[contenteditable]:not([contenteditable="false"]),.yj-unsorted-tray,.yj-trash-drawer,.yj-spine-wrap,[data-yj-popover],.yj-agent-prompt-backdrop';

const LIVE_DROP_EXTS = new Set(["md", "svg", "html", "htm", "txt"]);

const ATTACHMENT_MIME_BY_EXT: Record<string, { mime: string; imageOnly: boolean }> = {
  png: { mime: "image/png", imageOnly: true },
  jpg: { mime: "image/jpeg", imageOnly: true },
  jpeg: { mime: "image/jpeg", imageOnly: true },
  webp: { mime: "image/webp", imageOnly: true },
  gif: { mime: "image/gif", imageOnly: true },
  avif: { mime: "image/avif", imageOnly: true },
  bmp: { mime: "image/bmp", imageOnly: true },
  ico: { mime: "image/x-icon", imageOnly: true },
  mp3: { mime: "audio/mpeg", imageOnly: false },
  wav: { mime: "audio/wav", imageOnly: false },
  flac: { mime: "audio/flac", imageOnly: false },
  ogg: { mime: "audio/ogg", imageOnly: false },
  oga: { mime: "audio/ogg", imageOnly: false },
  opus: { mime: "audio/ogg", imageOnly: false },
  m4a: { mime: "audio/mp4", imageOnly: false },
  aac: { mime: "audio/aac", imageOnly: false },
  weba: { mime: "audio/webm", imageOnly: false },
  mp4: { mime: "video/mp4", imageOnly: false },
  m4v: { mime: "video/mp4", imageOnly: false },
  mov: { mime: "video/quicktime", imageOnly: false },
  webm: { mime: "video/webm", imageOnly: false },
  ogv: { mime: "video/ogg", imageOnly: false },
  pdf: { mime: "application/pdf", imageOnly: false },
  docx: {
    mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    imageOnly: false,
  },
  json: { mime: "application/json", imageOnly: false },
  csv: { mime: "text/csv", imageOnly: false },
  tsv: { mime: "text/csv", imageOnly: false },
  yaml: { mime: "text/plain", imageOnly: false },
  yml: { mime: "text/plain", imageOnly: false },
};

function selectBoardCard(w: WorkbenchWorkspace, placementId: string): void {
  w.selected = [placementId];
  w.selectedRelations = [];
  w.notify();
}

async function placeTrackedSourceCard(
  w: WorkbenchWorkspace,
  sourceId: string,
  dropX: number,
  dropY: number,
): Promise<{ placed: boolean; title: string }> {
  if (!w.active) return { placed: false, title: "" };
  const source = w.state.sources.find((s) => s.id === sourceId);
  if (!source) return { placed: false, title: "" };
  const ver = w.state.versions.find((v) => v.id === source.versionId);
  const title = ver?.link?.displayTitle || ver?.title || uiText("笔记卡片");
  const wSize =
    source.kind === "link"
      ? 360
      : source.kind === "cast"
        ? 350
        : source.kind === "checklist"
          ? 300
          : 340;
  const hSize =
    source.kind === "cast"
      ? 400
      : source.kind === "link"
        ? 320
        : source.kind === "checklist"
          ? computeChecklistHeight(ver?.text ?? "")
          : 240;

  const placementId = `drop-place-${crypto.randomUUID()}`;
  const boardId = w.active;
  const boardPlacements = w.gesturePlacements.filter((p) => p.boardId === boardId);
  const nextPlacement: Placement = {
    id: placementId,
    boardId,
    sourceId: source.id,
    x: Math.round(dropX - wSize / 2),
    y: Math.round(dropY - hSize / 2),
    w: wSize,
    h: hSize,
  };
  const target = frameTarget(nextPlacement, boardPlacements);
  if (target) {
    nextPlacement.frameId = target.id;
    if (target.frame?.layout === "column") {
      nextPlacement.y =
        Math.max(
          target.y + COLUMN_LAYOUT.topPadding,
          ...boardPlacements
            .filter((p) => !p.frame && p.frameId === target.id)
            .map((p) => p.y + p.h),
        ) + 1;
    }
  }
  const reflowed = applyColumnReflow(boardPlacements, [nextPlacement]);
  const res = await w.run({
    type: "layout.patch",
    boardId,
    placements: reflowed,
  });
  if (res?.status !== "committed") return { placed: false, title };
  selectBoardCard(w, placementId);
  return { placed: true, title };
}

/**
 * Capture-phase drag-drop handler on `.canvas-region` enabling direct drag-and-drop
 * from Obsidian's left file explorer into the active canvas board while bypassing
 * external OS file drops, internal AI drag payloads, inputs, and overlay panels.
 */
export function useVaultFileDrop({
  w,
  canvasRegionRef,
  externalDropCancelRef,
  onMountLiveFile,
  pushToast,
}: {
  w: WorkbenchWorkspace;
  canvasRegionRef: RefObject<HTMLDivElement | null>;
  externalDropCancelRef: RefObject<boolean>;
  onMountLiveFile: (filePath: string, pt: { x: number; y: number }) => Promise<void>;
  pushToast: (message: string) => void;
}) {
  const canAcceptCanvasDrop = useCallback(
    (target: EventTarget | null, dt: DataTransfer | null): boolean => {
      if (w.screen !== "canvas" || !w.active || !w.writable || w.busy) return false;
      if (!dt || dt.types.includes("application/x-youjula-chat-note")) return false;
      const view = canvasRegionRef.current?.ownerDocument.defaultView ?? window;
      if (!(target instanceof view.Element)) return false;
      if (target.closest(DROP_BYPASS_SELECTOR)) return false;
      return hostHasVaultDragPayload(dt, canvasRegionRef.current);
    },
    [w.screen, w.active, w.writable, w.busy, canvasRegionRef],
  );

  const handleDragOverCapture = useCallback(
    (e: ReactDragEvent<HTMLDivElement>) => {
      const dt = e.dataTransfer;
      if (!canAcceptCanvasDrop(e.target, dt)) return;
      e.preventDefault();
      if (dt.dropEffect === "none" || !dt.dropEffect) {
        dt.dropEffect = "copy";
      }
    },
    [canAcceptCanvasDrop],
  );

  const handleDropCapture = useCallback(
    (e: ReactDragEvent<HTMLDivElement>) => {
      const regionEl = canvasRegionRef.current;
      const dt = e.dataTransfer;
      if (!regionEl || !canAcceptCanvasDrop(e.target, dt)) return;

      const isDefiniteDrop = hostHasVaultDragPayload(dt, regionEl, true);
      if (!isDefiniteDrop) return;

      e.preventDefault();
      e.stopPropagation();
      externalDropCancelRef.current = true;

      // Synchronously capture board target, pointer coordinates, and drag payload before async I/O.
      const captureBoardId = w.active;
      const rect = regionEl.getBoundingClientRect();
      const flowPt = computeFlowDropPoint(e.clientX, e.clientY, rect, w.view);
      const filesPromise = hostResolveDroppedVaultFiles(dt, regionEl);

      void filesPromise
        .then(async (dropped: DroppedVaultFile[]) => {
          if (!captureBoardId || w.active !== captureBoardId) return;
          if (dropped.length === 0) {
            pushToast(uiText("暂仅支持从文件树拖入文档、流程图、网页、图片、音视频或 PDF/数据文件"));
            return;
          }
          for (let idx = 0; idx < dropped.length; idx++) {
            if (w.active !== captureBoardId) return;
            const item = dropped[idx];
            const ox = flowPt.x + idx * 28;
            const oy = flowPt.y + idx * 28;

            if (item.trackedSourceId) {
              const existing = w.cards.find(
                (c) => !c.frame && c.sourceId === item.trackedSourceId,
              );
              if (existing) {
                selectBoardCard(w, existing.id);
                pushToast(uiText("「{}」已在当前画板上", existing.title || basenameOfPath(item.path)));
                continue;
              }
              const placed = await placeTrackedSourceCard(w, item.trackedSourceId, ox, oy);
              if (placed.placed) {
                pushToast(uiText("已将笔记「{}」放到画布", placed.title));
              }
              continue;
            }

            if (LIVE_DROP_EXTS.has(item.ext.toLowerCase())) {
              const existingLive = w.cards.find(
                (c) =>
                  c.kind === "live-frame" &&
                  parseLiveFrameConfig(w.draft(c).value)?.path.toLowerCase() ===
                    item.path.toLowerCase(),
              );
              if (existingLive) {
                selectBoardCard(w, existingLive.id);
                pushToast(uiText("嵌入文件「{}」已在当前画板上", basenameOfPath(item.path)));
                continue;
              }
              await onMountLiveFile(item.path, {
                x: Math.round(ox - 220),
                y: Math.round(oy - 170),
              });
              continue;
            }

            const attachmentSpec = ATTACHMENT_MIME_BY_EXT[item.ext.toLowerCase()];
            if (attachmentSpec) {
              if (typeof item.size === "number" && item.size > MAX_FILE_BYTES) {
                w.fail(uiText("「{}」超过 32 MiB 单附件上限", basenameOfPath(item.path)), true);
                continue;
              }
              let bytes: Uint8Array | null = null;
              try {
                bytes = await hostReadVaultBinary(item.path, regionEl);
              } catch (readErr) {
                w.fail(readErr, true);
                continue;
              }
              if (!bytes || w.active !== captureBoardId) continue;
              const fileObj = new File([new Uint8Array(bytes)], basenameOfPath(item.path), {
                type: attachmentSpec.mime,
              });
              const importTarget = w.captureImport(
                Math.round(ox),
                Math.round(oy),
                attachmentSpec.imageOnly,
              );
              await w.importFiles([fileObj], importTarget);
            }
          }
        })
        .catch((err) => {
          pushToast(uiText("拖入失败：{}", err instanceof Error ? err.message : String(err)));
        });
    },
    [
      canvasRegionRef,
      canAcceptCanvasDrop,
      externalDropCancelRef,
      onMountLiveFile,
      pushToast,
      w,
    ],
  );

  return {
    handleDragOverCapture,
    handleDropCapture,
  };
}
