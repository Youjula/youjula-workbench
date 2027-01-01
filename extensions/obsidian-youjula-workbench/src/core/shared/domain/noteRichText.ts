// yj-patch: domain:noteRichText
// yj-patch: noteRichText:markdownTables
import { hasMarkdownTable, isMarkdownTableAt, matchFenceStart, parseTableBlock } from "./noteRichTable";

export { hasMarkdownTable };
export const DEFAULT_HIGHLIGHT_YELLOW = "#fef08a";

export interface RichColorSwatch {
  label: string;
  value: string;
}

export const NOTE_TEXT_COLORS: readonly RichColorSwatch[] = [
  { label: "默认", value: "" },
  { label: "中灰", value: "#71717a" },
  { label: "红色", value: "#dc2626" },
  { label: "橙色", value: "#d97706" },
  { label: "绿色", value: "#16a34a" },
  { label: "蓝色", value: "#2563eb" },
  { label: "紫色", value: "#7c3aed" },
];

export const NOTE_HIGHLIGHT_COLORS: readonly RichColorSwatch[] = [
  { label: "无高亮", value: "" },
  { label: "黄色", value: "#fef08a" },
  { label: "绿色", value: "#bbf7d0" },
  { label: "蓝色", value: "#bfdbfe" },
  { label: "粉色", value: "#fbcfe8" },
  { label: "橙色", value: "#fed7aa" },
  { label: "紫色", value: "#e9d5ff" },
];

export interface RichMark {
  type: string;
  attrs?: Record<string, unknown>;
}

export interface RichDocNode {
  type?: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: RichMark[];
  content?: RichDocNode[];
}

// yj-patch: noteRichText:singlePassEscape (no-op fast path; same output as chained replaceAll)
const HTML_ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const HTML_ESCAPE_TEST = /[&<>"']/;
const HTML_ESCAPE_ALL = /[&<>"']/g;
export function escapeHtml(raw: string): string {
  return HTML_ESCAPE_TEST.test(raw) ? raw.replace(HTML_ESCAPE_ALL, (ch) => HTML_ESCAPES[ch]) : raw;
}

export function isSafeRichColor(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;
  const hex3 = /^#([0-9a-f]{3})$/i.exec(s);
  if (hex3) {
    const [r, g, b] = hex3[1].toLowerCase().split("");
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  const hex6 = /^#([0-9a-f]{6})$/i.exec(s);
  if (hex6) return `#${hex6[1].toLowerCase()}`;
  const rgb = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*(?:1|1\.0+|0?\.\d+))?\s*\)$/i.exec(
    s,
  );
  if (rgb) {
    const nums = [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
    if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
    const hex = nums.map((n) => n.toString(16).padStart(2, "0")).join("");
    return `#${hex}`;
  }
  return null;
}

export function isSafeRichHref(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || /[<>]/.test(trimmed)) return null;
  for (let i = 0; i < trimmed.length; i++) {
    const code = trimmed.charCodeAt(i);
    if (code <= 32 || code === 127) return null;
  }
  if (trimmed.startsWith("//") || (trimmed.startsWith("/") && trimmed.includes("\\"))) return null;
  if (trimmed.startsWith("/") || trimmed.startsWith("#")) return trimmed;
  if (/^(?:https?|mailto):/i.test(trimmed)) {
    try {
      const u = new URL(trimmed);
      if (["http:", "https:", "mailto:"].includes(u.protocol)) return trimmed;
    } catch {
      return null;
    }
  }
  return null;
}

function parseSingleStyleAttr(
  rawStyle: string,
  expectedProp: "color" | "background-color",
): string | null {
  const decls = rawStyle.split(";").map((d) => d.trim()).filter(Boolean);
  if (decls.length === 0) return null;
  let foundColor: string | null = null;
  for (const decl of decls) {
    const colonIdx = decl.indexOf(":");
    if (colonIdx <= 0) return null;
    const prop = decl.slice(0, colonIdx).trim().toLowerCase();
    const val = decl.slice(colonIdx + 1).trim();
    if (prop === expectedProp) {
      const safe = isSafeRichColor(val);
      if (!safe) return null;
      foundColor = safe;
    } else if (expectedProp === "background-color" && prop === "color" && val.toLowerCase() === "inherit") {
      continue;
    } else {
      return null;
    }
  }
  return foundColor;
}

// yj-patch: noteRichText:asciiLowerAndGuard
function asciiLower(raw: string): string {
  return /[A-Z]/.test(raw) ? raw.replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32)) : raw;
}
function findClosedInlineTag(
  raw: string,
  lower: string,
  tag: string,
  contentStart: number,
): { innerRaw: string; nextIdx: number; missingClose: boolean } | null {
  if (lower.indexOf(`</${tag}`, contentStart) === -1) {
    return { innerRaw: "", nextIdx: -1, missingClose: true };
  }
  const closeStart = findMatchingTagClose(raw, tag, tag, contentStart, lower);
  const gt = closeStart >= contentStart ? raw.indexOf(">", closeStart) : -1;
  if (gt >= closeStart && closeStart >= contentStart) {
    return { innerRaw: raw.slice(contentStart, closeStart), nextIdx: gt + 1, missingClose: false };
  }
  return null;
}

