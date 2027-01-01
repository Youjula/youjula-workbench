// yj-patch: uiLanguage:artifactConvergence
import { tr } from "../../../shared/index.ts";
import { parseLiveFrameConfig } from "./liveFrame.ts";
import { isDefaultCardTitle, type Card, type Relation } from "./model.ts";

// yj-patch: domain:artifactConvergence
export interface SpatialConvergenceInput {
  docTitle?: string;
  boardTitle?: string;
  frames: readonly Card[];
  cards: readonly Card[];
  relations: readonly Relation[];
  hydratedBodies?: ReadonlyMap<string, string>;
}

export interface SpatialConvergenceOutput {
  markdown: string;
  cardCount: number;
  linkCount: number;
  suggestedBaseName: string;
}

const ROW_BAND_PX = 80;

type PosItem = { x: number; y: number; id: string };

function makeQuantizedReadingOrder(items: readonly PosItem[]): (a: PosItem, b: PosItem) => number {
  let baseY = Infinity;
  for (const it of items) {
    if (it.y < baseY) baseY = it.y;
  }
  if (!Number.isFinite(baseY)) baseY = 0;
  return (a, b) => {
    const rowA = Math.floor((a.y - baseY) / ROW_BAND_PX);
    const rowB = Math.floor((b.y - baseY) / ROW_BAND_PX);
    return (rowA - rowB) || (a.x - b.x) || (a.y - b.y) || a.id.localeCompare(b.id);
  };
}

function compareVerticalOrder(a: PosItem, b: PosItem): number {
  return (a.y - b.y) || (a.x - b.x) || a.id.localeCompare(b.id);
}

function sortCardsTopologically(
  groupCards: readonly Card[],
  relations: readonly Relation[],
  columnMode = false,
): Card[] {
  if (groupCards.length <= 1) return [...groupCards];
  const cmp = columnMode ? compareVerticalOrder : makeQuantizedReadingOrder(groupCards);
  const byId = new Map(groupCards.map((c) => [c.id, c]));
  const inDeg = new Map(groupCards.map((c) => [c.id, 0]));
  const adj = new Map<string, string[]>(groupCards.map((c) => [c.id, []]));

  for (const r of relations) {
    if (r.from === r.to) continue;
    if (byId.has(r.from) && byId.has(r.to)) {
      const nextList = adj.get(r.from)!;
      if (!nextList.includes(r.to)) {
        nextList.push(r.to);
        inDeg.set(r.to, (inDeg.get(r.to) ?? 0) + 1);
      }
    }
  }

  const ready = groupCards
    .filter((c) => (inDeg.get(c.id) ?? 0) === 0)
    .sort(cmp);
  const ordered: Card[] = [];

  while (ready.length > 0) {
    const cur = ready.shift()!;
    ordered.push(cur);
    for (const nxtId of adj.get(cur.id) ?? []) {
      const nextDeg = (inDeg.get(nxtId) ?? 1) - 1;
      inDeg.set(nxtId, nextDeg);
      if (nextDeg === 0) {
        ready.push(byId.get(nxtId)!);
        ready.sort(cmp);
      }
    }
  }

  if (ordered.length < groupCards.length) {
    const seen = new Set(ordered.map((c) => c.id));
    for (const c of [...groupCards].sort(cmp)) {
      if (!seen.has(c.id)) ordered.push(c);
    }
  }
  return ordered;
}

