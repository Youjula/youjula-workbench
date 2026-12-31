import { tr, getUiLanguage, type AiConsoleSettings, type AiProviderKind } from "../../shared/index.ts";
import {
  cliDisplayBasename,
  formatOpenAiHttpError,
  formatTransportError,
  normalizeGatewayUrls,
  normalizeOpenAiUrls,
  providerDisplayName,
  sanitizeSecretError,
} from "./error-redaction.ts";
import {
  detectOpenAiPresetId,
  formatModelsStatus,
  isLoopbackUrl,
  OPENAI_PRESETS,
  parseModelListResponse,
  safeHostLabel,
  tryParseModels,
  type OpenAiPreset,
  type OpenAiPresetId,
} from "./ai-presets.ts";
import {
  isSseContentType,
  looksLikeSseBody,
  SseStreamAccumulator,
} from "./ai-sse.ts";
import {
  buildAiMessages,
  buildAiScopeSnapshot,
  extractChatText,
  type AiChatRequest,
  type AiChatResult,
  type AiContextCard,
  type AiHistoryTurn,
  type AiMessageContent,
  type AiProbeResult,
  type AiScopeMode,
  type AiScopeSnapshot,
} from "./ai-scope.ts";
import {
  createDesktopCliRunner,
  createDesktopHttpTransport,
  type CliRunRequest,
  type CliRunResponse,
  type CliRunner,
  type HttpTransport,
  type HttpTransportRequest,
  type HttpTransportResponse,
} from "./ai-transport.ts";

export { providerDisplayName, sanitizeSecretError, formatTransportError, cliDisplayBasename };
export {
  OPENAI_PRESETS,
  isLoopbackUrl,
  detectOpenAiPresetId,
  safeHostLabel,
  parseModelListResponse,
  formatModelsStatus,
  type OpenAiPreset,
  type OpenAiPresetId,
};
export { SseStreamAccumulator, isSseContentType, looksLikeSseBody };
export {
  buildAiScopeSnapshot,
  buildAiMessages,
  type AiContextCard,
  type AiScopeMode,
  type AiScopeSnapshot,
  type AiHistoryTurn,
  type AiMessageContent,
  type AiChatRequest,
  type AiChatResult,
  type AiProbeResult,
};
export {
  createDesktopHttpTransport,
  createDesktopCliRunner,
  type HttpTransportRequest,
  type HttpTransportResponse,
  type HttpTransport,
  type CliRunRequest,
  type CliRunResponse,
  type CliRunner,
};

export interface AiModelsResult {
  ok: boolean;
  models: string[];
  detail: string;
}

export class AiProviderService {
  private readonly http: HttpTransport;
  private readonly cli: CliRunner;

  constructor(options?: { httpTransport?: HttpTransport; cliRunner?: CliRunner }) {
    this.http = options?.httpTransport ?? createDesktopHttpTransport();
    this.cli = options?.cliRunner ?? createDesktopCliRunner();
  }

  getHttpTransport(): HttpTransport {
    return this.http;
  }

