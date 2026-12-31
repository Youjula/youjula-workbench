import type { Command, Result, View } from "../../core/domain.ts";
import {
  cloneClean,
  dirnamePosix,
  getEntity,
  normalizeRelPath,
  setEntity,
  type PersistedState,
} from "./vault-types.ts";

export interface PersistedViewState {
  schemaVersion: 1;
  views: View[];
}

export function defaultViewStatePath(statePath: string): string {
  const dir = dirnamePosix(statePath);
  return dir ? `${dir}/view-state.json` : "view-state.json";
}

export function resolveViewStatePath(
  statePath: string,
  explicitViewStatePath?: string,
): string {
  return explicitViewStatePath
    ? normalizeRelPath(explicitViewStatePath)
    : defaultViewStatePath(statePath);
}

/** Serialize state.json with snapshot.views=[] without mutating in-memory views. */
export function serializeStateWithoutViews(data: PersistedState): string {
  return JSON.stringify({
    ...data,
    snapshot: {
      ...data.snapshot,
      views: [],
    },
  });
}

export function serializeViewState(views: readonly View[]): string {
  return JSON.stringify({
    schemaVersion: 1,
    views: [...views],
  } satisfies PersistedViewState);
}

export function filterViewsByBoards(
  views: readonly View[],
  validBoardIds: ReadonlySet<string>,
): View[] {
  return views.filter(
    (v) =>
      Boolean(v) &&
      typeof v.id === "string" &&
      typeof v.boardId === "string" &&
      validBoardIds.has(v.boardId),
  );
}

export function parsePersistedViewState(
  raw: string,
  validBoardIds: ReadonlySet<string>,
): View[] | null {
  try {
    const parsed = JSON.parse(raw) as Partial<PersistedViewState> | null;
    if (parsed?.schemaVersion !== 1 || !Array.isArray(parsed.views)) {
      return null;
    }
    return filterViewsByBoards(parsed.views as View[], validBoardIds);
  } catch {
    return null;
  }
}

export function cacheEphemeralResult(
  cache: Map<string, { fingerprint: string; result: Result }>,
  commandId: string,
  fingerprint: string,
  result: Result,
): Result {
  if (cache.size >= 128) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(commandId, { fingerprint, result });
  return result;
}

export function executeViewSetCommand(
  data: PersistedState,
  cache: Map<string, { fingerprint: string; result: Result }>,
  scheduleViewSave: () => void,
  c: Command,
  fingerprint: string,
  check: (scope: "board" | "source" | "view", id: string) => number,
): Result {
  try {
    if (c.action.type !== "view.set") throw Error("Invalid view action");
    const viewPayload = c.action.view;
    if (!getEntity(data, "boards", viewPayload.boardId)) throw Error("Board missing");
    const old = getEntity<View>(data, "views", viewPayload.id);
    if (old && old.boardId !== viewPayload.boardId) throw Error("View identity mismatch");
    const rev = check("view", viewPayload.id) + 1;
    setEntity(data, "views", viewPayload.id, { ...cloneClean(viewPayload), revision: rev });
    const result: Result = {
      commandId: c.commandId,
      generation: c.generation,
      status: "committed",
      revisions: { [`view:${viewPayload.id}`]: rev },
    };
    scheduleViewSave();
    return cacheEphemeralResult(cache, c.commandId, fingerprint, result);
  } catch (err) {
    const rejected: Result = {
      commandId: c.commandId,
      generation: c.generation,
      status: "rejected",
      revisions: {},
      error: err instanceof Error ? err.message : String(err),
    };
    return cacheEphemeralResult(cache, c.commandId, fingerprint, rejected);
  }
}
