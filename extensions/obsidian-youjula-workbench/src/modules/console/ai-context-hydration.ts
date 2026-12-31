import { parseLiveFrameConfig } from "../../core/domain.ts";
import type { Card } from "../../core/index.ts";
import {
  hostFetch,
  hostReadVaultText,
  hostStatVaultFile,
} from "../../shared/index.ts";
import type { AiContextCard } from "./ai-provider.ts";
import {
  activeConfiguredModelName,
  clearHydratedPdfCache,
  encodePreviewBytesAsDataUrl,
  extractCachedPdfAttachment,
  extractDocxPlainText,
  extractVideoKeyframeDataUrl,
  supportsVisionInput,
} from "./ai-media-extract.ts";

export {
  activeConfiguredModelName,
  extractCachedPdfAttachment,
  extractDocxPlainText,
  supportsVisionInput,
};

export const MAX_CONTEXT_IMAGES = 4;
const MAX_HYDRATED_LIVE_FILE_BYTES = 1_500_000;
const MAX_HYDRATED_DOC_BYTES = 256 * 1024;
const MAX_HYDRATED_DOCX_BYTES = 16 * 1024 * 1024;
const MAX_HYDRATED_PDF_BYTES = 32 * 1024 * 1024;
const MAX_HYDRATED_VIDEO_KEYFRAME_BYTES = 24 * 1024 * 1024;
const TEXT_DOC_EXT_RE = /\.(?:md|markdown|txt|csv|tsv|json|jsonl|yml|yaml|log)$/i;

export async function hydrateContextLiveFrames(
  cards: AiContextCard[],
  rawCards: readonly Card[],
  anchorEl?: Element | null,
  maxPerFileChars = 4000,
): Promise<AiContextCard[]> {
  if (!cards.some((c) => c.kind === "live-frame")) return cards;
  const rawById = new Map(
    rawCards.filter((c) => c.kind === "live-frame").map((c) => [c.id, c]),
  );
  return await Promise.all(
    cards.map(async (ctxCard) => {
      if (ctxCard.kind !== "live-frame") return ctxCard;
      const raw = rawById.get(ctxCard.placementId);
      const cfg = raw ? parseLiveFrameConfig(raw.text) : null;
      if (!cfg?.path) return ctxCard;
      try {
        const st = await hostStatVaultFile(cfg.path, anchorEl);
        if (!st) {
          return {
            ...ctxCard,
            text: cfg.placeholder
              ? `[待生成嵌入文件: ${cfg.path}] (等待外部 AI 生成)`
              : `[嵌入文件: ${cfg.path}] (文件不存在)`,
          };
        }
        if (st.size > MAX_HYDRATED_LIVE_FILE_BYTES) {
          return { ...ctxCard, text: `[嵌入文件: ${cfg.path}] (文件过大，未自动读取)` };
        }
        const rawText = await hostReadVaultText(cfg.path, anchorEl);
        if (rawText === null) {
          return { ...ctxCard, text: `[嵌入文件: ${cfg.path}] (无法读取)` };
        }
        const trimmed = rawText.trim();
        const body =
          trimmed.length > maxPerFileChars
            ? `${trimmed.slice(0, maxPerFileChars)}\n...(已截断)`
            : trimmed;
        return {
          ...ctxCard,
          text: body ? `[嵌入文件: ${cfg.path}]\n${body}` : `[嵌入文件: ${cfg.path}] (空文件)`,
        };
      } catch {
        return ctxCard;
      }
    }),
  );
}