function findMatchingTagClose(
  src: string,
  openTag: string,
  closeTag: string,
  fromIdx: number,
  lowerSrc = asciiLower(src),
): number {
  const closeNeedle = `</${closeTag}`;
  if (lowerSrc.indexOf(closeNeedle, fromIdx) === -1) return -1;
  let depth = 1;
  let i = fromIdx;
  const openNeedle = `<${openTag}`;
  while (i < lowerSrc.length) {
    const lt = lowerSrc.indexOf("<", i);
    if (lt === -1) return -1;
    if (lowerSrc.startsWith(openNeedle, lt)) {
      const nextCh = lowerSrc.charCodeAt(lt + openNeedle.length);
      if (nextCh === 32 || nextCh === 9 || nextCh === 10 || nextCh === 13 || nextCh === 62) {
        depth++;
        i = lt + openNeedle.length;
        continue;
      }
    } else if (lowerSrc.startsWith(closeNeedle, lt)) {
      let end = lt + closeNeedle.length;
      while (end < lowerSrc.length && (lowerSrc[end] === " " || lowerSrc[end] === "\t")) end++;
      if (lowerSrc[end] === ">") {
        depth--;
        if (depth === 0) return lt;
        i = end + 1;
        continue;
      }
    }
    i = lt + 1;
  }
  return -1;
}

// yj-patch: noteRichText:avoidSlicePerChar
// yj-patch: noteRichText:depthGuard
const MAX_PARSE_DEPTH = 32;
const SPAN_OPEN_RE = /<span\s+style\s*=\s*(?:"([^"]*)"|'([^']*)')\s*>/iy;
const MARK_OPEN_RE = /<mark\s+style\s*=\s*(?:"([^"]*)"|'([^']*)')\s*>/iy;
const LINK_RE = /\[([^\]\n]+)\]\(\s*(?:<([^>\n]+)>|([^)\s\n]+))\s*\)/y;
const HIGHLIGHT_RE = /==([^\n]+?)==/y;
const BOLD_EM_RE = /\*\*\*([^\n*][^\n]*?)\*\*\*/y;
const BOLD_RE = /\*\*([^\n]+?)\*\*/y;
const STRIKE_RE = /~~([^\n]+?)~~/y;
const EM_RE = /\*([^*\n]+?)\*/y;

function isInlineTriggerChar(ch: string): boolean {
  return ch === "`" || ch === "<" || ch === "[" || ch === "=" || ch === "*" || ch === "~";
}

