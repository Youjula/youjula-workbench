import { tr, getUiLanguage } from "../../shared/index.ts";
export interface AnswerSegment {
  index: number;
  label: string;
  text: string;
  start: number;
  end: number;
}

const MAX_SEGMENTS = 8;

function cleanHeading(raw: string, fallbackIndex: number): string {
  const stripped = raw
    .replace(/^\*{1,2}|\*{1,2}$/g, "")
    .replace(/^`+|`+$/g, "")
    .trim();
  if (!stripped) {
    return (getUiLanguage() === "en" ? `${String(fallbackIndex + 1).padStart(2, "0")} Point` : `${String(fallbackIndex + 1).padStart(2, "0")} 要点`);
  }
  return stripped.slice(0, 32);
}

/**
 * Split an AI assistant reply into 1..8 selectable segments while preserving
 * exact UTF-16 `start`/`end` character ranges inside the original `text`.
 */
export function parseAnswerSegments(rawText: string): AnswerSegment[] {
  const text = rawText ?? "";
  if (!text.trim()) return [];

  const blocks: Array<{ start: number; end: number }> = [];
  const lines = text.split(/\r?\n/);
  let offset = 0;
  let curStart: number | null = null;
  let curEnd = 0;

  const isBlockStarter = (trimmed: string): boolean =>
    /^(?:#{1,4}\s+|(?:\d{1,2}[.、)]\s+)|(?:\*{2}[^*]+\*{2}\s*[:：])|(?:[-*]\s+))/.test(
      trimmed,
    );

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineLen = line.length;
    const trimmed = line.trim();
    const newlineLen =
      i < lines.length - 1
        ? text[offset + lineLen] === "\r"
          ? 2
          : 1
        : 0;

    if (!trimmed) {
      if (curStart !== null) {
        blocks.push({ start: curStart, end: curEnd });
        curStart = null;
      }
    } else if (curStart !== null && isBlockStarter(trimmed)) {
      blocks.push({ start: curStart, end: curEnd });
      const leadSpaces = line.length - line.trimStart().length;
      curStart = offset + leadSpaces;
      curEnd = offset + line.trimEnd().length;
    } else {
      if (curStart === null) {
        const leadSpaces = line.length - line.trimStart().length;
        curStart = offset + leadSpaces;
      }
      curEnd = offset + line.trimEnd().length;
    }

    offset += lineLen + newlineLen;
  }

  if (curStart !== null) {
    blocks.push({ start: curStart, end: curEnd });
  }

  if (blocks.length === 0) {
    return [
      {
        index: 0,
        label: tr("01 核心回复", "01 Main response"),
        text: text.trim(),
        start: 0,
        end: text.length,
      },
    ];
  }

  // Merge trailing blocks if reply has > MAX_SEGMENTS items so UI stays crisp.
  while (blocks.length > MAX_SEGMENTS) {
    const last = blocks.pop()!;
    blocks[blocks.length - 1].end = last.end;
  }

  return blocks.map((b, idx) => {
    const rawSlice = text.slice(b.start, b.end);
    const numPrefix = `${String(idx + 1).padStart(2, "0")}`;
    let label = (getUiLanguage() === "en" ? `${numPrefix} Point` : `${numPrefix} 要点`);
    let display = rawSlice.replace(/^[-*]\s+/, "").trim();

    const headingMatch = /^(?:#{1,4}\s+|(?:\d{1,2}[.、)]\s*))([^\r\n:：]+)\r?\n+([\s\S]+)$/.exec(
      rawSlice.trim(),
    );
    if (headingMatch) {
      label = `${numPrefix} ${cleanHeading(headingMatch[1], idx)}`;
      display = headingMatch[2].trim();
    } else {
      const colonMatch = /^(?:[-*]\s+|\d{1,2}[.、)]\s*)?(?:\*\*([^*]{1,28})\*\*|([^:：\r\n]{2,24}))\s*[:：]\s*([\s\S]+)$/.exec(
        rawSlice.trim(),
      );
      if (colonMatch) {
        const rawLabel = (colonMatch[1] ?? colonMatch[2] ?? "").trim();
        const bodyPart = (colonMatch[3] ?? "").trim();
        if (rawLabel && bodyPart && !/^https?$/i.test(rawLabel)) {
          const hasNum = /^\d{1,2}\b/.test(rawLabel);
          label = hasNum ? cleanHeading(rawLabel, idx) : `${numPrefix} ${cleanHeading(rawLabel, idx)}`;
          display = bodyPart;
        }
      }
    }

    return {
      index: idx,
      label,
      text: display,
      start: b.start,
      end: b.end,
    };
  });
}