export async function hydrateContextDocuments(
  cards: AiContextCard[],
  rawCards: readonly Card[],
  token: string,
  signal?: AbortSignal,
  maxPerDocChars = 4200,
  anchorEl?: Element | null,
  visionEnabled = true,
): Promise<AiContextCard[]> {
  if (!token || !cards.some((c) => c.kind === "document")) return cards;
  if (signal?.aborted) {
    throw new DOMException("Aborted", "AbortError");
  }
  const rawById = new Map(
    rawCards.filter((c) => c.kind === "document").map((c) => [c.id, c]),
  );
  return await Promise.all(
    cards.map(async (ctxCard) => {
      if (ctxCard.kind !== "document" || !ctxCard.attachmentId) return ctxCard;
      if (!/^[a-f0-9]{64}$/.test(ctxCard.attachmentId)) return ctxCard;
      const raw = rawById.get(ctxCard.placementId);
      const fileName = raw?.file?.name || ctxCard.title;
      const fileMime = raw?.file?.mime || "";
      const fileSize = raw?.file?.size ?? 0;
      const isPdf = /\.pdf$/i.test(fileName) || fileMime === "application/pdf";
      const isDocx =
        /\.docx$/i.test(fileName) ||
        fileMime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

      if (isPdf) {
        if (fileSize > MAX_HYDRATED_PDF_BYTES) {
          return {
            ...ctxCard,
            text: ctxCard.text || `[PDF 文档: ${fileName}] (超过 32 MB，未自动载入)`,
          };
        }
        try {
          const res = await hostFetch(`/api/attachments/${ctxCard.attachmentId}/download`, {
            headers: { "x-workbench-token": token },
            signal,
          });
          if (!res.ok) return ctxCard;
          const bytes = new Uint8Array(await res.arrayBuffer());
          const extracted = await extractCachedPdfAttachment(
            ctxCard.attachmentId,
            bytes,
            anchorEl,
            visionEnabled ? 1 : 0,
          );
          const cleanBody = (extracted?.text ?? "").trim();
          const nonTagLen = cleanBody.replace(/\[第 \d+ 页\]|\s+/g, "").length;
          if (nonTagLen >= 16) {
            const body =
              cleanBody.length > maxPerDocChars
                ? `${cleanBody.slice(0, maxPerDocChars)}\n...(已截断)`
                : cleanBody;
            const combined = ctxCard.text ? `${ctxCard.text}\n\n${body}` : body;
            return {
              ...ctxCard,
              text: `[PDF 文档正文: ${fileName}（共 ${extracted?.pageCount ?? 1} 页）]\n${combined}`,
            };
          }
          if (extracted?.scannedPageImages && extracted.scannedPageImages.length > 0) {
            return {
              ...ctxCard,
              imageDataUrl: ctxCard.imageDataUrl || extracted.scannedPageImages[0],
              text:
                ctxCard.text ||
                `[扫描版 PDF: ${fileName}（共 ${extracted.pageCount} 页，无内嵌文字层，已附页面图像）]`,
            };
          }
          return {
            ...ctxCard,
            text: ctxCard.text || `[PDF 文档: ${fileName} · 未提取到可读文字层]`,
          };
        } catch (err) {
          if (err instanceof Error && err.name === "AbortError") throw err;
          return ctxCard;
        }
      }

      if (isDocx) {
        if (fileSize > MAX_HYDRATED_DOCX_BYTES) {
          return {
            ...ctxCard,
            text: ctxCard.text || `[Word 文档: ${fileName}] (超过 16 MB，未自动载入)`,
          };
        }
        try {
          const res = await hostFetch(`/api/attachments/${ctxCard.attachmentId}/download`, {
            headers: { "x-workbench-token": token },
            signal,
          });
          if (!res.ok) return ctxCard;
          const bytes = new Uint8Array(await res.arrayBuffer());
          const docxText = await extractDocxPlainText(bytes, maxPerDocChars);
          if (!docxText) {
            return {
              ...ctxCard,
              text: ctxCard.text || `[Word 文档: ${fileName} · 未提取到可读正文]`,
            };
          }
          const combined = ctxCard.text ? `${ctxCard.text}\n\n${docxText}` : docxText;
          return { ...ctxCard, text: `[Word 文档正文: ${fileName}]\n${combined}` };
        } catch (err) {
          if (err instanceof Error && err.name === "AbortError") throw err;
          return ctxCard;
        }
      }

      if (!TEXT_DOC_EXT_RE.test(fileName)) {
        return ctxCard.text
          ? ctxCard
          : { ...ctxCard, text: `[文档附件: ${fileName} · 当前仅读取标题]` };
      }
      if (fileSize > MAX_HYDRATED_DOC_BYTES) {
        return {
          ...ctxCard,
          text: ctxCard.text || `[文本附件: ${fileName}] (超过 256 KB，未自动载入全文)`,
        };
      }
      try {
        const res = await hostFetch(`/api/attachments/${ctxCard.attachmentId}/download`, {
          headers: { "x-workbench-token": token },
          signal,
        });
        if (!res.ok) return ctxCard;
        const lenHeader = Number(res.headers?.get?.("content-length") ?? "0");
        if (lenHeader > MAX_HYDRATED_DOC_BYTES) {
          return {
            ...ctxCard,
            text: ctxCard.text || `[文本附件: ${fileName}] (超过 256 KB，未自动载入全文)`,
          };
        }
        const buf = await res.arrayBuffer();
        if (buf.byteLength > MAX_HYDRATED_DOC_BYTES) {
          return {
            ...ctxCard,
            text: ctxCard.text || `[文本附件: ${fileName}] (超过 256 KB，未自动载入全文)`,
          };
        }
        const bytes = new Uint8Array(buf);
        const probeLen = Math.min(bytes.length, 8192);
        for (let i = 0; i < probeLen; i++) {
          if (bytes[i] === 0) return ctxCard;
        }
        const decoded = new TextDecoder("utf-8", { fatal: false }).decode(bytes).trim();
        if (!decoded) return ctxCard;
        const body =
          decoded.length > maxPerDocChars
            ? `${decoded.slice(0, maxPerDocChars)}\n...(已截断)`
            : decoded;
        const combined = ctxCard.text ? `${ctxCard.text}\n\n${body}` : body;
        return { ...ctxCard, text: `[文档内容: ${fileName}]\n${combined}` };
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") throw err;
        return ctxCard;
      }
    }),
  );
}