  async testConnection(settings: AiConsoleSettings): Promise<AiProbeResult> {
    const start = Date.now();
    try {
      if (settings.provider === "hermes-gateway") {
        const { origin, modelsUrl } = normalizeGatewayUrls(settings.hermesGatewayUrl);
        const headers: Record<string, string> = {};
        if (settings.hermesGatewayToken.trim()) {
          headers.Authorization = `Bearer ${settings.hermesGatewayToken.trim()}`;
        }
        const healthRes = await this.http({
          url: `${origin}/health`,
          method: "GET",
          headers,
          timeoutMs: 8000,
        });
        let latencyMs = Math.max(1, Date.now() - start);
        if (healthRes.status === 401 || healthRes.status === 403) {
          return {
            ok: false,
            provider: "hermes-gateway",
            latencyMs,
            detail: (getUiLanguage() === "en" ? `Authentication failed (HTTP ${healthRes.status}). Check your token.` : `鉴权失败 (HTTP ${healthRes.status}) · 请核对访问令牌`),
          };
        }
        const healthMissing = healthRes.status === 404;
        if (!healthMissing && (healthRes.status < 200 || healthRes.status >= 300)) {
          return {
            ok: false,
            provider: "hermes-gateway",
            latencyMs,
            detail: (getUiLanguage() === "en" ? `Gateway returned HTTP ${healthRes.status}` : `网关返回 HTTP ${healthRes.status}`),
          };
        }
        // Hermes Gateway /health does not enforce API_SERVER_KEY; probe /v1/models to verify Bearer auth.
        const modelsRes = await this.http({
          url: modelsUrl,
          method: "GET",
          headers,
          timeoutMs: 8000,
        });
        latencyMs = Math.max(1, Date.now() - start);
        if (modelsRes.status === 401 || modelsRes.status === 403) {
          return {
            ok: false,
            provider: "hermes-gateway",
            latencyMs,
            detail: healthMissing
              ? (getUiLanguage() === "en" ? `Authentication failed (HTTP ${modelsRes.status}). Check your token.` : `鉴权失败 (HTTP ${modelsRes.status}) · 请核对访问令牌`)
              : (getUiLanguage() === "en" ? `Connected to gateway, but authentication failed (HTTP ${modelsRes.status}). Check your token.` : `网关在线但鉴权失败 (HTTP ${modelsRes.status}) · 请填写或核对访问令牌`),
          };
        }
        if ((healthMissing || modelsRes.status !== 404) && (modelsRes.status < 200 || modelsRes.status >= 300)) {
          return {
            ok: false,
            provider: "hermes-gateway",
            latencyMs,
            detail: (getUiLanguage() === "en" ? `Gateway returned HTTP ${modelsRes.status}` : `网关返回 HTTP ${modelsRes.status}`),
          };
        }
        const parsedModels =
          modelsRes.status >= 200 && modelsRes.status < 300
            ? tryParseModels(modelsRes.body)
            : undefined;
        return {
          ok: true,
          provider: "hermes-gateway",
          latencyMs,
          detail: (getUiLanguage() === "en" ? `Connected to Hermes Gateway · ${latencyMs} ms` : `已连通 Hermes Gateway · ${latencyMs} ms`),
          ...(parsedModels ? { models: parsedModels } : {}),
        };
      }

      if (settings.provider === "hermes-cli") {
        const out = await this.cli({
          commandPath: settings.hermesCliPath,
          args: ["--version"],
          timeoutMs: 8000,
        });
        const latencyMs = Math.max(1, Date.now() - start);
        if (out.exitCode !== 0) {
          return {
            ok: false,
            provider: "hermes-cli",
            latencyMs,
            detail: (getUiLanguage() === "en" ? `CLI exit code ${out.exitCode ?? "unknown"}` : `CLI 退出码 ${out.exitCode ?? "unknown"}`),
          };
        }
        const ver = (out.stdout || out.stderr).trim().split(/\r?\n/)[0] || tr("就绪", "Ready");
        const binLabel = cliDisplayBasename(settings.hermesCliPath);
        return {
          ok: true,
          provider: "hermes-cli",
          latencyMs,
          detail: (getUiLanguage() === "en" ? `Verified ${binLabel} (${ver.slice(0, 32)}) · ${latencyMs} ms` : `已校验 ${binLabel} (${ver.slice(0, 32)}) · ${latencyMs} ms`),
        };
      }

      const apiKey = settings.openaiApiKey.trim();
      const needsKey = !isLoopbackUrl(settings.openaiBaseUrl);
      if (needsKey && !apiKey) {
        return {
          ok: false,
          provider: "openai-compatible",
          latencyMs: 0,
          detail: tr("请先填写 API Key", "Enter your API key"),
        };
      }
      const { modelsUrl } = normalizeOpenAiUrls(settings.openaiBaseUrl);
      const headers: Record<string, string> = {};
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
      const res = await this.http({
        url: modelsUrl,
        method: "GET",
        headers,
        timeoutMs: 10000,
      });
      const latencyMs = Math.max(1, Date.now() - start);
      if (res.status < 200 || res.status >= 300) {
        return {
          ok: false,
          provider: "openai-compatible",
          latencyMs,
          detail: formatOpenAiHttpError(res.status, "probe"),
        };
      }
      const parsedModels = tryParseModels(res.body);
      return {
        ok: true,
        provider: "openai-compatible",
        latencyMs,
        detail: (getUiLanguage() === "en" ? `Connected to OpenAI-compatible endpoint · ${latencyMs} ms` : `OpenAI 兼容接口连通 · ${latencyMs} ms`),
        ...(parsedModels ? { models: parsedModels } : {}),
      };
    } catch (err) {
      const latencyMs = Math.max(1, Date.now() - start);
      const raw = err instanceof Error ? err.message : String(err);
      const safe = sanitizeSecretError(raw, [
        settings.hermesGatewayToken,
        settings.openaiApiKey,
      ]);
      return {
        ok: false,
        provider: settings.provider,
        latencyMs,
        detail: (getUiLanguage() === "en" ? `Connection failed · ${safe}` : `连接不可达 · ${safe}`),
      };
    }
  }

