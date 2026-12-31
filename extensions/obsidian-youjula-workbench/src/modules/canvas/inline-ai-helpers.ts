import { uiText } from "../../shared/index.ts";
import {
  basenameOfPath,
  normalizeVaultRelPath,
  resolveAgentOutputDir,
  serializeLiveFrameConfig,
  triggerAiCardShimmer,
  type Card,
  type Relation,
  type useWorkspace,
} from "../../core/index.ts";
import { hostStatVaultFile, type AiConsoleSettings } from "../../shared/index.ts";
import {
  activeConfiguredModelName,
  computeMultiCardPlacements,
  parseProposedCardDraft,
  supportsVisionInput,
  type AiContextCard,
} from "../console/index.ts";
import { copyCardsForAgent } from "./agent-copy.ts";
import { formatLocalStamp } from "./useCanvasLiveFileCreators.ts";

export type InlineAiMode =
  | "rewrite-inplace"
  | "append-checklist"
  | "spawn-note"
  | "spawn-checklist"
  | "converge-doc"
  | "dispatch-external"
  | "auto";

export interface InlineAiQuickVerb {
  id: string;
  label: string;
  prompt: string;
  mode: InlineAiMode;
}

const EMPTY_CARDS: Card[] = [];

export const REWRITE_SYSTEM_PROMPT = [
  "你是 Youjula 工作台里的卡片编辑助手。直接输出改写后的卡片正文 Markdown，不要输出 ```yj-card 或外层 ```markdown 围栏，不要加任何开场寒暄、解释或落款。",
  "忠实保留原卡关键事实、数字与结论，只按用户要求精简、润色或重排结构。",
].join("\n");

export const APPEND_CHECKLIST_SYSTEM_PROMPT =
  "你是 Youjula 工作台里的待办拆解助手。仅输出新增的不重复待办条目，每行严格以 `- [ ] 事项` 开头，不要输出代码块围栏或任何解释文字。";

export function expandInlineTargets(cards: Card[], rawIds: string[]): Card[] {
  if (rawIds.length === 0 || cards.length === 0) return EMPTY_CARDS;
  const byId = new Map(cards.map((c) => [c.id, c]));
  const seen = new Set<string>();
  const out: Card[] = [];

  const pushCard = (card: Card | undefined) => {
    if (!card || card.frame || card.subBoardId || seen.has(card.id)) return;
    seen.add(card.id);
    out.push(card);
  };

  for (const id of rawIds) {
    const item = byId.get(id);
    if (!item) continue;
    if (item.frame) {
      for (const member of cards) {
        if (!member.frame && member.frameId === item.id) pushCard(member);
      }
    } else {
      pushCard(item);
    }
  }
  return out;
}