export async function hydrateContextLinkSnapshots(
  cards: AiContextCard[],
  token: string,
  signal?: AbortSignal,
  maxPerLinkChars = 3200,
): Promise<AiContextCard[]> {
  if (!token || !cards.some((c) => c.kind === "link" && Boolean(c.url))) return cards;
  if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
  const out = [...cards];
  const linkIndices: number[] = [];
  for (let i = 0; i < cards.length; i++) {
    if (cards[i].kind === "link" && cards[i].url) linkIndices.push(i);
  }
  const concurrency = Math.min(3, linkIndices.length);
  let cursor = 0;
  const worker = async () => {
    while (cursor < linkIndices.length) {
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      const idx = linkIndices[cursor++];
      const ctxCard = cards[idx];
      try {
        const res = await hostFetch("/api/link-readable", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-workbench-token": token,
          },
          body: JSON.stringify({ url: ctxCard.url }),
          signal,
        });
        if (!res.ok) continue;
        const data = (await res.json()) as { markdown?: string } | null;
        const md = (data?.markdown ?? "").trim();
        if (!md) continue;
        const excerpt =
          md.length > maxPerLinkChars ? `${md.slice(0, maxPerLinkChars)}\n...(已截断)` : md;
        const combined = ctxCard.text
          ? `${ctxCard.text}\n\n[网页正文快照]\n${excerpt}`
          : `[网页正文快照]\n${excerpt}`;
        out[idx] = { ...ctxCard, text: combined };
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") throw err;
      }
    }
  };
  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return out;
}

export async function hydrateAllContextTextCards(
  cards: AiContextCard[],
  rawCards: readonly Card[],
  opts: {
    anchorEl?: Element | null;
    token: string;
    signal?: AbortSignal;
    visionEnabled?: boolean;
  },
): Promise<AiContextCard[]> {
  const frameHydrated = await hydrateContextLiveFrames(cards, rawCards, opts.anchorEl);
  const docHydrated = await hydrateContextDocuments(
    frameHydrated,
    rawCards,
    opts.token,
    opts.signal,
    4200,
    opts.anchorEl,
    opts.visionEnabled ?? true,
  );
  return await hydrateContextLinkSnapshots(docHydrated, opts.token, opts.signal);
}

const MAX_HYDRATED_IMAGE_CACHE = 24;
const hydratedImageCache = new Map<string, string>();

export function clearHydratedImageCache(): void {
  hydratedImageCache.clear();
  clearHydratedPdfCache();
}

function getCachedHydratedImage(attachmentId: string): string | undefined {
  const hit = hydratedImageCache.get(attachmentId);
  if (hit === undefined) return undefined;
  hydratedImageCache.delete(attachmentId);
  hydratedImageCache.set(attachmentId, hit);
  return hit;
}

function setCachedHydratedImage(attachmentId: string, dataUrl: string): void {
  if (hydratedImageCache.has(attachmentId)) {
    hydratedImageCache.delete(attachmentId);
  } else if (hydratedImageCache.size >= MAX_HYDRATED_IMAGE_CACHE) {
    const oldestKey = hydratedImageCache.keys().next().value;
    if (oldestKey !== undefined) hydratedImageCache.delete(oldestKey);
  }
  hydratedImageCache.set(attachmentId, dataUrl);
}

