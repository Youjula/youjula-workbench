export interface MarkdownImageSpan {
  full: string;
  alt: string;
  target: string;
  title: string;
}

interface ParsedTargetAndTitle {
  target: string;
  title: string;
  closeParen: number;
}

function isEscaped(text: string, idx: number): boolean {
  let slashes = 0;
  for (let k = idx - 1; k >= 0 && text[k] === "\\"; k--) {
    slashes++;
  }
  return slashes % 2 === 1;
}

function skipHorizontalSpace(text: string, idx: number): number {
  let p = idx;
  while (p < text.length && (text[p] === " " || text[p] === "\t")) {
    p++;
  }
  return p;
}

interface LineScanCache {
  lineStart: number;
  lineEnd: number;
  parenMatch: Map<number, number>;
  parenMatchWithQuotes: Map<number, number>;
}

interface ScanMemo {
  altBrackets: Map<number, number> | null;
  lineCache: LineScanCache | null;
}

function buildAltBrackets(text: string): Map<number, number> {
  const map = new Map<number, number>();
  const stack: number[] = [];
  let p = 0;
  while (p < text.length) {
    const ch = text[p];
    if (ch === "\\" && p + 1 < text.length) {
      if (text[p + 1] === "\r" || text[p + 1] === "\n") {
        p++;
        continue;
      }
      p += 2;
      continue;
    }
    if (ch === "\n") {
      let probe = p + 1;
      while (probe < text.length && (text[probe] === " " || text[probe] === "\t")) {
        probe++;
      }
      if (text[probe] === "\r") probe++;
      if (text[probe] === "\n") {
        stack.length = 0;
      }
    } else if (ch === "[") {
      stack.push(p);
    } else if (ch === "]") {
      const openIdx = stack.pop();
      if (openIdx !== undefined) {
        map.set(openIdx, p);
      }
    }
    p++;
  }
  return map;
}

function ensureLineCache(text: string, pos: number, memo: ScanMemo): LineScanCache {
  if (memo.lineCache && pos >= memo.lineCache.lineStart && pos < memo.lineCache.lineEnd) {
    return memo.lineCache;
  }
  let lineStart = pos;
  while (lineStart > 0 && text[lineStart - 1] !== "\n") {
    lineStart--;
  }
  let lineEnd = pos;
  while (lineEnd < text.length && text[lineEnd] !== "\n" && text[lineEnd] !== "\r") {
    lineEnd++;
  }

  const parenMatch = new Map<number, number>();
  const stack: number[] = [];
  let p = lineStart;
  while (p < lineEnd) {
    const ch = text[p];
    if (ch === "\\" && p + 1 < lineEnd) {
      p += 2;
      continue;
    }
    if (ch === "(") {
      stack.push(p);
    } else if (ch === ")") {
      const openIdx = stack.pop();
      if (openIdx !== undefined) parenMatch.set(openIdx, p);
    }
    p++;
  }

  const parenMatchWithQuotes = new Map<number, number>();
  const qStack: number[] = [];
  let noDoubleQuote = false;
  let noSingleQuote = false;
  p = lineStart;
  while (p < lineEnd) {
    const ch = text[p];
    if (ch === "\\" && p + 1 < lineEnd) {
      p += 2;
      continue;
    }
    if (
      ((ch === '"' && !noDoubleQuote) || (ch === "'" && !noSingleQuote)) &&
      p > lineStart &&
      (text[p - 1] === " " || text[p - 1] === "\t")
    ) {
      let q = p + 1;
      let closed = -1;
      while (q < lineEnd) {
        if (text[q] === "\\" && q + 1 < lineEnd) {
          q += 2;
          continue;
        }
        if (text[q] === ch) {
          closed = q;
          break;
        }
        q++;
      }
      if (closed !== -1) {
        p = closed + 1;
        continue;
      }
      if (ch === '"') noDoubleQuote = true;
      else noSingleQuote = true;
    }
    if (ch === "<") {
      let q = p + 1;
      let closed = -1;
      while (q < lineEnd) {
        if (text[q] === "\\" && q + 1 < lineEnd) {
          q += 2;
          continue;
        }
        if (text[q] === "<") break;
        if (text[q] === ">") {
          closed = q;
          break;
        }
        q++;
      }
      if (closed !== -1) {
        p = closed + 1;
        continue;
      }
    }
    if (ch === "(") {
      qStack.push(p);
    } else if (ch === ")") {
      const openIdx = qStack.pop();
      if (openIdx !== undefined) parenMatchWithQuotes.set(openIdx, p);
    }
    p++;
  }

  const cache: LineScanCache = { lineStart, lineEnd, parenMatch, parenMatchWithQuotes };
  memo.lineCache = cache;
  return cache;
}

