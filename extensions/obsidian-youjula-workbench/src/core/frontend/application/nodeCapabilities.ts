// yj-patch: uiLanguage:nodeCapabilities
import { uiText } from "../../../shared/index.ts";
// yj-patch: nodeCapabilities:copyAgentAndLiveFrame
export type NodeActionId =
  | "expand"
  | "ai"
  | "copy-agent"
  | "quote"
  | "copy-text"
  | "duplicate"
  | "connect"
  | "remove"
  | "fit"
  | "ungroup"
  | "group"
  | "open-subboard"
  | "subboard-appearance";
export type NodeDefinition = {
  kind: string;
  mode: "body" | "title" | "readonly";
  minWidth: number;
  minHeight: number;
  actions: readonly NodeActionId[];
  compatibility?: boolean;
};
// yj-patch: nodeCapabilities:inlineAiAction
const cardActions: NodeActionId[] = [
  "ai",
  "copy-agent",
  "expand",
  "copy-text",
  "duplicate",
  "connect",
  "remove",
];
export const definitions: Record<string, NodeDefinition> = {
  note: {
    kind: "note",
    mode: "body",
    minWidth: 180,
    minHeight: 100,
    actions: cardActions,
  },
  // yj-patch: nodeCapabilities:checklist
  checklist: {
    kind: "checklist",
    mode: "body",
    minWidth: 220,
    minHeight: 132,
    actions: cardActions,
  },
  "live-frame": {
    kind: "live-frame",
    mode: "readonly",
    minWidth: 300,
    minHeight: 220,
    actions: ["ai", "expand", "copy-agent", "duplicate", "connect", "remove"],
  },
  audio: {
    kind: "audio",
    mode: "readonly",
    minWidth: 180,
    minHeight: 100,
    actions: cardActions,
  },
  video: {
    kind: "video",
    mode: "readonly",
    minWidth: 180,
    minHeight: 120,
    actions: cardActions,
  },
  image: {
    kind: "image",
    mode: "readonly",
    minWidth: 180,
    minHeight: 120,
    actions: cardActions,
  },
  document: {
    kind: "document",
    mode: "readonly",
    minWidth: 220,
    minHeight: 100,
    actions: cardActions,
  },
  link: {
    kind: "link",
    mode: "readonly",
    minWidth: 240,
    minHeight: 160,
    actions: cardActions,
  },
  cast: {
    kind: "cast",
    mode: "readonly",
    minWidth: 240,
    minHeight: 220,
    actions: cardActions,
  },
  citation: {
    kind: "citation",
    mode: "readonly",
    minWidth: 180,
    minHeight: 100,
    actions: cardActions,
  },
  frame: {
    kind: "frame",
    mode: "title",
    minWidth: 240,
    minHeight: 160,
    actions: ["ai", "duplicate", "fit", "ungroup"],
  },
  // yj-patch: nodeCapabilities:subboard
  subboard: {
    kind: "subboard",
    mode: "title",
    minWidth: 180,
    minHeight: 112,
    actions: ["open-subboard", "subboard-appearance", "remove"],
  },
  "readonly-text": {
    kind: "readonly-text",
    mode: "readonly",
    minWidth: 180,
    minHeight: 100,
    actions: cardActions,
  },
};
export function definitionFor(kind: string): NodeDefinition {
  return (
    definitions[kind] ?? {
      kind,
      mode: "readonly",
      minWidth: 180,
      minHeight: 100,
      actions: cardActions,
      compatibility: true,
    }
  );
}
export type NodeActionContext = {
  writable: boolean;
  gestureWritable: boolean;
  busy: boolean;
  dirty: boolean;
  snapshot: boolean;
  selectedCount: number;
  selectedFrames: number;
  canQuote?: boolean;
  canAi?: boolean;
  canCopyAgent?: boolean;
  subBoardMissing?: boolean;
};
export type ResolvedAction = {
  id: NodeActionId;
  label: string;
  enabled: boolean;
  reason: string;
};
const labels: Record<NodeActionId, string> = {
  get expand() { return uiText("展开节点"); },
  get ai() { return uiText("让 AI 处理 (Ctrl+K)"); },
  get "copy-agent"() { return uiText("交给外部 AI"); },
  get quote() { return uiText("引用至对话"); },
  get "copy-text"() { return uiText("复制文字"); },
  get duplicate() { return uiText("创建副本(Ctrl+D)"); },
  get connect() { return uiText("从卡片右端口拖动建立连接"); },
  get remove() { return uiText("删除摆放(Backspace)"); },
  get fit() { return uiText("适应内容"); },
  get ungroup() { return uiText("解组，保留成员(Ctrl/Cmd+Shift+G)"); },
  get group() { return uiText("将所选卡片分组(Ctrl/Cmd+G)"); },
  get "open-subboard"() { return uiText("进入画板"); },
  get "subboard-appearance"() { return uiText("外观"); },
};
export function resolveNodeAction(
  id: NodeActionId,
  definition: NodeDefinition,
  c: NodeActionContext,
): ResolvedAction {
  let reason = "";
  // yj-patch: nodeCapabilities:quoteAction
  if (id === "quote") {
    if (!c.canQuote) reason = uiText("未接入");
  } else if (id === "ai") {
    if (!c.canAi) reason = uiText("未接入");
  } else if (id === "copy-agent") {
    if (!c.canCopyAgent) reason = uiText("未接入");
  } else if (id === "open-subboard") {
    if (c.subBoardMissing) reason = uiText("子画板不存在");
  } else if (id === "subboard-appearance") {
    if (!c.writable) reason = uiText("本窗口只读");
    else if (c.busy) reason = uiText("正在保存，请等待确认");
    else if (c.subBoardMissing) reason = uiText("子画板不存在");
  } else if (id === "connect") reason = labels.connect;
  else if (id === "fit" || id === "group") {
    if (!c.gestureWritable) reason = uiText("当前只读或保存尚未确认");
    else if (id === "fit" && (c.selectedCount !== 1 || c.selectedFrames !== 1))
      reason = uiText("请选择一个分组框");
    else if (id === "group" && (!c.selectedCount || c.selectedFrames > 0))
      reason = uiText("请选择普通卡片");
  } else if (["duplicate", "remove", "ungroup"].includes(id)) {
    if (!c.writable) reason = uiText("本窗口只读");
    else if (c.busy) reason = uiText("正在保存，请等待确认");
    else if (id === "remove" && c.dirty) reason = uiText("请先保存或处理未保存草稿");
    else if (id === "ungroup" && !c.selectedFrames) reason = uiText("请选择分组框");
  }
  return {
    id,
    label:
      id === "duplicate" && definition.kind === "frame"
        ? uiText("复制分组及成员(Ctrl+D)")
        : labels[id],
    enabled: !reason,
    reason,
  };
}
export function resolveNodeActions(
  definition: NodeDefinition,
  context: NodeActionContext,
) {
  return definition.actions.map((id) =>
    resolveNodeAction(id, definition, context),
  );
}
export function canEditNode(definition: NodeDefinition, c: NodeActionContext) {
  return (
    c.writable &&
    !c.snapshot &&
    !c.subBoardMissing &&
    (definition.mode === "body" || (definition.mode === "title" && !c.busy))
  );
}
export function validateDefinitions(items: NodeDefinition[]) {
  const kinds = new Set<string>();
  for (const d of items) {
    if (!d.kind || kinds.has(d.kind))
      throw Error("Duplicate or empty node kind");
    kinds.add(d.kind);
    if (
      !Number.isFinite(d.minWidth) ||
      !Number.isFinite(d.minHeight) ||
      d.minWidth < 180 ||
      d.minHeight < 100
    )
      throw Error("Invalid node size");
    if (
      !d.actions.length ||
      new Set(d.actions).size !== d.actions.length ||
      d.actions.some((a) => !labels[a])
    )
      throw Error("Invalid node actions");
  }
}
export type NodeState = {
  phase: "idle" | "dirty" | "unconfirmed" | "rejected" | "paused";
  dirty: boolean;
  readonly: boolean;
  commandId?: string;
  reason?: string;
  workspaceAttention: boolean;
};
export function nodeFeedback(state: NodeState): string {
  if (state.phase === "paused")
    return uiText("草稿保留 · 自动续存已暂停；请导出后刷新对照");
  if (state.phase === "rejected")
    return uiText("未保存 · ") + (state.reason || uiText("请处理保存状态"));
  if (state.phase === "unconfirmed")
    return (
      uiText("等待保存确认 · 未确认前不视为成功") +
      (state.dirty ? uiText(" · 仍有未保存草稿") : "")
    );
  if (state.dirty) return uiText("未保存");
  if (state.readonly) return uiText("只读");
  if (state.workspaceAttention) return uiText("工作区有待处理保存状态");
  return ""; // Clean is not proof that a particular action was acknowledged.
}
