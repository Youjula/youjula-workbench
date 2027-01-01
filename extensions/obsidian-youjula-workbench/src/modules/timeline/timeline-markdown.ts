import { replaceMarkdownImages } from "./markdown-image-scan.ts";
import {
  basenameNoExt,
  classifyPeriod,
  dirnamePosix,
  formatDateKey,
  formatMinuteTimestamp,
  normalizePosix,
  normalizeStatus,
  sanitizeNoteFilename,
  type DailyMemoDraft,
  type EntryOrigin,
  type FrontmatterPatch,
  type TimelineEntry,
} from "./timeline-types.ts";

const CARD_END_MARKER = "<!-- youjula:card-end -->";
const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|svg|avif|bmp|ico)$/i;

function resolveRelativeVaultPath(noteDir: string, rawTarget: string): string {
  let clean = rawTarget.trim();
  clean = clean.replace(/\s+(?:"(?:\\.|[^"\r\n])*"|'(?:\\.|[^'\r\n])*')$/, "").trim();
  if (clean.startsWith("<") && clean.endsWith(">")) {
    clean = clean.slice(1, -1).trim();
  }
  const qIdx = clean.indexOf("?");
  if (qIdx >= 0) clean = clean.slice(0, qIdx);
  const hIdx = clean.indexOf("#");
  if (hIdx >= 0) clean = clean.slice(0, hIdx);
  try {
    clean = decodeURIComponent(clean);
  } catch { /* A literal % in a vault filename need not be URL-encoded. */ }
  clean = clean.replaceAll("\\", "/");
  if (!clean || /^https?:\/\//i.test(clean) || clean.startsWith("data:")) {
    return "";
  }
  if (!clean.includes("/") && !noteDir) {
    return clean;
  }
  if (clean.startsWith("/")) {
    return clean.replace(/^\/+/, "");
  }
  const baseParts = noteDir ? noteDir.split("/").filter(Boolean) : [];
  const relParts = clean.split("/").filter(Boolean);
  const out = [...baseParts];
  for (const seg of relParts) {
    if (seg === ".") continue;
    if (seg === "..") {
      if (out.length > 0) out.pop();
    } else {
      out.push(seg);
    }
  }
  return out.join("/");
}

function decodeYamlScalar(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (typeof parsed === "string") return parsed;
    } catch { /* Preserve unescaped text from hand-edited YAML below. */ }
    return trimmed.slice(1, -1);
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1).replaceAll("''", "'");
  }
  return trimmed;
}

