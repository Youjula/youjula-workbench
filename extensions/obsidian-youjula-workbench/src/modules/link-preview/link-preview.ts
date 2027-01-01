import { runtimeTimers } from "../../shared/index.ts";
import {
  imageMime,
  singleLink,
  unavailableLinkPreview,
  validateLink,
  type LinkMetadata,
} from "../../core/domain.ts";
import { parseHtml } from "../../core/link-card.ts";
import { LinkPreviewCache } from "./cache.ts";
import { fetchPageWithOembed, matchProvider, sanitizeOembed, type SanitizedOembed } from "./oembed.ts";
import {
  blockedPlatformResult,
  detectBlockedPage,
  detectHardBlock,
} from "./platforms/anti-bot.ts";
import {
  UnsafeUrlError,
  assertPublicHost,
  assertPublicUrl,
  decodeBody,
} from "./ssrf.ts";

export const MAX_PREVIEW_IMAGE_BYTES = 2 * 1024 * 1024;
const MAX_HTML_BYTES = 2 * 1024 * 1024;
const MAX_OEMBED_BYTES = 256 * 1024;

export interface HttpFetchResponse {
  status: number;
  headers: Record<string, string>;
  bytes: Uint8Array;
  url?: string;
  truncated?: boolean;
}

export interface HttpFetchOptions {
  accept: string;
  timeoutMs: number;
  maxBytes: number;
  signal?: AbortSignal;
  userAgent?: string;
  referer?: string;
  cookie?: string;
  followRedirects?: boolean;
  truncateHtmlOnMaxBytes?: boolean;
  /** Generic page fetch only: settle once a useful `<head>` has streamed (implies a truncated prefix). */
  stopAfterHead?: boolean;
}

export type HttpFetcher = (url: string, opts: HttpFetchOptions) => Promise<HttpFetchResponse>;

export interface SavePreviewImagesOptions {
  deadlineMs: number;
  signal?: AbortSignal;
  userAgent?: string;
  referer?: string;
}

export interface SavedPreviewImages {
  imageIds: string[];
  imageFailures: number;
}

export interface PlatformResolveContext {
  deadlineMs: number;
  signal: AbortSignal;
  remainingBudget: () => number;
  safeFetch: (targetUrl: string, opts: HttpFetchOptions) => Promise<HttpFetchResponse>;
  savePreviewImages: (
    urls: string[],
    opts: SavePreviewImagesOptions,
  ) => Promise<SavedPreviewImages>;
}

export interface PlatformResolver {
  name: string;
  match: (url: URL) => boolean;
  resolve: (url: string, ctx: PlatformResolveContext) => Promise<LinkMetadata>;
}

export interface PreviewImageStore {
  putPreviewImage: (
    bytes: Uint8Array,
    name: string,
  ) => Promise<{ id: string }>;
}

const HEAVY_PLATFORM_HOSTS: Record<string, readonly string[]> = {
  douyin: [
    "www.douyin.com",
    "douyin.com",
    "m.douyin.com",
    "v.douyin.com",
    "www.iesdouyin.com",
    "iesdouyin.com",
  ],
  xiaohongshu: [
    "www.xiaohongshu.com",
    "xiaohongshu.com",
    "m.xiaohongshu.com",
    "xhslink.com",
    "www.xhslink.com",
    "xhslink.cn",
    "www.xhslink.cn",
  ],
};

function heavyPlatformOf(url: URL): string | null {
  const host = url.hostname.toLowerCase();
  for (const [name, hosts] of Object.entries(HEAVY_PLATFORM_HOSTS)) {
    if (hosts.includes(host)) return name;
  }
  return null;
}

function inferImageFilename(url: string, mime: string, index: number): string {
  const ext =
    mime === "image/png"
      ? "png"
      : mime === "image/webp"
        ? "webp"
        : mime === "image/gif"
          ? "gif"
          : mime === "image/avif"
            ? "avif"
            : mime === "image/bmp"
              ? "bmp"
              : mime === "image/x-icon"
                ? "ico"
                : "jpg";
  const seg = URL.canParse(url) ? new URL(url).pathname.split("/").filter(Boolean).pop() : undefined;
  if (seg && seg.length <= 120) return seg;
  return `preview-${index + 1}.${ext}`;
}

function fileNameFromUrl(url: string): string | undefined {
  try {
    const seg = new URL(url).pathname.split("/").filter(Boolean).pop();
    return seg ? decodeURIComponent(seg) : undefined;
  } catch {
    return undefined;
  }
}

