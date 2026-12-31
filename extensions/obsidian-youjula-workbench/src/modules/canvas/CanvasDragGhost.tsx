import { uiText } from "../../shared/index.ts";
import type { RefObject } from "react";
import { FileCode2, GripVertical } from "lucide-react";
import { UnsortedCardPreview } from "./UnsortedCardPreview.tsx";
import type { DragPreviewState } from "./canvas-types.ts";
import type { TimelineService } from "../timeline/index.ts";

export function CanvasDragGhost({
  dragGhostRef,
  dragPreview,
  token,
  timelineService,
}: {
  dragGhostRef: RefObject<HTMLDivElement | null>;
  dragPreview: DragPreviewState | null;
  token: string;
  timelineService?: TimelineService;
}) {
  const isReorder =
    dragPreview?.source === "unsorted" && dragPreview.mode === "reorder";
  const isIncomingTray =
    dragPreview?.source === "canvas" && Boolean(dragPreview.unsortedVm);
  const isMultiCanvasGhost =
    dragPreview?.source === "canvas" && (dragPreview.multiCount ?? 1) > 1;
  const isCardGhost = Boolean(
    !isReorder &&
      !isMultiCanvasGhost &&
      ((dragPreview?.source === "unsorted" &&
        (dragPreview.unsortedVm || dragPreview.unsortedAiItem)) ||
        isIncomingTray),
  );

  const paletteHint = dragPreview
    ? dragPreview.mode === "cancel"
      ? uiText("松手取消创建")
      : dragPreview.targetFrameLabel
        ? uiText("松手{}", dragPreview.targetFrameLabel)
        : uiText("松手摆放到此处")
    : "";

  return (
    <div
      ref={dragGhostRef}
      className={`yj-drag-ghost ${isReorder ? "is-reorder" : isCardGhost ? "is-card" : ""} ${isIncomingTray ? "is-incoming-tray" : ""} ${dragPreview ? "active" : ""}`}
      aria-hidden="true"
    >
      {dragPreview &&
        (isReorder ? (
          <div className="yj-drag-ghost-reorder">
            <GripVertical size={14} className="yj-uc-grip" />
            <div className="yj-drag-ghost-reorder-copy">
              <strong>{dragPreview.title}</strong>
              <span>{uiText("松手调整待整理顺序")}</span>
            </div>
          </div>
        ) : isMultiCanvasGhost ? (
          <div className="yj-drag-ghost-reorder is-multi">
            <div className="yj-drag-ghost-reorder-copy">
              <strong>{dragPreview.title}</strong>
              <span>{dragPreview.excerpt}</span>
            </div>
          </div>
        ) : dragPreview.source === "unsorted" && dragPreview.unsortedAiItem ? (
          <div className="yj-uc-note">
            <header className="yj-uc-head">
              <span className="yj-uc-head-title">
                <FileCode2 size={13} />
                <span>{dragPreview.unsortedAiItem.name}</span>
              </span>
              <span className="yj-uc-head-right">
                <small>{dragPreview.unsortedAiItem.ext.toUpperCase()}</small>
              </span>
            </header>
            <div className="yj-uc-note-body">{dragPreview.unsortedAiItem.path}</div>
          </div>
        ) : (dragPreview.source === "unsorted" || dragPreview.source === "canvas") &&
          dragPreview.unsortedVm ? (
          <UnsortedCardPreview
            vm={dragPreview.unsortedVm}
            entryPath={dragPreview.unsortedEntryPath ?? ""}
            token={token}
            timelineService={timelineService}
            isGhost
          />
        ) : (
          <>
            <div className="yj-drag-ghost-head">
              <span
                className={`yj-u-type-bar ${dragPreview.barKind === "link" ? "link" : ""}`}
              />
              <strong>{dragPreview.title}</strong>
            </div>
            <div className="yj-drag-ghost-sub">{dragPreview.excerpt}</div>
            <div className="yj-drag-ghost-action">{paletteHint}</div>
          </>
        ))}
    </div>
  );
}
