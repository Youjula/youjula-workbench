import { runtimeTimers } from "../../shared/index.ts";
import {
  getBoardAncestors,
  getBoardBreadcrumbTitles,
  isSourcePlacement,
  type Board,
  type Source,
  type Version,
} from "../../core/domain.ts";
import { ensureDir } from "./state-persistence.ts";
import {
  dirnamePosix,
  formatMinuteTimestamp,
  getEntity,
  normalizeRelPath,
  relativePosixPath,
  sanitizeFilename,
  type AttachmentMeta,
  type DiskMoveRecord,
  type PersistedState,
  type VaultPort,
} from "./vault-types.ts";

export const CARD_END_MARKER = "<!-- youjula:card-end -->";

const MANAGED_FRONTMATTER_KEYS = new Set([
  "title",
  "type",
  "board",
  "status",
  "source",
  "site",
  "author",
  "created",
  "updated",
  "youjula_id",
  "youjula_kind",
  "youjula_revision",
  "youjula_version_id",
  "youjula_title",
  "youjula_url",
  "youjula_site",
  "youjula_author",
]);

export interface ParsedExistingNote {
  created?: string;
  status?: string;
  customFrontmatterLines: string[];
  userBody: string;
}

export function parseExistingMarkdown(raw: string): ParsedExistingNote {
  let body = raw;
  let created: string | undefined;
  let status: string | undefined;
  const customFrontmatterLines: string[] = [];

  const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(raw);
  if (fmMatch) {
    body = raw.slice(fmMatch[0].length);
    const lines = fmMatch[1].split(/\r?\n/);
    let keepBlock = false;
    for (const line of lines) {
      const topKey = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
      if (topKey) {
        const key = topKey[1];
        const rawVal = topKey[2].trim().replace(/^["']|["']$/g, "");
        if (key === "created" && /^\d{4}-\d{2}-\d{2}/.test(rawVal)) {
          created = rawVal.slice(0, 16);
        } else if (key === "status" && rawVal) {
          status = rawVal;
        }
        keepBlock = !MANAGED_FRONTMATTER_KEYS.has(key);
      }
      if (keepBlock) {
        customFrontmatterLines.push(line);
      }
    }
  }

  let userBody = "";
  const markerIdx = body.lastIndexOf(CARD_END_MARKER);
  if (markerIdx >= 0) {
    userBody = body.slice(markerIdx + CARD_END_MARKER.length).replace(/^\r?\n+/, "");
  }

  return { created, status, customFrontmatterLines, userBody };
}

export function renderSourceMarkdown(
  source: Source,
  version: Version,
  attachments: Record<string, AttachmentMeta>,
  noteDir: string,
  attachmentsDir: string,
  boardTitle: string | undefined,
  existing?: ParsedExistingNote,
): string {
  const title = (version.link?.displayTitle || version.title || "未命名资料").trim();
  const now = formatMinuteTimestamp();
  const created = existing?.created ?? now;
  const status =
    existing?.status ??
    (source.kind === "link"
      ? "仅供参考"
      : source.kind === "citation"
        ? "已摘录"
        : "待审核");

  const frontmatter: string[] = [
    "---",
    `title: ${JSON.stringify(title)}`,
    `type: ${JSON.stringify(source.kind)}`,
  ];
  if (boardTitle) {
    frontmatter.push(`board: ${JSON.stringify(boardTitle)}`);
  }
  frontmatter.push(`status: ${JSON.stringify(status)}`);
  if (version.link) {
    frontmatter.push(`source: ${JSON.stringify(version.link.originalUrl)}`);
    frontmatter.push(`site: ${JSON.stringify(version.link.siteName)}`);
    if (version.link.author) {
      frontmatter.push(`author: ${JSON.stringify(version.link.author)}`);
    }
  }
  frontmatter.push(`created: ${JSON.stringify(created)}`);
  frontmatter.push(`updated: ${JSON.stringify(now)}`);
  frontmatter.push(
    `youjula_id: ${JSON.stringify(source.id)}`,
    `youjula_kind: ${JSON.stringify(source.kind)}`,
    `youjula_revision: ${source.revision}`,
    `youjula_version_id: ${JSON.stringify(version.id)}`,
  );
  if (existing?.customFrontmatterLines.length) {
    frontmatter.push(...existing.customFrontmatterLines);
  }
  frontmatter.push("---", "");

  const headingTitle = title.replace(/[\r\n]+/g, " ").trim() || source.kind;
  const lines: string[] = [...frontmatter, `# ${headingTitle}`, ""];

  if (version.link) {
    const meta = [version.link.siteName, version.link.author].filter(Boolean).join(" · ");
    if (meta) lines.push(meta, "");
    if (version.link.description) lines.push(version.link.description, "");
    const coverIds = [
      ...new Set<string>([
        ...(version.link.manualCoverId ? [version.link.manualCoverId] : []),
        ...(version.link.coverId ? [version.link.coverId] : []),
        ...(version.link.imageIds ?? []),
      ]),
    ];
    coverIds.forEach((id, idx) => {
      const att = attachments[id];
      if (att) {
        const label = idx === 0 ? "封面" : `图片 ${idx + 1}`;
        const relImg = relativePosixPath(noteDir, `${attachmentsDir}/${att.id}.${att.ext}`);
        lines.push(`![${label}](${relImg})`);
      }
    });
    if (coverIds.length) lines.push("");
    lines.push(`[查看原文](<${version.link.originalUrl}>)`, "");
  } else if (version.citation?.kind === "ai-excerpt") {
    const quoted = version.citation.text
      .split(/\r?\n/)
      .map((line) => (line ? `> ${line}` : ">"))
      .join("\n");
    lines.push(quoted, "");
    if (version.text && version.text !== version.citation.text) {
      lines.push(version.text, "");
    }
  } else {
    if (version.attachmentId && attachments[version.attachmentId]) {
      const att = attachments[version.attachmentId];
      const relImg = relativePosixPath(noteDir, `${attachmentsDir}/${att.id}.${att.ext}`);
      lines.push(`![附件](${relImg})`, "");
    }
    if (version.text) lines.push(version.text, "");
  }

  lines.push(CARD_END_MARKER);
  if (existing?.userBody) {
    lines.push("", existing.userBody.replace(/\s+$/, ""));
  }
  lines.push("");

  return lines.join("\n");
}

function boardFolderSegment(data: PersistedState, boardId: string): string | null {
  const board = getEntity<Board>(data, "boards", boardId);
  if (!board) return null;
  const depth = Math.max(0, getBoardAncestors(data.snapshot.boards, boardId).length - 1);
  const maxLen = depth <= 0 ? 60 : 40;
  const baseName = sanitizeFilename(board.title, "未命名画板", maxLen);
  const baseLower = baseName.toLowerCase();
  const parentKey = board.parentBoardId ?? null;
  const collides = data.snapshot.boards.some(
    (other) =>
      other.id !== boardId &&
      (other.parentBoardId ?? null) === parentKey &&
      sanitizeFilename(other.title, "未命名画板", maxLen).toLowerCase() === baseLower,
  );
  if (!collides) return baseName;
  const shortId = /^[0-9a-f]{8}-/i.test(boardId)
    ? boardId.slice(0, 8)
    : sanitizeFilename(boardId, "board").slice(0, 16);
  return `${baseName} (${shortId})`;
}

export function boardRelativeDir(data: PersistedState, boardId: string): string | null {
  const ancestors = getBoardAncestors(data.snapshot.boards, boardId);
  if (!ancestors.length) return null;
  const segs = ancestors
    .map((b) => boardFolderSegment(data, b.id))
    .filter((s): s is string => Boolean(s));
  return segs.length ? segs.join("/") : null;
}

export function trashNotesRootDir(notesRootDir: string): string {
  const norm = normalizeRelPath(notesRootDir);
  const parent = dirnamePosix(norm);
  return parent ? `${parent}/回收站` : `${norm || "Youjula Workbench"}/回收站`;
}

export function isSourceInTrash(data: PersistedState, sourceId: string): boolean {
  if (data.sourceCustomDirs?.[sourceId] !== undefined) return false;
  const hasActive = data.snapshot.placements.some(
    (p) => isSourcePlacement(p) && p.sourceId === sourceId,
  );
  if (hasActive) return false;
  return (data.trashedPlacements ?? []).some(
    (item) => isSourcePlacement(item.placement) && item.placement.sourceId === sourceId,
  );
}

export function targetNoteDir(
  data: PersistedState,
  notesRootDir: string,
  sourceId: string,
): string {
  const customDir = data.sourceCustomDirs?.[sourceId];
  if (customDir !== undefined) return normalizeRelPath(customDir);
  if (isSourceInTrash(data, sourceId)) {
    const trashedEntry = (data.trashedPlacements ?? []).find(
      (item) => isSourcePlacement(item.placement) && item.placement.sourceId === sourceId,
    );
    const boardId = data.sourceBoardIds?.[sourceId] || trashedEntry?.boardId || "";
    const folder =
      (boardId ? boardRelativeDir(data, boardId) : null) ??
      sanitizeFilename(trashedEntry?.boardTitle || "", "未命名画板");
    return `${trashNotesRootDir(notesRootDir)}/${folder}`;
  }
  let boardId = data.sourceBoardIds?.[sourceId];
  if (!boardId) {
    boardId = data.snapshot.placements.find(
      (p) => !p.frame && !p.subBoardId && p.sourceId === sourceId,
    )?.boardId;
    if (boardId) {
      data.sourceBoardIds ??= {};
      data.sourceBoardIds[sourceId] = boardId;
    }
  }
  const folder = boardId ? boardRelativeDir(data, boardId) : null;
  return folder ? `${notesRootDir}/${folder}` : notesRootDir;
}

export interface MarkdownSyncContext {
  port: VaultPort;
  data: PersistedState;
  notesRootDir: string;
  attachmentsDir: string;
  internalRenames: Set<string>;
  ensureDir?: (dir: string) => Promise<void>;
  sourcePathToId?: Map<string, string>;
  onInvalidatePath?: (path: string) => void;
  onDiskMove?: (move: DiskMoveRecord) => void;
  onInternalWrite?: (path: string, content: string) => void;
}

export function extractEditableSourceFromMarkdown(
  raw: string,
  kind: string,
): { title?: string; text: string } {
  let body = raw.replace(/\r\n/g, "\n");
  const fmMatch = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(body);
  const hasManagedFm = Boolean(
    fmMatch && /^(?:youjula_id|source_id):/m.test(fmMatch[1]),
  );
  if (fmMatch) {
    body = body.slice(fmMatch[0].length);
  }
  const markerIdx = body.lastIndexOf(CARD_END_MARKER);
  const hasEndMarker = markerIdx >= 0;
  if (hasEndMarker) {
    body = body.slice(0, markerIdx);
  }
  body = body.replace(/^\n+/, "");
  let title: string | undefined;
  const headingMatch = /^#\s+([^\n]+)(?:\n|$)/.exec(body);
  if (headingMatch && (kind === "checklist" || hasManagedFm || hasEndMarker)) {
    const candidate = headingMatch[1].trim();
    if (candidate) title = candidate;
    body = body.slice(headingMatch[0].length).replace(/^\n+/, "");
  }
  const text = body.replace(/\n+$/, "");
  return { ...(title ? { title } : {}), text };
}

export async function syncSourceMarkdown(
  ctx: MarkdownSyncContext,
  sourceId: string,
): Promise<void> {
  const {
    port,
    data,
    notesRootDir,
    attachmentsDir,
    internalRenames,
    sourcePathToId,
  } = ctx;
  const source = getEntity<Source>(data, "sources", sourceId);
  const previousPath = data.sourceNotePaths[sourceId];
  if (!source) {
    if (previousPath && (await port.exists(previousPath))) {
      await port.remove(previousPath);
    }
    delete data.sourceNotePaths[sourceId];
    if (previousPath && sourcePathToId) {
      const prevKey = normalizeRelPath(previousPath).toLowerCase();
      if (sourcePathToId.get(prevKey) === sourceId) {
        sourcePathToId.delete(prevKey);
      }
    }
    delete data.sourceBoardIds?.[sourceId];
    delete data.sourceCustomDirs?.[sourceId];
    if (previousPath) {
      ctx.onInvalidatePath?.(previousPath);
    }
    return;
  }
  const version = getEntity<Version>(data, "versions", source.versionId);
  if (!version) return;
  if (source.kind === "live-frame") {
    return;
  }

  const noteDir = targetNoteDir(data, notesRootDir, sourceId);
  await (ctx.ensureDir ? ctx.ensureDir(noteDir) : ensureDir(port, noteDir));
  const dirPrefix = noteDir ? `${noteDir}/` : "";
  const boardId = data.sourceBoardIds?.[sourceId];
  const boardTitle = boardId
    ? getBoardBreadcrumbTitles(data.snapshot.boards, boardId).join(" / ") || undefined
    : undefined;

  const title = sanitizeFilename(
    version.link?.displayTitle || version.title || source.kind,
    source.kind,
  );
  const idTag = /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(source.id)
    ? source.id.slice(0, 8)
    : sanitizeFilename(source.id, "src").slice(0, 20);

  const basePath = `${dirPrefix}${title}.md`;
  const baseLower = basePath.toLowerCase();
  const indexedOwner = sourcePathToId?.get(baseLower);
  const ownedByOther = sourcePathToId
    ? indexedOwner !== undefined && indexedOwner !== sourceId
    : Object.entries(data.sourceNotePaths).some(
        ([otherId, otherPath]) =>
          otherId !== sourceId &&
          normalizeRelPath(otherPath).toLowerCase() === baseLower,
      );
  const isSameAsPrev = previousPath
    ? normalizeRelPath(previousPath).toLowerCase() === baseLower
    : false;
  const untrackedExists = !isSameAsPrev && (await port.exists(basePath));
  const desiredPath =
    ownedByOther || untrackedExists
      ? `${dirPrefix}${title} (${idTag}).md`
      : basePath;

  const prevExists = Boolean(previousPath && (await port.exists(previousPath)));
  let previousRaw: string | undefined;
  let desiredRaw: string | undefined;
  let existingNote: ParsedExistingNote | undefined;
  if (prevExists && previousPath) {
    previousRaw = await port.readText(previousPath);
    existingNote = parseExistingMarkdown(previousRaw);
    if (previousPath === desiredPath) {
      desiredRaw = previousRaw;
    }
  } else if (await port.exists(desiredPath)) {
    desiredRaw = await port.readText(desiredPath);
    existingNote = parseExistingMarkdown(desiredRaw);
  }

  const markdown = renderSourceMarkdown(
    source,
    version,
    data.attachments,
    noteDir,
    attachmentsDir,
    boardTitle,
    existingNote,
  );

  if (prevExists && previousPath && previousPath !== desiredPath) {
    if (port.rename) {
      const renameKey = `${normalizeRelPath(previousPath)}\0${normalizeRelPath(desiredPath)}`;
      internalRenames.add(renameKey);
      runtimeTimers.setTimeout(() => internalRenames.delete(renameKey), 5000);
      await port.rename(previousPath, desiredPath);
      ctx.onDiskMove?.({ from: previousPath, to: desiredPath, prevRaw: previousRaw });
      if (previousRaw !== markdown) {
        ctx.onInternalWrite?.(desiredPath, markdown);
        await port.writeText(desiredPath, markdown);
      }
    } else {
      ctx.onInternalWrite?.(desiredPath, markdown);
      await port.writeText(desiredPath, markdown);
      await port.remove(previousPath);
      ctx.onDiskMove?.({ from: previousPath, to: desiredPath, prevRaw: previousRaw });
    }
  } else if (desiredRaw !== markdown) {
    ctx.onInternalWrite?.(desiredPath, markdown);
    await port.writeText(desiredPath, markdown);
    ctx.onDiskMove?.({ from: "", to: desiredPath, prevRaw: desiredRaw });
  }

  if (sourcePathToId) {
    if (previousPath && previousPath !== desiredPath) {
      const prevKey = normalizeRelPath(previousPath).toLowerCase();
      if (sourcePathToId.get(prevKey) === source.id) {
        sourcePathToId.delete(prevKey);
      }
    }
    sourcePathToId.set(normalizeRelPath(desiredPath).toLowerCase(), source.id);
  }
  data.sourceNotePaths[source.id] = desiredPath;
  if (previousPath && previousPath !== desiredPath) {
    ctx.onInvalidatePath?.(previousPath);
    ctx.onInvalidatePath?.(desiredPath);
  }
}
