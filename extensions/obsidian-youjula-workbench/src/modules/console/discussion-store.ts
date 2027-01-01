import type { AiProviderKind } from "../../shared/index.ts";
import { DEFAULT_CONFIG_DIR, type VaultPort } from "../vault/index.ts";

export interface DiscussionSourceRef {
  placementId: string;
  sourceId: string;
  title: string;
}

export interface DiscussionMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  createdAt: string;
  provider?: AiProviderKind;
  model?: string;
  latencyMs?: number;
  snapshotId?: string;
  taskId?: string;
  sources?: DiscussionSourceRef[];
  pickedSegments?: number[];
  interrupted?: boolean;
}

export interface DiscussionThread {
  id: string;
  title: string;
  stagedPlacementIds: string[];
  messages: DiscussionMessage[];
  createdAt: string;
  updatedAt: string;
}

export interface BoardDiscussionData {
  schemaVersion: 2;
  boardId: string;
  activeThreadId: string;
  threads: DiscussionThread[];
  /** Active thread projection kept synchronized for callers and hooks. */
  threadId: string;
  stagedPlacementIds: string[];
  messages: DiscussionMessage[];
  updatedAt: string;
}

interface PersistedBoardDiscussionV1 {
  schemaVersion: 1;
  boardId?: string;
  threadId?: string;
  stagedPlacementIds?: unknown;
  messages?: unknown;
  updatedAt?: unknown;
}

interface PersistedBoardDiscussionV2 {
  schemaVersion: 2;
  boardId: string;
  activeThreadId: string;
  threads: DiscussionThread[];
  updatedAt: string;
}

function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function safeBoardFilename(boardId: string): string {
  if (/^[a-zA-Z0-9_-]{1,80}$/.test(boardId)) return boardId;
  const cleaned = boardId
    .replace(/[^a-zA-Z0-9_-]/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 70);
  return `${cleaned || "board"}_${fnv1aHex(boardId)}`;
}

function sanitizeMessages(raw: unknown): DiscussionMessage[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (m): m is DiscussionMessage =>
      Boolean(m) &&
      typeof m === "object" &&
      ((m as DiscussionMessage).role === "user" || (m as DiscussionMessage).role === "assistant") &&
      typeof (m as DiscussionMessage).text === "string",
  );
}

function normalizeDir(raw: string): string {
  return raw.replaceAll("\\", "/").replace(/^\/+|\/+$/g, "");
}

function dirnamePosix(p: string): string {
  const idx = p.lastIndexOf("/");
  return idx >= 0 ? p.slice(0, idx) : "";
}

function nextThreadId(): string {
  return `thread-${crypto.randomUUID()}`;
}

export function deriveThreadTitle(
  messages: DiscussionMessage[],
  fallback = "新对话",
): string {
  const firstUser = messages.find((m) => m.role === "user" && m.text.trim());
  if (!firstUser) return fallback;
  const normalized = firstUser.text.trim().replace(/\s+/g, " ");
  if (normalized.length <= 22) return normalized;
  return `${normalized.slice(0, 22)}…`;
}

function createThreadRecord(
  title = "默认对话",
  stagedPlacementIds: string[] = [],
  messages: DiscussionMessage[] = [],
  now = new Date().toISOString(),
  id = nextThreadId(),
): DiscussionThread {
  return {
    id,
    title,
    stagedPlacementIds: [...stagedPlacementIds],
    messages: [...messages],
    createdAt: messages[0]?.createdAt || now,
    updatedAt: now,
  };
}