function findAltClose(text: string, start: number, memo: ScanMemo): number {
  if (memo.altBrackets) {
    return memo.altBrackets.get(start - 1) ?? -1;
  }
  let depth = 1;
  let p = start;
  while (p < text.length) {
    const ch = text[p];
    if (ch === "\\" && p + 1 < text.length) {
      if (text[p + 1] === "\r" || text[p + 1] === "\n") {
        p++;
        continue;
      }
      p += 2;
      continue;
    }
    if (ch === "\n") {
      // Stop on blank line so an unclosed `![` cannot swallow subsequent paragraphs.
      let probe = p + 1;
      while (probe < text.length && (text[probe] === " " || text[probe] === "\t")) {
        probe++;
      }
      if (text[probe] === "\r") probe++;
      if (text[probe] === "\n") {
        memo.altBrackets = buildAltBrackets(text);
        return memo.altBrackets.get(start - 1) ?? -1;
      }
    }
    if (ch === "[") {
      depth++;
    } else if (ch === "]") {
      depth--;
      if (depth === 0) return p;
    }
    p++;
  }
  memo.altBrackets = buildAltBrackets(text);
  return memo.altBrackets.get(start - 1) ?? -1;
}

function parseQuotedOrParenTitle(
  text: string,
  start: number,
  memo: ScanMemo,
): { title: string; nextIdx: number } | null {
  const opener = text[start];
  if (opener === '"' || opener === "'") {
    let p = start + 1;
    while (p < text.length) {
      const ch = text[p];
      if (ch === "\\" && p + 1 < text.length) {
        if (text[p + 1] === "\r" || text[p + 1] === "\n") return null;
        p += 2;
        continue;
      }
      if (ch === "\r" || ch === "\n") return null;
      if (ch === opener) {
        return { title: text.slice(start + 1, p), nextIdx: p + 1 };
      }
      p++;
    }
    return null;
  }

  if (opener === "(") {
    if (memo.lineCache && start >= memo.lineCache.lineStart && start < memo.lineCache.lineEnd) {
      const closeIdx = memo.lineCache.parenMatch.get(start);
      if (closeIdx === undefined) return null;
      return { title: text.slice(start + 1, closeIdx), nextIdx: closeIdx + 1 };
    }
    let p = start + 1;
    let depth = 1;
    while (p < text.length) {
      const ch = text[p];
      if (ch === "\\" && p + 1 < text.length) {
        if (text[p + 1] === "\r" || text[p + 1] === "\n") return null;
        p += 2;
        continue;
      }
      if (ch === "\r" || ch === "\n") {
        ensureLineCache(text, start, memo);
        return null;
      }
      if (ch === "(") {
        depth++;
      } else if (ch === ")") {
        depth--;
        if (depth === 0) {
          return { title: text.slice(start + 1, p), nextIdx: p + 1 };
        }
      }
      p++;
    }
    ensureLineCache(text, start, memo);
    return null;
  }

  return null;
}

function parseTrailingTitleAndClose(
  text: string,
  afterDest: number,
  dest: string,
  memo: ScanMemo,
): ParsedTargetAndTitle | null {
  const afterWs = skipHorizontalSpace(text, afterDest);
  if (afterWs >= text.length) return null;
  if (text[afterWs] === ")") {
    return { target: dest, title: "", closeParen: afterWs };
  }
  if (afterWs === afterDest) {
    return null;
  }
  const parsedTitle = parseQuotedOrParenTitle(text, afterWs, memo);
  if (!parsedTitle) return null;
  const beforeClose = skipHorizontalSpace(text, parsedTitle.nextIdx);
  if (beforeClose < text.length && text[beforeClose] === ")") {
    return {
      target: dest,
      title: parsedTitle.title,
      closeParen: beforeClose,
    };
  }
  return null;
}

