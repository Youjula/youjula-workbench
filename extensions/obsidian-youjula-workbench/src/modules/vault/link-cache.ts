import type { LinkMetadata, Snapshot } from "../../core/domain.ts";

/**
 * Cross-restart link preview reuse backed by the Vault snapshot.
 *
 * Returns the newest (by `fetchedAt`, which must be present) automatically fetched preview of `normalizedUrl` that
 * is still the current version of an active source, is `ready` + `complete` without a
 * reason or image-save failures, and whose every referenced image attachment still exists.
 * The result is a defensive deep clone with user overrides (`displayTitle`,
 * `manualCoverId`) stripped, so callers can treat it like a fresh fetch result.
 */
export function findReusableVaultLinkPreview(
  snapshot: Pick<Snapshot, "sources" | "versions">,
  attachments: Record<string, unknown>,
  normalizedUrl: string,
): LinkMetadata | null {
  const activeVersionIds = new Set(snapshot.sources.map((s) => s.versionId));
  let best: LinkMetadata | null = null;
  let bestAt = -Infinity;
  for (const v of snapshot.versions) {
    const link = v.link;
    if (!link || link.originalUrl !== normalizedUrl || !activeVersionIds.has(v.id)) continue;
    if (link.status !== "ready" || link.quality !== "complete" || link.reason) continue;
    if (link.imageSaveFailures && link.imageSaveFailures > 0) continue;
    const imageIds = [...(link.coverId ? [link.coverId] : []), ...(link.imageIds ?? [])];
    if (!imageIds.every((id) => Object.prototype.hasOwnProperty.call(attachments, id))) continue;
    // Only real automatic fetches carry `fetchedAt`; synthesized samples (starter board) never qualify.
    const at = link.fetchedAt ? Date.parse(link.fetchedAt) : Number.NaN;
    if (!Number.isFinite(at)) continue;
    if (!best || at > bestAt) {
      best = link;
      bestAt = at;
    }
  }
  if (!best) return null;
  const clone = JSON.parse(JSON.stringify(best)) as LinkMetadata;
  delete clone.displayTitle;
  delete clone.manualCoverId;
  return clone;
}
