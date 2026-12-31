/**
 * Pure TypeScript URL, IP, and DNS SSRF guards plus charset-aware body decoding
 * for Obsidian desktop and Node test environments.
 */

export class UnsafeUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsafeUrlError";
  }
}

const ALLOWED_PORTS = new Set([80, 443, 8080, 8443]);

const IPV4_BLOCKED: ReadonlyArray<readonly [string, number]> = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
];

const IPV6_BLOCKED: ReadonlyArray<readonly [string, number]> = [
  ["::", 96],
  ["::ffff:0:0:0", 96],
  ["64:ff9b::", 96],
  ["64:ff9b:1::", 48],
  ["100::", 64],
  ["2001::", 32],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["fc00::", 7],
  ["fe80::", 10],
  ["fec0::", 10],
  ["ff00::", 8],
];

function parseIpv4(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    if (part.length > 1 && part.startsWith("0")) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    value = ((value << 8) | n) >>> 0;
  }
  return value;
}

/** Parses to eight 16-bit groups (same acceptance rules as the former BigInt parser). */
function parseIpv6(ip: string): number[] | null {
  let addr = ip.toLowerCase();
  const lastColon = addr.lastIndexOf(":");
  if (lastColon >= 0 && addr.includes(".")) {
    const v4 = parseIpv4(addr.slice(lastColon + 1));
    if (v4 === null) return null;
    const hi = ((v4 >>> 16) & 0xffff).toString(16);
    const lo = (v4 & 0xffff).toString(16);
    addr = addr.slice(0, lastColon + 1) + `${hi}:${lo}`;
  }
  const dbl = addr.split("::");
  if (dbl.length > 2) return null;
  let groups: string[];
  if (dbl.length === 2) {
    const left = dbl[0] ? dbl[0].split(":") : [];
    const right = dbl[1] ? dbl[1].split(":") : [];
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    groups = [...left, ...Array<string>(missing).fill("0"), ...right];
  } else {
    groups = addr.split(":");
    if (groups.length !== 8) return null;
  }

  const out: number[] = [];
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    out.push(Number.parseInt(g, 16));
  }
  return out;
}

// CIDR tables parsed once at load (was: re-parsed, with BigInt math, on every check).
// IPv6 prefixes compare the top `prefix` bits group-wise: same result as `(v >> s) === (n >> s)`.
type Ipv4Cidr = { mask: number; netMasked: number };
type Ipv6Cidr = { net: number[]; full: number; remMask: number };
function compileIpv4Cidr(cidrIp: string, prefix: number): Ipv4Cidr {
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return { mask, netMasked: parseIpv4(cidrIp)! & mask };
}
const IPV4_BLOCKED_CIDRS = IPV4_BLOCKED.map(([net, prefix]) => compileIpv4Cidr(net, prefix));
const IPV6_BLOCKED_CIDRS: Ipv6Cidr[] = IPV6_BLOCKED.map(([net, prefix]) => ({
  net: parseIpv6(net)!,
  full: prefix >> 4,
  remMask: prefix & 15 ? (0xffff << (16 - (prefix & 15))) & 0xffff : 0,
}));
const TUN_FAKE_IP_CIDR = compileIpv4Cidr("198.18.0.0", 15);
const ipv4InCidr = (val: number, c: Ipv4Cidr) => (val & c.mask) === c.netMasked;
function ipv6InCidr(g: number[], c: Ipv6Cidr): boolean {
  for (let i = 0; i < c.full; i++) if (g[i] !== c.net[i]) return false;
  return !c.remMask || (g[c.full] & c.remMask) === (c.net[c.full] & c.remMask);
}

export function isIpLiteral(host: string): boolean {
  const clean = host.split("%")[0];
  return parseIpv4(clean) !== null || parseIpv6(clean) !== null;
}

