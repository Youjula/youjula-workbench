// yj-patch: domain:cockpitEditor
import {
  leadingIndentWidth,
  normalizeSection,
  parseExplicitSegs,
  parseQuoteWithSource,
  parseStepMarker,
  splitLinesPreserveEndings,
  type CockpitLine,
  type CockpitPriority,
  type CockpitStepState,
} from "./cockpitMarkdown.ts";

export type CockpitEditorStepState = CockpitStepState | "todo";
export type CockpitKpiTone = "neutral" | "warn";

type CockpitSection = "actions" | "tracks" | "pipe" | "kpis";
interface SectionRange { sec: CockpitSection | ""; headingIndex: number; bodyStart: number; bodyEnd: number; }
interface TrackBlock {
  trackLineIndex: number;
  blockEndExclusive: number;
  stepIndices: number[];
  stepStates: CockpitStepState[];
  quoteIndices: number[];
  bullet: "-" | "*";
  childIndent: string;
}

const CANONICAL_SECTIONS: readonly CockpitSection[] = ["actions", "tracks", "pipe", "kpis"];
const SECTION_HEADINGS: Record<CockpitSection, string> = {
  actions: "## 行动",
  tracks: "## 推进项",
  pipe: "## 管线",
  kpis: "## 指标",
};
const ACTION_RE = /^(\s*)([-*])\s+\[([ xX])\]\s+(?:\[(P[012])\]\s+)?(.+)$/;
const TRACK_RE = /^([-*])\s+(.+)$/;
const STEP_RE = /^(\s*)([-*])\s+\[([ xX\-~>/])\]\s+(.+)$/;
const QUOTE_RE = /^(\s*)>\s*(.*)$/;
const KPI_RE = /^(\s*)([-*])\s+(.+)$/;
const SCORE_CELL_RE = /^\d+\s*\/\s*\d+/;

const detectEol = (raw: string): string =>
  raw.includes("\r\n") ? "\r\n" : raw.includes("\n") ? "\n" : raw.includes("\r") ? "\r" : "\n";
const joinLines = (lines: CockpitLine[]): string => lines.map((l) => l.text + l.eol).join("");
const sanitizeSingleLine = (raw: string): string => raw.replace(/\s*[\r\n]+\s*/g, " ").trim();
const sanitizeField = (raw: string): string => sanitizeSingleLine(raw).replaceAll("|", "｜");
const stepStateToMarker = (s: CockpitEditorStepState): string =>
  s === "ok" ? "x" : s === "mid" ? "-" : s === "run" ? "~" : " ";

function listSections(lines: CockpitLine[]): SectionRange[] {
  const ranges: SectionRange[] = [];
  let cur: SectionRange | null = null;
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].text.trim();
    if (t.startsWith("## ")) {
      if (cur) ranges.push({ ...cur, bodyEnd: i });
      cur = { sec: normalizeSection(t.slice(3)), headingIndex: i, bodyStart: i + 1, bodyEnd: lines.length };
    }
  }
  if (cur) ranges.push(cur);
  return ranges;
}

function getLineSection(lines: CockpitLine[], idx: number): CockpitSection | "" {
  let sec: CockpitSection | "" = "";
  for (let i = 0; i <= idx && i < lines.length; i++) {
    const t = lines[i].text.trim();
    if (t.startsWith("## ")) sec = normalizeSection(t.slice(3));
  }
  return sec;
}

const findSection = (lines: CockpitLine[], target: CockpitSection): SectionRange | null =>
  listSections(lines).find((r) => r.sec === target) ?? null;

function detectSectionBullet(lines: CockpitLine[], sec: SectionRange | null): "-" | "*" {
  if (!sec) return "-";
  for (let i = sec.bodyStart; i < sec.bodyEnd; i++) {
    if (leadingIndentWidth(lines[i].text) !== 0) continue;
    const t = lines[i].text.trim();
    if (/^\*\s+/.test(t)) return "*";
    if (/^-\s+/.test(t)) return "-";
  }
  return "-";
}

