import { validateLink, type LinkMetadata } from "../../../core/domain.ts";
import type { HttpFetchResponse, PlatformResolveContext, PlatformResolver } from "../link-preview.ts";
import { UnsafeUrlError, assertPublicUrl, decodeBody } from "../ssrf.ts";
import {
  blockedPlatformResult,
  cleanPlatformText,
  detectBlockedUrl,
  firstLineHeadline,
  normalizePublicImageUrl,
} from "./anti-bot.ts";

/**
 * Bilibili video resolver.
 *
 * The desktop video page answers anonymous non-browser clients with HTTP 412,
 * so metadata comes from the public, login-free `x/web-interface/view` JSON API.
 * Every request (short-link hops, API, cover CDN) goes through `ctx.safeFetch`
 * / `ctx.savePreviewImages`, i.e. the SSRF-guarded fetcher with per-hop host
 * checks; no verification, CAPTCHA or login gate is bypassed.
 */

export const BILIBILI_VIDEO_HOSTS = new Set([
  "bilibili.com",
  "www.bilibili.com",
  "m.bilibili.com",
]);
export const BILIBILI_SHORT_HOSTS = new Set(["b23.tv", "www.b23.tv"]);

export const BILIBILI_REFERER = "https://www.bilibili.com/";
const BILIBILI_API = "https://api.bilibili.com/x/web-interface/view";
const DESKTOP_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";
const MAX_API_BYTES = 512 * 1024;
const MAX_SHORT_HOP_BYTES = 256 * 1024;
const MAX_FOLLOWED_BYTES = 2 * 1024 * 1024;
const SITE_NAME = "哔哩哔哩";

export type BilibiliTarget =
  | { kind: "bvid"; id: string; page?: number }
  | { kind: "aid"; id: string; page?: number };

const BV_RE = /^BV1[0-9A-Za-z]{9}$/;

function readPage(url: URL): number | undefined {
  const p = Number(url.searchParams.get("p"));
  return Number.isSafeInteger(p) && p > 1 && p < 10000 ? p : undefined;
}

/** Parse `bilibili.com/video/BV…` or `/video/av…` (desktop + mobile) into a typed target. */
export function extractBilibiliTarget(url: URL): BilibiliTarget | null {
  if (!BILIBILI_VIDEO_HOSTS.has(url.hostname.toLowerCase())) return null;
  const m = /^\/video\/((?:BV|bv)[0-9A-Za-z]{10}|av\d{1,19})(?:\/|$)/i.exec(url.pathname);
  if (!m) return null;
  const raw = m[1];
  const page = readPage(url);
  if (/^av/i.test(raw)) {
    const id = raw.slice(2).replace(/^0+(?=\d)/, "");
    return id === "0" ? null : { kind: "aid", id, ...(page ? { page } : {}) };
  }
  const id = `BV${raw.slice(2)}`;
  return BV_RE.test(id) ? { kind: "bvid", id, ...(page ? { page } : {}) } : null;
}

export function isBilibiliUrl(url: URL): boolean {
  const host = url.hostname.toLowerCase();
  if (BILIBILI_SHORT_HOSTS.has(host)) return url.pathname.length > 1;
  return extractBilibiliTarget(url) !== null;
}

