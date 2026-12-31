// Property-based regression tests for every fixed SSRF / IP / DNS / redirect bug.
// Traceability: each test title starts with the commit SHA(s) / PATCHES.md label
// of the historical fix it generalises.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { isIP } from "node:net";
import { after, before, test } from "node:test";
import { bundleForTests, src } from "./lib/bundle-for-tests.mjs";
import { check, cidrRange, gen as g, ipv4ToString, ipv6GroupsToBigInt } from "./lib/prop-check.mjs";

let mod;
let cleanup;

before(async () => {
  const b = await bundleForTests("yj-props-ssrf-", {
    net: `
      export * from ${src("src/modules/link-preview/index.ts")};
      export { isIpLiteral, isBlockedResolvedIp } from ${src("src/modules/link-preview/ssrf.ts")};
      export { createObsidianHttpFetcher } from ${src("src/app/index.ts")};
      export { isIpHostname, formatConnectAuthority } from ${src("src/app/http-proxy.ts")};
    `,
  });
  mod = b.mods.net;
  cleanup = b.cleanup;
});

after(async () => {
  await cleanup?.();
});

// ---------------------------------------------------------------------------
// Independent reference model (IANA special-purpose registries, BigInt math,
// Node's own `net.isIP` for literal detection).
// ---------------------------------------------------------------------------
const REF_V4_BLOCKED = [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16],
  ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
].map(([b, p]) => ({ ...cidrRange(b, p), base: b, prefix: p }));

const refV4Blocked = (n) => REF_V4_BLOCKED.some((r) => n >= r.start && n <= r.end);
const refV4FakeIp = (n) => n >= cidrRange("198.18.0.0", 15).start && n <= cidrRange("198.18.0.0", 15).end;

function v6Net(text) {
  // Parse a canonical CIDR base with Node's URL (independent of the code's parser).
  const host = new URL(`http://[${text}]/`).hostname.slice(1, -1);
  const full = host.includes("::")
    ? (() => {
        const [l, r] = host.split("::");
        const L = l ? l.split(":") : [];
        const R = r ? r.split(":") : [];
        return [...L, ...Array(8 - L.length - R.length).fill("0"), ...R];
      })()
    : host.split(":");
  return full.reduce((acc, h) => (acc << 16n) | BigInt(parseInt(h, 16)), 0n);
}
const REF_V6_BLOCKED = [
  ["::", 96], ["::ffff:0:0:0", 96], ["64:ff9b::", 96], ["64:ff9b:1::", 48], ["100::", 64], ["2001::", 32],
  ["2001:db8::", 32], ["2002::", 16], ["fc00::", 7], ["fe80::", 10], ["fec0::", 10], ["ff00::", 8],
].map(([b, p]) => ({ net: v6Net(b), prefix: BigInt(p) }));

function refV6Blocked(v) {
  if (v >> 32n === 0xffffn) return refV4Blocked(Number(v & 0xffffffffn));
  return REF_V6_BLOCKED.some(({ net, prefix }) => v >> (128n - prefix) === net >> (128n - prefix));
}

/** Parse any textual IP accepted by Node into {v:4,n} | {v:6,big} using WHATWG URL normalisation. */
function refParseIp(text) {
  const kind = isIP(text);
  if (kind === 4) return { v: 4, n: text.split(".").reduce((a, o) => a * 256 + Number(o), 0) };
  if (kind === 6) return { v: 6, big: v6Net(text) };
  return null;
}

function refIpBlocked(text) {
  const p = refParseIp(text);
  if (!p) return null;
  return p.v === 4 ? refV4Blocked(p.n) : refV6Blocked(p.big);
}

function refResolvedBlocked(text) {
  const p = refParseIp(text);
  if (!p) return true;
  if (p.v === 4) return refV4Blocked(p.n) && !refV4FakeIp(p.n);
  return refV6Blocked(p.big);
}

const ALLOWED_PORTS = new Set([80, 443, 8080, 8443]);
const LOCAL_SUFFIX_RE = /\.(localhost|local|internal|lan)$/;