function detectDefaultChildIndent(lines: CockpitLine[], sec: SectionRange | null): string {
  if (sec) {
    for (let i = sec.bodyStart; i < sec.bodyEnd; i++) {
      const rawLine = lines[i].text;
      if (rawLine.trim() && leadingIndentWidth(rawLine) >= 2) {
        return rawLine.slice(0, rawLine.length - rawLine.trimStart().length);
      }
    }
  }
  return "  ";
}

function removeLineRange(lines: CockpitLine[], start: number, count: number, hadTrailingEol: boolean): void {
  lines.splice(start, count);
  if (!hadTrailingEol && lines.length > 0) lines[lines.length - 1].eol = "";
}

function insertLineAfter(lines: CockpitLine[], afterIdx: number, text: string, fileEol: string): void {
  const insertAt = afterIdx + 1;
  if (insertAt === lines.length) {
    const prev = lines[lines.length - 1];
    if (prev.eol === "") {
      prev.eol = fileEol;
      lines.push({ text, eol: "" });
    } else {
      lines.push({ text, eol: fileEol });
    }
    return;
  }
  lines.splice(insertAt, 0, { text, eol: lines[afterIdx].eol || fileEol });
}

function insertIntoSection(raw: string, target: CockpitSection, newLineText: string): string {
  const fileEol = detectEol(raw);
  const lines = splitLinesPreserveEndings(raw);
  const sec = findSection(lines, target);
  if (sec) {
    let last = sec.headingIndex;
    for (let i = sec.bodyStart; i < sec.bodyEnd; i++) {
      if (lines[i].text.trim() !== "") last = i;
    }
    insertLineAfter(lines, last, newLineText, fileEol);
    return joinLines(lines);
  }
  const rank = CANONICAL_SECTIONS.indexOf(target);
  const nextSec = listSections(lines).find((r) => r.sec !== "" && CANONICAL_SECTIONS.indexOf(r.sec) > rank);
  if (nextSec) {
    const block: CockpitLine[] = [
      { text: SECTION_HEADINGS[target], eol: fileEol },
      { text: newLineText, eol: fileEol },
      { text: "", eol: fileEol },
    ];
    if (nextSec.headingIndex > 0 && lines[nextSec.headingIndex - 1].text.trim() !== "") {
      block.unshift({ text: "", eol: fileEol });
    }
    lines.splice(nextSec.headingIndex, 0, ...block);
    return joinLines(lines);
  }
  if (lines.length === 0) return `${SECTION_HEADINGS[target]}${fileEol}${newLineText}${fileEol}`;
  const trailing = lines[lines.length - 1].eol !== "";
  if (!trailing) lines[lines.length - 1].eol = fileEol;
  if (lines[lines.length - 1].text.trim() !== "") lines.push({ text: "", eol: fileEol });
  lines.push({ text: SECTION_HEADINGS[target], eol: fileEol }, { text: newLineText, eol: trailing ? fileEol : "" });
  return joinLines(lines);
}

function deleteMatchingSectionLine(md: string, lineIndex: number, sec: CockpitSection, re: RegExp): string | null {
  const lines = splitLinesPreserveEndings(md);
  if (lineIndex < 0 || lineIndex >= lines.length || getLineSection(lines, lineIndex) !== sec) return null;
  if (!re.test(lines[lineIndex].text)) return null;
  const hadTrailingEol = lines[lines.length - 1]?.eol !== "";
  removeLineRange(lines, lineIndex, 1, hadTrailingEol);
  return joinLines(lines);
}