/** Bilibili serves `http://` covers; normalise to `https://` and keep SSRF rules. */
export function normalizeBilibiliCover(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().replace(/^http:\/\//i, "https://");
  return normalizePublicImageUrl(trimmed);
}

interface BilibiliViewData {
  bvid?: unknown;
  aid?: unknown;
  title?: unknown;
  desc?: unknown;
  pic?: unknown;
  owner?: { name?: unknown };
}

type ShortLinkResult = { target: BilibiliTarget | null; resolvedHref: string };

function targetFromBody(res: HttpFetchResponse): BilibiliTarget | null {
  // Some short-link responses are a 200 HTML page carrying the canonical link.
  const body = decodeBody(res.bytes, res.headers["content-type"]);
  const m = /https?:\/\/(?:www\.|m\.)?bilibili\.com\/video\/(?:BV[0-9A-Za-z]{10}|av\d{1,19})/i.exec(body);
  return m ? extractBilibiliTarget(new URL(m[0])) : null;
}

/**
 * Resolve `b23.tv` hop by hop without downloading the (412-guarded, large)
 * destination page. Every hop is re-validated by `assertPublicUrl` here and by
 * the SSRF host check inside `ctx.safeFetch`; leaving the Bilibili domain stops.
 */
async function followShortLink(inputUrl: URL, ctx: PlatformResolveContext): Promise<ShortLinkResult> {
  const fetchOpts = (followRedirects: boolean, maxBytes: number) => ({
    accept: "text/html,application/xhtml+xml,*/*;q=0.5",
    timeoutMs: Math.min(8000, Math.max(500, ctx.remainingBudget())),
    maxBytes,
    signal: ctx.signal,
    userAgent: DESKTOP_UA,
    ...(followRedirects ? {} : { followRedirects: false }),
  });
  let cur = inputUrl;
  try {
    for (let hop = 0; hop < 5; hop++) {
      const res = await ctx.safeFetch(cur.href, fetchOpts(false, MAX_SHORT_HOP_BYTES));
      const loc = res.headers.location;
      if (res.status >= 300 && res.status < 400 && loc) {
        const next = assertPublicUrl(new URL(loc, cur.href).href);
        const host = next.hostname.toLowerCase();
        const target = extractBilibiliTarget(next);
        if (target || (!BILIBILI_SHORT_HOSTS.has(host) && !BILIBILI_VIDEO_HOSTS.has(host))) {
          return { target, resolvedHref: next.href };
        }
        cur = next;
        continue;
      }
      return { target: extractBilibiliTarget(cur) ?? targetFromBody(res), resolvedHref: cur.href };
    }
    return { target: null, resolvedHref: cur.href };
  } catch (err) {
    if (err instanceof UnsafeUrlError || ctx.signal.aborted) throw err;
  }
  // Runtimes that cannot disable redirects: let the fetcher follow them (it
  // re-checks every hop) and read the final URL.
  const res = await ctx.safeFetch(inputUrl.href, fetchOpts(true, MAX_FOLLOWED_BYTES));
  const resolvedHref = assertPublicUrl(res.url || inputUrl.href).href;
  const resolved = new URL(resolvedHref);
  const target =
    extractBilibiliTarget(resolved) ??
    (BILIBILI_SHORT_HOSTS.has(resolved.hostname.toLowerCase()) ? targetFromBody(res) : null);
  return { target, resolvedHref };
}

function canonicalOf(bvid: string, page?: number): string {
  return `https://www.bilibili.com/video/${bvid}/${page ? `?p=${page}` : ""}`;
}

export function createBilibiliResolver(): PlatformResolver {
  return {
    name: "bilibili",
    match: isBilibiliUrl,
    async resolve(rawUrl, ctx): Promise<LinkMetadata> {
      const blocked = (
        reason: string,
        opts?: { resolvedUrl?: string; previewSource?: string; targetId?: string },
      ) =>
        blockedPlatformResult({
          originalUrl: rawUrl,
          siteName: SITE_NAME,
          previewSource: opts?.previewSource ?? "obsidian-platform:bilibili-blocked",
          reason,
          ...(opts?.resolvedUrl ? { resolvedUrl: opts.resolvedUrl } : {}),
          ...(opts?.targetId ? { targetId: opts.targetId } : {}),
        });

      const inputUrl = new URL(rawUrl);
      let target = extractBilibiliTarget(inputUrl);
      if (!target) {
        let hop: Awaited<ReturnType<typeof followShortLink>>;
        try {
          hop = await followShortLink(inputUrl, ctx);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          return blocked(`B站短链解析失败（${msg}）；原链接已保留`.slice(0, 300));
        }
        const hopBlocked = detectBlockedUrl(new URL(hop.resolvedHref));
        if (hopBlocked || !hop.target) {
          return blocked(
            hopBlocked || "B站短链未指向公开视频页面（可能是直播、番剧或需登录内容）；原链接已保留",
            { resolvedUrl: hop.resolvedHref },
          );
        }
        target = hop.target;
      }

      const query = target.kind === "bvid" ? `bvid=${target.id}` : `aid=${target.id}`;
      const provisionalId = `bilibili:${target.kind === "bvid" ? target.id : `av${target.id}`}`;
      const provisionalUrl =
        target.kind === "bvid"
          ? canonicalOf(target.id, target.page)
          : `https://www.bilibili.com/video/av${target.id}/`;

      let data: BilibiliViewData | null = null;
      let apiFailure = "";
      try {
        const res = await ctx.safeFetch(`${BILIBILI_API}?${query}`, {
          accept: "application/json",
          timeoutMs: Math.min(10000, Math.max(500, ctx.remainingBudget())),
          maxBytes: MAX_API_BYTES,
          signal: ctx.signal,
          userAgent: DESKTOP_UA,
          referer: BILIBILI_REFERER,
        });
        if (res.status < 200 || res.status >= 300) {
          apiFailure =
            res.status === 412
              ? "B站接口限流 (HTTP 412)，未绕过风控（若开启了全局代理，请将 B 站切回直连分流后刷新）；原链接已保留，可稍后刷新预览"
              : res.status === 429
                ? `B站接口限流 (HTTP ${res.status})，未绕过风控；原链接已保留，可稍后刷新预览`
                : `B站接口请求失败 (HTTP ${res.status})；原链接已保留`;
        } else {
          const json = JSON.parse(decodeBody(res.bytes, res.headers["content-type"])) as {
            code?: unknown;
            message?: unknown;
            data?: BilibiliViewData;
          };
          if (json.code === 0 && json.data && typeof json.data === "object") {
            data = json.data;
          } else if (json.code === -412 || json.code === -509 || json.code === -799) {
            apiFailure = "B站接口触发频率限制，未绕过风控；原链接已保留，可稍后刷新预览";
          } else if (json.code === -404 || json.code === 62002 || json.code === 62004 || json.code === 62012) {
            apiFailure = "B站视频不存在、已删除或仅登录可见；原链接已保留";
          } else {
            const msg = cleanPlatformText(json.message, 80);
            const code = typeof json.code === "number" || typeof json.code === "string" ? json.code : "unknown";
            apiFailure = `B站接口返回错误（${code}${msg ? ` ${msg}` : ""}）；原链接已保留`;
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        apiFailure = `B站接口解析失败（${msg}）；原链接已保留`;
      }

      if (!data) {
        return blocked(apiFailure.slice(0, 300), {
          resolvedUrl: provisionalUrl,
          targetId: provisionalId,
        });
      }

      const bvid = typeof data.bvid === "string" && BV_RE.test(data.bvid) ? data.bvid : "";
      const aid =
        typeof data.aid === "number" || typeof data.aid === "string" ? String(data.aid) : "";
      const identityOk =
        target.kind === "bvid" ? bvid === target.id : aid === target.id;
      if (!identityOk) {
        return blocked("B站接口返回的视频身份与链接不一致；原链接已保留", {
          resolvedUrl: provisionalUrl,
          previewSource: "obsidian-platform:bilibili-mismatch",
          targetId: provisionalId,
        });
      }

      const canonicalUrl = bvid ? canonicalOf(bvid, target.page) : provisionalUrl;
      const targetId = bvid ? `bilibili:${bvid}` : provisionalId;
      const rawDesc = cleanPlatformText(data.desc, 2000);
      const description = rawDesc === "-" ? "" : rawDesc;
      const title =
        cleanPlatformText(data.title, 200) || firstLineHeadline(description, 120) || "哔哩哔哩视频";
      const author = cleanPlatformText(data.owner?.name, 200);
      const cover = normalizeBilibiliCover(data.pic);
      const candidateImages = cover ? [cover] : [];

      const { imageIds, imageFailures } = await ctx.savePreviewImages(candidateImages, {
        deadlineMs: ctx.deadlineMs,
        signal: ctx.signal,
        userAgent: DESKTOP_UA,
        referer: BILIBILI_REFERER,
      });

      const quality: LinkMetadata["quality"] =
        imageFailures > 0 || imageIds.length === 0 ? "partial" : "complete";
      const reason =
        imageFailures > 0
          ? `${imageFailures}张图片未保存；已保存图片保留`
          : imageIds.length === 0
            ? "B站未提供可保存的公开封面图"
            : "";

      const link: LinkMetadata = {
        schemaVersion: 2,
        originalUrl: rawUrl,
        resolvedUrl: canonicalUrl,
        title,
        siteName: SITE_NAME,
        description,
        status: "ready",
        ...(reason ? { reason } : {}),
        ...(imageIds.length ? { coverId: imageIds[0], imageIds } : {}),
        ...(imageFailures ? { imageSaveFailures: imageFailures } : {}),
        ...(author ? { author } : {}),
        quality,
        previewSource: "obsidian-platform:bilibili",
        targetId,
        extractedImageCount: candidateImages.length,
        fetchedAt: new Date().toISOString(),
      };
      validateLink(link);
      return link;
    },
  };
}
