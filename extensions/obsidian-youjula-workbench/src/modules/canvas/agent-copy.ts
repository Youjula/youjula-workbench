import { uiText } from "../../shared/index.ts";
import {
  copyWorkspaceCardsForAgent,
  type useWorkspace,
} from "../../core/index.ts";

type WorkbenchWorkspace = ReturnType<typeof useWorkspace>;

export async function copyCardsForAgent(
  w: WorkbenchWorkspace,
  placementIds: readonly string[],
  pushToast?: (message: string) => void,
  anchorEl?: Element | null,
  notesRootDir?: string,
  taskPrompt?: string,
): Promise<boolean> {
  const activeBoard = w.state.boards.find((b) => b.id === w.active);
  return copyWorkspaceCardsForAgent({
    boardTitle: activeBoard?.title ?? uiText("当前画板"),
    cards: w.cards,
    selectedIds: placementIds,
    relations: w.relations,
    resolveCardText: (card) => w.draft(card).value,
    anchorEl,
    notesRootDir,
    taskPrompt,
    onEmpty: () => pushToast?.(uiText("请选择至少一张内容卡片后再交给外部 AI")),
    onError: (err) =>
      pushToast?.(uiText("复制失败：{}", err instanceof Error ? err.message : String(err))),
  });
}