export function projectBoardDiscussion(
  boardId: string,
  threadsInput: DiscussionThread[],
  preferredActiveId?: string,
  updatedAt = new Date().toISOString(),
): BoardDiscussionData {
  const threads =
    threadsInput.length > 0
      ? threadsInput.map((t) => ({
          ...t,
          stagedPlacementIds: [...t.stagedPlacementIds],
          messages: [...t.messages],
        }))
      : [createThreadRecord("默认对话", [], [], updatedAt)];

  const active =
    (preferredActiveId ? threads.find((t) => t.id === preferredActiveId) : undefined) ??
    threads[0];

  return {
    schemaVersion: 2,
    boardId,
    activeThreadId: active.id,
    threads,
    threadId: active.id,
    stagedPlacementIds: active.stagedPlacementIds,
    messages: active.messages,
    updatedAt,
  };
}

function sanitizeThread(raw: unknown, fallbackNow: string): DiscussionThread | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Partial<DiscussionThread>;
  if (!Array.isArray(obj.messages)) return null;
  const id = typeof obj.id === "string" && obj.id ? obj.id : nextThreadId();
  const staged = Array.isArray(obj.stagedPlacementIds)
    ? obj.stagedPlacementIds.filter((x): x is string => typeof x === "string")
    : [];
  const messages = sanitizeMessages(obj.messages);
  const updatedAt = typeof obj.updatedAt === "string" ? obj.updatedAt : fallbackNow;
  const createdAt =
    typeof obj.createdAt === "string" ? obj.createdAt : (messages[0]?.createdAt ?? updatedAt);
  const rawTitle = typeof obj.title === "string" ? obj.title.trim() : "";
  const title = rawTitle || deriveThreadTitle(messages, "新对话");
  return {
    id,
    title,
    stagedPlacementIds: staged,
    messages,
    createdAt,
    updatedAt,
  };
}

function cloneBoardDiscussion(data: BoardDiscussionData): BoardDiscussionData {
  return projectBoardDiscussion(
    data.boardId,
    data.threads,
    data.activeThreadId,
    data.updatedAt,
  );
}

/**
 * Board-isolated multi-thread AI discussion persistence stored strictly inside
 * Obsidian's hidden plugin data folder so it never clutters the user's Vault file tree.
 */
export class DiscussionStore {
  private readonly baseDir: string;
  private readonly boardCache = new Map<string, BoardDiscussionData>();
  private readonly boardQueues = new Map<string, Promise<void>>();
  private readonly ensuredDirs = new Set<string>();

  constructor(
    private readonly port: VaultPort,
    discussionsDir = `${port.configDir ?? DEFAULT_CONFIG_DIR}/plugins/youjula-workbench/discussions`,
  ) {
    this.baseDir = normalizeDir(discussionsDir);
  }

  getPathForBoard(boardId: string): string {
    return `${this.baseDir}/${safeBoardFilename(boardId)}.json`;
  }

  getDirectoryPath(): string {
    return `${this.baseDir}/`;
  }

  private enqueue<T>(boardId: string, fn: () => Promise<T>): Promise<T> {
    const queueKey = this.getPathForBoard(boardId);
    const prev = this.boardQueues.get(queueKey) ?? Promise.resolve();
    const next = prev.catch(() => {}).then(fn);
    const tail = next.then(
      () => {},
      () => {},
    );
    this.boardQueues.set(queueKey, tail);
    void tail.finally(() => {
      if (this.boardQueues.get(queueKey) === tail) {
        this.boardQueues.delete(queueKey);
      }
    });
    return next;
  }

  private async ensureDir(dir: string): Promise<void> {
    const normalized = normalizeDir(dir);
    if (!normalized || this.ensuredDirs.has(normalized)) return;
    const parts = normalized.split("/").filter(Boolean);
    let cur = "";
    for (const part of parts) {
      cur = cur ? `${cur}/${part}` : part;
      if (this.ensuredDirs.has(cur)) continue;
      if (!(await this.port.exists(cur))) {
        try {
          await this.port.mkdir(cur);
        } catch (err) {
          if (!(await this.port.exists(cur))) throw err;
        }
      }
      this.ensuredDirs.add(cur);
    }
  }

