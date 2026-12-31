import { tr, getUiLanguage } from "../../shared/index.ts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, Plus, X } from "lucide-react";
import {
  HomeProjects,
  summarizeSubBoardSubtree,
  useWorkspace,
  type SubBoardSubtreeSummary,
  type TrashedPlacementRef,
} from "../../core/index.ts";
import {
  ConsoleBoardDeleteConfirm,
  ConsoleBoardRow,
} from "./ConsoleBoardRow.tsx";
import { ConsoleSharedLibrarySection } from "./ConsoleSharedLibrarySection.tsx";
import {
  buildBoardSummaryRows,
  buildSharedSourceRows,
  computeBatchPlacements,
  filterSharedSourceRows,
  type BoardSummaryRow,
  type SharedSourceKindFilter,
  type SharedSourceRow,
} from "./console-c4-model.ts";

const EMPTY_BOARD_ROWS: BoardSummaryRow[] = [];
const EMPTY_SHARED_SOURCES: SharedSourceRow[] = [];
const EMPTY_TRASH_REFS: TrashedPlacementRef[] = [];

/** Scheme C4 Projects & Shared Library tab: separated Board Manager + batch-selectable Shared Library. */
export function ObsidianProjectsTab({
  onPulsePlacement,
  hidden = false,
}: {
  onPulsePlacement: (placementId: string) => void;
  hidden?: boolean;
}) {
  const w = useWorkspace();

  if (w.screen === "home") {
    return (
      <HomeProjects
        boards={w.state.boards}
        ready={w.writable}
        readReady={w.readReady}
        busy={w.busy}
        onCreate={() => void w.createBoard(tr("新建画板", "New board"))}
        onOpen={(id) => w.openBoard(id)}
      />
    );
  }

  return <ConsoleProjectsBody onPulsePlacement={onPulsePlacement} hidden={hidden} />;
}

