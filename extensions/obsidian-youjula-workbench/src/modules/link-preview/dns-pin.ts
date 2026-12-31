/**
 * Pure TypeScript DNS pinning helpers: resolves public IPs uncached, rejects
 * mixed private/loopback/invalid results fail-closed, and pins connections
 * via Node's `lookup` hook to prevent DNS rebinding (TOCTOU) attacks.
 */
import {
  UnsafeUrlError,
  isBlockedResolvedIp,
  isIpLiteral,
  isPrivateIp,
  raceWithAbortAndTimeout,
  resolvePublicAddresses,
  type AssertPublicHostOptions,
  type PublicHostLookup,
} from "./ssrf.ts";

export interface PinnedAddress {
  address: string;
  family: 4 | 6;
}

export type NodeLookupOptions =
  | number
  | { family?: number; all?: boolean; hints?: number; verbatim?: boolean };

export type NodeLookupCallback = (
  err: Error | null,
  address?: string | PinnedAddress[],
  family?: number,
) => void;

export type NodePinnedLookup = (
  hostname: string,
  optionsOrCb: NodeLookupOptions | NodeLookupCallback,
  maybeCb?: NodeLookupCallback,
) => void;

function normalizeLookupHost(hostname: string): string {
  return hostname
    .replace(/^\[|\]$/g, "")
    .split("%")[0]
    .trim()
    .toLowerCase()
    .replace(/\.+$/, "");
}

export async function resolvePinnedPublicAddresses(
  hostname: string,
  opts?: AssertPublicHostOptions & { customLookup?: PublicHostLookup },
): Promise<PinnedAddress[]> {
  if (opts?.signal?.aborted) {
    throw Error("请求已取消");
  }

  const cleanHost = normalizeLookupHost(hostname);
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
    return [{ address: cleanHost, family: cleanHost.includes(":") ? 6 : 4 }];
  }

  if (opts?.timeoutMs !== undefined && opts.timeoutMs <= 0) {
    throw Error("DNS 解析超时");
  }

  const addresses = await raceWithAbortAndTimeout(
    resolvePublicAddresses(cleanHost, opts?.customLookup),
    opts,
  );
  if (!addresses || addresses.length === 0) {
    throw new UnsafeUrlError("DNS 解析不可用或未返回有效地址");
  }

  const bad = addresses.find((a) => isBlockedResolvedIp(a.address));
  if (bad) {
    throw new UnsafeUrlError(
      `host resolves to a non-public address (${bad.address})`,
    );
  }

  const seen = new Set<string>();
  const pinned: PinnedAddress[] = [];
  for (const a of addresses) {
    const cleanAddr = normalizeLookupHost(a.address);
    if (!cleanAddr || seen.has(cleanAddr)) continue;
    seen.add(cleanAddr);
    pinned.push({
      address: cleanAddr,
      family: a.family === 6 || cleanAddr.includes(":") ? 6 : 4,
    });
  }
  if (pinned.length === 0) {
    throw new UnsafeUrlError("DNS 解析不可用或未返回有效地址");
  }
  return pinned;
}

export function createPinnedLookup(
  expectedHost: string,
  addresses: readonly PinnedAddress[],
): NodePinnedLookup {
  const expectedClean = normalizeLookupHost(expectedHost);
  const pinnedList = addresses.map((a) => ({
    address: a.address,
    family: a.family,
  }));

  return (hostname, optionsOrCb, maybeCb) => {
    const cb =
      typeof optionsOrCb === "function" ? optionsOrCb : maybeCb;
    if (typeof cb !== "function") return;

    const opts = typeof optionsOrCb === "function" ? undefined : optionsOrCb;
    const requestedFamily =
      typeof opts === "number" ? opts : opts?.family;
    const wantAll = typeof opts === "object" && opts !== null && Boolean(opts.all);

    const requestedHost = normalizeLookupHost(hostname);
    if (!requestedHost || requestedHost !== expectedClean) {
      queueMicrotask(() =>
        cb(new UnsafeUrlError(`pinned DNS host mismatch: ${hostname}`)),
      );
      return;
    }

    const filtered =
      requestedFamily === 4 || requestedFamily === 6
        ? pinnedList.filter((a) => a.family === requestedFamily)
        : pinnedList;

    if (filtered.length === 0) {
      const err = Object.assign(
        Error(`ENOTFOUND pinned family mismatch (${expectedClean})`),
        { code: "ENOTFOUND" },
      );
      queueMicrotask(() => cb(err));
      return;
    }

    if (wantAll) {
      const allCopy = filtered.map((a) => ({
        address: a.address,
        family: a.family,
      }));
      queueMicrotask(() => cb(null, allCopy));
      return;
    }

    const first = filtered[0];
    queueMicrotask(() => cb(null, first.address, first.family));
  };
}