function findTrackBlock(lines: CockpitLine[], trackIdx: number): TrackBlock | null {
  if (trackIdx < 0 || trackIdx >= lines.length || getLineSection(lines, trackIdx) !== "tracks") return null;
  const rawTrack = lines[trackIdx].text;
  if (leadingIndentWidth(rawTrack) !== 0) return null;
  const tm = TRACK_RE.exec(rawTrack.trim());
  if (!tm) return null;

  const stepIndices: number[] = [];
  const stepStates: CockpitStepState[] = [];
  const quoteIndices: number[] = [];
  let blockEndExclusive = trackIdx + 1;
  let stepIndent = "";
  let quoteIndent = "";

  for (let i = trackIdx + 1; i < lines.length; i++) {
    const line = lines[i].text;
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith("## ") || leadingIndentWidth(line) < 2) break;
    blockEndExclusive = i + 1;
    const lead = line.slice(0, line.length - line.trimStart().length);
    const sm = STEP_RE.exec(line);
    if (sm) {
      stepIndices.push(i);
      stepStates.push(parseStepMarker(sm[3]));
      if (!stepIndent) stepIndent = lead;
    } else if (QUOTE_RE.test(line)) {
      quoteIndices.push(i);
      if (!quoteIndent) quoteIndent = lead;
    }
  }
  const sec = listSections(lines).find((r) => r.sec === "tracks" && trackIdx >= r.bodyStart && trackIdx < r.bodyEnd) ?? null;
  return {
    trackLineIndex: trackIdx,
    blockEndExclusive,
    stepIndices,
    stepStates,
    quoteIndices,
    bullet: tm[1] as "-" | "*",
    childIndent: stepIndent || quoteIndent || detectDefaultChildIndent(lines, sec),
  };
}

function findOwningTrackBlock(lines: CockpitLine[], stepIdx: number): TrackBlock | null {
  if (stepIdx < 0 || stepIdx >= lines.length || getLineSection(lines, stepIdx) !== "tracks") return null;
  if (leadingIndentWidth(lines[stepIdx].text) < 2) return null;
  for (let i = stepIdx - 1; i >= 0; i--) {
    const trimmed = lines[i].text.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith("## ")) return null;
    if (leadingIndentWidth(lines[i].text) === 0) {
      const block = findTrackBlock(lines, i);
      return block && block.stepIndices.includes(stepIdx) ? block : null;
    }
  }
  return null;
}

function syncTrackParentLine(
  lines: CockpitLine[],
  trackIdx: number,
  oldStates: CockpitStepState[],
  newStates: CockpitStepState[],
): void {
  const cols = (lines[trackIdx]?.text ?? "").split("|");
  if (cols.length < 2) return;
  const oldOk = oldStates.filter((s) => s === "ok").length;
  const newOk = newStates.filter((s) => s === "ok").length;
  const newMid = newStates.filter((s) => s === "mid").length;
  let changed = false;

  const sm = new RegExp(`^(\\s*)${oldOk}/${oldStates.length}(?:\\s*\\(\\+\\d+基础\\))?(\\s*)$`).exec(cols[1]);
  if (sm) {
    cols[1] = `${sm[1]}${newOk}/${newStates.length}${newMid > 0 ? ` (+${newMid}基础)` : ""}${sm[2]}`;
    changed = true;
  }
  const segCol = cols.length >= 4 && parseExplicitSegs(cols[2]) ? 2 : cols.length === 3 && parseExplicitSegs(cols[1]) ? 1 : -1;
  if (segCol >= 0 && oldStates.length > 0 && newStates.length > 0) {
    const gm = /^(\s*).*?(\s*)$/.exec(cols[segCol]);
    if (gm) {
      cols[segCol] = `${gm[1]}${newStates.join(",")}${gm[2]}`;
      changed = true;
    }
  }
  if (changed) lines[trackIdx].text = cols.join("|");
}

function formatScore(states: CockpitStepState[]): string {
  const ok = states.filter((s) => s === "ok").length;
  const mid = states.filter((s) => s === "mid").length;
  return states.length > 0 ? `${ok}/${states.length}${mid > 0 ? ` (+${mid}基础)` : ""}` : "0/0";
}

function formatKpiLine(lead: string, bullet: string, label: string, value: string, sub: string, tone: CockpitKpiTone): string {
  if (tone === "warn") return `${lead}${bullet} ${label} | ${value} | warn`;
  return sub ? `${lead}${bullet} ${label} | ${value} | ${sub}` : `${lead}${bullet} ${label} | ${value}`;
}

