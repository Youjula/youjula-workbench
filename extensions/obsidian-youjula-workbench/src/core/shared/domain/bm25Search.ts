// yj-patch: uiLanguage:bm25Search
import { tr } from "../../../shared/index.ts";
import { summarizeChecklist } from "./checklist.ts";
import { parseLiveFrameConfig } from "./liveFrame.ts";
import { isDefaultCardTitle, type Placement, type Snapshot, type Version } from "./model.ts";

// yj-patch: domain:bm25Search
const CJK_STOP_CHARS = new Set([
  ..."的了是在有和与及或把被让给到从向对为以于而但并就都也还又很更最不没无非吗呢吧啊哦嗯这那之个张条份次种些什么怎么如何为什么可以能够需要觉得",
]);
const EN_STOP_WORDS = new Set([
  "the", "and", "for", "with", "from", "that", "this", "into", "when",
  "how", "why", "are", "was", "were", "has", "have", "had", "not", "but",
]);

export type WorkspaceSearchFilter = "all" | "board" | "orphan" | "note" | "link" | "media";

export interface WorkspaceSearchAttachment {
  id: string;
  name: string;
  size: number;
  mime?: string;
}

export interface WorkspacePlacementRef {
  placementId: string;
  boardId: string;
  boardTitle: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface WorkspaceSearchDoc {
  id: string;
  sourceId: string | null;
  attachmentId: string | null;
  kind: string;
  title: string;
  metaLabel: string;
  fullText: string;
  lowerHaystack: string;
  activePlacement: WorkspacePlacementRef | null;
  otherPlacements: WorkspacePlacementRef[];
  isOrphan: boolean;
}

export interface WorkspaceSearchHit {
  doc: WorkspaceSearchDoc;
  score: number;
  snippet: string;
  isRelatedResurface?: boolean;
}

export interface WorkspaceSearchIndex {
  activeBoardId: string;
  activeBoardContextQuery: string;
  orphanCount: number;
  docs: WorkspaceSearchDoc[];
  avgDocLen: number;
  docLens: Float64Array;
  idf: Map<string, number>;
  postings: Map<string, Array<[number, number]>>;
}

function stemEnglishToken(word: string): string {
  if (word.length <= 3) return word;
  return word
    .replace(/(ing|tion|sion|ment|ness|able|ible)$/, "")
    .replace(/(ies)$/, "y")
    .replace(/(es|ed|s)$/, "");
}

export function stripSearchPlainText(raw: string): string {
  return (raw || "")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1 $2")
    .replace(/^\s*(?:#{1,6}\s+|[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|>\s+)/gm, "")
    .replace(/\*\*|__|`|\*/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function tokenizeCjkBm25(text: string): string[] {
  const s = (text || "").toLowerCase();
  if (!s) return [];
  const tokens: string[] = [];
  const enRuns = s.match(/[a-z0-9_.-]{2,}/g);
  if (enRuns) {
    for (const raw of enRuns) {
      if (raw.includes(".") || raw.includes("-") || raw.includes("_")) tokens.push(raw);
      for (const part of raw.split(/[._-]+/)) {
        if (part.length >= 2 && !EN_STOP_WORDS.has(part)) tokens.push(stemEnglishToken(part));
      }
    }
  }
  const cjkRuns = s.match(/[\u4e00-\u9fff]+/g);
  if (cjkRuns) {
    for (const run of cjkRuns) {
      for (let i = 0; i < run.length; i++) {
        if (!CJK_STOP_CHARS.has(run[i])) tokens.push(run[i]);
      }
      for (let i = 0; i < run.length - 1; i++) {
        const a = run[i];
        const b = run[i + 1];
        if (CJK_STOP_CHARS.has(a) && CJK_STOP_CHARS.has(b)) continue;
        tokens.push(a + b);
      }
    }
  }
  return tokens;
}

export function matchesFullTextQuery(haystack: string, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const lower = (haystack || "").toLowerCase();
  if (lower.includes(q)) return true;
  const parts = q.split(/\s+/).filter(Boolean);
  return parts.length > 1 && parts.every((p) => lower.includes(p));
}

export function extractMatchSnippet(fullText: string, query: string, maxLen = 78): string {
  const clean = (fullText || "").replace(/\s+/g, " ").trim();
  if (!clean || clean.length <= maxLen) return clean;
  const q = query.trim().toLowerCase();
  const lower = clean.toLowerCase();
  let hitIdx = q ? lower.indexOf(q) : -1;
  if (hitIdx < 0 && q) {
    const qToks = tokenizeCjkBm25(q).sort((a, b) => b.length - a.length);
    for (const tok of qToks) {
      const idx = lower.indexOf(tok);
      if (idx >= 0) { hitIdx = idx; break; }
    }
  }
  if (hitIdx <= 18) return `${clean.slice(0, maxLen)}…`;
  const start = Math.max(0, hitIdx - 20);
  const end = Math.min(clean.length, start + maxLen);
  return `${start > 0 ? "…" : ""}${clean.slice(start, end)}${end < clean.length ? "…" : ""}`;
}

function deriveDocStrings(kind: string, v: Version | undefined) {
  const rawTitle = v?.link?.displayTitle || v?.title || "";
  const bodyPlain = stripSearchPlainText(v?.text || "");
  let extraPlain = "";
  let metaLabel = tr("便签", "Note");

  if (kind === "link") {
    const urlStr = v?.link?.originalUrl || "";
    const fallback = v?.link?.siteName || tr("链接", "Link");
    try {
      metaLabel = (urlStr && new URL(urlStr).hostname) || fallback;
    } catch {
      metaLabel = fallback;
    }
    extraPlain = [v?.link?.title, v?.link?.description, v?.link?.siteName, urlStr].filter(Boolean).join(" ");
  } else if (kind === "checklist") {
    const summary = summarizeChecklist(v?.text || "");
    metaLabel = summary.total > 0 ? `${tr("清单", "Tasks")} ${summary.done}/${summary.total}` : tr("待办清单", "Checklist");
    extraPlain = summary.items.map((it) => stripSearchPlainText(it.text)).join(" ");
  } else if (kind === "live-frame") {
    const cfg = parseLiveFrameConfig(v?.text || "");
    metaLabel = cfg?.view === "cockpit" ? tr("项目态势", "Project dashboard") : tr("嵌入文档", "Embedded document");
    extraPlain = cfg?.path ?? "";
  } else if (kind === "citation") {
    metaLabel = tr("AI 摘录", "AI excerpt");
    extraPlain = v?.citation?.kind === "ai-excerpt" ? stripSearchPlainText(v.citation.text || "") : "";
  } else if (kind === "image" || kind === "video" || kind === "audio" || kind === "document") {
    metaLabel = kind === "image" ? tr("图片", "Image") : kind === "video" ? tr("视频", "Video") : kind === "audio" ? tr("音频", "Audio") : tr("文档", "Document");
    extraPlain = v?.file?.name ?? "";
  }

  let title = rawTitle;
  if (!v?.link?.displayTitle && isDefaultCardTitle(rawTitle)) {
    const cand = extraPlain || bodyPlain;
    title = cand ? (cand.length > 32 ? `${cand.slice(0, 32)}…` : cand) : rawTitle || metaLabel;
  }
  return { title: title || metaLabel, metaLabel, bodyPlain, extraPlain };
}

function matchesFilter(doc: WorkspaceSearchDoc, filter: WorkspaceSearchFilter): boolean {
  if (filter === "all") return true;
  if (filter === "board") return doc.activePlacement !== null;
  if (filter === "orphan") return doc.isOrphan;
  if (filter === "link") return doc.kind === "link";
  if (filter === "media") return ["image", "video", "audio", "document", "attachment"].includes(doc.kind);
  return ["note", "checklist", "live-frame", "citation", "readonly-text", "cast"].includes(doc.kind);
}

export function buildWorkspaceSearchIndex(
  snapshot: Snapshot,
  activeBoardId: string,
  attachments: readonly WorkspaceSearchAttachment[] = [],
  excludedSourceIds?: ReadonlySet<string>,
): WorkspaceSearchIndex {
  const versionById = new Map(snapshot.versions.map((v) => [v.id, v]));
  const boardTitleById = new Map(snapshot.boards.map((b) => [b.id, b.title || tr("未命名画板", "Untitled board")]));
  const placementsBySource = new Map<string, Placement[]>();
  const linkedAttachmentIds = new Set<string>();

  const recordVersionAttachments = (v: typeof snapshot.versions[number] | undefined) => {
    if (!v) return;
    if (v.attachmentId) linkedAttachmentIds.add(v.attachmentId);
    if (v.link?.coverId) linkedAttachmentIds.add(v.link.coverId);
    if (v.link?.manualCoverId) linkedAttachmentIds.add(v.link.manualCoverId);
    for (const imgId of v.link?.imageIds ?? []) {
      if (imgId) linkedAttachmentIds.add(imgId);
    }
  };

  for (const b of snapshot.boards) {
    if (b.coverAttachmentId) linkedAttachmentIds.add(b.coverAttachmentId);
  }

  for (const p of snapshot.placements) {
    if (p.versionId) recordVersionAttachments(versionById.get(p.versionId));
    if (p.frame || !p.sourceId) continue;
    const arr = placementsBySource.get(p.sourceId);
    if (arr) arr.push(p);
    else placementsBySource.set(p.sourceId, [p]);
  }

  const docs: WorkspaceSearchDoc[] = [];
  const docTermMaps: Array<Map<string, number>> = [];
  const rawDocLens: number[] = [];
  const df = new Map<string, number>();
  let totalLen = 0;
  let orphanCount = 0;
  const activeContextChunks: string[] = [];

  const activeBoardTitle = boardTitleById.get(activeBoardId) ?? "";
  if (activeBoardTitle && !/^(新建|未命名|示例|Example · )/.test(activeBoardTitle)) {
    activeContextChunks.push(activeBoardTitle);
  }

  const addIndexedDoc = (doc: WorkspaceSearchDoc, titleText: string, extraText: string, bodyText: string) => {
    const tf = new Map<string, number>();
    const addField = (txt: string, weight: number): number => {
      const toks = tokenizeCjkBm25(txt);
      for (const tok of toks) {
        const bonus = tok.length === 2 && /[\u4e00-\u9fff]{2}/.test(tok) ? 1.35 : 1.0;
        tf.set(tok, (tf.get(tok) ?? 0) + weight * bonus);
      }
      return toks.length * weight;
    };
    const dLen = addField(titleText, 3.2) + addField(extraText, 2.0) + addField(doc.metaLabel, 1.1) + addField(bodyText, 1.0);
    for (const term of tf.keys()) df.set(term, (df.get(term) ?? 0) + 1);
    docs.push(doc);
    docTermMaps.push(tf);
    rawDocLens.push(dLen);
    totalLen += dLen;
  };

  for (const s of snapshot.sources) {
    const v = versionById.get(s.versionId);
    recordVersionAttachments(v);
    const pls = placementsBySource.get(s.id) ?? [];
    if (pls.length === 0 && excludedSourceIds?.has(s.id)) {
      continue;
    }

    const { title, metaLabel, bodyPlain, extraPlain } = deriveDocStrings(s.kind, v);
    let activePlacement: WorkspacePlacementRef | null = null;
    const otherPlacements: WorkspacePlacementRef[] = [];

    for (const p of pls) {
      const ref: WorkspacePlacementRef = {
        placementId: p.id,
        boardId: p.boardId,
        boardTitle: boardTitleById.get(p.boardId) ?? tr("其他画板", "Other boards"),
        x: p.x,
        y: p.y,
        w: p.w,
        h: p.h,
      };
      if (p.boardId === activeBoardId && !activePlacement) {
        activePlacement = ref;
      } else if (p.boardId !== activeBoardId && !otherPlacements.some((o) => o.boardId === p.boardId)) {
        otherPlacements.push(ref);
      }
    }

    const isOrphan = pls.length === 0;
    if (isOrphan) orphanCount++;
    if (activePlacement && activeContextChunks.length < 10) {
      activeContextChunks.push(`${title} ${bodyPlain.slice(0, 60)}`);
    }
    const fullText = [bodyPlain, extraPlain].filter(Boolean).join(" · ");
    const lowerHaystack = `${title}\n${metaLabel}\n${extraPlain}\n${bodyPlain}`.toLowerCase();
    addIndexedDoc(
      {
        id: `src:${s.id}`,
        sourceId: s.id,
        attachmentId: v?.attachmentId ?? null,
        kind: s.kind,
        title,
        metaLabel,
        fullText,
        lowerHaystack,
        activePlacement,
        otherPlacements,
        isOrphan,
      },
      title,
      extraPlain,
      bodyPlain,
    );
  }

  for (const att of attachments) {
    if (linkedAttachmentIds.has(att.id)) continue;
    orphanCount++;
    addIndexedDoc(
      {
        id: `att:${att.id}`,
        sourceId: null,
        attachmentId: att.id,
        kind: "attachment",
        title: att.name,
        metaLabel: tr("未上板附件", "Unplaced attachment"),
        fullText: att.name,
        lowerHaystack: att.name.toLowerCase(),
        activePlacement: null,
        otherPlacements: [],
        isOrphan: true,
      },
      att.name,
      att.mime ?? "",
      "",
    );
  }

  const N = Math.max(1, docs.length);
  const avgDocLen = totalLen > 0 ? totalLen / N : 1;
  const docLens = Float64Array.from(rawDocLens);
  const idf = new Map<string, number>();
  const postings = new Map<string, Array<[number, number]>>();
  for (const [term, freq] of df.entries()) {
    idf.set(term, Math.log(1 + (N - freq + 0.5) / (freq + 0.5)));
  }
  for (let i = 0; i < docTermMaps.length; i++) {
    for (const [term, wtf] of docTermMaps[i].entries()) {
      const list = postings.get(term);
      if (list) list.push([i, wtf]);
      else postings.set(term, [[i, wtf]]);
    }
  }
  return { activeBoardId, activeBoardContextQuery: activeContextChunks.join(" "), orphanCount, docs, avgDocLen, docLens, idf, postings };
}

function scoreBm25Raw(index: WorkspaceSearchIndex, query: string): Float64Array {
  const scores = new Float64Array(index.docs.length);
  const qToks = tokenizeCjkBm25(query);
  if (qToks.length === 0) return scores;
  const qCounts = new Map<string, number>();
  for (const t of qToks) qCounts.set(t, (qCounts.get(t) ?? 0) + 1);

  const k1 = 1.2;
  const b = 0.75;
  for (const [term, qf] of qCounts.entries()) {
    const list = index.postings.get(term);
    if (!list) continue;
    const termIdf = index.idf.get(term) ?? 0;
    if (termIdf <= 0) continue;
    const qMult = 1 + 0.15 * Math.min(qf - 1, 3);
    for (let j = 0; j < list.length; j++) {
      const [docIdx, tfVal] = list[j];
      const dl = index.docLens[docIdx] || 1;
      const norm = (tfVal * (k1 + 1)) / (tfVal + k1 * (1 - b + b * (dl / index.avgDocLen)));
      scores[docIdx] += termIdf * norm * qMult;
    }
  }
  return scores;
}

export function computeBoardRelatedOldCards(index: WorkspaceSearchIndex, limit = 3): WorkspaceSearchHit[] {
  const ctxQuery = index.activeBoardContextQuery.trim();
  if (!ctxQuery || index.docs.length < 2) return [];
  const scores = scoreBm25Raw(index, ctxQuery);
  const candidates: WorkspaceSearchHit[] = [];
  for (let i = 0; i < index.docs.length; i++) {
    const doc = index.docs[i];
    if (doc.activePlacement !== null || scores[i] < 11.5) continue;
    candidates.push({
      doc,
      score: scores[i],
      snippet: extractMatchSnippet(doc.fullText || doc.title, "", 72),
      isRelatedResurface: true,
    });
  }
  candidates.sort((a, b) => b.score - a.score);
  return candidates.slice(0, limit);
}

export function queryWorkspaceSearch(
  index: WorkspaceSearchIndex,
  query: string,
  filter: WorkspaceSearchFilter = "all",
  limit = 30,
): WorkspaceSearchHit[] {
  const trimmed = query.trim();
  if (!trimmed) {
    const related = filter === "all" ? computeBoardRelatedOldCards(index, 3) : [];
    const relatedIds = new Set(related.map((h) => h.doc.id));
    const rest: WorkspaceSearchHit[] = [];
    for (const doc of index.docs) {
      if (relatedIds.has(doc.id) || !matchesFilter(doc, filter)) continue;
      rest.push({
        doc,
        score: doc.activePlacement ? 2 : doc.isOrphan ? 1.5 : 1,
        snippet: extractMatchSnippet(doc.fullText, "", 76),
      });
    }
    rest.sort((a, b) => b.score - a.score);
    return [...related, ...rest].slice(0, limit);
  }

  const lowerQ = trimmed.toLowerCase();
  const bm25Scores = scoreBm25Raw(index, trimmed);
  const hits: WorkspaceSearchHit[] = [];
  for (let i = 0; i < index.docs.length; i++) {
    const doc = index.docs[i];
    if (!matchesFilter(doc, filter)) continue;
    let s = bm25Scores[i];
    if (doc.title.toLowerCase().includes(lowerQ)) s += 12.0;
    else if (doc.lowerHaystack.includes(lowerQ)) s += 6.5;
    if (s <= 0) continue;
    if (doc.activePlacement) s *= 1.1;
    hits.push({ doc, score: s, snippet: extractMatchSnippet(doc.fullText || doc.metaLabel, trimmed, 78) });
  }
  hits.sort((a, b) => b.score - a.score);
  return hits.slice(0, limit);
}