  private async readBoardUnsafe(boardId: string): Promise<BoardDiscussionData> {
    const cached = this.boardCache.get(boardId);
    if (cached) {
      return cloneBoardDiscussion(cached);
    }

    const filePath = this.getPathForBoard(boardId);
    let loaded: BoardDiscussionData;
    if (!(await this.port.exists(filePath))) {
      loaded = projectBoardDiscussion(boardId, []);
      this.boardCache.set(boardId, cloneBoardDiscussion(loaded));
      return loaded;
    }
    let raw: string;
    try {
      raw = await this.port.readText(filePath);
    } catch {
      return projectBoardDiscussion(boardId, []);
    }
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const now = new Date().toISOString();

      if (parsed.schemaVersion === 1 && Array.isArray(parsed.messages)) {
        const v1 = parsed as unknown as PersistedBoardDiscussionV1;
        const staged = Array.isArray(v1.stagedPlacementIds)
          ? v1.stagedPlacementIds.filter((x): x is string => typeof x === "string")
          : [];
        const messages = sanitizeMessages(v1.messages);
        const updatedAt = typeof v1.updatedAt === "string" ? v1.updatedAt : now;
        const thread = createThreadRecord(
          deriveThreadTitle(messages, "默认对话"),
          staged,
          messages,
          updatedAt,
          typeof v1.threadId === "string" && v1.threadId ? v1.threadId : nextThreadId(),
        );
        loaded = projectBoardDiscussion(boardId, [thread], thread.id, updatedAt);
      } else if (parsed.schemaVersion === 2 && Array.isArray(parsed.threads)) {
        const updatedAt = typeof parsed.updatedAt === "string" ? parsed.updatedAt : now;
        const threads = parsed.threads
          .map((t) => sanitizeThread(t, updatedAt))
          .filter((t): t is DiscussionThread => Boolean(t));
        const activeId =
          typeof parsed.activeThreadId === "string" ? parsed.activeThreadId : undefined;
        loaded = projectBoardDiscussion(boardId, threads, activeId, updatedAt);
      } else {
        loaded = projectBoardDiscussion(boardId, []);
      }
    } catch {
      const bakPath = `${filePath}.corrupt.bak`;
      if (!(await this.port.exists(bakPath).catch(() => true))) {
        await this.port.writeText(bakPath, raw).catch(() => {});
      }
      loaded = projectBoardDiscussion(boardId, []);
    }

