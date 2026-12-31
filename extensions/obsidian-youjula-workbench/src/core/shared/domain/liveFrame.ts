import { summarizeChecklist } from "./checklist.ts";
// yj-patch: liveFrame:cockpitViewConfig
import { COCKPIT_AGENT_SYNC_RULES, isCockpitFilePath } from "./cockpitMarkdown.ts";
import type { Card, Relation } from "./model.ts";

export const LIVE_FRAME_EXTENSIONS = ["md", "svg", "html", "htm", "txt"] as const;

export type LiveFrameFormat = "md" | "svg" | "html" | "txt";
export type LiveFrameView = "cockpit" | "document";

export interface LiveFrameConfig {
  schemaVersion: 1;
  path: string;
  format: LiveFrameFormat;
  placeholder?: boolean;
  view?: LiveFrameView;
}

const SUPPORTED_EXT_RE = /\.(md|svg|html|htm|txt)$/i;

export function resolveAgentOutputDir(notesRootDir?: string): string {
  const clean = normalizeVaultRelPath(notesRootDir ?? "") || "Youjula Workbench/画板";
  const slash = clean.lastIndexOf("/");
  const base = slash > 0 ? clean.slice(0, slash) : "Youjula Workbench";
  return `${base}/Agent产出`;
}

export function normalizeVaultRelPath(raw: string): string {
  const slashed = raw.trim().replaceAll("\\", "/");
  if (!slashed) return "";
  if (/^[A-Za-z]:/.test(slashed) || slashed.startsWith("//")) {
    return "";
  }
  const replaced = slashed.replace(/\/+/g, "/");
  // yj-patch: liveFrame:vaultPathIdempotentAndHidden
  const stripped = replaced.replace(/^[\s/]+|[\s/]+$/g, "");
  if (!stripped || /^[A-Za-z]:/.test(stripped)) return "";
  const segments = stripped.split("/");
  if (segments[0].startsWith(".") || segments.some((seg) => !seg || seg === "." || seg === ".." || seg.includes(":"))) {
    return "";
  }
  return segments.join("/");
}

/**
 * Extract normalized relative Vault file paths from `obsidian://open?...&file=...` URIs.
 * When `expectedVaultName` is provided, URIs declaring a different `vault` parameter are skipped.
 */
export function extractObsidianVaultRelPaths(
  rawText: string,
  expectedVaultName?: string | null,
): string[] {
  if (!rawText) return [];
  const expectedLower = expectedVaultName?.trim().toLowerCase() ?? "";
  const seen = new Set<string>();
  const out: string[] = [];

  for (const rawLine of rawText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    if (!/^obsidian:\/\/open\b/i.test(line)) continue;
    try {
      const url = new URL(line);
      const vaultParam = url.searchParams.get("vault")?.trim() ?? "";
      if (
        expectedLower &&
        vaultParam &&
        vaultParam.toLowerCase() !== expectedLower
      ) {
        continue;
      }
      const fileParam = url.searchParams.get("file") ?? "";
      const norm = normalizeVaultRelPath(fileParam);
      if (!norm) continue;
      const key = norm.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(norm);
    } catch {
      // Ignore malformed URI lines
    }
  }
  return out;
}

export function detectLiveFrameFormat(path: string): LiveFrameFormat {
  const lower = path.trim().toLowerCase();
  if (lower.endsWith(".svg")) return "svg";
  if (lower.endsWith(".html") || lower.endsWith(".htm")) return "html";
  if (lower.endsWith(".txt")) return "txt";
  return "md";
}

export function basenameOfPath(path: string): string {
  const norm = normalizeVaultRelPath(path);
  if (!norm) return path.trim() || "未命名文件";
  const idx = norm.lastIndexOf("/");
  return idx >= 0 ? norm.slice(idx + 1) : norm;
}

