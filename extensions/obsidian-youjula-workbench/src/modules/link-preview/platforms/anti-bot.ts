import {
  singleLink,
  unavailableLinkPreview,
  validateLink,
  type LinkMetadata,
} from "../../../core/domain.ts";
import { assertPublicUrl } from "../ssrf.ts";

export const MOBILE_SAFARI_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";

export const XHS_HOSTS = new Set([
  "xiaohongshu.com",
  "www.xiaohongshu.com",
  "m.xiaohongshu.com",
  "rednote.com",
  "www.rednote.com",
  "m.rednote.com",
  "xhslink.com",
  "www.xhslink.com",
  "xhslink.cn",
  "www.xhslink.cn",
]);

export const DOUYIN_HOSTS = new Set([
  "douyin.com",
  "www.douyin.com",
  "m.douyin.com",
  "v.douyin.com",
  "iesdouyin.com",
  "www.iesdouyin.com",
]);

const BLOCKED_PATH_RE = /\/(?:login|captcha|website-login|verify)(?:\/|$)/i;
const XHS_HOST_RE = /(?:^|\.)(?:xiaohongshu\.com|rednote\.com|xhslink\.(?:com|cn))$/i;
const DOUYIN_HOST_RE = /(?:^|\.)(?:douyin\.com|iesdouyin\.com)$/i;
const WECHAT_HOST_RE = /(?:^|\.)weixin\.qq\.com$/i;
const HARD_BLOCK_TITLE_RE =
  /^(?:Attention Required! \| Cloudflare|Just a moment\.{3}|安全验证|环境异常|验证码中间页|访问受限)$/i;

/** Detect obvious login/CAPTCHA/verification paths without triggering on article slugs. */
export function detectBlockedUrl(url: URL): string | null {
  const host = url.hostname.toLowerCase();
  if (!BLOCKED_PATH_RE.test(url.pathname)) {
    if (
      (host.includes("xiaohongshu.com") || host.includes("rednote.com")) &&
      url.pathname.startsWith("/website-login")
    ) {
      return "小红书页面跳转到登录或安全限制页，未绕过验证；原链接已保留";
    }
    return null;
  }
  if (XHS_HOST_RE.test(host)) {
    return "小红书页面跳转到登录或验证页，未绕过验证；原链接已保留";
  }
  if (DOUYIN_HOST_RE.test(host)) {
    return "抖音页面跳转到登录或安全验证页，未绕过验证；原链接已保留";
  }
  if (WECHAT_HOST_RE.test(host)) {
    return "公众号页面跳转到验证页，未绕过验证；原链接已保留";
  }
  return "页面跳转到登录或安全验证页，未绕过验证；原链接已保留";
}

/** Detect unmistakable hard CAPTCHA/risk gates safe to run before state extraction. */
export function detectHardBlock(html: string, finalUrl: string): string | null {
  let host = "";
  if (URL.canParse(finalUrl)) {
    const u = new URL(finalUrl);
    host = u.hostname.toLowerCase();
    const urlBlocked = detectBlockedUrl(u);
    if (urlBlocked) return urlBlocked;
  }

  if (!html) return null;

  const titleMatch = /<title[^>]*>([\s\S]{0,200}?)<\/title>/i.exec(html);
  const pageTitle = titleMatch?.[1]?.trim() ?? "";

  if (HARD_BLOCK_TITLE_RE.test(pageTitle)) {
    return "目标站点返回安全验证拦截页，未绕过；原链接已保留，可手动编辑";
  }

  if (
    (WECHAT_HOST_RE.test(host) || html.includes("weui-msg")) &&
    /(?:当前环境异常|完成验证后即可继续访问|环境异常[\s\S]{0,120}去验证|<title>\s*环境异常\s*<\/title>)/.test(
      html,
    )
  ) {
    return "微信公众号触发环境验证，未绕过；原链接已保留，可手动编辑或稍后刷新预览";
  }

  if (
    XHS_HOST_RE.test(host) &&
    !html.includes("__INITIAL_STATE__") &&
    (/(?:IP存在风险|安全限制|"code"\s*:\s*-?300012\b)/.test(html) ||
      /小红书.*安全限制/.test(pageTitle))
  ) {
    return "小红书触发安全限制（IP 风险或频率限制），未绕过；原链接已保留，可手动编辑或稍后重试";
  }

  if (
    DOUYIN_HOST_RE.test(host) &&
    !html.includes("_ROUTER_DATA") &&
    !html.includes("RENDER_DATA") &&
    /(?:验证码中间页|拖动滑块|请完成验证)/.test(html)
  ) {
    return "抖音触发安全验证或滑块拦截，未绕过；原链接已保留，可手动编辑或稍后重试";
  }

  return null;
}

