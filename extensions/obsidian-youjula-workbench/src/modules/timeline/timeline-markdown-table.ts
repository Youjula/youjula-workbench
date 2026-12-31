import { hasMarkdownTable, markdownToRichHtml } from "../../core/domain.ts";

export type TimelineMarkdownSegment =
  | { kind: "text"; markdown: string }
  | { kind: "table"; html: string }
  | { kind: "blockquote"; markdown: string };

function isNonTableBlockLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (/^(`{3,}|~{3,})/.test(trimmed)) return true;
  if (/^#{1,6}\s+/.test(trimmed)) return true;
  if (/^(?:-{3,}|\*{3,}|_{3,})\s*$/.test(trimmed)) return true;
  if (/^>\s?/.test(trimmed)) return true;
  if (/^\s*(?:[-*]\s+|\d+\.\s+)/.test(line)) return true;
  return false;
}

function matchFence(trimmed: string): string | null {
  const m = /^(`{3,}|~{3,})([\s\S]*)$/.exec(trimmed);
  if (!m) return null;
  if (m[2].includes(m[1])) return null;
  return m[1];
}

function startsTableAt(lines: readonly string[], idx: number): boolean {
  if (idx + 1 >= lines.length) return false;
  const header = lines[idx];
  const sep = lines[idx + 1];
  if (!header.includes("|") || !sep.includes("|") || !sep.includes("-")) {
    return false;
  }
  return hasMarkdownTable(`${header}\n${sep}`);
}

export function renderTimelineTableHtml(tableMarkdown: string): string {
  return markdownToRichHtml(tableMarkdown);
}

/**
 * Splits timeline markdown into plain-text segments (keeping clickable `[[WikiLink]]`
 * React buttons), blockquotes, and canonical GFM table HTML via `markdownToRichHtml`.
 */
export function splitMarkdownTableSegments(
  bodyMarkdown: string,
): TimelineMarkdownSegment[] {
  const normalized = (bodyMarkdown ?? "").replaceAll("\r\n", "\n").replaceAll("\r", "\n");
  if (!normalized.trim()) return [];
  if (!hasMarkdownTable(normalized)) {
    return [{ kind: "text", markdown: normalized }];
  }

  const lines = normalized.split("\n");
  const segments: TimelineMarkdownSegment[] = [];
  let textBuf: string[] = [];

  const flushText = () => {
    const joined = textBuf.join("\n").replace(/^\n+|\n+$/g, "");
    textBuf = [];
    if (joined.trim()) {
      segments.push({ kind: "text", markdown: joined });
    }
  };

  for (let i = 0; i < lines.length; ) {
    const fence = matchFence(lines[i].trim());
    if (fence) {
      textBuf.push(lines[i]);
      i++;
      while (i < lines.length) {
        textBuf.push(lines[i]);
        const closing = lines[i].trim();
        i++;
        if (closing === fence) break;
      }
      continue;
    }

    if (/^>\s?/.test(lines[i].trim())) {
      const inner: string[] = [];
      const raw: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        raw.push(lines[i]);
        inner.push(lines[i].trim().replace(/^>\s?/, ""));
        i++;
      }
      const innerMd = inner.join("\n");
      if (hasMarkdownTable(innerMd)) {
        flushText();
        segments.push({ kind: "blockquote", markdown: innerMd });
      } else {
        textBuf.push(...raw);
      }
      continue;
    }

    if (startsTableAt(lines, i)) {
      flushText();
      const tableLines: string[] = [lines[i], lines[i + 1]];
      i += 2;
      while (i < lines.length) {
        if (isNonTableBlockLine(lines[i]) || !lines[i].includes("|")) break;
        tableLines.push(lines[i]);
        i++;
      }
      const html = renderTimelineTableHtml(tableLines.join("\n"));
      if (html) {
        segments.push({ kind: "table", html });
      } else {
        textBuf.push(...tableLines);
      }
      continue;
    }

    textBuf.push(lines[i]);
    i++;
  }

  flushText();
  return segments;
}
