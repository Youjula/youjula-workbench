// yj-patch: uiLanguage:MediaCard
import { uiText } from "../../../shared/index.ts";
// yj-patch: features/MediaCard.tsx:editableTitle
// yj-patch: features/MediaCard.tsx:movShimAndFormatBadge
import { useEffect, useRef, useState } from "react";
import { Play } from "lucide-react";
import type { Card } from "../../shared/domain/model";
// yj-patch: features/MediaCard.tsx:selectorDecouple
import { useWorkspaceHandle, useWorkspaceSelector } from "../application/context";
import { mediaCardSignature, setMediaAspect } from "../application/mediaAspect";
import {
  readAttachment,
  downloadAttachment,
} from "../application/attachmentReader";
import { readableFile } from "../../shared/domain/readableFiles";
import { useExpandedNode } from "../application/expandedNode";
import { mediaFormatLabel } from "./CardPreviewPrimitives";
import { EditableCardTitle } from "./EditableCardTitle";
import { useNodeExpansion } from "./NodeExpansion";

export { mediaFormatLabel };

// Session-only playback position; never an attachment identity or persistent state.
const positions = new Map<string, number>();
export function MediaReader({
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
  const openId = useExpandedNode();
  const media = useRef<HTMLMediaElement | null>(null);
  const liveUrl = useRef("");
  const [state, setState] = useState<{
    key: string;
    url?: string;
    error?: string;
  }>({ key: "" });
  const [retry, setRetry] = useState(0);
  const [playing, setPlaying] = useState(false);
  const key = `${card.id}:${card.resolvedVersionId}:${card.attachmentId}`;
  const suspended = !expanded && openId === card.id;
  useEffect(() => {
    setPlaying(false);
  }, [key, suspended]);
  useEffect(() => {
    if (suspended) return;
    const controller = new AbortController();
    let alive = true,
      url = "";
    void (async () => {
      try {
        if (!card.attachmentId) throw Error(uiText("媒体缺少原件身份"));
        const bytes = await readAttachment(
          token,
          card.attachmentId,
          controller.signal,
        );
        const file = readableFile(bytes, card.file?.name ?? card.title);
        if (!file || file.kind !== card.kind)
          throw Error(uiText("媒体类型与原件不匹配"));
        if (!alive) return;
        const playbackMime =
          file.mime === "video/quicktime" ? "video/mp4" : file.mime;
        url = URL.createObjectURL(
          new Blob([new Uint8Array(bytes)], { type: playbackMime }),
        );
        liveUrl.current = url;
        setState({ key, url });
      } catch (e) {
        if (alive)
          setState({ key, error: e instanceof Error ? e.message : String(e) });
      }
    })();
    return () => {
      alive = false;
      controller.abort();
      const player = media.current;
      if (player) {
        positions.set(key, player.currentTime || 0);
        if (positions.size > 100)
          positions.delete(positions.keys().next().value!);
        player.pause();
        player.removeAttribute("src");
        player.load();
      }
      liveUrl.current = "";
      if (url) URL.revokeObjectURL(url);
    };
  }, [
    key,
    card.attachmentId,
    card.file?.name,
    card.title,
    card.kind,
    token,
    retry,
    suspended,
  ]);
  const current = state.key === key ? state : undefined;
  const Player = card.kind === "audio" ? "audio" : "video";
  const isCanvasVideo = !expanded && card.kind === "video";
  const isFallback =
    suspended || !current?.url || current.url !== liveUrl.current || Boolean(current.error);
  const showDownload = expanded || isFallback || card.kind === "audio";
  return (
    <div
      className={`media-reader ${isCanvasVideo ? "" : "nopan"} ${expanded ? "expanded-media" : ""} ${isFallback ? "is-fallback" : ""}`}
      title={expanded ? undefined : card.title ? uiText("{} · 双击展开播放", card.title) : uiText("双击展开播放")}
      onDoubleClick={(e) => {
        if (expanded) return;
        const target = e.target as HTMLElement | null;
        if (target?.closest("audio, video, button")) return;
        e.stopPropagation();
        expand(card.id, e.currentTarget);
      }}
    >
      {suspended ? (
        <p>{uiText("已在展开窗口中打开 · 卡内暂停")}</p>
      ) : !isFallback && current?.url ? (
        isCanvasVideo ? (
          <div className="yj-video-frame">
            <video
              className="nodrag nopan"
              key={key + ":" + retry}
              ref={(element) => {
                media.current = element;
              }}
              src={current.url}
              controls
              controlsList="nodownload"
              preload="metadata"
              onPlay={() => setPlaying(true)}
              onPause={() => setPlaying(false)}
              onEnded={() => setPlaying(false)}
              onLoadedMetadata={(e) => {
                const v = e.currentTarget;
                if (v.videoWidth > 0 && v.videoHeight > 0) {
                  onMediaDimensions?.(v.videoWidth, v.videoHeight);
                }
                const t = positions.get(key);
                if (t && Number.isFinite(v.duration))
                  v.currentTime = Math.min(t, v.duration);
              }}
              onTimeUpdate={(e) => positions.set(key, e.currentTarget.currentTime)}
              onError={() =>
                setState({
                  key,
                  error:
                    uiText("无法播放：文件损坏或当前浏览器不支持此编码。可主动下载后用本地播放器打开。"),
                })
              }
            />
            <div
              className="yj-video-drag-shield"
              title={card.title ? uiText("{} · 拖动移动 · 双击展开播放", card.title) : uiText("拖动移动 · 双击展开播放")}
              onDoubleClick={(e) => {
                if ((e.target as HTMLElement | null)?.closest("button")) return;
                e.stopPropagation();
                expand(card.id, e.currentTarget);
              }}
            >
              {!playing && (
                <button
                  type="button"
                  className="yj-video-play-btn nodrag nopan"
                  aria-label={uiText("播放视频")}
                  onPointerDown={(e) => e.stopPropagation()}
                  onMouseDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    void media.current?.play().catch(() => undefined);
                  }}
                >
                  <Play size={18} strokeWidth={2} fill="currentColor" aria-hidden="true" />
                </button>
              )}
            </div>
          </div>
        ) : (
          <Player
            className="nodrag nopan nowheel"
            key={key + ":" + retry}
            ref={(element) => {
              media.current = element;
            }}
            src={current.url}
            controls
            controlsList="nodownload"
            preload="metadata"
            onLoadedMetadata={(e) => {
              const t = positions.get(key);
              if (t && Number.isFinite(e.currentTarget.duration))
                e.currentTarget.currentTime = Math.min(
                  t,
                  e.currentTarget.duration,
                );
            }}
            onTimeUpdate={(e) => positions.set(key, e.currentTarget.currentTime)}
            onError={() =>
              setState({
                key,
                error:
                  uiText("无法播放：文件损坏或当前浏览器不支持此编码。可主动下载后用本地播放器打开。"),
              })
            }
          />
        )
      ) : (
        <p role="status">
          {current?.error || uiText("媒体加载中…")}
          {current?.error && (
            <button
              className="nodrag nopan"
              onClick={() => setRetry((n) => n + 1)}
            >
              {uiText("重试读取")}
            </button>
          )}
        </p>
      )}
      {expanded && <small>{uiText("原生播放器 · 每份 ≤32 MiB · 编码兼容性取决于浏览器")}</small>}
      {showDownload && (
        <button
          className="nodrag nopan yj-media-dl-btn"
          onClick={() =>
            card.attachmentId &&
            void downloadAttachment(
              w.token,
              card.attachmentId,
              card.file?.name ?? card.title,
            ).catch((e) => w.fail(e))
          }
        >
          {uiText("下载原件")}
        </button>
      )}
    </div>
  );
}
export function MediaCard({ card }: { card: Card }) {
  const expand = useNodeExpansion();
  const sig = mediaCardSignature(card);
  if (card.kind === "video") {
    return (
      <MediaReader
        card={card}
        onMediaDimensions={(w, h) => {
          if (!card.frameId) setMediaAspect(card.id, sig, w, h);
        }}
      />
    );
  }
  return (
    <>
      <header
        onDoubleClick={(e) => {
          const target = e.target as HTMLElement | null;
          if (target?.closest("button, input, .yj-card-title-text")) return;
          e.stopPropagation();
          expand(card.id, e.currentTarget);
        }}
      >
        <EditableCardTitle card={card} ariaLabel={uiText("媒体标题")} />
        <small className="yj-card-kind-tag">{mediaFormatLabel(card)}</small>
      </header>
      <MediaReader card={card} />
    </>
  );
}
