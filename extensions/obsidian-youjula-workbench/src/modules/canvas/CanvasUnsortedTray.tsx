import { uiText } from "../../shared/index.ts";
import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { ArrowUpDown, FileCode2, Globe, Image as ImageIcon, LayoutGrid, List, Sparkles, Square, X } from "lucide-react";
import type { Source, Version } from "../../core/index.ts";
import { formatRelativeAge } from "../../shared/index.ts";
import { type AiOutputUnsortedItem, type UnsortedFilterKind } from "./canvas-paste.ts";
import { buildUnsortedCardViewModel } from "./unsorted-card-vm.ts";
import { normalizeInboxPath, type UnifiedUnsortedItem, type UnsortedViewMode } from "./unsorted-storage.ts";
import { UnsortedCompactRow, UnsortedGridTile } from "./UnsortedCompactRow.tsx";
import { UnsortedCardPreview } from "./UnsortedCardPreview.tsx";
import type { ActiveDragSession, TrayDragFeedback } from "./canvas-types.ts";
import { formatEntryDateTime } from "./useUnsortedSync.ts";
import type { TimelineEntry } from "../timeline/model.ts";
import type { TimelineService } from "../timeline/index.ts";

function formatAiFolderLabel(itemPath: string): string {
  const normalized = itemPath.replace(/\\/g, "/").replace(/^\/+/, "");
  const slash = normalized.lastIndexOf("/");
  if (slash <= 0) return uiText("根目录");
  const dir = normalized.slice(0, slash);
  const marker = dir.toLowerCase().indexOf("agent产出");
  if (marker >= 0) return dir.slice(marker);
  const parts = dir.split("/").filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : uiText("根目录");
}

function summarizeEntry(vm: ReturnType<typeof buildUnsortedCardViewModel>): string {
  if (vm.cardKind === "link") return vm.description || vm.domain || uiText("网页链接");
  if (vm.cardKind === "live-frame") return vm.liveFramePath || uiText("嵌入文件");
  if (vm.cardKind === "image" || vm.cardKind === "video" || vm.cardKind === "audio" || vm.cardKind === "document") {
    return vm.file?.name || vm.domain || vm.cardKind;
  }
  return vm.bodyText.replace(/\s+/g, " ").trim().slice(0, 80) || uiText("暂无摘要");
}

function DropInsertionLine({ isIncoming = false, isEmptyTarget = false, isBottom = false }: { isIncoming?: boolean; isEmptyTarget?: boolean; isBottom?: boolean }) {
  return <div className={`yj-u-drop-line ${isIncoming ? "is-incoming" : ""} ${isEmptyTarget ? "is-empty-target" : ""} ${isBottom ? "is-bottom" : ""}`} aria-hidden="true" />;
}

