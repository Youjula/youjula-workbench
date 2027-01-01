import { createDetachedElement, hostPortalRoot, type ExtractedPdfContent } from "../shared/index.ts";

interface PdfTextItemLike {
  str?: string;
  hasEOL?: boolean;
  transform?: number[];
}

interface PdfPageLike {
  getTextContent: () => Promise<{ items?: unknown[] }>;
  getViewport: (opts: { scale: number }) => { width: number; height: number };
  render: (opts: {
    canvasContext: CanvasRenderingContext2D;
    viewport: { width: number; height: number };
  }) => { promise: Promise<void> };
  cleanup?: () => void;
}

interface PdfDocumentLike {
  numPages: number;
  getPage: (pageNumber: number) => Promise<PdfPageLike>;
  destroy?: () => Promise<void> | void;
}

interface PdfDocumentTaskLike {
  promise: Promise<PdfDocumentLike>;
  destroy?: () => Promise<void> | void;
}

interface PdfJsLibLike {
  getDocument: (src: {
    data: Uint8Array;
    isEvalSupported?: boolean;
    disableFontFace?: boolean;
  }) => PdfDocumentTaskLike;
}

function reconstructPageText(items: readonly unknown[]): string {
  const parts: string[] = [];
  let lastY: number | null = null;

  for (const raw of items) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as PdfTextItemLike;
    if (typeof item.str !== "string") continue;
    const y =
      Array.isArray(item.transform) && typeof item.transform[5] === "number"
        ? item.transform[5]
        : null;
    if (lastY !== null && y !== null && Math.abs(y - lastY) > 3.5) {
      parts.push("\n");
    }
    parts.push(item.str);
    if (item.hasEOL) {
      parts.push("\n");
      lastY = null;
    } else if (y !== null) {
      lastY = y;
    }
  }

  return parts
    .join("")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

async function renderPdfPageToJpegDataUrl(
  page: PdfPageLike,
  maxEdgePx = 1280,
): Promise<string | null> {
  if (typeof document === "undefined") return null;
  const baseVp = page.getViewport({ scale: 1 });
  const longest = Math.max(baseVp.width, baseVp.height, 1);
  const scale = Math.min(2, maxEdgePx / longest);
  const viewport = page.getViewport({ scale });
  const canvas = createDetachedElement(hostPortalRoot().ownerDocument, "canvas");
  canvas.width = Math.max(1, Math.round(viewport.width));
  canvas.height = Math.max(1, Math.round(viewport.height));
  try {
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport }).promise;
    const url = canvas.toDataURL("image/jpeg", 0.82);
    return url.startsWith("data:image/") && url.length <= 750_000 ? url : null;
  } catch {
    return null;
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

/**
 * Extract readable text (or fallback page snapshots for scanned PDFs) using
 * Obsidian desktop's built-in `loadPdfJs()` runtime — zero external npm bundle bloat.
 */
export async function extractPdfWithObsidianPdfJs(
  loadPdfJsFn: (() => Promise<unknown>) | undefined,
  bytes: Uint8Array,
  opts?: { maxPages?: number; maxChars?: number; renderScannedPages?: number },
): Promise<ExtractedPdfContent | null> {
  if (!bytes || bytes.byteLength < 16) return null;
  const host = typeof window === "undefined" ? undefined : window as Window & {
    loadPdfJs?: () => Promise<unknown>;
    pdfjsLib?: unknown;
  };
  const loader = loadPdfJsFn ?? host?.loadPdfJs;
  const libRaw = typeof loader === "function" ? await loader() : host?.pdfjsLib;
  if (!libRaw || typeof (libRaw as PdfJsLibLike).getDocument !== "function") {
    return null;
  }
  const pdfjsLib = libRaw as PdfJsLibLike;
  const maxPages = Math.max(1, opts?.maxPages ?? 28);
  const maxChars = Math.max(400, opts?.maxChars ?? 6400);
  const renderScannedPages = Math.max(0, opts?.renderScannedPages ?? 1);

  // Pass a defensive copy because PDF.js transfers the ArrayBuffer to its worker.
  const loadingTask = pdfjsLib.getDocument({
    data: bytes.slice(),
    isEvalSupported: false,
    disableFontFace: true,
  });
  let doc: PdfDocumentLike | null = null;

  try {
    doc = await loadingTask.promise;
    const pageCount = Math.max(0, Number(doc.numPages) || 0);
    const inspectCount = Math.min(pageCount, maxPages);
    const pageBlocks: string[] = [];
    let collectedChars = 0;
    let lastReadPage = 0;

    for (let p = 1; p <= inspectCount; p++) {
      const page = await doc.getPage(p);
      try {
        const content = await page.getTextContent();
        const text = reconstructPageText(content.items ?? []);
        lastReadPage = p;
        if (text) {
          const block = pageCount > 1 ? `[第 ${p} 页]\n${text}` : text;
          pageBlocks.push(block);
          collectedChars += block.length;
          if (collectedChars >= maxChars) break;
        }
      } finally {
        page.cleanup?.();
      }
    }

    let joined = pageBlocks.join("\n\n").trim();
    if (joined.length > maxChars) {
      joined = `${joined.slice(0, maxChars)}\n...(共 ${pageCount} 页，已读取前 ${lastReadPage} 页)`;
    } else if (joined && lastReadPage < pageCount) {
      joined = `${joined}\n...(共 ${pageCount} 页，已读取前 ${lastReadPage} 页)`;
    }

    const nonWsChars = joined.replace(/\[第 \d+ 页\]|\s+/g, "").length;
    if (nonWsChars >= 24 || renderScannedPages === 0) {
      return { pageCount, text: joined };
    }

    // Scanned image PDF fallback: render first 1..N pages to JPEG data URLs for vision models
    const scannedPageImages: string[] = [];
    const renderCount = Math.min(pageCount, renderScannedPages);
    for (let p = 1; p <= renderCount; p++) {
      const page = await doc.getPage(p);
      try {
        const dataUrl = await renderPdfPageToJpegDataUrl(page);
        if (dataUrl) scannedPageImages.push(dataUrl);
      } finally {
        page.cleanup?.();
      }
    }
    return { pageCount, text: joined, scannedPageImages };
  } catch {
    return null;
  } finally {
    for (const handle of [doc, loadingTask]) {
      try {
        await handle?.destroy?.();
      } catch {
        // Still release the loading task if the document has already closed.
        continue;
      }
    }
  }
}