export function serializeLiveFrameConfig(config: {
  path: string;
  format?: LiveFrameFormat;
  placeholder?: boolean;
  view?: LiveFrameView;
}): string {
  const path = normalizeVaultRelPath(config.path);
  const format = config.format ?? detectLiveFrameFormat(path);
  const payload: LiveFrameConfig = { schemaVersion: 1, path, format };
  if (config.placeholder === true) payload.placeholder = true;
  if (format === "md") {
    if (config.view === "cockpit" || config.view === "document") payload.view = config.view;
    else if (isCockpitFilePath(path)) payload.view = "cockpit";
  }
  return JSON.stringify(payload);
}

export function parseLiveFrameConfig(text: string): LiveFrameConfig | null {
  const trimmed = (text ?? "").trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as {
        schemaVersion?: unknown; path?: unknown; format?: unknown; placeholder?: unknown; view?: unknown;
      };
      if (parsed.schemaVersion !== 1 || typeof parsed.path !== "string") return null;
      const path = normalizeVaultRelPath(parsed.path);
      if (!path) return null;
      const format =
        parsed.format === "md" || parsed.format === "svg" || parsed.format === "html" || parsed.format === "txt"
          ? parsed.format
          : detectLiveFrameFormat(path);
      const out: LiveFrameConfig = { schemaVersion: 1, path, format };
      if (parsed.placeholder === true) out.placeholder = true;
      if (format === "md" && (parsed.view === "cockpit" || parsed.view === "document")) out.view = parsed.view;
      return out;
    } catch {
      return null;
    }
  }
  if (!trimmed.includes("\n") && SUPPORTED_EXT_RE.test(trimmed)) {
    const path = normalizeVaultRelPath(trimmed);
    if (!path) return null;
    const format = detectLiveFrameFormat(path);
    const out: LiveFrameConfig = { schemaVersion: 1, path, format };
    if (format === "md" && isCockpitFilePath(path)) out.view = "cockpit";
    return out;
  }
  return null;
}

export function isCockpitLiveFrame(card: Pick<Card, "kind" | "text"> | null | undefined): boolean {
  if (!card || card.kind !== "live-frame") return false;
  const cfg = parseLiveFrameConfig(card.text);
  return cfg?.format === "md" && cfg.view === "cockpit";
}

export interface AgentContextGraph {
  targetIds: string[];
  neighborIds: string[];
  relationIds: string[];
}

export function collectAgentContextGraph(input: {
  selectedIds: readonly string[];
  allBoardCards: readonly Card[];
  relations: readonly Relation[];
}): AgentContextGraph {
  const selectedSet = new Set(input.selectedIds);
  const cardById = new Map(input.allBoardCards.map((c) => [c.id, c]));
  const targetIds: string[] = [];
  const targetSet = new Set<string>();
  for (const id of selectedSet) {
    const c = cardById.get(id);
    if (c && !c.frame && !c.subBoardId) {
      targetIds.push(id);
      targetSet.add(id);
    }
  }

  const neighborIds: string[] = [];
  const neighborSet = new Set<string>();
  const relationIds: string[] = [];
  for (const rel of input.relations) {
    const fromTarget = targetSet.has(rel.from);
    const toTarget = targetSet.has(rel.to);
    if (fromTarget && toTarget) {
      relationIds.push(rel.id);
      continue;
    }
    if (fromTarget && !toTarget) {
      const nb = cardById.get(rel.to);
      if (nb && !nb.frame && !nb.subBoardId) {
        relationIds.push(rel.id);
        if (!neighborSet.has(nb.id)) {
          neighborSet.add(nb.id);
          neighborIds.push(nb.id);
        }
      }
    } else if (toTarget && !fromTarget) {
      const nb = cardById.get(rel.from);
      if (nb && !nb.frame && !nb.subBoardId) {
        relationIds.push(rel.id);
        if (!neighborSet.has(nb.id)) {
          neighborSet.add(nb.id);
          neighborIds.push(nb.id);
        }
      }
    }
  }

  return { targetIds, neighborIds, relationIds };
}

function joinAbsPath(vaultBasePath: string | null | undefined, relPath: string): string | null {
  if (!vaultBasePath) return null;
  const cleanBase = vaultBasePath.replace(/[\\/]+$/, "");
  if (!cleanBase) return null;
  const sep = cleanBase.includes("\\") ? "\\" : "/";
  return `${cleanBase}${sep}${relPath.replaceAll("/", sep)}`;
}

