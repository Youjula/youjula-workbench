import { uiText } from "../../shared/index.ts";
import {
  computeChecklistHeight,
  parseCollection,
  readCollectionFromClipboard,
  sharedLink,
  type ImportTarget,
} from "../../core/domain.ts";
import {
  parseAllProposedCardDrafts,
  splitPlainMarkdownIntoCards,
} from "../console/model.ts";
export {
  FLOAT_SHIFT_MIN_VW,
  LEFT_DOCK_SAFE_MARGIN,
  UNSORTED_LANE_WIDTH,
  UNSORTED_RAIL_WIDTH,
  computeCoexistentFloatPanel,
  filterUnmountedAiOutputFiles,
  filterUnsortedEntries,
  type AiOutputUnsortedItem,
  type TimelineUnsortedItem,
  type UnsortedFilterKind,
} from "./canvas-unsorted-filter.ts";


export interface PastedNotePayload {
  title: string;
  text: string;
}

export interface BoardPasteWorkspace {
  pasteCollection(text: string, point?: { x: number; y: number }): unknown;
  fail(error: unknown): void;
  captureImport(x?: number, y?: number, imageOnly?: boolean): ImportTarget | undefined;
  importFiles(files: File[], target?: ImportTarget): unknown;
  importLink(url: string, target?: ImportTarget): unknown;
  createCard(
    kind?: string,
    x?: number,
    y?: number,
    title?: string,
    text?: string,
  ): unknown;
  active?: string;
  selected?: string[];
  selectedRelations?: string[];
  run?(
    action: unknown,
    expected?: Record<string, number>,
    history?: boolean,
    committed?: () => void,
  ): Promise<{ status?: string } | null>;
  createBatchCards?(
    items: Array<{
      kind: "note" | "checklist";
      title: string;
      text: string;
      x: number;
      y: number;
    }>,
  ): unknown;
}

export interface DispatchBoardPasteInput {
  text: string;
  files: readonly File[];
  point: { x: number; y: number };
  workspace: BoardPasteWorkspace;
  clipboardData?: Pick<DataTransfer, "getData"> | null;
  noteOffset?: { x: number; y: number };
  allowPlainText?: boolean;
  onSplitCandidateCommitted?: (
    sourceId: string,
    expectedText: string,
    drafts: Array<{ title: string; kind: "note" | "checklist"; body: string }>,
  ) => void;
  onBatchPlacementCommitted?: (placementIds: string[]) => void;
  onPlainTextCreated?: (
    title: string,
    kind: "note" | "checklist",
    meta?: {
      pastedBodyText?: string;
      splitDrafts?: Array<{ title: string; kind: "note" | "checklist"; body: string }>;
      batchCount?: number;
    },
  ) => void;
}

export interface DispatchBoardPasteResult {
  handled: boolean;
  kind?: "collection" | "files" | "link" | "note" | "checklist" | "error";
  title?: string;
}

/**
 * Shared board paste dispatcher for canvas/workbench listeners.
 * Precedence: serialized collection > files > shared URL > plain-text note card.
 */
