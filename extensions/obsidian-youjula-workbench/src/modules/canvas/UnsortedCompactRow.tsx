import { getUiLanguage, subscribeUiLanguage, uiText } from "../../shared/index.ts";
import { memo, useSyncExternalStore, useEffect, useState } from "react";
import {
  FileCode2,
  FileText,
  Film,
  Globe,
  Headphones,
  Image as ImageIcon,
  Link2,
  ListTodo,
  Quote,
  UserRound,
} from "lucide-react";
import {
  acquirePreviewObjectUrl,
  getCachedPreviewUrl,
  releasePreviewObjectUrl,
} from "../vault/index.ts";
import type { UnsortedCardViewModel } from "./unsorted-card-vm.ts";
import type { TimelineService } from "../timeline/index.ts";

function useRowThumbUrl(
  vm: UnsortedCardViewModel | undefined,
  entryPath: string,
  token: string,
  timelineService?: TimelineService,
): string | null {
  const needsThumb =
    vm?.cardKind === "image" || vm?.cardKind === "link" || vm?.cardKind === "cast";
  const vaultSrc =
    needsThumb && vm?.imagePath && timelineService
      ? timelineService.resolveImageSrc(vm.imagePath, entryPath)
      : null;
  const endpoint =
    needsThumb && vm && !vaultSrc
      ? vm.coverId && /^[a-f0-9]{64}$/.test(vm.coverId)
        ? `/api/link-covers/${vm.coverId}/preview`
        : vm.attachmentId
          ? `/api/attachments/${vm.attachmentId}/preview`
          : vm.imageIds[0]
            ? `/api/attachments/${vm.imageIds[0]}/preview`
            : ""
      : "";

  const [url, setUrl] = useState<string | null>(() =>
    endpoint && token ? getCachedPreviewUrl(endpoint) : null,
  );
  useEffect(() => {
    if (!endpoint || !token) {
      setUrl(null);
      return;
    }
    setUrl(getCachedPreviewUrl(endpoint) ?? null);
    let cancelled = false;
    let acquired = false;
    void acquirePreviewObjectUrl(endpoint, token).then((objUrl) => {
      if (cancelled) {
        if (objUrl) releasePreviewObjectUrl(endpoint);
        return;
      }
      if (objUrl) acquired = true;
      setUrl(objUrl);
    });
    return () => {
      cancelled = true;
      if (acquired) releasePreviewObjectUrl(endpoint);
    };
  }, [endpoint, token]);

  return needsThumb ? vaultSrc || url : null;
}

function RowKindIcon({ kind, ext }: { kind: string; ext?: string }) {
  const lowerExt = (ext ?? "").toLowerCase();
  if (lowerExt === "svg" || kind === "image") return <ImageIcon size={18} strokeWidth={1.7} />;
  if (lowerExt === "html" || lowerExt === "htm") return <Globe size={18} strokeWidth={1.7} />;
  if (kind === "video") return <Film size={18} strokeWidth={1.7} />;
  if (kind === "audio") return <Headphones size={18} strokeWidth={1.7} />;
  if (kind === "link") return <Link2 size={18} strokeWidth={1.7} />;
  if (kind === "checklist") return <ListTodo size={18} strokeWidth={1.7} />;
  if (kind === "citation") return <Quote size={18} strokeWidth={1.7} />;
  if (kind === "cast") return <UserRound size={18} strokeWidth={1.7} />;
  if (kind === "live-frame" || kind === "ai-output") return <FileCode2 size={18} strokeWidth={1.7} />;
  return <FileText size={18} strokeWidth={1.7} />;
}

export const UnsortedCompactRow = memo(function UnsortedCompactRow({
  kind,
  ext,
  title,
  summary,
  timeLabel,
  isNew,
  vm,
  entryPath = "",
  token,
  timelineService,
}: {
  kind: string;
  ext?: string;
  title: string;
  summary: string;
  timeLabel: string;
  isNew?: boolean;
  vm?: UnsortedCardViewModel;
  entryPath?: string;
  token: string;
  timelineService?: TimelineService;
}) {
  useSyncExternalStore(subscribeUiLanguage, getUiLanguage, getUiLanguage);
  const thumbUrl = useRowThumbUrl(vm, entryPath, token, timelineService);
  const [imgErr, setImgErr] = useState(false);
  useEffect(() => setImgErr(false), [thumbUrl]);

  const showImage = Boolean(thumbUrl && !imgErr);
  const toneClass =
    kind === "video" || kind === "audio"
      ? "is-media"
      : kind === "link"
        ? "is-link"
        : kind === "ai-output" || kind === "live-frame"
          ? "is-ai"
          : "";

  return (
    <div className="yj-u-row">
      <div className={`yj-u-thumb ${toneClass}`}>
        {showImage ? (
          <img
            src={thumbUrl!}
            alt=""
            draggable={false}
            onError={() => setImgErr(true)}
          />
        ) : (
          <RowKindIcon kind={kind} ext={ext} />
        )}
      </div>
      <div className="yj-u-row-main">
        <div className="yj-u-row-title-line">
          <strong className="yj-u-row-title" title={title}>{title}</strong>
          {isNew && <span className="yj-u-ai-new">{uiText("新")}</span>}
        </div>
        <div className="yj-u-row-meta">
          <span className="yj-u-row-summary" title={summary}>{summary}</span>
          {timeLabel && <span className="yj-u-row-time tnum">{timeLabel}</span>}
        </div>
      </div>
    </div>
  );
});

export const UnsortedGridTile = memo(function UnsortedGridTile({
  kind,
  ext,
  title,
  isNew,
  vm,
  entryPath = "",
  token,
  timelineService,
}: {
  kind: string;
  ext?: string;
  title: string;
  isNew?: boolean;
  vm?: UnsortedCardViewModel;
  entryPath?: string;
  token: string;
  timelineService?: TimelineService;
}) {
  useSyncExternalStore(subscribeUiLanguage, getUiLanguage, getUiLanguage);
  const thumbUrl = useRowThumbUrl(vm, entryPath, token, timelineService);
  const [imgErr, setImgErr] = useState(false);
  useEffect(() => setImgErr(false), [thumbUrl]);
  const showImage = Boolean(thumbUrl && !imgErr);
  const toneClass =
    kind === "video" || kind === "audio"
      ? "is-media"
      : kind === "link"
        ? "is-link"
        : kind === "ai-output" || kind === "live-frame"
          ? "is-ai"
          : "";

  return (
    <div className="yj-u-grid-tile">
      <div className={`yj-u-grid-stage ${toneClass}`}>
        {showImage ? (
          <img src={thumbUrl!} alt="" draggable={false} onError={() => setImgErr(true)} />
        ) : (
          <RowKindIcon kind={kind} ext={ext} />
        )}
        {isNew && <span className="yj-u-grid-new">{uiText("新")}</span>}
      </div>
      <div className="yj-u-grid-title" title={title}>{title}</div>
    </div>
  );
});
