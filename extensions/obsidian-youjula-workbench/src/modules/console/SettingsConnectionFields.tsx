import { useId, useRef, useState } from "react";
import { Eye, EyeOff } from "lucide-react";
import { tr, type AiConsoleSettings } from "../../shared/index.ts";
import {
  cliDisplayBasename,
  detectOpenAiPresetId,
  isLoopbackUrl,
  OPENAI_PRESETS,
} from "./ai-provider.ts";
import { ModelCombobox } from "./ModelCombobox.tsx";

export function SettingsConnectionFields({
  aiSettings,
  showSecret,
  availableModels,
  modelsLoading,
  modelsStatus,
  onToggleShowSecret,
  onClearProbeResult,
  onFetchModels,
  onClearModels,
  onPatchAiSettings,
}: {
  aiSettings: AiConsoleSettings;
  showSecret: boolean;
  availableModels: string[];
  modelsLoading: boolean;
  modelsStatus: string;
  onToggleShowSecret: () => void;
  onClearProbeResult: () => void;
  onFetchModels: (overrideSettings?: AiConsoleSettings) => Promise<void>;
  onClearModels: () => void;
  onPatchAiSettings: (patch: Partial<AiConsoleSettings>) => void;
}) {
  const openaiBaseUrlRef = useRef<HTMLInputElement>(null);
  const keyEditedRef = useRef(false);
  const [vendorSwitchedHint, setVendorSwitchedHint] = useState(false);

  const gwUrlId = useId();
  const gwTokenId = useId();
  const cliPathId = useId();
  const oaUrlId = useId();
  const oaKeyId = useId();
  const activePresetId =
    aiSettings.activeOpenAiPreset ?? detectOpenAiPresetId(aiSettings.openaiBaseUrl);
  const loopback = isLoopbackUrl(aiSettings.openaiBaseUrl);

  const triggerAutoFetchForKey = (
    fieldKey: "hermesGatewayToken" | "openaiApiKey",
    latestValue: string,
  ) => {
    const trimmed = latestValue.trim();
    if (!keyEditedRef.current || trimmed.length < 8) return;
    keyEditedRef.current = false;
    void onFetchModels({ ...aiSettings, [fieldKey]: trimmed });
  };

  const renderSecretInput = (
    id: string,
    fieldKey: "hermesGatewayToken" | "openaiApiKey",
    ariaLabel: string,
    placeholder: string,
    toggleLabel: string,
  ) => (
    <div className="yj-input-wrap">
      <input
        id={id}
        className="yj-input yj-mono has-eye"
        aria-label={ariaLabel}
        type={showSecret ? "text" : "password"}
        autoComplete="off"
        spellCheck={false}
        value={aiSettings[fieldKey]}
        placeholder={placeholder}
        onChange={(e) => {
          keyEditedRef.current = true;
          setVendorSwitchedHint(false);
          onClearProbeResult();
          onClearModels();
          onPatchAiSettings({ [fieldKey]: e.target.value });
        }}
        onBlur={(e) => {
          const view = e.currentTarget.ownerDocument.defaultView;
          const nextTarget = e.relatedTarget;
          if (
            view && nextTarget instanceof view.Element &&
            nextTarget.closest(".yj-preset-chip, .yj-set-icon-btn, .yj-btn-test")
          ) {
            return;
          }
          triggerAutoFetchForKey(fieldKey, e.currentTarget.value);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing) {
            triggerAutoFetchForKey(fieldKey, e.currentTarget.value);
          }
        }}
      />
      <button
        type="button"
        className="yj-eye-btn"
        onClick={onToggleShowSecret}
        aria-label={toggleLabel}
      >
        {showSecret ? (
          <EyeOff size={13} strokeWidth={1.75} aria-hidden="true" />
        ) : (
          <Eye size={13} strokeWidth={1.75} aria-hidden="true" />
        )}
      </button>
    </div>
  );

  const renderModelField = (
    label: string,
    fieldKey: "hermesGatewayModel" | "openaiModel",
    ariaLabel: string,
    placeholder?: string,
  ) => (
    <ModelCombobox
      label={label}
      value={aiSettings[fieldKey]}
      ariaLabel={ariaLabel}
      placeholder={placeholder}
      models={availableModels}
      loading={modelsLoading}
      statusText={modelsStatus}
      onChange={(nextValue) => onPatchAiSettings({ [fieldKey]: nextValue })}
      onFetchModels={async () => {
        setVendorSwitchedHint(false);
        await onFetchModels();
      }}
    />
  );

  return (
    <>
      {aiSettings.provider === "hermes-gateway" && (
        <>
          <div className="yj-set-field">
            <div className="yj-field-row">
              <label className="yj-field-label" htmlFor={gwUrlId}>
                {tr("Gateway 地址", "Gateway URL")}
              </label>
              <span className="yj-field-hint">{tr("本机", "Local")}</span>
            </div>
            <input
              id={gwUrlId}
              className="yj-input yj-mono"
              type="url"
              aria-label={tr("Gateway 本地地址", "Local gateway URL")}
              autoComplete="off"
              spellCheck={false}
              value={aiSettings.hermesGatewayUrl}
              onChange={(e) => {
                keyEditedRef.current = false;
                onClearProbeResult();
                onClearModels();
                onPatchAiSettings({ hermesGatewayUrl: e.target.value });
              }}
            />
          </div>
          <div className="yj-set-field">
            <div className="yj-field-row">
              <label className="yj-field-label" htmlFor={gwTokenId}>
                {tr("访问令牌", "Access token")}
              </label>
              <span
                className="yj-field-hint"
                title={tr("存于 Obsidian SecretStorage，不写入 data.json，不随备份导出", "Stored in Obsidian SecretStorage, excluded from data.json and backups")}
              >
                {tr("本机密钥库", "Local keychain")}
              </span>
            </div>
            {renderSecretInput(
              gwTokenId,
              "hermesGatewayToken",
              tr("Gateway 访问令牌", "Gateway access token"),
              tr("留空或填入令牌…", "Optional token…"),
              tr("显示或隐藏令牌", "Show or hide token"),
            )}
          </div>
          {renderModelField(
            tr("模型", "Model"),
            "hermesGatewayModel",
            tr("Gateway 模型标识", "Gateway model ID"),
            tr("留空继承默认…", "Leave blank for default…"),
          )}
        </>
      )}

      {aiSettings.provider === "hermes-cli" && (
        <div className="yj-set-field">
          <div className="yj-field-row">
            <label className="yj-field-label" htmlFor={cliPathId}>
              {tr("可执行路径", "Executable")}
            </label>
            <span className="yj-field-hint">{cliDisplayBasename(aiSettings.hermesCliPath)}</span>
          </div>
          <input
            id={cliPathId}
            className="yj-input yj-mono"
            aria-label={tr("Hermes CLI 路径", "Hermes CLI path")}
            autoComplete="off"
            spellCheck={false}
            placeholder="hermes…"
            value={aiSettings.hermesCliPath}
            onChange={(e) => {
              onClearProbeResult();
              onPatchAiSettings({ hermesCliPath: e.target.value });
            }}
          />
          <div className="yj-field-hint">{tr("单次进程隔离执行，不改共享凭据。", "Runs in a separate process. Shared credentials stay unchanged.")}</div>
        </div>
      )}

      {aiSettings.provider === "openai-compatible" && (
        <>
          <div className="yj-set-field">
            <div className="yj-field-label">{tr("预设", "Preset")}</div>
            <div className="yj-preset-row" role="group" aria-label={tr("OpenAI 兼容服务预设", "OpenAI-compatible presets")}>
              {OPENAI_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  className={`yj-preset-chip ${activePresetId === preset.id ? "active" : ""}`}
                  onClick={(e) => {
                    if (preset.id === activePresetId) {
                      if (preset.id === "custom" && !aiSettings.openaiBaseUrl.trim()) {
                        openaiBaseUrlRef.current?.focus();
                      }
                      return;
                    }
                    keyEditedRef.current = false;
                    setVendorSwitchedHint(false);
                    onClearProbeResult();
                    onClearModels();
                    onPatchAiSettings({ activeOpenAiPreset: preset.id });
                    if (preset.id === "custom") {
                      e.currentTarget.ownerDocument.defaultView?.requestAnimationFrame(() => openaiBaseUrlRef.current?.focus());
                    }
                  }}
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>

          <div className="yj-set-field">
            <div className="yj-field-row">
              <label className="yj-field-label" htmlFor={oaUrlId}>
                Base URL
              </label>
              <span className="yj-field-hint">{loopback ? tr("本机", "Local") : tr("兼容", "Compatible")}</span>
            </div>
            <input
              id={oaUrlId}
              ref={openaiBaseUrlRef}
              className="yj-input yj-mono"
              type="url"
              aria-label="OpenAI Base URL"
              autoComplete="off"
              spellCheck={false}
              value={aiSettings.openaiBaseUrl}
              placeholder={activePresetId === "custom" ? "https://api.example.com/v1" : undefined}
              onChange={(e) => {
                keyEditedRef.current = false;
                onClearProbeResult();
                onClearModels();
                if (aiSettings.openaiApiKey.trim()) {
                  setVendorSwitchedHint(true);
                }
                onPatchAiSettings({ openaiBaseUrl: e.target.value });
              }}
            />
          </div>

          <div className="yj-set-field">
            <div className="yj-field-row">
              <label className="yj-field-label" htmlFor={oaKeyId}>
                API Key{loopback ? tr("（可留空）", " (optional)") : ""}
              </label>
              <span
                className="yj-field-hint"
                title={tr("存于 Obsidian SecretStorage，不写入 data.json，不随备份导出", "Stored in Obsidian SecretStorage, excluded from data.json and backups")}
              >
                {tr("本机密钥库", "Local keychain")}
              </span>
            </div>
            {renderSecretInput(
              oaKeyId,
              "openaiApiKey",
              "OpenAI API Key",
              loopback ? tr("本机服务可留空…", "Optional for local servers…") : "sk-…",
              tr("显示或隐藏 API Key", "Show or hide API key"),
            )}
            {vendorSwitchedHint && !loopback && (
              <div className="yj-field-hint yj-field-warn">
                {tr("已手动修改地址，请确认当前密钥归属（未自动发送）。", "The URL changed. Check that your key belongs to this service. It hasn’t been sent.")}
              </div>
            )}
          </div>

          {renderModelField(
            tr("模型", "Model"),
            "openaiModel",
            tr("OpenAI 模型名称", "OpenAI model name"),
            tr("输入或展开选择…", "Type or select a model…"),
          )}
        </>
      )}
    </>
  );
}