function cardKindTag(kind: string): string {
  if (kind === "note") return "便签";
  if (kind === "cast") return "角色卡";
  if (kind === "citation") return "摘录";
  if (kind === "image") return "图片";
  if (kind === "audio") return "音频";
  if (kind === "video") return "视频";
  if (kind === "document") return "文档";
  return kind;
}

function formatCardSnippet(
  card: Card,
  resolveNotePath: (card: Card) => string | null,
  vaultBasePath?: string | null,
  resolveCardText?: (card: Card) => string,
  fileExists?: (relPath: string) => boolean,
  resolveAttachmentPath?: (card: Card) => string | null,
): {
  lines: string[];
  hasWritablePath: boolean;
  hasPlaceholder: boolean;
  hasLiveFrame: boolean;
  hasCockpit: boolean;
  hasManagedNoteOrChecklist: boolean;
} {
  const lines: string[] = [];
  let hasWritablePath = false;
  let hasPlaceholder = false;
  let hasLiveFrame = false;
  let hasCockpit = false;
  let hasManagedNoteOrChecklist = false;
  const isSnapshot = Boolean(card.versionId);
  const snapSuffix = isSnapshot ? " · 历史快照（只读）" : "";
  const rawText = resolveCardText ? resolveCardText(card) : card.text;

  const pushPathLines = (relPath: string) => {
    if (isSnapshot) return;
    hasWritablePath = true;
    lines.push(`  - Vault 路径: \`${relPath}\``);
    const absPath = joinAbsPath(vaultBasePath, relPath);
    if (absPath) lines.push(`  - 本机绝对路径: \`${absPath}\``);
  };

  if (card.kind === "live-frame") {
    if (!isSnapshot) hasLiveFrame = true;
    const cfg = parseLiveFrameConfig(rawText);
    const relPath = cfg?.path || resolveNotePath(card);
    const isCockpit = cfg?.format === "md" && cfg.view === "cockpit";
    if (!isSnapshot && isCockpit) hasCockpit = true;
    const isPendingPlaceholder = Boolean(
      !isSnapshot && cfg?.placeholder && relPath && (!fileExists || !fileExists(relPath)),
    );
    if (isPendingPlaceholder) hasPlaceholder = true;
    const tag = isSnapshot
      ? isCockpit ? "项目控台" : "嵌入文件"
      : isPendingPlaceholder
        ? "待生成嵌入文件"
        : isCockpit ? "项目控台" : "嵌入文件";
    lines.push(`- **${card.title}** \`[${tag} · ${(cfg?.format ?? "md").toUpperCase()}${snapSuffix}]\``);
    if (relPath) pushPathLines(relPath);
    return { lines, hasWritablePath, hasPlaceholder, hasLiveFrame, hasCockpit, hasManagedNoteOrChecklist };
  }

  const notePath = resolveNotePath(card);
  if (card.kind === "checklist") {
    if (!isSnapshot) hasManagedNoteOrChecklist = true;
    const summary = summarizeChecklist(rawText);
    lines.push(
      `- **${card.title}** \`[待办清单 ${summary.done}/${summary.total}${snapSuffix}]\``,
    );
    if (notePath) pushPathLines(notePath);
    const pendingItems = summary.items.filter((it) => !it.checked);
    const maxItems = 30;
    const slice = pendingItems.slice(0, maxItems);
    if (slice.length > 0) {
      lines.push("  - 未完成条目:");
      for (const item of slice) {
        lines.push(`    - [ ] ${item.text || "(空白项)"}`);
      }
      if (pendingItems.length > maxItems) {
        lines.push(`    - ... 另有 ${pendingItems.length - maxItems} 条未完成`);
      }
    } else if (summary.total > 0) {
      lines.push("  - 全部待办已完成");
    }
    return { lines, hasWritablePath, hasPlaceholder, hasLiveFrame, hasCockpit, hasManagedNoteOrChecklist };
  }

  if (card.kind === "link" && card.link) {
    const title = card.link.displayTitle || card.title;
    lines.push(`- **${title}** \`[网页链接${snapSuffix}]\` ${card.link.originalUrl}`);
    if (notePath) pushPathLines(notePath);
    const summaryText = (card.link.description || rawText || "").trim().slice(0, 300);
    if (summaryText) {
      lines.push(`  - 摘要: ${summaryText.replace(/\r?\n+/g, " ")}`);
    }
    return { lines, hasWritablePath, hasPlaceholder, hasLiveFrame, hasCockpit, hasManagedNoteOrChecklist };
  }

  if (card.kind === "note" && !isSnapshot) {
    hasManagedNoteOrChecklist = true;
  }
  lines.push(`- **${card.title}** \`[${cardKindTag(card.kind)}${snapSuffix}]\``);
  // yj-patch: liveFrame:attachmentAbsPath
  const attRelPath = resolveAttachmentPath?.(card) ?? null;
  if (attRelPath) {
    lines.push(`  - 附件原件路径（只读）: \`${attRelPath}\``);
    const attAbs = joinAbsPath(vaultBasePath, attRelPath);
    if (attAbs) lines.push(`  - 附件原件绝对路径（只读）: \`${attAbs}\``);
  }
  const isReadonlyMediaDoc =
    card.kind === "document" ||
    card.kind === "image" ||
    card.kind === "video" ||
    card.kind === "audio";
  if (notePath) {
    if (isReadonlyMediaDoc && !isSnapshot) {
      lines.push(`  - 伴生笔记路径（只读）: \`${notePath}\``);
    } else {
      pushPathLines(notePath);
    }
  }
  const excerpt = (rawText || "").trim().slice(0, 600);
  if (excerpt) {
    lines.push(`  - 摘要: ${excerpt.replace(/\r?\n+/g, " ")}`);
  }
  return { lines, hasWritablePath, hasPlaceholder, hasLiveFrame, hasCockpit, hasManagedNoteOrChecklist };
}