export function updateCockpitAction(
  md: string,
  lineIndex: number,
  patch: { title?: string; detail?: string; priority?: CockpitPriority },
): string | null {
  const lines = splitLinesPreserveEndings(md);
  if (lineIndex < 0 || lineIndex >= lines.length || getLineSection(lines, lineIndex) !== "actions") return null;
  const m = ACTION_RE.exec(lines[lineIndex].text);
  if (!m) return null;
  const parts = m[5].split("|").map((s) => s.trim());
  const title = patch.title !== undefined ? sanitizeField(patch.title) : (parts[0] ?? "");
  if (!title) return null;
  const detail = patch.detail !== undefined ? sanitizeField(patch.detail) : parts.slice(1).join(" | ").trim();
  const prio = patch.priority ?? (m[4] as CockpitPriority | undefined);
  lines[lineIndex].text = `${m[1]}${m[2]} [${m[3]}] ${prio ? `[${prio}] ` : ""}${title}${detail ? ` | ${detail}` : ""}`;
  return joinLines(lines);
}

export function addCockpitAction(
  md: string,
  input: { title: string; detail?: string; priority?: CockpitPriority },
): string | null {
  const title = sanitizeField(input.title);
  if (!title) return null;
  const detail = input.detail !== undefined ? sanitizeField(input.detail) : "";
  const bullet = detectSectionBullet(splitLinesPreserveEndings(md), findSection(splitLinesPreserveEndings(md), "actions"));
  return insertIntoSection(md, "actions", `${bullet} [ ] [${input.priority ?? "P1"}] ${title}${detail ? ` | ${detail}` : ""}`);
}

export const deleteCockpitAction = (md: string, lineIndex: number): string | null =>
  deleteMatchingSectionLine(md, lineIndex, "actions", ACTION_RE);

export function updateCockpitTrack(
  md: string,
  lineIndex: number,
  patch: { name?: string; summary?: string },
): string | null {
  const lines = splitLinesPreserveEndings(md);
  const block = findTrackBlock(lines, lineIndex);
  const m = block ? TRACK_RE.exec(lines[lineIndex].text.trim()) : null;
  if (!block || !m) return null;
  const parts = m[2].split("|").map((s) => s.trim());
  const name = patch.name !== undefined ? sanitizeField(patch.name) : (parts[0] ?? "");
  if (!name) return null;

  const cols: string[] = [name];
  const hasSum = patch.summary !== undefined;
  const cleanSum = hasSum ? sanitizeField(patch.summary ?? "") : "";
  if (parts.length >= 4) {
    cols.push(parts[1] ?? "");
    const hasSegs = Boolean(parseExplicitSegs(parts[2] ?? ""));
    if (hasSegs) cols.push(parts[2] ?? "");
    const note = hasSum ? cleanSum : parts.slice(hasSegs ? 3 : 2).join(" | ").trim();
    if (note) cols.push(note);
  } else if (parts.length === 3) {
    cols.push(parts[1] ?? "");
    const note = hasSum ? cleanSum : (parts[2] ?? "");
    if (note) cols.push(note);
  } else if (parts.length === 2) {
    const col1 = parts[1] ?? "";
    if (SCORE_CELL_RE.test(col1)) {
      cols.push(col1);
      if (cleanSum) cols.push(cleanSum);
    } else {
      const note = hasSum ? cleanSum : col1;
      if (note) {
        if (hasSum && SCORE_CELL_RE.test(note)) cols.push(formatScore(block.stepStates));
        cols.push(note);
      }
    }
  } else if (cleanSum) {
    if (SCORE_CELL_RE.test(cleanSum)) cols.push(formatScore(block.stepStates));
    cols.push(cleanSum);
  }
  lines[lineIndex].text = `${block.bullet} ${cols.join(" | ")}`;
  return joinLines(lines);
}

export function addCockpitTrack(md: string, input: { name: string; summary?: string }): string | null {
  const name = sanitizeField(input.name);
  if (!name) return null;
  const summary = input.summary !== undefined ? sanitizeField(input.summary) : "";
  const lines = splitLinesPreserveEndings(md);
  const bullet = detectSectionBullet(lines, findSection(lines, "tracks"));
  const text = summary
    ? `${bullet} ${name} | ${SCORE_CELL_RE.test(summary) ? "0/0 | " : ""}${summary}`
    : `${bullet} ${name}`;
  return insertIntoSection(md, "tracks", text);
}

