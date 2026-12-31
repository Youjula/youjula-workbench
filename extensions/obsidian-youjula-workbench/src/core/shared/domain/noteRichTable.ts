// yj-patch: domain:noteRichTable
export type TableAlign = "left" | "center" | "right" | null;

const MAX_TABLE_COLS = 64;
const MAX_TABLE_ROWS = 500;

export function matchFenceStart(
  trimmedLine: string,
): { fence: string; lang: string } | null {
  const m = /^(`{3,})([\s\S]*)$/.exec(trimmedLine);
  if (!m) return null;
  const fence = m[1];
  const rest = m[2];
  // Treat single-line ```inline``` spans as paragraph text, not a block fence
  if (rest.includes(fence)) return null;
  const langMatch = /^([a-zA-Z0-9_-]{1,32})/.exec(rest.trim());
  return { fence, lang: langMatch?.[1] ?? "" };
}

function splitTableRow(rawLine: string): string[] | null {
  const trimmed = rawLine.trim();
  if (!trimmed || !trimmed.includes("|")) return null;

  let start = 0;
  let end = trimmed.length;
  if (trimmed[start] === "|") start++;
  if (end > start && trimmed[end - 1] === "|") {
    let slashes = 0;
    for (let k = end - 2; k >= start && trimmed[k] === "\\"; k--) slashes++;
    if (slashes % 2 === 0) end--;
  }

  const cells: string[] = [];
  let cur = "";
  let inCode = false;
  let codeTicks = 0;

  for (let i = start; i < end; i++) {
    const ch = trimmed[i];
    if (ch === "`") {
      let run = 1;
      while (i + run < end && trimmed[i + run] === "`") run++;
      if (!inCode) {
        inCode = true;
        codeTicks = run;
      } else if (run === codeTicks) {
        inCode = false;
        codeTicks = 0;
      }
      cur += trimmed.slice(i, i + run);
      i += run - 1;
      continue;
    }
    if (!inCode && ch === "\\" && i + 1 < end && trimmed[i + 1] === "|") {
      cur += "|";
      i++;
      continue;
    }
    if (!inCode && ch === "|") {
      cells.push(cur.trim());
      if (cells.length >= MAX_TABLE_COLS) return null;
      cur = "";
      continue;
    }
    cur += ch;
  }
  cells.push(cur.trim());
  return cells.length > 0 ? cells : null;
}

function parseTableAlignments(rawLine: string): TableAlign[] | null {
  const trimmed = rawLine.trim();
  if (!trimmed || !trimmed.includes("|") || !trimmed.includes("-")) return null;
  const cells = splitTableRow(trimmed);
  if (!cells || cells.length === 0) return null;

  const hasOuterPipe = trimmed.startsWith("|") || trimmed.endsWith("|");
  const aligns: TableAlign[] = [];
  for (const cell of cells) {
    const minDash = cells.length === 1 && !hasOuterPipe ? 3 : 1;
    const m = /^(:?)(-{1,})(:?)$/.exec(cell);
    if (!m || m[2].length < minDash) return null;
    if (m[1] && m[3]) aligns.push("center");
    else if (m[3]) aligns.push("right");
    else if (m[1]) aligns.push("left");
    else aligns.push(null);
  }
  return aligns;
}

export function isMarkdownTableAt(
  lines: readonly string[],
  idx: number,
): boolean {
  if (idx < 0 || idx + 1 >= lines.length) return false;
  const header = splitTableRow(lines[idx]);
  if (!header) return false;
  const aligns = parseTableAlignments(lines[idx + 1]);
  return Boolean(aligns && aligns.length === header.length);
}

export function hasMarkdownTable(markdown: string, depth = 0): boolean {
  if (!markdown || !markdown.includes("|") || depth > 8) return false;
  const lines = markdown.replaceAll("\r\n", "\n").replaceAll("\r", "\n").split("\n");
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    const fenceOpen = matchFenceStart(trimmed);
    if (fenceOpen) {
      i++;
      while (i < lines.length && lines[i].trim() !== fenceOpen.fence) i++;
      continue;
    }
    if (/^>\s?/.test(trimmed)) {
      const inner: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        inner.push(lines[i].trim().replace(/^>\s?/, ""));
        i++;
      }
      i--;
      if (hasMarkdownTable(inner.join("\n"), depth + 1)) return true;
      continue;
    }
    if (isMarkdownTableAt(lines, i)) return true;
  }
  return false;
}

function isNonTableBlockLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (matchFenceStart(trimmed) !== null) return true;
  if (/^#{1,6}\s+/.test(trimmed)) return true;
  if (/^(?:-{3,}|\*{3,}|_{3,})\s*$/.test(trimmed)) return true;
  if (/^>\s?/.test(trimmed)) return true;
  if (/^\s*(?:[-*]\s+|\d+\.\s+)/.test(line)) return true;
  return false;
}

function alignAttr(align: TableAlign): string {
  return align ? ` class="yj-ta-${align}"` : "";
}

export function parseTableBlock(
  lines: readonly string[],
  startIdx: number,
  renderInline: (raw: string) => string,
): { html: string; nextIdx: number } | null {
  if (startIdx + 1 >= lines.length) return null;
  const header = splitTableRow(lines[startIdx]);
  if (!header) return null;
  const aligns = parseTableAlignments(lines[startIdx + 1]);
  if (!aligns || aligns.length !== header.length) return null;

  const colCount = header.length;
  const theadCells = header
    .map((cell, cIdx) => `<th${alignAttr(aligns[cIdx])}>${renderInline(cell)}</th>`)
    .join("");

  const bodyRows: string[] = [];
  let i = startIdx + 2;
  while (i < lines.length && bodyRows.length < MAX_TABLE_ROWS) {
    const raw = lines[i];
    if (isNonTableBlockLine(raw)) break;
    const rowCells = splitTableRow(raw);
    if (!rowCells) break;
    const tds: string[] = [];
    for (let c = 0; c < colCount; c++) {
      tds.push(`<td${alignAttr(aligns[c])}>${renderInline(rowCells[c] ?? "")}</td>`);
    }
    bodyRows.push(`<tr>${tds.join("")}</tr>`);
    i++;
  }

  const tbody = bodyRows.length > 0 ? `<tbody>${bodyRows.join("")}</tbody>` : "";
  const html = `<div class="yj-note-table-wrap"><table class="yj-note-table"><thead><tr>${theadCells}</tr></thead>${tbody}</table></div>`;
  return { html, nextIdx: i };
}