export async function hydrateContextCardImages(
  cards: AiContextCard[],
  token: string,
  signal?: AbortSignal,
  visionEnabled = true,
  modelLabel = "",
): Promise<AiContextCard[]> {
  if (!visionEnabled) {
    const tag = modelLabel ? `（当前模型 ${modelLabel} 仅支持纯文本）` : "（当前通道仅支持纯文本）";
    const notice = `[视觉画面未传入${tag}：请切换视觉模型或使用「派外部」]`;
    return cards.map((card) => {
      if (!card.imageDataUrl && card.kind !== "image" && card.kind !== "video") {
        return card;
      }
      const existing = (card.text ?? "").trim();
      const nextText =
        existing && !existing.startsWith("[扫描版 PDF:")
          ? `${existing}\n${notice}`
          : notice;
      const { imageDataUrl: _dropped, ...rest } = card;
      return { ...rest, text: nextText };
    });
  }
  if (!token) return cards;
  if (signal?.aborted) {
    throw new DOMException("Aborted", "AbortError");
  }

  let preKept = 0;
  const cappedCards = cards.map((card) => {
    if (!card.imageDataUrl) return card;
    if (preKept < MAX_CONTEXT_IMAGES) {
      preKept++;
      return card;
    }
    const { imageDataUrl: _excess, ...rest } = card;
    const capNote = "[本轮附图已达 4 张上限，未附该卡页面图像]";
    return { ...rest, text: rest.text ? `${rest.text}\n${capNote}` : capNote };
  });

  let remaining = MAX_CONTEXT_IMAGES - preKept;
  const targets = cappedCards.map((card) => {
    if (
      card.imageDataUrl ||
      remaining <= 0 ||
      (card.kind !== "image" && card.kind !== "video") ||
      !card.attachmentId ||
      !/^[a-f0-9]{64}$/.test(card.attachmentId)
    ) {
      return null;
    }
    remaining--;
    return { kind: card.kind, attachmentId: card.attachmentId };
  });

  if (targets.every((t) => t === null)) {
    return cappedCards;
  }

  const inFlight = new Map<string, Promise<string | undefined>>();
  const loadVisualDataUrl = (
    kind: string,
    attachmentId: string,
  ): Promise<string | undefined> => {
    const cacheKey = kind === "video" ? `vid:${attachmentId}` : attachmentId;
    const cached = getCachedHydratedImage(cacheKey);
    if (cached) return Promise.resolve(cached);
    const existing = inFlight.get(cacheKey);
    if (existing) return existing;

    const job = (async () => {
      try {
        const endpoint =
          kind === "video"
            ? `/api/attachments/${attachmentId}/download`
            : `/api/attachments/${attachmentId}/preview`;
        const response = await hostFetch(endpoint, {
          headers: { "x-workbench-token": token },
          signal,
        });
        if (!response.ok) return undefined;
        const buf = await response.arrayBuffer();
        if (kind === "video" && buf.byteLength > MAX_HYDRATED_VIDEO_KEYFRAME_BYTES) {
          return undefined;
        }
        const bytes = new Uint8Array(buf);
        const mime = response.headers?.get?.("content-type") || "video/mp4";
        const dataUrl =
          kind === "video"
            ? await extractVideoKeyframeDataUrl(bytes, mime)
            : await encodePreviewBytesAsDataUrl(bytes);
        if (dataUrl) {
          setCachedHydratedImage(cacheKey, dataUrl);
          return dataUrl;
        }
        return undefined;
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") throw err;
        return undefined;
      }
    })();

    inFlight.set(cacheKey, job);
    return job;
  };

  return await Promise.all(
    cappedCards.map(async (card, idx) => {
      const target = targets[idx];
      if (!target) return card;
      const dataUrl = await loadVisualDataUrl(target.kind, target.attachmentId);
      if (signal?.aborted) {
        throw new DOMException("Aborted", "AbortError");
      }
      if (!dataUrl) return card;
      if (target.kind === "video") {
        const hint = "[已附本地视频代表画面帧；不含音轨口播转录，如需听写台词请使用「派外部」]";
        return {
          ...card,
          imageDataUrl: dataUrl,
          text: card.text ? `${card.text}\n${hint}` : hint,
        };
      }
      return { ...card, imageDataUrl: dataUrl };
    }),
  );
}
