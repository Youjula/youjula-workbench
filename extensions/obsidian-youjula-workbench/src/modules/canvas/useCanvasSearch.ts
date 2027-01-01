import { getUiLanguage, uiText } from "../../shared/index.ts";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import {
  buildWorkspaceSearchIndex,
  queryWorkspaceSearch,
  type CanvasHandle,
  type Placement,
  type WorkspacePlacementRef,
  type WorkspaceSearchAttachment,
  type WorkspaceSearchDoc,
  type WorkspaceSearchFilter,
  type WorkspaceSearchHit,
  type useWorkspace,
} from "../../core/index.ts";
import {
  isImageAttachmentName,
  isVideoAttachmentName,
} from "../console/model.ts";

type WorkbenchWorkspace = ReturnType<typeof useWorkspace>;

const AUDIO_ATTACHMENT_EXT_RE = /\.(?:mp3|wav|ogg|m4a|aac|flac|opus)$/i;

function defaultPlacementSize(kind: string): { w: number; h: number } {
  if (kind === "live-frame") return { w: 440, h: 340 };
  if (kind === "link") return { w: 340, h: 320 };
  if (kind === "checklist") return { w: 300, h: 180 };
  if (kind === "image") return { w: 320, h: 260 };
  if (kind === "audio") return { w: 320, h: 132 };
  return { w: 320, h: 210 };
}

function resolveNonOverlappingSpot(
  center: { x: number; y: number },
  size: { w: number; h: number },
  existing: readonly Placement[],
): { x: number; y: number } {
  let nx = Math.round(center.x);
  let ny = Math.round(center.y);
  for (let tries = 0; tries < 18; tries++) {
    const clash = existing.some(
      (p) =>
        !p.frame &&
        Math.abs(p.x - nx) < Math.min(120, size.w * 0.4) &&
        Math.abs(p.y - ny) < Math.min(90, size.h * 0.4),
    );
    if (!clash) break;
    nx += 34;
    ny += 28;
  }
  return { x: nx, y: ny };
}

export interface CanvasSearchController {
  searchOpen: boolean;
  query: string;
  filter: WorkspaceSearchFilter;
  activeIndex: number;
  hits: WorkspaceSearchHit[];
  orphanCount: number;
  placingId: string | null;
  openSearch: () => void;
  closeSearch: () => void;
  setQuery: (q: string) => void;
  setFilter: (f: WorkspaceSearchFilter) => void;
  setActiveIndex: (idx: number) => void;
  activateHit: (hit: WorkspaceSearchHit, forceTransclude?: boolean) => Promise<void>;
}

