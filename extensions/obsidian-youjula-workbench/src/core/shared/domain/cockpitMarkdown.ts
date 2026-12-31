// yj-patch: domain:cockpitMarkdown
export type CockpitPriority = "P0" | "P1" | "P2";
export type CockpitStepState = "ok" | "mid" | "run" | "wait";

export interface CockpitActionItem {
  lineIndex: number;
  done: boolean;
  prio: CockpitPriority;
  title: string;
  note: string;
}

export interface CockpitStepItem {
  lineIndex: number;
  label: string;
  state: CockpitStepState;
}

export interface CockpitTrackItem {
  lineIndex: number;
  name: string;
  score: string;
  segs: CockpitStepState[];
  note: string;
  steps: CockpitStepItem[];
  quote: string;
  quoteSource: string;
}

export interface CockpitPipeStep {
  text: string;
  active: boolean;
}

export interface CockpitKpiItem {
  lineIndex: number;
  label: string;
  value: string;
  sub: string;
  warn: boolean;
}

export interface CockpitExtraSection {
  lineIndex: number;
  heading: string;
  body: string;
}

export interface ParsedCockpit {
  title: string;
  actions: CockpitActionItem[];
  tracks: CockpitTrackItem[];
  pipe: CockpitPipeStep[];
  kpis: CockpitKpiItem[];
  extraSections?: CockpitExtraSection[];
  hasStructuredContent: boolean;
}

export const COCKPIT_FILENAME_SUFFIX = "_项目态势.md";

export const COCKPIT_AGENT_SYNC_RULES: readonly string[] = [
  "项目控台（*_项目态势.md）同步约定：只增量修改原纯 Markdown 文件，不生成 HTML、不新增散落便签或待办文件。",
  "保留 4 个标准二级标题：`## 行动`（`- [ ] [P0|P1|P2] 标题 | 一句备注`）、`## 推进项`（`- 名称 | 进度 | 简述`，下方缩进 `- [x]/[-]/[~]/[ ] 子步骤` 与 `> 原话 —— 来源`）、`## 管线`（`A -> *当前环节* -> B`）、`## 指标`（`- 指标名 | 数值 | 副标`，底线警示用 `warn`）。",
  "勾选完成时只改对应行 `[ ]` -> `[x]`，保持用户已定项和未涉及段落原样不动。",
];

export function isCockpitFilePath(rawPath: string): boolean {
  const clean = (rawPath ?? "").trim().replaceAll("\\", "/");
  if (!clean) return false;
  const slash = clean.lastIndexOf("/");
  const base = (slash >= 0 ? clean.slice(slash + 1) : clean).toLowerCase();
  return base === COCKPIT_FILENAME_SUFFIX.toLowerCase() ||
    base.endsWith(COCKPIT_FILENAME_SUFFIX.toLowerCase());
}

export function buildCockpitStarterTemplate(projectTitle?: string): string {
  const heading = (projectTitle ?? "").trim() || "当前项目";
  return [
    `# ${heading}`,
    "",
    "## 行动",
    "- [ ] [P0] 确认眼下最要紧的第一件事 | 写清验收标准或卡点",
    "- [ ] [P1] 补齐下一阶段要做的配套项 | 可在画布直接勾选同步",
    "- [ ] [P2] 后续顺次推进事项 | 等前置条件就绪后再启动",
    "",
    "## 推进项",
    "- 核心主线 | 1/3 | 正在推进关键验收",
    "  - [x] 明确目标与边界",
    "  - [~] 首轮核心验证",
    "  - [ ] 最终复验与归档",
    "  > 点击推进项可在画板原地展开步骤与原话出处，下方自动顺延不重叠。 —— 项目控台初始模板",
    "- 配套准备 | 0/2 | 等待主线确认后启动",
    "  - [ ] 整理相关素材与链接",
    "  - [ ] 沉淀复盘结论",
    "",
    "## 管线",
    "明确目标 -> *核心推进与验证* -> 复验归档 -> 发布收尾",
    "",
    "## 指标",
    "- 当前阶段 | 进行中 | 单源 Markdown 驱动",
    "- 待处理项 | 3 项 | 可直接勾选同步",
    "- 真相源文件 | _项目态势.md | AI 仅增量改文本",
    "- 协作底线 | 不改自由白板 | warn",
    "",
  ].join("\n");
}

export interface CockpitLine {
  text: string;
  eol: string;
}

export function splitLinesPreserveEndings(raw: string): CockpitLine[] {
  const out: Array<{ text: string; eol: string }> = [];
  let i = 0;
  while (i < raw.length) {
    let end = i;
    while (end < raw.length && raw[end] !== "\n" && raw[end] !== "\r") end++;
    let eol = "";
    if (end < raw.length) {
      if (raw[end] === "\r" && raw[end + 1] === "\n") {
        eol = "\r\n";
      } else {
        eol = raw[end];
      }
    }
    out.push({ text: raw.slice(i, end), eol });
    i = end + eol.length;
  }
  return out;
}

