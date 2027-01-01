import type { NodeHttpTransportLike, ProxyDirective } from "./http-proxy.ts";

/**
 * Process-wide connection reuse for link previews:
 * - a bounded TTL LRU cache of resolved proxy directives keyed by origin (Electron
 *   `resolveProxy` + env parsing per request is otherwise repeated for every hop/image);
 * - bounded keep-alive agents for plain direct requests (oEmbed JSON, preview images).
 * Both are cleared on plugin unload.
 */
const PROXY_CACHE_MAX_ENTRIES = 128;
const PROXY_CACHE_TTL_MS = 10_000;
const proxyCache = new Map<string, { directives: ProxyDirective[]; expiresAt: number }>();

function originKey(targetUrl: string): string | null {
  try {
    const u = new URL(targetUrl);
    return `${u.protocol}//${u.host}`;
  } catch {
    return null;
  }
}

const cloneDirectives = (list: ProxyDirective[]): ProxyDirective[] => list.map((d) => ({ ...d }));

export function getCachedProxyDirectives(targetUrl: string, now = Date.now()): ProxyDirective[] | null {
  const key = originKey(targetUrl);
  const hit = key ? proxyCache.get(key) : undefined;
  if (!key || !hit) return null;
  proxyCache.delete(key);
  if (hit.expiresAt <= now) return null;
  proxyCache.set(key, hit); // LRU touch
  return cloneDirectives(hit.directives);
}

export function setCachedProxyDirectives(targetUrl: string, directives: ProxyDirective[], now = Date.now()): void {
  const key = originKey(targetUrl);
  if (!key) return;
  proxyCache.delete(key);
  while (proxyCache.size >= PROXY_CACHE_MAX_ENTRIES) {
    const oldest = proxyCache.keys().next().value;
    if (oldest === undefined) break;
    proxyCache.delete(oldest);
  }
  proxyCache.set(key, { directives: cloneDirectives(directives), expiresAt: now + PROXY_CACHE_TTL_MS });
}

export function clearProxyDirectiveCache(): void {
  proxyCache.clear();
}

export function proxyDirectiveCacheSize(): number {
  return proxyCache.size;
}

interface AgentLike {
  destroy?: () => void;
}
type AgentCtor = new (opts: Record<string, unknown>) => AgentLike;

const KEEP_ALIVE_OPTIONS = { keepAlive: true, keepAliveMsecs: 10_000, maxSockets: 12, maxFreeSockets: 6 };
const agents = new Map<NodeHttpTransportLike, { http?: AgentLike; https?: AgentLike }>();

/**
 * Bounded keep-alive agent for `transport`, created once per transport/protocol.
 * Returns `false` when the transport exposes no `Agent` constructor (unit-test mocks),
 * so callers fall back to `agent: false` + `Connection: close`.
 */
export function getKeepAliveAgent(isHttps: boolean, transport: NodeHttpTransportLike): unknown {
  const Agent = (transport as { Agent?: AgentCtor }).Agent;
  if (typeof Agent !== "function") return false;
  const slot = agents.get(transport) ?? {};
  agents.set(transport, slot);
  const key = isHttps ? "https" : "http";
  try {
    slot[key] ??= new Agent({ ...KEEP_ALIVE_OPTIONS });
  } catch {
    return false;
  }
  return slot[key];
}

export function destroyHttpAgents(): void {
  for (const slot of agents.values()) {
    for (const agent of [slot.http, slot.https]) {
      try { agent?.destroy?.(); } catch { continue; }
    }
  }
  agents.clear();
}