export function buildInlineQuickVerbs(targets: Card[]): InlineAiQuickVerb[] {
  if (targets.length === 0) return [];
  if (targets.length > 1) {
    return [
      { id: "converge", label: uiText("成稿"), prompt: "", mode: "converge-doc" },
      {
        id: "summary",
        label: uiText("汇总"),
        prompt: uiText("请综合提炼这些选中卡片的核心结论与关联，输出清晰精炼的一张总结便签。"),
        mode: "spawn-note",
      },
      {
        id: "todo",
        label: uiText("待办"),
        prompt:
          uiText("请把这些选中卡片合并拆解为具体可执行的待办清单，每条严格以 `- [ ] 事项` 开头，不要多余寒暄。"),
        mode: "spawn-checklist",
      },
      { id: "ext", label: uiText("派外部"), prompt: "", mode: "dispatch-external" },
    ];
  }

  const single = targets[0];
  const editableNote = single.kind === "note" && !single.versionId;
  const editableChecklist = single.kind === "checklist" && !single.versionId;

  if (editableChecklist) {
    return [
      {
        id: "append",
        label: uiText("补项"),
        prompt: uiText("请结合这张待办清单现有条目与相邻卡片，补充 3 到 5 条不重复的可执行检查项。"),
        mode: "append-checklist",
      },
      {
        id: "summary",
        label: uiText("总结"),
        prompt: uiText("请基于这张待办清单的当前进度与未完事项，总结推进重点与潜在卡点。"),
        mode: "spawn-note",
      },
      { id: "ext", label: uiText("派外部"), prompt: "", mode: "dispatch-external" },
    ];
  }

  if (editableNote) {
    return [
      {
        id: "refine",
        label: uiText("精简"),
        prompt: uiText("请把这张便签原地精简为结构清晰、一眼可读的要点表达，保留所有关键事实与数据。"),
        mode: "rewrite-inplace",
      },
      {
        id: "todo",
        label: uiText("待办"),
        prompt:
          uiText("请根据这张卡片拆解出具体可执行的待办清单，每条严格以 `- [ ] 事项` 开头，不要多余客套。"),
        mode: "spawn-checklist",
      },
      { id: "ext", label: uiText("派外部"), prompt: "", mode: "dispatch-external" },
    ];
  }

  return [
    {
      id: "distill",
      label: uiText("提炼"),
      prompt:
        single.kind === "image"
          ? uiText("请直接读取画面中的文字、图解与视觉重点，整理成结构化要点便签。")
          : uiText("请把这张卡片提炼成简明清晰的核心要点便签。"),
      mode: "spawn-note",
    },
    {
      id: "todo",
      label: uiText("待办"),
      prompt: uiText("请根据这张卡片拆解出具体可执行的待办清单，每条严格以 `- [ ] 事项` 开头。"),
      mode: "spawn-checklist",
    },
    { id: "ext", label: uiText("派外部"), prompt: "", mode: "dispatch-external" },
  ];
}

export function normalizeChecklistLines(raw: string): string {
  const unwrapped = parseProposedCardDraft(raw)?.body ?? raw;
  const lines = unwrapped
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("---") && !line.startsWith("```"));

  const items: string[] = [];
  for (const line of lines) {
    const taskMatch = line.match(/^[-*]?\s*\[([ xX])\]\s+(.+)$/);
    if (taskMatch) {
      const checked = taskMatch[1].toLowerCase() === "x" ? "x" : " ";
      items.push(`- [${checked}] ${taskMatch[2].trim()}`);
      continue;
    }
    const bulletMatch = line.match(/^(?:[-*•]|\d+[.)])\s+(.+)$/);
    if (bulletMatch) {
      items.push(`- [ ] ${bulletMatch[1].trim()}`);
    } else if (line.length <= 120) {
      items.push(`- [ ] ${line}`);
    }
  }
  if (items.length === 0) {
    return `- [ ] ${unwrapped.trim().slice(0, 120) || uiText("待办事项")}`;
  }
  return items.join("\n");
}

export function targetDisplayTitle(card: Card): string {
  return (card.link?.displayTitle || card.title || uiText("未命名卡片")).trim();
}

export function resolveFreeformMode(
  prompt: string,
  targets: Card[],
): Exclude<InlineAiMode, "auto"> {
  const q = prompt.trim();
  if (/^(?:派外部|交给外部|发给外部)/.test(q)) return "dispatch-external";
  const single = targets.length === 1 ? targets[0] : null;
  const wantsSpawn =
    /(?:新建|另建|旁边|拆成|拆出|生成多张|拆解待办|生成待办|转成待办|建为待办)/.test(q);
  if (!wantsSpawn && single && !single.versionId) {
    if (single.kind === "checklist" && /(?:补|加|添|续)/.test(q)) {
      return "append-checklist";
    }
    if (single.kind === "note" && !/(?:待办|清单|checklist)/i.test(q)) {
      return "rewrite-inplace";
    }
  }
  if (/(?:待办|清单|checklist)/i.test(q)) return "spawn-checklist";
  return "spawn-note";
}

export function extractExternalTaskPrompt(rawPrompt?: string): string {
  if (!rawPrompt) return "";
  return rawPrompt
    .trim()
    .replace(/^(?:改派|派|交给|发给)外部(?:\s*AI)?[\s:：,，—-]*/i, "")
    .trim();
}

