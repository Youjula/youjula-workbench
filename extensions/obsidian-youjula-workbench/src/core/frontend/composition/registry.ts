// yj-patch: uiLanguage:registry
import { uiText } from "../../../shared/index.ts";
// yj-patch: registry:pruneUnusedPages
import type { LucideIcon } from "lucide-react";
import {
  MessageSquare,
  Box,
  Settings,
  FolderOpen,
} from "lucide-react";
import { LinkCard } from "../features/LinkCard";
import { ImageCard } from "../features/ImageCard";
import { NoteCard, CastCard, CitationCard } from "../features/NoteCard";
import { ChecklistCard } from "../features/ChecklistCard";
import { LiveFrameCard } from "../features/LiveFrameCard";
import { MediaCard } from "../features/MediaCard";
import { DocumentCard } from "../features/DocumentCard";
import { FrameCard } from "../features/FrameCard";
import { ReadonlyTextCard } from "../features/ReadonlyTextCard";
import { SubBoardCard } from "../features/SubBoardCard";
import {
  definitionFor,
  validateDefinitions,
} from "../application/nodeCapabilities";
// Containers are layout objects, not source/media types.
export const containerTypes = {
  frame: {
    definition: definitionFor("frame"),
    get label() { return uiText("分组框"); },
    Presenter: FrameCard,
  },
};
// yj-patch: registry:subboard
export const portalTypes = {
  subboard: {
    definition: definitionFor("subboard"),
    get label() { return uiText("子画板"); },
    Presenter: SubBoardCard,
  },
};
export const sourceTypes = {
  "readonly-text": {
    definition: definitionFor("readonly-text"),
    get label() { return uiText("只读文本"); },
    Presenter: ReadonlyTextCard,
  },
  link: {
    definition: definitionFor("link"),
    get label() { return uiText("链接"); },
    Presenter: LinkCard,
  },
  document: {
    definition: definitionFor("document"),
    get label() { return uiText("文档"); },
    Presenter: DocumentCard,
  },
  audio: {
    definition: definitionFor("audio"),
    get label() { return uiText("音频"); },
    Presenter: MediaCard,
  },
  video: {
    definition: definitionFor("video"),
    get label() { return uiText("视频"); },
    Presenter: MediaCard,
  },
  image: {
    definition: definitionFor("image"),
    get label() { return uiText("图片"); },
    Presenter: ImageCard,
  },
  note: {
    definition: definitionFor("note"),
    get label() { return uiText("便签"); },
    Presenter: NoteCard,
  },
  // yj-patch: registry:checklist
  checklist: {
    definition: definitionFor("checklist"),
    get label() { return uiText("待办清单"); },
    Presenter: ChecklistCard,
  },
  // yj-patch: registry:liveFrame
  "live-frame": {
    definition: definitionFor("live-frame"),
    get label() { return uiText("嵌入文件"); },
    Presenter: LiveFrameCard,
  },
  cast: {
    definition: definitionFor("cast"),
    get label() { return uiText("角色"); },
    Presenter: CastCard,
  },
  citation: {
    definition: definitionFor("citation"),
    get label() { return uiText("引用"); },
    Presenter: CitationCard,
  },
};
validateDefinitions(
  [
    ...Object.values(sourceTypes),
    ...Object.values(containerTypes),
    ...Object.values(portalTypes),
  ].map((t) => t.definition),
);
export type ConsoleTab = {
  id: string;
  label: string;
  Icon: LucideIcon;
};
export const consoleTabs: ConsoleTab[] = [
  { id: "chat", get label() { return uiText("对话"); }, Icon: MessageSquare },
  { id: "assets", get label() { return uiText("资产"); }, Icon: Box },
  { id: "system", get label() { return uiText("系统"); }, Icon: Settings },
  { id: "projects", get label() { return uiText("项目"); }, Icon: FolderOpen },
];
if (new Set(consoleTabs.map((t) => t.id)).size !== consoleTabs.length)
  throw Error("Duplicate console tab");
