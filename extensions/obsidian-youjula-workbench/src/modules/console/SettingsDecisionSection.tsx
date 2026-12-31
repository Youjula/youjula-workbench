import { tr } from "../../shared/index.ts";
import { useId } from "react";
import { Activity, AlertTriangle, CheckCircle2, Eye, EyeOff, Loader2 } from "lucide-react";
import type {
  AiConsoleSettings,
  AiDecisionProviderKind,
} from "../../shared/index.ts";
import {
  DEFAULT_GEMINI_DECISION_MODEL,
  type GeminiDecisionsProbeResult,
} from "./gemini-decisions.ts";

export function SettingsDecisionSection({
  aiSettings,
  showSecret,
  probing,
  probeResult,
  onToggleShowSecret,
  onRunProbe,
  onClearProbeResult,
  onPatchAiSettings,
}: {
  aiSettings: AiConsoleSettings;
  showSecret: boolean;
  probing: boolean;
  probeResult: GeminiDecisionsProbeResult | null;
  onToggleShowSecret: () => void;
  onRunProbe: () => Promise<void>;
  onClearProbeResult: () => void;
  onPatchAiSettings: (patch: Partial<AiConsoleSettings>) => void;
}) {
  const keyId = useId();
  const modelId = useId();
  const isGemini = aiSettings.decisionProvider === "gemini-decisions";
  const hasKey = aiSettings.geminiApiKey.trim().length > 0;

  return (
    <div className="yj-set-subform">
      <div className="yj-set-field">
        <div className="yj-field-label">{tr("分拣引擎", "Triage engine")}</div>
        <div className="yj-seg-control" role="group" aria-label={tr("选择快筛决策后端", "Choose a triage engine")}>
          {(
            [
              ["rule-based", tr("本地规则", "Local rules")],
              ["gemini-decisions", "Gemini Decisions"],
            ] as Array<[AiDecisionProviderKind, string]>
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              className={`yj-seg-btn ${aiSettings.decisionProvider === id ? "active" : ""}`}
              onClick={() => {
                onClearProbeResult();
                onPatchAiSettings({ decisionProvider: id });
              }}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {isGemini ? (
        <>
          <div className="yj-set-field">
            <div className="yj-field-row">
              <label className="yj-field-label" htmlFor={keyId}>
                Gemini API Key
              </label>
              <span
                className="yj-field-hint"
                title={tr("存于 Obsidian SecretStorage，不写入 data.json，不随备份导出", "Stored in Obsidian SecretStorage, excluded from data.json and backups")}
              >
                {tr("本机密钥库 · 备份脱敏", "Local keychain · Excluded from backups")}
              </span>
            </div>
            <div className="yj-input-wrap">
              <input
                id={keyId}
                className="yj-input yj-mono has-eye"
                aria-label="Gemini API Key"
                type={showSecret ? "text" : "password"}
                autoComplete="off"
                spellCheck={false}
                value={aiSettings.geminiApiKey}
                placeholder="AIza…"
                onChange={(e) => {
                  onClearProbeResult();
                  onPatchAiSettings({ geminiApiKey: e.target.value });
                }}
              />
              <button
                type="button"
                className="yj-eye-btn"
                onClick={onToggleShowSecret}
                aria-label={tr("显示或隐藏 Gemini API Key", "Show or hide Gemini API key")}
              >
                {showSecret ? (
                  <EyeOff size={13} strokeWidth={1.75} aria-hidden="true" />
                ) : (
                  <Eye size={13} strokeWidth={1.75} aria-hidden="true" />
                )}
              </button>
            </div>
          </div>

          <div className="yj-set-field">
            <div className="yj-field-row">
              <label className="yj-field-label" htmlFor={modelId}>
                {tr("模型名称", "Model name")}
              </label>
              <button
                type="button"
                className="yj-btn-xs"
                disabled={probing || !hasKey}
                onClick={() => void onRunProbe()}
              >
                {probing ? (
                  <Loader2 size={11} strokeWidth={1.9} className="yj-spin" aria-hidden="true" />
                ) : (
                  <Activity size={11} strokeWidth={1.75} aria-hidden="true" />
                )}
                <span>{probing ? tr("检测中…", "Testing…") : tr("测试决策接口", "Test classifier")}</span>
              </button>
            </div>
            <input
              id={modelId}
              className="yj-input yj-mono"
              aria-label={tr("Gemini 决策模型名称", "Gemini classifier model")}
              autoComplete="off"
              spellCheck={false}
              placeholder={DEFAULT_GEMINI_DECISION_MODEL}
              value={aiSettings.geminiDecisionModel}
              onChange={(e) => {
                onClearProbeResult();
                onPatchAiSettings({ geminiDecisionModel: e.target.value });
              }}
            />
          </div>

          {probing ? (
            <div className="yj-decision-status is-pending" role="status" aria-live="polite">
              <Loader2 size={12} strokeWidth={2} className="yj-spin" aria-hidden="true" />
              <span>
                {tr("正在测试", "Testing")} {aiSettings.geminiDecisionModel.trim() || DEFAULT_GEMINI_DECISION_MODEL}…
              </span>
            </div>
          ) : probeResult ? (
            <div
              className={`yj-decision-status ${probeResult.ok ? "is-ok" : "is-err"}`}
              role={probeResult.ok ? "status" : "alert"}
              aria-live="polite"
            >
              {probeResult.ok ? (
                <CheckCircle2 size={12} strokeWidth={2} aria-hidden="true" />
              ) : (
                <AlertTriangle size={12} strokeWidth={2} aria-hidden="true" />
              )}
              <span>{probeResult.detail}</span>
            </div>
          ) : (
            <div className="yj-field-hint">
              {tr("先在本地跳过代码、表格与寒暄，再由 Gemini 做单次前向分类（0 输出 token）；出错自动回退本地规则。", "Code, tables and greetings are skipped locally. Gemini classifies the rest using zero output tokens. If it fails, local rules take over.")}
            </div>
          )}
        </>
      ) : (
        <div className="yj-field-hint">
          {tr("离线零费用。两种引擎都会先在本地跳过代码、表格与寒暄；想看某句话为何被过滤，可在控台「提炼」结果里展开「已跳过」。", "Free and offline. Both engines skip code, tables and greetings locally. Expand Skipped in the dashboard summary to see why.")}
        </div>
      )}
    </div>
  );
}
