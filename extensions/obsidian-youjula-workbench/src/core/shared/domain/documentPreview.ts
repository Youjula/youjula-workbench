// yj-patch: domain:documentMicroPreview
export const MAX_TABLE_ROWS = 100;
export const MAX_TABLE_COLS = 24;
export const MAX_DOC_PREVIEW_CHARS = 256 * 1024;
export const MAX_TABLE_CELL_CHARS = 500;
export const MAX_MICRO_PREVIEW_FILE_BYTES = 512 * 1024;
export const MAX_MICRO_SCAN_CHARS = 16 * 1024;
const MAX_JSON_PRETTY_BYTES = 64 * 1024;
const MAX_PREVIEW_LINE_CHARS = 160;

export type DocumentFormatId =
  | "csv"
  | "tsv"
  | "json"
  | "md"
  | "yaml"
  | "txt"
  | "pdf"
  | "docx"
  | "unknown";

export type DocumentTone =
  | "csv"
  | "json"
  | "md"
  | "yaml"
  | "txt"
  | "pdf"
  | "docx";

export type DocumentLayoutMode = "micro-preview" | "compact";

export type DocumentFormatMeta = {
  id: DocumentFormatId;
  badge: string;
  tone: DocumentTone;
  layoutMode: DocumentLayoutMode;
  subtitle: string;
  canInlineModal: boolean;
};

export type DocumentMicroMarkdownBlock = {
  kind: "title" | "quote" | "bullet" | "text";
  text: string;
};

export type DocumentMicroPreview =
  | {
      kind: "table";
      headers: string[];
      rows: string[][];
      caption: string;
    }
  | {
      kind: "code";
      lines: string[];
      caption: string;
    }
  | {
      kind: "markdown";
      blocks: DocumentMicroMarkdownBlock[];
      caption: string;
    }
  | {
      kind: "empty";
      message: string;
      caption: string;
    };

/** Parse CSV/TSV delimited text with bounded rows, columns, and cell length. */
export function parseDelimitedTable(
  rawText: string,
  delimiter: string,
): { rows: string[][]; colCount: number; truncated: boolean } {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let fieldClipped = false;
  let inQuotes = false;
  let truncated = rawText.length > MAX_DOC_PREVIEW_CHARS;
  const bounded = truncated ? rawText.slice(0, MAX_DOC_PREVIEW_CHARS) : rawText;
  const text = bounded.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");

  const pushCell = () => {
    if (row.length < MAX_TABLE_COLS) {
      row.push(field);
    } else {
      truncated = true;
    }
    field = "";
    fieldClipped = false;
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          if (field.length < MAX_TABLE_CELL_CHARS) field += '"';
          else if (!fieldClipped) {
            field += "…";
            fieldClipped = true;
            truncated = true;
          }
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        if (field.length < MAX_TABLE_CELL_CHARS) field += ch;
        else if (!fieldClipped) {
          field += "…";
          fieldClipped = true;
          truncated = true;
        }
      }
      continue;
    }
    if (ch === '"' && field.length === 0) {
      inQuotes = true;
      continue;
    }
    if (ch === delimiter) {
      pushCell();
      continue;
    }
    if (ch === "\n") {
      pushCell();
      if (row.some((c) => c.length > 0)) {
        rows.push(row);
        if (rows.length >= MAX_TABLE_ROWS) {
          if (i < text.length - 1) truncated = true;
          row = [];
          break;
        }
      }
      row = [];
      continue;
    }
    if (field.length < MAX_TABLE_CELL_CHARS) {
      field += ch;
    } else if (!fieldClipped) {
      field += "…";
      fieldClipped = true;
      truncated = true;
    }
  }

  if (rows.length < MAX_TABLE_ROWS && (field.length > 0 || row.length > 0)) {
    pushCell();
    if (row.some((c) => c.length > 0)) rows.push(row);
  }
  const colCount = rows.reduce((max, r) => Math.max(max, r.length), 0);
  return { rows, colCount, truncated };
}

