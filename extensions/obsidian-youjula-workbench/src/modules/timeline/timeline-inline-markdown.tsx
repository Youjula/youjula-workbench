import type { ReactNode } from "react";
import { getUiLanguage, tr } from "../../shared/index.ts";
import {
  TIMELINE_STATUS_ORDER,
  formatDateKey,
  type TimelineStatus,
} from "./timeline-model.ts";
import { splitMarkdownTableSegments } from "./timeline-markdown-table.ts";

const WEEKDAY_NAMES = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
let englishDateParts: { month: Intl.DateTimeFormat; day: Intl.DateTimeFormat } | undefined;
const STATUS_LABELS: Record<TimelineStatus, string> = {
  待整理: "Inbox",
  整理中: "In progress",
  仅供参考: "Reference",
  已完成: "Done",
};

// Only the display text changes. Status filters, badges and frontmatter keep the same IDs.
export function timelineStatusLabel(status: TimelineStatus, compact = false): string {
  return tr(compact && status === "仅供参考" ? "参考" : status, STATUS_LABELS[status]);
}

export function formatEntryCount(count: number, zhUnit = "条"): string {
  return `${count} ${tr(zhUnit, count === 1 ? "entry" : "entries")}`;
}

export function formatDateHeadingParts(dateKey: string): {
  dayNum: string;
  subLabel: string;
} {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey);
  if (!m) return { dayNum: dateKey, subLabel: "" };
  const dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const todayKey = formatDateKey(new Date());
  const suffix = dateKey === todayKey ? tr(" · 今天", " · Today") : "";
  if (getUiLanguage() === "en") {
    const { month, day } = englishDateParts ??= {
      month: new Intl.DateTimeFormat("en-US", { month: "short" }),
      day: new Intl.DateTimeFormat("en-US", { weekday: "short" }),
    };
    return { dayNum: m[3], subLabel: `${month.format(dt)} · ${day.format(dt)}${suffix}` };
  }
  return {
    dayNum: m[3],
    subLabel: `${Number(m[2])}月 · ${WEEKDAY_NAMES[dt.getDay()]}${suffix}`,
  };
}

export function extractDisplayHost(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.hostname.replace(/^www\./i, "");
  } catch {
    return url;
  }
}

export function nextStatus(cur: TimelineStatus): TimelineStatus {
  const idx = TIMELINE_STATUS_ORDER.indexOf(cur);
  return TIMELINE_STATUS_ORDER[(idx + 1) % TIMELINE_STATUS_ORDER.length];
}

export function renderInlineMarkdown(
  line: string,
  fromPath: string,
  onOpenWiki: (target: string, from: string) => void,
): ReactNode[] {
  const nodes: ReactNode[] = [];
  const tokenRe = /(\[\[[^\]\r\n]+\]\]|`[^`\r\n]+`|\*\*[^*\r\n]+\*\*)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let k = 0;
  while ((m = tokenRe.exec(line)) !== null) {
    if (m.index > last) {
      nodes.push(line.slice(last, m.index));
    }
    const token = m[0];
    if (token.startsWith("[[") && token.endsWith("]]")) {
      const inner = token.slice(2, -2);
      const [rawTarget, rawAlias] = inner.split("|");
      const target = rawTarget.trim();
      const label = (rawAlias || rawTarget).trim();
      nodes.push(
        <button
          key={`w-${k++}`}
          type="button"
          className="yj-wiki-link"
          onClick={() => onOpenWiki(target, fromPath)}
        >
          [[{label}]]
        </button>,
      );
    } else if (token.startsWith("`") && token.endsWith("`")) {
      nodes.push(<code key={`c-${k++}`}>{token.slice(1, -1)}</code>);
    } else if (token.startsWith("**") && token.endsWith("**")) {
      nodes.push(<strong key={`b-${k++}`}>{token.slice(2, -2)}</strong>);
    }
    last = m.index + token.length;
  }
  if (last < line.length) {
    nodes.push(line.slice(last));
  }
  return nodes;
}

function renderPlainMarkdownBlocks(
  bodyMarkdown: string,
  fromPath: string,
  onOpenWiki: (target: string, from: string) => void,
  keyPrefix: string,
): ReactNode[] {
  const blocks = bodyMarkdown.split(/\n{2,}/);
  return blocks.map((block, bIdx) => {
    const lines = block.split(/\r?\n/);
    if (lines.every((l) => l.trim().startsWith(">"))) {
      return (
        <blockquote key={`${keyPrefix}-bq-${bIdx}`}>
          {lines.map((l, lIdx) => (
            <div key={lIdx}>
              {renderInlineMarkdown(
                l.replace(/^\s*>\s?/, ""),
                fromPath,
                onOpenWiki,
              )}
            </div>
          ))}
        </blockquote>
      );
    }
    return (
      <p key={`${keyPrefix}-p-${bIdx}`}>
        {lines.map((l, lIdx) => (
          <span key={lIdx}>
            {renderInlineMarkdown(l, fromPath, onOpenWiki)}
            {lIdx < lines.length - 1 ? <br /> : null}
          </span>
        ))}
      </p>
    );
  });
}

export function renderSafeMarkdownBody(
  bodyMarkdown: string,
  fromPath: string,
  onOpenWiki: (target: string, from: string) => void,
): ReactNode {
  const segments = splitMarkdownTableSegments(bodyMarkdown);
  if (segments.length === 0) return null;
  if (segments.length === 1 && segments[0].kind === "text") {
    return renderPlainMarkdownBlocks(segments[0].markdown, fromPath, onOpenWiki, "s0");
  }
  return segments.map((seg, sIdx) => {
    if (seg.kind === "table") {
      return (
        <div
          key={`tbl-${sIdx}`}
          className="yj-tl-rich-table"
          dangerouslySetInnerHTML={{ __html: seg.html }}
        />
      );
    }
    if (seg.kind === "blockquote") {
      return (
        <blockquote key={`bq-${sIdx}`}>
          {renderSafeMarkdownBody(seg.markdown, fromPath, onOpenWiki)}
        </blockquote>
      );
    }
    return renderPlainMarkdownBlocks(seg.markdown, fromPath, onOpenWiki, `s${sIdx}`);
  });
}
