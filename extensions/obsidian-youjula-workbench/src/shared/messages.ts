import { getUiLanguage } from "./language.ts";
import { cardsMessages } from "./messages-cards.ts";
import { canvasMessages } from "./messages-canvas.ts";
import { workspaceMessages } from "./messages-workspace.ts";
import { hostMessages } from "./messages-host.ts";
import { inboxMessages } from "./messages-inbox.ts";

const english = { ...cardsMessages, ...canvasMessages, ...workspaceMessages, ...hostMessages, ...inboxMessages };

/** Only call with authored interface strings. Arguments may contain arbitrary user text. */
export function uiText(key: keyof typeof english, ...args: unknown[]): string {
  const template = getUiLanguage() === "en" ? english[key] : key;
  if (!args.length) return template;
  let index = 0;
  return template.replace(/\{\}/g, () => String(args[index++]));
}

// Preview recovery logic recognizes the existing on-disk reasons. Translate them only for display.
const linkReasons = [
  "更新不完整，保留上次完整预览；",
  "未知质量",
  "作品身份不一致，保留上次预览",
  "本次图片部分保存失败，保留上次预览；",
  "更新失败，保留上次成功预览；",
  "请求失败",
  "保留旧封面（非本次抓取）；",
  "网站本次未提供封面",
  "预览请求失败；原内容保留，未写入收藏"
] as const;
export function describeLinkReason(reason?: string): string {
  if (!reason || getUiLanguage() !== "en") return reason ?? "";
  for (const prefix of linkReasons) {
    if (!reason.startsWith(prefix)) continue;
    const detail = reason.slice(prefix.length);
    const known = linkReasons.find(item => item === detail);
    return uiText(prefix) + (known ? uiText(known) : detail);
  }
  return reason;
}
