import { memo, useEffect, useRef, useState } from "react";
import { FileText, Image as ImageIcon, Play } from "lucide-react";
import {
  acquirePreviewObjectUrl,
  getCachedPreviewUrl,
  releasePreviewObjectUrl,
} from "../vault/index.ts";
import type { AssetInventoryRow } from "./console-c4-model.ts";

const thumbObserverCallbacks = new WeakMap<Element, () => void>();
let sharedThumbObserver: IntersectionObserver | null = null;

function getSharedThumbObserver(): IntersectionObserver | null {
  if (typeof IntersectionObserver !== "function") return null;
  if (!sharedThumbObserver) {
    sharedThumbObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const cb = thumbObserverCallbacks.get(entry.target);
          thumbObserverCallbacks.delete(entry.target);
          sharedThumbObserver?.unobserve(entry.target);
          cb?.();
        }
      },
      { rootMargin: "200px" },
    );
  }
  return sharedThumbObserver;
}

export const AssetThumbnail = memo(function AssetThumbnail({
  asset,
  token,
  eager = false,
  active = true,
}: {
  asset: AssetInventoryRow;
  token: string;
  eager?: boolean;
  active?: boolean;
}) {
  const endpoint = asset.isImage ? `/api/attachments/${asset.id}/preview` : "";
  const [thumbUrl, setThumbUrl] = useState<string | null>(() =>
    active && endpoint && token ? getCachedPreviewUrl(endpoint) : null,
  );
  const [visible, setVisible] = useState(
    () => eager || typeof IntersectionObserver !== "function",
  );
  const fallbackRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!active || !asset.isImage || !endpoint || !token) {
      setThumbUrl(null);
      return;
    }
    if (!visible) return;
    const cached = getCachedPreviewUrl(endpoint);
    setThumbUrl(cached ?? null);
    let alive = true;
    let acquired = false;
    void acquirePreviewObjectUrl(endpoint, token).then((url) => {
      if (!alive) {
        if (url) releasePreviewObjectUrl(endpoint);
        return;
      }
      if (url) acquired = true;
      setThumbUrl(url);
    });
    return () => {
      alive = false;
      if (acquired) {
        releasePreviewObjectUrl(endpoint);
      }
    };
  }, [active, asset.isImage, endpoint, token, visible]);

  useEffect(() => {
    if (!active || !asset.isImage || eager || visible || thumbUrl) return;
    const el = fallbackRef.current;
    const observer = el ? getSharedThumbObserver() : null;
    if (!el || !observer) {
      setVisible(true);
      return;
    }
    const target = el.closest(".yj-c4-thumb-box") ?? el;
    thumbObserverCallbacks.set(target, () => setVisible(true));
    observer.observe(target);
    return () => {
      thumbObserverCallbacks.delete(target);
      observer.unobserve(target);
    };
  }, [active, asset.isImage, eager, visible, thumbUrl]);

  if (thumbUrl) {
    return (
      <>
        <img
          src={thumbUrl}
          alt={asset.name}
          className="yj-c4-thumb-img"
          loading="lazy"
        />
        {!/\.[a-z0-9]{1,8}$/i.test(asset.name.trim()) && asset.ext !== "FILE" && (
          <span className="yj-c4-thumb-kind">{asset.ext}</span>
        )}
      </>
    );
  }
  if (asset.isVideo) {
    return (
      <div className="yj-c4-thumb-video" aria-hidden="true">
        <span className="yj-c4-thumb-play">
          <Play size={14} strokeWidth={2} fill="currentColor" />
        </span>
        <span className="yj-c4-thumb-kind">{asset.ext}</span>
      </div>
    );
  }
  return (
    <div ref={fallbackRef} className="yj-c4-thumb-fallback" aria-hidden="true">
      {asset.isImage ? (
        <ImageIcon size={18} strokeWidth={1.6} />
      ) : (
        <FileText size={18} strokeWidth={1.6} />
      )}
      {asset.ext !== "FILE" && (
        <span className="yj-c4-thumb-kind">{asset.ext}</span>
      )}
    </div>
  );
});