export function dispatchBoardPaste(
  input: DispatchBoardPasteInput,
): DispatchBoardPasteResult {
  const {
    text,
    files,
    point,
    workspace,
    clipboardData,
    noteOffset,
    allowPlainText,
    onSplitCandidateCommitted,
    onBatchPlacementCommitted,
    onPlainTextCreated,
  } = input;
  const collectionText = readCollectionFromClipboard(clipboardData, text);
  if (collectionText) {
    try {
      if (parseCollection(collectionText)) {
        void workspace.pasteCollection(collectionText, point);
        return { handled: true, kind: "collection" };
      }
    } catch (error) {
      workspace.fail(error);
      return { handled: true, kind: "error" };
    }
  }

  if (files.length > 0) {
    void workspace.importFiles(
      [...files],
      workspace.captureImport(point.x, point.y, false),
    );
    return { handled: true, kind: "files" };
  }

  const url = sharedLink(text);
  if (url) {
    void workspace.importLink(url, workspace.captureImport(point.x, point.y, false));
    return { handled: true, kind: "link" };
  }

  if (allowPlainText !== false) {
    const nx = Math.round(point.x + (noteOffset?.x ?? -150));
    const ny = Math.round(point.y + (noteOffset?.y ?? -100));
    const targetPos = workspace.captureImport(nx, ny, false);
    const baseX = targetPos?.x ?? nx;
    const baseY = targetPos?.y ?? ny;

    // 1) Explicit ```yj-card protocol blocks unpack directly into 1..N structured cards
    const proposed = parseAllProposedCardDrafts(text).filter((d) => d.isProposal);
    if (proposed.length > 0) {
      if (proposed.length > 1 && workspace.createBatchCards) {
        void workspace.createBatchCards(
          proposed.map((d, idx) => ({
            kind: d.kind,
            title: d.title,
            text: d.body,
            x: Math.round(baseX + (idx % 2) * 328),
            y: Math.round(baseY + Math.floor(idx / 2) * 242),
          })),
        );
      } else if (
        proposed.length > 1 &&
        typeof workspace.run === "function" &&
        workspace.active
      ) {
        const boardId = workspace.active;
        const items = proposed.map((d, idx) => {
          const sourceId = globalThis.crypto.randomUUID();
          return {
            id: sourceId,
            kind: d.kind,
            title: d.title,
            text: d.body,
            placement: {
              id: globalThis.crypto.randomUUID(),
              sourceId,
              boardId,
              x: Math.round(baseX + (idx % 2) * 328),
              y: Math.round(baseY + Math.floor(idx / 2) * 242),
              w: 304,
              h: d.kind === "checklist" ? computeChecklistHeight(d.body) : 210,
            },
          };
        });
        const newIds = items.map((it) => it.placement.id);
        void workspace
          .run({ type: "cards.create", boardId, items }, undefined, true, () => {
            workspace.selected = newIds;
            workspace.selectedRelations = [];
          })
          .then((res) => {
            if (res?.status === "committed") {
              onBatchPlacementCommitted?.(newIds);
            }
          });
      } else {
        proposed.forEach((d, idx) => {
          void workspace.createCard(
            d.kind,
            Math.round(baseX + (idx % 2) * 328),
            Math.round(baseY + Math.floor(idx / 2) * 242),
            d.title,
            d.body,
          );
        });
      }
      const first = proposed[0];
      onPlainTextCreated?.(first.title, first.kind, { batchCount: proposed.length });
      return { handled: true, kind: first.kind, title: first.title };
    }

    // 2) Zero-protocol plain text / Markdown: create 1 clean card immediately + expose optional 1-click split
    const parsed = parsePastedPlainText(text);
    if (parsed) {
      const normalizedLines = text
        .replace(/\r\n/g, "\n")
        .split("\n")
        .filter((line) => line.trim().length > 0);
      const isCheckboxLine = (line: string) => /^\s*[-*]\s+\[[ xX]\]\s+/.test(line);
      const checklistMatches = normalizedLines.filter(isCheckboxLine);
      const startsWithCheckbox = normalizedLines.length > 0 && isCheckboxLine(normalizedLines[0]);
      const bodyLinesCount = Math.max(
        1,
        startsWithCheckbox ? normalizedLines.length : normalizedLines.length - 1,
      );
      if (
        checklistMatches.length >= 2 &&
        checklistMatches.length >= Math.ceil(bodyLinesCount * 0.6)
      ) {
        const title = startsWithCheckbox ? uiText("待办清单") : parsed.title;
        const body = startsWithCheckbox ? text.trim() : parsed.text;
        void workspace.createCard("checklist", baseX, baseY, title, body);
        onPlainTextCreated?.(title, "checklist", { pastedBodyText: body });
        return { handled: true, kind: "checklist", title };
      }
      const splitDrafts = splitPlainMarkdownIntoCards(text);
      if (
        splitDrafts.length >= 2 &&
        typeof workspace.run === "function" &&
        workspace.active
      ) {
        const boardId = workspace.active;
        const sourceId = globalThis.crypto.randomUUID();
        const placementId = globalThis.crypto.randomUUID();
        void workspace
          .run(
            {
              type: "cards.create",
              boardId,
              items: [
                {
                  id: sourceId,
                  kind: "note",
                  title: parsed.title,
                  text: parsed.text,
                  placement: {
                    id: placementId,
                    sourceId,
                    boardId,
                    x: Math.round(baseX),
                    y: Math.round(baseY),
                    w: 320,
                    h: 220,
                  },
                },
              ],
            },
            undefined,
            true,
            () => {
              workspace.selected = [placementId];
              workspace.selectedRelations = [];
            },
          )
          .then((res) => {
            if (res?.status === "committed") {
              onSplitCandidateCommitted?.(sourceId, parsed.text, splitDrafts);
            }
          });
      } else {
        void workspace.createCard("note", baseX, baseY, parsed.title, parsed.text);
      }
      onPlainTextCreated?.(parsed.title, "note", {
        pastedBodyText: parsed.text,
        splitDrafts: splitDrafts.length >= 2 ? splitDrafts : undefined,
      });
      return { handled: true, kind: "note", title: parsed.title };
    }
  }

  return { handled: false };
}

