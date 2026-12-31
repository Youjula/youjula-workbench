import { uiText } from "../../shared/index.ts";
import { useMemo } from "react";
import {
  BoxSelect,
  Eye,
  EyeOff,
  FileText,
  FolderKanban,
  Ghost,
  Image as ImageIcon,
  Link2,
  Sparkles,
  Target,
  UserRound,
  type LucideIcon,
} from "lucide-react";
import {
  LAYER_CATEGORIES,
  defaultVisibleLayers,
  resolveLayerCategory,
  type CanvasOptions,
  type CanvasPreferences,
  type Card,
  type LayerCategory,
} from "../../core/index.ts";

export type ViewOptionsState = Omit<CanvasOptions, keyof CanvasPreferences>;

const LAYER_META: ReadonlyArray<{
  key: LayerCategory;
  label: string;
  desc: string;
  Icon: LucideIcon;
}> = [
  { key: "note", get label() { return uiText("便签与待办"); }, get desc() { return uiText("便签、待办与嵌入文件"); }, Icon: FileText },
  { key: "link", get label() { return uiText("网页链接"); }, get desc() { return uiText("网址摘要与图廊卡片"); }, Icon: Link2 },
  { key: "media", get label() { return uiText("图片与媒体"); }, get desc() { return uiText("图片、音频、视频与文档"); }, Icon: ImageIcon },
  { key: "citation", get label() { return uiText("AI 摘录"); }, get desc() { return uiText("控制台摘录片段"); }, Icon: Sparkles },
  { key: "frame", get label() { return uiText("分组与分栏"); }, get desc() { return uiText("分组框与分栏容器"); }, Icon: BoxSelect },
  { key: "cast", get label() { return uiText("角色卡"); }, get desc() { return uiText("高对比档案卡"); }, Icon: UserRound },
  { key: "subboard", get label() { return uiText("子画板"); }, get desc() { return uiText("嵌套子画板入口卡"); }, Icon: FolderKanban },
];

export function ViewMenuPopover({
  options,
  setOptions,
  cards,
}: {
  options: ViewOptionsState;
  setOptions: (next: ViewOptionsState) => void;
  cards: Card[];
}) {
  const counts = useMemo(() => {
    const map: Record<LayerCategory, number> = {
      note: 0,
      link: 0,
      media: 0,
      citation: 0,
      frame: 0,
      cast: 0,
      subboard: 0,
    };
    for (const card of cards) {
      map[resolveLayerCategory(card.kind)] += 1;
    }
    return map;
  }, [cards]);

  const anyHidden = LAYER_CATEGORIES.some((k) => !options.layers[k]);

  const soloKey = LAYER_CATEGORIES.find(
    (k) =>
      options.layers[k] &&
      LAYER_CATEGORIES.every((other) => other === k || !options.layers[other]),
  );

  const toggleSolo = (key: LayerCategory) => {
    if (soloKey === key) {
      setOptions({ ...options, layers: defaultVisibleLayers() });
      return;
    }
    const next = defaultVisibleLayers();
    for (const k of LAYER_CATEGORIES) {
      next[k] = k === key;
    }
    setOptions({ ...options, layers: next });
  };

  return (
    <div
      className="view-menu yj-glass-menu nodrag nopan"
      data-yj-popover="view"
      role="dialog"
      aria-label={uiText("视图与图层")}
    >
      <section className="view-section">
        <div className="view-section-heading">
          <span className="focus-label">
            <Target size={14} strokeWidth={1.75} />
            {uiText("专注模式")}
          </span>
          <button
            type="button"
            className={`focus-switch ${options.focus ? "on" : ""}`}
            role="switch"
            aria-label={uiText("专注选中与一跳")}
            aria-checked={options.focus}
            onClick={() => setOptions({ ...options, focus: !options.focus })}
          >
            <span />
          </button>
        </div>
        <p>{uiText("高亮选中的节点与关联连线（需先选择节点）")}</p>
      </section>

      <section className="view-section">
        <div className="view-section-heading">
          <span>
            <Ghost size={14} strokeWidth={1.75} />
            {uiText("幽灵显影")}
          </span>
          <span className="mono">{Math.round(options.ghost * 100)}%</span>
        </div>
        <input
          aria-label={uiText("幽灵显影")}
          type="range"
          min="0"
          max="0.5"
          step="0.05"
          value={options.ghost}
          onChange={(e) => setOptions({ ...options, ghost: +e.target.value })}
        />
      </section>

      <div className="view-layers">
        <div className="yj-layers-head">
          <span className="view-layers-title">{uiText("可见图层")}</span>
          <button
            type="button"
            className="yj-layers-show-all"
            disabled={!anyHidden}
            onClick={() =>
              setOptions({ ...options, layers: defaultVisibleLayers() })
            }
          >
            {uiText("全显")}
          </button>
        </div>

        {LAYER_META.filter(({ key }) => key !== "cast" || counts.cast > 0).map(
          ({ key, label, desc, Icon }) => {
          const visible = options.layers[key];
          const count = counts[key];
          const isSolo = soloKey === key;
          return (
            <div
              key={key}
              className={`yj-layer-row ${visible ? "visible" : "hidden"} ${count === 0 ? "empty" : ""}`}
            >
              <button
                type="button"
                className="yj-layer-toggle"
                aria-pressed={visible}
                aria-label={uiText("{} 图层开关", label)}
                title={desc}
                onClick={() =>
                  setOptions({
                    ...options,
                    layers: { ...options.layers, [key]: !visible },
                  })
                }
              >
                <span className="yj-layer-main">
                  <Icon size={14} strokeWidth={1.75} />
                  <span>{label}</span>
                  <span className="yj-layer-count">{count}</span>
                </span>
                {visible ? (
                  <Eye size={13} strokeWidth={1.75} />
                ) : (
                  <EyeOff size={13} strokeWidth={1.75} />
                )}
              </button>
              <button
                type="button"
                className={`yj-layer-solo ${isSolo ? "active" : ""}`}
                aria-label={uiText("仅看 {}", label)}
                aria-pressed={isSolo}
                onClick={() => toggleSolo(key)}
              >
                Solo
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
