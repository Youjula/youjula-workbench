import {
  normalizeVaultRelPath,
  parseLiveFrameConfig,
  resolveAgentOutputDir,
  type Panel,
} from "../../core/domain.ts";
import type { TimelineEntry } from "../timeline/model.ts";

export type UnsortedFilterKind = "all" | "note" | "link" | "ai-output";

export interface AiOutputUnsortedItem {
  itemKind: "ai-output";
  id: string;
  path: string;
  name: string;
  ext: string;
  mtime: number;
  isSessionNew: boolean;
}

export interface TimelineUnsortedItem {
  itemKind: "entry";
  id: string;
  entry: TimelineEntry;
}

/**
 * Filter Vault timeline entries for the A3 frosted `待整理` tray:
 * excludes items already placed on the active board, keeps `待整理` notes,
 * applies category filter, and sorts newest first.
 */
export function filterUnsortedEntries(
  entries: TimelineEntry[],
  activeBoardPlacedSourceIds: ReadonlySet<string>,
  filter: UnsortedFilterKind,
): TimelineEntry[] {
  if (filter === "ai-output") return [];
  return entries
    .filter((entry) => {
      if (entry.sourceId && activeBoardPlacedSourceIds.has(entry.sourceId)) {
        return false;
      }
      if (entry.status !== "待整理") return false;
      if (filter === "link") {
        return Boolean(entry.sourceUrl || entry.kind === "link");
      }
      if (filter === "note") {
        return !entry.sourceUrl && entry.kind !== "link";
      }
      return true;
    })
    .sort((a, b) => b.timestampMs - a.timestampMs);
}

/**
 * Filter unmounted files inside `agentOutputDir` against all live-frame placements
 * across every board so historical files already placed on any board stay out of `AI 产出`.
 */
export function filterUnmountedAiOutputFiles(
  files: readonly { path: string; name: string; ext: string; mtime: number }[],
  agentOutputDir: string,
  allPlacements: readonly { frame?: unknown; sourceId?: string }[],
  sourceById: ReadonlyMap<string, { kind: string; versionId: string }>,
  versionById: ReadonlyMap<string, { text?: string }>,
  sessionNewPaths: ReadonlySet<string>,
): AiOutputUnsortedItem[] {
  const dirNorm = (normalizeVaultRelPath(agentOutputDir) || resolveAgentOutputDir()).toLowerCase();
  const dirPrefix = `${dirNorm}/`;

  const mountedPaths = new Set<string>();
  for (const placement of allPlacements) {
    if (placement.frame || !placement.sourceId) continue;
    const src = sourceById.get(placement.sourceId);
    if (!src || src.kind !== "live-frame") continue;
    const ver = versionById.get(src.versionId);
    const cfg = ver?.text ? parseLiveFrameConfig(ver.text) : null;
    if (cfg?.path) {
      mountedPaths.add(cfg.path.toLowerCase());
    }
  }

  return files
    .filter((file) => {
      const norm = normalizeVaultRelPath(file.path);
      if (!norm) return false;
      const lower = norm.toLowerCase();
      return lower.startsWith(dirPrefix) && !mountedPaths.has(lower);
    })
    .map((file) => {
      const norm = normalizeVaultRelPath(file.path);
      return {
        itemKind: "ai-output" as const,
        id: `ai-output:${norm.toLowerCase()}`,
        path: norm,
        name: file.name,
        ext: file.ext.toLowerCase(),
        mtime: file.mtime,
        isSessionNew: sessionNewPaths.has(norm.toLowerCase()),
      };
    })
    .sort((a, b) => {
      if (a.isSessionNew !== b.isSessionNew) return a.isSessionNew ? -1 : 1;
      return b.mtime - a.mtime;
    });
}

export const UNSORTED_RAIL_WIDTH = 368;
export const UNSORTED_LANE_WIDTH = UNSORTED_RAIL_WIDTH + 16;
export const FLOAT_SHIFT_MIN_VW = 740;
export const LEFT_DOCK_SAFE_MARGIN = 84;

export function computeCoexistentFloatPanel(
  panel: Panel,
  unsortedOpen: boolean,
  viewportWidth: number,
): Panel | null {
  if (!unsortedOpen || panel.collapsed || panel.mode !== "float") return null;
  if (viewportWidth < FLOAT_SHIFT_MIN_VW) return null;
  const trayLeft = viewportWidth - UNSORTED_LANE_WIDTH;
  if (panel.x + panel.w <= trayLeft) return null;
  const maxLeft = Math.max(0, viewportWidth - panel.w);
  const minX = Math.min(LEFT_DOCK_SAFE_MARGIN, maxLeft);
  const nextX = Math.max(minX, trayLeft - panel.w);
  if (nextX === panel.x) return null;
  return { ...panel, x: nextX };
}
