import type { TimelineEntry, TimelineStatus } from "./timeline-model.ts";
import {
  markCanvasSourceUnsorted,
  placeTimelineEntryOnBoard,
  sendTimelineEntryToCanvas,
} from "./timeline-canvas-bridge.ts";
import {
  createTimelineDailyMemo,
  loadTimelineEntries,
  normalizeTimelinePath,
  openTimelineNote,
  patchTimelineNoteFrontmatter,
  resolveTimelineImageSrc,
  type ComposerImageInput,
  type CreateDailyMemoInput,
  type TimelineEntryCacheRecord,
  type TimelineServiceDeps,
} from "./timeline-vault-io.ts";

export type {
  ComposerImageInput,
  CreateDailyMemoInput,
  TimelineServiceDeps,
};

export class TimelineService {
  private entryCache = new Map<string, TimelineEntryCacheRecord>();
  private cacheEpoch = 0;
  private fullEpoch = 0;
  private pathEpochs = new Map<string, number>();
  private inflightLoad: { epoch: number; promise: Promise<TimelineEntry[]> } | null =
    null;
  private derivedBoardCache = new WeakMap<
    TimelineEntry,
    { boardTitle: string; derived: TimelineEntry }
  >();

  constructor(private readonly deps: TimelineServiceDeps) {}

  getCacheEpoch(): number {
    return this.cacheEpoch;
  }

  invalidatePath(path: string): void {
    const key = normalizeTimelinePath(path).toLowerCase();
    this.cacheEpoch++;
    this.pathEpochs.set(key, (this.pathEpochs.get(key) ?? 0) + 1);
    this.entryCache.delete(key);
  }

  invalidateAll(): void {
    this.cacheEpoch++;
    this.fullEpoch++;
    this.pathEpochs.clear();
    this.entryCache.clear();
    this.derivedBoardCache = new WeakMap();
  }

  private withDerivedBoardTitle = (entry: TimelineEntry): TimelineEntry => {
    if (entry.sourceId) {
      const boardTitle = this.deps.store.getSourceBoardTitle(entry.sourceId);
      if (boardTitle && boardTitle !== entry.boardTitle) {
        const cached = this.derivedBoardCache.get(entry);
        if (cached && cached.boardTitle === boardTitle) {
          return cached.derived;
        }
        const derived: TimelineEntry = { ...entry, boardTitle };
        this.derivedBoardCache.set(entry, { boardTitle, derived });
        return derived;
      }
    }
    return entry;
  };

  async loadEntries(): Promise<TimelineEntry[]> {
    while (this.inflightLoad) {
      const pending = this.inflightLoad;
      const startEpoch = pending.epoch;
      try {
        const result = await pending.promise;
        if (this.cacheEpoch === startEpoch) {
          return result;
        }
      } catch (err) {
        if (this.cacheEpoch === startEpoch) {
          throw err;
        }
      }
    }

    const epochAtStart = this.cacheEpoch;
    const promise = loadTimelineEntries(
      this.deps,
      this.entryCache,
      {
        getFullEpoch: () => this.fullEpoch,
        getPathEpoch: (key) => this.pathEpochs.get(key) ?? 0,
        prunePathEpochs: (activeKeys) => {
          for (const key of this.pathEpochs.keys()) {
            if (!activeKeys.has(key)) {
              this.pathEpochs.delete(key);
            }
          }
        },
      },
      this.withDerivedBoardTitle,
    ).finally(() => {
      if (this.inflightLoad?.promise === promise) {
        this.inflightLoad = null;
      }
    });
    this.inflightLoad = { epoch: epochAtStart, promise };
    return promise;
  }

  async createDailyMemo(input: CreateDailyMemoInput): Promise<TimelineEntry> {
    return createTimelineDailyMemo(this.deps, input, (p) => this.invalidatePath(p));
  }

  async togglePinned(entry: TimelineEntry): Promise<void> {
    await this.patchNoteFrontmatter(entry.path, { pinned: !entry.pinned });
  }

  async updateStatus(
    entry: TimelineEntry,
    status: TimelineStatus,
  ): Promise<void> {
    await this.patchNoteFrontmatter(entry.path, { status });
  }

  private patchNoteFrontmatter = async (
    path: string,
    patch: { pinned?: boolean; status?: TimelineStatus },
  ): Promise<void> => {
    await patchTimelineNoteFrontmatter(this.deps.app, path, patch, (p) =>
      this.invalidatePath(p),
    );
  };

  resolveImageSrc(imagePath: string, notePath: string): string | null {
    return resolveTimelineImageSrc(this.deps.app, imagePath, notePath);
  }

  async openNote(pathOrLink: string, fromNotePath = ""): Promise<void> {
    await openTimelineNote(this.deps.app, pathOrLink, fromNotePath, this.deps.notify);
  }

  async sendToCanvas(entry: TimelineEntry): Promise<void> {
    await sendTimelineEntryToCanvas(this.deps, entry);
  }

  /**
   * Place an unsorted timeline or board entry onto a specific board coordinate.
   * Reuses any existing VaultStore source when present; otherwise creates a linked note card.
   */
  async placeEntryOnBoard(
    entry: TimelineEntry,
    boardId: string,
    x: number,
    y: number,
  ): Promise<{
    placementId: string;
    sourceId: string;
    reusedExistingSource: boolean;
    prevStatus: TimelineStatus;
  }> {
    return placeTimelineEntryOnBoard(
      this.deps,
      entry,
      boardId,
      x,
      y,
      this.patchNoteFrontmatter,
    );
  }

  /**
   * Mark a canvas source's Vault `.md` note as `待整理` while preserving the file itself.
   */
  async markSourceUnsorted(
    sourceId: string,
  ): Promise<{ notePath: string | null; prevStatus: TimelineStatus | null }> {
    return markCanvasSourceUnsorted(
      this.deps,
      sourceId,
      this.patchNoteFrontmatter,
    );
  }

  /**
   * Restore a previously updated note's frontmatter status (used for drag-to-unsorted Undo).
   */
  async restoreNoteStatus(notePath: string, status: TimelineStatus): Promise<void> {
    await this.patchNoteFrontmatter(notePath, { status });
  }
}
