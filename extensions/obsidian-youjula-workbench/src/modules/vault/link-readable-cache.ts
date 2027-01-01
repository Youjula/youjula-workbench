import { singleLink } from "../../core/domain.ts";
import { ensureDir } from "./state-persistence.ts";
import { dirnamePosix, sha256Hex, type VaultPort } from "./vault-types.ts";

export type LinkReadableResolver = (
  url: string,
  signal?: AbortSignal,
) => Promise<string | null>;

export interface LinkReadableResponse {
  url: string;
  markdown: string;
  cached: boolean;
}

const NEGATIVE_CACHE_TTL_MS = 15 * 60 * 1000;

function raceAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(new DOMException("Aborted", "AbortError"));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new DOMException("Aborted", "AbortError"));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (val) => {
        signal.removeEventListener("abort", onAbort);
        resolve(val);
      },
      (err: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(err instanceof Error ? err : Error("读取网页正文失败", { cause: err }));
      },
    );
  });
}

export class LinkReadableSnapshotManager {
  private resolver?: LinkReadableResolver;
  private disposed = false;
  private readonly inflight = new Map<string, Promise<string | null>>();
  private readonly activeControllers = new Set<AbortController>();
  private readonly negativeCache = new Map<string, number>();
  private readonly ensuredDirs = new Set<string>();

  constructor(
    private readonly port: VaultPort,
    private readonly getStatePath: () => string,
  ) {}

  setResolver(resolver: LinkReadableResolver | undefined): void {
    this.resolver = resolver;
  }

  dispose(): void {
    this.disposed = true;
    for (const ctrl of this.activeControllers) {
      try {
        ctrl.abort();
      } catch {
        // One failed abort must not prevent cleanup of other in-flight requests.
        continue;
      }
    }
    this.activeControllers.clear();
    this.inflight.clear();
    this.negativeCache.clear();
  }

  private hasFreshNegative(validUrl: string): boolean {
    const ts = this.negativeCache.get(validUrl);
    if (ts === undefined) return false;
    if (Date.now() - ts < NEGATIVE_CACHE_TTL_MS) return true;
    this.negativeCache.delete(validUrl);
    return false;
  }

  private async snapshotPathFor(validUrl: string): Promise<string> {
    const hash = await sha256Hex(new TextEncoder().encode(validUrl));
    const parent = dirnamePosix(this.getStatePath());
    const dir = parent ? `${parent}/link-snapshots` : "link-snapshots";
    return `${dir}/${hash.slice(0, 32)}.md`;
  }

  async readCached(rawUrl: string): Promise<string | null> {
    const valid = singleLink(rawUrl);
    if (!valid) return null;
    try {
      const target = await this.snapshotPathFor(valid);
      if (!(await this.port.exists(target))) return null;
      const text = (await this.port.readText(target)).trim();
      return text.length >= 60 ? text : null;
    } catch {
      return null;
    }
  }

  private async fetchAndPersist(validUrl: string): Promise<string | null> {
    if (!this.resolver || this.disposed) return null;
    const existing = this.inflight.get(validUrl);
    if (existing) return existing;

    const ctrl = new AbortController();
    this.activeControllers.add(ctrl);
    const task = (async () => {
      try {
        const md = await this.resolver!(validUrl, ctrl.signal);
        if (this.disposed || ctrl.signal.aborted) return null;
        if (!md || md.trim().length < 60) {
          this.negativeCache.set(validUrl, Date.now());
          return null;
        }
        this.negativeCache.delete(validUrl);
        const target = await this.snapshotPathFor(validUrl);
        if (this.disposed) return null;
        await ensureDir(this.port, dirnamePosix(target), this.ensuredDirs);
        if (this.disposed) return null;
        await this.port.writeText(target, `${md.trim()}\n`);
        return md.trim();
      } catch {
        if (!this.disposed && !ctrl.signal.aborted) {
          this.negativeCache.set(validUrl, Date.now());
        }
        return null;
      } finally {
        this.activeControllers.delete(ctrl);
        this.inflight.delete(validUrl);
      }
    })();

    this.inflight.set(validUrl, task);
    return task;
  }

  /** Non-blocking background warm-up triggered right after fast OG link preview settles. */
  warmInBackground(rawUrl: string): void {
    const valid = singleLink(rawUrl);
    if (!valid || !this.resolver || this.disposed || this.hasFreshNegative(valid)) return;
    void (async () => {
      const cached = await this.readCached(valid);
      if (cached || this.disposed) return;
      await this.fetchAndPersist(valid);
    })();
  }

  async getOrFetch(
    rawUrl: string,
    force = false,
    signal?: AbortSignal,
  ): Promise<LinkReadableResponse | null> {
    if (signal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
    const valid = singleLink(rawUrl);
    if (!valid || this.disposed) return null;
    if (force) {
      this.negativeCache.delete(valid);
    } else {
      const cached = await this.readCached(valid);
      if (cached) {
        return { url: valid, markdown: cached, cached: true };
      }
      if (this.hasFreshNegative(valid)) {
        return { url: valid, markdown: "", cached: false };
      }
    }
    const fetched = await raceAbort(this.fetchAndPersist(valid), signal);
    if (!fetched) {
      return { url: valid, markdown: "", cached: false };
    }
    return { url: valid, markdown: fetched, cached: false };
  }
}