export function leadingIndentWidth(rawLine: string): number {
  const leadLen = rawLine.length - rawLine.trimStart().length;
  if (leadLen === 0) return 0;
  return rawLine.slice(0, leadLen).replaceAll("\t", "  ").length;
}

export function normalizeSection(rawHeading: string): "actions" | "tracks" | "pipe" | "kpis" | "" {
  const h = rawHeading.trim();
  if (h === "行动" || h === "行动清单" || h === "待办") return "actions";
  if (h === "推进项" || h === "推进态势" || h === "进度") return "tracks";
  if (h === "管线" || h === "流程" || h === "主流程") return "pipe";
  if (h === "指标" || h === "关键指标") return "kpis";
  return "";
}

export function parseStepMarker(ch: string): CockpitStepState {
  const lower = ch.toLowerCase();
  if (lower === "x") return "ok";
  if (ch === "-") return "mid";
  if (ch === "~" || ch === ">" || ch === "/") return "run";
  return "wait";
}

export function parseExplicitSegs(raw: string): CockpitStepState[] | null {
  const tokens = raw.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (tokens.length === 0) return null;
  const out: CockpitStepState[] = [];
  for (const t of tokens) {
    if (t === "ok" || t === "mid" || t === "run" || t === "wait") {
      out.push(t);
    } else {
      return null;
    }
  }
  return out;
}

export function parseQuoteWithSource(rawQuote: string): { quote: string; source: string } {
  const trimmed = rawQuote.trim();
  const sep = /\s+(?:——|—|--)\s+(.+)$/.exec(trimmed);
  if (sep && sep.index > 0) {
    return {
      quote: trimmed.slice(0, sep.index).trim(),
      source: sep[1].trim(),
    };
  }
  return { quote: trimmed, source: "" };
}

