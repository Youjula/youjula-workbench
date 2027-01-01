import { useConsoleTimeout } from "./useConsoleTimers.ts";
import { memo, useSyncExternalStore, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Crosshair,
  Download,
  Plus,
  RefreshCw,
  Search,
  Upload,
} from "lucide-react";
import { useWorkspace } from "../../core/index.ts";
import { tr, getUiLanguage, subscribeUiLanguage, hostFetch } from "../../shared/index.ts";
import { getCachedPreviewUrl } from "../vault/index.ts";
import { AssetThumbnail } from "./AssetThumbnail.tsx";
import {
  buildAssetInventoryRows,
  computeBatchPlacements,
  type AssetInventoryRow,
  type RawAttachmentItem,
} from "./console-c4-model.ts";
import { ConsoleAssetsRecovery } from "./ConsoleAssetsRecovery.tsx";

const EMPTY_ASSET_ROWS: AssetInventoryRow[] = [];

const AssetGridTile = memo(function AssetGridTile({
  row,
  selected,
  token,
  active,
  onSelect,
}: {
  row: AssetInventoryRow;
  selected: boolean;
  token: string;
  active: boolean;
  onSelect: (id: string) => void;
}) {
  useSyncExternalStore(subscribeUiLanguage, getUiLanguage, getUiLanguage);
  return (
    <button
      type="button"
      className={`yj-c4-asset-tile ${selected ? "selected" : ""}`}
      title={row.name}
      onClick={() => onSelect(row.id)}
    >
      <div className="yj-c4-thumb-box">
        <AssetThumbnail asset={row} token={token} active={active} />
        {row.activePlacementId && (
          <span className="yj-c4-tile-badge">{tr("在板中", "On board")}</span>
        )}
      </div>
      <span className="yj-c4-tile-name">{row.name}</span>
    </button>
  );
});

