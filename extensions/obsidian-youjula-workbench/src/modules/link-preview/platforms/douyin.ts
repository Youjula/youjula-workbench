import { validateLink, type LinkMetadata } from "../../../core/domain.ts";
import { parseHtml } from "../../../core/link-card.ts";
import type { HttpFetchResponse, PlatformResolver } from "../link-preview.ts";
import { UnsafeUrlError, assertPublicUrl, decodeBody } from "../ssrf.ts";
import {
  DOUYIN_HOSTS,
  MOBILE_SAFARI_UA,
  blockedPlatformResult,
  cleanPlatformText,
  detectBlockedPage,
  detectBlockedUrl,
  detectHardBlock,
  extractScriptAssignment,
  firstLineHeadline,
  matchesPlatformId,
  normalizePublicImageUrl,
  parseStateJson,
} from "./anti-bot.ts";

const MAX_HTML_BYTES = 2 * 1024 * 1024;
const DOUYIN_MOBILE_REFERER = "https://www.iesdouyin.com/";
const DOUYIN_DESKTOP_REFERER = "https://www.douyin.com/";

export interface DouyinTarget {
  kind: "video" | "note";
  id: string;
}

export interface DouyinHydratedDetail {
  status: "ok" | "partial" | "blocked" | "error";
  awemeId?: string;
  title?: string;
  description?: string;
  author?: string;
  imageUrls?: string[];
  reason?: string;
}

export type DouyinBrowserFallback = (
  target: DouyinTarget,
  opts: { signal?: AbortSignal; timeoutMs: number },
) => Promise<DouyinHydratedDetail | null>;

export interface DouyinResolverOptions {
  browserFallback?: DouyinBrowserFallback;
}

export function isDouyinHost(url: URL): boolean {
  return DOUYIN_HOSTS.has(url.hostname.toLowerCase());
}

export function extractDouyinTarget(url: URL): DouyinTarget | null {
  if (!isDouyinHost(url)) return null;
  const pathMatch = /\/(?:share\/)?(video|note|slides)\/(\d{1,24})(?:\/|$)/i.exec(url.pathname);
  if (pathMatch) {
    return { kind: pathMatch[1].toLowerCase() === "video" ? "video" : "note", id: pathMatch[2] };
  }
  const modalId = url.searchParams.get("modal_id")?.trim() ?? "";
  return /^\d{1,24}$/.test(modalId) ? { kind: "video", id: modalId } : null;
}

interface DouyinRouterItem {
  aweme_id?: unknown;
  desc?: unknown;
  author?: { nickname?: unknown };
  video?: { cover?: { url_list?: unknown[] }; origin_cover?: { url_list?: unknown[] } };
  images?: Array<{ url_list?: unknown[]; download_url_list?: unknown[] }>;
}

interface DouyinExtractedState {
  rawTitle: string;
  rawDescription: string;
  rawAuthor: string;
  candidateImages: string[];
  truncatedWarning: boolean;
  usedDesktopBrowserImages: boolean;
}

function locateDouyinItem(routerData: unknown): { item: DouyinRouterItem | null; notice?: string } {
  if (!routerData || typeof routerData !== "object") return { item: null };
  const loaderData = (routerData as { loaderData?: unknown }).loaderData;
  if (!loaderData || typeof loaderData !== "object") return { item: null };

  let notice: string | undefined;
  for (const val of Object.values(loaderData as Record<string, unknown>)) {
    if (!val || typeof val !== "object") continue;
    const rec = val as Record<string, unknown>;
    const videoInfo = rec.videoInfoRes as
      | { item_list?: DouyinRouterItem[]; filter_list?: Array<{ notice?: unknown; detail_msg?: unknown }> }
      | undefined;
    const item =
      videoInfo?.item_list?.[0] ??
      (rec.item_list as DouyinRouterItem[] | undefined)?.[0] ??
      (rec.aweme_detail as DouyinRouterItem | undefined) ??
      null;
    if (item && typeof item === "object") return { item };
    const filtered = videoInfo?.filter_list?.[0];
    if (filtered && !notice) {
      notice = cleanPlatformText(filtered.notice ?? filtered.detail_msg, 200) || undefined;
    }
  }
  return { item: null, notice };
}