function parseYamlTags(raw: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    const inner = trimmed.slice(1, -1);
    return inner
      .split(",")
      .map((s) => decodeYamlScalar(s).replace(/^#+/, "").trim())
      .filter(Boolean);
  }
  return trimmed
    .split(/[\s,]+/)
    .map((s) => decodeYamlScalar(s).replace(/^#+/, "").trim())
    .filter(Boolean);
}

interface ParsedFrontmatter {
  scalars: Record<string, string>;
  tags: string[];
  body: string;
}

function parseFrontmatter(raw: string): ParsedFrontmatter {
  const m = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(raw);
  if (!m) {
    return { scalars: {}, tags: [], body: raw };
  }
  const yamlText = m[1];
  const body = raw.slice(m[0].length);
  const scalars: Record<string, string> = {};
  const tags: string[] = [];
  let inTagsList = false;

  for (const line of yamlText.split(/\r?\n/)) {
    const listMatch = /^\s*-\s+(.+)$/.exec(line);
    if (inTagsList && listMatch) {
      const tag = decodeYamlScalar(listMatch[1]).replace(/^#+/, "").trim();
      if (tag) tags.push(tag);
      continue;
    }
    const kvMatch = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (kvMatch) {
      const key = kvMatch[1];
      const val = kvMatch[2].trim();
      inTagsList = false;
      if (key === "tags") {
        if (!val) {
          inTagsList = true;
        } else {
          tags.push(...parseYamlTags(val));
        }
      } else {
        scalars[key] = decodeYamlScalar(val);
      }
      continue;
    }
    if (!/^\s/.test(line)) {
      inTagsList = false;
    }
  }
  return { scalars, tags, body };
}

function parseDateString(raw: string | undefined): Date | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  const m =
    /^(\d{4})-(\d{2})-(\d{2})(?:[T\s_-]+(\d{2})[:.]?(\d{2})(?::(\d{2}))?)?/.exec(
      trimmed,
    );
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]) - 1;
  const day = Number(m[3]);
  const hour = m[4] !== undefined ? Number(m[4]) : 12;
  const minute = m[5] !== undefined ? Number(m[5]) : 0;
  const second = m[6] !== undefined ? Number(m[6]) : 0;
  const dt = new Date(year, month, day, hour, minute, second, 0);
  if (
    dt.getFullYear() !== year ||
    dt.getMonth() !== month ||
    dt.getDate() !== day
  ) {
    return null;
  }
  return dt;
}

function parseDateFromFilename(path: string): Date | null {
  const base = basenameNoExt(path);
  const m = /(\d{4}-\d{2}-\d{2})(?:[\sT_-]+(\d{2})(\d{2}))?/.exec(base);
  if (!m) return null;
  const timePart = m[2] && m[3] ? ` ${m[2]}:${m[3]}` : "";
  return parseDateString(`${m[1]}${timePart}`);
}

function extractInlineTags(markdown: string): string[] {
  const found: string[] = [];
  // Strip fenced code blocks and inline code spans before scanning tags
  const stripped = markdown
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`[^`\n]+`/g, " ")
    .replace(/https?:\/\/[^\s)>\]]+/gi, " ");
  const tagRe = /(?:^|[\s(])#([A-Za-z0-9_\-\u4e00-\u9fa5]{1,32})/g;
  for (const line of stripped.split(/\r?\n/)) {
    if (/^\s{0,3}#{1,6}\s/.test(line)) continue;
    let m: RegExpExecArray | null;
    tagRe.lastIndex = 0;
    while ((m = tagRe.exec(line)) !== null) {
      const candidate = m[1];
      if (/^[0-9]+$/.test(candidate)) continue;
      found.push(candidate);
    }
  }
  return found;
}

function extractImagesAndCleanBody(
  rawBody: string,
  noteDir: string,
  resolvedTitle: string,
): { imagePaths: string[]; bodyMarkdown: string } {
  const imagePaths: string[] = [];
  const seenImg = new Set<string>();
  const addImage = (vaultPath: string) => {
    const clean = normalizePosix(vaultPath);
    if (clean && !seenImg.has(clean)) {
      seenImg.add(clean);
      imagePaths.push(clean);
    }
  };

  let working = rawBody.replaceAll(CARD_END_MARKER, "");

  // Extract Obsidian wiki embeds ![[target]] or ![[target|alt]]
  working = working.replace(/!\[\[([^\]|\r\n]+)(?:\|[^\]\r\n]*)?\]\]/g, (full, target) => {
    const trimmed = String(target).trim();
    if (IMAGE_EXT_RE.test(trimmed)) {
      addImage(trimmed.includes("/") ? normalizePosix(trimmed) : trimmed);
      return "";
    }
    return full;
  });

  // Extract standard Markdown images ![alt](target); keep non-image links unless attachment markers
  working = replaceMarkdownImages(working, ({ full, alt, target }) => {
    const resolved = resolveRelativeVaultPath(noteDir, target);
    if (!resolved) return full;
    if (IMAGE_EXT_RE.test(resolved)) {
      addImage(resolved);
      return "";
    }
    const altText = alt.trim();
    if (altText === "附件" || /(?:^|\/)attachments\//i.test(resolved)) {
      return "";
    }
    return full;
  });

  const lines = working.split(/\r?\n/);
  const filteredLines: string[] = [];
  let strippedHeading = false;
  // Tracks `filteredLines.some((l) => l.trim().length > 0)` incrementally (was O(lines) per H1).
  let keptNonBlank = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!strippedHeading && /^#\s+/.test(trimmed)) {
      const hText = trimmed.replace(/^#\s+/, "").trim();
      if (hText === resolvedTitle || !keptNonBlank) {
        strippedHeading = true;
        continue;
      }
    }
    if (/^\[查看原文\]\(<[^>]+>\)$/.test(trimmed) || /^\[查看原文\]\([^)]+\)$/.test(trimmed)) {
      continue;
    }
    filteredLines.push(line);
    if (!keptNonBlank && trimmed.length > 0) keptNonBlank = true;
  }

  const collapsed = filteredLines
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return { imagePaths, bodyMarkdown: collapsed };
}

export function parseMarkdownEntry(
  path: string,
  raw: string,
  fallbackMtimeMs: number,
  origin: EntryOrigin,
): TimelineEntry {
  const normPath = normalizePosix(path);
  const noteDir = dirnamePosix(normPath);
  const { scalars, tags: fmTags, body } = parseFrontmatter(raw);

  const kind = scalars.type || scalars.youjula_kind || (origin === "daily" ? "daily" : "note");
  const titleFromHeading = /^#\s+(.+)$/m.exec(body)?.[1]?.trim();
  const baseName = basenameNoExt(normPath);
  const title = (
    scalars.title ||
    scalars.youjula_title ||
    titleFromHeading ||
    (origin === "daily" ? "" : baseName)
  ).trim();

  const dt =
    parseDateString(scalars.created) ??
    parseDateFromFilename(normPath) ??
    new Date(fallbackMtimeMs || Date.now());
  const pad = (n: number) => String(n).padStart(2, "0");
  const dateKey = formatDateKey(dt);
  const timeText = `${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
  const createdAt = scalars.created || formatMinuteTimestamp(dt);
  const updatedAt = scalars.updated || createdAt;
  const period = classifyPeriod(dt.getHours());

  const status = normalizeStatus(scalars.status, origin, kind);
  const pinned = scalars.pinned === "true" || scalars.pinned === "yes";
  const location = scalars.location ? scalars.location.trim() : undefined;

  const { imagePaths, bodyMarkdown } = extractImagesAndCleanBody(
    body,
    noteDir,
    title || titleFromHeading || "",
  );

  const mergedTags: string[] = [];
  const seenTags = new Set<string>();
  for (const t of [...fmTags, ...extractInlineTags(bodyMarkdown)]) {
    const clean = t.replace(/^#+/, "").trim();
    if (clean && !seenTags.has(clean.toLowerCase())) {
      seenTags.add(clean.toLowerCase());
      mergedTags.push(clean);
    }
  }

  return {
    id: normPath,
    path: normPath,
    origin,
    kind,
    title,
    rawBody: body.trim(),
    bodyMarkdown,
    createdAt,
    updatedAt,
    timestampMs: dt.getTime(),
    dateKey,
    timeText,
    period,
    status,
    pinned,
    ...(location ? { location } : {}),
    tags: mergedTags,
    ...(scalars.board ? { boardTitle: scalars.board } : {}),
    ...(scalars.youjula_id ? { sourceId: scalars.youjula_id } : {}),
    ...(scalars.source ? { sourceUrl: scalars.source } : {}),
    ...(scalars.site ? { siteName: scalars.site } : {}),
    imagePaths,
  };
}

export function buildDailyMemoPath(
  dailyNotesDir: string,
  date: Date,
  title: string,
  body: string,
  existingPaths: Iterable<string> = [],
): string {
  const rootDir = normalizePosix(dailyNotesDir) || "Youjula Workbench/日常";
  const pad = (n: number) => String(n).padStart(2, "0");
  const yyyy = String(date.getFullYear());
  const mm = pad(date.getMonth() + 1);
  const dd = pad(date.getDate());
  const hh = pad(date.getHours());
  const mi = pad(date.getMinutes());

  const firstBodyLine = body
    .split(/\r?\n/)
    .map((l) => l.trim().replace(/^#+\s*/, ""))
    .find((l) => l.length > 0);
  const label = sanitizeNoteFilename(title.trim() || firstBodyLine || "闪念", "闪念");
  const monthDir = `${rootDir}/${yyyy}-${mm}`;
  const baseStem = `${monthDir}/${yyyy}-${mm}-${dd} ${hh}${mi} ${label}`;

  const taken = new Set<string>();
  for (const p of existingPaths) {
    taken.add(normalizePosix(p).toLowerCase());
  }
  const candidate = `${baseStem}.md`;
  if (!taken.has(candidate.toLowerCase())) return candidate;

  let suffix = 2;
  while (taken.has(`${baseStem} (${suffix}).md`.toLowerCase())) {
    suffix++;
  }
  return `${baseStem} (${suffix}).md`;
}

export function renderDailyMemoMarkdown(draft: DailyMemoDraft): string {
  const createdDate = draft.created ?? new Date();
  const stamp = formatMinuteTimestamp(createdDate);
  const cleanTitle = (draft.title ?? "").trim();
  const cleanTags = [
    ...new Set(
      (draft.tags ?? [])
        .map((t) => t.replace(/^#+/, "").trim())
        .filter(Boolean),
    ),
  ];
  const cleanLocation = (draft.location ?? "").trim();
  const cleanSourceUrl = (draft.sourceUrl ?? "").trim();
  const cleanSiteName = (draft.siteName ?? "").trim();
  const docType = cleanSourceUrl ? "link" : "daily";

  const fm: string[] = ["---", `type: ${JSON.stringify(docType)}`, `status: "待整理"`];
  if (cleanTitle) fm.push(`title: ${JSON.stringify(cleanTitle)}`);
  if (cleanSourceUrl) fm.push(`source: ${JSON.stringify(cleanSourceUrl)}`);
  if (cleanSiteName) fm.push(`site: ${JSON.stringify(cleanSiteName)}`);
  if (draft.pinned) fm.push("pinned: true");
  if (cleanLocation) fm.push(`location: ${JSON.stringify(cleanLocation)}`);
  if (cleanTags.length) {
    fm.push(`tags: [${cleanTags.map((t) => JSON.stringify(t)).join(", ")}]`);
  }
  fm.push(`created: ${JSON.stringify(stamp)}`, `updated: ${JSON.stringify(stamp)}`, "---", "");

  const lines: string[] = [...fm];
  if (cleanTitle) {
    lines.push(`# ${cleanTitle}`, "");
  }
  const trimmedBody = draft.body.trim();
  if (trimmedBody) {
    lines.push(trimmedBody, "");
  }
  if (draft.imageRelPaths?.length) {
    draft.imageRelPaths.forEach((rel, i) => {
      lines.push(`![图片 ${i + 1}](${rel})`);
    });
    lines.push("");
  }
  return lines.join("\n");
}

/**
 * Surgically updates `pinned`, `status`, and `updated` in YAML frontmatter without
 * altering custom frontmatter fields, markdown markers, or user body text.
 */
export function patchEntryFrontmatter(
  raw: string,
  patch: FrontmatterPatch,
): string {
  const eol = raw.includes("\r\n") ? "\r\n" : "\n";
  const m = /^---\r?\n([\s\S]*?)\r?\n---(\r?\n|$)/.exec(raw);
  const updatedVal = patch.updated ?? formatMinuteTimestamp(new Date());

  if (!m) {
    const fmLines = ["---"];
    if (patch.status !== undefined) {
      fmLines.push(`status: ${JSON.stringify(patch.status)}`);
    }
    if (patch.pinned) {
      fmLines.push("pinned: true");
    }
    fmLines.push(`updated: ${JSON.stringify(updatedVal)}`, "---", "");
    return fmLines.join(eol) + raw.replace(/^\r?\n+/, "");
  }

  const origLines = m[1].split(/\r?\n/);
  const rest = raw.slice(m[0].length);
  const outLines: string[] = [];
  let wrotePinned = false;
  let wroteStatus = false;
  let wroteUpdated = false;

  for (const line of origLines) {
    const kv = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (kv) {
      const key = kv[1];
      if (key === "pinned" && patch.pinned !== undefined) {
        if (patch.pinned) {
          outLines.push("pinned: true");
        }
        wrotePinned = true;
        continue;
      }
      if (key === "status" && patch.status !== undefined) {
        outLines.push(`status: ${JSON.stringify(patch.status)}`);
        wroteStatus = true;
        continue;
      }
      if (key === "updated") {
        outLines.push(`updated: ${JSON.stringify(updatedVal)}`);
        wroteUpdated = true;
        continue;
      }
    }
    outLines.push(line);
  }

  if (patch.status !== undefined && !wroteStatus) {
    outLines.push(`status: ${JSON.stringify(patch.status)}`);
  }
  if (patch.pinned && !wrotePinned) {
    outLines.push("pinned: true");
  }
  if (!wroteUpdated) {
    outLines.push(`updated: ${JSON.stringify(updatedVal)}`);
  }

  return `---${eol}${outLines.join(eol)}${eol}---${m[2] || eol}${rest}`;
}
