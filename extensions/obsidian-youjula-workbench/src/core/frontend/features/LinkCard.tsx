import { viewFrame, viewTimeout, viewWindow } from "../application/viewWindow";
// yj-patch: uiLanguage:LinkCard
import { describeLinkReason, uiText } from "../../../shared/index.ts";
// yj-patch: LinkCard:sharedPreviewCache
// yj-patch: LinkCard:foldObsidianL1Toolbar
import {
  acquirePreviewObjectUrl,
  hostOpenSourceNote,
  releasePreviewObjectUrl,
} from "../../../shared/index.ts";
import { useEffect, useRef, useState } from "react";
import {
  BookOpen,
  Check,
  Copy,
  FileText,
  Info,
  Link,
  ExternalLink,
  Pencil,
  ImagePlus,
  RefreshCw,
  ChevronsUpDown,
} from "lucide-react";
import {
  boundedLinkHeight,
  registerLinkHeight,
  registerLinkHeightSync,
  waitForLinkCardHeight,
} from "../application/linkCardLayout";
import { applyColumnReflow } from "../../shared/domain/frames";
import type { ComponentType, ReactNode } from "react";
import type { Card } from "../../shared/domain/model";
import { singleLink } from "../../shared/domain/links";
// yj-patch: LinkCard:selectorDecouple
import { shallowEqual, useWorkspaceHandle, useWorkspaceSelector } from "../application/context";
import {
  refreshLink,
  linkStage,
  correctLink,
  watchLink,
  cancelLinkAutoSize,
  hasWatchableLinkWork,
  isLinkRefreshing,
} from "../application/linkImport";
import { imageBlob } from "../application/attachmentReader";
import { IMAGE_FILE_ACCEPT } from "../../shared/domain/files";
const LINK_DEGRADED_RE = /失败|受限|超时|安全验证|未保存|截断|登录|未提供/;
function isLinkDegraded(link: Card["link"]): boolean {
  return Boolean(
    link &&
      (link.status === "unavailable" ||
        link.quality === "partial" ||
        LINK_DEGRADED_RE.test(link.reason ?? "")),
  );
}
function linkStatusSummary(
  card: Card,
  refreshing = false,
): {
  label: string;
  tone: "ok" | "warn" | "err";
} {
  if (refreshing) return { label: uiText("正在获取预览…"), tone: "warn" };
  const link = card.link;
  if (!link) return { label: uiText("无链接元数据"), tone: "warn" };
  if (isLinkDegraded(link)) {
    return {
      label: link.status === "ready" ? uiText("部分预览 · 文字已存") : uiText("预览受限 · 原址保留"),
      tone: link.status === "ready" ? "warn" : "err",
    };
  }
  if (link.status === "pending") {
    return { label: uiText("预览等待完成"), tone: "warn" };
  }
  return { label: uiText("工作台预览 · 已确认"), tone: "ok" };
}
function safeHostname(url: string | null | undefined): string {
  if (!url) return uiText("未知来源");
  try {
    return new URL(url).hostname || uiText("未知来源");
  } catch {
    return uiText("未知来源");
  }
}
// yj-patch: LinkCard:sharedResizeObserverAndPerf
const descriptionCallbacks = new WeakMap<Element, () => void>();
const descriptionObservers = new WeakMap<Window, ResizeObserver>();
function observeDescriptionResize(el: Element, cb: () => void): () => void {
  descriptionCallbacks.set(el, cb);
  const view = viewWindow(el);
  let observer = descriptionObservers.get(view);
  if (!observer && view.ResizeObserver) {
    observer = new view.ResizeObserver((entries) => {
      for (const entry of entries) {
        descriptionCallbacks.get(entry.target)?.();
      }
    });
    descriptionObservers.set(view, observer);
  }
  observer?.observe(el);
  return () => {
    if (descriptionCallbacks.get(el) === cb) {
      descriptionCallbacks.delete(el);
      observer?.unobserve(el);
    }
  };
}