function resolveDouyinRedirectTarget(html: string, finalUrl: string): DouyinTarget | null {
  if (URL.canParse(finalUrl)) {
    const direct = extractDouyinTarget(new URL(finalUrl));
    if (direct) return direct;
  }
  const embedded = /https?:\/\/(?:www\.)?(?:iesdouyin|douyin)\.com\/(?:share\/)?(video|note|slides)\/(\d{1,24})/i.exec(html);
  if (!embedded) return null;
  return { kind: embedded[1].toLowerCase() === "video" ? "video" : "note", id: embedded[2] };
}

function normalizeCandidateImages(urls: unknown[], kind: DouyinTarget["kind"]): string[] {
  const cleaned = Array.from(new Set(urls.map(normalizePublicImageUrl).filter((u): u is string => Boolean(u))));
  return kind === "note" ? cleaned.slice(0, 4) : cleaned.slice(0, 1);
}

function extractTtwidCookie(setCookieHeader?: string): string | null {
  if (!setCookieHeader) return null;
  for (let i = 0; i < setCookieHeader.length; i++) {
    const code = setCookieHeader.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return null;
  }
  const match = /(?:^|[;,\s])ttwid=([^;,\s\r\n]{8,512})/.exec(setCookieHeader);
  if (!match) return null;
  return `ttwid=${match[1]}`;
}

function extractItemFields(item: DouyinRouterItem) {
  const actualId = item.aweme_id;
  const desc = cleanPlatformText(item.desc, 2000);
  const title = firstLineHeadline(desc, 200) || (desc ? desc.slice(0, 200) : "");
  const author = cleanPlatformText(item.author?.nickname, 200);
  const images =
    Array.isArray(item.images) && item.images.length > 0
      ? normalizeCandidateImages(item.images.map((i) => i?.url_list?.[0] ?? i?.download_url_list?.[0]), "note")
      : normalizeCandidateImages([item.video?.cover?.url_list?.[0], item.video?.origin_cover?.url_list?.[0]], "video");
  return { actualId, desc, title, author, images, truncated: /版本过低|升级.*版本/.test(desc) };
}

function mergeEnrichedFields(
  state: DouyinExtractedState,
  fields: { title: string; desc: string; author: string; images: string[]; truncated: boolean },
): boolean {
  if (!fields.title && !fields.desc && !fields.author && fields.images.length === 0) return false;
  if (fields.title) state.rawTitle = fields.title;
  if (fields.desc) state.rawDescription = fields.desc;
  if (fields.author) state.rawAuthor = fields.author;
  if (fields.images.length > 0) {
    state.candidateImages = fields.images;
    state.usedDesktopBrowserImages = true;
  }
  state.truncatedWarning = state.truncatedWarning || fields.truncated;
  return true;
}

