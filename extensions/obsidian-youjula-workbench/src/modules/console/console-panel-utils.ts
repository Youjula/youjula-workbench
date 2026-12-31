import { parseLiveFrameConfig } from "../../core/domain.ts";
import type { Card, Panel, Placement, Relation } from "../../core/index.ts";
import { tr, getUiLanguage, hostViewportHeight, hostViewportWidth } from "../../shared/index.ts";
import type { AiContextCard, AiScopeMode } from "./ai-provider.ts";
import {
  resolveStickyThreadCardIds,
  type ThreadSourceCarrier,
} from "./discussion-store.ts";

export { resolveStickyThreadCardIds, type ThreadSourceCarrier };
export {
  MAX_CONTEXT_IMAGES,
  activeConfiguredModelName,
  clearHydratedImageCache,
  extractCachedPdfAttachment,
  extractDocxPlainText,
  hydrateAllContextTextCards,
  hydrateContextCardImages,
  hydrateContextDocuments,
  hydrateContextLinkSnapshots,
  hydrateContextLiveFrames,
  supportsVisionInput,
} from "./ai-context-hydration.ts";

export interface LiveCardDraftReader {
  readBody?: (card: Card) => string | undefined;
  readTitle?: (card: Card) => string | undefined;
}

/**
 * Overlay unsaved in-memory typing (`w.drafts` / `w.titleDrafts`) onto `Card[]`
 * without mutating workspace draft maps.
 */
export function overlayLiveCardDrafts(
  cards: readonly Card[],
  reader?: LiveCardDraftReader,
): Card[] {
  if (!reader) return [...cards];
  let changed = false;
  const mapped = cards.map((c) => {
    if (c.frame || c.subBoardId) return c;
    const liveTitle = reader.readTitle?.(c);
    const liveBody = reader.readBody?.(c);
    const nextTitle = liveTitle !== undefined ? liveTitle : c.title;
    const nextText = liveBody !== undefined ? liveBody : c.text;
    if (nextTitle === c.title && nextText === c.text) return c;
    changed = true;
    return { ...c, title: nextTitle, text: nextText };
  });
  return changed ? mapped : [...cards];
}

// Keep floating Console clear of left palette spine & trash pill (left: 12px + width: 60px + 12px gap).
export const LEFT_DOCK_SAFE_MARGIN = 84;

export function clampPanel(p: Panel, anchorEl?: Element | null): Panel {
  const vw = Math.max(360, hostViewportWidth(anchorEl));
  const vh = Math.max(360, hostViewportHeight(anchorEl));
  const w = Math.min(Math.max(340, p.w), vw);
  const h = Math.min(Math.max(420, p.h), vh);
  const maxX = Math.max(0, vw - w);
  const minX = p.mode === "float" ? Math.min(LEFT_DOCK_SAFE_MARGIN, maxX) : 0;
  return {
    ...p,
    w,
    h,
    x: Math.min(Math.max(minX, p.x), maxX),
    y: Math.min(Math.max(0, p.y), Math.max(0, vh - h)),
  };
}

export function cardTitle(card: Card): string {
  return card.link?.displayTitle || card.title || tr("未命名卡片", "Untitled card");
}

export function cardToContext(
  card: Card,
  topology?: {
    frameTitleById: ReadonlyMap<string, string>;
    neighborsById: ReadonlyMap<string, string[]>;
  },
): AiContextCard {
  const groupTitle = card.frameId ? topology?.frameTitleById.get(card.frameId) : undefined;
  const wiredNeighbors = topology?.neighborsById.get(card.id);
  const topoExtra = {
    ...(groupTitle ? { groupTitle } : {}),
    ...(wiredNeighbors && wiredNeighbors.length > 0 ? { wiredNeighbors } : {}),
  };
  if (card.kind === "live-frame") {
    const cfg = parseLiveFrameConfig(card.text);
    return {
      placementId: card.id,
      sourceId: card.sourceId,
      kind: card.kind,
      title: cardTitle(card),
      text: (getUiLanguage() === "en" ? `[Embedded file: ${cfg?.path || card.title}]` : `[嵌入文件: ${cfg?.path || card.title}]`),
      url: card.link?.originalUrl,
      attachmentId: card.attachmentId,
      ...topoExtra,
    };
  }
  const textParts: string[] = [];
  if (card.link?.description) textParts.push(card.link.description);
  if (card.text && card.text !== card.link?.originalUrl) textParts.push(card.text);
  return {
    placementId: card.id,
    sourceId: card.sourceId,
    kind: card.kind,
    title: cardTitle(card),
    text: textParts.join("\n").trim(),
    url: card.link?.originalUrl,
    attachmentId: card.attachmentId,
    ...topoExtra,
  };
}