// yj-patch: noteRichText:linearUnclosedGuard
function parseInlineMarkdown(raw: string, inLink = false, depth = 0): string {
  if (depth >= MAX_PARSE_DEPTH) return escapeHtml(raw);
  // yj-patch: noteRichText:lazyRawLower (eager toLowerCase per recursive call hit a V8 cliff)
  let rawLower: string | undefined;
  let out = "";
  let i = 0;
  let noTick = false;
  let noLink = false;
  let noHl = false;
  let noBoldEm = false;
  let noBold = false;
  let noStrike = false;
  let noEm = false;
  let noSpanClose = false;
  let noMarkClose = false;
  let noUClose = false;

  while (i < raw.length) {
    // 1. Inline code span (`code` or ``code``)
    if (raw[i] === "`" && !noTick) {
      let tickLen = 1;
      while (raw[i + tickLen] === "`") tickLen++;
      const fence = "`".repeat(tickLen);
      const endIdx = raw.indexOf(fence, i + tickLen);
      if (endIdx > i + tickLen) {
        const inner = raw.slice(i + tickLen, endIdx);
        const trimmedCode =
          inner.length >= 2 && inner.startsWith(" ") && inner.endsWith(" ") && inner.trim()
            ? inner.slice(1, -1)
            : inner;
        out += `<code>${escapeHtml(trimmedCode)}</code>`;
        i = endIdx + tickLen;
        continue;
      }
      if (tickLen === 1 && raw.indexOf("`", i + 1) === -1) noTick = true;
    }

    // 2. Whitelisted colored <span style="color:...">...</span>
    if (!noSpanClose && raw.startsWith("<span", i)) {
      SPAN_OPEN_RE.lastIndex = i;
      const openMatch = SPAN_OPEN_RE.exec(raw);
      const safeColor = openMatch ? parseSingleStyleAttr(openMatch[1] ?? openMatch[2] ?? "", "color") : null;
      if (openMatch && safeColor) {
        const res = findClosedInlineTag(raw, (rawLower ??= asciiLower(raw)), "span", i + openMatch[0].length);
        if (res?.missingClose) noSpanClose = true;
        else if (res) {
          out += `<span style="color: ${safeColor}">${parseInlineMarkdown(res.innerRaw, inLink, depth + 1)}</span>`;
          i = res.nextIdx;
          continue;
        }
      }
    }

    // 3. Whitelisted highlighted <mark style="background-color:...">...</mark>
    if (!noMarkClose && raw.startsWith("<mark", i)) {
      MARK_OPEN_RE.lastIndex = i;
      const openMatch = MARK_OPEN_RE.exec(raw);
      const safeBg = openMatch ? parseSingleStyleAttr(openMatch[1] ?? openMatch[2] ?? "", "background-color") : null;
      if (openMatch && safeBg) {
        const res = findClosedInlineTag(raw, (rawLower ??= asciiLower(raw)), "mark", i + openMatch[0].length);
        if (res?.missingClose) noMarkClose = true;
        else if (res) {
          out += `<mark data-color="${safeBg}" style="background-color: ${safeBg}">${parseInlineMarkdown(res.innerRaw, inLink, depth + 1)}</mark>`;
          i = res.nextIdx;
          continue;
        }
      }
    }

    // 4. Whitelisted <u>...</u>
    if (!noUClose && raw.startsWith("<u>", i)) {
      const res = findClosedInlineTag(raw, (rawLower ??= asciiLower(raw)), "u", i + 3);
      if (res?.missingClose) noUClose = true;
      else if (res) {
        out += `<u>${parseInlineMarkdown(res.innerRaw, inLink, depth + 1)}</u>`;
        i = res.nextIdx;
        continue;
      }
    }

    // 5. Markdown links [label](href)
    if (!inLink && !noLink && raw[i] === "[") {
      if (raw.indexOf("](", i + 1) === -1 || raw.indexOf(")", i + 3) === -1) {
        noLink = true;
      } else {
        LINK_RE.lastIndex = i;
        const linkMatch = LINK_RE.exec(raw);
        if (linkMatch) {
          const matchLen = linkMatch[0].length;
          const label = linkMatch[1];
          const safeHref = isSafeRichHref(linkMatch[2] ?? linkMatch[3] ?? "");
          if (safeHref) {
            const innerHtml = parseInlineMarkdown(label, true, depth + 1);
            out += `<a href="${escapeHtml(safeHref)}" target="_blank" rel="noopener noreferrer">${innerHtml}</a>`;
            i += matchLen;
            continue;
          }
        }
      }
    }

    // 6. Native Obsidian highlight ==text== (supports boundary whitespace)
    if (!noHl && raw.startsWith("==", i)) {
      HIGHLIGHT_RE.lastIndex = i;
      const hlMatch = HIGHLIGHT_RE.exec(raw);
      if (hlMatch && hlMatch[1].trim()) {
        const matchLen = hlMatch[0].length;
        const innerRaw = hlMatch[1];
        out += `<mark data-color="${DEFAULT_HIGHLIGHT_YELLOW}" style="background-color: ${DEFAULT_HIGHLIGHT_YELLOW}">${parseInlineMarkdown(innerRaw, inLink, depth + 1)}</mark>`;
        i += matchLen;
        continue;
      }
      if (!hlMatch && raw.indexOf("==", i + 2) === -1) noHl = true;
    }

    // 7. Bold + Italic ***text***
    if (!noBoldEm && raw.startsWith("***", i)) {
      BOLD_EM_RE.lastIndex = i;
      const boldEmMatch = BOLD_EM_RE.exec(raw);
      if (boldEmMatch) {
        const matchLen = boldEmMatch[0].length;
        const innerRaw = boldEmMatch[1];
        out += `<strong><em>${parseInlineMarkdown(innerRaw, inLink, depth + 1)}</em></strong>`;
        i += matchLen;
        continue;
      }
      if (raw.indexOf("***", i + 3) === -1) noBoldEm = true;
    }

    // 8. Bold **text**
    if (!noBold && raw.startsWith("**", i)) {
      BOLD_RE.lastIndex = i;
      const boldMatch = BOLD_RE.exec(raw);
      if (boldMatch) {
        const matchLen = boldMatch[0].length;
        const innerRaw = boldMatch[1];
        out += `<strong>${parseInlineMarkdown(innerRaw, inLink, depth + 1)}</strong>`;
        i += matchLen;
        continue;
      }
      if (raw.indexOf("**", i + 2) === -1) noBold = true;
    }

    // 8. Strikethrough ~~text~~
    if (!noStrike && raw.startsWith("~~", i)) {
      STRIKE_RE.lastIndex = i;
      const strikeMatch = STRIKE_RE.exec(raw);
      if (strikeMatch) {
        const matchLen = strikeMatch[0].length;
        const innerRaw = strikeMatch[1];
        out += `<s>${parseInlineMarkdown(innerRaw, inLink, depth + 1)}</s>`;
        i += matchLen;
        continue;
      }
      if (raw.indexOf("~~", i + 2) === -1) noStrike = true;
    }

    // 9. Italic *text* (only outside **...**)
    if (!noEm && raw[i] === "*" && raw[i + 1] !== "*") {
      EM_RE.lastIndex = i;
      const emMatch = EM_RE.exec(raw);
      if (emMatch && emMatch[1].trim()) {
        const matchLen = emMatch[0].length;
        const innerRaw = emMatch[1];
        out += `<em>${parseInlineMarkdown(innerRaw, inLink, depth + 1)}</em>`;
        i += matchLen;
        continue;
      }
      if (!emMatch && raw.indexOf("*", i + 1) === -1) noEm = true;
    }

    // 10. Plain escaped run (neutralizes any raw HTML tags cleanly without per-char slices)
    const plainStart = i;
    i++;
    while (i < raw.length && !isInlineTriggerChar(raw[i])) {
      i++;
    }
    out += escapeHtml(raw.slice(plainStart, i));
  }

  return out;
}

