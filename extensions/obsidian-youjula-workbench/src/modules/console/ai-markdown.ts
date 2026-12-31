import {
  escapeConsoleHtml,
  MAX_MARKDOWN_NESTING_DEPTH,
  parseInlineMarkdown,
} from "./ai-markdown-inline.ts";

export { escapeConsoleHtml };

type ConsoleListKind = "bullet" | "ordered" | "task";

interface ConsoleListItemMatch {
  indent: number;
  kind: ConsoleListKind;
  checked?: boolean;
  startNum?: number;
  text: string;
}

function matchConsoleListLine(line: string): ConsoleListItemMatch | null {
  const taskMatch = /^(\s*)[-*+]\s+\[([ xX])\]\s*(.*)$/.exec(line);
  if (taskMatch) {
    return {
      indent: taskMatch[1].replaceAll("\t", "  ").length,
      kind: "task",
      checked: taskMatch[2].toLowerCase() === "x",
      text: taskMatch[3],
    };
  }
  const bulletMatch = /^(\s*)[-*+]\s+(.*)$/.exec(line);
  if (bulletMatch) {
    return {
      indent: bulletMatch[1].replaceAll("\t", "  ").length,
      kind: "bullet",
      text: bulletMatch[2],
    };
  }
  const orderedMatch = /^(\s*)(\d+)\.\s+(.*)$/.exec(line);
  if (orderedMatch) {
    return {
      indent: orderedMatch[1].replaceAll("\t", "  ").length,
      kind: "ordered",
      startNum: Number(orderedMatch[2]),
      text: orderedMatch[3],
    };
  }
  return null;
}

function matchConsoleFenceStart(
  trimmedLine: string,
): { char: string; len: number; lang: string } | null {
  const m = /^(`{3,}|~{3,})(.*)$/.exec(trimmedLine);
  if (!m) return null;
  const fence = m[1];
  const char = fence[0];
  const rest = m[2];
  if (char === "`" && rest.includes("`")) return null;
  const langMatch = /^([a-zA-Z0-9_-]{1,32})/.exec(rest.trim());
  return { char, len: fence.length, lang: langMatch?.[1] ?? "" };
}

function isHorizontalRuleLine(trimmedLine: string): boolean {
  return /^(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,})$/.test(trimmedLine);
}

function splitTableCells(line: string): string[] | null {
  const trimmed = line.trim();
  if (!trimmed.includes("|")) return null;
  const cells: string[] = [];
  let cur = "";
  let inCode = false;
  let codeTicks = 0;

  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === "\\" && !inCode && i + 1 < trimmed.length && trimmed[i + 1] === "|") {
      cur += "|";
      i++;
      continue;
    }
    if (ch === "`") {
      let ticks = 1;
      while (trimmed[i + ticks] === "`") ticks++;
      if (!inCode) {
        inCode = true;
        codeTicks = ticks;
      } else if (ticks === codeTicks) {
        inCode = false;
        codeTicks = 0;
      }
      cur += trimmed.slice(i, i + ticks);
      i += ticks - 1;
      continue;
    }
    if (ch === "|" && !inCode) {
      cells.push(cur.trim());
      cur = "";
      continue;
    }
    cur += ch;
  }
  cells.push(cur.trim());

  if (trimmed.startsWith("|") && cells.length > 0 && cells[0] === "") {
    cells.shift();
  }
  if (
    trimmed.endsWith("|") &&
    !trimmed.endsWith("\\|") &&
    cells.length > 0 &&
    cells[cells.length - 1] === ""
  ) {
    cells.pop();
  }
  return cells.length > 0 ? cells : null;
}

type TableAlign = "" | "left" | "center" | "right";

function parseTableSeparator(line: string, colCount: number): TableAlign[] | null {
  const cells = splitTableCells(line);
  if (!cells || cells.length !== colCount) return null;
  const aligns: TableAlign[] = [];
  for (const cell of cells) {
    if (!/^:?-{1,}:?$/.test(cell)) return null;
    const left = cell.startsWith(":");
    const right = cell.endsWith(":");
    if (left && right) aligns.push("center");
    else if (right) aligns.push("right");
    else if (left) aligns.push("left");
    else aligns.push("");
  }
  return aligns;
}

