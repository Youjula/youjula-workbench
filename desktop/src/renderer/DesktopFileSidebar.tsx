import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  File,
  FileCode,
  FilePlus2,
  FileText,
  Film,
  Folder,
  FolderOpen,
  FolderPlus,
  Image,
  Music,
  Pencil,
  RefreshCw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { normalizeVaultRelPath } from "../../../extensions/obsidian-youjula-workbench/src/core/domain.ts";
import { dirnamePosix } from "../../../extensions/obsidian-youjula-workbench/src/modules/vault/index.ts";
import { tr } from "../../../extensions/obsidian-youjula-workbench/src/shared/index.ts";
import type { DesktopListedFile, DesktopWorkspaceTree } from "../shared/ipc-contract.ts";
import { DESKTOP_FILE_DRAG_MIME, type DesktopWorkspaceSession } from "./desktop-vault-port.ts";

const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "avif", "bmp", "ico"]);
const VIDEO_EXTS = new Set(["mp4", "webm", "mov", "m4v", "ogv"]);
const AUDIO_EXTS = new Set(["mp3", "wav", "ogg", "m4a", "flac", "aac", "opus"]);
const CODE_EXTS = new Set(["html", "htm", "json", "csv", "tsv", "yaml", "yml"]);

interface TreeFolderNode {
  kind: "folder";
  name: string;
  path: string;
  folders: TreeFolderNode[];
  files: DesktopListedFile[];
}

function buildFolderHierarchy(tree: DesktopWorkspaceTree, query: string): TreeFolderNode {
  const root: TreeFolderNode = { kind: "folder", name: "", path: "", folders: [], files: [] };
  const folderMap = new Map<string, TreeFolderNode>([["", root]]);
  const q = query.trim().toLowerCase();

  const ensureFolder = (relFolder: string): TreeFolderNode => {
    const existing = folderMap.get(relFolder);
    if (existing) return existing;
    const parentPath = dirnamePosix(relFolder);
    const parent = ensureFolder(parentPath);
    const name = relFolder.split("/").pop() ?? relFolder;
    const node: TreeFolderNode = { kind: "folder", name, path: relFolder, folders: [], files: [] };
    parent.folders.push(node);
    folderMap.set(relFolder, node);
    return node;
  };

  if (!q) {
    for (const folderPath of tree.folders) {
      ensureFolder(folderPath);
    }
  }

  for (const file of tree.files) {
    if (q && !file.path.toLowerCase().includes(q)) continue;
    const parent = ensureFolder(dirnamePosix(file.path));
    parent.files.push(file);
  }

  const sortRec = (node: TreeFolderNode) => {
    node.folders.sort((a, b) => a.name.localeCompare(b.name, "zh-Hans-CN"));
    node.files.sort((a, b) => a.name.localeCompare(b.name, "zh-Hans-CN"));
    for (const child of node.folders) sortRec(child);
  };
  sortRec(root);
  return root;
}

function renderFileIcon(ext: string) {
  if (ext === "md" || ext === "txt") return <FileText size={14} />;
  if (IMAGE_EXTS.has(ext)) return <Image size={14} />;
  if (VIDEO_EXTS.has(ext)) return <Film size={14} />;
  if (AUDIO_EXTS.has(ext)) return <Music size={14} />;
  if (CODE_EXTS.has(ext)) return <FileCode size={14} />;
  return <File size={14} />;
}

