export type LinkMetadata = {
  schemaVersion: 1 | 2;
  karakeep?: { instanceId: string; bookmarkId: string; assetId?: string };
  resume?: {
    deadline: number;
    nextAt: number;
    stopped: boolean;
    textComplete: boolean;
    coverComplete: boolean;
  };
  originalUrl: string;
  resolvedUrl?: string;
  title: string;
  siteName: string;
  description: string;
  status: "pending" | "ready" | "unavailable";
  reason?: string;
  coverId?: string;
  /** Optional v2 extension; legacy versions remain unknown, never implicitly complete. */
  imageIds?: string[];
  /** Failed managed-image saves in this attempt, distinct from page content quality. */
  imageSaveFailures?: number;
  author?: string;
  quality?: "complete" | "partial" | "blocked" | "unknown";
  previewSource?: string;
  targetId?: string;
  extractedImageCount?: number;
  fetchedAt?: string;
  /** User overrides are never proof of automatic platform extraction. */
  displayTitle?: string;
  manualCoverId?: string;
};
/** Preserve the source spelling; only trim clipboard padding. Network policy is stricter. */
export function singleLink(value: string): string | null {
  const input = value.trim();
  if (input.length > 4096 || /\s/.test(input) || !/^https?:\/\//i.test(input))
    return null;
  try {
    const u = new URL(input);
    return u.hostname && !u.username && !u.password ? input : null;
  } catch {
    return null;
  }
}
function trimExtractedUrl(raw: string): string {
  let s = raw;
  while (s.length > 0) {
    const tail = s[s.length - 1];
    if (/[.,;:!?'"`~]/.test(tail)) {
      s = s.slice(0, -1);
      continue;
    }
    const pair =
      tail === ")"
        ? (["(", ")"] as const)
        : tail === "]"
          ? (["[", "]"] as const)
          : tail === "}"
            ? (["{", "}"] as const)
            : null;
    if (pair) {
      let open = 0;
      let close = 0;
      for (const ch of s) {
        if (ch === pair[0]) open++;
        else if (ch === pair[1]) close++;
      }
      if (close > open) {
        s = s.slice(0, -1);
        continue;
      }
    }
    break;
  }
  return s;
}

// yj-patch: links:sharedLinkShareText
/** One URL in public share text. Multiple links are ambiguous; native editors own their paste. */
export function sharedLink(value: string): string | null {
  const direct = singleLink(value);
  if (direct) return direct;
  if (value.length > 20000) return null;
  const matches =
    value.match(/https?:\/\/[A-Za-z0-9\-._~:/?#\[\]@!$&'()*+,;=%]+/gi) ?? [];
  return matches.length === 1 ? singleLink(trimExtractedUrl(matches[0])) : null;
}
export function validateLink(value: unknown): asserts value is LinkMetadata {
  if (!value || typeof value !== "object") throw Error("Invalid link metadata");
  const m = value as LinkMetadata;
  if (m.imageIds !== undefined && (!Array.isArray(m.imageIds) || m.imageIds.length > 4 || new Set(m.imageIds).size !== m.imageIds.length || m.imageIds.some(id => typeof id !== "string" || !/^[a-f0-9]{64}$/.test(id)))) throw Error("Invalid preview image IDs");
  if (m.imageSaveFailures !== undefined && (!Number.isSafeInteger(m.imageSaveFailures) || m.imageSaveFailures < 0 || m.imageSaveFailures > 4)) throw Error("Invalid image save failures");
  if (m.quality !== undefined && !["complete", "partial", "blocked", "unknown"].includes(m.quality)) throw Error("Invalid preview quality");
  for (const [v,max] of [[m.author,200],[m.previewSource,100],[m.targetId,128],[m.fetchedAt,40]] as const) if(v !== undefined && (typeof v !== "string" || v.length > max)) throw Error("Invalid preview provenance");
  if (m.fetchedAt !== undefined && !Number.isFinite(Date.parse(m.fetchedAt))) throw Error("Invalid preview date");
  if (m.extractedImageCount !== undefined && (!Number.isSafeInteger(m.extractedImageCount) || m.extractedImageCount < 0 || m.extractedImageCount > 10000)) throw Error("Invalid extracted image count");
  if (m.resume !== undefined) {
    const r = m.resume;
    if (
      !r ||
      !Number.isSafeInteger(r.deadline) ||
      r.deadline < 0 ||
      !Number.isSafeInteger(r.nextAt) ||
      r.nextAt < 0 ||
      r.nextAt > r.deadline ||
      [r.stopped, r.textComplete, r.coverComplete].some(
        (v) => typeof v !== "boolean",
      )
    )
      throw Error("Invalid link resume budget");
  }
  if (m.karakeep !== undefined) {
    const r = m.karakeep;
    if (
      m.schemaVersion !== 2 ||
      !r ||
      typeof r.instanceId !== "string" ||
      typeof r.bookmarkId !== "string" ||
      (r.assetId !== undefined && typeof r.assetId !== "string") ||
      !/^[a-f0-9]{64}$/.test(r.instanceId) ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(r.bookmarkId) ||
      (r.assetId !== undefined && !/^[A-Za-z0-9_-]{1,128}$/.test(r.assetId)) ||
      Object.keys(r).some(
        (k) => !["instanceId", "bookmarkId", "assetId"].includes(k),
      )
    )
      throw Error("Invalid Karakeep reference");
  }
  if (
    m.displayTitle !== undefined &&
    (typeof m.displayTitle !== "string" || m.displayTitle.length > 200)
  )
    throw Error("Invalid display title");
  if (
    m.manualCoverId !== undefined &&
    (typeof m.manualCoverId !== "string" ||
      !/^[a-f0-9]{64}$/.test(m.manualCoverId))
  )
    throw Error("Invalid manual cover identity");
  if (
    ![1, 2].includes(m.schemaVersion) ||
    typeof m.originalUrl !== "string" ||
    singleLink(m.originalUrl) !== m.originalUrl ||
    !["pending", "ready", "unavailable"].includes(m.status)
  )
    throw Error("Invalid link metadata");
  for (const [v, max] of [
    [m.title, 200],
    [m.siteName, 200],
    [m.description, 2000],
  ] as const)
    if (typeof v !== "string" || v.length > max)
      throw Error("Invalid link text");
  if (
    m.resolvedUrl !== undefined &&
    (typeof m.resolvedUrl !== "string" ||
      singleLink(m.resolvedUrl) !== m.resolvedUrl)
  )
    throw Error("Invalid resolved URL");
  if (
    m.reason !== undefined &&
    (typeof m.reason !== "string" || m.reason.length > 300)
  )
    throw Error("Invalid link reason");
  if (
    m.coverId !== undefined &&
    (typeof m.coverId !== "string" || !/^[a-f0-9]{64}$/.test(m.coverId))
  )
    throw Error("Invalid cover identity");
}

/** Explicit A+B boundary: saved URL is not a successful extraction or collection. */
export function unavailableLinkPreview(url: string): LinkMetadata {
  if (singleLink(url) !== url) throw Error("Invalid URL");
  const hostname = new URL(url).hostname.slice(0, 200);
  return {
    schemaVersion: 2, originalUrl: url, title: hostname, siteName: hostname,
    description: "", status: "unavailable",
    reason: "预览适配器尚未接入；原链接已保存，未写入Karakeep收藏",
  };
}
