import { uiText } from "../../shared/index.ts";
import {
  BoxSelect,
  Columns3,
  FileCode2,
  FileText,
  FolderKanban,
  Image as ImageIcon,
  Link2,
  ListTodo,
  UserRound,
  type LucideIcon,
} from "lucide-react";
import type { PaletteToolId } from "./canvas-types.ts";

export interface PaletteToolCatalogItem {
  id: PaletteToolId;
  label: string;
  fullLabel: string;
  title: string;
  sub: string;
  group: "common" | "more";
  available3A: boolean;
  hidden?: boolean;
  Icon: LucideIcon;
}

export const PALETTE_TOOL_CATALOG: readonly PaletteToolCatalogItem[] = [
  {
    id: "note",
    get label() { return uiText("便签"); },
    get fullLabel() { return uiText("便签卡片"); },
    get title() { return uiText("新建便签"); },
    get sub() { return uiText("随手记录贴纸"); },
    group: "common",
    available3A: true,
    Icon: FileText,
  },
  {
    id: "checklist",
    get label() { return uiText("待办"); },
    get fullLabel() { return uiText("待办清单"); },
    get title() { return uiText("待办清单"); },
    get sub() { return uiText("交互任务列表"); },
    group: "common",
    available3A: true,
    Icon: ListTodo,
  },
  {
    id: "live-frame",
    get label() { return uiText("嵌入文件"); },
    get fullLabel() { return uiText("嵌入文件"); },
    get title() { return uiText("挂载嵌入文件"); },
    get sub() { return uiText("原样展示库内文档 / 流程图 / 网页"); },
    group: "common",
    available3A: true,
    Icon: FileCode2,
  },
  {
    id: "link",
    get label() { return uiText("链接"); },
    get fullLabel() { return uiText("网页链接"); },
    get title() { return uiText("新建网页链接"); },
    get sub() { return uiText("摘要与图廊"); },
    group: "common",
    available3A: true,
    Icon: Link2,
  },
  {
    id: "column",
    get label() { return uiText("分栏"); },
    get fullLabel() { return uiText("分栏列"); },
    get title() { return uiText("分栏列"); },
    get sub() { return uiText("自动纵向排布"); },
    group: "common",
    available3A: true,
    Icon: Columns3,
  },
  {
    id: "subboard",
    get label() { return uiText("子画板"); },
    get fullLabel() { return uiText("子画板"); },
    get title() { return uiText("新建子画板"); },
    get sub() { return uiText("嵌套视觉画板"); },
    group: "more",
    available3A: true,
    Icon: FolderKanban,
  },
  {
    id: "media",
    get label() { return uiText("媒体"); },
    get fullLabel() { return uiText("传媒体/文件"); },
    get title() { return uiText("导入图片、音视频与文档"); },
    get sub() { return uiText("图片 · 音视频 · PDF/文档"); },
    group: "more",
    available3A: true,
    Icon: ImageIcon,
  },
  {
    id: "frame",
    get label() { return uiText("分组"); },
    get fullLabel() { return uiText("分组框"); },
    get title() { return uiText("新建分组框"); },
    get sub() { return uiText("淡紫虚线框"); },
    group: "more",
    available3A: true,
    Icon: BoxSelect,
  },
  {
    id: "cast",
    get label() { return uiText("角色"); },
    get fullLabel() { return uiText("角色卡"); },
    get title() { return uiText("新建角色卡"); },
    get sub() { return uiText("高对比档案"); },
    group: "more",
    available3A: true,
    hidden: true,
    Icon: UserRound,
  },
];

export const VISIBLE_PALETTE_TOOL_CATALOG: readonly PaletteToolCatalogItem[] =
  PALETTE_TOOL_CATALOG.filter((item) => !item.hidden);

export const PALETTE_TOOL_BY_ID = new Map<PaletteToolId, PaletteToolCatalogItem>(
  PALETTE_TOOL_CATALOG.map((item) => [item.id, item]),
);