function buildBoardTopology(allCards: readonly Card[], relations: readonly Relation[]) {
  const frameTitleById = new Map<string, string>();
  const titleById = new Map<string, string>();
  for (const c of allCards) {
    if (c.frame) {
      const ft = (c.title || "").trim();
      if (ft) frameTitleById.set(c.id, ft);
    } else {
      titleById.set(c.id, cardTitle(c));
    }
  }
  const neighborsById = new Map<string, string[]>();
  const pushNeighbor = (id: string, label: string) => {
    const list = neighborsById.get(id) ?? [];
    if (!list.includes(label) && list.length < 6) {
      list.push(label);
      neighborsById.set(id, list);
    }
  };
  for (const rel of relations) {
    const fromTitle = titleById.get(rel.from);
    const toTitle = titleById.get(rel.to);
    if (!fromTitle || !toTitle) continue;
    pushNeighbor(rel.from, `→ ${toTitle}`);
    pushNeighbor(rel.to, `← ${fromTitle}`);
  }
  return { frameTitleById, neighborsById };
}

/**
 * Automatic zero-switch context resolution:
 * - Selected canvas cards (expanding selected Group Frames to their members) + `@卡片名` mentions + 1-hop wired neighbors (`scopeMode: "selected"`).
 * - Otherwise all content cards on the active board (`scopeMode: "board"`).
 * Never scans other boards or unscoped Vault files.
 */
export function resolveBoardContextCards(
  allCards: Card[],
  relations: Relation[],
  selectedIds: string[],
  draftText?: string,
): {
  scopeMode: AiScopeMode;
  cards: AiContextCard[];
  primaryTitles: string[];
} {
  const topology = buildBoardTopology(allCards, relations);
  const candidates = allCards.filter((c) => !c.frame && !c.subBoardId);
  const byId = new Map(candidates.map((c) => [c.id, c]));
  const frameIds = new Set(allCards.filter((c) => c.frame).map((c) => c.id));

  const primaryIds: string[] = [];
  const primarySet = new Set<string>();
  const addPrimary = (id: string) => {
    if (!byId.has(id) || primarySet.has(id)) return;
    primarySet.add(id);
    primaryIds.push(id);
  };

  for (const id of selectedIds) {
    if (frameIds.has(id)) {
      for (const c of candidates) {
        if (c.frameId === id) addPrimary(c.id);
      }
    } else {
      addPrimary(id);
    }
  }

  const draft = (draftText ?? "").trim();
  const firstAt = draft.indexOf("@");
  if (firstAt >= 0) {
    const mentionScan =
      draft.length - firstAt <= 16000
        ? draft.slice(firstAt)
        : `${draft.slice(firstAt, firstAt + 4000)}\n${draft.slice(-4000)}`;
    const draftLower = mentionScan.toLowerCase();
    const tokenRe = /@([^\s@，。,.;；:：!！?？]+)/g;
    const tokenMatches: string[] = [];
    let tokMatch: RegExpExecArray | null;
    while ((tokMatch = tokenRe.exec(draftLower)) !== null) {
      tokenMatches.push(tokMatch[1]);
      if (tokenMatches.length >= 64) break;
    }
    const titleEntries: Array<{ id: string; title: string; lower: string }> = [];
    for (const c of candidates) {
      // Mentions use stored titles, never the localized placeholder.
      const title = (c.link?.displayTitle || c.title || "").trim();
      if (!title || title === "未命名卡片") continue;
      titleEntries.push({ id: c.id, title, lower: title.toLowerCase() });
    }
    titleEntries.sort((a, b) => b.title.length - a.title.length);
    for (const entry of titleEntries) {
      if (
        mentionScan.includes(`@${entry.title}`) ||
        draftLower.includes(`@${entry.lower}`) ||
        tokenMatches.some(
          (tok) => tok === entry.lower || (tok.length >= 2 && entry.lower.startsWith(tok)),
        )
      ) {
        addPrimary(entry.id);
      }
    }
  }

  if (primaryIds.length === 0) {
    return {
      scopeMode: "board",
      cards: candidates.map((c) => cardToContext(c, topology)),
      primaryTitles: [],
    };
  }

  const orderedIds = [...primaryIds];
  const includedSet = new Set(primaryIds);
  for (const rel of relations) {
    if (primarySet.has(rel.from) && byId.has(rel.to) && !includedSet.has(rel.to)) {
      includedSet.add(rel.to);
      orderedIds.push(rel.to);
    }
    if (primarySet.has(rel.to) && byId.has(rel.from) && !includedSet.has(rel.from)) {
      includedSet.add(rel.from);
      orderedIds.push(rel.from);
    }
  }

  const cards = orderedIds
    .map((id) => byId.get(id))
    .filter((c): c is Card => Boolean(c))
    .map((c) => cardToContext(c, topology));
  const primaryTitles = primaryIds
    .map((id) => byId.get(id))
    .filter((c): c is Card => Boolean(c))
    .map(cardTitle);

  return { scopeMode: "selected", cards, primaryTitles };
}