export interface BuildAgentCopyInput {
  boardTitle: string;
  selectedCards: readonly Card[];
  allBoardCards: readonly Card[];
  relations: readonly Relation[];
  resolveNotePath: (card: Card) => string | null;
  resolveAttachmentPath?: (card: Card) => string | null;
  resolveCardText?: (card: Card) => string;
  vaultBasePath?: string | null;
  fileExists?: (relPath: string) => boolean;
  agentOutputDir?: string;
  taskPrompt?: string;
}

export function buildAgentCopyPrompt(input: BuildAgentCopyInput): {
  text: string;
  summary: string;
  neighborCount: number;
} {
  const {
    boardTitle,
    selectedCards,
    allBoardCards,
    relations,
    resolveNotePath,
    resolveAttachmentPath,
    resolveCardText,
    vaultBasePath,
    fileExists,
    agentOutputDir,
    taskPrompt,
  } = input;
  const graph = collectAgentContextGraph({
    selectedIds: selectedCards.map((c) => c.id),
    allBoardCards,
    relations,
  });
  const cardById = new Map(allBoardCards.map((c) => [c.id, c]));
  const targets = graph.targetIds
    .map((id) => cardById.get(id))
    .filter((c): c is Card => Boolean(c));
  const neighbors = graph.neighborIds
    .map((id) => cardById.get(id))
    .filter((c): c is Card => Boolean(c));

  const out: string[] = [`## 工作台上下文 · ${boardTitle || "当前画板"}`];
  if (vaultBasePath) {
    out.push(`- Vault 根目录: \`${vaultBasePath}\``);
  }
  // yj-patch: liveFrame:externalTaskPrompt
  const cleanTask = taskPrompt?.trim();
  if (cleanTask) {
    out.push("", "### 本次任务要求", cleanTask);
  }

  let hasWritablePath = false;
  let hasPlaceholder = false;
  let hasLiveFrame = false;
  let hasCockpit = false;
  let hasManagedNoteOrChecklist = false;
  out.push("", "### 目标卡片");
  if (targets.length === 0) {
    out.push("- （当前未选中具体内容卡片）");
  } else {
    for (const card of targets) {
      const res = formatCardSnippet(card, resolveNotePath, vaultBasePath, resolveCardText, fileExists, resolveAttachmentPath);
      if (res.hasWritablePath) hasWritablePath = true;
      if (res.hasPlaceholder) hasPlaceholder = true;
      if (res.hasLiveFrame) hasLiveFrame = true;
      if (res.hasCockpit) hasCockpit = true;
      if (res.hasManagedNoteOrChecklist) hasManagedNoteOrChecklist = true;
      out.push(...res.lines);
    }
  }

  if (neighbors.length > 0) {
    out.push("", "### 关联上下文");
    for (const nb of neighbors) {
      const res = formatCardSnippet(nb, resolveNotePath, vaultBasePath, resolveCardText, fileExists, resolveAttachmentPath);
      if (res.hasWritablePath) hasWritablePath = true;
      if (res.hasPlaceholder) hasPlaceholder = true;
      if (res.hasLiveFrame) hasLiveFrame = true;
      if (res.hasCockpit) hasCockpit = true;
      if (res.hasManagedNoteOrChecklist) hasManagedNoteOrChecklist = true;
      out.push(...res.lines);
    }
  }

  if (hasWritablePath) {
    out.push("", "### 同步约定");
    if (hasPlaceholder) {
      out.push(
        "1. 标有「待生成嵌入文件」的目标请按对应 Vault 路径直接新建并写入；标有「嵌入文件」的目标直接覆盖原路径即可，画布会自动刷新（保留一键退回上一版）。",
      );
    } else if (hasLiveFrame) {
      out.push(
        "1. 标有「嵌入文件」的目标直接覆盖写入上述 Vault 文件路径即可，画布会自动刷新（保留一键退回上一版）。",
      );
    } else {
      out.push(
        "1. 可直接写入或更新上述 Vault 文件路径，画布会保持同步并支持回退。",
      );
    }
    if (hasLiveFrame && hasManagedNoteOrChecklist) {
      out.push(
        "2. 嵌入文件不附带插件属性头，请按原格式（Markdown / SVG / HTML / TXT）直接写入；更新「便签」或「待办清单」(.md) 时则保留顶部 YAML 属性，直接修改 `# 标题` 与 `<!-- youjula:card-end -->` 之间的正文（待办项保持 `- [ ]` / `- [x]`）。",
      );
    } else if (hasManagedNoteOrChecklist || !hasLiveFrame) {
      out.push(
        "2. 更新「便签」或「待办清单」(.md) 时，请保留顶部 YAML 属性，直接修改 `# 标题` 与 `<!-- youjula:card-end -->` 之间的正文内容（待办项保持 `- [ ]` / `- [x]`），画布卡片会自动同步并支持一键回退。",
      );
    } else {
      out.push(
        "2. 嵌入文件不附带插件属性头；请按原格式（Markdown / SVG / HTML / TXT）直接更新文件内容。",
      );
    }
    out.push("3. 除非明确要求，请保持原文件名与路径不变。");
    if (hasCockpit) {
      COCKPIT_AGENT_SYNC_RULES.forEach((rule, i) => out.push(`${i + 4}. ${rule}`));
    }
    if (agentOutputDir) {
      const idx = hasCockpit ? 4 + COCKPIT_AGENT_SYNC_RULES.length : 4;
      out.push(
        `${idx}. 若需新建其他配套产出文件（如 .md / .svg / .html），请放进默认目录 \`${agentOutputDir}\`，画布「待整理 · AI 产出」会自动发现。`,
      );
    }
  } else if (agentOutputDir) {
    out.push("", "### 同步约定");
    out.push(
      `1. 所选卡片暂无可直接覆盖的共享原件路径（如历史快照）；若需新建配套产出文件（如 .md / .svg / .html），请放进默认目录 \`${agentOutputDir}\`，画布「待整理 · AI 产出」会自动发现。`,
    );
  }

  const neighborCount = neighbors.length;
  const summary = `已打包交给外部 AI（${targets.length} 张卡片${
    neighborCount > 0 ? ` · 含 ${neighborCount} 条关联` : ""
  }）`;
  return { text: out.join("\n"), summary, neighborCount };
}