/** Detect platform anti-bot, CAPTCHA, or login walls when structured data is absent. */
export function detectBlockedPage(html: string, finalUrl: string): string | null {
  const hard = detectHardBlock(html, finalUrl);
  if (hard) return hard;

  const host = URL.canParse(finalUrl) ? new URL(finalUrl).hostname.toLowerCase() : "";

  if (!html) return null;

  if (
    XHS_HOST_RE.test(host) &&
    /(?:请先登录|扫码登录|请完成验证|IP存在风险|安全限制|"code"\s*:\s*-?300012\b)/.test(
      html,
    )
  ) {
    return "小红书触发安全限制或登录验证，未绕过；原链接已保留，可手动编辑或稍后重试";
  }

  if (
    DOUYIN_HOST_RE.test(host) &&
    /(?:安全验证|验证后继续|登录后观看|登录后查看|拖动滑块|请完成验证|验证码中间页)/.test(
      html,
    )
  ) {
    return "抖音触发安全验证或登录限制，未绕过；原链接已保留，可手动编辑或稍后重试";
  }

  return null;
}

/** Extract a balanced JSON object/array assignment safely (ignores trailing SSR IIFEs and case-insensitive `</script>`). */
export function extractScriptAssignment(
  html: string,
  assignmentRe: RegExp,
): string | null {
  const m = assignmentRe.exec(html);
  if (!m) return null;
  let start = m.index + m[0].length;
  const len = html.length;
  while (start < len && /\s/.test(html[start])) start++;
  const first = html[start];
  if (first !== "{" && first !== "[") return null;

  let depth = 0;
  let quote: '"' | "'" | "" = "";

  for (let i = start; i < len; i++) {
    const ch = html[i];
    if (quote) {
      if (ch === "\\") {
        i++;
        continue;
      }
      if (ch === quote) quote = "";
      continue;
    }
    if (ch === "<" && html.slice(i, i + 9).toLowerCase() === "</script>") {
      return null;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === "{" || ch === "[") {
      depth++;
    } else if (ch === "}" || ch === "]") {
      depth--;
      if (depth === 0) {
        return html.slice(start, i + 1);
      }
    }
  }
  return null;
}

/**
 * Replace unquoted JS `undefined` literals with `null` while skipping strings,
 * then parse cleanly via `JSON.parse` (zero `eval`).
 */
export function parseStateJson(raw: string): unknown {
  const normalized = raw.replace(
    /"(?:\\.|[^"\\])*"|\bundefined\b/g,
    (token) => (token === "undefined" ? "null" : token),
  );
  return JSON.parse(normalized);
}

// Missing IDs are optional. A supplied object or array must never match the target.
export function matchesPlatformId(raw: unknown, expected: string): boolean {
  if (raw == null || raw === "") return true;
  return (typeof raw === "string" || typeof raw === "number") && String(raw).toLowerCase() === expected;
}

/** Normalize protocol-relative image URLs and enforce public http(s) SSRF constraints. */
export function normalizePublicImageUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const normalized = trimmed.startsWith("//") ? `https:${trimmed}` : trimmed;
  try {
    return assertPublicUrl(normalized).href;
  } catch {
    return null;
  }
}

export function cleanPlatformText(raw: unknown, max: number): string {
  if (typeof raw !== "string") return "";
  return raw.replace(/\r\n/g, "\n").trim().slice(0, max);
}

export function firstLineHeadline(raw: string, max: number): string {
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed) return trimmed.slice(0, max);
  }
  return "";
}

/** Build a validated `unavailable` + `blocked` result that LinkCard renders cleanly. */
export function blockedPlatformResult(params: {
  originalUrl: string;
  resolvedUrl?: string;
  siteName: string;
  previewSource: string;
  reason: string;
  targetId?: string;
}): LinkMetadata {
  const safeResolved =
    params.resolvedUrl && singleLink(params.resolvedUrl) === params.resolvedUrl
      ? params.resolvedUrl
      : undefined;
  const result: LinkMetadata = {
    ...unavailableLinkPreview(params.originalUrl),
    ...(safeResolved ? { resolvedUrl: safeResolved } : {}),
    siteName: params.siteName.slice(0, 200),
    status: "unavailable",
    quality: "blocked",
    previewSource: params.previewSource.slice(0, 100),
    ...(params.targetId ? { targetId: params.targetId.slice(0, 128) } : {}),
    reason: params.reason.slice(0, 300),
    fetchedAt: new Date().toISOString(),
  };
  validateLink(result);
  return result;
}