export type ToolsHostProps = {
  children: ReactNode;
  visible: boolean;
  cardId?: string;
  onCloseIntent?: () => Promise<boolean>;
};
function GalleryImage({ id, token }: { id: string; token: string }) {
  const [url, setUrl] = useState("");
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setUrl("");
    setFailed(false);
    if (!id || !token) return;
    const previewUrl = `/api/attachments/${id}/preview`;
    let alive = true;
    let acquired = false;
    void (async () => {
      const objectUrl = await acquirePreviewObjectUrl(previewUrl, token);
      if (!alive) {
        if (objectUrl) releasePreviewObjectUrl(previewUrl);
        return;
      }
      if (objectUrl) {
        acquired = true;
        setUrl(objectUrl);
      } else {
        setFailed(true);
      }
    })();
    return () => {
      alive = false;
      if (acquired) releasePreviewObjectUrl(previewUrl);
    };
  }, [id, token]);
  return failed ? (
    <small>{uiText("本地预览图不可用")}</small>
  ) : url ? (
    <img
      src={url}
      alt={uiText("链接预览图")}
      draggable={false}
      decoding="async"
      onError={() => setFailed(true)}
    />
  ) : (
    <small data-image-pending>{uiText("读取本地图…")}</small>
  );
}
function InlineToolsHost({ children, onCloseIntent }: ToolsHostProps) {
  return (
    <details className="link-tools nodrag nopan nowheel"
      onToggle={(event) => {
        if (!event.currentTarget.open) void onCloseIntent?.();
      }}>
      <summary>{uiText("链接操作")}</summary>
      {children}
    </details>
  );
}
export function LinkCard({
  card,
  ToolsHost = InlineToolsHost,
}: {
  card: Card;
  ToolsHost?: ComponentType<ToolsHostProps>;
}) {
  const w = useWorkspaceHandle();
  const isInlineHost = ToolsHost === InlineToolsHost;
  const latest = useRef(card);
  latest.current = card;
  const [loading, setLoading] = useState(false);
  const [fitting, setFitting] = useState(false);
  const [editing, setEditing] = useState(false);
  const [descEditing, setDescEditing] = useState(false);
  const [descValue, setDescValue] = useState("");
  const [descError, setDescError] = useState("");
  const [savingDesc, setSavingDesc] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [colFitTick, setColFitTick] = useState(0);
  // yj-patch: LinkCard:liveRefreshingState
  // yj-patch: LinkCard:peekTitleDraft
  const {
    watchActive, stage, refreshingState, selected, token, inColumn,
    writable, busy, titleValue, titleDirty, titlePending, titleError,
  } = useWorkspaceSelector((ws) => {
    const sel = ws.selected.length === 1 && ws.selected.includes(card.id);
    const activeUi = isInlineHost || sel || editing || descEditing;
    const td = editing ? ws.peekTitleDraft(card) : null;
    return {
      watchActive: hasWatchableLinkWork(ws, card), stage: linkStage(ws, card),
      refreshingState: isLinkRefreshing(ws, card.sourceId), selected: sel, token: ws.token,
      inColumn: Boolean(card.frameId && ws.state.placements.some((p) => p.id === card.frameId && p.boardId === card.boardId && p.frame?.layout === "column")),
      writable: activeUi ? ws.writable : true, busy: activeUi ? ws.busy : false,
      titleValue: td?.value ?? "", titleDirty: td?.dirty ?? false,
      titlePending: td?.pending ?? false, titleError: td?.error ?? "",
    };
  }, shallowEqual);
  useEffect(() => { if (watchActive) return watchLink(w, () => latest.current); }, [w, card.id, watchActive]);
  const display = stage ?? card.link;
  const refreshing = loading || refreshingState;
  const saveTitle = async () => {
    const saved = await w.saveTitle(card);
    if (saved) setEditing(false);
    return saved;
  };
  const saveDescription = async () => {
    if (!card.link || savingDesc || !writable || busy || !!card.versionId) {
      return;
    }
    setSavingDesc(true);
    setDescError("");
    try {
      const nextLink = {
        ...card.link,
        description: descValue.trim().slice(0, 2000),
      };
      const result = await w.run(
        {
          type: "source.update",
          id: card.sourceId,
          linkTarget: { boardId: card.boardId, placementId: card.id },
          title: card.link.displayTitle || card.title,
          text: card.text,
          link: nextLink,
        },
        { [`source:${card.sourceId}`]: card.sourceRevision },
        false,
      );
      if (result?.status === "committed") {
        setDescEditing(false);
      } else {
        setDescError(result?.error || w.error || uiText("简介保存失败，草稿已保留"));
      }
    } catch (err) {
      setDescError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingDesc(false);
    }
  };
  useEffect(() => {
    if (!selected && editing) void saveTitle();
  }, [selected]);
  useEffect(() => {
    if (!selected) {
      setDetailsOpen(false);
      setCopiedUrl(false);
    }
  }, [selected, card.id]);
  useEffect(() => {
    if (editing) {
      setDescEditing(false);
      setDetailsOpen(false);
    }
  }, [editing]);
  useEffect(() => {
    if (!copiedUrl) return;
    return viewTimeout(content.current, () => setCopiedUrl(false), 1600);
  }, [copiedUrl]);
  const [manualError, setManualError] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const natural = useRef<HTMLDivElement>(null);
  const footer = useRef<HTMLDivElement>(null);
  const description = useRef<HTMLParagraphElement>(null);
  const [expandedDescription, setExpandedDescription] = useState(false);
  const [descriptionOverflows, setDescriptionOverflows] = useState(false);
  const readHeightSync = (): number | undefined => {
    const element = content.current;
    if (
      !natural.current ||
      !footer.current ||
      !element?.isConnected ||
      element.querySelector("[data-image-pending]") ||
      Array.from(element.querySelectorAll("img")).some((img) => !img.complete) ||
      element.dataset.linkPending
    )
      return undefined;
    // yj-patch: LinkCard:readHeightMargin
    return boundedLinkHeight(
      Math.ceil(natural.current.scrollHeight + footer.current.offsetHeight + 8),
    );
  };
  // yj-patch: LinkCard:eventDrivenReadHeight
  // Bounded, event-driven settling (0 ms when images are already complete); never a
  // resize-to-measure loop. Detached / version-mismatched / geometry-active cards yield undefined.
  const readHeight = (version?: string) =>
    waitForLinkCardHeight(content.current, () => Boolean(content.current) &&
      !content.current!.querySelector("[data-image-pending]") &&
      Array.from(content.current!.querySelectorAll("img")).every((img) => img.complete), readHeightSync, version);
  useEffect(() => {
    if (ToolsHost !== InlineToolsHost) {
      const stopAsync = registerLinkHeight(w, card.id, readHeight);
      const stopSync = registerLinkHeightSync(w, card.id, readHeightSync);
      return () => {
        stopAsync();
        stopSync();
      };
    }
  }, [w, card.id, ToolsHost]);
  useEffect(() => {
    const p = description.current;
    if (!p || expandedDescription) return;
    const measure = () => {
      setDescriptionOverflows(p.scrollHeight > p.clientHeight + 1);
    };
    measure();
    return observeDescriptionResize(p, measure);
  }, [display?.description, expandedDescription]);
  const [cover, setCover] = useState<{
    key: string;
    url?: string;
    error?: string;
  }>({ key: "" });
  const coverId = card.link?.manualCoverId || card.link?.coverId;
  const key = coverId || "";
  useEffect(() => {
    const id = coverId;
    if (!id || !/^[a-f0-9]{64}$/.test(id) || !token) return;
    const previewUrl = `/api/link-covers/${id}/preview`;
    let alive = true;
    let acquired = false;
    void (async () => {
      const blobUrl = await acquirePreviewObjectUrl(previewUrl, token);
      if (!alive) {
        if (blobUrl) releasePreviewObjectUrl(previewUrl);
        return;
      }
      if (blobUrl) {
        acquired = true;
        setCover({ key, url: blobUrl });
      } else {
        setCover({ key, error: uiText("封面不可用，可重试预览") });
      }
    })();
    return () => {
      alive = false;
      if (acquired) releasePreviewObjectUrl(previewUrl);
    };
  }, [key, coverId, token]);
  const originalUrl = card.link && singleLink(card.link.originalUrl);
  const current = cover.key === key ? cover : undefined;
  const lastColFitKeyRef = useRef("");
  const colFitKey = inColumn
    ? `${card.frameId}|${card.w}|${card.resolvedVersionId}|${current?.url ? 1 : 0}|${expandedDescription ? 1 : 0}`
    : "";
  useEffect(() => {
    if (!colFitKey || isInlineHost || card.versionId || lastColFitKeyRef.current === colFitKey) {
      if (!colFitKey) lastColFitKeyRef.current = "";
      return;
    }
    if (!w.writable || !w.gestureWritable || w.busy) {
      return w.subscribe(() => {
        if (w.writable && w.gestureWritable && !w.busy) setColFitTick((n) => n + 1);
      });
    }
    let cancelled = false;
    const cancelFit = viewFrame(content.current, () => {
      void (async () => {
        if (cancelled || !content.current?.isConnected) return;
        if (content.current.closest(".canvas")?.getAttribute("data-link-geometry-active") === "true") return;
        const h = readHeightSync() ?? (await readHeight(card.resolvedVersionId));
        if (cancelled || h === undefined || content.current?.closest(".canvas")?.getAttribute("data-link-geometry-active") === "true") return;
        if (!w.writable || !w.gestureWritable || w.busy) {
          setColFitTick((n) => n + 1);
          return;
        }
        lastColFitKeyRef.current = colFitKey;
        const cur = latest.current;
        if (Math.abs(h - cur.h) < 4) return;
        const p = w.gesturePlacements.find((pl) => pl.id === cur.id);
        if (!p) return;
        const boardPlacements = w.gesturePlacements.filter((pl) => pl.boardId === w.active);
        void w.layoutGesture(applyColumnReflow(boardPlacements, [{ ...p, h }]));
      })();
    });
    return () => { cancelled = true; cancelFit(); };
  }, [colFitKey, isInlineHost, card.versionId, card.resolvedVersionId, w, colFitTick]);
  const detail =
    manualError ||
    current?.error ||
    describeLinkReason(card.link?.reason) ||
    uiText("仅网站元数据 · 未提取正文");
  const failed =
    !refreshing &&
    (!!manualError || !!current?.error || isLinkDegraded(card.link));
  const stopped =
    card.link?.resume?.stopped &&
    !(card.link.resume.textComplete && card.link.resume.coverComplete);
  const coverPending =
    card.link?.resume?.textComplete &&
    !card.link.resume.stopped &&
    !card.link.resume.coverComplete;
  const status = stage
    ? uiText("预览处理中 · 尚未保存")
    : refreshing
      ? uiText("正在获取预览…")
      : stopped
        ? card.link?.status === "ready"
          ? uiText("自动等待已停止 · 文字已保存")
          : uiText("自动等待已停止 · 原链接保留")
        : coverPending
          ? uiText("文字已保存 · 封面等待中")
          : failed
            ? card.link?.status === "ready"
              ? /保留上次|保留旧/.test(card.link?.reason || "")
                ? uiText("更新失败 · 保留旧预览")
                : uiText("封面未取得 · 文字已保存")
              : uiText("预览受限或失败 · 原链接保留")
            : card.link?.status === "pending"
              ? uiText("预览待完成")
              : uiText("工作台预览 · 已确认保存");
  const domain = originalUrl ? new URL(originalUrl).hostname : uiText("链接身份不可用");
  return (
    <>
      <div ref={content} className="link-content nopan"
        data-link-version={card.resolvedVersionId}
        data-link-pending={stage || refreshing ? "true" : undefined}>
        <div className="link-scroll">
          <div ref={natural} className="link-natural">
            <div
              className={
                (card.link?.imageIds?.length ?? 0) > 1 &&
                !card.link?.manualCoverId
                  ? "link-gallery"
                  : "link-gallery single"
              }
            >
              {current?.url && !current.error && (
                <img
                  src={current.url}
                  alt={uiText("链接封面")}
                  draggable={false}
                  decoding="async"
                  onError={() => setCover({ key, error: uiText("封面显示失败") })}
                />
              )}
              {coverId && !current && (
                <small data-image-pending>{uiText("读取封面…")}</small>
              )}
              {current?.error && (
                <small className="link-image-error">{current.error}</small>
              )}
              {!card.link?.manualCoverId &&
                card.link?.imageIds
                  ?.filter((id) => id !== coverId)
                  .slice(0, coverId ? 3 : 4)
                  .map((id) => (
                    <GalleryImage key={id} id={id} token={token} />
                  ))}
            </div>
            <div className="link-copy">
              <div className="link-source">
                <Link size={14} />
                <span>{display?.siteName || domain}</span>
              </div>
              {display?.author && (
                <small className="link-author">{display.author}</small>
              )}
              <strong>
                {card.link?.displayTitle ||
                  (card.title !== card.link?.title
                    ? card.title
                    : (stage?.title ?? card.title))}
              </strong>
              {display?.description && (
                <div className="link-description">
                  <p
                    ref={description}
                    className={expandedDescription ? "expanded" : ""}
                  >
                    {display.description}
                  </p>
                  {(descriptionOverflows || expandedDescription) && (
                    <button
                      type="button"
                      className="link-description-toggle nodrag nopan"
                      aria-expanded={expandedDescription}
                      onClick={() =>
                        setExpandedDescription(!expandedDescription)
                      }
                    >
                      {expandedDescription ? uiText("收起简介") : uiText("展开完整简介")}
                    </button>
                  )}
                </div>
              )}
              {(failed ||
                stage ||
                refreshing ||
                stopped ||
                coverPending ||
                card.link?.status === "pending") && (
                <small
                  role="status"
                  className={failed ? "link-status failed" : "link-status"}
                >
                  {status}
                  {failed ? ` · ${detail}` : ""}
                </small>
              )}
            </div>
          </div>
        </div>
        <div ref={footer} className="link-footer">
          {originalUrl && (
            <a
              className="nodrag nopan"
              href={originalUrl}
              target="_blank"
              rel="noopener noreferrer"
              referrerPolicy="no-referrer"
            >
              <ExternalLink size={13} />
              {uiText("查看原文")}
            </a>
          )}
        </div>
      </div>
      {(() => {
        const originalHostLabel = safeHostname(originalUrl);
        const statusInfo = linkStatusSummary(card, refreshing);
        const showDetailsCard = detailsOpen && !editing && !descEditing;
        const hasActiveDrawer = Boolean(
          manualError || editing || descEditing || showDetailsCard,
        );
        const isToolbarVisible =
          selected || (editing && titleDirty) || descEditing;

        const copyOriginalUrl = async () => {
          if (!originalUrl) return;
          try {
            await navigator.clipboard?.writeText(originalUrl);
            setCopiedUrl(true);
          } catch {
            setCopiedUrl(false);
          }
        };

        const handleFitHeight = () => {
          cancelLinkAutoSize(w, card.id);
          const epoch = w.gestureEpoch;
          const revision = w.state.boards.find(
            (board) => board.id === card.boardId,
          )?.revision;
          setFitting(true);
          void readHeight()
            .then((height) => {
              if (
                !height ||
                w.active !== card.boardId ||
                w.gestureEpoch !== epoch ||
                w.busy ||
                !w.writable ||
                w.state.sources.find((source) => source.id === card.sourceId)
                  ?.revision !== card.sourceRevision ||
                w.state.boards.find((board) => board.id === card.boardId)
                  ?.revision !== revision
              )
                return;
              const placement = w.state.placements.find(
                (p) => p.id === card.id,
              );
              if (placement && placement.h !== height) {
                const boardPlacements = w.state.placements.filter(
                  (p) => p.boardId === card.boardId,
                );
                return w.patch(
                  applyColumnReflow(boardPlacements, [
                    { ...placement, h: height },
                  ]),
                );
              }
            })
            .catch((error) => setManualError(String(error)))
            .finally(() => setFitting(false));
        };

        const fileInputEl = (
          <input
            ref={fileInput}
            type="file"
            accept={IMAGE_FILE_ACCEPT}
            hidden
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (!file) return;
              setLoading(true);
              setManualError("");
              void (async () => {
                try {
                  if (file.size > 2 * 1024 * 1024)
                    throw Error(uiText("封面最多 2 MiB"));
                  const bytes = new Uint8Array(await file.arrayBuffer());
                  await imageBlob(bytes);
                  const uploaded = await w.uploadAttachment(
                    bytes,
                    file.name.slice(0, 200),
                  );
                  const result = await correctLink(w, card, {
                    manualCoverId: uploaded.id,
                  });
                  if (result?.status !== "committed")
                    throw Error(
                      uiText("封面已上传但尚未关联；原图保留，请处理保存状态后重试"),
                    );
                } catch (error) {
                  setManualError(String(error));
                } finally {
                  setLoading(false);
                }
              })();
            }}
          />
        );

        const titleFormEl = editing && (
          <form
            className="nodrag nopan"
            onSubmit={(event) => {
              event.preventDefault();
              void saveTitle();
            }}
            onBlur={(event) => {
              const next = event.relatedTarget;
              if (next && event.currentTarget.contains(next)) return;
              void saveTitle();
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                void saveTitle();
              }
            }}
          >
            <input
              aria-label={uiText("链接显示标题")}
              autoFocus
              value={titleValue}
              maxLength={200}
              readOnly={!writable || !!card.versionId}
              onChange={(event) => w.editTitle(card, event.target.value)}
            />
            <button disabled={refreshing || busy}>{uiText("保存标题")}</button>
            <button
              type="button"
              disabled={titlePending}
              onClick={() => {
                if (w.cancelTitle(card)) setEditing(false);
              }}
            >
              {uiText("取消")}
            </button>
            <small>{uiText("留空恢复网站标题；不修改原网址")}</small>
            {titleDirty && (
              <small role="status">
                {titleError || uiText("标题未保存 · 草稿仅在本窗口，请勿关闭")}
              </small>
            )}
          </form>
        );

        if (isInlineHost) {
          return (
            <ToolsHost
              cardId={card.id}
              visible={selected || (editing && titleDirty)}
              onCloseIntent={saveTitle}
            >
              <div className="link-actions nodrag nopan">
                <button
                  disabled={refreshing || busy || !writable || !!card.versionId}
                  onClick={() => {
                    if (editing) void saveTitle();
                    else setEditing(true);
                    setManualError("");
                  }}
                >
                  <Pencil size={14} /> {uiText("修改标题")}
                </button>
                <button
                  disabled={refreshing || busy || !writable || !!card.versionId}
                  onClick={() => fileInput.current?.click()}
                >
                  <ImagePlus size={14} /> {uiText("本地封面")}
                </button>
                {fileInputEl}
                <button
                  disabled={refreshing || busy || !writable || !!card.versionId}
                  onClick={() => {
                    setLoading(true);
                    void refreshLink(w, card, true, "manual")
                      .catch((error) => setManualError(String(error)))
                      .finally(() => setLoading(false));
                  }}
                >
                  <RefreshCw size={14} /> {uiText("刷新预览")}
                </button>
              </div>
              {manualError && (
                <p className="link-tool-error" role="alert">
                  {manualError}
                </p>
              )}
              {titleFormEl}
              <details className="link-details">
                <summary>{uiText("预览详情与原网址")}</summary>
                <p>
                  {status} ·{" "}
                  {
                    {
                      complete: uiText("预览提取完整"),
                      partial: uiText("部分预览"),
                      blocked: uiText("访问受限"),
                      unknown: uiText("完整性未确认"),
                    }[display?.quality ?? "unknown"]
                  }
                  {card.link?.displayTitle || card.link?.manualCoverId
                    ? uiText(" · 手动修正")
                    : ""}
                </p>
                <p>{detail}</p>
                <small>
                  {display?.previewSource ?? uiText("旧版预览（质量未知）")}
                  {display?.targetId ? uiText(" · 作品 {}", display.targetId) : ""}
                  {display?.extractedImageCount !== undefined
                    ? uiText(" · 提取{}图 / 展示最多4图", display.extractedImageCount)
                    : ""}
                </small>
                <small>{uiText("原网址（只读）")}</small>
                <p>{originalUrl || uiText("链接身份不可用")}</p>
              </details>
            </ToolsHost>
          );
        }

        return (
          <ToolsHost
            cardId={card.id}
            visible={isToolbarVisible}
            onCloseIntent={saveTitle}
          >
            {isToolbarVisible ? (
              <div
                className="yj-l1-wrap nodrag nopan"
                data-drawer-open={hasActiveDrawer ? "true" : "false"}
              >
                {hasActiveDrawer && (
                  <div
                    className="yj-l1-drawer yj-glass nodrag nopan"
                    role="region"
                    aria-label={uiText("链接卡编辑与详情")}
                  >
                    {manualError && (
                      <p className="link-tool-error" role="alert">
                        {manualError}
                      </p>
                    )}
                    {titleFormEl}
                    {descEditing && (
                      <form
                        className="nodrag nopan yj-l1-desc-form"
                        onSubmit={(event) => {
                          event.preventDefault();
                          void saveDescription();
                        }}
                        onKeyDown={(event) => {
                          if (event.nativeEvent.isComposing) return;
                          if (event.key === "Escape") {
                            event.preventDefault();
                            event.stopPropagation();
                            setDescEditing(false);
                          }
                        }}
                      >
                        <textarea
                          className="link-description-input"
                          aria-label={uiText("链接简介内容")}
                          autoFocus
                          maxLength={2000}
                          value={descValue}
                          readOnly={!writable || !!card.versionId}
                          onChange={(event) => setDescValue(event.target.value)}
                        />
                        <div className="yj-l1-form-actions">
                          <button type="submit" disabled={savingDesc || busy}>
                            {uiText("保存简介")}
                          </button>
                          <button
                            type="button"
                            disabled={savingDesc}
                            onClick={() => setDescEditing(false)}
                          >
                            {uiText("取消")}
                          </button>
                        </div>
                        {descError && <small role="status">{descError}</small>}
                      </form>
                    )}
                    {showDetailsCard && (
                      <div className="yj-l1-details-card">
                        <div className="yj-l1-details-head">
                          <span
                            className={`yj-l1-status yj-l1-status--${statusInfo.tone}`}
                          >
                            {statusInfo.label}
                          </span>
                          <span className="yj-l1-source">
                            {card.link?.previewSource ||
                              card.link?.siteName ||
                              originalHostLabel}
                          </span>
                        </div>
                        <div className="yj-l1-url-row">
                          <code className="yj-l1-url" title={originalUrl || ""}>
                            {originalUrl || uiText("原网址不可用")}
                          </code>
                          <button
                            type="button"
                            className="yj-l1-copy-btn"
                            disabled={!originalUrl}
                            onClick={() => {
                              void copyOriginalUrl();
                            }}
                          >
                            {copiedUrl ? <Check size={12} /> : <Copy size={12} />}
                            <span>{copiedUrl ? uiText("已复制") : uiText("复制网址")}</span>
                          </button>
                        </div>
                        {(card.link?.reason ||
                          typeof card.link?.extractedImageCount === "number") && (
                          <p className="yj-l1-meta">
                            {[
                              describeLinkReason(card.link?.reason),
                              typeof card.link?.extractedImageCount === "number"
                                ? uiText("提取图片 {} 张", card.link.extractedImageCount)
                                : "",
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                )}
                <div className="yj-l1-bar yj-glass nodrag nopan">
                  <button
                    type="button"
                    aria-label={uiText("修改标题")}
                    title={uiText("修改标题")}
                    disabled={refreshing || busy || !writable || !!card.versionId}
                    onClick={() => {
                      if (editing) void saveTitle();
                      else setEditing(true);
                      setManualError("");
                    }}
                  >
                    <Pencil size={14} />
                    <span className="yj-l1-label">{uiText("标题")}</span>
                  </button>
                  <button
                    type="button"
                    className="yj-l1-btn-desc"
                    aria-label={uiText("修改简介")}
                    title={uiText("修改简介")}
                    data-active={descEditing ? "true" : "false"}
                    disabled={
                      savingDesc || busy || !writable || !!card.versionId || !card.link
                    }
                    onClick={() => {
                      if (!descEditing) {
                        setDetailsOpen(false);
                        setDescValue(card.link?.description ?? "");
                        setDescError("");
                        setDescEditing(true);
                      } else {
                        setDescEditing(false);
                      }
                    }}
                  >
                    <FileText size={13} />
                    <span className="yj-l1-label">{uiText("简介")}</span>
                  </button>
                  <button
                    type="button"
                    aria-label={uiText("本地封面")}
                    title={uiText("本地封面")}
                    disabled={refreshing || busy || !writable || !!card.versionId}
                    onClick={() => fileInput.current?.click()}
                  >
                    <ImagePlus size={14} />
                    <span className="yj-l1-label">{uiText("封面")}</span>
                  </button>
                  {fileInputEl}
                  <span className="yj-l1-sep yj-l1-sep-1" aria-hidden="true" />
                  <button
                    type="button"
                    aria-label={uiText("刷新预览")}
                    title={uiText("刷新预览")}
                    disabled={refreshing || busy || !writable || !!card.versionId}
                    onClick={() => {
                      setLoading(true);
                      void refreshLink(w, card, true, "manual")
                        .catch((error) => setManualError(String(error)))
                        .finally(() => setLoading(false));
                    }}
                  >
                    <RefreshCw size={14} />
                    <span className="yj-l1-label">{uiText("刷新")}</span>
                  </button>
                  <button
                    type="button"
                    className="link-fit nodrag nopan"
                    aria-label={uiText("适合内容高度")}
                    title={uiText("适合内容高度")}
                    disabled={refreshing || fitting || busy || !writable || !!card.versionId}
                    onClick={handleFitHeight}
                  >
                    <ChevronsUpDown size={14} />
                    <span className="yj-l1-label">{uiText("适高")}</span>
                  </button>
                  <span className="yj-l1-sep yj-l1-sep-2" aria-hidden="true" />
                  <button
                    type="button"
                    className="yj-l1-btn-note"
                    aria-label={uiText("打开笔记")}
                    title={uiText("打开笔记")}
                    onClick={(event) => {
                      void hostOpenSourceNote(card.sourceId, event.currentTarget);
                    }}
                  >
                    <BookOpen size={13} />
                    <span className="yj-l1-label">{uiText("笔记")}</span>
                  </button>
                  <button
                    type="button"
                    className="yj-l1-btn-detail"
                    aria-label={uiText("预览详情与原网址")}
                    aria-expanded={detailsOpen}
                    data-active={detailsOpen ? "true" : "false"}
                    title={uiText("预览详情与原网址")}
                    onClick={() => {
                      setDescEditing(false);
                      setDetailsOpen((prev) => !prev);
                    }}
                  >
                    <Info size={13} />
                    <span className="yj-l1-label">{uiText("详情")}</span>
                  </button>
                </div>
              </div>
            ) : null}
          </ToolsHost>
        );
      })()}
    </>
  );
}
