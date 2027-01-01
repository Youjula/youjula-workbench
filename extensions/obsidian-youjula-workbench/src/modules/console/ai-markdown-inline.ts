export const MAX_MARKDOWN_NESTING_DEPTH = 16;

// Single pass with a no-op fast path; identical to chained replaceAll (& first).
const HTML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};
const HTML_ESCAPE_TEST = /[&<>"']/;
const HTML_ESCAPE_ALL = /[&<>"']/g;

export function escapeConsoleHtml(raw: string): string {
  return HTML_ESCAPE_TEST.test(raw)
    ? raw.replace(HTML_ESCAPE_ALL, (ch) => HTML_ESCAPES[ch])
    : raw;
}

function isSafeConsoleHref(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  if (/[<>"]/.test(trimmed)) return null;
  for (let i = 0; i < trimmed.length; i++) {
    const code = trimmed.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f) return null;
  }
  if (!/^(?:https?|mailto):/i.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.hostname ? trimmed : null;
    }
    if (parsed.protocol === "mailto:") {
      return !trimmed.slice(7).startsWith("//") && parsed.pathname.length > 0
        ? trimmed
        : null;
    }
    return null;
  } catch {
    return null;
  }
}

function findClosingBackticks(raw: string, fromIdx: number, tickLen: number): number {
  let i = fromIdx;
  while (i < raw.length) {
    if (raw[i] === "`") {
      let run = 1;
      while (raw[i + run] === "`") run++;
      if (run === tickLen) return i;
      i += run;
      continue;
    }
    i++;
  }
  return -1;
}

function matchMarkdownLink(
  raw: string,
  startIdx: number,
): { label: string; href: string; nextIdx: number } | null {
  if (raw[startIdx] !== "[") return null;
  let i = startIdx + 1;
  let bracketDepth = 1;
  while (i < raw.length) {
    const ch = raw[i];
    if (ch === "\n") return null;
    if (ch === "\\" && i + 1 < raw.length) {
      i += 2;
      continue;
    }
    if (ch === "`") {
      let ticks = 1;
      while (raw[i + ticks] === "`") ticks++;
      const closeTicks = findClosingBackticks(raw, i + ticks, ticks);
      if (closeTicks >= 0) {
        i = closeTicks + ticks;
        continue;
      }
    }
    if (ch === "[") bracketDepth++;
    else if (ch === "]") {
      bracketDepth--;
      if (bracketDepth === 0) break;
    }
    i++;
  }
  if (bracketDepth !== 0 || raw[i + 1] !== "(") return null;

  const label = raw.slice(startIdx + 1, i);
  if (!label) return null;

  let j = i + 2;
  while (j < raw.length && (raw[j] === " " || raw[j] === "\t")) j++;
  if (j >= raw.length || raw[j] === "\n") return null;

  let href = "";
  if (raw[j] === "<") {
    const closeAngle = raw.indexOf(">", j + 1);
    if (closeAngle < 0) return null;
    const candidate = raw.slice(j + 1, closeAngle);
    if (candidate.includes("\n")) return null;
    let after = closeAngle + 1;
    while (after < raw.length && (raw[after] === " " || raw[after] === "\t")) after++;
    if (raw[after] !== ")") return null;
    href = candidate.trim();
    j = after + 1;
  } else {
    let parenDepth = 0;
    const urlStart = j;
    let urlEnd = -1;
    while (j < raw.length) {
      const ch = raw[j];
      if (ch === "\n") return null;
      if (ch === "\\" && j + 1 < raw.length) {
        j += 2;
        continue;
      }
      if (ch === "(") {
        parenDepth++;
        if (parenDepth > 8) return null;
      } else if (ch === ")") {
        if (parenDepth === 0) {
          urlEnd = j;
          j++;
          break;
        }
        parenDepth--;
      }
      j++;
    }
    if (urlEnd < 0) return null;
    href = raw.slice(urlStart, urlEnd).trim();
    if (!href || /\s/.test(href)) return null;
  }

  return { label, href, nextIdx: j };
}

function matchAutolink(
  raw: string,
  startIdx: number,
): { url: string; nextIdx: number } | null {
  if (!raw.startsWith("https://", startIdx) && !raw.startsWith("http://", startIdx)) {
    return null;
  }
  if (startIdx > 0 && /[A-Za-z0-9]/.test(raw[startIdx - 1])) {
    return null;
  }
  let end = startIdx;
  while (end < raw.length && !/[\s<>\]"'`]/.test(raw[end])) {
    end++;
  }
  let candidate = raw.slice(startIdx, end);
  while (candidate.length > 0) {
    const last = candidate[candidate.length - 1];
    if (/[.,;:!?。，；：！？、】）]/.test(last)) {
      candidate = candidate.slice(0, -1);
      continue;
    }
    if (last === ")") {
      let opens = 0;
      let closes = 0;
      for (let k = 0; k < candidate.length; k++) {
        if (candidate[k] === "(") opens++;
        else if (candidate[k] === ")") closes++;
      }
      if (closes > opens) {
        candidate = candidate.slice(0, -1);
        continue;
      }
    }
    break;
  }
  const safe = isSafeConsoleHref(candidate);
  if (!safe) return null;
  return { url: safe, nextIdx: startIdx + candidate.length };
}

const HIGHLIGHT_RE = /==([^\n]+?)==/y;
const BOLD_EM_RE = /\*\*\*([^\n*][^\n]*?)\*\*\*/y;
const BOLD_RE = /\*\*([^\n]+?)\*\*/y;
const STRIKE_RE = /~~([^\n]+?)~~/y;
const EM_RE = /\*([^\s*\n][^*\n]*?)\*/y;

function isInlineTriggerChar(ch: string): boolean {
  return (
    ch === "`" ||
    ch === "\\" ||
    ch === "!" ||
    ch === "[" ||
    ch === "=" ||
    ch === "*" ||
    ch === "~" ||
    ch === "h"
  );
}

export function parseInlineMarkdown(raw: string, inLink = false, depth = 0): string {
  if (!raw) return "";
  if (depth >= MAX_MARKDOWN_NESTING_DEPTH) {
    return escapeConsoleHtml(raw);
  }

  let out = "";
  let i = 0;
  let noTick = false;
  let noLink = false;
  let noHl = false;
  let noBoldEm = false;
  let noBold = false;
  let noStrike = false;
  let noEm = false;

  while (i < raw.length) {
    const ch = raw[i];

    if (
      ch === "\\" &&
      i + 1 < raw.length &&
      /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/.test(raw[i + 1])
    ) {
      out += escapeConsoleHtml(raw[i + 1]);
      i += 2;
      continue;
    }

    if (ch === "`" && !noTick) {
      let tickLen = 1;
      while (raw[i + tickLen] === "`") tickLen++;
      const endIdx = findClosingBackticks(raw, i + tickLen, tickLen);
      if (endIdx > i + tickLen) {
        const inner = raw.slice(i + tickLen, endIdx);
        const trimmedCode =
          inner.length >= 2 && inner.startsWith(" ") && inner.endsWith(" ") && inner.trim()
            ? inner.slice(1, -1)
            : inner;
        out += `<code>${escapeConsoleHtml(trimmedCode)}</code>`;
        i = endIdx + tickLen;
        continue;
      }
      if (tickLen === 1 && !raw.includes("`", i + 1)) noTick = true;
    }

    if (!inLink && !noLink && ch === "!" && raw[i + 1] === "[") {
      if (raw.indexOf("](", i + 2) === -1 || raw.indexOf(")", i + 4) === -1) {
        noLink = true;
      } else {
        const imgMatch = matchMarkdownLink(raw, i + 1);
        if (imgMatch) {
          const safeHref = isSafeConsoleHref(imgMatch.href);
          const altHtml = escapeConsoleHtml(imgMatch.label);
          if (safeHref) {
            out += `<a href="${escapeConsoleHtml(safeHref)}" target="_blank" rel="noopener noreferrer">${altHtml}</a>`;
          } else {
            out += altHtml;
          }
          i = imgMatch.nextIdx;
          continue;
        }
      }
    }

    if (!inLink && !noLink && ch === "[") {
      if (raw.indexOf("](", i + 1) === -1 || raw.indexOf(")", i + 3) === -1) {
        noLink = true;
      } else {
        const linkMatch = matchMarkdownLink(raw, i);
        if (linkMatch) {
          const safeHref = isSafeConsoleHref(linkMatch.href);
          const innerHtml = parseInlineMarkdown(linkMatch.label, true, depth + 1);
          if (safeHref) {
            out += `<a href="${escapeConsoleHtml(safeHref)}" target="_blank" rel="noopener noreferrer">${innerHtml}</a>`;
          } else {
            out += innerHtml;
          }
          i = linkMatch.nextIdx;
          continue;
        }
      }
    }

    if (!inLink && ch === "h") {
      const auto = matchAutolink(raw, i);
      if (auto) {
        const escapedUrl = escapeConsoleHtml(auto.url);
        out += `<a href="${escapedUrl}" target="_blank" rel="noopener noreferrer">${escapedUrl}</a>`;
        i = auto.nextIdx;
        continue;
      }
    }

    if (!noHl && raw.startsWith("==", i)) {
      HIGHLIGHT_RE.lastIndex = i;
      const hlMatch = HIGHLIGHT_RE.exec(raw);
      if (hlMatch && hlMatch[1].trim()) {
        out += `<mark>${parseInlineMarkdown(hlMatch[1], inLink, depth + 1)}</mark>`;
        i += hlMatch[0].length;
        continue;
      }
      if (!hlMatch && !raw.includes("==", i + 2)) noHl = true;
    }

    if (!noBoldEm && raw.startsWith("***", i)) {
      BOLD_EM_RE.lastIndex = i;
      const boldEmMatch = BOLD_EM_RE.exec(raw);
      if (boldEmMatch && boldEmMatch[1].trim()) {
        out += `<strong><em>${parseInlineMarkdown(boldEmMatch[1], inLink, depth + 1)}</em></strong>`;
        i += boldEmMatch[0].length;
        continue;
      }
      if (!boldEmMatch && !raw.includes("***", i + 3)) noBoldEm = true;
    }

    if (!noBold && raw.startsWith("**", i)) {
      BOLD_RE.lastIndex = i;
      const boldMatch = BOLD_RE.exec(raw);
      if (boldMatch && boldMatch[1].trim()) {
        out += `<strong>${parseInlineMarkdown(boldMatch[1], inLink, depth + 1)}</strong>`;
        i += boldMatch[0].length;
        continue;
      }
      if (!boldMatch && !raw.includes("**", i + 2)) noBold = true;
    }

    if (!noStrike && raw.startsWith("~~", i)) {
      STRIKE_RE.lastIndex = i;
      const strikeMatch = STRIKE_RE.exec(raw);
      if (strikeMatch && strikeMatch[1].trim()) {
        out += `<del>${parseInlineMarkdown(strikeMatch[1], inLink, depth + 1)}</del>`;
        i += strikeMatch[0].length;
        continue;
      }
      if (!strikeMatch && !raw.includes("~~", i + 2)) noStrike = true;
    }

    if (!noEm && ch === "*" && raw[i + 1] !== "*") {
      EM_RE.lastIndex = i;
      const emMatch = EM_RE.exec(raw);
      if (emMatch && emMatch[1].trim() && !/\s$/.test(emMatch[1])) {
        out += `<em>${parseInlineMarkdown(emMatch[1], inLink, depth + 1)}</em>`;
        i += emMatch[0].length;
        continue;
      }
      if (!emMatch && !raw.includes("*", i + 1)) noEm = true;
    }

    const plainStart = i;
    i++;
    while (i < raw.length && !isInlineTriggerChar(raw[i])) {
      i++;
    }
    out += escapeConsoleHtml(raw.slice(plainStart, i));
  }

  return out;
}