function sanitizeBaseFilename(raw: string): string {
  const clean = Array.from((raw || "").trim(), (ch) => ch.charCodeAt(0) < 32 ? "-" : ch)
    .join("")
    .replace(/[\\/:*?"<>|]+/g, "-")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
    .slice(0, 48);
  return clean || tr("工作台收束文稿", "Workbench draft");
}

function shiftInnerHeadings(md: string, minLevel: number): string {
  const trimmed = (md || "").trim();
  if (!trimmed) return "";
  const lines = trimmed.split(/\r?\n/);
  let fenceChar: "`" | "~" | null = null;
  let fenceLen = 0;
  const out: string[] = [];
  for (const line of lines) {
    const fenceMatch = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fenceMatch) {
      const seq = fenceMatch[1];
      const ch = seq[0] as "`" | "~";
      if (!fenceChar) {
        fenceChar = ch;
        fenceLen = seq.length;
      } else if (fenceChar === ch && seq.length >= fenceLen && /^ {0,3}(?:`{3,}|~{3,})\s*$/.test(line)) {
        fenceChar = null;
        fenceLen = 0;
      }
      out.push(line);
      continue;
    }
    if (fenceChar) {
      out.push(line);
      continue;
    }
    out.push(
      line.replace(/^(#{1,4})(\s+)/, (_, hashes: string, sp: string) => {
        const target = Math.min(6, hashes.length + minLevel - 1);
        return `${"#".repeat(target)}${sp}`;
      }),
    );
  }
  return out.join("\n");
}

function structuredCodeLangForName(fileName: string): string | null {
  const ext = /\.([a-z0-9]+)$/i.exec(fileName)?.[1]?.toLowerCase() ?? "";
  if (ext === "json" || ext === "jsonl") return "json";
  if (ext === "yaml" || ext === "yml") return "yaml";
  if (ext === "csv" || ext === "tsv") return "csv";
  if (ext === "log") return "text";
  return null;
}

export function compileSpatialArtifactMarkdown(
  input: SpatialConvergenceInput,
): SpatialConvergenceOutput {
  const contentCards = input.cards.filter((c) => !c.frame && !c.subBoardId);
  const frameById = new Map(
    input.frames.filter((f) => Boolean(f.frame)).map((f) => [f.id, f]),
  );

  const singleFrameTitle =
    input.frames.length === 1 ? input.frames[0].frame?.title || input.frames[0].title : "";
  const resolvedTitle =
    (input.docTitle || singleFrameTitle || input.boardTitle || tr("工作台收束文稿", "Workbench draft")).trim();

  const citations: Array<{ title: string; url: string; site?: string; desc?: string }> = [];
  const hydrated = input.hydratedBodies;

  const renderCardBlock = (card: Card, headingLevel: 2 | 3): string => {
    const hPrefix = "#".repeat(headingLevel);
    const rawTitle = (card.link?.displayTitle || card.title || "").trim();
    const hasCustomTitle =
      Boolean(card.link?.displayTitle) ||
      (!isDefaultCardTitle(rawTitle) && rawTitle.length > 0);
    const bodyText = (hydrated?.get(card.id) ?? card.text ?? "").trim();

    if (card.kind === "link") {
      const url = card.link?.originalUrl || "";
      const linkTitle = rawTitle || card.link?.title || url || tr("网页参考链接", "Web reference");
      let citeTag = "";
      if (url) {
        citations.push({
          title: linkTitle,
          url,
          site: card.link?.siteName,
          desc: card.link?.description,
        });
        citeTag = ` [^${citations.length}]`;
      }
      const lines = [
        url ? `${hPrefix} [${linkTitle}](${url})${citeTag}` : `${hPrefix} ${linkTitle}`,
      ];
      if (bodyText) {
        lines.push(shiftInnerHeadings(bodyText, headingLevel + 1));
      } else if (card.link?.description?.trim()) {
        lines.push(`> ${card.link.description.trim()}`);
      }
      return lines.join("\n\n");
    }

    if (card.kind === "checklist") {
      const titleLine = `${hPrefix} ${hasCustomTitle ? rawTitle : tr("待办清单", "Checklist")}`;
      return bodyText ? `${titleLine}\n\n${bodyText}` : titleLine;
    }

    if (card.kind === "live-frame") {
      const cfg = parseLiveFrameConfig(card.text || "");
      const label = hasCustomTitle ? rawTitle : cfg?.path || tr("嵌入文档", "Embedded document");
      const hydratedText = hydrated?.get(card.id)?.trim() || "";
      if (hydratedText) {
        return `${hPrefix} ${label}\n\n${shiftInnerHeadings(hydratedText, headingLevel + 1)}`;
      }
      return cfg?.path
        ? `${hPrefix} ${label}\n\n- ${tr("关联文件：", "Linked file: ")}\`${cfg.path}\``
        : `${hPrefix} ${label}`;
    }

    if (card.kind === "document" || card.kind === "image" || card.kind === "video" || card.kind === "audio") {
      const fileName = card.file?.name || rawTitle || tr("本地附件", "Attachment");
      const hydratedDoc = hydrated?.get(card.id)?.trim() || "";
      if (hydratedDoc) {
        const codeLang = structuredCodeLangForName(fileName);
        if (codeLang) {
          const fence = hydratedDoc.includes("```") ? "~~~~" : "```";
          return `${hPrefix} ${fileName}\n\n${fence}${codeLang}\n${hydratedDoc}\n${fence}`;
        }
        return `${hPrefix} ${fileName}\n\n${shiftInnerHeadings(hydratedDoc, headingLevel + 1)}`;
      }
      const note = bodyText ? `\n\n${bodyText}` : "";
      return `${hPrefix} ${fileName}${note}`;
    }

    // note / citation / readonly-text / cast
    const cleanBody = shiftInnerHeadings(bodyText, headingLevel + 1);
    if (!hasCustomTitle) {
      return cleanBody || `${hPrefix} ${tr("未命名便签", "Untitled note")}`;
    }
    return cleanBody ? `${hPrefix} ${rawTitle}\n\n${cleanBody}` : `${hPrefix} ${rawTitle}`;
  };

  const referencedFrameIds = new Set<string>();
  for (const c of contentCards) {
    if (c.frameId && frameById.has(c.frameId)) {
      referencedFrameIds.add(c.frameId);
    }
  }
  const frameNodes = [...referencedFrameIds].map((id) => frameById.get(id)!);
  const activeFrames = frameNodes.sort(makeQuantizedReadingOrder(frameNodes));

  const sections: string[] = [`# ${resolvedTitle}`];
  const collapseSingleFrameHeading =
    activeFrames.length === 1 &&
    contentCards.every((c) => c.frameId === activeFrames[0].id) &&
    (activeFrames[0].frame?.title || activeFrames[0].title || "").trim() === resolvedTitle;

  for (const fr of activeFrames) {
    const members = contentCards.filter((c) => c.frameId === fr.id);
    if (members.length === 0) continue;
    const ordered = sortCardsTopologically(
      members,
      input.relations,
      fr.frame?.layout === "column",
    );
    const frTitle = (fr.frame?.title || fr.title || tr("分组章节", "Section")).trim();
    if (!collapseSingleFrameHeading) {
      sections.push(`## ${frTitle}`);
    }
    const cardLevel: 2 | 3 = collapseSingleFrameHeading ? 2 : 3;
    for (const card of ordered) {
      sections.push(renderCardBlock(card, cardLevel));
    }
  }

  const looseCards = contentCards.filter(
    (c) => !c.frameId || !referencedFrameIds.has(c.frameId),
  );
  if (looseCards.length > 0) {
    if (activeFrames.length > 0) {
      sections.push(tr("## 补充条目", "## Additional items"));
    }
    const cardLevel: 2 | 3 = activeFrames.length > 0 ? 3 : 2;
    const orderedLoose = sortCardsTopologically(looseCards, input.relations);
    for (const card of orderedLoose) {
      sections.push(renderCardBlock(card, cardLevel));
    }
  }

  if (citations.length > 0) {
    const refLines = citations.map((cit, idx) => {
      const sitePart = cit.site ? ` (${cit.site})` : "";
      return `[^${idx + 1}]: [${cit.title}](${cit.url})${sitePart}`;
    });
    sections.push(`## ${tr("参考来源", "Sources")}\n\n${refLines.join("\n")}`);
  }

  return {
    markdown: `${sections.filter(Boolean).join("\n\n").trim()}\n`,
    cardCount: contentCards.length,
    linkCount: citations.length,
    suggestedBaseName: `${sanitizeBaseFilename(resolvedTitle)}-${tr("收束稿", "draft")}`,
  };
}
