import { viewWindow } from "../application/viewWindow";
// yj-patch: uiLanguage:SubBoardAppearancePopover
import { uiText } from "../../../shared/index.ts";
// yj-patch: features/SubBoardAppearancePopover.tsx:sideAppearancePopover
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ChangeEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { createPortal } from "react-dom";
import { GripVertical, X } from "lucide-react";
import { hostPortalRoot, subscribeHostResize } from "../../../shared/index.ts";
import { IMAGE_FILE_ACCEPT } from "../../shared/domain/files";
import type { Card } from "../../shared/domain/model";
import {
  SUBBOARD_ACCENTS,
  SUBBOARD_COVER_PRESETS,
  SUBBOARD_ICONS,
  type SubBoardAccentId,
  type SubBoardCoverPresetId,
  type SubBoardCoverStyle,
  type SubBoardIconId,
} from "../../shared/domain/subboards";
import { useWorkspace } from "../application/context";
import { imageBlob } from "../application/attachmentReader";
import { isViewportHost } from "../application/viewportHost";
import {
  SUBBOARD_ICON_COMPONENTS,
  SUBBOARD_ICON_LABELS,
  SUBBOARD_PRESET_LABELS,
  SUBBOARD_PRESET_URLS,
} from "./SubBoardCard";

const ACCENT_META: Record<SubBoardAccentId, { label: string; color: string }> = {
  indigo: { get label() { return uiText("工作台紫"); }, color: "#4f46e5" },
  violet: { get label() { return uiText("暮紫"); }, color: "#7c3aed" },
  sky: { get label() { return uiText("晴空蓝"); }, color: "#0284c7" },
  emerald: { get label() { return uiText("松林绿"); }, color: "#059669" },
  amber: { get label() { return uiText("琥珀金"); }, color: "#d97706" },
  rose: { get label() { return uiText("柔玫红"); }, color: "#e11d48" },
  slate: { get label() { return uiText("极简灰"); }, color: "#52525b" },
};