    this.boardCache.set(boardId, cloneBoardDiscussion(loaded));
    return loaded;
  }

  private async writeBoardUnsafe(data: BoardDiscussionData): Promise<void> {
    const filePath = this.getPathForBoard(data.boardId);
    const now = new Date().toISOString();
    const projected = projectBoardDiscussion(
      data.boardId,
      data.threads ?? [],
      data.activeThreadId || data.threadId,
      now,
    );
    const active = projected.threads.find((t) => t.id === projected.activeThreadId)!;
    active.stagedPlacementIds = Array.isArray(data.stagedPlacementIds)
      ? [...data.stagedPlacementIds]
      : [...active.stagedPlacementIds];
    active.messages = Array.isArray(data.messages) ? [...data.messages] : [...active.messages];
    active.updatedAt = now;

    const onDisk: PersistedBoardDiscussionV2 = {
      schemaVersion: 2,
      boardId: data.boardId,
      activeThreadId: active.id,
      threads: projected.threads,
      updatedAt: now,
    };
    await this.ensureDir(dirnamePosix(filePath));
    await this.port.writeText(filePath, JSON.stringify(onDisk));
    this.boardCache.set(
      data.boardId,
      projectBoardDiscussion(data.boardId, projected.threads, active.id, now),
    );
  }

  async loadBoard(boardId: string): Promise<BoardDiscussionData> {
    return this.enqueue(boardId, () => this.readBoardUnsafe(boardId));
  }

  async saveBoard(data: BoardDiscussionData): Promise<void> {
    return this.enqueue(data.boardId, () => this.writeBoardUnsafe(data));
  }

  async createThread(
    boardId: string,
    inheritStagedIds?: string[],
    title = "新对话",
  ): Promise<BoardDiscussionData> {
    return this.enqueue(boardId, async () => {
      const current = await this.readBoardUnsafe(boardId);
      const staged = inheritStagedIds ?? current.stagedPlacementIds;
      const fresh = createThreadRecord(title, staged, []);
      const next = projectBoardDiscussion(
        boardId,
        [fresh, ...current.threads],
        fresh.id,
        fresh.updatedAt,
      );
      await this.writeBoardUnsafe(next);
      return next;
    });
  }

  async switchThread(boardId: string, threadId: string): Promise<BoardDiscussionData> {
    return this.enqueue(boardId, async () => {
      const current = await this.readBoardUnsafe(boardId);
      if (!current.threads.some((t) => t.id === threadId)) return current;
      const next = projectBoardDiscussion(boardId, current.threads, threadId);
      await this.writeBoardUnsafe(next);
      return next;
    });
  }

  async renameThread(
    boardId: string,
    threadId: string,
    title: string,
  ): Promise<BoardDiscussionData> {
    return this.enqueue(boardId, async () => {
      const current = await this.readBoardUnsafe(boardId);
      const cleaned = title.trim().slice(0, 40) || "未命名对话";
      const threads = current.threads.map((t) =>
        t.id === threadId ? { ...t, title: cleaned } : t,
      );
      const next = projectBoardDiscussion(boardId, threads, current.activeThreadId);
      await this.writeBoardUnsafe(next);
      return next;
    });
  }

  async deleteThread(boardId: string, threadId: string): Promise<BoardDiscussionData> {
    return this.enqueue(boardId, async () => {
      const current = await this.readBoardUnsafe(boardId);
      const remaining = current.threads.filter((t) => t.id !== threadId);
      const threads =
        remaining.length > 0 ? remaining : [createThreadRecord("新对话", [], [])];
      const nextActiveId =
        current.activeThreadId === threadId ? threads[0].id : current.activeThreadId;
      const next = projectBoardDiscussion(boardId, threads, nextActiveId);
      await this.writeBoardUnsafe(next);
      return next;
    });
  }

  async appendMessage(
    boardId: string,
    threadId: string,
    message: DiscussionMessage,
  ): Promise<BoardDiscussionData> {
    return this.enqueue(boardId, async () => {
      const current = await this.readBoardUnsafe(boardId);
      const now = new Date().toISOString();
      const threads = current.threads.map((t) =>
        t.id === threadId
          ? { ...t, messages: [...t.messages, message], updatedAt: now }
          : t,
      );
      const next = projectBoardDiscussion(
        boardId,
        threads,
        current.activeThreadId,
        now,
      );
      await this.writeBoardUnsafe(next);
      return next;
    });
  }

  async clearBoard(
    boardId: string,
    keepStagedIds: string[] = [],
  ): Promise<BoardDiscussionData> {
    return this.createThread(boardId, keepStagedIds, "新对话");
  }
}

export interface ThreadSourceCarrier {
  sources?: readonly { placementId: string }[];
}

export function resolveStickyThreadCardIds(
  allCards: readonly { id: string; frame?: unknown }[],
  messages?: readonly ThreadSourceCarrier[],
): string[] {
  if (!messages || messages.length === 0) return [];
  const validIds = new Set(allCards.filter((c) => !c.frame).map((c) => c.id));
  for (let i = messages.length - 1; i >= 0; i--) {
    const sources = messages[i].sources;
    if (!sources || sources.length === 0) continue;
    const ids: string[] = [];
    const seen = new Set<string>();
    for (const ref of sources) {
      if (ref.placementId && validIds.has(ref.placementId) && !seen.has(ref.placementId)) {
        seen.add(ref.placementId);
        ids.push(ref.placementId);
      }
    }
    if (ids.length > 0) return ids;
  }
  return [];
}
