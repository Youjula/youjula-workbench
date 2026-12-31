// yj-patch: uiLanguage:SubBoardCard
import { uiText } from "../../../shared/index.ts";
// yj-patch: features/SubBoardCard.tsx:subboardTile
// yj-patch: features/SubBoardCard.tsx:selectorDecouple
import { useEffect, useState } from "react";
import {
  ArrowUpRight,
  BookOpen,
  Compass,
  Film,
  Folder,
  Layers,
  Palette,
  Sparkles,
  Users,
  type LucideIcon,
} from "lucide-react";
import {
  acquirePreviewObjectUrl,
  releasePreviewObjectUrl,
} from "../../../shared/index.ts";
import type { Card } from "../../shared/domain/model";
import type {
  SubBoardCoverPresetId,
  SubBoardIconId,
} from "../../shared/domain/subboards";
import { useWorkspaceHandle, useWorkspaceSelector } from "../application/context";
import { EditableCardTitle } from "./EditableCardTitle";

export const SUBBOARD_ICON_COMPONENTS: Record<SubBoardIconId, LucideIcon> = {
  folder: Folder,
  users: Users,
  compass: Compass,
  film: Film,
  sparkles: Sparkles,
  book: BookOpen,
  layers: Layers,
  palette: Palette,
};

export const SUBBOARD_ICON_LABELS: Record<SubBoardIconId, string> = {
  get folder() { return uiText("文件夹"); },
  get users() { return uiText("角色"); },
  get compass() { return uiText("探索"); },
  get film() { return uiText("分镜"); },
  get sparkles() { return uiText("灵感"); },
  get book() { return uiText("文档集"); },
  get layers() { return uiText("层级"); },
  get palette() { return uiText("视觉"); },
};