function parseUnbracketedSpacedFallback(
  text: string,
  destStart: number,
): ParsedTargetAndTitle | null {
  let p = destStart;
  let parenDepth = 0;
  while (p < text.length) {
    const ch = text[p];
    if (ch === "\\" && p + 1 < text.length) {
      if (text[p + 1] === "\r" || text[p + 1] === "\n") return null;
      p += 2;
      continue;
    }
    if (ch === "\r" || ch === "\n" || ch === '"' || ch === "'") return null;
    if (ch === "!" && text[p + 1] === "[") return null;
    if (ch === "(") {
      parenDepth++;
    } else if (ch === ")") {
      if (parenDepth > 0) {
        parenDepth--;
      } else {
        const dest = text.slice(destStart, p).trim().replace(/\\([()])/g, "$1");
        if (!dest) return null;
        return { target: dest, title: "", closeParen: p };
      }
    }
    p++;
  }
  return null;
}

function parseImageArgs(
  text: string,
  openParen: number,
  memo: ScanMemo,
): ParsedTargetAndTitle | null {
  let p = skipHorizontalSpace(text, openParen + 1);
  if (p >= text.length || text[p] === "\r" || text[p] === "\n") return null;

  if (text[p] === "<") {
    p++;
    const destStart = p;
    while (p < text.length) {
      const ch = text[p];
      if (ch === "\\" && p + 1 < text.length) {
        if (text[p + 1] === "\r" || text[p + 1] === "\n") return null;
        p += 2;
        continue;
      }
      if (ch === "<" || ch === "\r" || ch === "\n") return null;
      if (ch === ">") {
        const dest = text.slice(destStart, p).replace(/\\([<>()])/g, "$1");
        return parseTrailingTitleAndClose(text, p + 1, dest, memo);
      }
      p++;
    }
    return null;
  }

  if (
    memo.lineCache &&
    openParen >= memo.lineCache.lineStart &&
    openParen < memo.lineCache.lineEnd &&
    !memo.lineCache.parenMatch.has(openParen) &&
    !memo.lineCache.parenMatchWithQuotes.has(openParen)
  ) {
    return null;
  }

  const destStart = p;
  let parenDepth = 0;
  while (p < text.length) {
    const ch = text[p];
    if (ch === "\\" && p + 1 < text.length) {
      if (text[p + 1] === "\r" || text[p + 1] === "\n") return null;
      p += 2;
      continue;
    }
    if (ch === "\r" || ch === "\n") {
      ensureLineCache(text, openParen, memo);
      return null;
    }
    if (ch === "(") {
      parenDepth++;
      p++;
      continue;
    }
    if (ch === ")") {
      if (parenDepth > 0) {
        parenDepth--;
        p++;
        continue;
      }
      const dest = text.slice(destStart, p).replace(/\\([()])/g, "$1");
      if (!dest) return null;
      return { target: dest, title: "", closeParen: p };
    }
    if (ch === " " || ch === "\t") {
      if (parenDepth === 0) {
        const dest = text.slice(destStart, p).replace(/\\([()])/g, "$1");
        if (dest) {
          const parsed = parseTrailingTitleAndClose(text, p, dest, memo);
          if (parsed) return parsed;
        }
      }
      const fallback = parseUnbracketedSpacedFallback(text, destStart);
      if (!fallback) ensureLineCache(text, openParen, memo);
      return fallback;
    }
    p++;
  }
  ensureLineCache(text, openParen, memo);
  return null;
}

/**
 * Scans standard Markdown inline images `![alt](target "title")` with balanced
 * parentheses and quote/paren-aware titles, avoiding truncation at `)` inside
 * filenames (e.g. `photo_(1).png`) or titles (e.g. `"hover (v2)"`).
 */
export function replaceMarkdownImages(
  markdown: string,
  replacer: (match: MarkdownImageSpan) => string,
): string {
  const memo: ScanMemo = { altBrackets: null, lineCache: null };
  let out = "";
  let lastEmit = 0;
  let i = 0;

  while (i < markdown.length - 1) {
    if (markdown[i] === "!" && markdown[i + 1] === "[" && !isEscaped(markdown, i)) {
      const closeBracket = findAltClose(markdown, i + 2, memo);
      if (closeBracket >= 0 && markdown[closeBracket + 1] === "(") {
        const parsed = parseImageArgs(markdown, closeBracket + 1, memo);
        if (parsed) {
          const full = markdown.slice(i, parsed.closeParen + 1);
          const alt = markdown.slice(i + 2, closeBracket);
          out += markdown.slice(lastEmit, i) + replacer({
            full,
            alt,
            target: parsed.target,
            title: parsed.title,
          });
          i = parsed.closeParen + 1;
          lastEmit = i;
          continue;
        }
      }
      i += 2;
      continue;
    }
    i++;
  }

  return lastEmit === 0 ? markdown : out + markdown.slice(lastEmit);
}