export function isPrivateIp(ip: string): boolean {
  const clean = String(ip).split("%")[0].trim();
  const v4 = parseIpv4(clean);
  if (v4 !== null) {
    return IPV4_BLOCKED_CIDRS.some((cidr) => ipv4InCidr(v4, cidr));
  }
  const v6 = parseIpv6(clean);
  if (v6 !== null) {
    // Check IPv4-mapped IPv6 (::ffff:0:0/96) against IPv4 blocked ranges.
    if (!v6[0] && !v6[1] && !v6[2] && !v6[3] && !v6[4] && v6[5] === 0xffff) {
      const mappedV4 = ((v6[6] << 16) | v6[7]) >>> 0;
      return IPV4_BLOCKED_CIDRS.some((cidr) => ipv4InCidr(mappedV4, cidr));
    }
    return IPV6_BLOCKED_CIDRS.some((cidr) => ipv6InCidr(v6, cidr));
  }
  return true;
}

/** Allows TUN Fake-IP 198.18.0.0/15 only after domain resolution; direct IP literals stay blocked. */
export function isBlockedResolvedIp(ip: string): boolean {
  if (!isPrivateIp(ip)) return false;
  const v4 = parseIpv4(String(ip).split("%")[0].trim());
  return v4 === null || !ipv4InCidr(v4, TUN_FAKE_IP_CIDR);
}

export function assertPublicUrl(raw: string): URL {
  if (typeof raw !== "string" || raw.length > 2048) {
    throw new UnsafeUrlError("invalid url");
  }
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new UnsafeUrlError("invalid url");
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    throw new UnsafeUrlError("only http/https allowed");
  }
  if (u.username || u.password) {
    throw new UnsafeUrlError("credentials in url not allowed");
  }

  const port = u.port ? Number(u.port) : u.protocol === "https:" ? 443 : 80;
  if (!ALLOWED_PORTS.has(port)) {
    throw new UnsafeUrlError(`port ${port} not allowed`);
  }

  const host = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const cleanHost = host.replace(/\.+$/, "");
  if (
    !cleanHost ||
    cleanHost === "localhost" ||
    /\.(localhost|local|internal|lan)$/.test(cleanHost)
  ) {
    throw new UnsafeUrlError("local hostname not allowed");
  }
  if (isIpLiteral(cleanHost) && isPrivateIp(cleanHost)) {
    throw new UnsafeUrlError("non-public address not allowed");
  }
  return u;
}

const DNS_CACHE_TTL_MS = 30_000;
const MAX_DNS_CACHE_ENTRIES = 256;

export type PublicHostLookup = (
  hostname: string,
) => Promise<Array<{ address: string; family: number }>>;

export interface AssertPublicHostOptions { signal?: AbortSignal; timeoutMs?: number; url?: string; }

interface DnsCacheEntry { allowed: boolean; errorMessage?: string; expiresAt: number; }
interface DnsInflightEntry { promise: Promise<void>; liveWaiters: number; }

const dnsCache = new Map<string, DnsCacheEntry>();
const dnsInflight = new Map<string, DnsInflightEntry>();
let latin1Decoder: TextDecoder | null = null;

function setDnsCache(host: string, entry: DnsCacheEntry): void {
  if (dnsCache.has(host)) {
    dnsCache.delete(host);
  } else if (dnsCache.size >= MAX_DNS_CACHE_ENTRIES) {
    const oldest = dnsCache.keys().next().value;
    if (oldest !== undefined) dnsCache.delete(oldest);
  }
  dnsCache.set(host, entry);
}

interface DnsLookupModule {
  promises?: {
    lookup: (
      hostname: string,
      opts: { all: true },
    ) => Promise<Array<{ address: string; family: number }>>;
  };
  lookup?: (
    hostname: string,
    opts: { all: true },
    cb: (err: Error | null, addresses: Array<{ address: string; family: number }>) => void,
  ) => void;
}

