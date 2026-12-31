import type { PaletteToolId } from "../../shared/index.ts";
import type { TimelineEntry } from "../timeline/model.ts";
import type { AiOutputUnsortedItem } from "./canvas-paste.ts";
import type { UnsortedCardViewModel } from "./unsorted-card-vm.ts";

export type { PaletteToolId };
export type PopoverKind = "board" | "view" | "settings" | "library" | null;
export type PaletteToolKind = PaletteToolId;

export interface LiveFrameTargetPoint {
  x: number;
  y: number;
  clientX?: number;
  clientY?: number;
}

export interface ToastNotice {
  message: string;
  undoLabel?: string;
  onUndo?: () => Promise<void>;
}

export interface ActiveDragSession {
  source: "palette" | "unsorted" | "canvas";
  startX: number;
  startY: number;
  active: boolean;
  title: string;
  excerpt: string;
  barKind: "note" | "link";
  paletteKind?: PaletteToolKind;
  unsortedEntry?: TimelineEntry;
  unsortedVm?: UnsortedCardViewModel;
  unsortedEntryPath?: string;
  unsortedAiItem?: AiOutputUnsortedItem;
  canvasCard?: {
    id: string;
    sourceId: string;
    title: string;
    cardKind?: string;
    isSubBoard?: boolean;
    isLiveFrame?: boolean;
    isMultiSelect?: boolean;
    selectedIds?: string[];
  };
}

export interface DragPreviewState {
  source: "palette" | "unsorted" | "canvas";
  title: string;
  excerpt: string;
  barKind: "note" | "link";
  overUnsorted: boolean;
  mode?: "reorder" | "place" | "cancel";
  targetFrameLabel?: string;
  unsortedVm?: UnsortedCardViewModel;
  unsortedEntryPath?: string;
  unsortedAiItem?: AiOutputUnsortedItem;
  multiCount?: number;
}

export interface TrayDragFeedback {
  mode: "reorder" | "drag-out" | "incoming" | "incoming-blocked" | "canvas-dragging";
  group?: "entry" | "ai-output";
  draggedId?: string;
  insertIndex?: number;
  incomingTitle?: string;
  overPill?: boolean;
  blockReason?: "subboard" | "live-frame" | "multi-select";
}

export interface CanvasViewportWorkspace {
  subscribeViewport?: (fn: () => void) => () => void;
  viewportVersion?: () => number;
  setViewportImperative?: (patch: {
    x?: number;
    y?: number;
    zoom?: number;
  }) => void;
}
