import { viewTimeout } from "../application/viewWindow";
// yj-patch: uiLanguage:ImageCard
import { uiText } from "../../../shared/index.ts";
import { useEffect, useRef, useState } from "react";
import { Check, Copy, Download, RotateCcw, ZoomIn, ZoomOut } from "lucide-react";
import type { Card } from "../../shared/domain/model";
// yj-patch: ImageCard:selectorDecouple
import { useWorkspaceHandle, useWorkspaceSelector } from "../application/context";
import {
  downloadAttachment,
  copyImageAttachmentToClipboard,
} from "../application/attachmentReader";
import {
  acquirePreviewObjectUrl,
  releasePreviewObjectUrl,
} from "../../../shared/index.ts";
import { mediaCardSignature, setMediaAspect } from "../application/mediaAspect";
import { useNodeExpansion } from "./NodeExpansion";
// yj-patch: ImageCard:expandedZoomPanCopy
// yj-patch: ImageCard:sharedPreviewCache
// yj-patch: ImageCard:editableTitle
export function ImageReader({
  card,
  expanded = false,
  onMediaDimensions,
}: {
  card: Card;
  expanded?: boolean;
  onMediaDimensions?: (width: number, height: number) => void;
}) {
  const w = useWorkspaceHandle();
  const token = useWorkspaceSelector((ws) => ws.token);
  const expand = useNodeExpansion();
  const [state, setState] = useState<{
    key: string;
    url?: string;
    error?: string;
  }>({ key: "" });
  const [retry, setRetry] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const [copied, setCopied] = useState(false);
  // yj-patch: ImageCard:directPanAndAsyncImg
  const stageRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  useEffect(() => {
    if (copied) return viewTimeout(stageRef.current, () => setCopied(false), 1600);
  }, [copied]);
  const panDragRef = useRef<{
    sx: number;
    sy: number;
    px: number;
    py: number;
    nx: number;
    ny: number;
  } | null>(null);
  const key = `${card.resolvedVersionId}:${card.attachmentId}:${retry}`;
  useEffect(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setCopied(false);
  }, [key, expanded]);
  useEffect(() => {
    if (!card.attachmentId) {
      setState({ key, error: uiText("图片缺少原件身份") });
      return;
    }
    if (!token) return;
    const previewUrl = `/api/attachments/${card.attachmentId}/preview`;
    let alive = true;
    let acquired = false;
    void (async () => {
      try {
        const url = await acquirePreviewObjectUrl(previewUrl, token, {
          bypassNegativeCache: retry > 0,
        });
        if (!alive) {
          if (url) releasePreviewObjectUrl(previewUrl);
          return;
        }
        if (!url) {
          setState({ key, error: uiText("图片读取失败，可点击重试或下载原件") });
          return;
        }
        acquired = true;
        setState({ key, url });
      } catch (e) {
        if (alive) {
          setState({ key, error: e instanceof Error ? e.message : String(e) });
        }
      }
    })();
    return () => {
      alive = false;
      if (acquired) releasePreviewObjectUrl(previewUrl);
    };
  }, [key, card.attachmentId, token, retry]);
  const current = state.key === key ? state : undefined;

  const getPanBounds = (currentZoom: number) => {
    const stageRect = stageRef.current?.getBoundingClientRect();
    const stageW = stageRect?.width || 640;
    const stageH = stageRect?.height || 480;
    const imgW = imgRef.current?.clientWidth || stageW * 0.85;
    const imgH = imgRef.current?.clientHeight || stageH * 0.85;
    const scaledW = imgW * currentZoom;
    const scaledH = imgH * currentZoom;
    return {
      maxX: Math.max(120, Math.round(Math.max(stageW * 0.5, (scaledW - stageW) / 2 + stageW * 0.35))),
      maxY: Math.max(100, Math.round(Math.max(stageH * 0.5, (scaledH - stageH) / 2 + stageH * 0.35))),
    };
  };

  const setBoundedZoom = (next: number) => {
    const clamped = Math.max(0.5, Math.min(3, Math.round(next * 100) / 100));
    setZoom(clamped);
    if (clamped <= 1) {
      setPan({ x: 0, y: 0 });
      if (panDragRef.current) {
        panDragRef.current.px = 0;
        panDragRef.current.py = 0;
        panDragRef.current.nx = 0;
        panDragRef.current.ny = 0;
      }
    } else {
      const { maxX, maxY } = getPanBounds(clamped);
      setPan((prev) => ({
        x: Math.max(-maxX, Math.min(maxX, prev.x)),
        y: Math.max(-maxY, Math.min(maxY, prev.y)),
      }));
    }
  };

  const commitDragPan = () => {
    const d = panDragRef.current;
    if (!d) return;
    panDragRef.current = null;
    setDragging(false);
    if (d.nx !== d.px || d.ny !== d.py) {
      setPan({ x: d.nx, y: d.ny });
    }
  };

  if (expanded) {
    return (
      <div className="image-reader expanded-image">
        <div
          ref={stageRef}
          className={`yj-img-stage ${dragging ? "is-dragging" : ""}`}
          onWheel={(e) => {
            e.preventDefault();
            setBoundedZoom(zoom + (e.deltaY < 0 ? 0.15 : -0.15));
          }}
          onDoubleClick={() => {
            if (zoom > 1.05) {
              setZoom(1);
              setPan({ x: 0, y: 0 });
            } else {
              setBoundedZoom(2);
            }
          }}
          onPointerDown={(e) => {
            if (e.button !== 0 || !current?.url) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            setDragging(true);
            panDragRef.current = {
              sx: e.clientX,
              sy: e.clientY,
              px: pan.x,
              py: pan.y,
              nx: pan.x,
              ny: pan.y,
            };
          }}
          onPointerMove={(e) => {
            const d = panDragRef.current;
            if (!d) return;
            const { maxX, maxY } = getPanBounds(zoom);
            const nx = Math.max(-maxX, Math.min(maxX, d.px + (e.clientX - d.sx)));
            const ny = Math.max(-maxY, Math.min(maxY, d.py + (e.clientY - d.sy)));
            d.nx = nx;
            d.ny = ny;
            if (imgRef.current) {
              imgRef.current.style.transform = `translate(${nx}px, ${ny}px) scale(${zoom})`;
            }
          }}
          onPointerUp={(e) => {
            if (panDragRef.current) {
              commitDragPan();
              if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                e.currentTarget.releasePointerCapture(e.pointerId);
              }
            }
          }}
          onPointerCancel={() => {
            commitDragPan();
          }}
        >
          {current?.url && !current.error ? (
            <img
              ref={imgRef}
              src={current.url}
              alt={card.title}
              draggable={false}
              decoding="async"
              style={{
                transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
              }}
              onError={() =>
                setState({ key, error: uiText("图片显示失败，请重试或下载原件") })
              }
            />
          ) : (
            <div className="image-message nopan nowheel" role="status">
              {current?.error || uiText("图片加载中…")}
              {current?.error && (
                <button
                  type="button"
                  className="nodrag nopan"
                  onClick={() => setRetry((n) => n + 1)}
                >
                  {uiText("重试读取")}
                </button>
              )}
            </div>
          )}
        </div>
        <div className="yj-img-toolbar nodrag nopan">
          <span className="yj-img-hint">{uiText("滚轮缩放 · 按住拖拽 · 双击切换 200%")}</span>
          <div className="yj-img-tools-right">
            <div className="yj-img-zoom-group">
              <button
                type="button"
                aria-label={uiText("缩小图片")}
                title={uiText("缩小")}
                onClick={() => setBoundedZoom(zoom - 0.25)}
              >
                <ZoomOut size={13} />
              </button>
              <span className="yj-img-pct">{Math.round(zoom * 100)}%</span>
              <button
                type="button"
                aria-label={uiText("放大图片")}
                title={uiText("放大")}
                onClick={() => setBoundedZoom(zoom + 0.25)}
              >
                <ZoomIn size={13} />
              </button>
              <button
                type="button"
                aria-label={uiText("重置图片视图")}
                title={uiText("适应窗口")}
                onClick={() => {
                  setZoom(1);
                  setPan({ x: 0, y: 0 });
                }}
              >
                <RotateCcw size={12} />
                <span>{uiText("适应")}</span>
              </button>
            </div>
            <button
              type="button"
              className="yj-img-action-btn primary"
              disabled={!card.attachmentId || !current?.url}
              onClick={() => {
                if (!card.attachmentId) return;
                void copyImageAttachmentToClipboard(w.token, card.attachmentId)
                  .then(() => setCopied(true))
                  .catch((e) => w.fail(e));
              }}
            >
              {copied ? <Check size={13} /> : <Copy size={13} />}
              <span>{copied ? uiText("已复制图片") : uiText("复制图片")}</span>
            </button>
            <button
              type="button"
              className="yj-img-action-btn"
              aria-label={uiText("下载原件")}
              disabled={!card.attachmentId}
              onClick={() => {
                if (card.attachmentId)
                  void downloadAttachment(
                    w.token,
                    card.attachmentId,
                    card.file?.name ?? card.title,
                  ).catch((e) => w.fail(e));
              }}
            >
              <Download size={13} />
              <span>{uiText("下载原件")}</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  const isFallback = !current?.url || Boolean(current.error);
  return (
    <div
      className={`image-reader ${isFallback ? "is-fallback" : ""}`}
      title={card.title ? uiText("{} · 双击展开查看大图", card.title) : uiText("双击展开查看大图")}
      onDoubleClick={(e) => {
        if ((e.target as HTMLElement | null)?.closest("button")) return;
        e.stopPropagation();
        expand(card.id, e.currentTarget);
      }}
    >
      {!isFallback && current?.url ? (
        <img
          src={current.url}
          alt={card.title}
          draggable={false}
          decoding="async"
          onLoad={(e) => {
            const img = e.currentTarget;
            if (img.naturalWidth > 0 && img.naturalHeight > 0) {
              onMediaDimensions?.(img.naturalWidth, img.naturalHeight);
            }
          }}
          onError={() =>
            setState({ key, error: uiText("图片显示失败，请重试或下载原件") })
          }
        />
      ) : (
        <div className="image-message nopan nowheel" role="status">
          <span>{current?.error || uiText("图片加载中…")}</span>
          {current?.error && (
            <div className="image-fallback-actions">
              <button
                type="button"
                className="nodrag nopan"
                onClick={() => setRetry((n) => n + 1)}
              >
                {uiText("重试读取")}
              </button>
              <button
                type="button"
                className="image-download nodrag nopan"
                aria-label={uiText("下载原件")}
                onClick={() => {
                  if (card.attachmentId)
                    void downloadAttachment(
                      w.token,
                      card.attachmentId,
                      card.file?.name ?? card.title,
                    ).catch((e) => w.fail(e));
                }}
              >
                {uiText("下载原件")}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
export function ImageCard({ card }: { card: Card }) {
  const sig = mediaCardSignature(card);
  return (
    <ImageReader
      card={card}
      onMediaDimensions={(w, h) => {
        if (!card.frameId) setMediaAspect(card.id, sig, w, h);
      }}
    />
  );
}