export function SubBoardAppearancePopover({
  card,
  anchorEl,
  onClose,
}: {
  card: Card;
  anchorEl?: Element | null;
  onClose: () => void;
}) {
  const w = useWorkspace();
  const popRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const board = card.subBoardId
    ? w.state.boards.find((b) => b.id === card.subBoardId)
    : undefined;

  const hasCover = Boolean(board?.coverAttachmentId || board?.coverPreset);
  const [manualTab, setManualTab] = useState<"icon" | "cover" | null>(null);
  const [dragPos, setDragPos] = useState<{ left: number; top: number } | null>(
    null,
  );
  const [uploading, setUploading] = useState(false);

  useEffect(() => {
    setManualTab(null);
    setDragPos(null);
  }, [card.id]);

  const activeTab = manualTab ?? (hasCover ? "cover" : "icon");
  const coverStyle: SubBoardCoverStyle =
    board?.coverStyle === "framed" ? "framed" : "full";
  const activeIcon: SubBoardIconId = board?.icon ?? "folder";
  const activeAccent: SubBoardAccentId = board?.accent ?? "indigo";

  const reposition = useCallback(() => {
    const pop = popRef.current;
    if (!pop) return;
    const root = hostPortalRoot(anchorEl ?? pop);
    const rootRect = root.getBoundingClientRect();
    const regionW = root.clientWidth || rootRect.width || 900;
    const regionH = root.clientHeight || rootRect.height || 600;
    const popW = pop.offsetWidth || 244;
    const popH = pop.offsetHeight || 225;
    const leftSafe = 82;
    const rightSafe = Math.max(leftSafe + popW, regionW - 16);
    const topSafe = 66;
    const bottomSafe = Math.max(topSafe + popH, regionH - 16);
    const gap = 16;
    const clamp = (v: number, min: number, max: number) =>
      Math.max(min, Math.min(max, v));

    if (dragPos) {
      pop.style.left = `${Math.round(clamp(dragPos.left, leftSafe, Math.max(leftSafe, rightSafe - popW)))}px`;
      pop.style.top = `${Math.round(clamp(dragPos.top, topSafe, Math.max(topSafe, bottomSafe - popH)))}px`;
      pop.dataset.side = "free";
      return;
    }

    const nodeEl = root.querySelector<HTMLElement>(
      `.react-flow__node[data-id="${CSS.escape(card.id)}"]`,
    );
    if (!nodeEl) {
      pop.style.left = `${Math.round(Math.max(leftSafe, rightSafe - popW))}px`;
      pop.style.top = `${topSafe}px`;
      pop.dataset.side = "free";
      return;
    }
    const r = nodeEl.getBoundingClientRect();
    const nodeLeft = r.left - rootRect.left;
    const nodeTop = r.top - rootRect.top;
    const nodeRight = r.right - rootRect.left;
    const nodeBottom = r.bottom - rootRect.top;
    const nodeCx = (nodeLeft + nodeRight) / 2;
    const nodeCy = (nodeTop + nodeBottom) / 2;

    let left: number;
    let top: number;
    let side = "free";

    if (nodeRight + gap + popW <= rightSafe && nodeRight + gap >= leftSafe) {
      left = nodeRight + gap;
      top = clamp(nodeCy - popH / 2, topSafe, bottomSafe - popH);
      side = "right";
      pop.style.setProperty(
        "--yj-arrow-y",
        `${Math.round(clamp(nodeCy - top, 24, popH - 24))}px`,
      );
    } else if (
      nodeLeft - gap - popW >= leftSafe &&
      nodeLeft - gap <= rightSafe
    ) {
      left = nodeLeft - gap - popW;
      top = clamp(nodeCy - popH / 2, topSafe, bottomSafe - popH);
      side = "left";
      pop.style.setProperty(
        "--yj-arrow-y",
        `${Math.round(clamp(nodeCy - top, 24, popH - 24))}px`,
      );
    } else if (nodeBottom + gap + popH <= bottomSafe) {
      left = clamp(nodeCx - popW / 2, leftSafe, rightSafe - popW);
      top = nodeBottom + gap;
      side = "bottom";
      pop.style.setProperty(
        "--yj-arrow-x",
        `${Math.round(clamp(nodeCx - left, 24, popW - 24))}px`,
      );
    } else if (nodeTop - 52 - popH >= topSafe) {
      left = clamp(nodeCx - popW / 2, leftSafe, rightSafe - popW);
      top = nodeTop - 52 - popH;
      side = "top";
      pop.style.setProperty(
        "--yj-arrow-x",
        `${Math.round(clamp(nodeCx - left, 24, popW - 24))}px`,
      );
    } else {
      left = Math.max(leftSafe, rightSafe - popW);
      top = topSafe;
      side = "free";
    }

    pop.style.left = `${Math.round(left)}px`;
    pop.style.top = `${Math.round(top)}px`;
    pop.dataset.side = side;
  }, [card.id, dragPos, anchorEl]);

  useLayoutEffect(() => {
    reposition();
  }, [reposition, activeTab, hasCover, board?.coverStyle]);

  useEffect(() => {
    const view = viewWindow(popRef.current ?? anchorEl);
    const unsubResize = subscribeHostResize(reposition);
    const unsubVp = isViewportHost(w) ? w.subscribeViewport(reposition) : undefined;
    view.addEventListener("resize", reposition);
    return () => {
      unsubResize();
      unsubVp?.();
      view.removeEventListener("resize", reposition);
    };
  }, [reposition, w, anchorEl]);

  if (!board) return null;

  const busy = !w.writable || w.busy || uploading;

  const handleHeaderDrag = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (e.button !== 0 || (e.target as Element).closest("button")) return;
    const pop = popRef.current;
    if (!pop) return;
    e.preventDefault();
    e.stopPropagation();
    const root = hostPortalRoot(anchorEl ?? pop);
    const regionW = root.clientWidth || root.getBoundingClientRect().width || 900;
    const regionH = root.clientHeight || root.getBoundingClientRect().height || 600;
    const popW = pop.offsetWidth || 244;
    const popH = pop.offsetHeight || 225;
    const startX = e.clientX;
    const startY = e.clientY;
    const baseLeft = pop.offsetLeft;
    const baseTop = pop.offsetTop;
    const clamp = (v: number, min: number, max: number) =>
      Math.max(min, Math.min(max, v));
    let latest = { left: baseLeft, top: baseTop };

    const view = viewWindow(pop);
    const onMove = (ev: MouseEvent) => {
      latest = {
        left: clamp(baseLeft + (ev.clientX - startX), 82, Math.max(82, regionW - 16 - popW)),
        top: clamp(baseTop + (ev.clientY - startY), 66, Math.max(66, regionH - 16 - popH)),
      };
      pop.style.left = `${Math.round(latest.left)}px`;
      pop.style.top = `${Math.round(latest.top)}px`;
      pop.dataset.side = "free";
    };
    const onUp = () => {
      view.removeEventListener("mousemove", onMove);
      view.removeEventListener("mouseup", onUp);
      view.removeEventListener("blur", onUp);
      setDragPos(latest);
    };
    view.addEventListener("mousemove", onMove);
    view.addEventListener("mouseup", onUp);
    view.addEventListener("blur", onUp);
  };

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const input = e.currentTarget;
    const file = input.files?.[0];
    input.value = "";
    if (!file || busy) return;
    if (file.size > 8 * 1024 * 1024) {
      w.fail(uiText("封面图片不能超过 8 MiB"), true);
      return;
    }
    if (!w.uploadAttachment) {
      w.fail(uiText("当前宿主不支持直接上传封面"), true);
      return;
    }
    setUploading(true);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      await imageBlob(bytes);
      const { id } = await w.uploadAttachment(bytes, file.name);
      await w.updateBoard(board.id, {
        coverAttachmentId: id,
        coverPreset: null,
        coverStyle,
      });
    } catch (err) {
      w.fail(err, true);
    } finally {
      setUploading(false);
    }
  };

  const content = (
    <div
      ref={popRef}
      className="yj-sb-appearance-pop yj-glass-menu nodrag nopan nowheel"
      data-yj-popover="subboard-appearance"
      role="dialog"
      aria-label={uiText("外观 · {}", board.title)}
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <div
        className="yj-sb-app-head"
        title={uiText("按住此处可拖动面板")}
        onMouseDown={handleHeaderDrag}
      >
        <div className="yj-sb-app-title">
          <GripVertical size={12} className="yj-sb-app-grip" />
          <span>{uiText("外观 ·")} {board.title}</span>
        </div>
        <button
          type="button"
          className="yj-sb-app-close"
          aria-label={uiText("关闭")}
          title={uiText("关闭")}
          onClick={onClose}
        >
          <X size={13} />
        </button>
      </div>

      <div className="yj-sb-app-tabs">
        <button
          type="button"
          className={`yj-sb-app-tab ${activeTab === "icon" ? "active" : ""}`}
          onClick={() => setManualTab("icon")}
        >
          {uiText("图标配色")}
        </button>
        <button
          type="button"
          className={`yj-sb-app-tab ${activeTab === "cover" ? "active" : ""}`}
          onClick={() => setManualTab("cover")}
        >
          <span>{uiText("封面背景")}</span>
          {hasCover && <span className="yj-sb-tab-dot" />}
        </button>
      </div>

      {activeTab === "icon" ? (
        <>
          <div>
            <div className="yj-sb-app-label">{uiText("极简图标")}</div>
            <div className="yj-sb-icon-grid">
              {SUBBOARD_ICONS.map((iconId) => {
                const Ic = SUBBOARD_ICON_COMPONENTS[iconId];
                return (
                  <button
                    key={iconId}
                    type="button"
                    disabled={busy}
                    className={`yj-sb-pick-icon ${activeIcon === iconId ? "active" : ""}`}
                    title={SUBBOARD_ICON_LABELS[iconId]}
                    onClick={() => void w.updateBoard(board.id, { icon: iconId })}
                  >
                    <Ic size={14} strokeWidth={2} />
                  </button>
                );
              })}
            </div>
          </div>
          <div>
            <div className="yj-sb-app-label">{uiText("柔和主题色")}</div>
            <div className="yj-sb-accent-row">
              {SUBBOARD_ACCENTS.map((acId) => (
                <button
                  key={acId}
                  type="button"
                  disabled={busy}
                  className={`yj-sb-pick-dot ${activeAccent === acId ? "active" : ""}`}
                  style={{ background: ACCENT_META[acId].color }}
                  title={ACCENT_META[acId].label}
                  onClick={() => void w.updateBoard(board.id, { accent: acId })}
                />
              ))}
            </div>
          </div>
          {hasCover && (
            <div className="yj-sb-app-hint">
              {uiText("当前为封面态，图标会显示在封面角标中")}
            </div>
          )}
        </>
      ) : (
        <>
          <div>
            <div className="yj-sb-app-label">{uiText("内置封面")}</div>
            <div className="yj-sb-cover-grid">
              {SUBBOARD_COVER_PRESETS.map((presetId: SubBoardCoverPresetId) => (
                <button
                  key={presetId}
                  type="button"
                  disabled={busy}
                  className={`yj-sb-pick-cover ${!board.coverAttachmentId && board.coverPreset === presetId ? "active" : ""}`}
                  title={SUBBOARD_PRESET_LABELS[presetId]}
                  onClick={() =>
                    void w.updateBoard(board.id, {
                      coverPreset: presetId,
                      coverAttachmentId: null,
                      coverStyle,
                    })
                  }
                >
                  <img src={SUBBOARD_PRESET_URLS[presetId]} alt="" />
                </button>
              ))}
            </div>
            <div className="yj-sb-cover-actions">
              <button
                type="button"
                className="yj-btn-sm"
                style={{ flex: 1 }}
                disabled={busy}
                onClick={() => fileInputRef.current?.click()}
              >
                {uploading ? uiText("上传中…") : uiText("上传本地封面…")}
              </button>
              {hasCover && (
                <button
                  type="button"
                  className="yj-btn-sm"
                  disabled={busy}
                  onClick={() => {
                    setManualTab("icon");
                    void w.updateBoard(board.id, {
                      coverAttachmentId: null,
                      coverPreset: null,
                    });
                  }}
                >
                  {uiText("恢复图标态")}
                </button>
              )}
            </div>
            <input
              ref={fileInputRef}
              type="file"
              accept={IMAGE_FILE_ACCEPT}
              style={{ display: "none" }}
              onChange={(e) => void handleFileChange(e)}
            />
          </div>
          {hasCover ? (
            <div>
              <div className="yj-sb-app-label">{uiText("封面排版")}</div>
              <div className="yj-sb-seg-row">
                <button
                  type="button"
                  disabled={busy}
                  className={`yj-sb-seg-btn ${coverStyle !== "framed" ? "active" : ""}`}
                  onClick={() =>
                    void w.updateBoard(board.id, { coverStyle: "full" })
                  }
                >
                  {uiText("全幅沉浸")}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  className={`yj-sb-seg-btn ${coverStyle === "framed" ? "active" : ""}`}
                  onClick={() =>
                    void w.updateBoard(board.id, { coverStyle: "framed" })
                  }
                >
                  {uiText("内嵌画框")}
                </button>
              </div>
            </div>
          ) : (
            <div className="yj-sb-app-hint">
              {uiText("点击上方预设或上传图片即可切换为封面态")}
            </div>
          )}
        </>
      )}
    </div>
  );

  return createPortal(content, hostPortalRoot(anchorEl));
}