const svgUri = (svg: string) =>
  `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;

export const SUBBOARD_PRESET_URLS: Record<SubBoardCoverPresetId, string> = {
  sunset: svgUri(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 120"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#6366f1"/><stop offset="55%" stop-color="#a855f7"/><stop offset="100%" stop-color="#ec4899"/></linearGradient></defs><rect width="320" height="120" fill="url(#g)"/><circle cx="255" cy="28" r="48" fill="rgba(255,255,255,0.18)"/><path d="M0 90 Q90 62 180 86 T320 74 L320 120 L0 120 Z" fill="rgba(255,255,255,0.2)"/></svg>',
  ),
  mist: svgUri(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 120"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#0ea5e9"/><stop offset="100%" stop-color="#4f46e5"/></linearGradient></defs><rect width="320" height="120" fill="url(#g)"/><circle cx="262" cy="30" r="16" fill="rgba(255,255,255,0.34)"/><path d="M0 98 L95 45 L175 84 L245 36 L320 92 L320 120 L0 120 Z" fill="rgba(15,23,42,0.22)"/></svg>',
  ),
  botanical: svgUri(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 120"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#059669"/><stop offset="100%" stop-color="#0d9488"/></linearGradient></defs><rect width="320" height="120" fill="url(#g)"/><circle cx="48" cy="96" r="54" fill="rgba(255,255,255,0.14)"/><circle cx="242" cy="34" r="42" fill="rgba(255,255,255,0.16)"/></svg>',
  ),
  film: svgUri(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 120"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#1e1b4b"/><stop offset="50%" stop-color="#4c1d95"/><stop offset="100%" stop-color="#be185d"/></linearGradient></defs><rect width="320" height="120" fill="url(#g)"/><rect x="110" y="18" width="96" height="58" rx="8" fill="rgba(255,255,255,0.14)"/><rect x="175" y="42" width="120" height="62" rx="8" fill="rgba(255,255,255,0.10)"/></svg>',
  ),
};

export const SUBBOARD_PRESET_LABELS: Record<SubBoardCoverPresetId, string> = {
  get sunset() { return uiText("暮光雾霭"); },
  get mist() { return uiText("靛蓝晨山"); },
  get botanical() { return uiText("森系质感"); },
  get film() { return uiText("暗房胶片"); },
};

export function SubBoardCard({ card }: { card: Card }) {
  const w = useWorkspaceHandle();
  const token = useWorkspaceSelector((ws) => ws.token);
  const stats = card.subBoardStats ?? {
    cardCount: 0,
    subBoardCount: 0,
    icon: "folder" as const,
    accent: "indigo" as const,
    coverStyle: "full" as const,
    missing: false,
  };
  const [attachmentUrl, setAttachmentUrl] = useState<string | undefined>(undefined);

  useEffect(() => {
    const attId = stats.coverAttachmentId;
    if (!attId || !token) {
      setAttachmentUrl(undefined);
      return;
    }
    const previewUrl = `/api/attachments/${attId}/preview`;
    let alive = true;
    let acquired = false;
    void (async () => {
      try {
        const url = await acquirePreviewObjectUrl(previewUrl, token);
        if (!alive) {
          if (url) releasePreviewObjectUrl(previewUrl);
          return;
        }
        if (url) acquired = true;
        setAttachmentUrl(url || undefined);
      } catch {
        if (alive) setAttachmentUrl(undefined);
      }
    })();
    return () => {
      alive = false;
      if (acquired) releasePreviewObjectUrl(previewUrl);
    };
  }, [stats.coverAttachmentId, token]);

  const coverSrc =
    attachmentUrl ||
    (stats.coverPreset ? SUBBOARD_PRESET_URLS[stats.coverPreset] : undefined);
  const Icon = SUBBOARD_ICON_COMPONENTS[stats.icon] ?? Folder;
  const countText = stats.missing
    ? uiText("子画板已移除")
    : stats.cardCount === 0 && stats.subBoardCount === 0
      ? uiText("空画板")
      : uiText("{} 张卡{}", stats.cardCount, stats.subBoardCount ? uiText(" · {} 个子画板", stats.subBoardCount) : "");

  const tileClass =
    "yj-sb-tile" +
    (coverSrc
      ? stats.coverStyle === "framed"
        ? " is-cover-framed"
        : " is-cover-full"
      : "");

  const handleOpen = (e: React.MouseEvent) => {
    const target = e.target as Element | null;
    if (target?.closest("input,button")) return;
    e.stopPropagation();
    if (card.subBoardId && !stats.missing) {
      w.openBoard(card.subBoardId);
    }
  };

  return (
    <div
      className={`yj-sb-wrap${coverSrc ? " is-cover" : ""}`}
      data-accent={stats.accent}
    >
      <div
        className={tileClass}
        title={stats.missing ? uiText("子画板已移除") : uiText("双击直接进入子画板 · 点铅笔重命名")}
        onDoubleClick={handleOpen}
      >
        {coverSrc && stats.coverStyle === "framed" ? (
          <>
            <div className="yj-sb-cover-frame-art">
              <img src={coverSrc} alt="" decoding="async" />
            </div>
            <div className="yj-sb-cover-frame-foot">
              <div className="yj-sb-frame-row">
                <span className="yj-sb-mini-icon">
                  <Icon size={11} strokeWidth={2.1} />
                </span>
                <div className="yj-sb-title-slot">
                  <EditableCardTitle
                    card={card}
                    renameOnDoubleClick={false}
                    className="yj-sb-title-line"
                    titleClassName="yj-sb-title"
                    inputClassName="yj-card-title-input"
                    buttonClassName="yj-card-title-btn"
                    ariaLabel={uiText("子画板名称")}
                    buttonAriaLabel={uiText("重命名子画板")}
                  />
                </div>
                <span className="yj-sb-enter-cue-sm" title={uiText("双击进入子画板")}>
                  <ArrowUpRight size={12} strokeWidth={2.2} />
                </span>
              </div>
              <div className="yj-sb-meta">
                <span>{countText}</span>
                <span>{uiText("双击进入")}</span>
              </div>
            </div>
          </>
        ) : coverSrc ? (
          <>
            <img
              className="yj-sb-cover-bg"
              src={coverSrc}
              alt=""
              decoding="async"
            />
            <div className="yj-sb-cover-scrim" />
            <div className="yj-sb-cover-full-body">
              <div className="yj-sb-top-row">
                <span className="yj-sb-cover-badge-glass">
                  <Icon size={13} strokeWidth={2.1} />
                </span>
                <span className="yj-sb-enter-cue" title={uiText("双击进入子画板")}>
                  <ArrowUpRight size={14} strokeWidth={2.2} />
                </span>
              </div>
              <div className="yj-sb-bottom-group">
                <EditableCardTitle
                  card={card}
                  renameOnDoubleClick={false}
                  className="yj-sb-title-line"
                  titleClassName="yj-sb-title"
                  inputClassName="yj-card-title-input"
                  buttonClassName="yj-card-title-btn"
                  ariaLabel={uiText("子画板名称")}
                  buttonAriaLabel={uiText("重命名子画板")}
                />
                <div className="yj-sb-meta">
                  <span>{countText}</span>
                  <span>{uiText("双击进入")}</span>
                </div>
              </div>
            </div>
          </>
        ) : (
          <div className="yj-sb-icon-mode">
            <div className="yj-sb-top-row">
              <span className="yj-sb-badge">
                <Icon size={19} strokeWidth={2} />
              </span>
              <span className="yj-sb-enter-cue" title={uiText("双击进入子画板")}>
                <ArrowUpRight size={14} strokeWidth={2.2} />
              </span>
            </div>
            <EditableCardTitle
              card={card}
              renameOnDoubleClick={false}
              className="yj-sb-title-line"
              titleClassName="yj-sb-title"
              inputClassName="yj-card-title-input"
              buttonClassName="yj-card-title-btn"
              ariaLabel={uiText("子画板名称")}
              buttonAriaLabel={uiText("重命名子画板")}
            />
            <div className="yj-sb-meta">
              <span>{countText}</span>
              <span>{uiText("双击进入")}</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
