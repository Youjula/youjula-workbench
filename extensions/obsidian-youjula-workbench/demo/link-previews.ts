import { singleLink, type LinkMetadata } from "../src/core/domain.ts";
import type { LinkPreviewResolver, VaultStore } from "../src/modules/vault/index.ts";
import { tr } from "../src/shared/index.ts";
import { drawLinkCovers, type LinkArt } from "./link-art.ts";

type Sample = Pick<LinkMetadata, "title" | "siteName" | "description" | "originalUrl"> & { art: LinkArt };

export function linkSamples(): Sample[] {
  return [
    {
      art: "travel", siteName: "Kyoto City Official Guide", originalUrl: "https://kyoto.travel/en/",
      title: tr("京都漫步 · 鸭川两岸", "Kyoto on foot · The Kamo River"),
      description: tr("从三条大桥出发，沿河岸慢慢走到四条。傍晚再回到桥上，看对岸的灯一盏盏亮起来。",
        "Start at Sanjo Bridge and follow the river south to Shijo. Come back at dusk to watch the lights come on across the water."),
    },
    {
      art: "phases", siteName: "NASA Science", originalUrl: "https://science.nasa.gov/moon/moon-phases/",
      title: tr("一个月亮，四种模样", "One Moon, four phases"),
      description: tr("从细细的月牙到满月，亮面一天比一天大。找一扇朝向开阔的窗，画下今晚月亮的轮廓，看看最像哪一张。",
        "From a thin crescent to a full Moon, the bright side grows night by night. Sketch the outline you see tonight. Which of these four prints comes closest?"),
    },
    {
      art: "design-studio", siteName: "Google Fonts", originalUrl: "https://fonts.google.com/specimen/Fraunces",
      title: tr("海岸咖啡的字标实验", "Lettering for Coast Coffee"),
      description: tr("试试把 Fraunces 的字重调到最粗。把 COAST 印在牛皮纸和白色杯套上，隔着橱窗比较两个版本的辨识度。",
        "Try the heaviest weight of Fraunces. Print COAST on kraft paper and a white cup sleeve, then compare the two through a shop window."),
    },
  ];
}

// Match only the known origin and path. Keep the submitted URL intact, even for
// links with campaign parameters, fragments or an optional trailing slash.
export function matchLinkSample(url: URL) {
  const path = (u: URL) => u.origin + u.pathname.replace(/\/$/, "");
  return linkSamples().find(sample => path(new URL(sample.originalUrl)) === path(url));
}

export function demoLinkResolver(store: Pick<VaultStore, "putPreviewImage">): LinkPreviewResolver {
  return async (raw) => {
    const originalUrl = singleLink(raw);
    if (!originalUrl) throw Error("Invalid URL");
    const url = new URL(originalUrl);
    const sample = matchLinkSample(url);
    const host = url.hostname.slice(0, 200);
    const link: LinkMetadata = {
      schemaVersion: 2, originalUrl, status: "ready",
      title: sample?.title ?? host,
      description: sample?.description ?? "",
      siteName: sample?.siteName ?? tr("网址书签", "Web bookmark"),
      quality: sample ? "complete" : "unknown",
      previewSource: sample ? tr("预置链接卡", "Sample link card") : tr("本地生成 · 未抓取网页", "Local bookmark · Page not fetched"),
    };
    // This page has no web proxy. A preview is never labelled with a fetch date.
    try {
      const covers = await drawLinkCovers(sample?.art, host);
      const ids = await Promise.all(covers.map(async (bytes, i) =>
        (await store.putPreviewImage(bytes, `link-${sample?.art ?? "bookmark"}-${i}.png`)).id));
      link.coverId = ids[0];
      if (ids.length > 1) link.imageIds = ids;
    } catch {
      // Image generation may be disabled by the browser. Keep the original URL editable.
      link.quality = "partial";
      link.reason = tr("封面生成失败，可手动添加本地图片", "Could not draw a cover. You can add a local image.");
    }
    return link;
  };
}
