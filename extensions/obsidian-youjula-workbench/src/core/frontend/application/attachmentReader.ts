// yj-patch: uiLanguage:attachmentReader
import { uiText } from "../../../shared/index.ts";
// yj-patch: application/attachmentReader.ts:fetch
// yj-patch: attachmentReader:ownerDocument
import { createDetachedElement, hostFetch, hostPortalRoot, readRasterDimensions, runtimeTimers } from "../../../shared/index.ts";
import { imageMime, MAX_FILE_BYTES } from "../../shared/domain/files.ts";
export async function inspectImageBlob(
  bytes: Uint8Array,
): Promise<{ blob: Blob; width: number; height: number }> {
  const mime = imageMime(bytes);
  if (!mime) {
    throw Error(uiText("仅支持 PNG、JPEG、WebP、GIF、AVIF、BMP、ICO 图片；SVG 请通过「嵌入文件」挂载"));
  }
  if (bytes.length > MAX_FILE_BYTES) throw Error(uiText("单附件上限 32 MiB"));
  const dims = readRasterDimensions(bytes);
  if (dims && (dims.width <= 0 || dims.height <= 0 || dims.width * dims.height > 40_000_000)) {
    throw Error(uiText("图片像素超过 4000 万上限"));
  }
  const blob = new Blob([new Uint8Array(bytes)], { type: mime });
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(blob);
  } catch {
    throw Error(uiText("图像解码失败：文件损坏或浏览器不支持"));
  }
  const width = bitmap.width;
  const height = bitmap.height;
  bitmap.close();
  if (width * height > 40_000_000) throw Error(uiText("图片像素超过 4000 万上限"));
  return { blob, width, height };
}
export async function imageBlob(bytes: Uint8Array): Promise<Blob> {
  return (await inspectImageBlob(bytes)).blob;
}
export async function readVideoDimensions(
  bytes: Uint8Array,
  mime?: string,
): Promise<{ width: number; height: number } | null> {
  if (
    typeof document === "undefined" ||
    typeof URL === "undefined" ||
    typeof URL.createObjectURL !== "function"
  ) {
    return null;
  }
  const playbackMime = mime === "video/quicktime" ? "video/mp4" : mime || "video/mp4";
  const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: playbackMime }));
  const video = createDetachedElement(hostPortalRoot().ownerDocument, "video");
  video.muted = true;
  video.preload = "metadata";
  video.src = url;
  try {
    return await new Promise<{ width: number; height: number } | null>((resolve) => {
      let settled = false;
      const done = (res: { width: number; height: number } | null) => {
        if (settled) return;
        settled = true;
        runtimeTimers.clearTimeout(timer);
        resolve(res);
      };
      const timer = runtimeTimers.setTimeout(() => done(null), 2500);
      video.onloadedmetadata = () => {
        done(
          video.videoWidth > 0 && video.videoHeight > 0
            ? { width: video.videoWidth, height: video.videoHeight }
            : null,
        );
      };
      video.onerror = () => done(null);
    });
  } finally {
    video.onloadedmetadata = null;
    video.onerror = null;
    video.pause();
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(url);
  }
}
async function attachmentBytes(
  token: string,
  id: string,
  purpose: "preview" | "download",
  signal?: AbortSignal,
) {
  if (!/^[a-f0-9]{64}$/.test(id)) throw Error(uiText("附件身份无效"));
  const response = await hostFetch(`/api/attachments/${id}/${purpose}`, {
    headers: { "x-workbench-token": token },
    signal,
  });
  if (!response.ok) throw Error(uiText("附件读取失败，请重试或从资产页下载原件"));
  return new Uint8Array(await response.arrayBuffer());
}
// Display callers cannot select the download endpoint.
export function readAttachment(
  token: string,
  id: string,
  signal?: AbortSignal,
) {
  return attachmentBytes(token, id, "preview", signal);
}
export async function downloadAttachment(
  token: string,
  id: string,
  name: string,
) {
  const bytes = await attachmentBytes(token, id, "download");
  const url = URL.createObjectURL(
    new Blob([bytes], { type: "application/octet-stream" }),
  );
  const doc = hostPortalRoot().ownerDocument;
  const a = createDetachedElement(doc, "a");
  a.href = url;
  a.download = name;
  doc.body.append(a);
  a.click();
  a.remove();
  // Keep the object alive until the browser has accepted the download.
  runtimeTimers.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
// yj-patch: attachmentReader:copyImage
export async function copyImageAttachmentToClipboard(
  token: string,
  id: string,
): Promise<void> {
  const bytes = await attachmentBytes(token, id, "preview");
  const blob = await imageBlob(bytes);
  let pngBlob = blob;
  if (blob.type !== "image/png") {
    const bmp = await createImageBitmap(blob);
    try {
      const canvas = createDetachedElement(hostPortalRoot().ownerDocument, "canvas");
      canvas.width = bmp.width;
      canvas.height = bmp.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw Error(uiText("无法初始化图像画布"));
      ctx.drawImage(bmp, 0, 0);
      pngBlob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob((res) => {
          if (res) resolve(res);
          else reject(Error(uiText("转换 PNG 剪贴板格式失败")));
        }, "image/png");
      });
    } finally {
      bmp.close();
    }
  }
  if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") {
    throw Error(uiText("当前窗口不支持直接复制图片，请使用下载原件"));
  }
  await navigator.clipboard.write([new ClipboardItem({ "image/png": pngBlob })]);
}
