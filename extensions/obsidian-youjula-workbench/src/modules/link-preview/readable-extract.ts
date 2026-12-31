import { singleLink } from "../../core/domain.ts";
import type { HttpFetcher } from "./link-preview.ts";
import { detectHardBlock } from "./platforms/anti-bot.ts";
import { DOUYIN_HOSTS, XHS_HOSTS } from "./platforms/index.ts";
import { assertPublicHost, assertPublicUrl, decodeBody } from "./ssrf.ts";

const MAX_READABLE_HTML_BYTES = 512 * 1024;
const SKIP_READABLE_HOSTS = new Set<string>([
  ...DOUYIN_HOSTS,
  ...XHS_HOSTS,
]);

const NAMED_HTML_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  mdash: "—",
  ndash: "–",
  hellip: "…",
};

function decodeBasicEntities(raw: string): string {
  if (!raw || !raw.includes("&")) return raw;
  return raw.replace(
    /&(?:#(\d+)|#x([0-9a-f]+)|([a-z]+));/gi,
    (full, dec?: string, hex?: string, named?: string) => {
      if (dec !== undefined) {
        const cp = Number.parseInt(dec, 10);
        return cp >= 1 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
      }
      if (hex !== undefined) {
        const cp = Number.parseInt(hex, 16);
        return cp >= 1 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
      }
      if (named !== undefined) {
        const hit = NAMED_HTML_ENTITIES[named.toLowerCase()];
        if (hit !== undefined) return hit;
      }
      return full;
    },
  );
}

function stripHtmlTags(raw: string): string {
  return decodeBasicEntities((raw || "").replace(/<[^>]+>/g, " "))
    .replace(/[ \t\r]+/g, " ")
    .trim();
}

function selectReadableScope(cleanedHtml: string): string {
  const articleMatch = /<article\b[^>]*>([\s\S]*?)<\/article>/i.exec(cleanedHtml);
  if (articleMatch && stripHtmlTags(articleMatch[1]).length >= 120) {
    return articleMatch[1];
  }
  const mainMatch = /<main\b[^>]*>([\s\S]*?)<\/main>/i.exec(cleanedHtml);
  if (mainMatch && stripHtmlTags(mainMatch[1]).length >= 120) {
    return mainMatch[1];
  }
  const bodyMatch = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(cleanedHtml);
  return bodyMatch ? bodyMatch[1] : cleanedHtml;
}

/**
 * Zero-dependency readable article Markdown extractor (~2.8 KB).
 * Returns empty string for thin CSR/SPA shells (<100 chars) so only meaningful prose/docs are cached.
 */
export function extractReadableMarkdownFromHtml(
  html: string,
  maxChars = 5600,
): string {
  if (!html || html.length < 60) return "";
  const cleaned = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(
      /<(script|style|noscript|svg|nav|header|footer|aside|form|iframe|button)\b[^>]*>[\s\S]*?<\/\1>/gi,
      " ",
    )
    .replace(/<(?:script|style)\b[^>]*>[\s\S]*$/i, " ");

  const scope = selectReadableScope(cleaned);
  const blocks = scope
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<h([1-4])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_, lvl: string, inner: string) => {
      const txt = stripHtmlTags(inner);
      return txt ? `\n\n${"#".repeat(Number(lvl))} ${txt}\n\n` : " ";
    })
    .replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (_, inner: string) => {
      const code = decodeBasicEntities(inner.replace(/<[^>]+>/g, "")).trim();
      return code ? `\n\n\`\`\`\n${code}\n\`\`\`\n\n` : " ";
    })
    .replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_, inner: string) => {
      const txt = stripHtmlTags(inner);
      return txt ? `\n- ${txt}` : "";
    })
    .replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi, (_, inner: string) => {
      const txt = stripHtmlTags(inner);
      return txt ? `\n\n> ${txt}\n\n` : "";
    })
    .replace(
      /<\/?(?:p|div|section|article|main|tr|table|ul|ol|dl|dt|dd)\b[^>]*>/gi,
      "\n\n",
    );

  const md = decodeBasicEntities(blocks.replace(/<[^>]+>/g, " "))
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n[ \t]+/g, "\n")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  if (md.length < 100) return "";
  return md.length > maxChars ? `${md.slice(0, maxChars)}\n...(正文已截断)` : md;
}

export function createLinkReadableFetcher(options: {
  fetcher: HttpFetcher;
  hostCheck?: (
    hostname: string,
    opts?: { signal?: AbortSignal; timeoutMs?: number; url?: string },
  ) => Promise<void>;
  timeoutMs?: number;
}): (url: string, signal?: AbortSignal) => Promise<string | null> {
  const hostCheck = options.hostCheck ?? assertPublicHost;
  const timeoutMs = options.timeoutMs ?? 6500;

  return async (rawUrl: string, signal?: AbortSignal): Promise<string | null> => {
    const valid = singleLink(rawUrl);
    if (!valid) return null;
    try {
      const parsed = assertPublicUrl(valid);
      if (SKIP_READABLE_HOSTS.has(parsed.hostname.toLowerCase())) {
        return null;
      }
      await hostCheck(parsed.hostname, { signal, timeoutMs, url: parsed.href });
      const res = await options.fetcher(parsed.href, {
        accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.3",
        timeoutMs,
        maxBytes: MAX_READABLE_HTML_BYTES,
        truncateHtmlOnMaxBytes: true,
        stopAfterHead: false,
        signal,
      });
      if (res.status < 200 || res.status >= 300) return null;
      const ct = (res.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
      if (ct && ct !== "text/html" && ct !== "application/xhtml+xml" && !ct.startsWith("text/plain")) {
        return null;
      }
      const finalUrl = res.url && singleLink(res.url) ? res.url : valid;
      assertPublicUrl(finalUrl);
      const htmlText = decodeBody(res.bytes, res.headers["content-type"]);
      if (detectHardBlock(htmlText, finalUrl)) return null;
      const md =
        ct === "text/plain"
          ? htmlText.trim().slice(0, 5600)
          : extractReadableMarkdownFromHtml(htmlText, 5600);
      return md.length >= 100 ? md : null;
    } catch {
      return null;
    }
  };
}
