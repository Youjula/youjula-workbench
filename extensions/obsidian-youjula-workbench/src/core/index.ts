export * from "./domain.ts";
export { isElementTarget } from "./frontend/application/viewWindow.ts";
export {
  Canvas,
  type CanvasHandle,
  type CanvasOptions,
} from "./frontend/adapters/reactflow/Canvas.tsx";
// yj-patch: core/index.ts:exportWorkspaceSelector
export {
  WorkspaceContext,
  useWorkspace,
  useWorkspaceHandle,
  useWorkspaceSelector,
  shallowEqual,
  peekCardDraft,
} from "./frontend/application/context.tsx";
export {
  clearCanvasAgentBundlePreview,
  copyWorkspaceCardsForAgent,
  previewCanvasAgentBundle,
} from "./frontend/application/agentBundlePreview.ts";
export {
  clearPendingMarkdownSplit,
  getActiveAiTake,
  getAiTakesVersion,
  getPendingMarkdownSplit,
  markAiTakeActive,
  recordAiTake,
  recordPendingMarkdownSplit,
  subscribeAiTakes,
  triggerAiCardShimmer,
  type AiTakeEntry,
  type MarkdownSplitDraftItem,
  type PendingMarkdownSplitEntry,
} from "./frontend/application/aiTakes.ts";
export { writeClipboardText } from "./frontend/application/clipboard.ts";
export { isViewportHost } from "./frontend/application/viewportHost.ts";
export {
  consoleTabs,
  type ConsoleTab,
} from "./frontend/composition/registry.ts";
export {
  LinkCard,
  type ToolsHostProps,
} from "./frontend/features/LinkCard.tsx";
export { Home, HomeProjects } from "./frontend/features/Home.tsx";
export { LinkEntry } from "./frontend/features/LinkEntry.tsx";
export {
  ChecklistPreviewBody,
  DocumentFormatIcon,
  DocumentMicroPreviewBody,
  DocumentPreviewBody,
  MediaPreviewBody,
  NoteRichPreview,
  mediaFormatLabel,
  useDocumentMicroPreview,
} from "./frontend/features/CardPreviewPrimitives.tsx";
export { trackPointer } from "./frontend/shell/pointer.ts";
export { getMediaAspect } from "./frontend/application/mediaAspect.ts";