/** Oracle for assertPublicUrl built on WHATWG URL + the reference IP model. */
function oracleAcceptsUrl(raw) {
  if (raw.length > 2048) return false;
  let u;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return false;
  if (u.username || u.password) return false;
  const p = u.port ? Number(u.port) : u.protocol === "https:" ? 443 : 80;
  if (!ALLOWED_PORTS.has(p)) return false;
  const host = u.hostname.replace(/^\[|\]$/g, "").toLowerCase().replace(/\.+$/, "");
  if (!host || host === "localhost" || LOCAL_SUFFIX_RE.test(host)) return false;
  const blocked = refIpBlocked(host);
  return blocked === null ? true : !blocked;
}

// ---------------------------------------------------------------------------
// Generators
// ---------------------------------------------------------------------------
const anyBlockedV4 = g.oneOf(...REF_V4_BLOCKED.map((r) => g.ipv4InCidr(r.base, r.prefix)));
const v4Edges = g.elements(REF_V4_BLOCKED.flatMap((r) => [r.start - 1, r.start, r.end, r.end + 1]).filter((n) => n >= 0 && n <= 0xffffffff));
const v4Int = g.frequency([[3, g.ipv4Int()], [3, anyBlockedV4], [2, v4Edges]]);

/** Alternate IPv4 spellings that WHATWG URL normalises (decimal, hex, octal, short forms). */
const v4Spelling = (n) =>
  g.elements(["dotted", "decimal", "hex", "hexDotted", "octalDotted", "short2", "short3", "trailingDot"]).map((kind) => {
    const o = [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
    switch (kind) {
      case "decimal": return String(n);
      case "hex": return "0x" + n.toString(16);
      case "hexDotted": return o.map((x) => "0x" + x.toString(16)).join(".");
      case "octalDotted": return o.map((x) => "0" + x.toString(8)).join(".");
      case "short2": return `${o[0]}.${(n & 0xffffff) >>> 0}`;
      case "short3": return `${o[0]}.${o[1]}.${n & 0xffff}`;
      case "trailingDot": return ipv4ToString(n) + ".";
      default: return ipv4ToString(n);
    }
  });

const v6GroupsInteresting = g.frequency([
  [3, g.ipv6Groups()],
  // IPv4-mapped / compatible / NAT64 / 6to4 / Teredo / ULA / link-local / multicast prefixes
  [4, g.tuple(g.elements([
    [0, 0, 0, 0, 0, 0xffff], [0, 0, 0, 0, 0, 0], [0x64, 0xff9b, 0, 0, 0, 0], [0x2002, 0x7f00, 1, 0, 0, 0],
    [0x2001, 0, 0, 0, 0, 0], [0xfc00, 0, 0, 0, 0, 0], [0xfd12, 0x3456, 0, 0, 0, 0], [0xfe80, 0, 0, 0, 0, 0],
    [0xfebf, 0xffff, 0, 0, 0, 0], [0xff02, 0, 0, 0, 0, 0], [0x2001, 0xdb8, 0, 0, 0, 0], [0x2606, 0x4700, 0, 0, 0, 0],
    [0, 0, 0, 0, 0xffff, 0], [0x100, 0, 0, 0, 0, 0],
  ]), v4Int).map(([prefix, n]) => [...prefix, n >>> 16, n & 0xffff])],
]);

const localHost = g.tuple(
  g.elements(["localhost", "a.localhost", "printer.local", "db.internal", "nas.lan", "x.y.LOCAL", "LocalHost"]),
  g.elements(["", ".", ".."]),
).map(([h, dot]) => h + dot);

const hostVariant = g.frequency([
  [3, g.publicHostname()],
  [3, v4Int.chain((n) => v4Spelling(n))],
  [3, v6GroupsInteresting.chain((gs) => g.ipv6Text(gs)).map((t) => `[${t}]`)],
  [2, localHost],
]);

const urlVariant = g.tuple(
  g.elements(["http", "https", "HTTP", "ftp", "file", "javascript", "gopher"]),
  g.option(g.elements(["user@", "user:pass@", ":pw@"])),
  hostVariant,
  g.option(g.port()),
  g.urlPath(),
).map(([scheme, creds, host, p, path]) => `${scheme}://${creds ?? ""}${host}${p === undefined ? "" : ":" + p}${path}`);

// ---------------------------------------------------------------------------
// Properties
// ---------------------------------------------------------------------------
test("[96da12e+9bfe465] isPrivateIp(IPv4) matches the IANA reference model at every CIDR edge", async () => {
  await check("isPrivateIp v4 differential", v4Int, (n) => {
    const text = ipv4ToString(n);
    assert.equal(mod.isPrivateIp(text), refV4Blocked(n), text);
    assert.equal(mod.isIpLiteral(text), true);
  }, { runs: 1500 });
});

test("[96da12e] IPv4-mapped IPv6 (any textual form) is classified exactly like its embedded IPv4", async () => {
  const arb = g.tuple(v4Int, g.elements(["::ffff:", "0:0:0:0:0:ffff:", "::FFFF:", "0::ffff:"]), g.bool());
  await check("v4-mapped v6 classification", arb, ([n, prefix, hexTail]) => {
    const tail = hexTail ? `${(n >>> 16).toString(16)}:${(n & 0xffff).toString(16)}` : ipv4ToString(n);
    const text = prefix + tail;
    assert.equal(mod.isPrivateIp(text), refV4Blocked(n), text);
    const url = `http://[${text}]/x`;
    if (refV4Blocked(n)) assert.throws(() => mod.assertPublicUrl(url), mod.UnsafeUrlError, url);
    else assert.doesNotThrow(() => mod.assertPublicUrl(url), url);
  }, { runs: 800 });
});

test("[96da12e] IPv6 classification is invariant across equivalent spellings and matches the reference", async () => {
  const arb = v6GroupsInteresting.chain((groups) => g.tuple(g.constant(groups), g.ipv6Text(groups), g.ipv6Text(groups)));
  await check("v6 spelling invariance", arb, ([groups, a, b]) => {
    const expected = refV6Blocked(ipv6GroupsToBigInt(groups));
    assert.equal(isIP(a), 6, `generator produced invalid IPv6 ${a}`);
    assert.equal(mod.isPrivateIp(a), expected, a);
    assert.equal(mod.isPrivateIp(b), expected, b);
    assert.equal(mod.isIpLiteral(a), true, a);
  }, { runs: 1000 });
});

test("[96da12e+9bfe465] assertPublicUrl accepts exactly the reference-safe URLs (schemes, creds, ports, local names, IP spellings)", async () => {
  await check("assertPublicUrl oracle", urlVariant, (raw) => {
    const expected = oracleAcceptsUrl(raw);
    let accepted;
    try {
      const u = mod.assertPublicUrl(raw);
      accepted = u instanceof URL;
    } catch (e) {
      assert.ok(e instanceof mod.UnsafeUrlError, `non-UnsafeUrlError thrown for ${raw}: ${e}`);
      accepted = false;
    }
    assert.equal(accepted, expected, `assertPublicUrl(${JSON.stringify(raw)})`);
  }, { runs: 1500 });
});

test("[a6460b7+96da12e] URL length / long-hostname boundaries never crash and cut off exactly above 2048 chars", async () => {
  const arb = g.tuple(g.publicHostname(), g.int(-40, 40), g.array(g.dnsLabel({ min: 40, max: 63 }), { min: 0, max: 6 }));
  await check("url length boundary", arb, ([host, delta, extraLabels]) => {
    const longHost = [...extraLabels, host].join(".");
    const base = `https://${longHost}/`;
    const target = Math.max(base.length, 2048 + delta);
    const raw = base + "a".repeat(target - base.length);
    let ok = true;
    try {
      mod.assertPublicUrl(raw);
    } catch (e) {
      assert.ok(e instanceof mod.UnsafeUrlError, String(e));
      ok = false;
    }
    assert.equal(ok, raw.length <= 2048, `len=${raw.length}`);
  }, { runs: 300 });
});

test("[9bfe465+96da12e] assertPublicHost rejects iff any resolved record is non-public (TUN fake-IP 198.18/15 allowed only post-DNS)", async () => {
  const addr = g.frequency([
    [3, v4Int.map((n) => ({ address: ipv4ToString(n), family: 4 }))],
    [2, g.ipv4InCidr("198.18.0.0", 15).map((n) => ({ address: ipv4ToString(n), family: 4 }))],
    [2, v6GroupsInteresting.chain((gs) => g.ipv6Text(gs)).map((t) => ({ address: t, family: 6 }))],
  ]);
  const arb = g.tuple(g.publicHostname(), g.array(addr, { min: 1, max: 5 }));
  await check("assertPublicHost DNS answers", arb.chain(([h, as]) => g.tuple(g.constant(h), g.constant(as), g.shuffle(as))), async ([host, addrs, shuffled]) => {
    const expectBlocked = addrs.some((a) => refResolvedBlocked(a.address));
    for (const answer of [addrs, shuffled]) {
      let calls = 0;
      const lookup = async () => {
        calls++;
        return answer;
      };
      const res = await mod.assertPublicHost(host, lookup).then(() => "ok", (e) => e);
      assert.equal(calls, 1);
      if (expectBlocked) assert.ok(res instanceof mod.UnsafeUrlError, `${host} -> ${JSON.stringify(answer)} must be blocked`);
      else assert.equal(res, "ok", `${host} -> ${JSON.stringify(answer)}: ${res}`);
    }
  }, { runs: 400 });
});

test("[96da12e] DNS-literal hosts bypass DNS entirely; private literals fail closed in assertPublicHost and resolvePinnedPublicAddresses", async () => {
  const arb = g.oneOf(
    v4Int.map((n) => ipv4ToString(n)),
    v6GroupsInteresting.chain((gs) => g.ipv6Text(gs)).map((t) => t.toLowerCase()),
  ).chain((ip) => g.tuple(g.constant(ip), g.bool(), g.elements(["", "."])));
  await check("ip literal no-dns", arb, async ([ip, bracket, dot]) => {
    const hostArg = (bracket && ip.includes(":") ? `[${ip}]` : ip) + (ip.includes(":") ? "" : dot);
    let calls = 0;
    const lookup = async () => {
      calls++;
      return [{ address: "93.184.216.34", family: 4 }];
    };
    const blocked = refIpBlocked(ip);
    const r1 = await mod.assertPublicHost(hostArg, lookup).then(() => "ok", (e) => e);
    const r2 = await mod.resolvePinnedPublicAddresses(hostArg, { customLookup: lookup }).then((v) => v, (e) => e);
    assert.equal(calls, 0, `DNS must not be consulted for literal ${hostArg}`);
    if (blocked) {
      assert.ok(r1 instanceof mod.UnsafeUrlError, hostArg);
      assert.ok(r2 instanceof mod.UnsafeUrlError, hostArg);
    } else {
      assert.equal(r1, "ok");
      assert.ok(Array.isArray(r2) && r2.length === 1, String(r2));
      assert.equal(r2[0].family, ip.includes(":") ? 6 : 4);
    }
  }, { runs: 600 });
});

test("[96da12e] resolvePinnedPublicAddresses + createPinnedLookup pin only vetted public records and answer only the pinned host", async () => {
  const pubV4 = g.ipv4Int().filter((n) => !refV4Blocked(n)).map((n) => ({ address: ipv4ToString(n), family: 4 }));
  const pubV6 = g.ipv6Groups().map((gs) => [0x2606, ...gs.slice(1)]).map((gs) => ({ address: gs.map((x) => x.toString(16)).join(":"), family: 6 }));
  const rec = g.frequency([[3, pubV4], [1, pubV6], [1, v4Int.map((n) => ({ address: ipv4ToString(n), family: 4 }))]]);
  const arb = g.tuple(
    g.publicHostname(),
    g.array(rec, { min: 0, max: 5 }),
    g.elements(["", ".", ".."]),
    g.bool(),
    g.oneOf(g.constant(undefined), g.elements([4, 6]), g.record({ family: g.elements([0, 4, 6]), all: g.bool() })),
    g.option(g.publicHostname()),
  );
  await check("dns pin", arb, async ([host, records, dot, upper, lookupOpts, otherHost]) => {
    const withDup = records.length ? [...records, records[0]] : records;
    const res = await mod.resolvePinnedPublicAddresses(host, { customLookup: async () => withDup }).then((v) => v, (e) => e);
    const anyBlocked = withDup.some((r) => refResolvedBlocked(r.address));
    if (withDup.length === 0 || anyBlocked) {
      assert.ok(res instanceof mod.UnsafeUrlError, `${host} ${JSON.stringify(withDup)} must fail closed, got ${JSON.stringify(res)}`);
      return;
    }
    assert.ok(Array.isArray(res), String(res));
    const uniq = new Set(res.map((r) => r.address));
    assert.equal(uniq.size, res.length, "pinned list must be de-duplicated");
    for (const r of res) {
      assert.equal(refResolvedBlocked(r.address), false);
      assert.equal(r.family, r.address.includes(":") ? 6 : 4);
      assert.ok(withDup.some((w) => w.address.toLowerCase() === r.address));
    }
    const lookup = mod.createPinnedLookup(upper ? host.toUpperCase() + dot : host + dot, res);
    const ask = (h, opts) =>
      new Promise((resolve) => {
        const cb = (err, address, family) => resolve({ err, address, family });
        if (opts === undefined) lookup(h, cb);
        else lookup(h, opts, cb);
      });
    const same = await ask(host, lookupOpts);
    const fam = typeof lookupOpts === "number" ? lookupOpts : lookupOpts?.family;
    const candidates = fam === 4 || fam === 6 ? res.filter((r) => r.family === fam) : res;
    if (candidates.length === 0) {
      assert.match(String(same.err), /ENOTFOUND/);
    } else if (typeof lookupOpts === "object" && lookupOpts.all) {
      assert.equal(same.err, null);
      assert.deepEqual(same.address, candidates);
    } else {
      assert.equal(same.err, null);
      assert.equal(same.address, candidates[0].address);
    }
    if (otherHost && otherHost !== host) {
      const other = await ask(otherHost, lookupOpts);
      assert.ok(other.err instanceof mod.UnsafeUrlError, `pinned lookup must refuse foreign host ${otherHost}`);
    }
  }, { runs: 500 });
});

test("[9bfe465] redirect Cookie/Referer are forwarded iff the redirect stays same-origin", async () => {
  const origin = g.tuple(g.elements(["http", "https", "HTTP"]), g.elements(["a.example", "A.Example", "b.example", "a.example."]), g.option(g.elements([80, 443, 8080, 8443])));
  const url = g.tuple(origin, g.urlPath()).map(([[s, h, p], path]) => `${s}://${h}${p === undefined ? "" : ":" + p}${path}`);
  await check("redirect credential scoping", g.tuple(url, url, g.string({ min: 1, max: 12 })), ([from, to, secret]) => {
    const same = new URL(from).origin === new URL(to).origin;
    assert.equal(mod.resolveRedirectCookie(from, to, secret), same ? secret : undefined, `${from} -> ${to}`);
    assert.equal(mod.resolveRedirectReferer(from, to, secret), same ? secret : undefined, `${from} -> ${to}`);
    assert.equal(mod.resolveRedirectCookie(from, "not a url", secret), undefined);
  }, { runs: 600 });
});

// ---- end-to-end redirect chains through the Node transport -----------------
function makeMockTransport(responder) {
  return {
    request(options, cb) {
      const req = new EventEmitter();
      req.end = () => {
        queueMicrotask(async () => {
          try {
            await responder(options, (status, headers, body = "") => {
              const res = new EventEmitter();
              res.statusCode = status;
              res.headers = headers;
              res.destroy = () => {};
              res.pipe = (d) => d;
              cb?.(res);
              queueMicrotask(() => {
                if (body) res.emit("data", Buffer.from(body));
                res.emit("end");
              });
            });
          } catch (err) {
            req.emit("error", err);
          }
        });
      };
      req.destroy = () => {};
      req.setTimeout = () => {};
      return req;
    },
  };
}

test("[96da12e+9bfe465] Node fetcher never connects to an unsafe redirect hop, pins DNS per hop, and scopes Cookie by origin", async () => {
  // Hop target kinds: public DNS host, rebinding DNS host (resolves private), private literal, bad port, same-origin path.
  const hop = g.frequency([
    [4, g.tuple(g.constant("public"), g.int(1, 9))],
    [2, g.tuple(g.constant("same"), g.int(1, 9))],
    [1, g.tuple(g.constant("rebind"), g.int(1, 9))],
    [1, g.tuple(g.constant("literal"), anyBlockedV4)],
    [1, g.tuple(g.constant("badport"), g.int(1, 9))],
  ]);
  const arb = g.tuple(g.array(hop, { min: 0, max: 7 }), g.bool());
  await check("fetcher redirect chain", arb, async ([hops, withCookie]) => {
    const startUrl = "https://start.example/p0";
    const targets = hops.map(([kind, k], i) => {
      switch (kind) {
        case "public": return `https://pub${k}.example/p${i + 1}`;
        case "same": return `/same${i + 1}`;
        case "rebind": return `https://rebind${k}.example/p${i + 1}`;
        case "literal": return `http://${ipv4ToString(k)}/p${i + 1}`;
        default: return `https://pub${k}.example:2375/p${i + 1}`;
      }
    });
    const requests = [];
    let hopIndex = 0;
    const responder = (options, reply) => {
      requests.push(options);
      const i = hopIndex++;
      if (i < targets.length) reply(302, { location: targets[i] });
      else reply(200, { "content-type": "text/plain" }, "ok");
    };
    const transport = makeMockTransport(responder);
    const fetcher = mod.createObsidianHttpFetcher(undefined, {
      proxyOverrides: { resolveElectronProxy: () => "DIRECT", env: {} },
      dnsLookup: async (host) => (host.startsWith("rebind") ? [{ address: "10.0.0.7", family: 4 }] : [{ address: "93.184.216.34", family: 4 }]),
      nodeModules: { http: transport, https: transport, zlib: null },
    });
    const res = await fetcher(startUrl, {
      accept: "text/plain",
      timeoutMs: 3000,
      maxBytes: 4096,
      ...(withCookie ? { cookie: "sid=SECRET" } : {}),
    }).then((v) => v, (e) => e);

    // Model: walk the chain until the first unsafe target or the 5-redirect cap.
    let cur = new URL(startUrl);
    let cookieAlive = withCookie;
    const expectedHosts = [cur.hostname];
    const expectedCookie = [cookieAlive];
    let expectError = null;
    for (let i = 0; i < targets.length; i++) {
      if (i >= 5) {
        expectError = /重定向次数过多/;
        break;
      }
      const next = new URL(targets[i], cur);
      const kind = hops[i][0];
      if (kind === "literal" || kind === "badport" || kind === "rebind") {
        expectError = "unsafe";
        break;
      }
      if (next.origin !== cur.origin) cookieAlive = false;
      cur = next;
      expectedHosts.push(cur.hostname);
      expectedCookie.push(cookieAlive);
    }
    assert.deepEqual(requests.map((o) => o.hostname), expectedHosts, "only vetted hops may be connected");
    for (let i = 0; i < requests.length; i++) {
      const o = requests[i];
      assert.equal(typeof o.lookup, "function", "direct hops must carry a pinned lookup");
      assert.equal(o.servername, o.hostname, "TLS SNI must match the vetted hostname");
      assert.equal(o.headers.Host, o.hostname);
      assert.equal(Boolean(o.headers.Cookie), expectedCookie[i], `cookie scoping at hop ${i}`);
    }
    if (expectError === "unsafe") assert.ok(res instanceof mod.UnsafeUrlError, `expected UnsafeUrlError, got ${res}`);
    else if (expectError) assert.match(String(res), expectError);
    else {
      assert.ok(!(res instanceof Error), String(res));
      assert.equal(res.url, cur.href);
    }
  }, { runs: 150 });
});
