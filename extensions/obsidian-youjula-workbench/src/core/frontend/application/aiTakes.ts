import { hostPortalRoot, runtimeTimers } from "../../../shared/index.ts";
// yj-patch: application/aiTakes.ts:aiTakeLayers
export interface AiTakeEntry {
  sourceId: string;
  v1Title: string;
  v1Text: string;
  v2Title: string;
  v2Text: string;
  active: "v2" | "v1";
}

export interface MarkdownSplitDraftItem {
  title: string;
  kind: "note" | "checklist";
  body: string;
}

export interface PendingMarkdownSplitEntry {
  sourceId: string;
  expectedText: string;
  drafts: MarkdownSplitDraftItem[];
}

const MAX_AI_TAKES = 64;
const MAX_PENDING_SPLITS = 32;

const takeMap = new Map<string, AiTakeEntry>();
const splitMap = new Map<string, PendingMarkdownSplitEntry>();
const listeners = new Set<() => void>();
let snapshotVersion = 0;

function emitChange(): void {
  snapshotVersion++;
  for (const fn of listeners) fn();
}

function setBoundedMap<K, V>(map: Map<K, V>, key: K, val: V, limit: number): void {
  if (map.has(key)) map.delete(key);
  else if (map.size >= limit) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, val);
}

export function subscribeAiTakes(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getAiTakesVersion(): number {
  return snapshotVersion;
}

export function recordAiTake(entry: {
  sourceId: string;
  v1Title: string;
  v1Text: string;
  v2Title: string;
  v2Text: string;
}): void {
  const existing = takeMap.get(entry.sourceId);
  const matchesExistingV2 =
    existing && existing.v2Text === entry.v1Text && existing.v2Title === entry.v1Title;
  const matchesExistingV1 =
    existing && existing.v1Text === entry.v1Text && existing.v1Title === entry.v1Title;
  const baseV1Title =
    matchesExistingV2 || matchesExistingV1 ? existing.v1Title : entry.v1Title;
  const baseV1Text =
    matchesExistingV2 || matchesExistingV1 ? existing.v1Text : entry.v1Text;
  if (baseV1Text === entry.v2Text && baseV1Title === entry.v2Title) return;
  setBoundedMap(
    takeMap,
    entry.sourceId,
    {
      sourceId: entry.sourceId,
      v1Title: baseV1Title,
      v1Text: baseV1Text,
      v2Title: entry.v2Title,
      v2Text: entry.v2Text,
      active: "v2",
    },
    MAX_AI_TAKES,
  );
  splitMap.delete(entry.sourceId);
  emitChange();
}

export function getActiveAiTake(
  sourceId: string | undefined,
  currentText: string,
  currentTitle?: string,
): AiTakeEntry | null {
  if (!sourceId) return null;
  const hit = takeMap.get(sourceId);
  if (!hit) return null;
  const isV2 =
    currentText === hit.v2Text &&
    (currentTitle === undefined || currentTitle === hit.v2Title);
  const isV1 =
    currentText === hit.v1Text &&
    (currentTitle === undefined || currentTitle === hit.v1Title);
  if (isV2 && isV1) return hit;
  if (isV2) return hit.active === "v2" ? hit : { ...hit, active: "v2" };
  if (isV1) return hit.active === "v1" ? hit : { ...hit, active: "v1" };
  return null;
}

export function markAiTakeActive(sourceId: string, nextActive: "v2" | "v1"): void {
  const hit = takeMap.get(sourceId);
  if (!hit || hit.active === nextActive) return;
  setBoundedMap(takeMap, sourceId, { ...hit, active: nextActive }, MAX_AI_TAKES);
  emitChange();
}

export function recordPendingMarkdownSplit(
  sourceId: string,
  expectedText: string,
  drafts: MarkdownSplitDraftItem[],
): void {
  if (!sourceId || drafts.length < 2) return;
  setBoundedMap(
    splitMap,
    sourceId,
    { sourceId, expectedText, drafts },
    MAX_PENDING_SPLITS,
  );
  emitChange();
}

export function getPendingMarkdownSplit(
  sourceId: string | undefined,
  currentText: string,
): PendingMarkdownSplitEntry | null {
  if (!sourceId) return null;
  const hit = splitMap.get(sourceId);
  if (!hit) return null;
  if (hit.expectedText.trim() !== currentText.trim()) return null;
  return hit;
}

export function clearPendingMarkdownSplit(sourceId: string): void {
  if (splitMap.delete(sourceId)) emitChange();
}

export function triggerAiCardShimmer(
  placementIds: readonly string[],
  rootEl?: ParentNode | null,
): void {
  if (typeof document === "undefined" || placementIds.length === 0) return;
  const host = rootEl ?? hostPortalRoot();
  const view = host.ownerDocument?.defaultView ?? (typeof window === "undefined" ? null : window);
  const shimmer = () => {
    for (const pid of placementIds) {
      if (!pid) continue;
      const escaped =
        typeof CSS !== "undefined" && typeof CSS.escape === "function"
          ? CSS.escape(pid)
          : pid.replace(/"/g, '\\"');
      const cardEl = host.querySelector<HTMLElement>(
        `[data-testid="rf__node-${escaped}"] .card`,
      );
      if (!cardEl) continue;
      cardEl.removeAttribute("data-yj-ai-shimmer");
      void cardEl.offsetWidth;
      cardEl.setAttribute("data-yj-ai-shimmer", "true");
      const clearShimmer = () => {
        if (cardEl.getAttribute("data-yj-ai-shimmer") === "true") {
          cardEl.removeAttribute("data-yj-ai-shimmer");
        }
      };
      if (view?.setTimeout) view.setTimeout(clearShimmer, 960);
      else runtimeTimers.setTimeout(clearShimmer, 960);
    }
  };
  if (view?.requestAnimationFrame) view.requestAnimationFrame(shimmer);
  else runtimeTimers.setTimeout(shimmer, 0);
}