/** Keeps prior turn's valid cards when unselected instead of widening to the full board. */
export function resolveThreadContextCards(
  allCards: Card[],
  relations: Relation[],
  selectedIds: string[],
  draftText?: string,
  messages?: readonly ThreadSourceCarrier[],
): { scopeMode: AiScopeMode; cards: AiContextCard[]; primaryTitles: string[] } {
  const base = resolveBoardContextCards(allCards, relations, selectedIds, draftText);
  if (base.scopeMode === "selected") return base;
  const stickyIds = resolveStickyThreadCardIds(allCards, messages);
  if (stickyIds.length === 0) return base;
  const topology = buildBoardTopology(allCards, relations);
  const byId = new Map(allCards.filter((c) => !c.frame && !c.subBoardId).map((c) => [c.id, c]));
  const stickyCards = stickyIds.map((id) => byId.get(id)).filter((c): c is Card => Boolean(c));
  if (stickyCards.length === 0) return base;
  return {
    scopeMode: "selected",
    cards: stickyCards.map((c) => cardToContext(c, topology)),
    primaryTitles: stickyCards.map(cardTitle),
  };
}

export function computeNextExcerptPlacement(
  boardId: string,
  sourceId: string,
  placements: Placement[],
  anchorIds: string[],
): Placement {
  const boardItems = placements.filter((p) => p.boardId === boardId && !p.frame);
  const w = 320;
  const h = 220;
  const gap = 28;
  const anchor =
    boardItems.find((p) => anchorIds.includes(p.id)) ??
    boardItems.at(-1) ?? { x: 240, y: 160, w: 0, h: 0 };

  const overlaps = (cx: number, cy: number) =>
    boardItems.some(
      (p) =>
        !(
          cx + w + gap <= p.x ||
          cx >= p.x + p.w + gap ||
          cy + h + gap <= p.y ||
          cy >= p.y + p.h + gap
        ),
    );

  const candidates: Array<{ x: number; y: number }> = [
    { x: anchor.x + anchor.w + gap, y: anchor.y },
    { x: anchor.x, y: anchor.y + anchor.h + gap },
    { x: anchor.x - w - gap, y: anchor.y },
  ];
  const maxRight = boardItems.reduce((m, p) => Math.max(m, p.x + p.w), anchor.x);
  const minTop = boardItems.reduce((m, p) => Math.min(m, p.y), anchor.y);
  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 3; col++) {
      candidates.push({
        x: Math.round(maxRight + gap + col * (w + gap)),
        y: Math.round(minTop + row * (h + gap)),
      });
    }
  }
  const free = candidates.find((c) => !overlaps(c.x, c.y)) ?? {
    x: Math.round(maxRight + gap),
    y: Math.round(minTop),
  };

  return {
    id: globalThis.crypto.randomUUID(),
    sourceId,
    boardId,
    x: free.x,
    y: free.y,
    w,
    h,
  };
}

export function formatK(chars: number): string {
  return `${(chars / 1000).toFixed(1)}k`;
}

export const SLASH_PROMPTS = [
  {
    get title() { return tr("提炼要点", "Summarize"); },
    get desc() { return tr("汇总当前范围卡片的 3 条核心结论", "Identify three key takeaways."); },
    get question() { return tr("请把当前关注范围的画布卡片提炼成 3 条清晰可执行的要点，并标明各自来源卡片。", "Summarize these cards into three actionable points and cite each source card."); },
  },
  {
    get title() { return tr("梳理关系", "Connect ideas"); },
    get desc() { return tr("找出卡片之间的依赖、分歧与互补", "Find dependencies, conflicts and connections."); },
    get question() { return tr("请梳理当前卡片之间的逻辑依赖、分歧或可衔接点。", "Identify dependencies, points of disagreement and connections between these cards."); },
  },
  {
    get title() { return tr("拆解步骤", "Next steps"); },
    get desc() { return tr("生成下一步可落地的执行清单", "Plan what to do next."); },
    get question() { return tr("请基于当前卡片内容拆解接下来的可执行检查清单。", "Create an actionable checklist of next steps based on these cards."); },
  },
];