function matchTableStart(
  lines: string[],
  idx: number,
): { headerCells: string[]; aligns: TableAlign[] } | null {
  if (idx + 1 >= lines.length) return null;
  const headerCells = splitTableCells(lines[idx]);
  if (!headerCells) return null;
  const aligns = parseTableSeparator(lines[idx + 1], headerCells.length);
  if (!aligns) return null;
  return { headerCells, aligns };
}

function isConsoleBlockStart(lines: string[], idx: number, depth: number): boolean {
  const line = lines[idx];
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (matchConsoleFenceStart(trimmed) !== null) return true;
  if (/^#{1,6}\s+/.test(trimmed)) return true;
  if (isHorizontalRuleLine(trimmed)) return true;
  if (depth < MAX_MARKDOWN_NESTING_DEPTH && /^>\s?/.test(trimmed)) return true;
  if (matchConsoleListLine(line) !== null) return true;
  return matchTableStart(lines, idx) !== null;
}

function parseConsoleListBlock(
  lines: string[],
  startIdx: number,
  baseIndent: number,
  kind: ConsoleListKind,
  depth: number,
): { html: string; nextIdx: number } {
  const items: string[] = [];
  let i = startIdx;
  let orderedStart: number | undefined;

  while (i < lines.length) {
    const matched = matchConsoleListLine(lines[i]);
    if (!matched || matched.indent < baseIndent) break;
    if (matched.indent === baseIndent && matched.kind !== kind) break;
    if (matched.indent > baseIndent) break;
    if (isHorizontalRuleLine(lines[i].trim())) break;

    if (kind === "ordered" && orderedStart === undefined && matched.startNum !== undefined) {
      orderedStart = matched.startNum;
    }

    const innerHtml = parseInlineMarkdown(matched.text);
    const isTask = matched.kind === "task";
    const checked = matched.checked === true;
    i++;

    let childrenHtml = "";
    if (depth < MAX_MARKDOWN_NESTING_DEPTH) {
      while (i < lines.length) {
        const trimmedNext = lines[i].trim();
        if (isHorizontalRuleLine(trimmedNext)) break;
        const next = matchConsoleListLine(lines[i]);
        if (!next || next.indent <= baseIndent) break;
        const sub = parseConsoleListBlock(lines, i, next.indent, next.kind, depth + 1);
        childrenHtml += sub.html;
        i = sub.nextIdx;
      }
    }

    if (isTask) {
      items.push(
        `<li class="yj-md-task-item"><input type="checkbox"${checked ? " checked" : ""} disabled /> <span>${innerHtml}</span>${childrenHtml}</li>`,
      );
    } else {
      items.push(`<li>${innerHtml}${childrenHtml}</li>`);
    }
  }

  if (kind === "ordered") {
    const startAttr =
      orderedStart !== undefined && Number.isInteger(orderedStart) && orderedStart !== 1
        ? ` start="${orderedStart}"`
        : "";
    return { html: `<ol${startAttr}>${items.join("")}</ol>`, nextIdx: i };
  }
  const ulClass = kind === "task" ? ' class="yj-md-task-list"' : "";
  return { html: `<ul${ulClass}>${items.join("")}</ul>`, nextIdx: i };
}

function renderConsoleBlockLines(lines: string[], depth = 0): string {
  const blocks: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    const fenceOpen = matchConsoleFenceStart(trimmed);
    if (fenceOpen) {
      i++;
      const codeLines: string[] = [];
      while (i < lines.length) {
        const closeTrimmed = lines[i].trim();
        if (
          closeTrimmed.length >= fenceOpen.len &&
          closeTrimmed.startsWith(fenceOpen.char.repeat(fenceOpen.len)) &&
          /^[`~]+$/.test(closeTrimmed)
        ) {
          i++;
          break;
        }
        codeLines.push(lines[i]);
        i++;
      }
      const langAttr = fenceOpen.lang
        ? ` class="language-${escapeConsoleHtml(fenceOpen.lang)}"`
        : "";
      blocks.push(
        `<pre><code${langAttr}>${escapeConsoleHtml(codeLines.join("\n"))}</code></pre>`,
      );
      continue;
    }

    const headMatch = /^(#{1,6})\s+(.*)$/.exec(trimmed);
    if (headMatch) {
      const level = headMatch[1].length;
      blocks.push(`<h${level}>${parseInlineMarkdown(headMatch[2])}</h${level}>`);
      i++;
      continue;
    }

    if (isHorizontalRuleLine(trimmed)) {
      blocks.push("<hr />");
      i++;
      continue;
    }

    if (depth < MAX_MARKDOWN_NESTING_DEPTH && /^>\s?/.test(trimmed)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ""));
        i++;
      }
      const inner = renderConsoleBlockLines(quoteLines, depth + 1) || "<p></p>";
      blocks.push(`<blockquote>${inner}</blockquote>`);
      continue;
    }

    const tableStart = matchTableStart(lines, i);
    if (tableStart) {
      const { headerCells, aligns } = tableStart;
      const thHtml = headerCells
        .map((cell, cIdx) => {
          const align = aligns[cIdx];
          const alignAttr = align ? ` style="text-align:${align}"` : "";
          return `<th${alignAttr}>${parseInlineMarkdown(cell)}</th>`;
        })
        .join("");
      i += 2;

      const bodyRows: string[] = [];
      while (i < lines.length) {
        const rowTrimmed = lines[i].trim();
        if (!rowTrimmed) break;
        if (
          matchConsoleFenceStart(rowTrimmed) !== null ||
          /^#{1,6}\s+/.test(rowTrimmed) ||
          isHorizontalRuleLine(rowTrimmed) ||
          (depth < MAX_MARKDOWN_NESTING_DEPTH && /^>\s?/.test(rowTrimmed)) ||
          matchConsoleListLine(lines[i]) !== null
        ) {
          break;
        }
        const rowCells = splitTableCells(lines[i]);
        if (!rowCells) break;
        const tds = headerCells
          .map((_, cIdx) => {
            const align = aligns[cIdx];
            const alignAttr = align ? ` style="text-align:${align}"` : "";
            return `<td${alignAttr}>${parseInlineMarkdown(rowCells[cIdx] ?? "")}</td>`;
          })
          .join("");
        bodyRows.push(`<tr>${tds}</tr>`);
        i++;
      }
      const tbodyHtml = bodyRows.length > 0 ? `<tbody>${bodyRows.join("")}</tbody>` : "";
      blocks.push(`<table><thead><tr>${thHtml}</tr></thead>${tbodyHtml}</table>`);
      continue;
    }

    const listMatch = matchConsoleListLine(line);
    if (listMatch) {
      const parsed = parseConsoleListBlock(lines, i, listMatch.indent, listMatch.kind, depth);
      blocks.push(parsed.html);
      i = parsed.nextIdx;
      continue;
    }

    const paraLines: string[] = [];
    while (i < lines.length && !isConsoleBlockStart(lines, i, depth)) {
      paraLines.push(lines[i]);
      i++;
    }
    if (paraLines.length === 0) {
      paraLines.push(lines[i]);
      i++;
    }
    blocks.push(`<p>${paraLines.map((pl) => parseInlineMarkdown(pl)).join("<br />")}</p>`);
  }

  return blocks.join("");
}

/**
 * Pure-TS XSS-safe Markdown-to-HTML renderer for Console AI chat messages.
 * Escapes all raw HTML, enforces http/https/mailto link protocol allowlists,
 * and caps block/inline nesting at depth <= 16.
 */
export function renderConsoleMarkdownHtml(markdown: string): string {
  const normalized = (markdown ?? "").replaceAll("\r\n", "\n").replaceAll("\r", "\n");
  if (!normalized.trim()) return "";
  return renderConsoleBlockLines(normalized.split("\n"), 0);
}
