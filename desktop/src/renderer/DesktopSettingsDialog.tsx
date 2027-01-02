import { useEffect, useRef, useState } from "react";
import {
  Archive,
  Check,
  FolderCheck,
  FolderInput,
  FolderOpen,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Sliders,
  X,
} from "lucide-react";
import {
  normalizeHue,
  tr,
  type AiProviderKind,
  type LanguagePreference,
  type OpenAiPresetKey,
  type YoujulaWorkbenchSettings,
} from "../../../extensions/obsidian-youjula-workbench/src/shared/index.ts";
import type {
  DesktopBackupExportSummary,
  DesktopBackupRestoreSummary,
  DesktopBackupVerifySummary,
  DesktopThemePreference,
  WorkspaceDescriptor,
} from "../shared/ipc-contract.ts";

const PRESET_DEFAULTS: Record<OpenAiPresetKey, { label: string; baseUrl: string; model: string }> = {
  deepseek: { label: "DeepSeek", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat" },
  openai: { label: "OpenAI", baseUrl: "https://api.openai.com/v1", model: "gpt-4.1-mini" },
  openrouter: { label: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", model: "anthropic/claude-3.7-sonnet" },
  ollama: { label: "Ollama (Local)", baseUrl: "http://127.0.0.1:11434/v1", model: "qwen2.5:14b" },
  lmstudio: { label: "LM Studio (Local)", baseUrl: "http://127.0.0.1:1234/v1", model: "local-model" },
  custom: { label: "Custom OpenAI-Compatible", baseUrl: "", model: "" },
};

export function DesktopSettingsDialog({
  workspace,
  settings,
  uiTheme,
  initialTab = "general",
  onChangeUiTheme,
  onSaveSettings,
  onFlushWorkspace,
  onOpenRestoredWorkspace,
  onRevealWorkspace,
  onClose,
}: {
  workspace: WorkspaceDescriptor;
  settings: YoujulaWorkbenchSettings;
  uiTheme: DesktopThemePreference;
  initialTab?: "general" | "backup" | "ai";
  onChangeUiTheme: (next: DesktopThemePreference) => void;
  onSaveSettings: (next: YoujulaWorkbenchSettings) => Promise<void>;
  onFlushWorkspace: () => Promise<void>;
  onOpenRestoredWorkspace: (absPath: string) => Promise<void>;
  onRevealWorkspace: () => void;
  onClose: () => void;
}) {
  const api = window.youjulaDesktop;
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [tab, setTab] = useState<"general" | "backup" | "ai">(initialTab);
  const [draft, setDraft] = useState<YoujulaWorkbenchSettings>(settings);
  const [saving, setSaving] = useState(false);

  const [backupBusy, setBackupBusy] = useState(false);
  const [backupError, setBackupError] = useState("");
  const [exportResult, setExportResult] = useState<DesktopBackupExportSummary | null>(null);
  const [verifyResult, setVerifyResult] = useState<DesktopBackupVerifySummary | null>(null);
  const [restoreResult, setRestoreResult] = useState<DesktopBackupRestoreSummary | null>(null);

  useEffect(() => {
    setDraft(settings);
  }, [settings]);

  useEffect(() => {
    const el = dialogRef.current;
    if (el && !el.open) el.showModal();
  }, []);

  const activePreset: OpenAiPresetKey = draft.ai.activeOpenAiPreset ?? "deepseek";

  const handlePresetChange = (preset: OpenAiPresetKey) => {
    const existingProfile = draft.ai.openaiProfiles?.[preset];
    const defaults = PRESET_DEFAULTS[preset];
    setDraft({
      ...draft,
      ai: {
        ...draft.ai,
        provider: "openai-compatible",
        activeOpenAiPreset: preset,
        openaiBaseUrl: existingProfile?.baseUrl || defaults.baseUrl,
        openaiModel: existingProfile?.model || defaults.model,
        openaiApiKey: "",
      },
    });
  };

  const handleApply = async () => {
    if (saving) return;
    setSaving(true);
    try {
      await onSaveSettings(draft);
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const handleExportBackup = async () => {
    if (backupBusy) return;
    setBackupBusy(true);
    setBackupError("");
    try {
      await onFlushWorkspace();
      const res = await api.backupExport();
      if (res) setExportResult(res);
    } catch (err) {
      setBackupError(err instanceof Error ? err.message : String(err));
    } finally {
      setBackupBusy(false);
    }
  };

  const handleVerifyBackup = async () => {
    if (backupBusy) return;
    setBackupBusy(true);
    setBackupError("");
    try {
      const res = await api.backupVerify();
      if (res) setVerifyResult(res);
    } catch (err) {
      setBackupError(err instanceof Error ? err.message : String(err));
    } finally {
      setBackupBusy(false);
    }
  };

  const handleRestoreBackup = async () => {
    if (backupBusy) return;
    setBackupBusy(true);
    setBackupError("");
    try {
      const res = await api.backupRestore();
      if (res) setRestoreResult(res);
    } catch (err) {
      setBackupError(err instanceof Error ? err.message : String(err));
    } finally {
      setBackupBusy(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="yj-dt-modal yj-dt-settings-modal"
      onClose={onClose}
      onClick={(e) => {
        if (e.target === dialogRef.current) onClose();
      }}
    >
      <div className="yj-dt-modal-shell">
        <header className="yj-dt-modal-header">
          <div className="yj-dt-settings-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={tab === "general"}
              className={tab === "general" ? "is-active" : ""}
              onClick={() => setTab("general")}
            >
              <Sliders size={14} />
              <span>{tr("外观与空间", "General")}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "backup"}
              className={tab === "backup" ? "is-active" : ""}
              onClick={() => setTab("backup")}
              data-testid="dt-settings-tab-backup"
            >
              <Archive size={14} />
              <span>{tr("数据备份与恢复", "Backup & Restore")}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "ai"}
              className={tab === "ai" ? "is-active" : ""}
              onClick={() => setTab("ai")}
              data-testid="dt-settings-tab-ai"
            >
              <Sparkles size={14} />
              <span>{tr("AI 服务配置", "AI Service")}</span>
            </button>
          </div>
          <button
            type="button"
            className="yj-dt-icon-btn"
            onClick={onClose}
            aria-label={tr("关闭设置", "Close settings")}
          >
            <X size={16} />
          </button>
        </header>

        <div className="yj-dt-settings-body">
          {tab === "general" ? (
            <>
              <section className="yj-dt-settings-group">
                <h3>{tr("当前本地工作空间", "Active Local Workspace")}</h3>
                <div className="yj-dt-ws-summary">
                  <div>
                    <strong>{workspace.name}</strong>
                    <span>{workspace.path}</span>
                  </div>
                  <button type="button" className="yj-dt-secondary-btn" onClick={onRevealWorkspace}>
                    <FolderOpen size={14} />
                    <span>{tr("打开所在文件夹", "Open in Explorer")}</span>
                  </button>
                </div>
              </section>

              <section className="yj-dt-settings-group">
                <h3>{tr("外观与语言", "Appearance & Language")}</h3>
                <div className="yj-dt-field-row">
                  <label>{tr("界面语言", "Interface language")}</label>
                  <select
                    value={draft.language}
                    onChange={(e) =>
                      setDraft({ ...draft, language: e.target.value as LanguagePreference })
                    }
                  >
                    <option value="auto">{tr("跟随系统", "System default")}</option>
                    <option value="zh">简体中文</option>
                    <option value="en">English</option>
                  </select>
                </div>

                <div className="yj-dt-field-row">
                  <label>{tr("颜色模式", "Color theme")}</label>
                  <select
                    value={uiTheme}
                    onChange={(e) => onChangeUiTheme(e.target.value as DesktopThemePreference)}
                  >
                    <option value="system">{tr("跟随系统", "Follow system")}</option>
                    <option value="light">{tr("浅色模式", "Light")}</option>
                    <option value="dark">{tr("深色模式", "Dark")}</option>
                  </select>
                </div>

                <div className="yj-dt-field-row">
                  <label>
                    {tr("主题色相", "Accent hue")} ({draft.accentHue}°)
                  </label>
                  <div className="yj-dt-hue-controls">
                    <input
                      type="range"
                      min={0}
                      max={360}
                      value={draft.accentHue}
                      onChange={(e) =>
                        setDraft({ ...draft, accentHue: normalizeHue(Number(e.target.value)) })
                      }
                    />
                    <button
                      type="button"
                      className="yj-dt-icon-btn"
                      onClick={() => setDraft({ ...draft, accentHue: 243 })}
                      title={tr("恢复默认紫 (243°)", "Reset to default (243°)")}
                    >
                      <RotateCcw size={14} />
                    </button>
                  </div>
                </div>

                <div className="yj-dt-field-row">
                  <label>{tr("紫粉关系渐变点缀", "Signature gradient accents")}</label>
                  <input
                    type="checkbox"
                    checked={draft.signatureGradient}
                    onChange={(e) =>
                      setDraft({ ...draft, signatureGradient: e.target.checked })
                    }
                  />
                </div>
              </section>
            </>
          ) : null}

          {tab === "backup" ? (
            <section className="yj-dt-settings-group">
              <h3>{tr("带 SHA-256 完整性校验的本地冷备与恢复", "Verified Cold Backup & Recovery")}</h3>
              <p className="yj-dt-settings-hint">
                {tr(
                  "导出当前工作空间的全部画板布局、Markdown 笔记、日常动态、本地附件与 AI 对话记录。导出时自动清除密钥与私密路径，并生成 SHA-256 校验清单（与 Obsidian 插件冷备格式完全互通）。",
                  "Exports boards, Markdown notes, daily memos, attachments and discussions with SHA-256 verification. Compatible with Obsidian plugin backups.",
                )}
              </p>

              {backupError ? <div className="yj-dt-modal-error">{backupError}</div> : null}

              <div className="yj-dt-backup-cards">
                <div className="yj-dt-backup-card">
                  <div>
                    <strong>{tr("1. 导出当前工作空间冷备", "1. Export Cold Backup")}</strong>
                    <span>
                      {tr(
                        "选择一个位于当前工作空间之外的空文件夹保存备份快照。",
                        "Choose an empty folder outside the current workspace.",
                      )}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="yj-dt-primary-btn"
                    disabled={backupBusy}
                    onClick={() => void handleExportBackup()}
                    data-testid="dt-backup-export-btn"
                  >
                    <Archive size={14} />
                    <span>{tr("导出备份…", "Export…")}</span>
                  </button>
                </div>

                {exportResult ? (
                  <div className="yj-dt-backup-ok" data-testid="dt-backup-export-result">
                    <ShieldCheck size={15} />
                    <div>
                      <strong>
                        {tr(
                          `已导出并校验 ${exportResult.fileCount} 个文件（${(exportResult.totalBytes / 1024).toFixed(1)} KB）`,
                          `Exported & verified ${exportResult.fileCount} files`,
                        )}
                      </strong>
                      <span>{exportResult.backupDir}</span>
                    </div>
                  </div>
                ) : null}

                <div className="yj-dt-backup-card">
                  <div>
                    <strong>{tr("2. 校验已有备份完整性", "2. Verify Existing Backup")}</strong>
                    <span>
                      {tr(
                        "逐文件核对 backup-manifest.json 中的 SHA-256 哈希，确认无损坏或缺失。",
                        "Check every file against SHA-256 hashes in backup-manifest.json.",
                      )}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="yj-dt-secondary-btn"
                    disabled={backupBusy}
                    onClick={() => void handleVerifyBackup()}
                    data-testid="dt-backup-verify-btn"
                  >
                    <FolderCheck size={14} />
                    <span>{tr("校验备份…", "Verify…")}</span>
                  </button>
                </div>

                {verifyResult ? (
                  <div className="yj-dt-backup-ok" data-testid="dt-backup-verify-result">
                    <ShieldCheck size={15} />
                    <div>
                      <strong>
                        {tr(
                          `校验通过：共 ${verifyResult.fileCount} 个文件完好无损（格式 ${verifyResult.configDir}）`,
                          `Verified: ${verifyResult.fileCount} files intact`,
                        )}
                      </strong>
                      <span>{verifyResult.backupDir}</span>
                    </div>
                  </div>
                ) : null}

                <div className="yj-dt-backup-card">
                  <div>
                    <strong>{tr("3. 从备份恢复到新工作空间", "3. Restore Backup to New Folder")}</strong>
                    <span>
                      {tr(
                        "先选备份源目录，再选一个空目标文件夹还原，绝不覆盖无关现有资料。",
                        "Pick a backup folder, then pick an empty target directory to restore safely.",
                      )}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="yj-dt-secondary-btn"
                    disabled={backupBusy}
                    onClick={() => void handleRestoreBackup()}
                    data-testid="dt-backup-restore-btn"
                  >
                    <FolderInput size={14} />
                    <span>{tr("恢复备份…", "Restore…")}</span>
                  </button>
                </div>

                {restoreResult ? (
                  <div className="yj-dt-backup-ok" data-testid="dt-backup-restore-result">
                    <ShieldCheck size={15} />
                    <div className="yj-dt-backup-restore-row">
                      <div>
                        <strong>
                          {tr(
                            `已还原 ${restoreResult.writtenFilesCount} 个文件至新空间`,
                            `Restored ${restoreResult.writtenFilesCount} files`,
                          )}
                        </strong>
                        <span>{restoreResult.targetWorkspaceDir}</span>
                      </div>
                      <button
                        type="button"
                        className="yj-dt-primary-btn"
                        onClick={() => {
                          onClose();
                          void onOpenRestoredWorkspace(restoreResult.targetWorkspaceDir);
                        }}
                      >
                        {tr("立即打开该空间", "Open Now")}
                      </button>
                    </div>
                  </div>
                ) : null}
              </div>
            </section>
          ) : null}

          {tab === "ai" ? (
            <section className="yj-dt-settings-group">
              <h3>{tr("可选 AI 服务配置", "Optional AI Service")}</h3>
              <p className="yj-dt-settings-hint">
                {tr(
                  "画板、笔记与导出无需配置 AI 即可离线使用。密钥通过本机系统加密存储，不写入工作空间明文文件。",
                  "Boards, notes and Markdown export work offline without AI. API keys are encrypted via OS safeStorage.",
                )}
              </p>
              <div className="yj-dt-field-row">
                <label>{tr("连接通道", "Provider type")}</label>
                <select
                  value={draft.ai.provider}
                  data-testid="dt-ai-provider-select"
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      ai: { ...draft.ai, provider: e.target.value as AiProviderKind },
                    })
                  }
                >
                  <option value="openai-compatible">
                    {tr("OpenAI 兼容接口 (DeepSeek / OpenAI / Ollama)", "OpenAI-Compatible API")}
                  </option>
                  <option value="hermes-gateway">Hermes Gateway</option>
                </select>
              </div>

              {draft.ai.provider === "openai-compatible" ? (
                <>
                  <div className="yj-dt-field-row">
                    <label>{tr("供应商预设", "Vendor preset")}</label>
                    <select
                      value={activePreset}
                      data-testid="dt-ai-preset-select"
                      onChange={(e) => handlePresetChange(e.target.value as OpenAiPresetKey)}
                    >
                      {(Object.keys(PRESET_DEFAULTS) as OpenAiPresetKey[]).map((key) => (
                        <option key={key} value={key}>
                          {PRESET_DEFAULTS[key].label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="yj-dt-field-row">
                    <label>Base URL</label>
                    <input
                      type="text"
                      value={draft.ai.openaiBaseUrl}
                      placeholder="https://api.deepseek.com/v1"
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          ai: { ...draft.ai, openaiBaseUrl: e.target.value },
                        })
                      }
                    />
                  </div>
                  <div className="yj-dt-field-row">
                    <label>{tr("模型名称", "Model")}</label>
                    <input
                      type="text"
                      value={draft.ai.openaiModel}
                      placeholder="deepseek-chat"
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          ai: { ...draft.ai, openaiModel: e.target.value },
                        })
                      }
                    />
                  </div>
                  <div className="yj-dt-field-row">
                    <label>API Key</label>
                    <input
                      type="password"
                      value={draft.ai.openaiApiKey}
                      placeholder={tr("留空适用于本地 Ollama / LM Studio", "Optional for local Ollama / LM Studio")}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          ai: { ...draft.ai, openaiApiKey: e.target.value },
                        })
                      }
                    />
                  </div>
                </>
              ) : (
                <>
                  <div className="yj-dt-field-row">
                    <label>Gateway URL</label>
                    <input
                      type="text"
                      value={draft.ai.hermesGatewayUrl}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          ai: { ...draft.ai, hermesGatewayUrl: e.target.value },
                        })
                      }
                    />
                  </div>
                  <div className="yj-dt-field-row">
                    <label>Bearer Token</label>
                    <input
                      type="password"
                      value={draft.ai.hermesGatewayToken}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          ai: { ...draft.ai, hermesGatewayToken: e.target.value },
                        })
                      }
                    />
                  </div>
                </>
              )}
            </section>
          ) : null}
        </div>

        <footer className="yj-dt-modal-footer">
          <button type="button" className="yj-dt-secondary-btn" onClick={onClose}>
            {tr("关闭", "Close")}
          </button>
          {tab !== "backup" ? (
            <button
              type="button"
              className="yj-dt-primary-btn"
              disabled={saving}
              onClick={() => void handleApply()}
              data-testid="dt-settings-save-btn"
            >
              <Check size={14} />
              <span>{saving ? tr("保存中…", "Saving…") : tr("保存设置", "Save settings")}</span>
            </button>
          ) : null}
        </footer>
      </div>
    </dialog>
  );
}
