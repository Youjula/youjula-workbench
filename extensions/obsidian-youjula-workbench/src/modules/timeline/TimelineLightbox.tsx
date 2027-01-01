import { tr } from "../../shared/index.ts";
import { useEffect, useRef, type Dispatch, type SetStateAction } from "react";
import { Plus } from "lucide-react";

export interface LightboxState {
  title: string;
  urls: string[];
  index: number;
}

export interface TimelineLightboxProps {
  lightbox: LightboxState | null;
  setLightbox: Dispatch<SetStateAction<LightboxState | null>>;
}

export function TimelineLightbox({
  lightbox,
  setLightbox,
}: TimelineLightboxProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!lightbox) return;
    const view = rootRef.current?.ownerDocument.defaultView ?? window;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        setLightbox(null);
      }
      if (e.key === "ArrowRight" && lightbox.urls.length > 1) {
        e.preventDefault();
        setLightbox((prev) =>
          prev
            ? { ...prev, index: (prev.index + 1) % prev.urls.length }
            : null,
        );
      }
      if (e.key === "ArrowLeft" && lightbox.urls.length > 1) {
        e.preventDefault();
        setLightbox((prev) =>
          prev
            ? {
                ...prev,
                index: (prev.index - 1 + prev.urls.length) % prev.urls.length,
              }
            : null,
        );
      }
    };
    view.addEventListener("keydown", onKey, { capture: true });
    return () => view.removeEventListener("keydown", onKey, { capture: true });
  }, [lightbox, setLightbox]);

  if (!lightbox) return null;

  return (
    <div
      ref={rootRef}
      className="yj-lightbox"
      role="dialog"
      aria-modal="true"
      aria-label={tr("图片大图预览", "Image preview")}
      onClick={(e) => {
        if (e.target === e.currentTarget) setLightbox(null);
      }}
    >
      <div className="yj-lightbox-panel">
        <div className="yj-lightbox-head">
          <span>
            {lightbox.title} ({lightbox.index + 1}/{lightbox.urls.length})
          </span>
          <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
            {lightbox.urls.length > 1 && (
              <>
                <button
                  type="button"
                  className="yj-btn-secondary"
                  onClick={() =>
                    setLightbox((prev) =>
                      prev
                        ? {
                            ...prev,
                            index:
                              (prev.index - 1 + prev.urls.length) %
                              prev.urls.length,
                          }
                        : null,
                    )
                  }
                >
                  {tr("上一张", "Previous")}
                </button>
                <button
                  type="button"
                  className="yj-btn-secondary"
                  onClick={() =>
                    setLightbox((prev) =>
                      prev
                        ? {
                            ...prev,
                            index: (prev.index + 1) % prev.urls.length,
                          }
                        : null,
                    )
                  }
                >
                  {tr("下一张", "Next")}
                </button>
              </>
            )}
            <button
              type="button"
              className="yj-btn-secondary"
              onClick={() => setLightbox(null)}
            >
              <Plus size={13} style={{ transform: "rotate(45deg)" }} />
              <span>{tr("关闭", "Close")}</span>
            </button>
          </div>
        </div>
        <div className="yj-lightbox-body">
          <img src={lightbox.urls[lightbox.index]} alt={lightbox.title} />
        </div>
      </div>
    </div>
  );
}