function ConsoleProjectsBody({
  onPulsePlacement,
  hidden,
}: {
  onPulsePlacement: (placementId: string) => void;
  hidden: boolean;
}) {
  const w = useWorkspace();
  const [subtab, setSubtab] = useState<"boards" | "library">("boards");
  const [creating, setCreating] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [search, setSearch] = useState("");
  const [kindFilter, setKindFilter] = useState<SharedSourceKindFilter>("all");
  const [checkedIds, setCheckedIds] = useState<Set<string>>(() => new Set());
  const [batching, setBatching] = useState(false);
  const [trashRefs, setTrashRefs] = useState<TrashedPlacementRef[]>(EMPTY_TRASH_REFS);
  const [pendingDelete, setPendingDelete] = useState<{
    boardId: string;
    title: string;
    summary: SubBoardSubtreeSummary;
  } | null>(null);
  const [trashOrphanNotes, setTrashOrphanNotes] = useState(true);
  const [toast, setToast] = useState<{ text: string; canUndo?: boolean } | null>(
    null,
  );
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cachedBoardsRef = useRef<BoardSummaryRow[]>(EMPTY_BOARD_ROWS);
  const cachedSourcesRef = useRef<SharedSourceRow[]>(EMPTY_SHARED_SOURCES);

  const showToast = useCallback((text: string, canUndo = false) => {
    setToast({ text, canUndo });
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), 5000);
  }, []);

  useEffect(() => () => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
  }, []);

  useEffect(() => {
    if (hidden || subtab !== "boards") return;
    let alive = true;
    void Promise.resolve(w.api("trash"))
      .then((list) => {
        if (alive && Array.isArray(list)) {
          setTrashRefs(list as TrashedPlacementRef[]);
        }
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [hidden, subtab, w, w.active, w.state.boards.length, w.state.placements.length, w.trashGeneration]);

  const boards = useMemo(() => {
    if (hidden) return cachedBoardsRef.current;
    const next = buildBoardSummaryRows(w.state, w.active, trashRefs);
    cachedBoardsRef.current = next;
    return next;
  }, [hidden, w.state, w.active, trashRefs]);
  const rootCount = useMemo(
    () => w.state.boards.filter((b) => !b.parentBoardId).length,
    [w.state.boards],
  );
  const sourceRows = useMemo(() => {
    if (hidden) return cachedSourcesRef.current;
    if (subtab !== "library") return EMPTY_SHARED_SOURCES;
    const next = buildSharedSourceRows(w.state, w.active);
    cachedSourcesRef.current = next;
    return next;
  }, [hidden, subtab, w.state, w.active, getUiLanguage()]);
  const filteredSources = useMemo(
    () =>
      !hidden && subtab === "library"
        ? filterSharedSourceRows(sourceRows, kindFilter, search)
        : EMPTY_SHARED_SOURCES,
    [hidden, subtab, sourceRows, kindFilter, search],
  );

  const submitCreateBoard = async () => {
    const trimmed = newTitle.trim();
    if (!trimmed || !w.writable || w.busy) return;
    const id = await w.createBoard(trimmed.slice(0, 200));
    if (id) {
      setCreating(false);
      setNewTitle("");
      showToast((getUiLanguage() === "en" ? `Created and opened “${trimmed}”` : `已创建并切换到「${trimmed}」`));
    }
  };

  const submitRenameBoard = async (boardId: string) => {
    const trimmed = renameDraft.trim();
    if (!trimmed || !w.writable || w.busy) return;
    const res = await w.run({
      type: "board.rename",
      id: boardId,
      title: trimmed.slice(0, 200),
    });
    if (res?.status === "committed") {
      setRenamingId(null);
      showToast((getUiLanguage() === "en" ? `Renamed this board to “${trimmed}”` : `已重命名画板为「${trimmed}」`));
    }
  };

  const toggleCheck = useCallback((id: string) => {
    setCheckedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const handleSwitchBoard = useCallback(
    (board: BoardSummaryRow) => {
      if (!board.isActive) {
        w.switchBoard(board.id);
        showToast((getUiLanguage() === "en" ? `Switched to “${board.title}”` : `已切换到「${board.title}」`));
      }
    },
    [w, showToast],
  );

  const handleStartRename = useCallback((board: BoardSummaryRow) => {
    setCreating(false);
    setPendingDelete(null);
    setRenamingId(board.id);
    setRenameDraft(board.title);
  }, []);

  const handleRecreatePortal = useCallback(
    (board: BoardSummaryRow) => {
      void w.recreateSubBoardPortal(board.id).then((res) => {
        if (res?.status === "committed") {
          showToast((getUiLanguage() === "en" ? `Restored the portal to “${board.title}”` : `已为「${board.title}」重建入口卡片`));
        }
      });
    },
    [w, showToast],
  );

  const handleRequestDelete = useCallback(
    (board: BoardSummaryRow) => {
      const summary = summarizeSubBoardSubtree(w.state, board.id, trashRefs);
      if (summary.isEmpty) {
        void w.deleteBoard(board.id, { trashOrphanNotes: true }).then((res) => {
          if (res?.status === "committed") {
            showToast((getUiLanguage() === "en" ? `Deleted “${board.title}”` : `已删除画板「${board.title}」`));
          }
        });
        return;
      }
      setRenamingId(null);
      setTrashOrphanNotes(true);
      setPendingDelete({ boardId: board.id, title: board.title, summary });
    },
    [w, trashRefs, showToast],
  );

  const batchReferenceSelected = async () => {
    if (!w.active || !w.writable || w.busy || batching) return;
    const picked = sourceRows.filter((r) => checkedIds.has(r.id));
    if (picked.length === 0) return;

    setBatching(true);
    try {
      const placements = computeBatchPlacements(
        w.active,
        picked.map((r) => ({ id: r.id, kind: r.kind })),
        w.state.placements,
      );
      const res = await w.run(
        { type: "layout.patch", boardId: w.active, placements },
        undefined,
        true,
        () => {
          w.selected = placements.map((p) => p.id);
          w.selectedRelations = [];
        },
      );
      if (res?.status === "committed") {
        setCheckedIds(new Set());
        showToast((getUiLanguage() === "en" ? `Added ${placements.length} references to this board` : `已批量引用 ${placements.length} 项资料到当前画板`), true);
      }
    } finally {
      setBatching(false);
    }
  };

  return (
    <div className="yj-c4-page">
      <div className="yj-c4-seg" role="tablist" aria-label={tr("项目子视图", "Project views")}>
        <button
          type="button"
          role="tab"
          aria-selected={subtab === "boards"}
          className={`yj-c4-seg-btn ${subtab === "boards" ? "active" : ""}`}
          onClick={() => setSubtab("boards")}
        >
          {tr("画板管理", "Boards")} ({boards.length})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={subtab === "library"}
          className={`yj-c4-seg-btn ${subtab === "library" ? "active" : ""}`}
          onClick={() => setSubtab("library")}
        >
          {tr("全库资料", "Library")} ({w.state.sources.length})
        </button>
      </div>

      {toast && (
        <div className="yj-inline-toast yj-c4-toast" role="status">
          <span className="yj-c4-trunc">{toast.text}</span>
          {toast.canUndo && (
            <button
              type="button"
              onClick={() => {
                setToast(null);
                void w.undo(false);
              }}
            >
              {tr("撤销", "Undo")}
            </button>
          )}
        </div>
      )}

      {subtab === "boards" ? (
        <div className="yj-c4-scroll nowheel">
          <div className="yj-c4-board-head">
            <span className="yj-c4-section-hint">{tr("点击画板切换；点右侧铅笔改名", "Click to open. Use the pencil to rename.")}</span>
            <button
              type="button"
              className="yj-c4-primary-btn"
              disabled={!w.writable || w.busy}
              onClick={() => {
                setCreating((prev) => !prev);
                setRenamingId(null);
              }}
            >
              <Plus size={13} strokeWidth={1.75} />
              <span>{tr("新建画板", "New board")}</span>
            </button>
          </div>

          {creating && (
            <form
              className="yj-c4-inline-form"
              onSubmit={(e) => {
                e.preventDefault();
                void submitCreateBoard();
              }}
            >
              <input
                aria-label={tr("新画板名称", "New board name")}
                placeholder={tr("输入新画板名称...", "Enter a board name…")}
                autoFocus
                maxLength={200}
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.preventDefault();
                    setCreating(false);
                  }
                }}
              />
              <button
                type="submit"
                className="yj-c4-primary-btn"
                disabled={!newTitle.trim() || !w.writable || w.busy}
              >
                {tr("创建", "Create")}
              </button>
              <button
                type="button"
                className="yj-c4-icon-btn"
                aria-label={tr("取消新建画板", "Cancel board creation")}
                onClick={() => setCreating(false)}
              >
                <X size={13} strokeWidth={1.75} />
              </button>
            </form>
          )}

          <div className="yj-c4-board-list">
            {boards.map((b) =>
              renamingId === b.id ? (
                <form
                  key={b.id}
                  className="yj-c4-inline-form active"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void submitRenameBoard(b.id);
                  }}
                >
                  <input
                    aria-label={tr("重命名画板标题", "Rename board")}
                    autoFocus
                    maxLength={200}
                    value={renameDraft}
                    onChange={(e) => setRenameDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") {
                        e.preventDefault();
                        setRenamingId(null);
                      }
                    }}
                  />
                  <button
                    type="submit"
                    className="yj-c4-icon-btn accent"
                    aria-label={tr("保存画板名称", "Save board name")}
                    disabled={!renameDraft.trim() || !w.writable || w.busy}
                  >
                    <Check size={13} strokeWidth={1.75} />
                  </button>
                  <button
                    type="button"
                    className="yj-c4-icon-btn"
                    aria-label={tr("取消重命名", "Cancel rename")}
                    onClick={() => setRenamingId(null)}
                  >
                    <X size={13} strokeWidth={1.75} />
                  </button>
                </form>
              ) : (
                <ConsoleBoardRow
                  key={b.id}
                  board={b}
                  disabled={!w.writable || w.busy}
                  deleteDisabled={b.depth === 0 && rootCount <= 1}
                  onSwitch={handleSwitchBoard}
                  onStartRename={handleStartRename}
                  onRecreatePortal={handleRecreatePortal}
                  onRequestDelete={handleRequestDelete}
                />
              ),
            )}
          </div>
          {pendingDelete && (
            <ConsoleBoardDeleteConfirm
              title={pendingDelete.title}
              summary={pendingDelete.summary}
              trashOrphans={trashOrphanNotes}
              busy={!w.writable || w.busy}
              onToggleTrashOrphans={setTrashOrphanNotes}
              onCancel={() => setPendingDelete(null)}
              onConfirm={() => {
                const { boardId, title } = pendingDelete;
                const purge = trashOrphanNotes;
                setPendingDelete(null);
                void w.deleteBoard(boardId, { trashOrphanNotes: purge }).then((res) => {
                  if (res?.status === "committed") {
                    showToast((getUiLanguage() === "en" ? `Deleted “${title}”` : `已删除画板「${title}」`));
                  }
                });
              }}
            />
          )}
        </div>
      ) : (
        <ConsoleSharedLibrarySection
          search={search}
          onChangeSearch={setSearch}
          kindFilter={kindFilter}
          onChangeKindFilter={setKindFilter}
          filteredSources={filteredSources}
          checkedIds={checkedIds}
          onToggleCheck={toggleCheck}
          onClearChecked={() => setCheckedIds(new Set())}
          onPulsePlacement={onPulsePlacement}
          onBatchReference={() => void batchReferenceSelected()}
          batchDisabled={!w.active || !w.writable || w.busy || batching}
        />
      )}
    </div>
  );
}
