import type { PlatformResolver } from "../link-preview.ts";
import { createBilibiliResolver } from "./bilibili.ts";
import { createDouyinResolver, type DouyinBrowserFallback } from "./douyin.ts";
import { createWikipediaResolver } from "./wikipedia.ts";
import { createXiaohongshuResolver } from "./xiaohongshu.ts";

export {
  DOUYIN_HOSTS,
  XHS_HOSTS,
  detectBlockedPage,
  detectBlockedUrl,
  detectHardBlock,
  extractScriptAssignment,
} from "./anti-bot.ts";
export {
  createDouyinResolver,
  extractDouyinTarget,
  type DouyinBrowserFallback,
  type DouyinHydratedDetail,
  type DouyinResolverOptions,
  type DouyinTarget,
} from "./douyin.ts";
export { createXiaohongshuResolver, extractXhsNoteId } from "./xiaohongshu.ts";
export {
  BILIBILI_REFERER,
  createBilibiliResolver,
  extractBilibiliTarget,
  normalizeBilibiliCover,
  type BilibiliTarget,
} from "./bilibili.ts";
export { createWikipediaResolver, extractWikipediaTitle } from "./wikipedia.ts";

export function createBuiltinPlatformResolvers(options?: {
  douyinBrowserFallback?: DouyinBrowserFallback;
}): PlatformResolver[] {
  return [
    createXiaohongshuResolver(),
    createBilibiliResolver(),
    createWikipediaResolver(),
    createDouyinResolver({ browserFallback: options?.douyinBrowserFallback }),
  ];
}