export interface LinkPreviewServiceOptions {
  fetcher: HttpFetcher;
  store: PreviewImageStore;
  hostCheck?: (
    hostname: string,
    opts?: { signal?: AbortSignal; timeoutMs?: number; url?: string },
  ) => Promise<void>;
  platforms?: PlatformResolver[];
  maxConcurrent?: number;
  maxQueueSize?: number;
  timeoutMs?: number;
  cacheTtlMs?: number;
  cacheMaxEntries?: number;
}

export class LinkPreviewService {
  private readonly fetcher: HttpFetcher;
  private readonly store: PreviewImageStore;
  private readonly hostCheck: (
    hostname: string,
    opts?: { signal?: AbortSignal; timeoutMs?: number; url?: string },
  ) => Promise<void>;
  private readonly platforms: PlatformResolver[];
  private readonly maxConcurrent: number;
  private readonly maxQueueSize: number;
  private readonly timeoutMs: number;
  private readonly cache: LinkPreviewCache;
  private active = 0;
  private readonly waitQueue: Array<{
    resolve: () => void;
    cleanup: () => void;
  }> = [];
  private inflight = new Map<string, Promise<LinkMetadata>>();

  constructor(options: LinkPreviewServiceOptions) {
    this.fetcher = options.fetcher;
    this.store = options.store;
    this.hostCheck = options.hostCheck ?? assertPublicHost;
    this.platforms = [...(options.platforms ?? [])];
    this.maxConcurrent = Math.max(1, options.maxConcurrent ?? 3);
    this.maxQueueSize = Math.max(0, options.maxQueueSize ?? 16);
    this.timeoutMs = options.timeoutMs ?? 25000;
    this.cache = new LinkPreviewCache({
      ttlMs: options.cacheTtlMs,
      maxEntries: options.cacheMaxEntries,
    });
  }

  registerPlatformResolver(resolver: PlatformResolver): void {
    this.platforms.unshift(resolver);
  }

  clearCache(): void {
    this.cache.clear();
  }

  async preview(rawUrl: string, opts?: { force?: boolean }): Promise<LinkMetadata> {
    const valid = singleLink(rawUrl);
    if (!valid) {
      throw Error("Invalid URL");
    }
    const force = opts?.force === true;
    if (!force) {
      const hit = this.cache.get(valid);
      if (hit) return hit;
    }

    const inflightKey = force ? `force:${valid}` : valid;
    const existing = this.inflight.get(inflightKey);
    if (existing) return existing;

    const job = this.runPreview(valid).finally(() => {
      this.inflight.delete(inflightKey);
    });
    this.inflight.set(inflightKey, job);
    return job;
  }