export function deleteCockpitTrack(md: string, lineIndex: number): string | null {
  const lines = splitLinesPreserveEndings(md);
  const block = findTrackBlock(lines, lineIndex);
  if (!block) return null;
  const hadTrailingEol = lines[lines.length - 1]?.eol !== "";
  removeLineRange(lines, block.trackLineIndex, block.blockEndExclusive - block.trackLineIndex, hadTrailingEol);
  return joinLines(lines);
}

export function addCockpitStep(
  md: string,
  trackLineIndex: number,
  input: { label: string; state?: CockpitEditorStepState },
): string | null {
  const label = sanitizeSingleLine(input.label);
  if (!label) return null;
  const fileEol = detectEol(md);
  const lines = splitLinesPreserveEndings(md);
  const block = findTrackBlock(lines, trackLineIndex);
  if (!block) return null;
  const mark = stepStateToMarker(input.state ?? "wait");
  const insertAfter = block.stepIndices.length > 0 ? block.stepIndices[block.stepIndices.length - 1] : block.trackLineIndex;
  syncTrackParentLine(lines, block.trackLineIndex, block.stepStates, [...block.stepStates, parseStepMarker(mark)]);
  insertLineAfter(lines, insertAfter, `${block.childIndent}${block.bullet} [${mark}] ${label}`, fileEol);
  return joinLines(lines);
}

export function updateCockpitStep(
  md: string,
  stepLineIndex: number,
  patch: { label?: string; state?: CockpitEditorStepState },
): string | null {
  const lines = splitLinesPreserveEndings(md);
  const block = findOwningTrackBlock(lines, stepLineIndex);
  const sm = block ? STEP_RE.exec(lines[stepLineIndex].text) : null;
  if (!block || !sm) return null;
  const label = patch.label !== undefined ? sanitizeSingleLine(patch.label) : sm[4].trim();
  if (!label) return null;
  const mark = patch.state !== undefined ? stepStateToMarker(patch.state) : sm[3];
  const nextStates = block.stepStates.slice();
  nextStates[block.stepIndices.indexOf(stepLineIndex)] = parseStepMarker(mark);
  lines[stepLineIndex].text = `${sm[1]}${sm[2]} [${mark}] ${label}`;
  syncTrackParentLine(lines, block.trackLineIndex, block.stepStates, nextStates);
  return joinLines(lines);
}

export function deleteCockpitStep(md: string, stepLineIndex: number): string | null {
  const lines = splitLinesPreserveEndings(md);
  const block = findOwningTrackBlock(lines, stepLineIndex);
  if (!block) return null;
  const hadTrailingEol = lines[lines.length - 1]?.eol !== "";
  const pos = block.stepIndices.indexOf(stepLineIndex);
  syncTrackParentLine(lines, block.trackLineIndex, block.stepStates, block.stepStates.filter((_, i) => i !== pos));
  removeLineRange(lines, stepLineIndex, 1, hadTrailingEol);
  return joinLines(lines);
}

