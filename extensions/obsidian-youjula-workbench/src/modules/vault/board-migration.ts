import type {
  Entity,
  LedgerChange,
  PersistedState,
  VaultPort,
} from "./vault-types.ts";
import { pruneExpiredTrashWithFiles } from "./trash-store.ts";
import { filterViewsByBoards, parsePersistedViewState } from "./view-state.ts";

export function emptyPersisted(): PersistedState {
  return {
    schemaVersion: 1,
    workspaceId: globalThis.crypto.randomUUID(),
    snapshot: {
      boards: [],
      sources: [],
      versions: [],
      placements: [],
      relations: [],
      views: [],
    },
    ledger: {},
    attachments: {},
    sourceNotePaths: {},
    sourceBoardIds: {},
    sourceCustomDirs: {},
    trashedPlacements: [],
  };
}

export function backfillSourceBoardIds(data: PersistedState): boolean {
  let changed = false;
  data.sourceBoardIds ??= {};
  data.sourceCustomDirs ??= {};
  for (const p of data.snapshot.placements) {
    if (!p.frame && p.sourceId && !data.sourceBoardIds[p.sourceId]) {
      data.sourceBoardIds[p.sourceId] = p.boardId;
      changed = true;
    }
  }
  return changed;
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function sha256SyncHex(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const bitLen = bytes.length * 8;
  const totalLen = (((bytes.length + 9 + 63) >> 6) << 6);
  const buf = new Uint8Array(totalLen);
  buf.set(bytes);
  buf[bytes.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(totalLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(totalLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
  let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

  for (let off = 0; off < totalLen; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0;
      d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
  }
  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((v) => v.toString(16).padStart(8, "0"))
    .join("");
}

export function compactLedgerFingerprint(rawFingerprint: string): string {
  if (!rawFingerprint || rawFingerprint.length <= 220) return rawFingerprint;
  try {
    const parsed = JSON.parse(rawFingerprint) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== "object" || parsed._cfp === 1) {
      return rawFingerprint;
    }
    const slim: Record<string, unknown> = { _cfp: 1 };
    if (typeof parsed.type === "string") slim.type = parsed.type;
    if (typeof parsed.targetId === "string") slim.targetId = parsed.targetId;
    if (typeof parsed.trashReason === "string") slim.trashReason = parsed.trashReason;
    slim.sha256 = sha256SyncHex(rawFingerprint);
    return JSON.stringify(slim);
  } catch {
    return rawFingerprint;
  }
}

function slimLedgerVersionEntity(node: Entity | null): { next: Entity | null; changed: boolean } {
  if (!node || typeof node !== "object") return { next: node, changed: false };
  const rec = node as unknown as Record<string, unknown>;
  const keys = Object.keys(rec);
  const allowed = new Set(["id", "sourceId", "versionId", "currentVersionId", "resolvedVersionId"]);
  if (keys.every((k) => allowed.has(k))) return { next: node, changed: false };
  const slim: Record<string, unknown> = {};
  for (const k of allowed) {
    if (typeof rec[k] === "string" && rec[k]) slim[k] = rec[k];
  }
  return { next: slim as unknown as Entity, changed: true };
}

export function compactLedgerChanges(changes: LedgerChange[]): {
  changes: LedgerChange[];
  changed: boolean;
} {
  let changed = false;
  const next = changes.map((ch) => {
    if (ch.table !== "versions") return ch;
    const b = slimLedgerVersionEntity(ch.before);
    const a = slimLedgerVersionEntity(ch.after);
    if (!b.changed && !a.changed) return ch;
    changed = true;
    return { ...ch, before: b.next, after: a.next };
  });
  return { changes: changed ? next : changes, changed };
}

/**
 * Drop non-undoable `views` ledger entries, strip duplicated version payloads & bulky
 * action text fingerprints, and cap undoable ledger entries at 80 so `state.json` stays compact.
 */
export function pruneLedger(data: PersistedState): boolean {
  const entries = Object.entries(data.ledger ?? {});
  if (!entries.length) return false;
  let compactedAny = false;
  const kept = entries
    .map((pair, idx) => ({ pair, idx }))
    .filter(({ pair: [, entry] }) => {
      const changes = entry?.changes ?? [];
      if (!changes.length) return true;
      return !changes.every((ch) => ch.table === "views");
    })
    .map(({ pair: [cmdId, entry], idx }) => {
      const nextFp = compactLedgerFingerprint(entry.fingerprint);
      const nextCh = compactLedgerChanges(entry.changes ?? []);
      if (nextFp !== entry.fingerprint || nextCh.changed) {
        compactedAny = true;
        return {
          pair: [cmdId, { ...entry, fingerprint: nextFp, changes: nextCh.changes }] as [
            string,
            PersistedState["ledger"][string],
          ],
          idx,
        };
      }
      return { pair: [cmdId, entry] as [string, PersistedState["ledger"][string]], idx };
    });
  const maxEntries = 80;
  let finalPairs: Array<[string, PersistedState["ledger"][string]]>;
  if (kept.length > maxEntries) {
    kept.sort((a, b) => (a.pair[1].seq ?? a.idx) - (b.pair[1].seq ?? b.idx));
    finalPairs = kept.slice(kept.length - maxEntries).map((item) => item.pair);
  } else {
    finalPairs = kept.map((item) => item.pair);
  }
  if (!compactedAny && finalPairs.length === entries.length) return false;
  data.ledger = Object.fromEntries(finalPairs);
  return true;
}

function collectVersionRefs(node: unknown, refs: Set<string>): void {
  if (!node || typeof node !== "object") return;
  const obj = node as Record<string, unknown>;
  for (const field of ["versionId", "currentVersionId", "resolvedVersionId"]) {
    const val = obj[field];
    if (typeof val === "string" && val) {
      refs.add(val);
    }
  }
  if (Array.isArray(obj.sources)) {
    for (const src of obj.sources) {
      collectVersionRefs(src, refs);
    }
  }
  if (Array.isArray(obj.placements)) {
    for (const pl of obj.placements) {
      collectVersionRefs(pl, refs);
    }
  }
}

/**
 * Remove stale versions not referenced by live sources/placements, trash entries,
 * or any retained ledger entry so `state.json` shrinks alongside `pruneLedger()`.
 */
export function pruneUnreferencedVersions(data: PersistedState): boolean {
  const versions = data.snapshot?.versions;
  if (!Array.isArray(versions) || versions.length === 0) return false;

  const refs = new Set<string>();
  for (const s of data.snapshot.sources ?? []) {
    collectVersionRefs(s, refs);
  }
  // Fast exit (exact): refs only grow from here, so if live sources already reference every
  // version nothing can be pruned and the placement/trash/ledger scans are unnecessary.
  if (versions.every((v) => Boolean(v) && refs.has(v.id))) return false;
  for (const p of data.snapshot.placements ?? []) {
    collectVersionRefs(p, refs);
  }
  for (const item of data.trashedPlacements ?? []) {
    collectVersionRefs(item?.placement, refs);
  }
  for (const entry of Object.values(data.ledger ?? {})) {
    for (const ch of entry?.changes ?? []) {
      collectVersionRefs(ch?.before, refs);
      collectVersionRefs(ch?.after, refs);
    }
  }

  const kept = versions.filter((v) => Boolean(v) && refs.has(v.id));
  if (kept.length === versions.length) return false;
  data.snapshot.versions = kept;
  return true;
}

export interface LoadPersistedStateParams {
  port: VaultPort;
  statePath: string;
  viewStatePath: string;
  legacyStatePath?: string;
  ensureDirs: () => Promise<void>;
  setData: (data: PersistedState) => void;
  saveState: () => Promise<void>;
  saveViewState: () => Promise<void>;
  resetWriteCaches?: () => void;
  onInvalidatePath?: (path: string) => void;
}

function assertValidPersistedState(parsed: unknown): asserts parsed is PersistedState {
  const p = parsed as PersistedState | null | undefined;
  const s = p?.snapshot as PersistedState["snapshot"] | undefined;
  if (
    p?.schemaVersion !== 1 ||
    !s ||
    !Array.isArray(s.boards) ||
    !Array.isArray(s.sources) ||
    !Array.isArray(s.versions) ||
    !Array.isArray(s.placements) ||
    !Array.isArray(s.relations) ||
    !Array.isArray(s.views)
  ) {
    throw Error("不支持的 Vault 工作台状态格式");
  }
  p.ledger ??= {};
  p.attachments ??= {};
  p.sourceNotePaths ??= {};
}

export async function loadPersistedState(
  params: LoadPersistedStateParams,
): Promise<void> {
  const {
    port,
    statePath,
    viewStatePath,
    legacyStatePath,
    ensureDirs,
    setData,
    saveState,
    saveViewState,
    resetWriteCaches,
    onInvalidatePath,
  } = params;
  resetWriteCaches?.();
  await ensureDirs();
  const hydrateViews = async (parsed: PersistedState): Promise<void> => {
    const validBoards = new Set(parsed.snapshot.boards.map((b) => b.id));
    const legacyViews = filterViewsByBoards(parsed.snapshot.views, validBoards);
    if (await port.exists(viewStatePath)) {
      const parsedViews = parsePersistedViewState(
        await port.readText(viewStatePath),
        validBoards,
      );
      parsed.snapshot.views = parsedViews ?? legacyViews;
      return;
    }
    parsed.snapshot.views = legacyViews;
    if (legacyViews.length > 0) {
      // Persist view-state.json before any saveState() strips views from state.json.
      await saveViewState();
    }
  };
  if (await port.exists(statePath)) {
    const raw = await port.readText(statePath);
    const parsed = JSON.parse(raw) as unknown;
    assertValidPersistedState(parsed);
    setData(parsed);
    await hydrateViews(parsed);
    const backfilled = backfillSourceBoardIds(parsed);
    const pruned = pruneLedger(parsed);
    const prunedTrash = await pruneExpiredTrashWithFiles(parsed, port, {
      onInvalidatePath,
    });
    const prunedVersions = pruneUnreferencedVersions(parsed);
    if (backfilled || pruned || prunedTrash || prunedVersions) {
      await saveState();
    }
  } else if (
    legacyStatePath &&
    legacyStatePath !== statePath &&
    (await port.exists(legacyStatePath))
  ) {
    const raw = await port.readText(legacyStatePath);
    const parsed = JSON.parse(raw) as unknown;
    assertValidPersistedState(parsed);
    setData(parsed);
    await hydrateViews(parsed);
    backfillSourceBoardIds(parsed);
    pruneLedger(parsed);
    await pruneExpiredTrashWithFiles(parsed, port, { onInvalidatePath });
    pruneUnreferencedVersions(parsed);
    await saveState();
    await port.remove(legacyStatePath);
  } else {
    setData(emptyPersisted());
    await saveState();
  }
}