export function CanvasUnsortedTray({
  unsortedOpen,
  onToggleUnsorted,
  badgeBump,
  unsortedTotalCount,
  coldUnsortedCount,
  hotReceiptCount = 0,
  onOpenHotReceipts,
  unifiedItems,
  aiOutputCount,
  unsortedFilter,
  setUnsortedFilter,
  viewMode,
  setViewMode,
  hasCustomOrder,
  onResetOrder,
  quickAddValue,
  setQuickAddValue,
  handleQuickAddUnsorted,
  onClose,
  sourceById,
  versionById,
  token,
  timelineService,
  beginDragSession,
  onDismissItems,
  trayDragFeedback,
  justHighlightedId,
  onOpenEntry,
  onOpenAiFile,
  isFocused = false,
  onFocusOverlay,
}: {
  unsortedOpen: boolean;
  onToggleUnsorted: () => void;
  badgeBump: boolean;
  unsortedTotalCount: number;
  coldUnsortedCount?: number;
  hotReceiptCount?: number;
  onOpenHotReceipts?: () => void;
  unifiedItems: readonly UnifiedUnsortedItem[];
  aiOutputCount: number;
  unsortedFilter: UnsortedFilterKind;
  setUnsortedFilter: (kind: UnsortedFilterKind) => void;
  viewMode: UnsortedViewMode;
  setViewMode: (mode: UnsortedViewMode) => void;
  hasCustomOrder: boolean;
  onResetOrder: () => void;
  quickAddValue: string;
  setQuickAddValue: (value: string) => void;
  handleQuickAddUnsorted: () => Promise<void>;
  onClose: () => void;
  sourceById: Map<string, Source>;
  versionById: Map<string, Version>;
  token: string;
  timelineService?: TimelineService;
  beginDragSession: (e: ReactPointerEvent<HTMLElement>, session: Omit<ActiveDragSession, "startX" | "startY" | "active">) => void;
  onDismissItems: (items: readonly UnifiedUnsortedItem[]) => Promise<void>;
  trayDragFeedback: TrayDragFeedback | null;
  justHighlightedId: string | null;
  onOpenEntry: (entry: TimelineEntry) => void;
  onOpenAiFile: (filePath: string) => void;
  isFocused?: boolean;
  onFocusOverlay?: () => void;
}) {
  const trayRef = useRef<HTMLElement | null>(null);
  const pointerDownRef = useRef<{ x: number; y: number } | null>(null);
  const anchorKeyRef = useRef<string | null>(null);
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const rows = useMemo(
    () =>
      unifiedItems.map((u) => {
        if (u.itemKind === "ai-output") {
          const item: AiOutputUnsortedItem = u.item;
          return {
            u,
            key: normalizeInboxPath(u.id),
            vm: undefined,
            title: item.name,
            summary: `${item.ext.toUpperCase()} · ${formatAiFolderLabel(item.path)}`,
            timeLabel: formatRelativeAge(item.mtime) || uiText("刚刚"),
          };
        }
        const entry = u.entry;
        const source = entry.sourceId ? (sourceById.get(entry.sourceId) ?? null) : null;
        const version = source ? (versionById.get(source.versionId) ?? null) : null;
        const vm = buildUnsortedCardViewModel(entry, source, version, formatEntryDateTime(entry));
        return {
          u,
          key: normalizeInboxPath(entry.id),
          vm,
          title: vm.title || uiText("待整理线索"),
          summary: summarizeEntry(vm),
          timeLabel: vm.dateTimeLabel,
        };
      }),
    [unifiedItems, sourceById, versionById],
  );

  const selectedKeySet = useMemo(() => new Set(selectedKeys), [selectedKeys]);
  const selectedRows = useMemo(() => rows.filter((r) => selectedKeySet.has(r.key)), [rows, selectedKeySet]);

  useEffect(() => {
    const valid = new Set(rows.map((r) => r.key));
    setSelectedKeys((prev) => {
      const next = prev.filter((k) => valid.has(k));
      return next.length === prev.length ? prev : next;
    });
  }, [rows]);

  useEffect(() => {
    if (!unsortedOpen || !justHighlightedId || !trayRef.current) return;
    const match = Array.from(trayRef.current.querySelectorAll<HTMLElement>(".yj-u-card")).find(
      (el) => el.dataset.unsortedKey === justHighlightedId,
    );
    match?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
  }, [unsortedOpen, justHighlightedId, rows]);

  useEffect(() => {
    if (!unsortedOpen || selectedKeys.length === 0) return;
    const view = trayRef.current?.ownerDocument.defaultView ?? window;
    const onOutsidePointerDown = (e: PointerEvent) => {
      if (trayRef.current && !e.composedPath().includes(trayRef.current)) {
        setSelectedKeys([]);
      }
    };
    view.addEventListener("pointerdown", onOutsidePointerDown, true);
    return () => view.removeEventListener("pointerdown", onOutsidePointerDown, true);
  }, [unsortedOpen, selectedKeys.length]);

  const handleSelectCard = (e: React.MouseEvent<HTMLElement>, key: string) => {
    const down = pointerDownRef.current;
    pointerDownRef.current = null;
    if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) >= 6) return;
    e.stopPropagation();
    trayRef.current?.focus({ preventScroll: true });
    if (e.shiftKey && anchorKeyRef.current) {
      const a = rows.findIndex((r) => r.key === anchorKeyRef.current);
      const b = rows.findIndex((r) => r.key === key);
      if (a >= 0 && b >= 0) {
        const [lo, hi] = a <= b ? [a, b] : [b, a];
        setSelectedKeys(rows.slice(lo, hi + 1).map((r) => r.key));
        return;
      }
    }
    if (e.ctrlKey || e.metaKey) {
      setSelectedKeys((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));
      anchorKeyRef.current = key;
      return;
    }
    setSelectedKeys([key]);
    anchorKeyRef.current = key;
  };

  const handleDismissSelected = () => {
    if (selectedRows.length === 0) return;
    const targets = selectedRows.map((r) => r.u);
    setSelectedKeys([]);
    void onDismissItems(targets);
  };

  const isPillDropReady = trayDragFeedback?.mode === "canvas-dragging";
  const isPillIncoming = trayDragFeedback?.mode === "incoming" && Boolean(trayDragFeedback.overPill);
  const isPillBlocked = trayDragFeedback?.mode === "incoming-blocked" && Boolean(trayDragFeedback.overPill);
  const isTrayBlocked = trayDragFeedback?.mode === "incoming-blocked" && !trayDragFeedback.overPill;
  const isDraggingOut = trayDragFeedback?.mode === "drag-out";
  const isIncoming = trayDragFeedback?.mode === "incoming" && !trayDragFeedback.overPill;
  const activeInsertIdx =
    trayDragFeedback?.mode === "reorder" || isIncoming ? trayDragFeedback?.insertIndex : undefined;
  const draggedKey = trayDragFeedback?.draggedId ? normalizeInboxPath(trayDragFeedback.draggedId) : "";

  return (
    <>
      {!unsortedOpen && (
        <div className="yj-top-right-hud">
          {hotReceiptCount > 0 && onOpenHotReceipts && (
            <button
              type="button"
              className="yj-hot-receipt-pill yj-glass nodrag nopan"
              data-hot-receipt-trigger="true"
              title={uiText("外部 AI 刚产出新回执（与冷待整理分流），点击直接查看或落板")}
              onClick={onOpenHotReceipts}
            >
              <Sparkles size={12} strokeWidth={1.9} />
              <span>{uiText("新回执")}</span>
              <span className="yj-hot-receipt-count">{hotReceiptCount}</span>
            </button>
          )}
          <button
            type="button"
            className="yj-unsorted-trigger-fixed yj-glass nodrag nopan"
            data-unsorted-trigger="true"
            data-unsorted-drop="true"
            data-drop-ready={isPillDropReady ? "true" : undefined}
            data-drop-blocked={isPillBlocked ? "true" : undefined}
            aria-label={uiText("待整理")}
            aria-expanded={false}
            onClick={onToggleUnsorted}
          >
            <span className={`yj-unsorted-badge ${badgeBump ? "bump" : ""}`}>
              {coldUnsortedCount ?? unsortedTotalCount}
            </span>
            <span>{isPillBlocked ? uiText("不支持收进待整理") : isPillIncoming ? uiText("松手收进待整理") : uiText("待整理")}</span>
          </button>
        </div>
      )}

      {unsortedOpen && (
        <aside
          ref={trayRef}
          tabIndex={-1}
          className={`yj-unsorted-tray nodrag nopan ${isFocused ? "is-focused" : ""}`}
          data-unsorted-drop="true"
          data-dragging-out={isDraggingOut ? "true" : undefined}
          data-drop-blocked={isTrayBlocked ? "true" : undefined}
          aria-label={uiText("待整理线索托盘")}
          onPointerDownCapture={() => onFocusOverlay?.()}
          onKeyDownCapture={(e) => {
            const target = e.target;
            const view = e.currentTarget.ownerDocument.defaultView ?? window;
            if (target instanceof view.Element && target.closest('input,textarea,select,[contenteditable]:not([contenteditable="false"])')) return;
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              if (selectedKeys.length > 0) setSelectedKeys([]);
              else onClose();
              return;
            }
            if ((e.key === "Delete" || e.key === "Backspace") && selectedRows.length > 0) {
              e.preventDefault();
              e.stopPropagation();
              handleDismissSelected();
              return;
            }
            if (e.key === "Enter" && selectedRows.length === 1) {
              e.preventDefault();
              e.stopPropagation();
              const only = selectedRows[0].u;
              if (only.itemKind === "ai-output") onOpenAiFile(only.item.path);
              else onOpenEntry(only.entry);
            }
          }}
        >
          <div className="yj-unsorted-head">
            <div className="yj-unsorted-title">
              <span>{uiText("待整理")}</span>
              <span className="yj-unsorted-badge">{unsortedTotalCount}</span>
            </div>
            <div className="yj-unsorted-head-right">
              {hasCustomOrder && (
                <button type="button" className="yj-u-order-reset" title={uiText("当前为手动排序 · 点击恢复最新在前")} onClick={onResetOrder}>
                  <ArrowUpDown size={11} />
                </button>
              )}
              <div className="yj-u-view-switch" role="group" aria-label={uiText("显示方式")}>
                {([
                  { id: "compact", title: uiText("紧凑列表"), Icon: List },
                  { id: "card", title: uiText("画布卡片预览"), Icon: Square },
                  { id: "grid", title: uiText("双列缩略图"), Icon: LayoutGrid },
                ] as const).map(({ id, title, Icon }) => (
                  <button
                    key={id}
                    type="button"
                    className={`yj-u-view-btn ${viewMode === id ? "active" : ""}`}
                    title={title}
                    onClick={() => setViewMode(id)}
                  >
                    <Icon size={12} />
                  </button>
                ))}
              </div>
              <button type="button" className="yj-u-close" aria-label={uiText("收起待整理")} onClick={onClose}>
                <X size={14} />
              </button>
            </div>
          </div>

          <div className="yj-u-controls">
            <div className="yj-u-filters" role="group" aria-label={uiText("类型筛选")}>
              {([
                { key: "all", label: uiText("全部") },
                { key: "note", label: uiText("闪念") },
                { key: "link", label: uiText("链接") },
                { key: "ai-output", label: aiOutputCount > 0 ? uiText("AI 产出 {}", aiOutputCount) : uiText("AI 产出") },
              ] as const).map(({ key, label }) => (
                <button key={key} type="button" className={`yj-u-filter ${unsortedFilter === key ? "active" : ""}`} onClick={() => setUnsortedFilter(key)}>
                  {label}
                </button>
              ))}
            </div>
            <input
              type="text"
              className="yj-u-quick-input"
              aria-label={uiText("快速添加待整理线索")}
              placeholder={uiText("+ 记一条线索，或粘贴网址回车存入...")}
              value={quickAddValue}
              onChange={(e) => setQuickAddValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void handleQuickAddUnsorted();
                }
              }}
            />
          </div>

          <div
            className={`yj-u-list ${viewMode === "compact" ? "is-compact" : viewMode === "grid" ? "is-grid" : "is-card"}`}
            onClick={(e) => {
              if (e.target === e.currentTarget) setSelectedKeys([]);
            }}
          >
            {trayDragFeedback?.mode === "incoming-blocked" && (
              <div className="yj-u-blocked-banner">{uiText("子画板入口不支持收进待整理 · 如需移除请拖入左下角垃圾桶")}</div>
            )}

            {rows.length === 0 ? (
              activeInsertIdx !== undefined ? (
                <DropInsertionLine isIncoming={isIncoming} isEmptyTarget />
              ) : (
                <div className="yj-u-empty">
                  <span>{unsortedFilter === "ai-output" ? uiText("暂无未上板的 AI 产出或已收起的嵌入文件") : uiText("暂无待整理内容")}</span>
                  <span className="yj-u-empty-hint">{uiText("拖进列表调序 · 拖向画布摆放 · 拖入左下角垃圾桶移出")}</span>
                </div>
              )
            ) : (
              rows.map(({ u, key, vm, title, summary, timeLabel }, idx) => {
                const isSource = Boolean(draggedKey && draggedKey === key);
                const isJustAdded = Boolean(justHighlightedId && justHighlightedId === key);
                const isLast = idx === rows.length - 1;
                const slotBefore = activeInsertIdx === idx;
                const slotAfter = isLast && activeInsertIdx !== undefined && activeInsertIdx >= rows.length;

                const isSelected = selectedKeySet.has(key);
                if (u.itemKind === "ai-output") {
                  const item = u.item;
                  const AiIcon = item.ext.toLowerCase() === "svg" ? ImageIcon : item.ext.toLowerCase() === "html" || item.ext.toLowerCase() === "htm" ? Globe : FileCode2;
                  return (
                    <div key={item.id} className="yj-u-slot">
                      {slotBefore && <DropInsertionLine isIncoming={isIncoming} />}
                      {slotAfter && <DropInsertionLine isIncoming={isIncoming} isBottom />}
                      <div
                        className={`yj-u-card ${viewMode === "compact" ? "is-compact-row" : viewMode === "grid" ? "is-grid-card" : "is-ai-output"} ${isSelected ? "is-selected" : ""} ${isSource ? "is-dragging-source" : ""} ${isJustAdded ? "is-just-added" : ""}`}
                        data-unsorted-key={key}
                        data-ai-output-path={item.path}
                        aria-selected={isSelected}
                        draggable={false}
                        onDragStart={(e) => e.preventDefault()}
                        onClick={(e) => handleSelectCard(e, key)}
                        onDoubleClick={() => onOpenAiFile(item.path)}
                        onPointerDown={(e) => {
                          pointerDownRef.current = { x: e.clientX, y: e.clientY };
                          beginDragSession(e, { source: "unsorted", title: item.name, excerpt: item.path, barKind: "note", unsortedAiItem: item });
                        }}
                      >
                        {viewMode === "compact" ? (
                          <UnsortedCompactRow
                            kind="ai-output" ext={item.ext} title={title} summary={summary} timeLabel={timeLabel}
                            isNew={item.isSessionNew} token={token}
                          />
                        ) : viewMode === "grid" ? (
                          <UnsortedGridTile
                            kind="ai-output" ext={item.ext} title={title} isNew={item.isSessionNew} token={token}
                          />
                        ) : (
                          <div className="yj-uc-note yj-uc-ai">
                            <header className="yj-uc-head is-ai-head">
                              <span className="yj-uc-head-title" title={item.name}><AiIcon size={13} /><span>{item.name}</span></span>
                            </header>
                            <div className="yj-uc-note-foot">
                              <span className="yj-uc-ai-meta" title={item.path}>
                                <span className="yj-uc-ai-ext">{item.ext.toUpperCase()}</span>
                                {item.isSessionNew && <span className="yj-u-ai-new">{uiText("新产出")}</span>}
                                <span className="yj-uc-ai-dir">{formatAiFolderLabel(item.path)}</span>
                              </span>
                              <span className="yj-uc-ai-tail">
                                <span className="yj-uc-ai-age">{timeLabel}</span>
                              </span>
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                }

                const entry = u.entry;
                return (
                  <div key={entry.id} className="yj-u-slot">
                    {slotBefore && <DropInsertionLine isIncoming={isIncoming} />}
                    {slotAfter && <DropInsertionLine isIncoming={isIncoming} isBottom />}
                    <div
                      className={`yj-u-card ${viewMode === "compact" ? "is-compact-row" : viewMode === "grid" ? "is-grid-card" : ""} ${isSelected ? "is-selected" : ""} ${isSource ? "is-dragging-source" : ""} ${isJustAdded ? "is-just-added" : ""}`}
                      data-unsorted-key={key}
                      data-unsorted-id={entry.id}
                      data-card-kind={vm!.cardKind}
                      data-compact-link={vm!.compactLink ? "true" : undefined}
                      aria-selected={isSelected}
                      draggable={false}
                      onDragStart={(e) => e.preventDefault()}
                      onClick={(e) => handleSelectCard(e, key)}
                      onDoubleClick={() => onOpenEntry(entry)}
                      onPointerDown={(e) => {
                        pointerDownRef.current = { x: e.clientX, y: e.clientY };
                        beginDragSession(e, {
                          source: "unsorted", title, excerpt: summary,
                          barKind: vm!.cardKind === "link" ? "link" : "note",
                          unsortedEntry: entry, unsortedVm: vm, unsortedEntryPath: entry.path,
                        });
                      }}
                    >
                      {viewMode === "compact" ? (
                        <UnsortedCompactRow
                          kind={vm!.cardKind} title={title} summary={summary} timeLabel={timeLabel}
                          vm={vm} entryPath={entry.path} token={token} timelineService={timelineService}
                        />
                      ) : viewMode === "grid" ? (
                        <UnsortedGridTile
                          kind={vm!.cardKind} title={title} vm={vm} entryPath={entry.path} token={token} timelineService={timelineService}
                        />
                      ) : (
                        <UnsortedCardPreview
                          vm={vm!} entryPath={entry.path} token={token} timelineService={timelineService}
                        />
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </aside>
      )}
    </>
  );
}