function getDnsModule(): DnsLookupModule | null {
  const proc = (
    globalThis as {
      process?: { getBuiltinModule?: (id: string) => unknown };
    }
  ).process;
  const builtin = (proc?.getBuiltinModule?.("dns") ??
    proc?.getBuiltinModule?.("node:dns")) as DnsLookupModule | undefined;
  if (builtin) return builtin;

  const builtinPromises = (proc?.getBuiltinModule?.("dns/promises") ??
    proc?.getBuiltinModule?.("node:dns/promises")) as
    | DnsLookupModule["promises"]
    | undefined;
  if (builtinPromises?.lookup) {
    return { promises: builtinPromises };
  }

  const req = (globalThis as { require?: (id: string) => unknown }).require;
  if (typeof req === "function") {
    try {
      return req("dns") as DnsLookupModule;
    } catch {
      try {
        return req("node:dns") as DnsLookupModule;
      } catch {
        return null;
      }
    }
  }
  return null;
}

export async function resolvePublicAddresses(
  host: string,
  customLookup?: PublicHostLookup,
): Promise<Array<{ address: string; family: number }> | null> {
  if (customLookup) {
    return customLookup(host);
  }
  const dns = getDnsModule();
  if (!dns) return null;

  if (dns.promises?.lookup) {
    return dns.promises.lookup(host, { all: true });
  }
  if (dns.lookup) {
    return new Promise((resolve, reject) => {
      dns.lookup!(host, { all: true }, (err, res) => {
        if (err) reject(err);
        else resolve(res);
      });
    });
  }
  return null;
}

export async function raceWithAbortAndTimeout<T>(
  promise: Promise<T>,
  opts?: AssertPublicHostOptions,
): Promise<T> {
  if (opts?.signal?.aborted) {
    throw Error("请求已取消");
  }
  const hasTimeout = opts?.timeoutMs !== undefined;
  if (hasTimeout && Number.isFinite(opts.timeoutMs) && opts.timeoutMs! <= 0) {
    void promise.catch(() => {});
    throw Error("DNS 解析超时");
  }
  const finiteTimeout =
    hasTimeout && Number.isFinite(opts.timeoutMs) && opts.timeoutMs! > 0;
  if (!opts?.signal && !finiteTimeout) {
    return promise;
  }

  void promise.catch(() => {});
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  try {
    const guards: Promise<never>[] = [];
    if (finiteTimeout) {
      guards.push(
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(Error("DNS 解析超时")), opts!.timeoutMs);
        }),
      );
    }
    if (opts?.signal) {
      guards.push(
        new Promise<never>((_, reject) => {
          onAbort = () => reject(Error("请求已取消"));
          opts.signal!.addEventListener("abort", onAbort, { once: true });
        }),
      );
    }
    return await Promise.race([promise, ...guards]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (onAbort && opts?.signal) {
      opts.signal.removeEventListener("abort", onAbort);
    }
  }
}

