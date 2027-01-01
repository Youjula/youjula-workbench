// yj-patch: application/agentBundlePreview.ts:bundlePreview
import {
  emitHostAgentCopyFeedback,
  hostAgentOutputDir,
  hostPortalRoot,
  hostGetAttachmentPath,
  hostGetSourceNotePath,
  hostStatVaultFile,
  hostVaultBasePath,
} from "../../../shared/index.ts";
import {
  buildAgentCopyPrompt,
  collectAgentContextGraph,
  parseLiveFrameConfig,
  resolveAgentOutputDir,
} from "../../shared/domain/liveFrame";
import type { Card, Relation } from "../../shared/domain/model";
import { writeClipboardText } from "./clipboard";

const PREVIEW_CLASS = "yj-agent-bundle-preview";

function resolveRoot(anchorEl?: Element | null): ParentNode | null {
  if (typeof document === "undefined") return null;
  return anchorEl?.closest(".youjula-workbench-root") ?? hostPortalRoot(anchorEl);
}

/** Remove all active agent-bundle purple preview highlights inside the current workbench root. */
export function clearCanvasAgentBundlePreview(anchorEl?: Element | null): void {
  const root = resolveRoot(anchorEl);
  if (!root) return;
  root.querySelectorAll(`.${PREVIEW_CLASS}`).forEach((el) => {
    el.classList.remove(PREVIEW_CLASS);
  });
}

/**
 * Highlight target cards and their 1-hop relation neighbors on the canvas in purple
 * while hovering over "交给外部 AI", without triggering React node re-renders.
 */
export function previewCanvasAgentBundle(
  selectedIds: readonly string[],
  allBoardCards: readonly Card[],
  relations: readonly Relation[],
  anchorEl?: Element | null,
): void {
  clearCanvasAgentBundlePreview(anchorEl);
  const root = resolveRoot(anchorEl);
  if (!root || selectedIds.length === 0) return;

  const graph = collectAgentContextGraph({
    selectedIds,
    allBoardCards,
    relations,
  });
  const highlightIds = new Set([...graph.targetIds, ...graph.neighborIds]);
  if (highlightIds.size === 0) return;

  root.querySelectorAll<HTMLElement>(".react-flow__node[data-id]").forEach((node) => {
    const id = node.getAttribute("data-id");
    if (id && highlightIds.has(id)) {
      node.classList.add(PREVIEW_CLASS);
    }
  });
}

/**
 * Package selected cards + 1-hop relation neighbors (checking placeholder live-frame paths
 * across both targets and neighbors), copy to clipboard, and emit pane-scoped feedback.
 */
export async function copyWorkspaceCardsForAgent(input: {
  boardTitle: string;
  cards: readonly Card[];
  selectedIds: readonly string[];
  relations: readonly Relation[];
  resolveCardText: (card: Card) => string;
  anchorEl?: Element | null;
  notesRootDir?: string;
  taskPrompt?: string;
  onEmpty?: () => void;
  onCopied?: (summary: string) => void;
  onError?: (err: unknown) => void;
}): Promise<boolean> {
  const {
    boardTitle,
    cards,
    selectedIds,
    relations,
    resolveCardText,
    anchorEl,
    notesRootDir,
    taskPrompt,
    onEmpty,
    onCopied,
    onError,
  } = input;
  const idSet = new Set(selectedIds);
  const selectedCards = cards.filter(
    (c) => idSet.has(c.id) && !c.frame && !c.subBoardId,
  );
  if (selectedCards.length === 0) {
    onEmpty?.();
    return false;
  }

  const graph = collectAgentContextGraph({
    selectedIds: selectedCards.map((c) => c.id),
    allBoardCards: cards,
    relations,
  });
  const cardById = new Map(cards.map((c) => [c.id, c]));
  const placeholderPaths = new Set<string>();
  for (const id of [...graph.targetIds, ...graph.neighborIds]) {
    const card = cardById.get(id);
    if (!card || card.kind !== "live-frame") continue;
    const cfg = parseLiveFrameConfig(resolveCardText(card));
    if (cfg?.placeholder && cfg.path) placeholderPaths.add(cfg.path);
  }
  const existingMap = new Map<string, boolean>();
  if (placeholderPaths.size > 0) {
    await Promise.all(
      [...placeholderPaths].map(async (relPath) => {
        const st = await hostStatVaultFile(relPath, anchorEl).catch(() => null);
        existingMap.set(relPath, Boolean(st));
      }),
    );
  }

  const resolvedOutputDir =
    notesRootDir
      ? resolveAgentOutputDir(notesRootDir)
      : (hostAgentOutputDir(anchorEl) ?? resolveAgentOutputDir());
  const { text, summary } = buildAgentCopyPrompt({
    boardTitle,
    selectedCards,
    allBoardCards: cards,
    relations,
    resolveNotePath: (card) => hostGetSourceNotePath(card.sourceId, anchorEl),
    resolveAttachmentPath: (card) =>
      card.attachmentId ? hostGetAttachmentPath(card.attachmentId, anchorEl) : null,
    resolveCardText,
    vaultBasePath: hostVaultBasePath(anchorEl),
    fileExists: (relPath) => existingMap.get(relPath) ?? true,
    agentOutputDir: resolvedOutputDir,
    taskPrompt,
  });

  try {
    await writeClipboardText(text);
    onCopied?.(summary);
    emitHostAgentCopyFeedback({ summary, text }, anchorEl);
    return true;
  } catch (err) {
    onError?.(err);
    return false;
  }
}
