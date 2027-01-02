import { useEffect, useRef, useState } from "react";
import { Archive, ChevronDown, FolderOpen, FolderPlus, Home, LayoutGrid } from "lucide-react";
import { tr } from "../../../extensions/obsidian-youjula-workbench/src/shared/index.ts";
import type { WorkspaceDescriptor } from "../shared/ipc-contract.ts";

/** Workspace switcher shown at the top of the left sidebar (moved out of the old top bar). */
export function DesktopWorkspaceSwitcher({
  descriptor,
  recentWorkspaces,
  onReveal,
  onOpenBackup,
  onPickWorkspace,
  onOpenRecent,
  onCloseToWelcome,
}: {
  descriptor: WorkspaceDescriptor;
  recentWorkspaces: WorkspaceDescriptor[];
  onReveal: () => void;
  onOpenBackup: () => void;
  onPickWorkspace: (mode: "create" | "open") => void;
  onOpenRecent: (absPath: string) => void;
  onCloseToWelcome: () => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (rootRef.current && e.target instanceof Node && !rootRef.current.contains(e.target)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open]);

  const run = (fn: () => void) => () => {
    setOpen(false);
    fn();
  };
  const others = recentWorkspaces
    .filter((w) => w.path !== descriptor.path && !w.missing)
    .slice(0, 6);

  return (
    <div className="yj-dt-ws-dropdown" ref={rootRef}>
      <button
        type="button"
        className="yj-dt-ws-trigger"
        onClick={() => setOpen((v) => !v)}
        title={descriptor.path}
        aria-expanded={open}
        data-testid="dt-workspace-switcher"
      >
        <span className="yj-dt-ws-name">{descriptor.name}</span>
        <span className="yj-dt-ws-tag">{descriptor.kind === "obsidian" ? "Vault" : "Local"}</span>
        <ChevronDown size={14} />
      </button>

      {open ? (
        <div className="yj-dt-ws-menu" role="menu">
          <div className="yj-dt-ws-menu-current">
            <strong>{descriptor.name}</strong>
            <span>{descriptor.path}</span>
          </div>
          <button type="button" role="menuitem" onClick={run(onReveal)}>
            <FolderOpen size={14} />
            <span>{tr("在资源管理器中显示", "Reveal in Explorer")}</span>
          </button>
          <button type="button" role="menuitem" onClick={run(onOpenBackup)}>
            <Archive size={14} />
            <span>{tr("工作空间冷备与恢复…", "Backup & restore…")}</span>
          </button>
          <button type="button" role="menuitem" onClick={run(() => onPickWorkspace("create"))}>
            <FolderPlus size={14} />
            <span>{tr("新建本地工作空间…", "New local workspace…")}</span>
          </button>
          <button type="button" role="menuitem" onClick={run(() => onPickWorkspace("open"))}>
            <FolderOpen size={14} />
            <span>{tr("打开其他文件夹 / Obsidian 库…", "Open folder or Vault…")}</span>
          </button>

          {others.length > 0 ? (
            <div className="yj-dt-ws-menu-recent">
              <span className="yj-dt-ws-menu-label">{tr("快速切换最近空间", "Switch workspace")}</span>
              {others.map((w) => (
                <button
                  key={w.path}
                  type="button"
                  role="menuitem"
                  onClick={run(() => onOpenRecent(w.path))}
                  title={w.path}
                >
                  <LayoutGrid size={14} />
                  <span>{w.name}</span>
                </button>
              ))}
            </div>
          ) : null}

          <div className="yj-dt-ws-menu-sep" />
          <button type="button" role="menuitem" onClick={run(onCloseToWelcome)}>
            <Home size={14} />
            <span>{tr("返回工作空间首页", "Workspace home")}</span>
          </button>
        </div>
      ) : null}
    </div>
  );
}