export async function assertPublicHost(
  hostname: string,
  opts?: AssertPublicHostOptions,
): Promise<void>;
export async function assertPublicHost(
  hostname: string,
  customLookup?: PublicHostLookup,
  opts?: AssertPublicHostOptions,
): Promise<void>;
export async function assertPublicHost(
  hostname: string,
  lookupOrOpts?: PublicHostLookup | AssertPublicHostOptions,
  maybeOpts?: AssertPublicHostOptions,
): Promise<void> {
  const customLookup =
    typeof lookupOrOpts === "function" ? lookupOrOpts : undefined;
  const opts =
    typeof lookupOrOpts === "function" || lookupOrOpts === undefined
      ? maybeOpts
      : lookupOrOpts;

  if (opts?.signal?.aborted) {
    throw Error("请求已取消");
  }

  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const cleanHost = host.replace(/\.+$/, "");
  if (
    !cleanHost ||
    cleanHost === "localhost" ||
    /\.(localhost|local|internal|lan)$/.test(cleanHost)
  ) {
    throw new UnsafeUrlError("local hostname not allowed");
  }
  if (isIpLiteral(cleanHost)) {
    if (isPrivateIp(cleanHost)) {
      throw new UnsafeUrlError("non-public address not allowed");
    }
    return;
  }

  if (customLookup) {
    if (opts?.timeoutMs !== undefined && opts.timeoutMs <= 0) {
      throw Error("DNS 解析超时");
    }
    const addresses = await raceWithAbortAndTimeout(
      resolvePublicAddresses(cleanHost, customLookup),
      opts,
    );
    const bad = addresses?.find((a) => isBlockedResolvedIp(a.address));
    if (bad) {
      throw new UnsafeUrlError(
        `host resolves to a non-public address (${bad.address})`,
      );
    }
    return;
  }

  const cached = dnsCache.get(cleanHost);
  if (cached) {
    if (cached.expiresAt > Date.now()) {
      dnsCache.delete(cleanHost);
      dnsCache.set(cleanHost, cached);
      if (!cached.allowed) {
        throw new UnsafeUrlError(
          cached.errorMessage ?? "non-public address not allowed",
        );
      }
      return;
    }
    dnsCache.delete(cleanHost);
  }

  if (opts?.timeoutMs !== undefined && opts.timeoutMs <= 0) {
    throw Error("DNS 解析超时");
  }

  let entry = dnsInflight.get(cleanHost);
  if (!entry) {
    const newEntry: DnsInflightEntry = {
      promise: Promise.resolve(),
      liveWaiters: 0,
    };
    const job = (async () => {
      const addresses = await resolvePublicAddresses(cleanHost);
      if (!addresses) return;
      const shouldCache = newEntry.liveWaiters > 0;
      const bad = addresses.find((a) => isBlockedResolvedIp(a.address));
      if (bad) {
        const message = `host resolves to a non-public address (${bad.address})`;
        if (shouldCache) {
          setDnsCache(cleanHost, {
            allowed: false,
            errorMessage: message,
            expiresAt: Date.now() + DNS_CACHE_TTL_MS,
          });
        }
        throw new UnsafeUrlError(message);
      }
      if (shouldCache) {
        setDnsCache(cleanHost, {
          allowed: true,
          expiresAt: Date.now() + DNS_CACHE_TTL_MS,
        });
      }
    })().finally(() => {
      if (dnsInflight.get(cleanHost) === newEntry) {
        dnsInflight.delete(cleanHost);
      }
    });
    void job.catch(() => {});
    newEntry.promise = job;
    dnsInflight.set(cleanHost, newEntry);
    entry = newEntry;
  }

  entry.liveWaiters++;
  try {
    await raceWithAbortAndTimeout(entry.promise, opts);
  } finally {
    entry.liveWaiters = Math.max(0, entry.liveWaiters - 1);
  }
}

function decodeLatin1Head(headBytes: Uint8Array): string {
  try {
    latin1Decoder ??= new TextDecoder("latin1");
    return latin1Decoder.decode(headBytes);
  } catch {
    return String.fromCharCode(...headBytes);
  }
}

export function resolveRedirectReferer(
  fromUrl: string,
  toUrl: string,
  referer?: string,
): string | undefined {
  if (!referer) return undefined;
  try {
    return new URL(fromUrl).origin === new URL(toUrl).origin ? referer : undefined;
  } catch {
    return undefined;
  }
}

export function resolveRedirectCookie(
  fromUrl: string,
  toUrl: string,
  cookie?: string,
): string | undefined {
  if (!cookie) return undefined;
  try {
    return new URL(fromUrl).origin === new URL(toUrl).origin ? cookie : undefined;
  } catch {
    return undefined;
  }
}

export function decodeBody(bytes: Uint8Array, contentType?: string): string {
  let label = /charset=["']?([\w-]+)/i.exec(contentType || "")?.[1];
  if (!label) {
    const headBytes = bytes.subarray(0, Math.min(4096, bytes.length));
    const headLatin1 = decodeLatin1Head(headBytes);
    label = /<meta[^>]+charset=["']?([\w-]+)/i.exec(headLatin1)?.[1];
  }
  try {
    return new TextDecoder(label || "utf-8").decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}