export async function execExternalSlotDispatch({
  w,
  targets,
  anchorEl,
  notesRootDir,
  labelOverride,
  taskPrompt,
}: {
  w: ReturnType<typeof useWorkspace>;
  targets: Card[];
  anchorEl?: Element | null;
  notesRootDir?: string;
  labelOverride?: string;
  taskPrompt?: string;
}): Promise<{ ok: true; slotPlacementId: string } | { ok: false; error: string }> {
  if (!w.active || !w.writable || w.busy || targets.length === 0) {
    return { ok: false, error: uiText("当前画布暂不可写") };
  }
  const boardId = w.active;
  const primaryTarget = targets[0];
  const ids = targets.map((c) => c.id);
  const rawBase = labelOverride?.trim() || targetDisplayTitle(primaryTarget);
  const shortBase =
    rawBase
      .replace(/[\\/:*?"<>|#]+/g, "")
      .trim()
      .replace(/\s+/g, "-")
      .slice(0, 22)
      .replace(/^-+|-+$/g, "") || uiText("外部结果");
  const dir = resolveAgentOutputDir(notesRootDir);
  const stamp = formatLocalStamp();
  let relPath = normalizeVaultRelPath(`${dir}/${shortBase}-AI回传-${stamp}.md`);
  let suffix = 2;
  while (relPath && (await hostStatVaultFile(relPath, anchorEl ?? null))) {
    relPath = normalizeVaultRelPath(`${dir}/${shortBase}-AI回传-${stamp}-${suffix}.md`);
    suffix++;
  }
  if (!relPath) return { ok: false, error: uiText("无法生成外部回传路径") };

  const slotSourceId = globalThis.crypto.randomUUID();
  const [rawPlacement] = computeMultiCardPlacements(
    boardId,
    [slotSourceId],
    w.state.placements,
    ids,
  );
  const slotPlacement = { ...rawPlacement, w: 304, h: 264 };
  const rel: Relation = {
    id: globalThis.crypto.randomUUID(),
    boardId,
    from: primaryTarget.id,
    to: slotPlacement.id,
    fromPort: "out",
    toPort: "in",
  };

  const res = await w.run(
    {
      type: "cards.create",
      boardId,
      items: [
        {
          id: slotSourceId,
          kind: "live-frame",
          title: basenameOfPath(relPath),
          text: serializeLiveFrameConfig({
            path: relPath,
            format: "md",
            placeholder: true,
          }),
          placement: slotPlacement,
        },
      ],
      relations: [rel],
    },
    undefined,
    true,
    () => {
      w.selected = [slotPlacement.id];
      w.selectedRelations = [];
    },
  );
  if (res?.status !== "committed") {
    return { ok: false, error: w.error || uiText("创建描图纸占位槽失败") };
  }

  const cleanedTask = extractExternalTaskPrompt(taskPrompt);
  await copyCardsForAgent(
    w,
    [...ids, slotPlacement.id],
    undefined,
    anchorEl ?? null,
    notesRootDir,
    cleanedTask || undefined,
  );
  triggerAiCardShimmer([slotPlacement.id], anchorEl?.closest(".youjula-workbench-root"));
  return { ok: true, slotPlacementId: slotPlacement.id };
}

const EXTRACTED_DOC_HEADER_RE = /^\[(?:PDF 文档正文:|Word 文档正文:|文档内容:)/;
const PLACEHOLDER_DOC_PREFIX_RE =
  /^\[(?:文档附件:|PDF 文档:|扫描版 PDF:|Word 文档:|文本附件:|视觉画面未传入)/;
const AUDIO_SPEECH_PROMPT_RE = /(?:口播|台词|字幕|听写|录音|语音|说了什么|逐字稿)/;

export interface InlineMediaReadiness {
  ok: boolean;
  reason?: string;
  externalLabel?: string;
}

/**
 * Verify after hydration whether the targeted cards carry real readable prose or
 * usable visual frames for the active AI model, blocking blind filename-only calls.
 */
export function assessInlineMediaReadiness(
  hydratedCards: readonly AiContextCard[],
  targetIds: readonly string[],
  promptText: string,
  settings: Pick<AiConsoleSettings, "provider"> & Partial<AiConsoleSettings>,
): InlineMediaReadiness {
  const idSet = new Set(targetIds);
  const targets = hydratedCards.filter((c) => idSet.has(c.placementId));
  if (targets.length === 0) return { ok: true };

  const vision = supportsVisionInput(settings);
  const modelName = activeConfiguredModelName(settings);
  let usableCount = 0;
  let lastBlock: InlineMediaReadiness = { ok: true };

  for (const card of targets) {
    const rawBody = (card.text ?? "").trim();
    const hasRealProse =
      rawBody.length > 0 &&
      !PLACEHOLDER_DOC_PREFIX_RE.test(rawBody) &&
      !rawBody.startsWith("[已附本地视频代表画面帧");

    if (card.kind === "audio") {
      if (hasRealProse && rawBody.length >= 24) {
        usableCount++;
      } else {
        lastBlock = {
          ok: false,
          reason: uiText("本地音频需先做语音转录才能提炼，建议一键派外部处理"),
          externalLabel: uiText("派外部转录"),
        };
      }
      continue;
    }

    if (card.kind === "video") {
      if (hasRealProse && rawBody.length >= 24 && !AUDIO_SPEECH_PROMPT_RE.test(promptText)) {
        usableCount++;
      } else if (vision && card.imageDataUrl && !AUDIO_SPEECH_PROMPT_RE.test(promptText)) {
        usableCount++;
      } else {
        lastBlock = {
          ok: false,
          reason: !vision
            ? uiText("本地视频无字幕（当前模型 {} 仅支持文本），建议派外部提取", modelName)
            : uiText("本地视频需提取音轨口播或字幕，建议一键派外部处理"),
          externalLabel: uiText("派外部提取"),
        };
      }
      continue;
    }

    if (card.kind === "image") {
      if (vision && card.imageDataUrl) {
        usableCount++;
      } else if (hasRealProse && rawBody.length >= 24) {
        usableCount++;
      } else {
        lastBlock = {
          ok: false,
          reason: !vision
            ? uiText("当前模型（{}）仅支持纯文本，无法读取图片画面", modelName)
            : uiText("未能读取该图片画面数据"),
          externalLabel: uiText("派外部看图"),
        };
      }
      continue;
    }

    if (card.kind === "document") {
      const strippedNotes = rawBody.replace(/\[视觉画面未传入[^\]]*\]/g, "").trim();
      const hasSubstantialDocText =
        EXTRACTED_DOC_HEADER_RE.test(rawBody) ||
        (hasRealProse && !PLACEHOLDER_DOC_PREFIX_RE.test(strippedNotes) && strippedNotes.length >= 24);
      if (hasSubstantialDocText) {
        usableCount++;
      } else if (vision && card.imageDataUrl) {
        usableCount++;
      } else {
        const isScannedHint = rawBody.startsWith("[扫描版 PDF:") || rawBody.includes("[视觉画面未传入");
        lastBlock = {
          ok: false,
          reason:
            isScannedHint && !vision
              ? uiText("该 PDF 为纯扫描图像，当前模型（{}）仅支持文本；请切视觉模型或派外部 OCR", modelName)
              : uiText("未能从该文档提取出可读文字层（可能为扫描件或受保护格式）"),
          externalLabel: uiText("派外部读取"),
        };
      }
      continue;
    }

    usableCount++;
  }

  return usableCount > 0 ? { ok: true } : lastBlock;
}

/**
 * Detect meta-refusal replies where the model states it only received the card's
 * title/type and lacked body content, preventing junk refusal cards on the canvas.
 */
export function isMissingSourceContentRefusal(replyText: string): boolean {
  const clean = (replyText || "").trim();
  if (!clean || clean.length > 920) return false;
  if (/(?:只收到|只有).{0,36}(?:标题和类型|文件名|卡片\s*\d+\s*的标题)/.test(clean)) {
    return true;
  }
  if (
    /(?:没有拿到|未收到|未获取到|缺少|看不到).{0,24}(?:任何)?(?:正文|原文|文档内容|PDF\s*内容|音频|视频|字幕)/.test(
      clean,
    ) &&
    /(?:提供给我|粘贴过来|展开阅读|无法提炼|暂时提炼不了|没法提炼|再问我一次)/.test(clean)
  ) {
    return true;
  }
  if (/执行「?展开阅读」?.*进入上下文/.test(clean)) {
    return true;
  }
  return false;
}