export function useCanvasSearch({
  w,
  mainRef,
  controlsRef,
  viewportCenterFlow,
  onPulsePlacement,
  pushToast,
  onBeforeOpen,
  excludedSourceIds,
  onSearchOpenChange,
}: {
  w: WorkbenchWorkspace;
  mainRef: RefObject<HTMLElement | null>;
  controlsRef: RefObject<CanvasHandle | null>;
  viewportCenterFlow: (offsetX?: number, offsetY?: number) => { x: number; y: number };
  onPulsePlacement: (placementId: string) => void;
  pushToast: (msg: string) => void;
  onBeforeOpen?: () => void;
  excludedSourceIds?: ReadonlySet<string>;
  onSearchOpenChange?: (open: boolean) => void;
}): CanvasSearchController {
  const [searchOpen, setSearchOpenState] = useState(false);
  const [query, setQueryState] = useState("");
  const [filter, setFilterState] = useState<WorkspaceSearchFilter>("all");
  const [activeIndex, setActiveIndex] = useState(0);
  const [attachments, setAttachments] = useState<WorkspaceSearchAttachment[]>([]);
  const [placingId, setPlacingId] = useState<string | null>(null);
  const pendingJumpRef = useRef<WorkspacePlacementRef | null>(null);

  const setSearchOpen = useCallback(
    (next: boolean) => {
      setSearchOpenState(next);
      onSearchOpenChange?.(next);
    },
    [onSearchOpenChange],
  );

  const openSearch = useCallback(() => {
    if (w.screen !== "canvas") return;
    onBeforeOpen?.();
    setSearchOpen(true);
    setActiveIndex(0);
  }, [w.screen, onBeforeOpen, setSearchOpen]);

  const closeSearch = useCallback(() => {
    setSearchOpen(false);
  }, [setSearchOpen]);

  const setQuery = useCallback((q: string) => {
    setQueryState(q);
    setActiveIndex(0);
  }, []);

  const setFilter = useCallback((f: WorkspaceSearchFilter) => {
    setFilterState(f);
    setActiveIndex(0);
  }, []);

  // Load standalone attachments lazily only when search modal opens
  useEffect(() => {
    if (!searchOpen) return;
    let alive = true;
    void Promise.resolve(w.api("attachments"))
      .then((list) => {
        if (alive && Array.isArray(list)) {
          setAttachments(list as WorkspaceSearchAttachment[]);
        }
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [searchOpen, w]);

  // Listen for `yj:open-global-search` from WorkbenchViewController (Mod+F) and local keydown fallback
  useEffect(() => {
    const hostEl =
      mainRef.current?.closest<HTMLElement>(".youjula-workbench-root") ??
      mainRef.current?.parentElement ??
      mainRef.current;
    const view = hostEl?.ownerDocument.defaultView ?? window;
    const onCustomOpen = () => openSearch();
    hostEl?.addEventListener("yj:open-global-search", onCustomOpen);

    const onKeyDown = (e: KeyboardEvent) => {
      if (w.screen !== "canvas" || e.isComposing || !hostEl) return;
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "f") {
        const target = e.target;
        if (!(target instanceof view.Node) || !hostEl.contains(target)) return;
        if (
          !searchOpen &&
          target instanceof view.Element &&
          target.closest('input,textarea,select,[contenteditable]:not([contenteditable="false"])')
        ) {
          return;
        }
        if (hostEl.ownerDocument.querySelector(".modal-container, .prompt")) return;
        e.preventDefault();
        e.stopPropagation();
        if (!searchOpen) {
          openSearch();
        } else {
          const inp = mainRef.current?.querySelector<HTMLInputElement>(
            ".yj-global-search-input",
          );
          inp?.focus();
          inp?.select();
        }
      }
    };
    hostEl?.addEventListener("keydown", onKeyDown);
    return () => {
      hostEl?.removeEventListener("yj:open-global-search", onCustomOpen);
      hostEl?.removeEventListener("keydown", onKeyDown);
    };
  }, [mainRef, openSearch, searchOpen, w.screen]);

  // Execute pending cross-board fly-to once target board becomes active
  useEffect(() => {
    const target = pendingJumpRef.current;
    if (!target || w.active !== target.boardId) return;
    const found = w.cards.find((c) => c.id === target.placementId);
    if (!found) return;
    const view = mainRef.current?.ownerDocument.defaultView ?? window;
    const raf = view.requestAnimationFrame(() => {
      if (pendingJumpRef.current?.placementId === target.placementId) {
        pendingJumpRef.current = null;
      }
      controlsRef.current?.centerOn?.(
        found.x + found.w / 2,
        found.y + found.h / 2,
      );
      onPulsePlacement(found.id);
    });
    return () => view.cancelAnimationFrame(raf);
  }, [w.active, w.cards, mainRef, controlsRef, onPulsePlacement]);

  const language = getUiLanguage();
  const searchIndex = useMemo(() => {
    if (!searchOpen) return null;
    return buildWorkspaceSearchIndex(w.state, w.active, attachments, excludedSourceIds);
  }, [searchOpen, w.state, w.active, attachments, excludedSourceIds, language]);

  const hits = useMemo(() => {
    if (!searchIndex) return [];
    return queryWorkspaceSearch(searchIndex, query, filter, 32);
  }, [searchIndex, query, filter]);

  const centerAndPulseOnActive = useCallback(
    (ref: { placementId: string; x: number; y: number; w: number; h: number }) => {
      const board = w.active;
      mainRef.current?.ownerDocument.defaultView?.requestAnimationFrame(() => {
        if (!mainRef.current || w.active !== board) return;
        controlsRef.current?.centerOn?.(ref.x + ref.w / 2, ref.y + ref.h / 2);
        onPulsePlacement(ref.placementId);
      });
    },
    [w, mainRef, controlsRef, onPulsePlacement],
  );

  const transcludeDocToActiveBoard = useCallback(
    async (doc: WorkspaceSearchDoc) => {
      if (!w.active || !w.writable || w.busy || placingId) {
        pushToast(uiText("当前画板正在保存或只读，请稍候"));
        return;
      }
      if (doc.activePlacement) {
        setSearchOpen(false);
        centerAndPulseOnActive(doc.activePlacement);
        pushToast(uiText("已在当前画板定位「{}」", doc.title));
        return;
      }

      setPlacingId(doc.id);
      try {
        let sourceId = doc.sourceId;
        let kind = doc.kind;
        if (!sourceId && doc.attachmentId) {
          sourceId = crypto.randomUUID();
          kind = isImageAttachmentName(doc.title)
            ? "image"
            : isVideoAttachmentName(doc.title)
              ? "video"
              : AUDIO_ATTACHMENT_EXT_RE.test(doc.title)
                ? "audio"
                : "document";
          const created = await w.run(
            {
              type: "source.create",
              id: sourceId,
              kind,
              title: doc.title.slice(0, 200),
              text: "",
              attachmentId: doc.attachmentId,
            },
            undefined,
            false,
          );
          if (!created || created.status !== "committed") return;
        }
        if (!sourceId) return;

        const size = defaultPlacementSize(kind);
        const boardItems = w.state.placements.filter((p) => p.boardId === w.active);
        const spot = resolveNonOverlappingSpot(
          viewportCenterFlow(-Math.round(size.w / 2), -Math.round(size.h / 2)),
          size,
          boardItems,
        );
        const placement: Placement = {
          id: crypto.randomUUID(),
          boardId: w.active,
          sourceId,
          x: spot.x,
          y: spot.y,
          w: size.w,
          h: size.h,
        };
        const res = await w.run({
          type: "layout.patch",
          boardId: w.active,
          placements: [placement],
        });
        if (res?.status === "committed") {
          setSearchOpen(false);
          centerAndPulseOnActive({
            placementId: placement.id,
            x: placement.x,
            y: placement.y,
            w: placement.w,
            h: placement.h,
          });
          pushToast(
            doc.isOrphan
              ? uiText("已找回未上板卡片「{}」并放入当前画板", doc.title)
              : uiText("已将「{}」引用到当前画板", doc.title),
          );
        }
      } finally {
        setPlacingId(null);
      }
    },
    [w, placingId, pushToast, centerAndPulseOnActive, viewportCenterFlow],
  );

  const activateHit = useCallback(
    async (hit: WorkspaceSearchHit, forceTransclude = false) => {
      const { doc } = hit;
      if (forceTransclude || doc.isOrphan) {
        await transcludeDocToActiveBoard(doc);
        return;
      }
      if (doc.activePlacement) {
        setSearchOpen(false);
        centerAndPulseOnActive(doc.activePlacement);
        return;
      }
      if (doc.otherPlacements.length > 0) {
        const target = doc.otherPlacements[0];
        if (!w.canNavigate()) {
          pushToast(uiText("当前有未保存修改，请稍候再跨板跳转"));
          return;
        }
        pendingJumpRef.current = target;
        setSearchOpen(false);
        w.openBoard(target.boardId);
        pushToast(uiText("已跳转到「{}」并定位卡片", target.boardTitle));
      }
    },
    [
      transcludeDocToActiveBoard,
      centerAndPulseOnActive,
      w,
      pushToast,
      setSearchOpen,
    ],
  );

  return {
    searchOpen,
    query,
    filter,
    activeIndex: hits.length > 0 ? Math.min(activeIndex, hits.length - 1) : 0,
    hits,
    orphanCount: searchIndex?.orphanCount ?? 0,
    placingId,
    openSearch,
    closeSearch,
    setQuery,
    setFilter,
    setActiveIndex,
    activateHit,
  };
}
