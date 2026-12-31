import { tr, getUiLanguage } from "../../shared/index.ts";
import type { Placement } from "../../core/domain.ts";
import type { AnswerSegment } from "./console-segments.ts";

function cleanSegmentHeading(label: string, fallback = tr("AI 摘录", "AI excerpt")): string {
  return label.replace(/^\d{2}\s+/, "").trim() || fallback;
}

export interface ProposedCardDraft { title: string; kind: "note" | "checklist"; body: string; isProposal: boolean; }

const PREAMBLE_LINE_RE =
  /^(?:【陛下】|我(?:没法|无法)(?:替你)?写入画布|不能自动创建或修改|以下是|下面这份|好的[，,:：]|当然[，,:：])/;

function cleanCandidateTitle(line: string): string {
  return line.replace(/^[#>*\-\s]+/, "").replace(/^【陛下】\s*/, "").replace(/^[\p{Extended_Pictographic}\uFE0F\u200D\s]+/gu, "").replace(/[:：]\s*$/, "").trim();
}

function extractAllFencedBlocks(
  rawText: string,
  langPattern: RegExp,
): Array<{ body: string; lang: string }> {
  const lines = rawText.split(/\r?\n/);
  const results: Array<{ body: string; lang: string }> = [];
  let i = 0;
  while (i < lines.length && results.length < 12) {
    const m = lines[i].match(/^(`{3,})\s*([a-zA-Z0-9_-]*)\s*$/);
    if (!m || !langPattern.test(m[2])) {
      i++;
      continue;
    }
    const openIdx = i;
    const openLen = m[1].length;
    const lang = m[2].toLowerCase();
    let depth = 1;
    let closeIdx = lines.length;
    for (let j = openIdx + 1; j < lines.length; j++) {
      const trimmed = lines[j].trim();
      const openMatch = trimmed.match(/^(`{3,})\s*[a-zA-Z0-9_+-]+/);
      if (openMatch && openMatch[1].length >= 3) {
        depth++;
        continue;
      }
      const closeMatch = trimmed.match(/^(`{3,})\s*$/);
      if (closeMatch && closeMatch[1].length >= 3) {
        if (closeMatch[1].length >= openLen && depth === 1) {
          closeIdx = j;
          break;
        }
        if (depth > 1) depth--;
      }
    }
    const body = lines.slice(openIdx + 1, closeIdx).join("\n").trim();
    if (body) results.push({ body, lang });
    i = closeIdx + 1;
  }
  return results;
}

function extractFencedBlock(rawText: string, langPattern: RegExp): { body: string; lang: string } | null {
  return extractAllFencedBlocks(rawText, langPattern)[0] ?? null;
}

function extractHeadingOrFirstTitle(rawText: string, fallback: string): string {
  const lines = rawText.split(/\r?\n/);
  let inFence = false;
  for (const rawLine of lines) {
    const t = rawLine.trim();
    if (/^`{3,}/.test(t)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const hMatch = t.match(/^#{1,4}\s+(.+)$/);
    if (hMatch) {
      const cleaned = cleanCandidateTitle(hMatch[1]);
      if (cleaned) return cleaned.slice(0, 60);
    }
  }
  inFence = false;
  for (const rawLine of lines) {
    const t = rawLine.trim();
    if (/^`{3,}/.test(t)) {
      inFence = !inFence;
      continue;
    }
    if (inFence || !t || /^---+$/.test(t)) continue;
    if (PREAMBLE_LINE_RE.test(t)) continue;
    const cleaned = cleanCandidateTitle(t);
    if (cleaned) return cleaned.slice(0, 48);
  }
  const firstNonEmpty = lines.map((l) => cleanCandidateTitle(l.trim())).find(Boolean);
  return (firstNonEmpty || fallback).slice(0, 48);
}

function parseSingleYjCardBody(rawBody: string): ProposedCardDraft | null {
  const lines = rawBody.split(/\r?\n/);
  const sepIdx = lines.findIndex((l) => l.trim() === "---");
  let title = "";
  let kind: "note" | "checklist" = "note";
  let body = rawBody;

  if (sepIdx > 0) {
    const headerLines = lines.slice(0, sepIdx);
    let recognizedHeader = false;
    for (const hLine of headerLines) {
      const kv = hLine.match(/^(title|kind)\s*[:：]\s*(.+)$/i);
      if (!kv) continue;
      recognizedHeader = true;
      if (kv[1].toLowerCase() === "title") {
        title = cleanCandidateTitle(kv[2]).slice(0, 60);
      } else if (kv[2].trim().toLowerCase() === "checklist") {
        kind = "checklist";
      }
    }
    if (recognizedHeader) {
      body = lines.slice(sepIdx + 1).join("\n").trim();
    }
  }
  if (!body) return null;
  return {
    title: title || extractHeadingOrFirstTitle(body, tr("AI 卡片提案", "AI card suggestion")),
    kind,
    body,
    isProposal: true,
  };
}

/**
 * Unpack 1..12 structured ```yj-card blocks, or unwrap a single outer ```markdown / ```md fence.
 */
export function parseAllProposedCardDrafts(rawText: string): ProposedCardDraft[] {
  const trimmed = rawText.trim();
  if (!trimmed) return [];

  const yjBlocks = extractAllFencedBlocks(trimmed, /^yj-card$/i);
  if (yjBlocks.length > 0) {
    const drafts = yjBlocks
      .map((b) => parseSingleYjCardBody(b.body))
      .filter((d): d is ProposedCardDraft => d !== null);
    if (drafts.length > 0) return drafts;
  }

  const mdBlock = extractFencedBlock(trimmed, /^(?:markdown|md)$/i);
  if (mdBlock && mdBlock.body) {
    const nestedYj = extractAllFencedBlocks(mdBlock.body, /^yj-card$/i)
      .map((b) => parseSingleYjCardBody(b.body))
      .filter((d): d is ProposedCardDraft => d !== null);
    if (nestedYj.length > 0) return nestedYj;
    return [
      {
        title: extractHeadingOrFirstTitle(mdBlock.body, tr("AI 对话记录", "AI conversation")),
        kind: "note",
        body: mdBlock.body,
        isProposal: false,
      },
    ];
  }
  return [];
}

/**
 * Parse the first structured ```yj-card draft block or unwrap an outer ```markdown / ```md fence.
 */
export function parseProposedCardDraft(rawText: string): ProposedCardDraft | null {
  return parseAllProposedCardDrafts(rawText)[0] ?? null;
}

/**
 * Separate conversational prose from explicit ```yj-card proposal blocks so Console renders
 * quiet structured Card Proposal Preview Cards instead of raw code fences.
 */
export function splitReplyProseAndProposals(rawText: string): {
  prose: string;
  proposals: ProposedCardDraft[];
} {
  const trimmed = rawText.trim();
  if (!trimmed) return { prose: "", proposals: [] };
  const proposals = parseAllProposedCardDrafts(trimmed).filter((d) => d.isProposal);
  if (proposals.length === 0) return { prose: trimmed, proposals: [] };

  const lines = trimmed.split(/\r?\n/);
  const kept: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const m = lines[i].match(/^(`{3,})\s*yj-card\s*$/i);
    if (!m) {
      kept.push(lines[i]);
      i++;
      continue;
    }
    const openLen = m[1].length;
    let depth = 1;
    let closeIdx = lines.length;
    for (let j = i + 1; j < lines.length; j++) {
      const t = lines[j].trim();
      const openMatch = t.match(/^(`{3,})\s*[a-zA-Z0-9_+-]+/);
      if (openMatch && openMatch[1].length >= 3) {
        depth++;
        continue;
      }
      const closeMatch = t.match(/^(`{3,})\s*$/);
      if (closeMatch && closeMatch[1].length >= 3) {
        if (closeMatch[1].length >= openLen && depth === 1) {
          closeIdx = j;
          break;
        }
        if (depth > 1) depth--;
      }
    }
    i = closeIdx + 1;
  }
  return {
    prose: kept.join("\n").replace(/\n{3,}/g, "\n\n").trim(),
    proposals,
  };
}

/**
 * Split zero-protocol multi-section Markdown (e.g. pasted external AI output with >= 2 `##` headings
 * or prose + task-list sections) into clean note/checklist card drafts (capped at 8 cards).
 */
export function splitPlainMarkdownIntoCards(
  rawText: string,
): Array<{ title: string; kind: "note" | "checklist"; body: string }> {
  const trimmed = (rawText ?? "").trim();
  if (!trimmed) return [];

  const lines = trimmed.split(/\r?\n/);
  const sections: Array<{ heading: string; lines: string[] }> = [];
  let current: { heading: string; lines: string[] } = { heading: "", lines: [] };
  let inFence = false;

  for (const line of lines) {
    const t = line.trim();
    if (/^(`{3,}|~{3,})/.test(t)) {
      inFence = !inFence;
      current.lines.push(line);
      continue;
    }
    if (!inFence) {
      const hMatch = t.match(/^#{1,3}\s+(.+)$/);
      if (hMatch) {
        if (current.heading || current.lines.some((l) => l.trim().length > 0)) {
          sections.push(current);
        }
        current = { heading: cleanCandidateTitle(hMatch[1]).slice(0, 60), lines: [] };
        continue;
      }
      if (/^---+$/.test(t) && current.lines.some((l) => l.trim().length > 0)) {
        sections.push(current);
        current = { heading: "", lines: [] };
        continue;
      }
    }
    current.lines.push(line);
  }
  if (current.heading || current.lines.some((l) => l.trim().length > 0)) {
    sections.push(current);
  }

  const normalized = sections
    .map((sec, idx) => {
      const body = sec.lines
        .filter((l) => !PREAMBLE_LINE_RE.test(l.trim()))
        .join("\n")
        .trim();
      if (!body) return null;
      const nonEmpty = body.split(/\r?\n/).filter((l) => l.trim().length > 0);
      const taskLines = nonEmpty.filter((l) => /^\s*[-*+]\s+\[[ xX]\]\s+/.test(l));
      const isChecklist =
        taskLines.length >= 2 && taskLines.length >= Math.ceil(nonEmpty.length * 0.6);
      const title =
        sec.heading ||
        extractHeadingOrFirstTitle(body, isChecklist ? tr("待办清单", "Checklist") : (getUiLanguage() === "en" ? `Point ${idx + 1}` : `要点 ${idx + 1}`));
      return {
        title,
        kind: (isChecklist ? "checklist" : "note") as "note" | "checklist",
        body: isChecklist ? taskLines.map((l) => l.trim()).join("\n") : body,
      };
    })
    .filter(
      (item): item is { title: string; kind: "note" | "checklist"; body: string } =>
        item !== null,
    );

  if (normalized.length < 2) return [];
  if (normalized.length <= 8) return normalized;
  const head = normalized.slice(0, 7);
  const tail = normalized.slice(7);
  head.push({
    title: tail[0].title,
    kind: "note",
    body: tail.map((t) => `### ${t.title}\n${t.body}`).join("\n\n"),
  });
  return head;
}

export function extractSmartNoteTitle(rawText: string, fallback = tr("AI 对话记录", "AI conversation")): string {
  const draft = parseProposedCardDraft(rawText);
  if (draft?.title) return draft.title;
  return extractHeadingOrFirstTitle(rawText, fallback);
}

export function buildExportCardFromMessage(
  rawText: string,
  sourceTitles: string[],
  providerLabel: string,
): { title: string; kind: "note" | "checklist"; text: string; isProposal: boolean } {
  const footer = buildProvenanceFooter(sourceTitles, providerLabel);
  const draft = parseProposedCardDraft(rawText);
  if (draft) {
    const text =
      draft.kind === "checklist" ? draft.body.trim() : `${draft.body}${footer}`.trim();
    return {
      title: draft.title,
      kind: draft.kind,
      text,
      isProposal: draft.isProposal,
    };
  }
  return {
    title: extractHeadingOrFirstTitle(rawText, tr("AI 对话记录", "AI conversation")),
    kind: "note",
    text: `${rawText.trim()}${footer}`.trim(),
    isProposal: false,
  };
}

export function buildProvenanceFooter(
  sourceTitles: string[],
  providerLabel: string,
): string {
  const uniqueTitles = Array.from(
    new Set(sourceTitles.map((t) => t.trim()).filter(Boolean)),
  );
  const lines = ["", "---"];
  if (uniqueTitles.length > 0) {
    lines.push(tr("来源卡片：", "Source cards · ") + uniqueTitles.map((t) => `[[${t}]]`).join(" "));
  }
  lines.push((getUiLanguage() === "en" ? `Generated via ${providerLabel}` : `生成通道：${providerLabel}`));
  return lines.join("\n");
}

export function buildMergedNoteCard(
  segments: AnswerSegment[],
  sourceTitles: string[],
  providerLabel: string,
): { title: string; text: string } {
  const sorted = [...segments].sort((a, b) => a.index - b.index);
  const firstClean = cleanSegmentHeading(sorted[0]?.label ?? "");
  const title = (getUiLanguage() === "en" ? `AI excerpt · ${firstClean}` : `AI 摘录 · ${firstClean}`).slice(0, 80);
  const body =
    sorted.length <= 1
      ? (sorted[0]?.text ?? "").trim()
      : sorted.map((s) => `**${s.label}**\n${s.text.trim()}`).join("\n\n");
  const footer = buildProvenanceFooter(sourceTitles, providerLabel);
  return {
    title,
    text: `${body}${footer}`.trim(),
  };
}

export function buildSplitNoteCards(
  segments: AnswerSegment[],
  sourceTitles: string[],
  providerLabel: string,
): Array<{ title: string; text: string }> {
  const sorted = [...segments].sort((a, b) => a.index - b.index);
  const footer = buildProvenanceFooter(sourceTitles, providerLabel);
  const titleCounts = new Map<string, number>();

  return sorted.map((seg) => {
    const clean = cleanSegmentHeading(seg.label);
    const baseTitle = (getUiLanguage() === "en" ? `AI excerpt · ${clean}` : `AI 摘录 · ${clean}`).slice(0, 74);
    const count = (titleCounts.get(baseTitle) ?? 0) + 1;
    titleCounts.set(baseTitle, count);
    const title = count > 1 ? `${baseTitle} (${count})`.slice(0, 80) : baseTitle;
    return {
      title,
      text: `${seg.text.trim()}${footer}`.trim(),
    };
  });
}

export function buildCitationExcerpt(
  segments: AnswerSegment[],
  rawMsgText: string,
  sourceTitles: string[],
  providerLabel: string,
): {
  title: string;
  citationText: string;
  anchorStart: number;
  anchorEnd: number;
} {
  const sorted = [...segments].sort((a, b) => a.index - b.index);
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  const firstClean = cleanSegmentHeading(first?.label ?? "");
  const title = (getUiLanguage() === "en" ? `AI excerpt · ${firstClean}` : `AI 摘录 · ${firstClean}`).slice(0, 80);

  let isContiguous = sorted.length > 0;
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i].index !== sorted[i - 1].index + 1) {
      isContiguous = false;
      break;
    }
  }

  const rawSlice = isContiguous
    ? rawMsgText.slice(first.start, last.end).trim() || first.text
    : sorted
        .map((s) => rawMsgText.slice(s.start, s.end).trim() || s.text.trim())
        .filter(Boolean)
        .join("\n\n");

  const footer = buildProvenanceFooter(sourceTitles, providerLabel);
  return {
    title,
    citationText: `${rawSlice}${footer}`.trim(),
    anchorStart: first?.start ?? 0,
    anchorEnd: last?.end ?? rawMsgText.length,
  };
}

export function computeMultiCardPlacements(
  boardId: string,
  sourceIds: string[],
  existingPlacements: Placement[],
  anchorIds: string[],
  sizeHints?: Array<{ w?: number; h?: number }>,
): Placement[] {
  const occupied = existingPlacements.filter((p) => p.boardId === boardId && !p.frame).map((p) => ({ x: p.x, y: p.y, w: p.w, h: p.h }));
  const gap = 28;
  const anchor = existingPlacements.find((p) => p.boardId === boardId && !p.frame && anchorIds.includes(p.id)) ?? occupied.at(-1) ?? { x: 240, y: 160, w: 0, h: 0 };
  const overlaps = (cx: number, cy: number, cw: number, ch: number) =>
    occupied.some((p) => !(cx + cw + gap <= p.x || cx >= p.x + p.w + gap || cy + ch + gap <= p.y || cy >= p.y + p.h + gap));

  const created: Placement[] = [];
  const batchRight = sourceIds.length >= 2 ? occupied.reduce((m, p) => Math.max(m, p.x + p.w), anchor.x + anchor.w) : anchor.x + anchor.w;
  const baseTop = Math.round(anchor.y);
  let rowX = Math.round(batchRight + gap), rowY = baseTop, rowMaxH = 0, rowCount = 0;

  for (let idx = 0; idx < sourceIds.length; idx++) {
    const w = Math.max(240, Math.round(sizeHints?.[idx]?.w ?? 320));
    const h = Math.max(120, Math.round(sizeHints?.[idx]?.h ?? 220));
    let free: { x: number; y: number } | undefined;
    if (sourceIds.length >= 2) {
      if (rowCount >= 3) { rowX = Math.round(batchRight + gap); rowY += rowMaxH + gap; rowMaxH = 0; rowCount = 0; }
      if (!overlaps(rowX, rowY, w, h)) { free = { x: rowX, y: rowY }; rowX += w + gap; rowMaxH = Math.max(rowMaxH, h); rowCount++; }
    }
    if (!free) {
      const maxRight = occupied.reduce((m, p) => Math.max(m, p.x + p.w), anchor.x + anchor.w);
      const minTop = Math.min(baseTop, occupied.reduce((m, p) => Math.min(m, p.y), baseTop));
      const candidates: Array<{ x: number; y: number }> = [
        { x: Math.round(anchor.x + anchor.w + gap), y: baseTop },
        { x: Math.round(anchor.x), y: Math.round(anchor.y + anchor.h + gap) },
      ];
      for (let row = 0; row < Math.max(4, sourceIds.length + 2); row++) {
        for (let col = 0; col < 3; col++) candidates.push({ x: Math.round(maxRight + gap + col * (w + gap)), y: Math.round(minTop + row * (h + gap)) });
      }
      free = candidates.find((c) => !overlaps(c.x, c.y, w, h)) ?? { x: Math.round(maxRight + gap), y: minTop };
    }
    const placement: Placement = { id: globalThis.crypto.randomUUID(), sourceId: sourceIds[idx], boardId, x: free.x, y: free.y, w, h };
    created.push(placement);
    occupied.push({ x: placement.x, y: placement.y, w: placement.w, h: placement.h });
  }
  return created;
}
