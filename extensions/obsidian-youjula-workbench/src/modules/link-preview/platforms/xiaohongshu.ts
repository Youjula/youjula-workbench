import { validateLink, type LinkMetadata } from "../../../core/domain.ts";
import { parseHtml } from "../../../core/link-card.ts";
import type { PlatformResolver } from "../link-preview.ts";
import { assertPublicUrl, decodeBody } from "../ssrf.ts";
import {
  MOBILE_SAFARI_UA,
  XHS_HOSTS,
  blockedPlatformResult,
  cleanPlatformText,
  detectBlockedPage,
  detectBlockedUrl,
  detectHardBlock,
  extractScriptAssignment,
  firstLineHeadline,
  normalizePublicImageUrl,
  parseStateJson,
} from "./anti-bot.ts";

const MAX_HTML_BYTES = 2 * 1024 * 1024;
const XHS_REFERER = "https://www.xiaohongshu.com/";
const REDNOTE_REFERER = "https://www.rednote.com/";

export function isXiaohongshuHost(url: URL): boolean {
  return XHS_HOSTS.has(url.hostname.toLowerCase());
}

export function extractXhsNoteId(url: URL): string | null {
  if (!isXiaohongshuHost(url)) return null;
  const match =
    /\/(?:explore|discovery\/item|note)\/([a-f0-9]{24})(?:\/|$)/i.exec(
      url.pathname,
    );
  return match?.[1]?.toLowerCase() ?? null;
}

interface XhsNoteState {
  noteId?: unknown;
  id?: unknown;
  title?: unknown;
  desc?: unknown;
  user?: { nickName?: unknown; nickname?: unknown };
  imageList?: Array<{
    urlDefault?: unknown;
    url?: unknown;
    urlPre?: unknown;
    infoList?: Array<{ url?: unknown }>;
  }>;
}

function locateXhsNote(state: unknown, expectedId: string): XhsNoteState | null {
  if (!state || typeof state !== "object") return null;
  const s = state as Record<string, unknown>;

  const mobileNote = (
    s.noteData as { data?: { noteData?: XhsNoteState } } | undefined
  )?.data?.noteData;
  if (mobileNote && typeof mobileNote === "object") {
    return mobileNote;
  }

  const desktopMap = (
    s.note as { noteDetailMap?: Record<string, { note?: XhsNoteState }> } | undefined
  )?.noteDetailMap;
  if (desktopMap && typeof desktopMap === "object") {
    const exact = desktopMap[expectedId]?.note;
    if (exact) return exact;
    for (const [k, entry] of Object.entries(desktopMap)) {
      if (k.toLowerCase() === expectedId && entry?.note) {
        return entry.note;
      }
    }
    for (const entry of Object.values(desktopMap)) {
      if (entry?.note && (entry.note.noteId || entry.note.id)) {
        return entry.note;
      }
    }
  }
  return null;
}

