import { singleLink, validateLink, type LinkMetadata } from "../../../core/domain.ts";
import { parseHtml } from "../../../core/link-card.ts";
import type { PlatformResolveContext, PlatformResolver } from "../link-preview.ts";
import { assertPublicUrl, decodeBody } from "../ssrf.ts";
import { cleanPlatformText, normalizePublicImageUrl } from "./anti-bot.ts";

/**
 * en/zh Wikipedia article pages often ship no `og:description` (and sometimes no
 * `og:image`). This resolver keeps the regular HTML extraction and fills only
 * the missing summary / thumbnail from the public REST summary API
 * (`/api/rest_v1/page/summary/<title>`) on the same wiki host. All requests go
 * through `ctx.safeFetch` / `ctx.savePreviewImages` (SSRF-guarded fetcher).
 */

const WIKI_HOST_RE = /^(en|zh)(?:\.m)?\.wikipedia\.org$/i;
const MAX_HTML_BYTES = 2 * 1024 * 1024;
const MAX_SUMMARY_BYTES = 256 * 1024;

export function extractWikipediaTitle(url: URL): { lang: string; title: string } | null {
  const host = WIKI_HOST_RE.exec(url.hostname);
  if (!host || !url.pathname.startsWith("/wiki/")) return null;
  let title: string;
  try {
    title = decodeURIComponent(url.pathname.slice(6));
  } catch {
    return null;
  }
  title = title.trim();
  if (!title || title.length > 255 || /[^\u0020-\uffff]/.test(title) || title.includes("#")) return null;
  return { lang: host[1].toLowerCase(), title };
}

type WikiSummary = { title?: string; extract?: string; image?: string };

async function fetchSummary(
  lang: string,
  title: string,
  ctx: PlatformResolveContext,
): Promise<WikiSummary | null> {
  try {
    const api = `https://${lang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, "_"))}`;
    const res = await ctx.safeFetch(api, {
      accept: "application/json",
      timeoutMs: Math.min(6000, Math.max(250, ctx.remainingBudget())),
      maxBytes: MAX_SUMMARY_BYTES,
      signal: ctx.signal,
    });
    if (res.status < 200 || res.status >= 300) return null;
    const json = JSON.parse(decodeBody(res.bytes, res.headers["content-type"])) as {
      title?: unknown;
      extract?: unknown;
      thumbnail?: { source?: unknown };
      originalimage?: { source?: unknown };
    };
    const image =
      normalizePublicImageUrl(json.thumbnail?.source) ??
      normalizePublicImageUrl(json.originalimage?.source) ??
      undefined;
    return {
      title: cleanPlatformText(json.title, 200) || undefined,
      extract: cleanPlatformText(json.extract, 2000) || undefined,
      ...(image ? { image } : {}),
    };
  } catch {
    return null;
  }
}

export function createWikipediaResolver(): PlatformResolver {
  return {
    name: "wikipedia",
    match: (url) => extractWikipediaTitle(url) !== null,
    async resolve(rawUrl, ctx): Promise<LinkMetadata> {
      const target = extractWikipediaTitle(new URL(rawUrl))!;
      let finalUrl = rawUrl;
      let parsed: ReturnType<typeof parseHtml> | null = null;
      let pageError: unknown = null;
      try {
        const res = await ctx.safeFetch(rawUrl, {
          accept: "text/html,application/xhtml+xml,*/*;q=0.5",
          timeoutMs: Math.min(12000, Math.max(250, ctx.remainingBudget())),
          maxBytes: MAX_HTML_BYTES,
          signal: ctx.signal,
        });
        if (res.url && singleLink(res.url)) finalUrl = assertPublicUrl(res.url).href;
        if (res.status >= 200 && res.status < 300) {
          parsed = parseHtml(decodeBody(res.bytes, res.headers["content-type"]), finalUrl);
        } else {
          pageError = Error(`HTTP ${res.status}`);
        }
      } catch (err) {
        pageError = err;
      }
      const pageImages = (parsed?.images ?? [])
        .map((i) => normalizePublicImageUrl(i.url))
        .filter((u): u is string => Boolean(u));
      const needSummary = !parsed?.description || pageImages.length === 0;
      const summary = needSummary ? await fetchSummary(target.lang, target.title, ctx) : null;
      if (!parsed && !summary) {
        throw pageError instanceof Error ? pageError : Error("无法获取网页内容");
      }

      const host = new URL(finalUrl).hostname.replace(/^www\./, "");
      const title = (parsed?.title || summary?.title || target.title).trim().slice(0, 200);
      const description = (parsed?.description || summary?.extract || "").trim().slice(0, 2000);
      const candidateImages = (pageImages.length ? pageImages : summary?.image ? [summary.image] : []).slice(0, 4);
      const { imageIds, imageFailures } = await ctx.savePreviewImages(candidateImages, {
        deadlineMs: ctx.deadlineMs,
        signal: ctx.signal,
      });
      const hasSubstance = Boolean(description) || imageIds.length > 0;
      const quality: LinkMetadata["quality"] =
        imageFailures > 0 || !hasSubstance ? "partial" : "complete";
      const reason =
        imageFailures > 0
          ? `${imageFailures}张图片未保存；已保存图片保留`
          : !hasSubstance
            ? "网页未提供摘要或可用封面图"
            : "";
      const link: LinkMetadata = {
        schemaVersion: 2,
        originalUrl: rawUrl,
        resolvedUrl: finalUrl,
        title,
        siteName: (parsed?.siteName || (target.lang === "zh" ? "维基百科" : "Wikipedia") || host).slice(0, 200),
        description,
        status: "ready",
        ...(reason ? { reason } : {}),
        ...(imageIds.length ? { coverId: imageIds[0], imageIds } : {}),
        ...(imageFailures ? { imageSaveFailures: imageFailures } : {}),
        ...(parsed?.author ? { author: parsed.author.trim().slice(0, 200) } : {}),
        quality,
        previewSource: summary ? "obsidian-platform:wikipedia-summary" : "obsidian-platform:wikipedia",
        extractedImageCount: candidateImages.length,
        fetchedAt: new Date().toISOString(),
      };
      validateLink(link);
      return link;
    },
  };
}