/** Format byte size for compact display labels. */
export function formatByteSize(bytes?: number): string {
  if (!bytes || !Number.isFinite(bytes)) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Classify a document attachment into its display badge, tone, and default canvas layout mode. */
export function classifyDocumentFormat(
  mime?: string,
  fileName?: string,
): DocumentFormatMeta {
  const name = fileName ?? "";
  if (mime === "text/csv" || /\.(csv|tsv)$/i.test(name)) {
    const isTsv = /\.tsv$/i.test(name);
    return {
      id: isTsv ? "tsv" : "csv",
      badge: isTsv ? "TSV" : "CSV",
      tone: "csv",
      layoutMode: "micro-preview",
      subtitle: "表格数据",
      canInlineModal: true,
    };
  }
  if (mime === "application/json" || /\.json$/i.test(name)) {
    return {
      id: "json",
      badge: "JSON",
      tone: "json",
      layoutMode: "micro-preview",
      subtitle: "结构化配置",
      canInlineModal: true,
    };
  }
  if (mime === "text/markdown" || /\.(md|markdown)$/i.test(name)) {
    return {
      id: "md",
      badge: "MD",
      tone: "md",
      layoutMode: "micro-preview",
      subtitle: "只读文档归档",
      canInlineModal: true,
    };
  }
  if (/\.ya?ml$/i.test(name)) {
    return {
      id: "yaml",
      badge: "YAML",
      tone: "yaml",
      layoutMode: "micro-preview",
      subtitle: "YAML 配置",
      canInlineModal: true,
    };
  }
  if (mime === "text/plain" || /\.txt$/i.test(name)) {
    return {
      id: "txt",
      badge: "TXT",
      tone: "txt",
      layoutMode: "micro-preview",
      subtitle: "UTF-8 文本",
      canInlineModal: true,
    };
  }
  if (mime === "application/pdf" || /\.pdf$/i.test(name)) {
    return {
      id: "pdf",
      badge: "PDF",
      tone: "pdf",
      layoutMode: "compact",
      subtitle: "PDF 文档",
      canInlineModal: true,
    };
  }
  if (mime?.includes("wordprocessingml") || /\.docx$/i.test(name)) {
    return {
      id: "docx",
      badge: "DOCX",
      tone: "docx",
      layoutMode: "compact",
      subtitle: "Word 原件",
      canInlineModal: false,
    };
  }
  return {
    id: "unknown",
    badge: "DOC",
    tone: "txt",
    layoutMode: "compact",
    subtitle: "文档附件",
    canInlineModal: true,
  };
}

/** Return initial canvas placement size tailored to micro-preview vs compact document cards. */
export function defaultDocumentPlacementSize(
  mime?: string,
  fileName?: string,
): { w: number; h: number } {
  const meta = classifyDocumentFormat(mime, fileName);
  // Keep compact height >= 100 so nodeCapabilities default minHeight (100) holds.
  return meta.layoutMode === "compact"
    ? { w: 340, h: 100 }
    : { w: 340, h: 224 };
}

function clipPreviewLine(text: string): string {
  return text.length > MAX_PREVIEW_LINE_CHARS
    ? `${text.slice(0, MAX_PREVIEW_LINE_CHARS)}…`
    : text;
}

function stripMarkdownInline(text: string): string {
  return text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .trim();
}

function takeFirstNonEmptyLines(text: string, limit: number): string[] {
  const lines = text.split("\n");
  let start = 0;
  while (start < lines.length && lines[start].trim() === "") start++;
  return lines.slice(start, start + limit).map(clipPreviewLine);
}

function buildTableMicroPreview(
  format: "csv" | "tsv",
  cleanText: string,
): DocumentMicroPreview {
  const scanTruncated = cleanText.length > MAX_MICRO_SCAN_CHARS;
  const slice = scanTruncated ? cleanText.slice(0, MAX_MICRO_SCAN_CHARS) : cleanText;
  const parsed = parseDelimitedTable(slice, format === "tsv" ? "\t" : ",");
  if (parsed.rows.length === 0) {
    return { kind: "empty", message: "（空表格）", caption: "表格数据" };
  }
  const colCap = Math.min(3, Math.max(1, parsed.colCount));
  const headers = Array.from({ length: colCap }, (_, idx) => {
    const val = parsed.rows[0]?.[idx]?.trim() ?? "";
    return clipPreviewLine(val || `列 ${idx + 1}`);
  });
  const rows = parsed.rows
    .slice(1, 4)
    .map((cells) =>
      Array.from({ length: colCap }, (_, idx) => clipPreviewLine(cells[idx] ?? "")),
    );
  const rowSuffix = parsed.truncated || scanTruncated ? "+" : "";
  return {
    kind: "table",
    headers,
    rows,
    caption: `${parsed.rows.length}${rowSuffix} 行 × ${parsed.colCount} 列 · 摘要实景`,
  };
}

function buildCodeMicroPreview(
  format: "json" | "yaml" | "txt",
  cleanText: string,
): DocumentMicroPreview {
  if (format === "json") {
    if (cleanText.length <= MAX_JSON_PRETTY_BYTES) {
      try {
        const formatted = JSON.stringify(JSON.parse(cleanText), null, 2);
        return {
          kind: "code",
          lines: takeFirstNonEmptyLines(formatted, 4),
          caption: "结构化配置 · 已自动缩进",
        };
      } catch {
        // Invalid or partial JSON falls back to raw first lines.
      }
    }
    const rawSlice = cleanText.slice(0, MAX_MICRO_SCAN_CHARS);
    return {
      kind: "code",
      lines: takeFirstNonEmptyLines(rawSlice, 4),
      caption: "JSON 文本 · 前 4 行摘要",
    };
  }
  const rawSlice = cleanText.slice(0, MAX_MICRO_SCAN_CHARS);
  return {
    kind: "code",
    lines: takeFirstNonEmptyLines(rawSlice, 4),
    caption: format === "yaml" ? "YAML 配置 · 前 4 行摘要" : "UTF-8 文本 · 前 4 行摘要",
  };
}

function buildMarkdownMicroPreview(cleanText: string): DocumentMicroPreview {
  let slice = cleanText.slice(0, MAX_MICRO_SCAN_CHARS);
  if (slice.startsWith("---\n")) {
    const endIdx = slice.indexOf("\n---\n", 4);
    if (endIdx !== -1) {
      slice = slice.slice(endIdx + 5);
    }
  }
  const blocks: DocumentMicroMarkdownBlock[] = [];
  for (const rawLine of slice.split("\n")) {
    if (blocks.length >= 4) break;
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("```") || /^[-*_]{3,}$/.test(trimmed)) {
      continue;
    }
    const headingMatch = /^#{1,6}\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      const text = stripMarkdownInline(headingMatch[1]);
      if (text) blocks.push({ kind: "title", text: clipPreviewLine(text) });
      continue;
    }
    const quoteMatch = /^>\s*(.+)$/.exec(trimmed);
    if (quoteMatch) {
      const text = stripMarkdownInline(quoteMatch[1]);
      if (text) blocks.push({ kind: "quote", text: clipPreviewLine(text) });
      continue;
    }
    const bulletMatch = /^(?:[-*+•]|\d+\.)\s+(.+)$/.exec(trimmed);
    if (bulletMatch) {
      const text = stripMarkdownInline(bulletMatch[1]);
      if (text) blocks.push({ kind: "bullet", text: clipPreviewLine(`• ${text}`) });
      continue;
    }
    const text = stripMarkdownInline(trimmed);
    if (text) blocks.push({ kind: "text", text: clipPreviewLine(text) });
  }
  if (blocks.length === 0) {
    return { kind: "empty", message: "（空 Markdown）", caption: "只读文档归档" };
  }
  return {
    kind: "markdown",
    blocks,
    caption: "只读文档归档",
  };
}

/** Build a compact card-level micro-preview payload from raw UTF-8 document text. */
export function buildDocumentMicroPreview(
  format: DocumentFormatId,
  rawText: string,
): DocumentMicroPreview {
  const cleanText = rawText.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  if (!cleanText.trim()) {
    return { kind: "empty", message: "（空文档）", caption: "UTF-8 文本" };
  }
  if (format === "csv" || format === "tsv") {
    return buildTableMicroPreview(format, cleanText);
  }
  if (format === "md") {
    return buildMarkdownMicroPreview(cleanText);
  }
  if (format === "json" || format === "yaml" || format === "txt") {
    return buildCodeMicroPreview(format, cleanText);
  }
  return {
    kind: "code",
    lines: takeFirstNonEmptyLines(cleanText.slice(0, MAX_MICRO_SCAN_CHARS), 4),
    caption: "文档摘要",
  };
}