  private acquireSlot(signal: AbortSignal): Promise<void> {
    if (signal.aborted) {
      return Promise.reject(Error("网页解析超时"));
    }
    if (this.active < this.maxConcurrent) {
      this.active++;
      return Promise.resolve();
    }
    if (this.waitQueue.length >= this.maxQueueSize) {
      return Promise.reject(Error("并发解析数量已达上限"));
    }
    return new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        const idx = this.waitQueue.indexOf(entry);
        if (idx >= 0) {
          this.waitQueue.splice(idx, 1);
        }
        entry.cleanup();
        reject(Error("网页解析超时"));
      };
      const entry = {
        resolve: () => {
          entry.cleanup();
          resolve();
        },
        cleanup: () => {
          signal.removeEventListener("abort", onAbort);
        },
      };
      signal.addEventListener("abort", onAbort, { once: true });
      this.waitQueue.push(entry);
    });
  }

  private releaseSlot(): void {
    const next = this.waitQueue.shift();
    if (next) {
      next.resolve();
      return;
    }
    this.active = Math.max(0, this.active - 1);
  }

  private async runPreview(url: string): Promise<LinkMetadata> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const u = assertPublicUrl(url);
      const customPlatform = this.platforms.find((p) => p.match(u));

      if (!customPlatform) {
        const heavy = heavyPlatformOf(u);
        if (heavy) {
          const blocked: LinkMetadata = {
            ...unavailableLinkPreview(url),
            quality: "blocked",
            previewSource: `obsidian-platform-hook:${heavy}`,
            reason:
              "该平台需后续接入专用解析扩展；原网址已保存，可手动修改标题、简介与封面",
          };
          validateLink(blocked);
          return blocked;
        }
      }

      const controller = new AbortController();
      const deadlineMs = Date.now() + this.timeoutMs;
      const timeoutPromise = new Promise<never>((_, reject) => {
        timer = runtimeTimers.setTimeout(() => {
          controller.abort();
          reject(Error("网页解析超时"));
        }, this.timeoutMs);
      });

      const runTask = async (): Promise<LinkMetadata> => {
        await this.acquireSlot(controller.signal);
        try {
          if (controller.signal.aborted) {
            throw Error("网页解析超时");
          }
          if (customPlatform) {
            const ctx: PlatformResolveContext = {
              deadlineMs,
              signal: controller.signal,
              remainingBudget: () => Math.max(0, deadlineMs - Date.now()),
              safeFetch: (targetUrl, opts) =>
                this.safeFetchChecked(targetUrl, {
                  ...opts,
                  signal: opts.signal ?? controller.signal,
                }),
              savePreviewImages: (urls, imgOpts) =>
                this.savePreviewImages(urls, {
                  ...imgOpts,
                  signal: imgOpts.signal ?? controller.signal,
                }),
            };
            const res = await customPlatform.resolve(url, ctx);
            validateLink(res);
            return res;
          }
          return await this.fetchAndExtract(url, u, deadlineMs, controller.signal);
        } finally {
          this.releaseSlot();
        }
      };

      const meta = await Promise.race([runTask(), timeoutPromise]);
      this.cache.set(url, meta);
      return meta;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const fallback: LinkMetadata = {
        ...unavailableLinkPreview(url),
        quality: "blocked",
        previewSource: "obsidian-request-url:unavailable",
        reason: `网页解析失败或访问受限（${msg}）；原网址已保留，可手动编辑或稍后刷新预览`.slice(
          0,
          300,
        ),
      };
      validateLink(fallback);
      return fallback;
    } finally {
      if (timer) runtimeTimers.clearTimeout(timer);
    }
  }

  private async safeFetchChecked(targetUrl: string, opts: HttpFetchOptions): Promise<HttpFetchResponse> {
    const parsed = assertPublicUrl(targetUrl);
    await this.hostCheck(parsed.hostname, {
      signal: opts.signal,
      timeoutMs: Math.min(5000, Math.max(250, opts.timeoutMs)),
      url: parsed.href,
    });
    return this.fetcher(parsed.href, opts);
  }

  private async savePreviewImages(
    urls: string[],
    opts: SavePreviewImagesOptions,
  ): Promise<SavedPreviewImages> {
    const uniqueUrls = Array.from(new Set(urls)).slice(0, 4);
    const imageIds: string[] = [];
    let imageFailures = 0;
    if (uniqueUrls.length === 0) {
      return { imageIds, imageFailures };
    }

    const slots: Array<{ id?: string; failed: boolean }> = Array.from(
      { length: uniqueUrls.length },
      () => ({ failed: true }),
    );
    let cursor = 0;
    const concurrency = Math.min(3, uniqueUrls.length);
    await Promise.allSettled(
      Array.from({ length: concurrency }, async () => {
        while (cursor < uniqueUrls.length) {
          const idx = cursor++;
          const imgUrl = uniqueUrls[idx];
          const budget = Math.max(0, opts.deadlineMs - Date.now());
          if (opts.signal?.aborted || budget <= 50) {
            slots[idx] = { failed: true };
            continue;
          }
          try {
            const imgRes = await this.safeFetchChecked(imgUrl, {
              accept: "image/png,image/jpeg,image/webp,image/*;q=0.8",
              timeoutMs: Math.min(10000, budget),
              maxBytes: MAX_PREVIEW_IMAGE_BYTES,
              signal: opts.signal,
              userAgent: opts.userAgent,
              referer: opts.referer,
            });
            if (imgRes.status < 200 || imgRes.status >= 300) {
              throw Error(`图片 HTTP ${imgRes.status}`);
            }
            const mime = imageMime(imgRes.bytes);
            if (!mime) throw Error("非 PNG/JPEG/WebP 图片");
            const saved = await this.store.putPreviewImage(
              imgRes.bytes,
              inferImageFilename(imgUrl, mime, idx),
            );
            slots[idx] = { id: saved.id, failed: false };
          } catch {
            slots[idx] = { failed: true };
          }
        }
      }),
    );

    for (const slot of slots) {
      if (slot.id && !imageIds.includes(slot.id)) {
        imageIds.push(slot.id);
      } else if (slot.failed) {
        imageFailures++;
      }
    }
    return { imageIds, imageFailures };
  }

  private async fetchOembedSafe(
    endpoint: string,
    deadlineMs?: number,
    signal?: AbortSignal,
  ): Promise<SanitizedOembed | null> {
    try {
      const budget =
        deadlineMs !== undefined
          ? Math.max(250, deadlineMs - Date.now())
          : 6000;
      const res = await this.safeFetchChecked(endpoint, {
        accept: "application/json",
        timeoutMs: Math.min(6000, budget),
        maxBytes: MAX_OEMBED_BYTES,
        signal,
      });
      if (res.status < 200 || res.status >= 300) return null;
      const text = decodeBody(res.bytes, res.headers["content-type"]);
      return sanitizeOembed(JSON.parse(text));
    } catch {
      return null;
    }
  }

  private async fetchAndExtract(
    url: string,
    u: URL,
    deadlineMs: number,
    signal?: AbortSignal,
  ): Promise<LinkMetadata> {
    const provider = matchProvider(u);
    const remainingBudget = () => Math.max(0, deadlineMs - Date.now());

    // oEmbed fast path: a usable provider identity no longer waits for the full HTML body.
    const { page: pageSettled, oe: oembed } = await fetchPageWithOembed({
      provider,
      signal,
      fetchPage: (pageSignal) =>
        this.safeFetchChecked(u.href, {
          accept: "text/html,application/xhtml+xml,image/*;q=0.8,*/*;q=0.5",
          timeoutMs: Math.min(12000, Math.max(250, remainingBudget())),
          maxBytes: MAX_HTML_BYTES,
          truncateHtmlOnMaxBytes: true,
          stopAfterHead: true,
          signal: pageSignal,
        }),
      fetchOembed: (oeSignal) =>
        this.fetchOembedSafe(provider!.endpoint + encodeURIComponent(u.href), deadlineMs, oeSignal),
    });
    if (pageSettled?.status === "rejected" && pageSettled.reason instanceof UnsafeUrlError) {
      throw pageSettled.reason;
    }
    const pageRes = pageSettled?.status === "fulfilled" ? pageSettled.value : null;
    let oe = oembed;

    let pageOk = false;
    let finalUrl = url;
    let pageKind: "html" | "image" | "file" | null = null;
    let parsed: ReturnType<typeof parseHtml> | null = null;
    let htmlText = "";
    let directImageBytes: Uint8Array | null = null;
    let directFileContentType: string | undefined;

    if (pageRes) {
      if (pageRes.url) {
        assertPublicUrl(pageRes.url);
        finalUrl = singleLink(pageRes.url) ? pageRes.url : url;
      } else {
        finalUrl = url;
      }
      if (pageRes.status >= 200 && pageRes.status < 300) {
        pageOk = true;
        const ct = (pageRes.headers["content-type"] ?? "")
          .split(";")[0]
          .trim()
          .toLowerCase();
        const isAttachment = /attachment/i.test(
          pageRes.headers["content-disposition"] ?? "",
        );
        if (ct.startsWith("image/") && !isAttachment) {
          pageKind = "image";
          directImageBytes = pageRes.bytes;
        } else if (
          isAttachment ||
          (ct && ct !== "text/html" && ct !== "application/xhtml+xml")
        ) {
          pageKind = "file";
          directFileContentType = ct;
        } else {
          pageKind = "html";
          htmlText = decodeBody(pageRes.bytes, pageRes.headers["content-type"]);
          const blockedReason = detectHardBlock(htmlText, finalUrl);
          if (blockedReason) {
            const blockedHost = new URL(finalUrl).hostname.replace(/^www\./, "");
            return blockedPlatformResult({
              originalUrl: url,
              resolvedUrl: finalUrl,
              siteName: blockedHost,
              previewSource: "obsidian-request-url:blocked",
              reason: blockedReason,
            });
          }
          parsed = parseHtml(htmlText, finalUrl);
          if (!oe && parsed.oembedUrl && remainingBudget() > 250 && !signal?.aborted) {
            oe = await this.fetchOembedSafe(parsed.oembedUrl, deadlineMs, signal);
          }
        }
      }
    }

    if (!pageOk && !oe) {
      if (pageSettled?.status === "rejected") {
        throw pageSettled.reason;
      }
      if (pageRes && (pageRes.status < 200 || pageRes.status >= 300)) {
        throw Error(`HTTP ${pageRes.status}`);
      }
      throw Error("无法获取网页内容");
    }

    const host = new URL(finalUrl).hostname.replace(/^www\./, "");
    const oeFirst = Boolean(provider && oe);

    const fromPage = {
      title: parsed?.title,
      description: parsed?.description ?? (pageKind === "file" ? directFileContentType : undefined),
      siteName: parsed?.siteName,
      author: parsed?.author,
      images: (parsed?.images ?? []).map((i) => i.url),
    };
    const fromOe = oe
      ? {
          title: oe.title ?? (oe.text ? oe.authorName : undefined),
          description: oe.text,
          siteName: oe.providerName,
          author: oe.authorName,
          images: oe.thumbnail ? [oe.thumbnail.url] : [],
        }
      : {
          title: undefined,
          description: undefined,
          siteName: undefined,
          author: undefined,
          images: [] as string[],
        };

    const primary = oeFirst ? fromOe : fromPage;
    const secondary = oeFirst ? fromPage : fromOe;

    const rawTitle =
      primary.title ||
      secondary.title ||
      (pageKind && pageKind !== "html" ? fileNameFromUrl(finalUrl) : undefined) ||
      host;
    const rawSiteName = primary.siteName || secondary.siteName || host;
    const rawDescription = primary.description || secondary.description || "";
    const rawAuthor = primary.author || secondary.author;

    const candidateImageUrls = Array.from(
      new Set([...(primary.images.length ? primary.images : secondary.images)]),
    ).slice(0, 4);

    if (
      pageKind === "html" &&
      !oe &&
      !rawDescription &&
      candidateImageUrls.length === 0 &&
      rawTitle.toLowerCase() === host.toLowerCase()
    ) {
      const softBlocked = detectBlockedPage(htmlText, finalUrl);
      if (softBlocked) {
        return blockedPlatformResult({
          originalUrl: url,
          resolvedUrl: finalUrl,
          siteName: rawSiteName,
          previewSource: "obsidian-request-url:blocked",
          reason: softBlocked,
        });
      }
    }

    let imageIds: string[] = [];
    let imageFailures = 0;

    if (pageKind === "image" && directImageBytes) {
      try {
        if (directImageBytes.byteLength > MAX_PREVIEW_IMAGE_BYTES) {
          throw Error("图片超出 2 MiB 上限");
        }
        const mime = imageMime(directImageBytes);
        if (!mime) throw Error("不支持的图片格式");
        const saved = await this.store.putPreviewImage(
          directImageBytes,
          inferImageFilename(finalUrl, mime, 0),
        );
        imageIds.push(saved.id);
      } catch {
        imageFailures++;
      }
    } else if (candidateImageUrls.length > 0) {
      const saved = await this.savePreviewImages(candidateImageUrls, {
        deadlineMs,
        signal,
      });
      imageIds = saved.imageIds;
      imageFailures = saved.imageFailures;
    }

    const extractedImageCount =
      pageKind === "image" ? 1 : candidateImageUrls.length;
    const hasMeaningfulTitle =
      Boolean(rawTitle.trim()) && rawTitle.trim().toLowerCase() !== host.toLowerCase();
    const hasSubstance = Boolean(rawDescription.trim()) || imageIds.length > 0;
    const quality: LinkMetadata["quality"] =
      imageFailures > 0 || !hasMeaningfulTitle || !hasSubstance
        ? "partial"
        : "complete";

    const reasonParts: string[] = [];
    if (imageFailures > 0) {
      reasonParts.push(`${imageFailures}张图片未保存；已保存图片保留`);
    } else if (quality === "partial" && !hasSubstance) {
      reasonParts.push("网页未提供摘要或可用封面图");
    }

    const link: LinkMetadata = {
      schemaVersion: 2,
      originalUrl: url,
      resolvedUrl: finalUrl,
      title: rawTitle.trim().slice(0, 200),
      siteName: rawSiteName.trim().slice(0, 200),
      description: rawDescription.trim().slice(0, 2000),
      status: "ready",
      ...(reasonParts.length ? { reason: reasonParts.join("；").slice(0, 300) } : {}),
      ...(imageIds.length ? { coverId: imageIds[0], imageIds } : {}),
      ...(imageFailures ? { imageSaveFailures: imageFailures } : {}),
      ...(rawAuthor ? { author: rawAuthor.trim().slice(0, 200) } : {}),
      quality,
      previewSource: "obsidian-request-url",
      extractedImageCount,
      fetchedAt: new Date().toISOString(),
    };
    validateLink(link);
    return link;
  }
}