export function upsertCockpitTrackQuote(md: string, trackLineIndex: number, quoteText: string): string | null {
  const fileEol = detectEol(md);
  const lines = splitLinesPreserveEndings(md);
  const block = findTrackBlock(lines, trackLineIndex);
  if (!block) return null;
  const hadTrailingEol = lines[lines.length - 1]?.eol !== "";
  const cleanQuote = sanitizeSingleLine(quoteText);

  if (!cleanQuote) {
    if (block.quoteIndices.length === 0) return md;
    const first = block.quoteIndices[0];
    const last = block.quoteIndices[block.quoteIndices.length - 1];
    const prevBlank = first > block.trackLineIndex + 1 && lines[first - 1]?.text.trim() === "";
    const afterBlankOrEnd = last + 1 >= lines.length || lines[last + 1]?.text.trim() === "";
    for (let i = block.quoteIndices.length - 1; i >= 0; i--) {
      removeLineRange(lines, block.quoteIndices[i], 1, hadTrailingEol);
    }
    if (prevBlank && afterBlankOrEnd) removeLineRange(lines, first - 1, 1, hadTrailingEol);
    return joinLines(lines);
  }
  if (block.quoteIndices.length > 0) {
    const first = block.quoteIndices[0];
    const firstMatch = QUOTE_RE.exec(lines[first].text);
    const indent = firstMatch?.[1] ?? block.childIndent;
    const prevText = block.quoteIndices.map((idx) => QUOTE_RE.exec(lines[idx].text)?.[2] ?? "").join(" ");
    const prevSource = parseQuoteWithSource(prevText).source;
    const nextQuote = prevSource && !parseQuoteWithSource(cleanQuote).source ? `${cleanQuote} —— ${prevSource}` : cleanQuote;
    lines[first].text = `${indent}> ${nextQuote}`;
    for (let i = block.quoteIndices.length - 1; i >= 1; i--) removeLineRange(lines, block.quoteIndices[i], 1, hadTrailingEol);
    return joinLines(lines);
  }
  insertLineAfter(lines, block.blockEndExclusive - 1, `${block.childIndent}> ${cleanQuote}`, fileEol);
  return joinLines(lines);
}

export function updateCockpitPipeline(md: string, pipelineLine: string): string | null {
  const clean = sanitizeSingleLine(pipelineLine);
  const lines = splitLinesPreserveEndings(md);
  const sec = findSection(lines, "pipe");
  if (!clean) {
    if (!sec) return md;
    const idx = lines.findIndex((l, i) => i >= sec.bodyStart && i < sec.bodyEnd && l.text.trim() !== "");
    if (idx < 0) return md;
    removeLineRange(lines, idx, 1, lines[lines.length - 1]?.eol !== "");
    return joinLines(lines);
  }
  if (!sec) return insertIntoSection(md, "pipe", clean);
  for (let i = sec.bodyStart; i < sec.bodyEnd; i++) {
    if (lines[i].text.trim() !== "") {
      lines[i].text = clean;
      return joinLines(lines);
    }
  }
  insertLineAfter(lines, sec.headingIndex, clean, detectEol(md));
  return joinLines(lines);
}

export function updateCockpitKpi(
  md: string,
  lineIndex: number,
  patch: { label?: string; value?: string; sub?: string; tone?: CockpitKpiTone },
): string | null {
  const lines = splitLinesPreserveEndings(md);
  if (lineIndex < 0 || lineIndex >= lines.length || getLineSection(lines, lineIndex) !== "kpis") return null;
  const m = KPI_RE.exec(lines[lineIndex].text);
  if (!m) return null;
  const parts = m[3].split("|").map((s) => s.trim());
  const wasWarn = (parts[2] ?? "").toLowerCase() === "warn";
  const label = patch.label !== undefined ? sanitizeField(patch.label) : (parts[0] ?? "");
  const value = patch.value !== undefined ? sanitizeField(patch.value) : (parts[1] ?? "");
  if (!label || !value) return null;
  const tone: CockpitKpiTone = patch.tone ?? (wasWarn ? "warn" : "neutral");
  const sub = patch.sub !== undefined ? sanitizeField(patch.sub) : wasWarn ? "" : (parts[2] ?? "");
  lines[lineIndex].text = formatKpiLine(m[1], m[2], label, value, sub, tone);
  return joinLines(lines);
}

export function addCockpitKpi(
  md: string,
  input: { label: string; value: string; sub?: string; tone?: CockpitKpiTone },
): string | null {
  const label = sanitizeField(input.label);
  const value = sanitizeField(input.value);
  if (!label || !value) return null;
  const lines = splitLinesPreserveEndings(md);
  const bullet = detectSectionBullet(lines, findSection(lines, "kpis"));
  const sub = input.sub !== undefined ? sanitizeField(input.sub) : "";
  return insertIntoSection(md, "kpis", formatKpiLine("", bullet, label, value, sub, input.tone ?? "neutral"));
}

export const deleteCockpitKpi = (md: string, lineIndex: number): string | null =>
  deleteMatchingSectionLine(md, lineIndex, "kpis", KPI_RE);
