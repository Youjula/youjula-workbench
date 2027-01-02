import {
  Clock,
  FolderOpen,
  FolderPlus,
  HardDrive,
  Languages,
  Moon,
  Sun,
  Trash2,
} from "lucide-react";
import { tr } from "../../../extensions/obsidian-youjula-workbench/src/shared/index.ts";
import type { WorkspaceDescriptor } from "../shared/ipc-contract.ts";

export function DesktopWelcome({
  appVersion,
  isDark,
  recentWorkspaces,
  busy,
  errorMsg,
  onCreateWorkspace,
  onOpenWorkspace,
  onSelectRecent,
  onRemoveRecent,
  onToggleTheme,
  onToggleLanguage,
}: {
  appVersion: string;
  isDark: boolean;
  recentWorkspaces: WorkspaceDescriptor[];
  busy: boolean;
  errorMsg: string;
  onCreateWorkspace: () => void;
  onOpenWorkspace: () => void;
  onSelectRecent: (absPath: string) => void;
  onRemoveRecent: (absPath: string) => void;
  onToggleTheme: () => void;
  onToggleLanguage: () => void;
}) {
  return (
    <div className="yj-dt-welcome-stage">
      <div className="yj-dt-welcome-card">
        <div className="yj-dt-welcome-top">
          <div className="yj-dt-brand-row">
            <img src="./icon.svg" width={36} height={36} alt="" />
            <div>
              <div className="yj-dt-welcome-title-row">
                <h1>Youjula Workbench</h1>
                <span className="yj-dt-version-pill">Desktop v{appVersion}</span>
              </div>
              <p className="yj-dt-welcome-sub">
                {tr(
                  "本地优先的无限画布与知识创作工作台 · 纯 Markdown 与本地附件存储，无需账号，离线可用",
                  "Local-first infinite canvas & workspace · Plain Markdown and local attachments, offline-ready",
                )}
              </p>
            </div>
          </div>
          <div className="yj-dt-welcome-quick">
            <button
              type="button"
              className="yj-dt-icon-btn"
              onClick={onToggleLanguage}
              title={tr("Switch to English", "切换至简体中文")}
            >
              <Languages size={16} />
              <span>{tr("EN", "中文")}</span>
            </button>
            <button
              type="button"
              className="yj-dt-icon-btn"
              onClick={onToggleTheme}
              title={isDark ? tr("切换浅色", "Light theme") : tr("切换深色", "Dark theme")}
            >
              {isDark ? <Sun size={16} /> : <Moon size={16} />}
            </button>
          </div>
        </div>

        <div className="yj-dt-welcome-actions">
          <button
            type="button"
            className="yj-dt-action-card yj-dt-action-primary"
            disabled={busy}
            onClick={onCreateWorkspace}
            data-testid="dt-create-workspace"
          >
            <div className="yj-dt-action-icon">
              <FolderPlus size={20} />
            </div>
            <div className="yj-dt-action-copy">
              <strong>{tr("新建或选择本地工作空间", "Create or choose a workspace")}</strong>
              <span>
                {tr(
                  "选择一个空文件夹作为独立工作空间，笔记与图片直接保存在本地磁盘。",
                  "Pick a local folder. Notes, boards and attachments stay as plain files on your disk.",
                )}
              </span>
            </div>
          </button>

          <button
            type="button"
            className="yj-dt-action-card"
            disabled={busy}
            onClick={onOpenWorkspace}
            data-testid="dt-open-workspace"
          >
            <div className="yj-dt-action-icon">
              <FolderOpen size={20} />
            </div>
            <div className="yj-dt-action-copy">
              <strong>{tr("打开已有工作空间或 Obsidian 库", "Open existing workspace or Vault")}</strong>
              <span>
                {tr(
                  "自动识别独立版工作空间（.youjula）与现有 Obsidian 笔记库，无需迁移数据。",
                  "Automatically recognizes standalone workspaces (.youjula) and existing Obsidian vaults.",
                )}
              </span>
            </div>
          </button>
        </div>

        {errorMsg ? (
          <div className="yj-dt-welcome-error" role="alert">
            {errorMsg}
          </div>
        ) : null}

        <div className="yj-dt-recent-section">
          <div className="yj-dt-recent-head">
            <Clock size={14} />
            <span>{tr("最近打开的工作空间", "Recent workspaces")}</span>
          </div>
          {recentWorkspaces.length === 0 ? (
            <div className="yj-dt-recent-empty">
              <HardDrive size={16} />
              <span>
                {tr(
                  "暂无历史记录。选择任意本地文件夹即可开始创作。",
                  "No recent folders yet. Choose any local folder to get started.",
                )}
              </span>
            </div>
          ) : (
            <ul className="yj-dt-recent-list">
              {recentWorkspaces.map((ws) => (
                <li key={ws.path} className="yj-dt-recent-item">
                  <button
                    type="button"
                    className="yj-dt-recent-open"
                    disabled={busy || Boolean(ws.missing)}
                    onClick={() => onSelectRecent(ws.path)}
                    title={ws.path}
                  >
                    <div className="yj-dt-recent-meta">
                      <strong>{ws.name}</strong>
                      <span className="yj-dt-kind-badge">
                        {ws.kind === "obsidian"
                          ? tr("Obsidian 库兼容", "Obsidian Vault")
                          : tr("独立工作空间", "Standalone")}
                      </span>
                      {ws.missing ? (
                        <span className="yj-dt-missing-badge">
                          {tr("路径不存在", "Missing")}
                        </span>
                      ) : null}
                    </div>
                    <span className="yj-dt-recent-path">{ws.path}</span>
                  </button>
                  <button
                    type="button"
                    className="yj-dt-recent-remove"
                    onClick={() => onRemoveRecent(ws.path)}
                    aria-label={tr("从最近列表移除", "Remove from recent list")}
                    title={tr("从最近列表移除", "Remove from recent list")}
                  >
                    <Trash2 size={14} />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