function cleanSmartHeading(line: string): string {
  return line
    .replace(/^#+\s*/, "")
    .replace(/^[\p{Extended_Pictographic}\uFE0F\u200D\s]+/gu, "")
    .replace(/[:：]\s*$/, "")
    .trim();
}

/**
 * Parse clipboard plain text or Markdown into a clean canvas note title + body.
 * Returns `null` for blank clipboard strings.
 */
export function parsePastedPlainText(raw: string): PastedNotePayload | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const lines = trimmed.split(/\r?\n/);
  const firstIdx = lines.findIndex((line) => line.trim().length > 0);
  if (firstIdx < 0) return null;

  const firstRaw = lines[firstIdx].trim();
  const strippedTitle = firstRaw.replace(/^#+\s*/, "").trim();
  const looksLikePreamble =
    firstRaw.startsWith("【陛下】") ||
    /^我(?:没法|无法)(?:替你)?写入画布/.test(firstRaw) ||
    strippedTitle.length > 60;

  if (looksLikePreamble) {
    const lineHeading = trimmed.match(/^#{1,4}\s+(.+)$/m);
    const inlineHeading = trimmed.match(
      /(?:^|\s)#{2,3}\s+([^#\n]{2,60}?)(?=\s+#{2,3}\s|\r?\n|$)/,
    );
    const candidate = lineHeading?.[1] || inlineHeading?.[1] || "";
    const cleaned = cleanSmartHeading(candidate);
    if (cleaned) {
      return { title: cleaned.slice(0, 60), text: trimmed };
    }
  }

  const title = (strippedTitle || uiText("粘贴的便签")).slice(0, 60);
  const rest = lines.slice(firstIdx + 1).join("\n").trim();
  const looksLikeShortHeading =
    strippedTitle.length > 0 &&
    strippedTitle.length <= 60 &&
    !/[。！？.!?]\s*$/.test(strippedTitle);

  if (rest && (firstRaw.startsWith("#") || looksLikeShortHeading)) {
    return { title, text: rest };
  }
  return { title, text: trimmed };
}

const VIDEO_PLATFORM_HOST_RE =
  /(?:^|\.)(?:douyin\.com|iesdouyin\.com|bilibili\.com|b23\.tv|youtube\.com|youtu\.be|xiaohongshu\.com|xhslink\.com|kuaishou\.com|tiktok\.com)$/i;

const THIN_VIDEO_BLOCK_LABEL_RE = /^(?:提炼要点|拆解待办|继续延展|汇总结论|找分歧与互补|合并为待办)$/;
const THIN_VIDEO_BLOCK_PROMPT_RE = /(?:提炼|提取|字幕|口播|提示词|要点|待办|总结|视频内容|讲了什么)/;

export interface ThinVideoLinkMatch {
  title: string;
  url: string;
  host: string;
  bodyChars: number;
}

export function detectThinVideoLinkCard(card: {
  kind: string;
  title?: string;
  text?: string;
  link?: { originalUrl?: string; displayTitle?: string; description?: string };
}): ThinVideoLinkMatch | null {
  if (card.kind !== "link") return null;
  const url = (card.link?.originalUrl ?? "").trim();
  if (!url) return null;
  let host = "";
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
  if (!VIDEO_PLATFORM_HOST_RE.test(host)) return null;
  const desc = card.link?.description ?? "";
  const body = card.text && card.text !== url ? card.text : "";
  const stripped = `${desc}\n${body}`
    .replace(/https?:\/\/\S+/g, "")
    .replace(/#[^\s#]+/g, "")
    .replace(/[\s\p{P}\p{S}]+/gu, "");
  if (stripped.length >= 160) return null;
  return {
    title: (card.link?.displayTitle || card.title || uiText("视频链接")).trim(),
    url,
    host,
    bodyChars: stripped.length,
  };
}

export function shouldBlockThinVideoAction(promptText: string, actionLabel?: string): boolean {
  if (actionLabel && THIN_VIDEO_BLOCK_LABEL_RE.test(actionLabel.trim())) return true;
  return THIN_VIDEO_BLOCK_PROMPT_RE.test(promptText);
}

export function buildExternalExtractPrompt(matches: readonly ThinVideoLinkMatch[]): string {
  const lines = [
    "请帮我深度提取以下链接的视频内容（读取字幕、口播或关键画面帧，不要只根据标题猜测）：",
    ...matches.map((m) => `- 标题：${m.title}\n  链接：${m.url}`),
    "",
    "输出要求：",
    "1. 先给核心结论（3 行内）；",
    "2. 完整列出视频里出现的要点、清单或原话提示词；",
    "3. 缺失或画面看不清的地方请如实标注，不要编造。",
  ];
  return lines.join("\n");
}

/**
 * Convert pointer client coordinates inside a React Flow viewport into flow coordinates.
 */
export function computeFlowDropPoint(
  clientX: number,
  clientY: number,
  containerRect: { left: number; top: number },
  view: { x: number; y: number; zoom: number },
): { x: number; y: number } {
  const zoom = Math.max(0.1, Number.isFinite(view.zoom) && view.zoom > 0 ? view.zoom : 1);
  return {
    x: Math.round((clientX - containerRect.left - view.x) / zoom),
    y: Math.round((clientY - containerRect.top - view.y) / zoom),
  };
}
