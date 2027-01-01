import { uiText } from "../../shared/index.ts";
import { useCallback, useEffect, type ClipboardEvent, type RefObject } from "react";
import {
  getBoardDepth,
  MAX_SUBBOARD_DEPTH,
  MEDIA_DOC_FILE_ACCEPT,
  ownsCanvasInput,
  recordPendingMarkdownSplit,
  SUBBOARD_ACCENTS,
  SUBBOARD_DEFAULT_H,
  SUBBOARD_DEFAULT_W,
  triggerAiCardShimmer,
  type ImportTarget,
  type useWorkspace,
} from "../../core/index.ts";
import {
  computeFlowDropPoint,
  dispatchBoardPaste,
} from "./canvas-paste.ts";
import type {
  LiveFrameTargetPoint,
  PaletteToolKind,
  PopoverKind,
} from "./canvas-types.ts";
import { useCanvasLiveFileCreators } from "./useCanvasLiveFileCreators.ts";

type WorkbenchWorkspace = ReturnType<typeof useWorkspace>;

export function useCanvasActions({
  w,
  notesRootDir,
  canvasRegionRef,
  fileInputRef,
  fileTargetRef,
  setOpenPopover,
  setLinkTarget,
  setLiveFrameTarget,
  onOpeningLiveFrame,
  pushToast,
}: {
  w: WorkbenchWorkspace;
  notesRootDir?: string;
  canvasRegionRef: RefObject<HTMLDivElement | null>;
  fileInputRef: RefObject<HTMLInputElement | null>;
  fileTargetRef: RefObject<ImportTarget | undefined>;
  setOpenPopover: (next: PopoverKind) => void;
  setLinkTarget: (next: ImportTarget | null) => void;
  setLiveFrameTarget: (
    next:
      | LiveFrameTargetPoint
      | null
      | ((prev: LiveFrameTargetPoint | null) => LiveFrameTargetPoint | null),
  ) => void;
  onOpeningLiveFrame?: () => void;
  pushToast: (message: string) => void;
}) {
  useEffect(() => {
    setLiveFrameTarget(null);
  }, [w.active, setLiveFrameTarget]);

  const viewportCenterFlow = useCallback(
    (offsetX = -150, offsetY = -100) => {
      const rect = canvasRegionRef.current?.getBoundingClientRect();
      if (!rect) return { x: 180, y: 180 };
      const pt = computeFlowDropPoint(
        rect.left + rect.width / 2,
        rect.top + rect.height / 2,
        rect,
        w.view,
      );
      return { x: pt.x + offsetX, y: pt.y + offsetY };
    },
    [canvasRegionRef, w],
  );

  const runCreateTool = useCallback(
    (
      kind: PaletteToolKind,
      wx?: number,
      wy?: number,
      clientX?: number,
      clientY?: number,
    ) => {
      if (!w.active || !w.writable || w.busy) {
        pushToast(uiText("当前画板正在保存或只读，请稍候"));
        return;
      }
      const explicitDrop = wx !== undefined && wy !== undefined;
      const center = explicitDrop
        ? { x: Math.round(wx), y: Math.round(wy) }
        : viewportCenterFlow();
      setOpenPopover(null);
      if (kind !== "live-frame") {
        setLiveFrameTarget(null);
      }

      const resolveClickPos = (isFrame: boolean) => {
        if (explicitDrop) return center;
        let nx = center.x;
        let ny = center.y;
        while (
          w.cards.some(
            (c) =>
              Boolean(c.frame) === isFrame &&
              Math.abs(c.x - nx) < 24 &&
              Math.abs(c.y - ny) < 24,
          )
        ) {
          nx += 28;
          ny += 28;
        }
        return w.captureImport(nx, ny, false) ?? { x: nx, y: ny };
      };

      if (kind === "note") {
        const pt = resolveClickPos(false);
        void w.createCard("note", pt.x, pt.y);
        return;
      }
      if (kind === "checklist") {
        const pt = resolveClickPos(false);
        void w.createCard("checklist", pt.x, pt.y, uiText("待办清单"), "- [ ] ");
        return;
      }
      if (kind === "live-frame") {
        const pt = resolveClickPos(false);
        const target: LiveFrameTargetPoint = {
          x: Math.round(pt.x),
          y: Math.round(pt.y),
          ...(typeof clientX === "number" ? { clientX } : {}),
          ...(typeof clientY === "number" ? { clientY } : {}),
        };
        if (explicitDrop) {
          onOpeningLiveFrame?.();
          setLiveFrameTarget(target);
        } else {
          setLiveFrameTarget((prev) => {
            if (prev) return null;
            onOpeningLiveFrame?.();
            return target;
          });
        }
        return;
      }
      if (kind === "cast") {
        const pt = resolveClickPos(false);
        void w.createCard("cast", pt.x, pt.y, uiText("新角色"));
        return;
      }
      if (kind === "frame") {
        const pt = resolveClickPos(true);
        void w.createFrame(pt.x - 120, pt.y - 80);
        return;
      }
      if (kind === "column") {
        const pt = resolveClickPos(true);
        void w.createFrame(pt.x - 30, pt.y - 40, "column");
        return;
      }
      if (kind === "subboard") {
        if (getBoardDepth(w.state.boards, w.active) >= MAX_SUBBOARD_DEPTH) {
          pushToast(uiText("已达最大嵌套层级（4 层）"));
          return;
        }
        const pt = explicitDrop ? center : resolveClickPos(false);
        const siblingCount = w.state.boards.filter(
          (b) => b.parentBoardId === w.active,
        ).length;
        const id = crypto.randomUUID();
        const pid = crypto.randomUUID();
        const accent = SUBBOARD_ACCENTS[siblingCount % SUBBOARD_ACCENTS.length];
        void w.createSubBoard(
          {
            id,
            title: uiText("子画板 {}", siblingCount + 1),
            icon: "folder",
            accent,
          },
          {
            id: pid,
            sourceId: "",
            boardId: w.active,
            subBoardId: id,
            x: Math.round(pt.x),
            y: Math.round(pt.y),
            w: SUBBOARD_DEFAULT_W,
            h: SUBBOARD_DEFAULT_H,
          },
        );
        return;
      }
      if (kind === "link") {
        setLinkTarget(w.captureImport(center.x, center.y, false) ?? null);
        return;
      }
      if (kind === "media") {
        fileTargetRef.current = w.captureImport(center.x, center.y, false);
        if (fileInputRef.current) {
          fileInputRef.current.accept = MEDIA_DOC_FILE_ACCEPT;
          fileInputRef.current.click();
        }
      }
    },
    [
      w,
      viewportCenterFlow,
      setOpenPopover,
      setLinkTarget,
      setLiveFrameTarget,
      onOpeningLiveFrame,
      fileInputRef,
      fileTargetRef,
      pushToast,
    ],
  );

  const {
    mountLiveFile,
    focusLiveFrameCard,
    createPlaceholderLiveFile,
    createQuickMermaid,
    createQuickCockpit,
  } = useCanvasLiveFileCreators({
    w,
    notesRootDir,
    canvasRegionRef,
    setLiveFrameTarget,
    pushToast,
  });

  const handleRegionPaste = useCallback(
    (e: ClipboardEvent<HTMLDivElement>, flowPoint?: { x: number; y: number } | null) => {
      if (
        e.defaultPrevented ||
        w.screen !== "canvas" ||
        !w.writable ||
        w.busy
      ) {
        return false;
      }
      const target = e.target;
      const view = e.currentTarget.ownerDocument.defaultView ?? window;
      if (!(target instanceof view.Element)) return false;
      if (
        target.closest(
          'input,textarea,select,[contenteditable]:not([contenteditable="false"])',
        )
      ) {
        return false;
      }
      const canvasEl =
        canvasRegionRef.current?.querySelector<HTMLElement>(".canvas");
      if (!canvasEl || !ownsCanvasInput(target, canvasEl)) return false;
      if (canvasEl.ownerDocument.getSelection()?.isCollapsed === false) return false;

      const raw = e.clipboardData?.getData("text/plain") ?? "";
      const files = Array.from(e.clipboardData?.files ?? []);
      const rect = canvasRegionRef.current?.getBoundingClientRect();
      const point =
        flowPoint ??
        (rect
          ? computeFlowDropPoint(
              rect.left + rect.width / 2,
              rect.top + rect.height / 2,
              rect,
              w.view,
            )
          : { x: 180, y: 180 });

      const res = dispatchBoardPaste({
        text: raw,
        files,
        point,
        workspace: w,
        clipboardData: e.clipboardData,
        noteOffset: rect ? { x: -150, y: -100 } : { x: 0, y: 0 },
        onBatchPlacementCommitted: (newIds) => {
          triggerAiCardShimmer(newIds, canvasRegionRef.current);
        },
        onSplitCandidateCommitted: (sourceId, expectedBody, splitDrafts) => {
          recordPendingMarkdownSplit(sourceId, expectedBody, splitDrafts);
        },
        onPlainTextCreated: (title, kind, meta) => {
          if (meta?.batchCount && meta.batchCount > 1) {
            pushToast(uiText("已直接解包创建 {} 张结构化卡片", meta.batchCount));
            return;
          }
          if (meta?.splitDrafts && meta.splitDrafts.length >= 2) {
            pushToast(
              uiText("已创建便签「{}」· 点卡片上方「拆为 {} 卡」可一键结构化拆分", title, meta.splitDrafts.length),
            );
            return;
          }
          pushToast(
            kind === "checklist"
              ? uiText("已将粘贴内容创建为待办清单「{}」", title)
              : uiText("已将粘贴文字创建为便签卡「{}」", title),
          );
        },
      });
      if (res.handled) {
        e.preventDefault();
        e.stopPropagation();
      }
      return res.handled;
    },
    [w, canvasRegionRef, pushToast],
  );

  return {
    viewportCenterFlow,
    runCreateTool,
    handleRegionPaste,
    mountLiveFile,
    focusLiveFrameCard,
    createPlaceholderLiveFile,
    createQuickMermaid,
    createQuickCockpit,
  };
}