export function parseCockpitMarkdown(raw: string): ParsedCockpit {
  const lines = splitLinesPreserveEndings(raw ?? "");
  const out: ParsedCockpit = {
    title: "",
    actions: [],
    tracks: [],
    pipe: [],
    kpis: [],
    extraSections: [],
    hasStructuredContent: false,
  };
  let sec: ReturnType<typeof normalizeSection> = "";
  let currentTrack: CockpitTrackItem | null = null;
  let currentExtra: { lineIndex: number; heading: string; lines: string[]; inFence: boolean; fenceChar: string } | null = null;
  const flushExtra = (): void => {
    if (!currentExtra) return;
    const rawLines = currentExtra.lines;
    let start = 0, end = rawLines.length;
    while (start < end && !rawLines[start].trim()) start++;
    while (end > start && !rawLines[end - 1].trim()) end--;
    out.extraSections!.push({
      lineIndex: currentExtra.lineIndex,
      heading: currentExtra.heading,
      body: rawLines.slice(start, end).join("\n"),
    });
    currentExtra = null;
  };

  for (let idx = 0; idx < lines.length; idx++) {
    const rawLine = lines[idx].text;
    const trimmed = rawLine.trim();

    if (currentExtra) {
      const fm = /^(```|~~~)/.exec(trimmed);
      if (fm) {
        if (!currentExtra.inFence) {
          currentExtra.inFence = true;
          currentExtra.fenceChar = fm[1][0];
        } else if (fm[1][0] === currentExtra.fenceChar && trimmed.replace(/[`~]/g, "") === "") {
          currentExtra.inFence = false;
        }
        currentExtra.lines.push(rawLine);
        continue;
      }
      if (!currentExtra.inFence && trimmed.startsWith("## ")) {
        flushExtra();
      } else {
        currentExtra.lines.push(rawLine);
        continue;
      }
    }

    if (!trimmed) continue;

    if (trimmed.startsWith("# ") && !out.title) {
      out.title = trimmed.slice(2).trim();
      continue;
    }
    if (trimmed.startsWith("## ")) {
      const heading = trimmed.slice(3).trim();
      sec = normalizeSection(heading);
      currentTrack = null;
      if (!sec && heading) {
        currentExtra = { lineIndex: idx, heading, lines: [], inFence: false, fenceChar: "" };
      }
      continue;
    }

    if (sec === "actions") {
      const m = /^[-*]\s+\[([ xX])\]\s+(?:\[(P[012])\]\s+)?(.+)$/.exec(trimmed);
      if (m) {
        const parts = m[3].split("|").map((s) => s.trim());
        out.actions.push({
          lineIndex: idx,
          done: m[1].toLowerCase() === "x",
          prio: (m[2] as CockpitPriority | undefined) ?? "P1",
          title: parts[0] ?? "",
          note: parts.slice(1).join(" · "),
        });
      }
      continue;
    }

    if (sec === "tracks") {
      const indent = leadingIndentWidth(rawLine);
      if (indent >= 2 && currentTrack) {
        const stepMatch = /^[-*]\s+\[([ xX\-~>/])\]\s+(.+)$/.exec(trimmed);
        if (stepMatch) {
          currentTrack.steps.push({
            lineIndex: idx,
            label: stepMatch[2].trim(),
            state: parseStepMarker(stepMatch[1]),
          });
          continue;
        }
        const quoteMatch = /^>\s*(.+)$/.exec(trimmed);
        if (quoteMatch) {
          const parsedQ = parseQuoteWithSource(quoteMatch[1]);
          currentTrack.quote = currentTrack.quote
            ? `${currentTrack.quote} ${parsedQ.quote}`
            : parsedQ.quote;
          if (parsedQ.source) currentTrack.quoteSource = parsedQ.source;
          continue;
        }
      }
      if (indent === 0) {
        const trackMatch = /^[-*]\s+(.+)$/.exec(trimmed);
        if (trackMatch) {
          const parts = trackMatch[1].split("|").map((s) => s.trim());
          let name = parts[0] ?? "";
          let score = "";
          let segs: CockpitStepState[] = [];
          let note = "";
          if (parts.length >= 4) {
            score = parts[1] ?? "";
            const explicit = parseExplicitSegs(parts[2] ?? "");
            if (explicit) {
              segs = explicit;
              note = parts.slice(3).join(" · ");
            } else {
              note = parts.slice(2).join(" · ");
            }
          } else if (parts.length === 3) {
            const explicit = parseExplicitSegs(parts[1] ?? "");
            if (explicit) {
              segs = explicit;
              note = parts[2] ?? "";
            } else {
              score = parts[1] ?? "";
              note = parts[2] ?? "";
            }
          } else if (parts.length === 2) {
            if (/^\d+\s*\/\s*\d+/.test(parts[1])) {
              score = parts[1];
            } else {
              note = parts[1];
            }
          }
          currentTrack = {
            lineIndex: idx,
            name,
            score,
            segs,
            note,
            steps: [],
            quote: "",
            quoteSource: "",
          };
          out.tracks.push(currentTrack);
        }
      }
      continue;
    }

    if (sec === "pipe" && out.pipe.length === 0) {
      const steps = trimmed
        .split(/\s*(?:->|→)\s*/)
        .map((s) => s.trim())
        .filter(Boolean);
      for (const s of steps) {
        const bold = /^\*\*(.+)\*\*$/.exec(s);
        const em = /^\*(.+)\*$/.exec(s);
        const active = Boolean(bold || em);
        out.pipe.push({
          text: (bold?.[1] ?? em?.[1] ?? s).trim(),
          active,
        });
      }
      continue;
    }

    if (sec === "kpis") {
      const m = /^[-*]\s+(.+)$/.exec(trimmed);
      if (m) {
        const parts = m[1].split("|").map((s) => s.trim());
        const isWarn = (parts[2] ?? "").toLowerCase() === "warn";
        out.kpis.push({
          lineIndex: idx,
          label: parts[0] ?? "",
          value: parts[1] ?? "",
          sub: isWarn ? (parts[1] ?? "") : (parts[2] ?? ""),
          warn: isWarn,
        });
      }
    }
  }

  flushExtra();

  for (const track of out.tracks) {
    if (track.steps.length > 0) {
      if (track.segs.length === 0) {
        track.segs = track.steps.map((s) => s.state);
      }
      if (!track.score) {
        const okCount = track.steps.filter((s) => s.state === "ok").length;
        const midCount = track.steps.filter((s) => s.state === "mid").length;
        track.score = midCount > 0
          ? `${okCount}/${track.steps.length} (+${midCount}基础)`
          : `${okCount}/${track.steps.length}`;
      }
    }
  }

  out.hasStructuredContent =
    out.actions.length > 0 ||
    out.tracks.length > 0 ||
    out.pipe.length > 0 ||
    out.kpis.length > 0;
  return out;
}

export function toggleCockpitActionLine(raw: string, lineIndex: number): string | null {
  const lines = splitLinesPreserveEndings(raw);
  if (lineIndex < 0 || lineIndex >= lines.length) return null;
  const line = lines[lineIndex].text;
  const m = /^(\s*[-*]\s+\[)([ xX])(\]\s+.*)$/.exec(line);
  if (!m) return null;
  const nextMark = m[2].toLowerCase() === "x" ? " " : "x";
  lines[lineIndex].text = `${m[1]}${nextMark}${m[3]}`;
  return lines.map((l) => l.text + l.eol).join("");
}