  async fetchModels(settings: AiConsoleSettings): Promise<AiModelsResult> {
    if (settings.provider === "hermes-cli") {
      return { ok: false, models: [], detail: tr("CLI 模式由本机配置文件决定模型", "CLI uses the model in the local configuration") };
    }
    try {
      let modelsUrl: string;
      const headers: Record<string, string> = {};
      if (settings.provider === "hermes-gateway") {
        modelsUrl = normalizeGatewayUrls(settings.hermesGatewayUrl).modelsUrl;
        if (settings.hermesGatewayToken.trim()) {
          headers.Authorization = `Bearer ${settings.hermesGatewayToken.trim()}`;
        }
      } else {
        const apiKey = settings.openaiApiKey.trim();
        if (!isLoopbackUrl(settings.openaiBaseUrl) && !apiKey) {
          return { ok: false, models: [], detail: tr("请先填写 API Key", "Enter your API key") };
        }
        modelsUrl = normalizeOpenAiUrls(settings.openaiBaseUrl).modelsUrl;
        if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
      }

      const res = await this.http({
        url: modelsUrl,
        method: "GET",
        headers,
        timeoutMs: 10000,
      });
      if (res.status < 200 || res.status >= 300) {
        return { ok: false, models: [], detail: formatOpenAiHttpError(res.status, "models") };
      }
      const models = tryParseModels(res.body);
      if (!models) {
        return {
          ok: false,
          models: [],
          detail: tr("返回内容不是有效 JSON 模型列表，请核对 Base URL", "Invalid JSON model list. Check the base URL."),
        };
      }
      return {
        ok: true,
        models,
        detail: formatModelsStatus(models),
      };
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      const safe = sanitizeSecretError(raw, [
        settings.hermesGatewayToken,
        settings.openaiApiKey,
      ]);
      return { ok: false, models: [], detail: (getUiLanguage() === "en" ? `Couldn’t fetch models · ${safe}` : `拉取失败 · ${safe}`) };
    }
  }

  private async sendOpenAiStyleChat(params: {
    provider: Exclude<AiProviderKind, "hermes-cli">;
    url: string;
    headers: Record<string, string>;
    bodyObj: Record<string, unknown>;
    fallbackModel: string;
    timeoutMs: number;
    request: AiChatRequest;
    startMs: number;
    errorLabel: string;
    secrets: string[];
  }): Promise<AiChatResult> {
    const sse = new SseStreamAccumulator(
      params.request.onDelta,
      params.request.onReasoningDelta,
    );
    let sawSse = false;
    let sniffBuf = "";

    const res = await this.http({
      url: params.url,
      method: "POST",
      headers: {
        ...params.headers,
        "Content-Type": "application/json",
        Accept: "text/event-stream, application/json",
      },
      body: JSON.stringify({ ...params.bodyObj, stream: true }),
      timeoutMs: params.timeoutMs,
      signal: params.request.signal,
      onChunk: (chunk, meta) => {
        if (sawSse) {
          sse.push(chunk);
          return;
        }
        sniffBuf += chunk;
        if (isSseContentType(meta.contentType) || looksLikeSseBody(sniffBuf)) {
          sawSse = true;
          sse.push(sniffBuf);
          sniffBuf = "";
        }
      },
    });

    if (res.status < 200 || res.status >= 300) {
      const safeBody = sanitizeSecretError(res.body, params.secrets).slice(0, 160);
      throw Error(`${params.errorLabel} HTTP ${res.status}: ${safeBody}`);
    }

    const isSse = sawSse || isSseContentType(res.contentType) || looksLikeSseBody(res.body);
    if (isSse) {
      if (!sawSse) sse.push(sniffBuf || res.body);
      sse.flush();
      if (sse.text.trim()) {
        return {
          text: sse.text.trim(),
          provider: params.provider,
          model: sse.model ?? params.fallbackModel,
          latencyMs: Math.max(1, Date.now() - params.startMs),
        };
      }
      if (sse.streamError) {
        throw Error(sse.streamError);
      }
    }

    const extracted = extractChatText(res.body);
    return {
      text: extracted.text,
      provider: params.provider,
      model: extracted.model ?? params.fallbackModel,
      latencyMs: Math.max(1, Date.now() - params.startMs),
    };
  }

