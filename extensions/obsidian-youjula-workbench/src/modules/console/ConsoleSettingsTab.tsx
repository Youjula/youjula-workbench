import { tr, getUiLanguage } from "../../shared/index.ts";
import { useEffect, useRef, useState } from "react";
import {
  Activity,
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  Globe,
  Inbox,
  Loader2,
  ShieldCheck,
  Zap,
} from "lucide-react";
import type { Panel } from "../../core/index.ts";
import type {
  AiConsoleSettings,
  AiProviderKind,
  ConsoleDefaultDock,
} from "../../shared/index.ts";
import { providerDisplayName, type AiProbeResult } from "./ai-provider.ts";
import {
  DEFAULT_GEMINI_DECISION_MODEL,
  type GeminiDecisionsProbeResult,
} from "./gemini-decisions.ts";
import { SettingsConnectionFields } from "./SettingsConnectionFields.tsx";
import { SettingsDecisionSection } from "./SettingsDecisionSection.tsx";

type SettingsSubPage = "root" | "chat" | "fast" | "sources" | "prefs";

export function ConsoleSettingsTab({
  aiSettings,
  panelMode,
  showSecret,
  onToggleShowSecret,
  probing,
  probeResult,
  availableModels,
  modelsLoading,
  modelsStatus,
  fastProbing,
  fastProbe,
  discussionsDir,
  onRunProbe,
  onClearProbeResult,
  onFetchModels,
  onClearModels,
  onRunFastProbe,
  onClearFastProbe,
  onPatchAiSettings,
  onChangePanelMode,
}: {
  aiSettings: AiConsoleSettings;
  panelMode: Panel["mode"];
  showSecret: boolean;
  onToggleShowSecret: () => void;
  probing: boolean;
  probeResult: AiProbeResult | null;
  availableModels: string[];
  modelsLoading: boolean;
  modelsStatus: string;
  fastProbing: boolean;
  fastProbe: GeminiDecisionsProbeResult | null;
  discussionsDir: string;
  statusIsOffline?: boolean;
  statusText?: string;
  onOpenSystem?: () => void;
  onRunProbe: () => Promise<void>;
  onClearProbeResult: () => void;
  onFetchModels: (overrideSettings?: AiConsoleSettings) => Promise<void>;
  onClearModels: () => void;
  onRunFastProbe: () => Promise<void>;
  onClearFastProbe: () => void;
  onPatchAiSettings: (patch: Partial<AiConsoleSettings>) => void;
  onChangePanelMode: (mode: ConsoleDefaultDock) => void;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [page, setPage] = useState<SettingsSubPage>("root");

  useEffect(() => {
    const root = rootRef.current;
    if (page === "root" || !root) return;
    const doc = root.ownerDocument;
    const view = doc.defaultView;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing) return;
      if (doc.querySelector(".modal-container, .prompt, .yj-combo-pop")) return;
      if (!e.composedPath().includes(root)) return;
      e.preventDefault();
      e.stopPropagation();
      setPage("root");
    };
    view?.addEventListener("keydown", onKeyDown, true);
    return () => view?.removeEventListener("keydown", onKeyDown, true);
  }, [page]);

  const isGemini = aiSettings.decisionProvider === "gemini-decisions";
  const hasGeminiKey = aiSettings.geminiApiKey.trim().length > 0;
  const geminiModel =
    aiSettings.geminiDecisionModel.trim() || DEFAULT_GEMINI_DECISION_MODEL;
  const activeModel =
    aiSettings.provider === "openai-compatible"
      ? aiSettings.openaiModel || tr("未填模型", "Model required")
      : aiSettings.provider === "hermes-gateway"
        ? aiSettings.hermesGatewayModel || tr("默认模型", "Default model")
        : tr("CLI 隔离", "Isolated CLI");

  const chatSub = `${activeModel} · ${aiSettings.maxContextChars / 1000}k · ${aiSettings.timeoutSec}s`;
  const fastSub = isGemini
    ? hasGeminiKey
      ? (getUiLanguage() === "en" ? `${geminiModel} · 0 output tokens` : `${geminiModel} · 0 输出`)
      : tr("Gemini · 待填 Key", "Gemini · Key required")
    : tr("本地规则（离线）", "Local rules (offline)");

  const healthTone = probeResult
    ? probeResult.ok
      ? "is-ok"
      : "is-warn"
    : "";
  const healthText = probing
    ? tr("正在探测连接…", "Testing connection…")
    : probeResult
      ? probeResult.detail
      : (getUiLanguage() === "en" ? `${providerDisplayName(aiSettings.provider)} · Untested` : `${providerDisplayName(aiSettings.provider)} · 未检测`);

  const renderBack = () => (
    <button
      type="button"
      className="yj-set-back"
      onClick={() => setPage("root")}
    >
      <ArrowLeft size={13} strokeWidth={1.85} aria-hidden="true" />
      <span>{tr("返回系统", "Back to settings")}</span>
    </button>
  );

  const pageTitle =
    page === "chat"
      ? tr("对话模型", "Chat model")
      : page === "fast"
        ? tr("快筛分拣", "Triage")
        : page === "sources"
          ? tr("外部对话来源", "Chat sources")
          : tr("偏好与隐私", "Preferences & privacy");

  return (
    <div ref={rootRef} className="yj-sys-scroll nowheel">
      <div className="yj-sys-well yj-set-well">
        {page === "root" ? (
          <>
            <div className={`yj-set-health ${healthTone}`}>
              <span className="yj-set-health-l">
                <span className={`yj-set-dot ${healthTone}`} aria-hidden="true" />
                <span
                  className={`yj-hero-status ${probeResult && !probeResult.ok ? "warn" : ""}`}
                  role={probeResult && !probeResult.ok ? "alert" : "status"}
                  aria-live="polite"
                  title={healthText}
                >
                  {healthText}
                </span>
              </span>
              <button
                type="button"
                className="yj-btn-test yj-set-health-btn"
                disabled={probing}
                onClick={() => void onRunProbe()}
              >
                {probing ? (
                  <Loader2 size={11.5} strokeWidth={1.9} className="yj-spin" aria-hidden="true" />
                ) : (
                  <Activity size={11.5} strokeWidth={1.75} aria-hidden="true" />
                )}
                <span>{probing ? tr("检测中…", "Testing…") : tr("测试连接", "Test connection")}</span>
              </button>
            </div>

            <nav className="yj-set-list" aria-label={tr("系统设置分类", "Settings categories")}>
              <button
                type="button"
                className="yj-set-item"
                onClick={() => setPage("chat")}
              >
                <span className="yj-set-item-l">
                  <Globe size={15} strokeWidth={1.75} className="yj-set-item-ico" aria-hidden="true" />
                  <span className="yj-set-item-txt">
                    <span className="yj-set-item-t">{tr("对话模型", "Chat model")}</span>
                    <span className="yj-set-item-s yj-mono tnum">{chatSub}</span>
                  </span>
                </span>
                <span className="yj-set-item-r">
                  <ChevronRight size={14} strokeWidth={1.75} aria-hidden="true" />
                </span>
              </button>

              <button
                type="button"
                className="yj-set-item"
                onClick={() => setPage("fast")}
              >
                <span className="yj-set-item-l">
                  <Zap size={15} strokeWidth={1.75} className="yj-set-item-ico" aria-hidden="true" />
                  <span className="yj-set-item-txt">
                    <span className="yj-set-item-t">{tr("快筛分拣（Jev）", "Quick triage (Jev)")}</span>
                    <span className="yj-set-item-s yj-mono tnum">{fastSub}</span>
                  </span>
                </span>
                <span className="yj-set-item-r">
                  {isGemini && (
                    <span
                      className={`yj-set-dot ${fastProbe?.ok ? "is-ok" : fastProbe ? "is-warn" : hasGeminiKey ? "is-muted-ok" : ""}`}
                      aria-hidden="true"
                    />
                  )}
                  <ChevronRight size={14} strokeWidth={1.75} aria-hidden="true" />
                </span>
              </button>

              <button
                type="button"
                className="yj-set-item"
                onClick={() => setPage("sources")}
              >
                <span className="yj-set-item-l">
                  <Inbox size={15} strokeWidth={1.75} className="yj-set-item-ico" aria-hidden="true" />
                  <span className="yj-set-item-txt">
                    <span className="yj-set-item-t">{tr("外部对话来源", "Chat sources")}</span>
                    <span className="yj-set-item-s">{tr("仅库内收件箱 · 待接外部目录", "Vault inbox only")}</span>
                  </span>
                </span>
                <span className="yj-set-item-r">
                  <ChevronRight size={14} strokeWidth={1.75} aria-hidden="true" />
                </span>
              </button>

              <button
                type="button"
                className="yj-set-item"
                onClick={() => setPage("prefs")}
              >
                <span className="yj-set-item-l">
                  <ShieldCheck size={15} strokeWidth={1.75} className="yj-set-item-ico" aria-hidden="true" />
                  <span className="yj-set-item-txt">
                    <span className="yj-set-item-t">{tr("偏好与隐私", "Preferences & privacy")}</span>
                    <span className="yj-set-item-s">
                      {aiSettings.reuseHermesPersona ? tr("复用背景", "Personalized") : tr("不复用背景", "No personalization")} ·{" "}
                      {panelMode === "left" ? tr("左停靠", "Dock left") : panelMode === "float" ? tr("自由悬浮", "Float") : tr("右停靠", "Dock right")}
                    </span>
                  </span>
                </span>
                <span className="yj-set-item-r">
                  <ChevronRight size={14} strokeWidth={1.75} aria-hidden="true" />
                </span>
              </button>
            </nav>
          </>
        ) : (
          <div className="yj-set-sub">
            <div className="yj-set-sub-head">
              {renderBack()}
              <span className="yj-set-sub-title">{pageTitle}</span>
            </div>

            {page === "chat" && (
              <div className="yj-set-subform">
                <div className="yj-seg-control" role="group" aria-label={tr("选择推理后端", "Choose provider")}>
                  {(
                    [
                      ["hermes-gateway", "Hermes GW"],
                      ["hermes-cli", "Hermes CLI"],
                      ["openai-compatible", tr("OpenAI 兼容", "OpenAI API")],
                    ] as Array<[AiProviderKind, string]>
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      title={id === "openai-compatible" ? tr("OpenAI 兼容", "OpenAI-compatible API") : label}
                      type="button"
                      className={`yj-seg-btn ${aiSettings.provider === id ? "active" : ""}`}
                      onClick={() => {
                        onClearProbeResult();
                        onClearModels();
                        onPatchAiSettings({ provider: id });
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <SettingsConnectionFields
                  aiSettings={aiSettings}
                  showSecret={showSecret}
                  availableModels={availableModels}
                  modelsLoading={modelsLoading}
                  modelsStatus={modelsStatus}
                  onToggleShowSecret={onToggleShowSecret}
                  onClearProbeResult={onClearProbeResult}
                  onFetchModels={onFetchModels}
                  onClearModels={onClearModels}
                  onPatchAiSettings={onPatchAiSettings}
                />

                <div className="yj-grid-2">
                  <div className="yj-set-field">
                    <label className="yj-field-label" htmlFor="yj-set-ctx">
                      {tr("上下文预算", "Context limit")}
                    </label>
                    <div className="yj-select-wrap">
                      <select
                        id="yj-set-ctx"
                        className="yj-select yj-mono tnum"
                        value={aiSettings.maxContextChars}
                        onChange={(e) =>
                          onPatchAiSettings({
                            maxContextChars: Number(e.target.value) as 6000 | 12000 | 24000,
                          })
                        }
                      >
                        <option value={6000}>{tr("6k 字符", "6k characters")}</option>
                        <option value={12000}>{tr("12k 字符", "12k characters")}</option>
                        <option value={24000}>{tr("24k 字符", "24k characters")}</option>
                      </select>
                      <ChevronDown size={14} strokeWidth={1.8} className="yj-select-chev" aria-hidden="true" />
                    </div>
                  </div>
                  <div className="yj-set-field">
                    <label className="yj-field-label" htmlFor="yj-set-timeout">
                      {tr("请求超时", "Timeout")}
                    </label>
                    <div className="yj-select-wrap">
                      <select
                        id="yj-set-timeout"
                        className="yj-select yj-mono tnum"
                        value={aiSettings.timeoutSec}
                        onChange={(e) =>
                          onPatchAiSettings({
                            timeoutSec: Number(e.target.value) as 30 | 60 | 120,
                          })
                        }
                      >
                        <option value={30}>{tr("30 秒", "30 seconds")}</option>
                        <option value={60}>{tr("60 秒", "60 seconds")}</option>
                        <option value={120}>{tr("120 秒", "120 seconds")}</option>
                      </select>
                      <ChevronDown size={14} strokeWidth={1.8} className="yj-select-chev" aria-hidden="true" />
                    </div>
                  </div>
                </div>

                <div className="yj-set-inline-probe">
                  <span
                    className={`yj-hero-status ${probeResult && !probeResult.ok ? "warn" : ""}`}
                    role={probeResult && !probeResult.ok ? "alert" : "status"}
                    aria-live="polite"
                    title={healthText}
                  >
                    {healthText}
                  </span>
                  <button
                    type="button"
                    className="yj-btn-test yj-set-health-btn"
                    disabled={probing}
                    onClick={() => void onRunProbe()}
                  >
                    <span>{probing ? tr("检测中…", "Testing…") : tr("测试连接", "Test connection")}</span>
                  </button>
                </div>
              </div>
            )}

            {page === "fast" && (
              <SettingsDecisionSection
                aiSettings={aiSettings}
                showSecret={showSecret}
                probing={fastProbing}
                probeResult={fastProbe}
                onToggleShowSecret={onToggleShowSecret}
                onRunProbe={onRunFastProbe}
                onClearProbeResult={onClearFastProbe}
                onPatchAiSettings={onPatchAiSettings}
              />
            )}

            {page === "sources" && (
              <div className="yj-set-subform">
                <div className="yj-set-field">
                  <div className="yj-field-row">
                    <span className="yj-field-label">{tr("库内收件箱", "Vault inbox")}</span>
                    <span className="yj-set-inline-ok">
                      <span className="yj-set-dot is-ok" aria-hidden="true" />
                      <span>{tr("已启用", "Enabled")}</span>
                    </span>
                  </div>
                  <div className="yj-mono yj-path-box">
                    Youjula Workbench/对话收件箱/
                  </div>
                </div>
                <div className="yj-set-field">
                  <div className="yj-field-label">{tr("外部只读目录（M2.5 下一步）", "External folders (read-only)")}</div>
                  <div className="yj-field-hint">
                    {tr("确定 1–2 个授权目录后接入增量只读扫描，不改原记录、不往画布乱堆卡片；跨天冲突与停滞提醒在 M3 接入。", "External folder scanning and reminders are not available yet. Your original conversations stay unchanged.")}
                  </div>
                </div>
              </div>
            )}

            {page === "prefs" && (
              <div className="yj-set-subform">
                <div className="yj-set-toggle-row">
                  <div className="yj-set-toggle-txt">
                    <span className="yj-field-label">{tr("复用个人背景与偏好", "Use personal preferences")}</span>
                    <span className="yj-field-hint">{tr("对话时带上常用习惯与偏好上下文", "Include your usual preferences and background in chats")}</span>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={aiSettings.reuseHermesPersona}
                    aria-label={tr("复用个人背景与偏好", "Use personal preferences")}
                    className={`yj-switch ${aiSettings.reuseHermesPersona ? "on" : ""}`}
                    onClick={() =>
                      onPatchAiSettings({
                        reuseHermesPersona: !aiSettings.reuseHermesPersona,
                      })
                    }
                  />
                </div>

                <div className="yj-set-field">
                  <label className="yj-field-label" htmlFor="yj-set-dock">
                    {tr("默认停靠位置", "Default position")}
                  </label>
                  <div className="yj-select-wrap">
                    <select
                      id="yj-set-dock"
                      className="yj-select"
                      value={panelMode}
                      onChange={(e) =>
                        onChangePanelMode(e.target.value as ConsoleDefaultDock)
                      }
                    >
                      <option value="right">{tr("右停靠（默认）", "Dock right (default)")}</option>
                      <option value="left">{tr("左停靠", "Dock left")}</option>
                      <option value="float">{tr("自由悬浮", "Float")}</option>
                    </select>
                    <ChevronDown size={14} strokeWidth={1.8} className="yj-select-chev" aria-hidden="true" />
                  </div>
                </div>

                <div className="yj-set-field">
                  <div className="yj-field-label">{tr("按画板隔离存档目录", "Separate archive for each board")}</div>
                  <div className="yj-mono yj-path-box">{discussionsDir}</div>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      <div className="yj-set-foot">
        {tr("仅读取当前画板 · 不自动改写原文 · 密钥存于本机密钥库", "Current board only · No automatic edits · Keys stored locally")}
      </div>
    </div>
  );
}