/** Scheme C4 Assets tab: sub-tab segmented gallery + bottom detail drawer + calm recovery tab. */
export function ObsidianAssetsTab({
  onPulsePlacement,
  hidden = false,
}: {
  onPulsePlacement: (placementId: string) => void;
  hidden?: boolean;
}) {
  const w = useWorkspace();
  const [subtab, setSubtab] = useState<"gallery" | "recovery">("gallery");
  const [inventory, setInventory] = useState<RawAttachmentItem[]>([]);
  const [inventoryError, setInventoryError] = useState("");
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState<string>("");
  const [placing, setPlacing] = useState(false);
  const [toast, setToast] = useState<{ text: string; canUndo?: boolean } | null>(
    null,
  );
  const fileInputRef = useRef<HTMLInputElement>(null);
  const pageRef = useRef<HTMLDivElement>(null);
  const downloadRef = useRef<HTMLAnchorElement>(null);
  const { schedule: hideToastAfter } = useConsoleTimeout(pageRef);

  const showToast = (text: string, canUndo = false) => {
    setToast({ text, canUndo });
    hideToastAfter(() => setToast(null), 5000);
  };

  const cachedRowsRef = useRef<AssetInventoryRow[]>(EMPTY_ASSET_ROWS);

  const attachmentSig = useMemo(() => {
    if (hidden) return "";
    const attIds: string[] = [];
    for (const v of w.state.versions) {
      if (v.attachmentId) attIds.push(v.attachmentId);
      if (v.link?.coverId) attIds.push(v.link.coverId);
      if (v.link?.manualCoverId) attIds.push(v.link.manualCoverId);
      if (v.link?.imageIds?.length) {
        for (const id of v.link.imageIds) {
          if (id) attIds.push(id);
        }
      }
    }
    const doneUploads = w.uploads.filter((u) => u.done).length;
    const doneLinks = w.linkImports.filter((u) => u.done).length;
    return `${attIds.length}:${attIds.join(",")}:${doneUploads}:${doneLinks}`;
  }, [hidden, w.state.versions, w.uploads, w.linkImports]);

  useEffect(() => {
    if (hidden) return;
    let alive = true;
    void w
      .api<RawAttachmentItem[]>("attachments")
      .then((items) => {
        if (alive) {
          setInventory(Array.isArray(items) ? items : []);
          setInventoryError("");
        }
      })
      .catch((err) => {
        if (alive) setInventoryError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      alive = false;
    };
  }, [w, attachmentSig, refreshNonce, hidden]);

  const rows = useMemo(() => {
    if (hidden) return cachedRowsRef.current;
    const next = buildAssetInventoryRows(inventory, w.state, w.active);
    cachedRowsRef.current = next;
    return next;
  }, [hidden, inventory, w.state, w.active, getUiLanguage()]);

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((r) => r.name.toLowerCase().includes(q));
  }, [rows, search]);

  const selectedRow =
    filteredRows.find((r) => r.id === selectedId) ??
    rows.find((r) => r.id === selectedId) ??
    filteredRows[0] ??
    null;

  const unfinishedLinks = w.linkImports.filter((u) => !u.done);
  const unfinishedUploads = w.uploads.filter((u) => !u.done);
  const recoveryCount = unfinishedLinks.length + unfinishedUploads.length;

  const downloadOriginal = async (id: string, name: string) => {
    try {
      const res = await hostFetch(`/api/attachments/${id}/download`, {
        headers: { "x-workbench-token": w.token },
      });
      if (!res.ok) throw Error(tr("导出原件失败，请重试", "Couldn’t export the original. Try again."));
      const bytes = new Uint8Array(await res.arrayBuffer());
      const a = downloadRef.current;
      const view = a?.ownerDocument.defaultView;
      if (!a || !view) return;
      const url = view.URL.createObjectURL(new view.Blob([bytes], { type: "application/octet-stream" }));
      try {
        a.href = url;
        a.download = name;
        a.click();
      } finally {
        a.removeAttribute("href");
        view.setTimeout(() => view.URL.revokeObjectURL(url), 1000);
      }
    } catch (err) {
      w.fail(err);
    }
  };

  const placeAssetOnBoard = async (asset: AssetInventoryRow) => {
    if (!w.active || !w.writable || w.busy || placing) return;
    if (asset.activePlacementId) {
      onPulsePlacement(asset.activePlacementId);
      showToast((getUiLanguage() === "en" ? `Selected “${asset.name}” on the canvas` : `已在画布选中「${asset.name}」`));
      return;
    }

    setPlacing(true);
    try {
      const detectedImage =
        asset.isImage ||
        Boolean(getCachedPreviewUrl(`/api/attachments/${asset.id}/preview`));
      let sourceId = asset.standaloneSourceId;
      let kind = detectedImage ? "image" : asset.isVideo ? "video" : "document";

      if (!sourceId) {
        sourceId = crypto.randomUUID();
        const created = await w.run(
          {
            type: "source.create",
            id: sourceId,
            kind,
            title: asset.name.slice(0, 200),
            text: "",
            attachmentId: asset.id,
          },
          undefined,
          false,
        );
        if (created?.status !== "committed") {
          setInventoryError(w.error || tr("新建附件卡片来源失败", "Couldn’t create an attachment card"));
          return;
        }
      } else {
        const existingSrc = w.state.sources.find((s) => s.id === sourceId);
        if (existingSrc) kind = existingSrc.kind;
      }

      const [placement] = computeBatchPlacements(
        w.active,
        [{ id: sourceId, kind }],
        w.state.placements,
      );
      const patched = await w.run(
        { type: "layout.patch", boardId: w.active, placements: [placement] },
        undefined,
        true,
        () => {
          w.selected = [placement.id];
          w.selectedRelations = [];
        },
      );
      if (patched?.status === "committed") {
        onPulsePlacement(placement.id);
        showToast((getUiLanguage() === "en" ? `Added “${asset.name}” to this board` : `已将「${asset.name}」放到当前画板`), true);
      }
    } finally {
      setPlacing(false);
    }
  };

  return (
    <div ref={pageRef} className="yj-c4-page">
      <a ref={downloadRef} hidden />
      <div className="yj-c4-seg" role="tablist" aria-label={tr("资产子视图", "Asset views")}>
        <button
          type="button"
          role="tab"
          aria-selected={subtab === "gallery"}
          className={`yj-c4-seg-btn ${subtab === "gallery" ? "active" : ""}`}
          onClick={() => setSubtab("gallery")}
        >
          {tr("媒体画廊", "Gallery")} ({rows.length})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={subtab === "recovery"}
          className={`yj-c4-seg-btn ${subtab === "recovery" ? "active" : ""}`}
          onClick={() => setSubtab("recovery")}
        >
          {tr("异常恢复", "Recovery")} ({recoveryCount})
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

      {inventoryError && (
        <div className="yj-offline-banner" role="alert">
          <div className="yj-offline-left">
            <AlertTriangle size={14} strokeWidth={1.75} />
            <span>{inventoryError}</span>
          </div>
        </div>
      )}

      {subtab === "recovery" ? (
        <ConsoleAssetsRecovery
          onDownloadOriginal={downloadOriginal}
          onRefresh={() => setRefreshNonce((n) => n + 1)}
        />
      ) : (
        <>
          <div className="yj-c4-toolbar">
            <label className="yj-c4-search">
              <Search size={13} strokeWidth={1.75} />
              <input
                aria-label={tr("搜索资产", "Search assets")}
                placeholder={tr("查找文件名...", "Search by file name…")}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </label>
            <input
              ref={fileInputRef}
              aria-label={tr("导入附件", "Import attachments")}
              type="file"
              multiple
              hidden
              disabled={!w.active || w.busy}
              onChange={(e) => {
                const files = [...(e.target.files ?? [])];
                if (files.length > 0) void w.importFiles(files);
                e.target.value = "";
              }}
            />
            <button
              type="button"
              className="yj-c4-primary-btn"
              disabled={!w.active || !w.writable || w.busy}
              onClick={() => fileInputRef.current?.click()}
            >
              <Upload size={13} strokeWidth={1.75} />
              <span>{tr("导入", "Import")}</span>
            </button>
            <button
              type="button"
              className="yj-c4-icon-btn"
              aria-label={tr("刷新资产清单", "Refresh assets")}
              title={tr("刷新资产清单", "Refresh assets")}
              onClick={() => setRefreshNonce((n) => n + 1)}
            >
              <RefreshCw size={13} strokeWidth={1.75} />
            </button>
          </div>

          <div className="yj-c4-scroll nowheel">
            {filteredRows.length === 0 ? (
              <div className="yj-c4-empty-card">
                <strong>{tr("暂无匹配附件", "No matching attachments")}</strong>
                <p>
                  {rows.length === 0
                    ? tr("可点击右上角「导入」或直接向画布拖入图片。", "Select Import or drag an image onto the canvas.")
                    : tr("更换搜索关键词或刷新清单。", "Try another search or refresh the list.")}
                </p>
              </div>
            ) : (
              <div className="yj-c4-asset-grid">
                {filteredRows.map((row) => (
                  <AssetGridTile
                    key={row.id}
                    row={row}
                    selected={selectedRow?.id === row.id}
                    token={w.token}
                    active={!hidden}
                    onSelect={setSelectedId}
                  />
                ))}
              </div>
            )}
          </div>

          {selectedRow && (
            <div
              className="yj-c4-detail-drawer"
              role="region"
              aria-label={tr("资产详情操作栏", "Asset actions")}
            >
              <div className="yj-c4-detail-head">
                <div className="yj-c4-detail-thumb">
                  <AssetThumbnail
                    asset={selectedRow}
                    token={w.token}
                    eager
                    active={!hidden}
                  />
                </div>
                <div className="yj-c4-detail-info">
                  <div className="yj-c4-detail-name" title={selectedRow.name}>
                    {selectedRow.name}
                  </div>
                  <div className="yj-c4-detail-meta">
                    {selectedRow.ext} · {selectedRow.sizeLabel} ·{" "}
                    {selectedRow.totalRefs} {tr("处画板引用", selectedRow.totalRefs === 1 ? "board reference" : "board references")}
                  </div>
                  {selectedRow.linkedTitles.length > 0 && (
                    <div
                      className="yj-c4-detail-refs"
                      title={selectedRow.linkedTitles.join(" / ")}
                    >
                      {tr("引用：", "Linked to ")}{selectedRow.linkedTitles.join(" · ")}
                    </div>
                  )}
                </div>
              </div>
              <div className="yj-c4-detail-actions">
                <button
                  type="button"
                  className="yj-c4-primary-btn"
                  disabled={
                    placing ||
                    (!selectedRow.activePlacementId &&
                      (!w.active || !w.writable || w.busy))
                  }
                  onClick={() => void placeAssetOnBoard(selectedRow)}
                >
                  {selectedRow.activePlacementId ? (
                    <>
                      <Crosshair size={13} strokeWidth={1.75} />
                      <span>{tr("定位到卡片", "Find card")}</span>
                    </>
                  ) : (
                    <>
                      <Plus size={13} strokeWidth={1.75} />
                      <span>{tr("放到当前画板", "Add to board")}</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  className="yj-c4-secondary-btn"
                  onClick={() =>
                    void downloadOriginal(selectedRow.id, selectedRow.name)
                  }
                >
                  <Download size={13} strokeWidth={1.75} />
                  <span>{tr("导出原件", "Export original")}</span>
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