export function createXiaohongshuResolver(): PlatformResolver {
  return {
    name: "xiaohongshu",
    match: isXiaohongshuHost,
    async resolve(rawUrl, ctx): Promise<LinkMetadata> {
      const inputUrl = new URL(rawUrl);
      const inputBlocked = detectBlockedUrl(inputUrl);
      if (inputBlocked) {
        return blockedPlatformResult({
          originalUrl: rawUrl,
          siteName: "小红书",
          previewSource: "obsidian-platform:xiaohongshu-blocked",
          reason: inputBlocked,
        });
      }

      const inputId = extractXhsNoteId(inputUrl);
      const res = await ctx.safeFetch(inputUrl.href, {
        accept: "text/html,application/xhtml+xml,*/*;q=0.5",
        timeoutMs: Math.min(12000, Math.max(500, ctx.remainingBudget())),
        maxBytes: MAX_HTML_BYTES,
        signal: ctx.signal,
        userAgent: MOBILE_SAFARI_UA,
      });

      const finalHref = res.url || inputUrl.href;
      let finalUrl: URL;
      try {
        finalUrl = assertPublicUrl(finalHref);
      } catch {
        return blockedPlatformResult({
          originalUrl: rawUrl,
          siteName: "小红书",
          previewSource: "obsidian-platform:xiaohongshu-blocked",
          reason: "小红书跳转目标地址无效；原链接已保留",
        });
      }

      const html = decodeBody(res.bytes, res.headers["content-type"]);

      if (res.status < 200 || res.status >= 300) {
        const hardBlocked = detectHardBlock(html, finalUrl.href);
        const restricted = [401, 403, 429, 461, 471].includes(res.status);
        return blockedPlatformResult({
          originalUrl: rawUrl,
          resolvedUrl: finalUrl.href,
          siteName: "小红书",
          previewSource: "obsidian-platform:xiaohongshu-blocked",
          ...(inputId ? { targetId: `xhs:${inputId}` } : {}),
          reason:
            hardBlocked ||
            (restricted
              ? `小红书返回访问限制 (HTTP ${res.status})，未绕过验证；原链接已保留`
              : `小红书请求失败 (HTTP ${res.status})；原链接已保留`),
        });
      }

      const resolvedId = extractXhsNoteId(finalUrl);
      if (!isXiaohongshuHost(finalUrl) || !resolvedId || (inputId && resolvedId !== inputId)) {
        const softBlocked = detectBlockedPage(html, finalUrl.href);
        return blockedPlatformResult({
          originalUrl: rawUrl,
          resolvedUrl: finalUrl.href,
          siteName: "小红书",
          previewSource: "obsidian-platform:xiaohongshu-blocked",
          ...(inputId ? { targetId: `xhs:${inputId}` } : {}),
          reason:
            softBlocked || "小红书页面跳转到登录或非作品页，未绕过验证；原链接已保留",
        });
      }

      const canonicalUrl = `https://www.xiaohongshu.com/explore/${resolvedId}`;
      const targetId = `xhs:${resolvedId}`;

      let rawTitle = "";
      let rawDescription = "";
      let rawAuthor = "";
      let candidateImages: string[] = [];

      const stateText = extractScriptAssignment(
        html,
        /window\.__INITIAL_STATE__\s*=\s*/i,
      );
      if (stateText) {
        try {
          const parsedState = parseStateJson(stateText);
          const note = locateXhsNote(parsedState, resolvedId);
          if (note) {
            const actualId = String(note.noteId ?? note.id ?? "").toLowerCase();
            if (actualId && actualId !== resolvedId) {
              return blockedPlatformResult({
                originalUrl: rawUrl,
                resolvedUrl: canonicalUrl,
                siteName: "小红书",
                previewSource: "obsidian-platform:xiaohongshu-mismatch",
                targetId,
                reason: "小红书返回作品身份与链接不一致；原链接已保留",
              });
            }
            rawDescription = cleanPlatformText(note.desc, 2000);
            rawTitle =
              cleanPlatformText(note.title, 200) ||
              firstLineHeadline(rawDescription, 120);
            rawAuthor = cleanPlatformText(
              note.user?.nickName ?? note.user?.nickname,
              200,
            );
            const rawImgs = Array.isArray(note.imageList) ? note.imageList : [];
            candidateImages = Array.from(
              new Set(
                rawImgs
                  .map((img) =>
                    normalizePublicImageUrl(
                      img?.urlDefault ??
                        img?.url ??
                        img?.urlPre ??
                        img?.infoList?.[0]?.url,
                    ),
                  )
                  .filter((u): u is string => Boolean(u)),
              ),
            ).slice(0, 4);
          }
        } catch {
          // Fall through to OG fallback if state JSON failed to parse
        }
      }

      if (!rawTitle && !rawDescription && candidateImages.length === 0) {
        const softBlocked = detectBlockedPage(html, finalUrl.href);
        if (softBlocked) {
          return blockedPlatformResult({
            originalUrl: rawUrl,
            resolvedUrl: canonicalUrl,
            siteName: "小红书",
            previewSource: "obsidian-platform:xiaohongshu-blocked",
            targetId,
            reason: softBlocked,
          });
        }
        const og = parseHtml(html, finalUrl.href);
        const ogTitle = cleanPlatformText(og.title, 200);
        const ogDesc = cleanPlatformText(og.description, 2000);
        const hasUsefulTitle =
          Boolean(ogTitle) &&
          !/^(?:小红书|小红书\s*-\s*你的生活指南|rednote)$/i.test(ogTitle);
        const ogImgs = og.images
          .map((i) => normalizePublicImageUrl(i.url))
          .filter((u): u is string => Boolean(u))
          .slice(0, 4);
        if (!hasUsefulTitle && !ogImgs.length) {
          return blockedPlatformResult({
            originalUrl: rawUrl,
            resolvedUrl: canonicalUrl,
            siteName: "小红书",
            previewSource: "obsidian-platform:xiaohongshu-shell",
            targetId,
            reason: "小红书页面未返回公开作品数据；原链接已保留，可手动编辑",
          });
        }
        rawTitle = hasUsefulTitle ? ogTitle : firstLineHeadline(ogDesc, 120) || "小红书笔记";
        rawDescription = ogDesc;
        rawAuthor = cleanPlatformText(og.author, 200);
        candidateImages = ogImgs;
      }

      const { imageIds, imageFailures } = await ctx.savePreviewImages(
        candidateImages,
        {
          deadlineMs: ctx.deadlineMs,
          signal: ctx.signal,
          userAgent: MOBILE_SAFARI_UA,
          referer: finalUrl.hostname.toLowerCase().endsWith("rednote.com") ? REDNOTE_REFERER : XHS_REFERER,
        },
      );

      const finalTitle = rawTitle || firstLineHeadline(rawDescription, 120) || "小红书笔记";
      const quality: LinkMetadata["quality"] =
        imageFailures > 0 || !rawTitle || imageIds.length === 0
          ? "partial"
          : "complete";

      const reasonParts: string[] = [];
      if (imageFailures > 0) {
        reasonParts.push(`${imageFailures}张图片未保存；已保存图片保留`);
      } else if (imageIds.length === 0) {
        reasonParts.push("小红书未提供可保存的公开封面图");
      }

      const link: LinkMetadata = {
        schemaVersion: 2,
        originalUrl: rawUrl,
        resolvedUrl: canonicalUrl,
        title: finalTitle.slice(0, 200),
        siteName: "小红书",
        description: rawDescription,
        status: "ready",
        ...(reasonParts.length ? { reason: reasonParts.join("；").slice(0, 300) } : {}),
        ...(imageIds.length ? { coverId: imageIds[0], imageIds } : {}),
        ...(imageFailures ? { imageSaveFailures: imageFailures } : {}),
        ...(rawAuthor ? { author: rawAuthor } : {}),
        quality,
        previewSource: "obsidian-platform:xiaohongshu",
        targetId,
        extractedImageCount: candidateImages.length,
        fetchedAt: new Date().toISOString(),
      };
      validateLink(link);
      return link;
    },
  };
}
