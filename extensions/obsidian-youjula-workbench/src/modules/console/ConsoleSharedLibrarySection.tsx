import { tr, getUiLanguage, subscribeUiLanguage } from "../../shared/index.ts";
import { memo, useSyncExternalStore } from "react";
import {
  FileCode2,
  FileText,
  Image as ImageIcon,
  Link2,
  ListTodo,
  Plus,
  Search,
  Sparkles,
  UserRound,
} from "lucide-react";
import type { SharedSourceKindFilter, SharedSourceRow } from "./console-c4-model.ts";

function renderSourceIcon(kind: string) {
  if (kind === "link") return <Link2 size={13} strokeWidth={1.75} />;
  if (kind === "checklist") return <ListTodo size={13} strokeWidth={1.75} />;
  if (kind === "live-frame") return <FileCode2 size={13} strokeWidth={1.75} />;
  if (kind === "citation") return <Sparkles size={13} strokeWidth={1.75} />;
  if (kind === "cast") return <UserRound size={13} strokeWidth={1.75} />;
  if (kind === "image") return <ImageIcon size={13} strokeWidth={1.75} />;
  return <FileText size={13} strokeWidth={1.75} />;
}

const kindChips = (): Array<[SharedSourceKindFilter, string]> => [
  ["all", tr("全部", "All")],
  ["link", tr("链接", "Links")],
  ["note", tr("便签", "Note")],
  ["cast", tr("角色", "Cast")],
  ["citation", tr("引用", "Citations")],
  ["media", tr("媒体", "Media")],
];

const SharedSourceListRow = memo(function SharedSourceListRow({
  row,
  checked,
  onToggleCheck,
  onPulsePlacement,
}: {
  row: SharedSourceRow;
  checked: boolean;
  onToggleCheck: (id: string) => void;
  onPulsePlacement: (placementId: string) => void;
}) {
  useSyncExternalStore(subscribeUiLanguage, getUiLanguage, getUiLanguage);
  return (
    <div className={`yj-c4-source-row ${checked ? "checked" : ""}`}>
      <label className="yj-c4-source-pick">
        <input
          type="checkbox"
          aria-label={(getUiLanguage() === "en" ? `Select ${row.title}` : `勾选 ${row.title}`)}
          checked={checked}
          onChange={() => onToggleCheck(row.id)}
        />
        <span className="yj-c4-kind-icon" aria-hidden="true">
          {renderSourceIcon(row.kind)}
        </span>
        <span className="yj-c4-source-copy">
          <span className="yj-c4-source-title" title={row.title}>
            {row.title}
          </span>
          <span className="yj-c4-source-meta" title={row.meta}>
            {row.meta}
          </span>
        </span>
      </label>
      {row.inBoard && row.activePlacementId ? (
        <button
          type="button"
          className="yj-c4-inboard-btn"
          title={tr("定位到当前画板卡片", "Find this card on the board")}
          onClick={() => onPulsePlacement(row.activePlacementId!)}
        >
          {tr("在板中", "On board")}
        </button>
      ) : (
        <span className="yj-c4-ver-pill">v{row.revision}</span>
      )}
    </div>
  );
});

export function ConsoleSharedLibrarySection({
  search,
  onChangeSearch,
  kindFilter,
  onChangeKindFilter,
  filteredSources,
  checkedIds,
  onToggleCheck,
  onClearChecked,
  onPulsePlacement,
  onBatchReference,
  batchDisabled,
}: {
  search: string;
  onChangeSearch: (next: string) => void;
  kindFilter: SharedSourceKindFilter;
  onChangeKindFilter: (next: SharedSourceKindFilter) => void;
  filteredSources: SharedSourceRow[];
  checkedIds: ReadonlySet<string>;
  onToggleCheck: (id: string) => void;
  onClearChecked: () => void;
  onPulsePlacement: (placementId: string) => void;
  onBatchReference: () => void;
  batchDisabled: boolean;
}) {
  return (
    <>
      <div className="yj-c4-toolbar">
        <label className="yj-c4-search">
          <Search size={13} strokeWidth={1.75} />
          <input
            aria-label={tr("搜索共享资料", "Search shared items")}
            placeholder={tr("检索标题、域名或摘录摘要...", "Search titles, domains or excerpts…")}
            value={search}
            onChange={(e) => onChangeSearch(e.target.value)}
          />
        </label>
      </div>

      <div className="yj-c4-chips" role="group" aria-label={tr("资料类型筛选", "Filter by type")}>
        {kindChips().map(([k, lbl]) => (
          <button
            key={k}
            type="button"
            className={`yj-c4-chip ${kindFilter === k ? "active" : ""}`}
            onClick={() => onChangeKindFilter(k)}
          >
            {lbl}
          </button>
        ))}
      </div>

      <div className="yj-c4-scroll nowheel">
        {filteredSources.length === 0 ? (
          <div className="yj-c4-empty-card">
            <strong>{tr("暂无匹配共享资料", "No matching items")}</strong>
            <p>{tr("请更换筛选条件或搜索关键词。", "Try another filter or search term.")}</p>
          </div>
        ) : (
          <div className="yj-c4-source-list">
            {filteredSources.map((row) => (
              <SharedSourceListRow
                key={row.id}
                row={row}
                checked={checkedIds.has(row.id)}
                onToggleCheck={onToggleCheck}
                onPulsePlacement={onPulsePlacement}
              />
            ))}
          </div>
        )}
      </div>

      {checkedIds.size > 0 && (
        <div className="yj-c4-batch-bar">
          <span className="yj-c4-batch-count">{tr(`已选 ${checkedIds.size} 项`, `${checkedIds.size} selected`)}</span>
          <div className="yj-c4-batch-btns">
            <button
              type="button"
              className="yj-c4-secondary-btn"
              onClick={onClearChecked}
            >
              {tr("清空", "Clear")}
            </button>
            <button
              type="button"
              className="yj-c4-primary-btn"
              disabled={batchDisabled}
              onClick={onBatchReference}
            >
              <Plus size={13} strokeWidth={1.75} />
              <span>{tr("批量引用到当前画板", "Add references")} ({checkedIds.size})</span>
            </button>
          </div>
        </div>
      )}
    </>
  );
}