export function toggleCockpitStepLine(raw: string, lineIndex: number): string | null {
  const lines = splitLinesPreserveEndings(raw);
  if (lineIndex < 0 || lineIndex >= lines.length) return null;
  const parsedBefore = parseCockpitMarkdown(raw);
  const ownerTrack = parsedBefore.tracks.find((t) =>
    t.steps.some((s) => s.lineIndex === lineIndex),
  );
  const line = lines[lineIndex].text;
  const m = /^((?:\t| {2,})\s*[-*]\s+\[)([ xX\-~>/])(\]\s+.*)$/.exec(line);
  if (!m) return null;
  const oldState = parseStepMarker(m[2]);
  const nextMark = oldState === "ok" ? " " : "x";
  lines[lineIndex].text = `${m[1]}${nextMark}${m[3]}`;

  // Sync ONLY column 2 (score column) on the parent track line, including (+N基础) suffix
  if (ownerTrack && ownerTrack.steps.length > 0) {
    const oldOk = ownerTrack.steps.filter((s) => s.state === "ok").length;
    const oldMid = ownerTrack.steps.filter((s) => s.state === "mid").length;
    const total = ownerTrack.steps.length;
    const newOk = oldOk + (nextMark === "x" ? 1 : -1);
    const newMid = oldMid - (oldState === "mid" && nextMark === "x" ? 1 : 0);
    const parentLine = lines[ownerTrack.lineIndex]?.text ?? "";
    const cols = parentLine.split("|");
    if (cols.length >= 2) {
      const scoreRe = new RegExp(`^(\\s*)${oldOk}/${total}(?:\\s*\\(\\+\\d+基础\\))?(\\s*)$`);
      const sm = scoreRe.exec(cols[1]);
      if (sm) {
        const midSuffix = newMid > 0 ? ` (+${newMid}基础)` : "";
        cols[1] = `${sm[1]}${newOk}/${total}${midSuffix}${sm[2]}`;
        lines[ownerTrack.lineIndex].text = cols.join("|");
      }
    }
  }
  return lines.map((l) => l.text + l.eol).join("");
}

export function updateCockpitExtraSection(
  raw: string,
  headingLineIndex: number,
  heading: string,
  nextBody: string,
): string | null {
  const target = heading.trim();
  if (!target || normalizeSection(target)) return null;
  const fileEol = raw.includes("\r\n") ? "\r\n" : raw.includes("\n") ? "\n" : raw.includes("\r") ? "\r" : "\n";
  const lines = splitLinesPreserveEndings(raw);
  const findRange = (startIdx: number): { start: number; end: number } | null => {
    if (startIdx < 0 || startIdx >= lines.length) return null;
    const t = lines[startIdx].text.trim();
    if (!t.startsWith("## ") || t.slice(3).trim() !== target) return null;
    let inFence = false, fenceChar = "", end = lines.length;
    for (let i = startIdx + 1; i < lines.length; i++) {
      const tr = lines[i].text.trim();
      const fm = /^(```|~~~)/.exec(tr);
      if (fm) {
        if (!inFence) { inFence = true; fenceChar = fm[1][0]; }
        else if (fm[1][0] === fenceChar && tr.replace(/[`~]/g, "") === "") inFence = false;
        continue;
      }
      if (!inFence && tr.startsWith("## ")) { end = i; break; }
    }
    return { start: startIdx + 1, end };
  };
  let range = findRange(headingLineIndex);
  if (!range) {
    let inFence = false, fenceChar = "";
    for (let i = 0; i < lines.length; i++) {
      const tr = lines[i].text.trim();
      const fm = /^(```|~~~)/.exec(tr);
      if (fm) {
        if (!inFence) { inFence = true; fenceChar = fm[1][0]; }
        else if (fm[1][0] === fenceChar && tr.replace(/[`~]/g, "") === "") inFence = false;
        continue;
      }
      if (!inFence && tr.startsWith("## ") && tr.slice(3).trim() === target) { range = findRange(i); break; }
    }
  }
  if (!range) return null;
  const hadTrailingEol = lines[lines.length - 1]?.eol !== "";
  const isLastSection = range.end === lines.length;
  const cleanLines = nextBody.replace(/\r\n/g, "\n").replace(/\r/g, "\n").replace(/\n+$/, "");
  const bodyLines = cleanLines === "" ? [] : cleanLines.split("\n");
  const replacement: CockpitLine[] = bodyLines.map((text, idx) => ({
    text,
    eol: isLastSection && idx === bodyLines.length - 1 && !hadTrailingEol ? "" : fileEol,
  }));
  if (!isLastSection && bodyLines.length > 0) replacement.push({ text: "", eol: fileEol });
  if (isLastSection && replacement.length === 0 && !hadTrailingEol && range.start > 0) lines[range.start - 1].eol = "";
  lines.splice(range.start, range.end - range.start, ...replacement);
  return lines.map((l) => l.text + l.eol).join("");
}