export type ListKind = "bullet" | "ordered" | "task";

interface ListItemMatch {
  indent: number;
  kind: ListKind;
  checked?: boolean;
  text: string;
}

function matchListLine(line: string): ListItemMatch | null {
  const taskMatch = /^(\s*)[-*]\s+\[([ xX])\]\s*(.*)$/.exec(line);
  if (taskMatch) {
    return {
      indent: taskMatch[1].replaceAll("\t", "  ").length,
      kind: "task",
      checked: taskMatch[2].toLowerCase() === "x",
      text: taskMatch[3],
    };
  }
  const bulletMatch = /^(\s*)[-*]\s+(.*)$/.exec(line);
  if (bulletMatch) {
    return {
      indent: bulletMatch[1].replaceAll("\t", "  ").length,
      kind: "bullet",
      text: bulletMatch[2],
    };
  }
  const orderedMatch = /^(\s*)\d+\.\s+(.*)$/.exec(line);
  if (orderedMatch) {
    return {
      indent: orderedMatch[1].replaceAll("\t", "  ").length,
      kind: "ordered",
      text: orderedMatch[2],
    };
  }
  return null;
}

function isBlockStartLine(lines: string[], idx: number): boolean {
  const line = lines[idx];
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (matchFenceStart(trimmed) !== null) return true;
  if (/^#{1,3}\s+/.test(trimmed)) return true;
  if (/^(?:-{3,}|\*{3,}|_{3,})\s*$/.test(trimmed)) return true;
  if (/^>\s?/.test(trimmed)) return true;
  if (matchListLine(line) !== null) return true;
  return isMarkdownTableAt(lines, idx);
}

function parseListBlock(
  lines: string[],
  startIdx: number,
  baseIndent: number,
  kind: ListKind,
  depth = 0,
): { html: string; nextIdx: number } {
  const items: string[] = [];
  let i = startIdx;

  while (i < lines.length) {
    const matched = matchListLine(lines[i]);
    if (!matched || matched.indent < baseIndent) break;
    if (matched.indent === baseIndent && matched.kind !== kind) break;
    if (matched.indent > baseIndent && depth < MAX_PARSE_DEPTH) {
      break;
    }

    const itemInnerText = parseInlineMarkdown(matched.text);
    const isTask = matched.kind === "task";
    const checked = matched.checked === true;
    i++;

    let childrenHtml = "";
    if (depth < MAX_PARSE_DEPTH) {
      while (i < lines.length) {
        const next = matchListLine(lines[i]);
        if (!next || next.indent <= baseIndent) break;
        const sub = parseListBlock(lines, i, next.indent, next.kind, depth + 1);
        childrenHtml += sub.html;
        i = sub.nextIdx;
      }
    }

    if (isTask) {
      items.push(
        `<li data-type="taskItem" data-checked="${checked ? "true" : "false"}"><label><input type="checkbox"${checked ? ' checked="checked"' : ""} disabled="disabled" /><span></span></label><div><p>${itemInnerText}</p>${childrenHtml}</div></li>`,
      );
    } else {
      items.push(`<li><p>${itemInnerText}</p>${childrenHtml}</li>`);
    }
  }

  const html =
    kind === "task"
      ? `<ul data-type="taskList">${items.join("")}</ul>`
      : kind === "ordered"
        ? `<ol>${items.join("")}</ol>`
        : `<ul>${items.join("")}</ul>`;
  return { html, nextIdx: i };
}

function renderBlockLines(lines: string[], depth = 0): string {
  const blocks: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Fenced code block (must share exact condition with isBlockStartLine)
    const fenceOpen = matchFenceStart(trimmed);
    if (fenceOpen) {
      const { fence, lang } = fenceOpen;
      i++;
      const codeLines: string[] = [];
      while (i < lines.length && lines[i].trim() !== fence) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length && lines[i].trim() === fence) i++;
      const langAttr = lang ? ` class="language-${escapeHtml(lang)}"` : "";
      blocks.push(`<pre><code${langAttr}>${escapeHtml(codeLines.join("\n"))}</code></pre>`);
      continue;
    }

    // Headings H1-H3
    const headMatch = /^(#{1,3})\s+([\s\S]*)$/.exec(trimmed);
    if (headMatch) {
      const level = headMatch[1].length;
      blocks.push(`<h${level}>${parseInlineMarkdown(headMatch[2])}</h${level}>`);
      i++;
      continue;
    }

    // Horizontal rule
    if (/^(?:-{3,}|\*{3,}|_{3,})\s*$/.test(trimmed)) {
      blocks.push("<hr>");
      i++;
      continue;
    }

    // Blockquote
    if (/^>\s?/.test(trimmed)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ""));
        i++;
      }
      if (depth >= MAX_PARSE_DEPTH) {
        const flat = quoteLines.map((l) => escapeHtml(l.replace(/^(?:>\s?)+/, ""))).join("<br>");
        blocks.push(`<blockquote><p>${flat}</p></blockquote>`);
      } else {
        const inner = renderBlockLines(quoteLines, depth + 1) || "<p></p>";
        blocks.push(`<blockquote>${inner}</blockquote>`);
      }
      continue;
    }

    // Bullet / Ordered / Task list
    const listMatch = matchListLine(line);
    if (listMatch) {
      const parsed = parseListBlock(lines, i, listMatch.indent, listMatch.kind);
      blocks.push(parsed.html);
      i = parsed.nextIdx;
      continue;
    }

    // Markdown GFM pipe table
    const tableParsed = parseTableBlock(lines, i, parseInlineMarkdown);
    if (tableParsed) {
      blocks.push(tableParsed.html);
      i = tableParsed.nextIdx;
      continue;
    }

    // Paragraph (join adjacent plain lines with <br>)
    const paraLines: string[] = [];
    while (i < lines.length && (paraLines.length === 0 || !isBlockStartLine(lines, i))) {
      paraLines.push(lines[i]);
      i++;
    }
    blocks.push(`<p>${paraLines.map((pl) => parseInlineMarkdown(pl)).join("<br>")}</p>`);
  }

  return blocks.join("");
}

export function markdownToRichHtml(markdown: string): string {
  const normalized = (markdown ?? "").replaceAll("\r\n", "\n").replaceAll("\r", "\n");
  if (!normalized.trim()) return "";
  return renderBlockLines(normalized.split("\n"));
}