export function createDouyinResolver(options?: DouyinResolverOptions): PlatformResolver {
  return {
    name: "douyin",
    match: isDouyinHost,
    async resolve(rawUrl, ctx): Promise<LinkMetadata> {
      const blocked = (
        reason: string,
        opts?: { resolvedUrl?: string; previewSource?: string; targetId?: string },
      ) =>
        blockedPlatformResult({
          originalUrl: rawUrl,
          siteName: "抖音",
          previewSource: opts?.previewSource ?? "obsidian-platform:douyin-blocked",
          reason,
          ...(opts?.resolvedUrl ? { resolvedUrl: opts.resolvedUrl } : {}),
          ...(opts?.targetId ? { targetId: opts.targetId } : {}),
        });
      // Transport failures keep the 抖音 identity and surface the underlying error; SSRF/abort still propagate.
      const networkBlocked = (err: unknown, stage: string, opts?: { resolvedUrl?: string; targetId?: string }) => {
        if (err instanceof UnsafeUrlError || ctx.signal.aborted) throw err;
        const msg = err instanceof Error ? err.message : String(err);
        return blocked(`抖音${stage}网络请求失败（${msg}）；原链接已保留，可稍后刷新预览`, opts);
      };

      const inputUrl = new URL(rawUrl);
      const inputBlocked = detectBlockedUrl(inputUrl);
      if (inputBlocked) return blocked(inputBlocked);

      let target = extractDouyinTarget(inputUrl);
      let preloadedShare: { html: string; res: HttpFetchResponse } | null = null;

      if (!target) {
        let curHref = inputUrl.href;
        for (let hop = 0; hop < 5 && !target; hop++) {
          let hopRes: HttpFetchResponse;
          try {
            hopRes = await ctx.safeFetch(curHref, {
              accept: "text/html,application/xhtml+xml,*/*;q=0.5",
              timeoutMs: Math.min(8000, Math.max(500, ctx.remainingBudget())),
              maxBytes: MAX_HTML_BYTES,
              signal: ctx.signal,
              userAgent: MOBILE_SAFARI_UA,
              followRedirects: false,
            });
          } catch (err) {
            return networkBlocked(err, "短链");
          }
          if (hopRes.status >= 300 && hopRes.status < 400 && hopRes.headers.location) {
            const nextUrl = assertPublicUrl(new URL(hopRes.headers.location, curHref).href);
            const hopBlocked = detectBlockedUrl(nextUrl);
            if (hopBlocked || !isDouyinHost(nextUrl)) {
              return blocked(hopBlocked || "抖音短链跳转到登录或非作品页面，未绕过验证；原链接已保留", {
                resolvedUrl: nextUrl.href,
              });
            }
            target = extractDouyinTarget(nextUrl);
            curHref = nextUrl.href;
            continue;
          }
          const bodyText = decodeBody(hopRes.bytes, hopRes.headers["content-type"]);
          const resolvedHref = hopRes.url || curHref;
          target = resolveDouyinRedirectTarget(bodyText, resolvedHref);
          if (!target) {
            const hopBlockReason = detectBlockedPage(bodyText, resolvedHref);
            if (hopBlockReason) return blocked(hopBlockReason, { resolvedUrl: resolvedHref });
          }
          if (target && resolvedHref.includes("iesdouyin.com/share/") && hopRes.status >= 200 && hopRes.status < 300) {
            preloadedShare = { html: bodyText, res: hopRes };
          }
          break;
        }
      }

      if (!target) return blocked("未能从抖音短链解析出作品编号（可能遇到登录或验证页）；原链接已保留");

      const shareUrl = `https://www.iesdouyin.com/share/${target.kind}/${target.id}/`;
      const canonicalUrl = `https://www.douyin.com/${target.kind}/${target.id}`;
      const targetId = `douyin:${target.id}`;

      let shareRes: HttpFetchResponse;
      try {
        shareRes = preloadedShare
          ? preloadedShare.res
          : await ctx.safeFetch(shareUrl, {
              accept: "text/html,application/xhtml+xml,*/*;q=0.5",
              timeoutMs: Math.min(12000, Math.max(500, ctx.remainingBudget())),
              maxBytes: MAX_HTML_BYTES,
              signal: ctx.signal,
              userAgent: MOBILE_SAFARI_UA,
            });
      } catch (err) {
        return networkBlocked(err, "分享页", { resolvedUrl: canonicalUrl, targetId });
      }
      const html = preloadedShare ? preloadedShare.html : decodeBody(shareRes.bytes, shareRes.headers["content-type"]);
      const finalShareHref = shareRes.url || shareUrl;

      if (shareRes.status < 200 || shareRes.status >= 300) {
        const restricted = [401, 403, 429].includes(shareRes.status);
        const hardBlocked = detectHardBlock(html, finalShareHref);
        return blocked(
          hardBlocked ||
            (restricted
              ? `抖音返回访问限制 (HTTP ${shareRes.status})，未绕过验证；原链接已保留`
              : `抖音分享页请求失败 (HTTP ${shareRes.status})；原链接已保留`),
          { resolvedUrl: canonicalUrl, targetId },
        );
      }

      const acc: DouyinExtractedState = {
        rawTitle: "",
        rawDescription: "",
        rawAuthor: "",
        candidateImages: [],
        truncatedWarning: false,
        usedDesktopBrowserImages: false,
      };
      let filterNotice: string | undefined;

      const routerText = extractScriptAssignment(html, /window\._ROUTER_DATA\s*=\s*/i);
      if (routerText) {
        try {
          const located = locateDouyinItem(parseStateJson(routerText));
          filterNotice = located.notice;
          if (located.item) {
            const fields = extractItemFields(located.item);
            if (!matchesPlatformId(fields.actualId, target.id)) {
              return blocked("抖音返回作品编号与链接不一致；原链接已保留", {
                resolvedUrl: canonicalUrl,
                previewSource: "obsidian-platform:douyin-mismatch",
                targetId,
              });
            }
            acc.truncatedWarning = fields.truncated;
            acc.rawDescription = fields.desc;
            acc.rawTitle = fields.title;
            acc.rawAuthor = fields.author;
            acc.candidateImages = fields.images;
          }
        } catch {
          // Incomplete router state falls back to the page metadata below.
        }
      }

      if (!acc.rawTitle && acc.candidateImages.length === 0) {
        const softBlocked = detectBlockedPage(html, finalShareHref);
        if (softBlocked) return blocked(softBlocked, { resolvedUrl: canonicalUrl, targetId });
        const og = parseHtml(html, finalShareHref);
        const ogTitle = cleanPlatformText(og.title, 200);
        const ogDesc = cleanPlatformText(og.description, 2000);
        const meaningfulOgTitle =
          Boolean(ogTitle) && !/^(?:抖音|抖音\s*-\s*记录美好生活|iesdouyin\.com)$/i.test(ogTitle);
        const ogImgs = normalizeCandidateImages(og.images.map((i) => i.url), target.kind);
        if (meaningfulOgTitle || ogImgs.length > 0) {
          acc.rawTitle = meaningfulOgTitle ? ogTitle : firstLineHeadline(ogDesc, 120) || "抖音作品";
          acc.rawDescription = ogDesc;
          acc.rawAuthor = cleanPlatformText(og.author, 200);
          acc.candidateImages = ogImgs;
        }
      }

      let usedHttpDetail = false;
      let usedBrowserFallback = false;
      let browserPartial = false;
      let detailBlockedReason = "";
      let browserBlockedReason = "";

      const ttwidCookie = extractTtwidCookie(shareRes.headers["set-cookie"]);
      if (
        ttwidCookie &&
        !filterNotice &&
        (acc.candidateImages.length === 0 || !acc.rawAuthor) &&
        !ctx.signal.aborted &&
        ctx.remainingBudget() > 2500
      ) {
        const detailUrl = `https://www.douyin.com/aweme/v1/web/aweme/detail?aweme_id=${target.id}&device_platform=webapp&aid=6383&channel=channel_pc_web`;
        try {
          const detailRes = await ctx.safeFetch(detailUrl, {
            accept: "application/json, text/plain, */*",
            timeoutMs: Math.min(6000, Math.max(500, ctx.remainingBudget() - 1500)),
            maxBytes: MAX_HTML_BYTES,
            signal: ctx.signal,
            referer: canonicalUrl,
            cookie: ttwidCookie,
            followRedirects: false,
          });
          if (detailRes.status >= 300 && detailRes.status < 400 && detailRes.headers.location) {
            const redirBlocked = detectBlockedUrl(new URL(detailRes.headers.location, detailUrl));
            if (redirBlocked) detailBlockedReason = redirBlocked;
          } else if ([401, 403, 429].includes(detailRes.status)) {
            detailBlockedReason = `抖音详情接口返回访问限制 (HTTP ${detailRes.status})，未绕过验证`;
          } else if (detailRes.status === 200 && detailRes.bytes.byteLength > 0) {
            const detailText = decodeBody(detailRes.bytes, detailRes.headers["content-type"]);
            let item: DouyinRouterItem | undefined;
            try {
              item = (JSON.parse(detailText) as { aweme_detail?: DouyinRouterItem })?.aweme_detail;
            } catch {
              // A non-JSON response may be a login or verification page. Check it below.
            }
            if (item && typeof item === "object") {
              const fields = extractItemFields(item);
              if (matchesPlatformId(fields.actualId, target.id)) {
                if (mergeEnrichedFields(acc, fields)) usedHttpDetail = true;
              }
            } else {
              const hardBlocked = detectHardBlock(detailText, detailUrl);
              if (hardBlocked) detailBlockedReason = hardBlocked;
            }
          }
        } catch {
          // The detail endpoint is optional. Keep any metadata from the share page.
        }
      }

      const needsBrowserFallback =
        Boolean(options?.browserFallback) &&
        !filterNotice &&
        !detailBlockedReason &&
        (acc.candidateImages.length === 0 || !acc.rawAuthor) &&
        !ctx.signal.aborted &&
        ctx.remainingBudget() > 4000;

      if (needsBrowserFallback && options?.browserFallback) {
        const fbTimeout = Math.min(18000, Math.max(1000, ctx.remainingBudget() - 2500));
        let fb: DouyinHydratedDetail | null = null;
        try {
          fb = await options.browserFallback(target, { signal: ctx.signal, timeoutMs: fbTimeout });
        } catch {
          fb = null;
        }

        if (fb && (fb.status === "ok" || fb.status === "partial")) {
          const fbId = fb.awemeId ? String(fb.awemeId) : "";
          if (!fbId || fbId === target.id) {
            const fbDesc = cleanPlatformText(fb.description, 2000);
            const fbTitle = cleanPlatformText(fb.title, 200) || firstLineHeadline(fbDesc, 200) || fbDesc.slice(0, 200);
            const fbAuthor = cleanPlatformText(fb.author, 200);
            const fbImgs = normalizeCandidateImages(fb.imageUrls ?? [], target.kind);
            if (mergeEnrichedFields(acc, {
              title: fbTitle,
              desc: fbDesc,
              author: fbAuthor,
              images: fbImgs,
              truncated: /版本过低|升级.*版本/.test(fbDesc),
            })) {
              usedBrowserFallback = true;
              browserPartial = fb.status === "partial";
            }
          }
        } else if (fb?.status === "blocked") {
          browserBlockedReason = cleanPlatformText(fb.reason, 240) || "抖音详情页触发安全验证或登录限制，未绕过";
        }
      }

      const blockedReason = detailBlockedReason || browserBlockedReason;
      if (!acc.rawTitle && acc.candidateImages.length === 0) {
        if (blockedReason) return blocked(`${blockedReason}；原链接已保留`, { resolvedUrl: canonicalUrl, targetId });
        return blocked(
          filterNotice
            ? `抖音作品不可用（${filterNotice}）；原链接已保留`
            : "抖音公开分享页未返回元数据（可能仅返回空前端壳）；原链接已保留，可手动编辑",
          { resolvedUrl: canonicalUrl, previewSource: "obsidian-platform:douyin-shell", targetId },
        );
      }

      const { imageIds, imageFailures } = await ctx.savePreviewImages(acc.candidateImages, {
        deadlineMs: ctx.deadlineMs,
        signal: ctx.signal,
        ...(acc.usedDesktopBrowserImages
          ? { referer: DOUYIN_DESKTOP_REFERER }
          : { userAgent: MOBILE_SAFARI_UA, referer: DOUYIN_MOBILE_REFERER }),
      });

      const finalTitle = acc.rawTitle || (acc.rawAuthor ? `${acc.rawAuthor}的抖音作品` : "抖音作品");
      const quality: LinkMetadata["quality"] =
        imageFailures > 0 || acc.truncatedWarning || browserPartial || !acc.rawTitle || imageIds.length === 0
          ? "partial"
          : "complete";

      const reasonParts: string[] = [];
      if (imageFailures > 0) {
        reasonParts.push(`${imageFailures}张封面未保存；已保存图片保留`);
      } else if (acc.truncatedWarning) {
        reasonParts.push("抖音返回摘要可能受页面版本提示截断");
      } else if (imageIds.length === 0) {
        reasonParts.push(
          blockedReason ? "抖音详情页触发安全验证，未绕过；已保留基础标题，可手动补封面" : "抖音未提供可保存的公开封面图",
        );
      }

      const link: LinkMetadata = {
        schemaVersion: 2,
        originalUrl: rawUrl,
        resolvedUrl: canonicalUrl,
        title: finalTitle.slice(0, 200),
        siteName: "抖音",
        description: acc.rawDescription,
        status: "ready",
        ...(reasonParts.length ? { reason: reasonParts.join("；").slice(0, 300) } : {}),
        ...(imageIds.length ? { coverId: imageIds[0], imageIds } : {}),
        ...(imageFailures ? { imageSaveFailures: imageFailures } : {}),
        ...(acc.rawAuthor ? { author: acc.rawAuthor } : {}),
        quality,
        previewSource: usedBrowserFallback
          ? "obsidian-platform:douyin-browser"
          : usedHttpDetail
            ? "obsidian-platform:douyin-http"
            : "obsidian-platform:douyin",
        targetId,
        extractedImageCount: acc.candidateImages.length,
        fetchedAt: new Date().toISOString(),
      };
      validateLink(link);
      return link;
    },
  };
}