export function DesktopFileSidebar({
  session,
  refreshSignal,
  activeFilePath,
  onOpenFile,
  onPlaceOnCanvas,
  onNotify,
  header,
  footerActions,
}: {
  session: DesktopWorkspaceSession;
  refreshSignal: number;
  activeFilePath: string | null;
  onOpenFile: (relPath: string, ext: string) => void;
  onPlaceOnCanvas: (relPath: string) => void;
  onNotify: (msg: string) => void;
  header?: ReactNode;
  footerActions?: ReactNode;
}) {
  const api = window.youjulaDesktop;
  const [tree, setTree] = useState<DesktopWorkspaceTree>({ folders: [], files: [] });
  const [query, setQuery] = useState("");
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [selectedDir, setSelectedDir] = useState<string>("");
  const [creatingKind, setCreatingKind] = useState<"note" | "folder" | null>(null);
  const [createName, setCreateName] = useState("");
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");

  const reloadInFlightRef = useRef(false);
  const reloadQueuedRef = useRef(false);
  const reloadTimerRef = useRef<number>(0);

  const reloadTree = useCallback(async () => {
    if (reloadInFlightRef.current) {
      reloadQueuedRef.current = true;
      return;
    }
    reloadInFlightRef.current = true;
    try {
      do {
        reloadQueuedRef.current = false;
        const next = await api.fsListTree(session.descriptor.sessionToken);
        setTree(next);
      } while (reloadQueuedRef.current);
    } catch {
      // Ignore transient refresh errors during workspace switch.
    } finally {
      reloadInFlightRef.current = false;
    }
  }, [api, session.descriptor.sessionToken]);

  const scheduleReloadTree = useCallback(() => {
    window.clearTimeout(reloadTimerRef.current);
    reloadTimerRef.current = window.setTimeout(() => {
      void reloadTree();
    }, 90);
  }, [reloadTree]);

  useEffect(() => () => window.clearTimeout(reloadTimerRef.current), []);

  useEffect(() => {
    void reloadTree();
  }, [reloadTree, refreshSignal]);

  useEffect(() => {
    return session.store.subscribeMutation((info) => {
      if (info.actionType === "layout.patch" || info.actionType === "view.set") {
        return;
      }
      scheduleReloadTree();
    });
  }, [scheduleReloadTree, session.store]);

  const hierarchy = useMemo(() => buildFolderHierarchy(tree, query), [tree, query]);

  const toggleFolder = (path: string) => {
    setSelectedDir(path);
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const handleStartCreate = (kind: "note" | "folder") => {
    setCreatingKind(kind);
    setCreateName("");
  };

  const handleConfirmCreate = async () => {
    const trimmed = createName.trim().replace(/[<>:"|?*\\/]/g, "");
    if (!trimmed || !creatingKind) {
      setCreatingKind(null);
      return;
    }
    const baseDir = selectedDir || "";
    try {
      if (creatingKind === "folder") {
        const rel = normalizeVaultRelPath(baseDir ? `${baseDir}/${trimmed}` : trimmed);
        await session.port.mkdir(rel);
        setSelectedDir(rel);
        setCollapsed((prev) => {
          const next = new Set(prev);
          next.delete(rel);
          return next;
        });
        onNotify(tr(`已新建文件夹 ${rel}`, `Created folder ${rel}`));
      } else {
        const fileName = /\.(md|txt)$/i.test(trimmed) ? trimmed : `${trimmed}.md`;
        const rel = normalizeVaultRelPath(baseDir ? `${baseDir}/${fileName}` : fileName);
        if (await session.port.exists(rel)) {
          onNotify(tr("同名文件已存在", "A file with that name already exists"));
          return;
        }
        const heading = fileName.replace(/\.(md|txt)$/i, "");
        await session.liveBridge.writeVaultText(rel, `# ${heading}\n\n`);
        onOpenFile(rel, "md");
        onNotify(tr(`已新建笔记 ${fileName}`, `Created note ${fileName}`));
      }
      setCreatingKind(null);
      setCreateName("");
      await reloadTree();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err));
    }
  };

  const handleStartRename = (file: DesktopListedFile) => {
    setRenamingPath(file.path);
    setRenameDraft(file.name);
  };

  const handleConfirmRename = async (oldRel: string) => {
    const cleanName = renameDraft.trim().replace(/[<>:"|?*\\/]/g, "");
    setRenamingPath(null);
    if (!cleanName) return;
    const parent = dirnamePosix(oldRel);
    const oldExt = oldRel.includes(".") ? oldRel.slice(oldRel.lastIndexOf(".")) : "";
    const finalName = cleanName.includes(".") ? cleanName : `${cleanName}${oldExt}`;
    const newRel = normalizeVaultRelPath(parent ? `${parent}/${finalName}` : finalName);
    if (!newRel || newRel === oldRel) return;
    try {
      if (await session.port.exists(newRel)) {
        onNotify(tr("目标文件名已存在", "Target filename already exists"));
        return;
      }
      const wasTracked = session.store.hasTrackedSourcePath(oldRel);
      if (session.port.rename) {
        await session.port.rename(oldRel, newRel);
      } else {
        await api.fsRename(oldRel, newRel);
        session.index.rename(oldRel, newRel);
      }
      if (wasTracked) {
        await session.store.handleExternalRename(oldRel, newRel);
      }
      session.timeline.invalidatePath(oldRel);
      session.timeline.invalidatePath(newRel);
      await reloadTree();
      onNotify(tr(`已重命名为 ${finalName}`, `Renamed to ${finalName}`));
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err));
    }
  };

  const handleTrashFile = async (file: DesktopListedFile) => {
    try {
      if (session.port.trash) {
        await session.port.trash(file.path);
      } else {
        await api.fsTrash(file.path);
        session.index.remove(file.path);
      }
      session.timeline.invalidatePath(file.path);
      await reloadTree();
      onNotify(
        tr(
          `已移入工作空间 .trash 回收站：${file.name}`,
          `Moved to workspace .trash: ${file.name}`,
        ),
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err));
    }
  };

  const renderFolder = (folder: TreeFolderNode, depth: number) => {
    const isOpen = Boolean(query.trim()) || !collapsed.has(folder.path);
    const isSelected = selectedDir === folder.path;

    return (
      <div key={folder.path || "__root"} className="yj-dt-tree-group">
        {folder.path ? (
          <div
            className={`yj-dt-tree-folder ${isSelected ? "is-selected" : ""}`}
            style={{ paddingLeft: `${8 + depth * 14}px` }}
            onClick={() => toggleFolder(folder.path)}
          >
            <span className="yj-dt-tree-chevron">
              {isOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            </span>
            <span className="yj-dt-tree-icon">
              {isOpen ? <FolderOpen size={14} /> : <Folder size={14} />}
            </span>
            <span className="yj-dt-tree-label" title={folder.path}>
              {folder.name}
            </span>
          </div>
        ) : null}

        {isOpen ? (
          <div className="yj-dt-tree-children">
            {folder.folders.map((child) => renderFolder(child, folder.path ? depth + 1 : 0))}
            {folder.files.map((file) => {
              const trackedId = session.store.getSourceIdByPath(file.path);
              const isActive = activeFilePath === file.path;
              const fileDepth = folder.path ? depth + 1 : 0;

              if (renamingPath === file.path) {
                return (
                  <div
                    key={file.path}
                    className="yj-dt-tree-inline-input"
                    style={{ paddingLeft: `${12 + fileDepth * 14}px` }}
                  >
                    <input
                      type="text"
                      value={renameDraft}
                      autoFocus
                      aria-label={tr("重命名文件", "Rename file")}
                      onChange={(e) => setRenameDraft(e.target.value)}
                      onBlur={() => void handleConfirmRename(file.path)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          void handleConfirmRename(file.path);
                        } else if (e.key === "Escape") {
                          e.preventDefault();
                          setRenamingPath(null);
                        }
                      }}
                    />
                  </div>
                );
              }

              return (
                <div
                  key={file.path}
                  className={`yj-dt-tree-file ${isActive ? "is-active" : ""}`}
                  style={{ paddingLeft: `${12 + fileDepth * 14}px` }}
                  draggable
                  data-testid={`dt-file-item-${file.name}`}
                  onDragStart={(e) => {
                    e.dataTransfer.setData(DESKTOP_FILE_DRAG_MIME, file.path);
                    e.dataTransfer.setData("text/plain", file.name);
                    e.dataTransfer.effectAllowed = "copy";
                  }}
                >
                  <button
                    type="button"
                    className="yj-dt-tree-file-main"
                    onClick={() => onOpenFile(file.path, file.ext)}
                    title={file.path}
                  >
                    <span className="yj-dt-tree-icon">{renderFileIcon(file.ext)}</span>
                    <span className="yj-dt-tree-label">{file.name}</span>
                    {trackedId ? (
                      <span className="yj-dt-tree-dot" title={tr("已关联画板卡片", "Linked to board card")} />
                    ) : null}
                  </button>

                  <div className="yj-dt-tree-actions">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onPlaceOnCanvas(file.path);
                      }}
                      title={tr("放到当前画布", "Place on active board")}
                      aria-label={tr("放到当前画布", "Place on active board")}
                    >
                      <ArrowUpRight size={13} />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleStartRename(file);
                      }}
                      title={tr("重命名", "Rename")}
                      aria-label={tr("重命名", "Rename")}
                    >
                      <Pencil size={12} />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleTrashFile(file);
                      }}
                      title={tr("移入回收站 (.trash)", "Move to .trash")}
                      aria-label={tr("移入回收站", "Move to trash")}
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        ) : null}
      </div>
    );
  };

  return (
    <aside className="yj-dt-sidebar" aria-label={tr("工作空间文件管理器", "Workspace File Explorer")}>
      {header}
      <div className="yj-dt-sidebar-head">
        <div className="yj-dt-sidebar-search">
          <Search size={13} />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={tr("筛选文件…", "Filter files…")}
            data-testid="dt-file-filter"
          />
          {query ? (
            <button
              type="button"
              onClick={() => setQuery("")}
              aria-label={tr("清空筛选", "Clear filter")}
            >
              <X size={12} />
            </button>
          ) : null}
        </div>
        <div className="yj-dt-sidebar-tools">
          <button
            type="button"
            className="yj-dt-icon-btn"
            onClick={() => handleStartCreate("note")}
            title={tr("新建 Markdown 笔记", "New Markdown note")}
            data-testid="dt-new-note-btn"
          >
            <FilePlus2 size={15} />
          </button>
          <button
            type="button"
            className="yj-dt-icon-btn"
            onClick={() => handleStartCreate("folder")}
            title={tr("新建文件夹", "New folder")}
            data-testid="dt-new-folder-btn"
          >
            <FolderPlus size={15} />
          </button>
          <button
            type="button"
            className="yj-dt-icon-btn"
            onClick={() => void reloadTree()}
            title={tr("刷新文件列表", "Refresh file tree")}
          >
            <RefreshCw size={14} />
          </button>
        </div>
      </div>

      {selectedDir ? (
        <div className="yj-dt-sidebar-target">
          <span>
            {tr("目标目录：", "Folder: ")}
            <strong>{selectedDir}</strong>
          </span>
          <button type="button" onClick={() => setSelectedDir("")}>
            {tr("切回根目录", "Root")}
          </button>
        </div>
      ) : null}

      {creatingKind ? (
        <div className="yj-dt-sidebar-create">
          <input
            type="text"
            autoFocus
            value={createName}
            onChange={(e) => setCreateName(e.target.value)}
            placeholder={
              creatingKind === "note"
                ? tr("输入笔记名，回车创建…", "Note title, press Enter…")
                : tr("输入文件夹名，回车创建…", "Folder name, press Enter…")
            }
            data-testid="dt-create-item-input"
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void handleConfirmCreate();
              } else if (e.key === "Escape") {
                e.preventDefault();
                setCreatingKind(null);
              }
            }}
          />
          <button
            type="button"
            className="yj-dt-icon-btn"
            onClick={() => setCreatingKind(null)}
            aria-label={tr("取消", "Cancel")}
          >
            <X size={13} />
          </button>
        </div>
      ) : null}

      <div className="yj-dt-tree-scroll" data-testid="dt-file-tree">
        {tree.files.length === 0 && tree.folders.length === 0 ? (
          <div className="yj-dt-tree-empty">
            {tr("当前工作空间尚无文件。点击上方按钮新建笔记，或在画布创建卡片。", "No files yet. Create a note above or add a card on the canvas.")}
          </div>
        ) : (
          renderFolder(hierarchy, 0)
        )}
      </div>

      <div className="yj-dt-sidebar-foot">
        <span className="yj-dt-sidebar-count">
          {tr(`${tree.files.length} 个文件`, `${tree.files.length} files`)}
        </span>
        {footerActions ? <div className="yj-dt-sidebar-actions">{footerActions}</div> : null}
      </div>
    </aside>
  );
}