  async sendChat(request: AiChatRequest): Promise<AiChatResult> {
    const start = Date.now();
    const { settings } = request;
    const timeoutMs = settings.timeoutSec * 1000;
    const messages = buildAiMessages(request);

    try {
      if (settings.provider === "hermes-gateway") {
        const { chatUrl } = normalizeGatewayUrls(settings.hermesGatewayUrl);
        const headers: Record<string, string> = {
          "X-Youjula-Reuse-Persona": settings.reuseHermesPersona ? "1" : "0",
        };
        if (settings.hermesGatewayToken.trim()) {
          headers.Authorization = `Bearer ${settings.hermesGatewayToken.trim()}`;
        }
        const explicitModel = settings.hermesGatewayModel.trim();
        const bodyObj: Record<string, unknown> = {
          messages,
          youjula_scope: {
            boardId: request.scope.boardId,
            scopeMode: request.scope.scopeMode,
            cardCount: request.scope.cards.length,
            imageCount: request.scope.imageCount,
            reusePersona: request.scope.reusePersona,
          },
        };
        if (explicitModel) {
          bodyObj.model = explicitModel;
        }
        return await this.sendOpenAiStyleChat({
          provider: "hermes-gateway",
          url: chatUrl,
          headers,
          bodyObj,
          fallbackModel: explicitModel || "hermes-agent",
          timeoutMs,
          request,
          startMs: start,
          errorLabel: tr("Hermes Gateway 返回", "Hermes Gateway returned"),
          secrets: [settings.hermesGatewayToken, settings.openaiApiKey],
        });
      }

      if (settings.provider === "hermes-cli") {
        const flattenContent = (content: AiMessageContent): string => {
          if (typeof content === "string") return content;
          const parts: string[] = [];
          let imgCount = 0;
          for (const part of content) {
            if (part.type === "text") parts.push(part.text);
            else if (part.type === "image_url") imgCount++;
          }
          if (imgCount > 0) {
            parts.push(
              `[附带 ${imgCount} 张画布图片；Hermes CLI 纯文本通道暂不支持直接传图，可切换 Hermes Gateway 或 OpenAI 兼容视觉接口查看原图]`,
            );
          }
          return parts.join("\n").trim();
        };
        const combinedPrompt = messages
          .map((m) => `[${m.role.toUpperCase()}]\n${flattenContent(m.content)}`)
          .join("\n\n");
        const out = await this.cli({
          commandPath: settings.hermesCliPath,
          args: ["chat", "--query-file", "-", "--oneshot", "--quiet"],
          stdinText: combinedPrompt,
          timeoutMs,
          signal: request.signal,
        });
        if (out.exitCode !== 0) {
          const safeErr = sanitizeSecretError(out.stderr, [settings.hermesGatewayToken, settings.openaiApiKey]).slice(0, 160);
          throw Error(
            (getUiLanguage() === "en" ? `Hermes CLI failed (exit ${out.exitCode ?? "unknown"}) · ${safeErr}` : `Hermes CLI 执行失败（退出码 ${out.exitCode ?? "unknown"}）：${safeErr}`),
          );
        }
        const text = out.stdout.trim();
        if (!text) throw Error(tr("Hermes CLI 未返回回复正文", "Hermes CLI returned no text"));
        return {
          text,
          provider: "hermes-cli",
          model: "hermes-cli",
          latencyMs: Math.max(1, Date.now() - start),
        };
      }

      const apiKey = settings.openaiApiKey.trim();
      if (!isLoopbackUrl(settings.openaiBaseUrl) && !apiKey) {
        throw Error(tr("OpenAI 兼容接口未配置 API Key", "Enter a key for your OpenAI-compatible endpoint"));
      }
      const { chatUrl } = normalizeOpenAiUrls(settings.openaiBaseUrl);
      const model = settings.openaiModel.trim();
      if (!model) {
        throw Error(tr("请先填写或选择模型名称", "Choose or enter a model name"));
      }
      const headers: Record<string, string> = {};
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
      return await this.sendOpenAiStyleChat({
        provider: "openai-compatible",
        url: chatUrl,
        headers,
        bodyObj: { model, messages },
        fallbackModel: model,
        timeoutMs,
        request,
        startMs: start,
        errorLabel: tr("模型接口返回", "Model endpoint returned"),
        secrets: [settings.hermesGatewayToken, settings.openaiApiKey],
      });
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") {
        throw err;
      }
      throw Error(
        sanitizeSecretError(formatTransportError(err), [settings.hermesGatewayToken, settings.openaiApiKey]),
      );
    }
  }
}
