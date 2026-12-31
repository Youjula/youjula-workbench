import { tr, getUiLanguage, type AiProviderKind } from "../../shared/index.ts";

export function providerDisplayName(provider: AiProviderKind): string {
  if (provider === "hermes-cli") return "Hermes CLI";
  if (provider === "openai-compatible") return tr("OpenAI 兼容", "OpenAI-compatible");
  return "Hermes Gateway";
}

export function sanitizeSecretError(message: string, secrets: string[]): string {
  let out = message;
  for (const s of secrets) {
    const clean = s.trim();
    if (clean.length >= 4) {
      out = out.split(clean).join("***");
    }
  }
  return out;
}

const NETWORK_CODE_HINTS: Record<string, string> = {
  get ECONNREFUSED() { return tr("连接被拒绝", "Connection refused"); },
  get ETIMEDOUT() { return tr("连接超时", "Connection timed out"); },
  get ENOTFOUND() { return tr("域名解析失败", "DNS lookup failed"); },
  get EAI_AGAIN() { return tr("域名解析超时", "DNS lookup timed out"); },
  get ECONNRESET() { return tr("连接被中断", "Connection reset"); },
};

export function formatTransportError(err: unknown): string {
  const obj = err && typeof err === "object" ? (err as Record<string, unknown>) : null;
  const rawMsg = err instanceof Error ? err.message.trim() : typeof err === "string" ? err.trim() : "";
  if (rawMsg) return rawMsg;

  const subErrors = Array.isArray(obj?.errors) ? (obj.errors as unknown[]) : [];
  if (subErrors.length > 0) {
    const parts: string[] = [];
    for (const sub of subErrors) {
      const sObj = sub && typeof sub === "object" ? (sub as Record<string, unknown>) : null;
      const code = typeof sObj?.code === "string" ? sObj.code : "";
      const msg = sub instanceof Error ? sub.message.trim() : "";
      const label = code && NETWORK_CODE_HINTS[code] ? `${NETWORK_CODE_HINTS[code]} (${code})` : msg || code;
      if (label && !parts.includes(label)) parts.push(label);
    }
    if (parts.length > 0) {
      return (getUiLanguage() === "en" ? `Couldn’t connect · ${parts.slice(0, 2).join(", ")}. Check network and proxy settings.` : `无法连接到服务器：${parts.slice(0, 2).join("；")}（如使用代理请检查网络与代理设置）`);
    }
  }

  const code = typeof obj?.code === "string" ? obj.code.trim() : "";
  if (code) {
    const hint = NETWORK_CODE_HINTS[code];
    return hint
      ? (getUiLanguage() === "en" ? `Couldn’t connect · ${hint} (${code}). Check network and proxy settings.` : `无法连接到服务器：${hint} (${code})（如使用代理请检查网络与代理设置）`)
      : (getUiLanguage() === "en" ? `Network request failed (${code})` : `网络请求失败 (${code})`);
  }
  return tr("网络请求失败，请检查网络连接或代理设置", "Request failed. Check network and proxy settings.");
}

export function cliDisplayBasename(commandPath: string): string {
  const seg = commandPath.trim().split(/[\\/]/).filter(Boolean).pop();
  return seg || "hermes";
}

export function normalizeGatewayUrls(rawUrl: string): {
  chatUrl: string;
  modelsUrl: string;
  origin: string;
} {
  const trimmed = rawUrl.trim().replace(/\/+$/, "");
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw Error(tr("请填写有效的 http(s) Gateway 地址", "Enter a valid HTTP or HTTPS gateway URL"));
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw Error(tr("Gateway 地址仅支持 http 或 https 协议", "Gateway URL must use HTTP or HTTPS"));
  }
  const origin = parsed.origin;
  const chatUrl = /\/chat\/completions$/i.test(parsed.pathname)
    ? parsed.toString()
    : `${origin}/v1/chat/completions`;
  const modelsUrl = `${origin}/v1/models`;
  return { chatUrl, modelsUrl, origin };
}

export function normalizeOpenAiUrls(rawUrl: string): {
  chatUrl: string;
  modelsUrl: string;
} {
  const trimmed = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw Error(tr("请填写有效的 http(s) Base URL", "Enter a valid HTTP or HTTPS base URL"));
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw Error(tr("Base URL 仅支持 http 或 https 协议", "Base URL must use HTTP or HTTPS"));
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, "");
  const suffix = `${parsed.search}${parsed.hash}`;
  const chatPath = /\/chat\/completions$/i.test(cleanPath)
    ? cleanPath
    : /\/(?:v\d+(?:alpha|beta)?(?:\/openai)?|openai)$/i.test(cleanPath)
      ? `${cleanPath}/chat/completions`
      : `${cleanPath}/v1/chat/completions`;
  const modelsPath = chatPath.replace(/\/chat\/completions$/i, "/models");
  return {
    chatUrl: `${parsed.origin}${chatPath}${suffix}`,
    modelsUrl: `${parsed.origin}${modelsPath}${parsed.search}`,
  };
}

export function formatOpenAiHttpError(
  status: number,
  action: "probe" | "models",
): string {
  if (status === 401 || status === 403) {
    return (getUiLanguage() === "en" ? `Authentication failed (HTTP ${status}). Check your API key.` : `鉴权失败 (HTTP ${status}) · 请核对 ${action === "probe" ? "API Key" : "密钥"}`);
  }
  if (status === 404) {
    return tr("接口不存在 (HTTP 404) · 请核对 Base URL", "Endpoint not found (HTTP 404). Check the base URL.");
  }
  return action === "probe"
    ? (getUiLanguage() === "en" ? `Endpoint returned HTTP ${status}` : `接口返回 HTTP ${status}`)
    : (getUiLanguage() === "en" ? `Couldn’t fetch models (HTTP ${status})` : `拉取失败 (HTTP ${status})`);
}
