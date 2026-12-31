// Zero-dependency deterministic property-based testing utility.
//
// Design (Hypothesis-style "choice sequence" engine):
// - Every generator draws bounded integers from a `ChoiceSource`. While
//   generating, draws come from a seeded PRNG and are recorded in a buffer.
// - Shrinking never needs per-generator shrink functions: it mutates the
//   recorded buffer (delete chunks, zero chunks, lower individual choices)
//   and replays it. Exhausted buffers yield 0, and every generator maps 0 to
//   its simplest value, so map/filter/chain/oneOf all shrink automatically.
// - Seeds are deterministic per property name (FNV-1a) unless PROP_SEED is
//   set. Failures print the seed, run index, original and shrunk values.
//
// Environment knobs:
//   PROP_SEED=<uint32>      force a global seed (reproduce a failure)
//   PROP_RUNS=<n>           override iteration count for every property
//   PROP_SCALE=<float>      multiply each property's default iteration count
//   PROP_SHRINK_MS=<ms>     shrink time budget per failing property

import { inspect } from "node:util";

// ---------------------------------------------------------------------------
// PRNG: sfc32 seeded through splitmix32 (fast, good statistical quality).
// ---------------------------------------------------------------------------
function splitmix32(a) {
  return () => {
    a |= 0;
    a = (a + 0x9e3779b9) | 0;
    let t = a ^ (a >>> 16);
    t = Math.imul(t, 0x21f0aaad);
    t ^= t >>> 15;
    t = Math.imul(t, 0x735a2d97);
    t ^= t >>> 15;
    return t >>> 0;
  };
}

export function createRng(seed) {
  const sm = splitmix32(seed >>> 0);
  let a = sm();
  let b = sm();
  let c = sm();
  let d = sm();
  const nextU32 = () => {
    a >>>= 0;
    b >>>= 0;
    c >>>= 0;
    d >>>= 0;
    let t = (a + b) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    d = (d + 1) | 0;
    t = (t + d) | 0;
    c = (c + t) | 0;
    return t >>> 0;
  };
  for (let i = 0; i < 12; i++) nextU32();
  return {
    nextU32,
    below(n) {
      if (n <= 1) return 0;
      if (n <= 0x100000000) {
        // Rejection sampling for an unbiased draw in [0, n).
        const limit = Math.floor(0x100000000 / n) * n;
        let x;
        do x = nextU32();
        while (x >= limit);
        return x % n;
      }
      return Math.floor((nextU32() * 0x100000000 + nextU32()) % n);
    },
  };
}

export function hashSeed(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

// ---------------------------------------------------------------------------
// Choice source
// ---------------------------------------------------------------------------
class Overrun extends Error {}

export class ChoiceSource {
  constructor({ rng = null, buffer = null, maxChoices = 20000 } = {}) {
    this.rng = rng;
    this.replay = buffer;
    this.choices = [];
    this.maxChoices = maxChoices;
    this.size = 50;
  }

  /** Draw an integer in [0, n). 0 is always the simplest choice. */
  draw(n) {
    if (!(n >= 1)) throw Error(`ChoiceSource.draw(${n}) needs n >= 1`);
    if (this.choices.length >= this.maxChoices) throw new Overrun("too many choices");
    let v;
    if (this.replay) {
      const raw = this.choices.length < this.replay.length ? this.replay[this.choices.length] : 0;
      v = raw < n ? raw : raw % n;
    } else {
      v = this.rng.below(n);
    }
    this.choices.push(v);
    return v;
  }
}

// ---------------------------------------------------------------------------
// Generators
// ---------------------------------------------------------------------------
export class Gen {
  constructor(run, label = "gen") {
    this.run = run;
    this.label = label;
  }
  map(fn) {
    return new Gen((s) => fn(this.run(s)), `${this.label}.map`);
  }
  chain(fn) {
    return new Gen((s) => fn(this.run(s)).run(s), `${this.label}.chain`);
  }
  filter(pred, maxTries = 64) {
    return new Gen((s) => {
      for (let i = 0; i < maxTries; i++) {
        const v = this.run(s);
        if (pred(v)) return v;
      }
      throw new FilterExhausted(`filter on ${this.label} rejected ${maxTries} candidates`);
    }, `${this.label}.filter`);
  }
}

export class FilterExhausted extends Error {}

const asGen = (g) => (g instanceof Gen ? g : constant(g));

export function constant(value) {
  return new Gen(() => value, "constant");
}

/** Uniform integer in [min, max]; shrinks toward the value closest to 0. */
export function int(min = -1000, max = 1000) {
  if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max) || max < min) {
    throw Error(`int(${min}, ${max}) invalid range`);
  }
  return new Gen((s) => {
    const span = max - min + 1;
    if (min <= 0 && max >= 0) {
      // Zig-zag so choice 0 -> 0, 1 -> 1, 2 -> -1, ... inside the range.
      const k = s.draw(span);
      const pos = max;
      const neg = -min;
      const both = Math.min(pos, neg);
      if (k === 0) return 0;
      if (k <= 2 * both) return k % 2 === 1 ? (k + 1) / 2 : -(k / 2);
      const rest = k - 2 * both;
      return pos > neg ? both + rest : -(both + rest);
    }
    const k = s.draw(span);
    return min >= 0 ? min + k : max - k;
  }, `int(${min},${max})`);
}

/** Biased integer: favours boundary values (min, max, 0, ±1 neighbours). */
export function intEdge(min, max) {
  const edges = [...new Set([min, max, min + 1, max - 1, 0, 1, -1].filter((v) => v >= min && v <= max))];
  return frequency([
    [3, int(min, max)],
    [1, elements(edges)],
  ]);
}

export function nat(max = 1000) {
  return int(0, max);
}

export function bool() {
  return new Gen((s) => s.draw(2) === 1, "bool");
}

export function elements(values) {
  if (!values.length) throw Error("elements() needs at least one value");
  return new Gen((s) => values[s.draw(values.length)], "elements");
}

export function oneOf(...gens) {
  const gs = gens.map(asGen);
  return new Gen((s) => gs[s.draw(gs.length)].run(s), "oneOf");
}

export function frequency(pairs) {
  const total = pairs.reduce((acc, [w]) => acc + w, 0);
  const gs = pairs.map(([w, g]) => [w, asGen(g)]);
  return new Gen((s) => {
    let k = s.draw(total);
    for (const [w, g] of gs) {
      if (k < w) return g.run(s);
      k -= w;
    }
    return gs[gs.length - 1][1].run(s);
  }, "frequency");
}

export function tuple(...gens) {
  const gs = gens.map(asGen);
  return new Gen((s) => gs.map((g) => g.run(s)), "tuple");
}

export function record(shape) {
  const entries = Object.entries(shape).map(([k, g]) => [k, asGen(g)]);
  return new Gen((s) => {
    const out = {};
    for (const [k, g] of entries) out[k] = g.run(s);
    return out;
  }, "record");
}

/**
 * Variable-length array. Each extra element is preceded by a "continue" choice
 * where 0 means stop, so deleting/zeroing buffer chunks shortens the array.
 */
export function array(gen, { min = 0, max = 10 } = {}) {
  const g = asGen(gen);
  return new Gen((s) => {
    const out = [];
    while (out.length < min) out.push(g.run(s));
    const avg = Math.max(1, Math.min(max - min, 8));
    while (out.length < max) {
      // continue with probability avg/(avg+1)
      if (s.draw(avg + 1) === 0) break;
      out.push(g.run(s));
    }
    return out;
  }, "array");
}

export function uniqueArray(gen, { min = 0, max = 10, key = (v) => v } = {}) {
  return array(gen, { min: 0, max: max * 2 + min }).map((xs) => {
    const seen = new Set();
    const out = [];
    for (const x of xs) {
      const k = key(x);
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(x);
      if (out.length >= max) break;
    }
    return out;
  }).filter((xs) => xs.length >= min, 200);
}

export function option(gen) {
  return frequency([
    [1, constant(undefined)],
    [3, asGen(gen)],
  ]);
}

export function shuffle(values) {
  return new Gen((s) => {
    const out = [...values];
    for (let i = out.length - 1; i > 0; i--) {
      const j = i - s.draw(i + 1);
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  }, "shuffle");
}

export function lazy(thunk) {
  return new Gen((s) => thunk().run(s), "lazy");
}

// ---- strings & Unicode -----------------------------------------------------
export const ALPHA_LOWER = "abcdefghijklmnopqrstuvwxyz";
export const ALPHA_NUM = ALPHA_LOWER + "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

export function charFrom(alphabet) {
  const chars = [...alphabet];
  return elements(chars);
}

export function string({ alphabet = ALPHA_NUM, min = 0, max = 16, char = null } = {}) {
  const cg = char ?? charFrom(alphabet);
  return array(cg, { min, max }).map((cs) => cs.join(""));
}

// Interesting Unicode: CJK, emoji (surrogate pairs), combining marks, RTL,
// zero-width, case-expanding letters (İ, ß, ŉ), BOM, line/para separators.
const UNICODE_SPECIALS = [
  "中", "文", "画", "板", "，", "。", "！", "？", "（", "）", "【", "】", "《", "》", "、",
  "😀", "🧪", "👩‍💻", "é", "́", "ا", "ע", "​", "‍", "﻿",
  " ", " ", "İ", "ß", "ŉ", "ǰ", "ﬃ", "Σ", "ς", " ", "\t",
];

export function unicodeChar() {
  return frequency([
    [6, charFrom(ALPHA_NUM)],
    [3, elements(UNICODE_SPECIALS)],
    [2, int(0x20, 0x7e).map((c) => String.fromCharCode(c))],
    [1, int(0xa0, 0xd7ff).map((c) => String.fromCharCode(c))],
    [1, int(0x1f300, 0x1faff).map((c) => String.fromCodePoint(c))],
  ]);
}

export function unicodeString({ min = 0, max = 24 } = {}) {
  return array(unicodeChar(), { min, max }).map((cs) => cs.join(""));
}

// ---- network ---------------------------------------------------------------
export const ipv4Int = () => int(0, 0xffffffff);

export function ipv4ToString(n) {
  return [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join(".");
}

export function cidrRange(base, prefix) {
  const [a, b, c, d] = base.split(".").map(Number);
  const net = (((a << 24) | (b << 16) | (c << 8) | d) >>> 0);
  const size = prefix === 0 ? 0x100000000 : 2 ** (32 - prefix);
  const start = Math.floor(net / size) * size;
  return { start, end: start + size - 1 };
}

/** Uniform IPv4 integer inside one CIDR block (biased toward edges). */
export function ipv4InCidr(base, prefix) {
  const { start, end } = cidrRange(base, prefix);
  return frequency([
    [4, int(0, end - start).map((k) => start + k)],
    [1, elements([start, end, Math.min(end, start + 1), Math.max(start, end - 1)])],
  ]);
}

export function ipv6Groups() {
  return array(int(0, 0xffff), { min: 8, max: 8 });
}

export function ipv6GroupsToBigInt(groups) {
  return groups.reduce((acc, g) => (acc << 16n) | BigInt(g), 0n);
}

export function bigIntToIpv6Groups(v) {
  const out = [];
  for (let i = 7; i >= 0; i--) out.push(Number((v >> BigInt(i * 16)) & 0xffffn));
  return out;
}

/**
 * Render 8 IPv6 groups in a random but equivalent textual form:
 * full / compressed `::` / uppercase / leading zeros / optional embedded IPv4 tail.
 */
export function ipv6Text(groups) {
  return new Gen((s) => {
    const upper = s.draw(2) === 1;
    const pad = s.draw(3); // 0 none, 1 pad to 4, 2 one leading zero when short
    const fmt = (g) => {
      let h = g.toString(16);
      if (pad === 1) h = h.padStart(4, "0");
      else if (pad === 2 && h.length < 4) h = "0" + h;
      return upper ? h.toUpperCase() : h;
    };
    const embedV4 = s.draw(4) === 0;
    let parts = groups.map(fmt);
    let tail = "";
    if (embedV4) {
      tail = `${groups[6] >> 8}.${groups[6] & 255}.${groups[7] >> 8}.${groups[7] & 255}`;
      parts = parts.slice(0, 6);
    }
    const compress = s.draw(3);
    let text;
    if (compress === 0) {
      text = parts.join(":");
    } else {
      // Compress the longest run of zero groups (RFC 5952) or a random zero run.
      let bestStart = -1;
      let bestLen = 0;
      for (let i = 0; i < parts.length; ) {
        if (groups[i] === 0) {
          let j = i;
          while (j < parts.length && groups[j] === 0) j++;
          if (j - i > bestLen) {
            bestLen = j - i;
            bestStart = i;
          }
          i = j;
        } else i++;
      }
      if (bestLen >= 1) {
        const left = parts.slice(0, bestStart).join(":");
        const right = parts.slice(bestStart + bestLen).join(":");
        text = `${left}::${right}`;
      } else {
        text = parts.join(":");
      }
    }
    if (tail) text = text.endsWith("::") ? text + tail : text + ":" + tail;
    return text;
  }, "ipv6Text");
}

export function port() {
  return frequency([
    [3, int(1, 65535)],
    [2, elements([80, 443, 8080, 8443, 0, 1, 22, 25, 79, 81, 442, 444, 3000, 5432, 6379, 8000, 8079, 8081, 8442, 8444, 8642, 9000, 65535])],
  ]);
}

export function dnsLabel({ min = 1, max = 20 } = {}) {
  return tuple(
    charFrom(ALPHA_LOWER + "0123456789"),
    string({ alphabet: ALPHA_LOWER + "0123456789-", min: Math.max(0, min - 1), max: Math.max(0, max - 1) }),
  ).map(([a, rest]) => (a + rest).replace(/-+$/, "") || a);
}

export function publicHostname() {
  return tuple(
    array(dnsLabel({ max: 12 }), { min: 1, max: 3 }),
    elements(["com", "org", "net", "io", "cn", "dev", "app", "xyz"]),
  ).map(([labels, tld]) => [...labels, tld].join("."));
}

export function urlPath() {
  return array(string({ alphabet: ALPHA_NUM + "-._~%", min: 1, max: 8 }), { max: 4 }).map(
    (segs) => "/" + segs.join("/"),
  );
}

export function httpUrl(hostGen = publicHostname()) {
  return tuple(elements(["http", "https"]), hostGen, option(port()), urlPath(), option(string({ max: 8 }))).map(
    ([scheme, host, p, path, q]) => `${scheme}://${host}${p === undefined ? "" : `:${p}`}${path}${q ? `?q=${q}` : ""}`,
  );
}

// ---- Markdown / HTML / XSS --------------------------------------------------
export const XSS_PAYLOADS = [
  "<script>alert(1)</script>",
  "<img src=x onerror=alert(1)>",
  "<svg onload=alert(1)>",
  "<iframe src=javascript:alert(1)>",
  "<a href=\"javascript:alert(1)\">x</a>",
  "[x](javascript:alert(1))",
  "[x](JaVaScRiPt:alert(1))",
  "[x](<javascript:alert(1)>)",
  "[x](vbscript:msgbox(1))",
  "[x](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==)",
  "[x](//evil.example/x)",
  "[x](java\tscript:alert(1))",
  "[x](\u0001javascript:alert(1))",
  "<span style=\"color:red;background:url(javascript:alert(1))\">x</span>",
  "<span style=\"color:expression(alert(1))\">x</span>",
  "<mark style=\"background-color:#fff\" onclick=\"alert(1)\">x</mark>",
  "<u onmouseover=alert(1)>x</u>",
  "\"><script>alert(1)</script>",
  "'><img src=x onerror=alert(1)>",
  "<style>*{}</style>",
  "<object data=x>",
  "<embed src=x>",
  "<math><mi xlink:href=javascript:alert(1)>",
  "&lt;script&gt;",
  "<<script>script>alert(1)<</script>/script>",
  "<span style='color:#fff'>a<script>b</script></span>",
];

const MD_TOKENS = [
  "**", "*", "***", "~~", "==", "`", "``", "```", "[", "]", "(", ")", "](", "<", ">", "</", "<u>", "</u>",
  "<span style=\"color:#e11d48\">", "</span>", "<mark style=\"background-color:#bbf7d0\">", "</mark>",
  "# ", "## ", "> ", "- ", "* ", "1. ", "- [ ] ", "- [x] ", "---", "\n", "\n\n", "  ", "\\", "&", "\"", "'",
];

export function markdownToken() {
  return frequency([
    [4, charFrom(ALPHA_NUM + " ")],
    [4, elements(MD_TOKENS)],
    [2, elements(XSS_PAYLOADS)],
    [1, unicodeChar()],
    [1, httpUrl().map((u) => `[l](${u})`)],
  ]);
}

export function markdownDoc({ max = 40 } = {}) {
  return array(markdownToken(), { max }).map((ts) => ts.join(""));
}

// ---------------------------------------------------------------------------
// Runner
// ---------------------------------------------------------------------------
function envInt(name) {
  const raw = globalThis.process?.env?.[name];
  if (raw === undefined || raw === "") return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

function effectiveRuns(defaultRuns) {
  const forced = envInt("PROP_RUNS");
  if (forced !== undefined) return Math.max(1, Math.floor(forced));
  const scale = envInt("PROP_SCALE") ?? 1;
  return Math.max(1, Math.round(defaultRuns * scale));
}

function fmt(value) {
  return inspect(value, { depth: 8, breakLength: 120, maxArrayLength: 60, maxStringLength: 600 });
}

async function evaluate(predicate, value) {
  try {
    const r = await predicate(value);
    if (r === false) return { ok: false, error: Error("predicate returned false") };
    return { ok: true };
  } catch (error) {
    return { ok: false, error };
  }
}

function generateFrom(arb, source) {
  try {
    return { value: arb.run(source) };
  } catch (e) {
    if (e instanceof Overrun || e instanceof FilterExhausted) return { invalid: true, error: e };
    throw e;
  }
}

function shortlexLess(a, b) {
  if (a.length !== b.length) return a.length < b.length;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i];
  return false;
}

async function shrinkBuffer(arb, predicate, initial, { maxMs, maxAttempts }) {
  let best = initial;
  const t0 = Date.now();
  let attempts = 0;
  const budgetLeft = () => Date.now() - t0 < maxMs && attempts < maxAttempts;

  const tryCandidate = async (candidate) => {
    if (!shortlexLess(candidate, best.buffer)) return false;
    attempts++;
    const src = new ChoiceSource({ buffer: candidate });
    const gen = generateFrom(arb, src);
    if (gen.invalid) return false;
    const res = await evaluate(predicate, gen.value);
    if (res.ok) return false;
    // Keep only the consumed prefix: the canonical buffer of the new value.
    best = { buffer: src.choices.slice(), value: gen.value, error: res.error };
    return true;
  };

  let improved = true;
  while (improved && budgetLeft()) {
    improved = false;
    // 1. Delete chunks (largest first).
    for (const k of [8, 4, 2, 1]) {
      for (let i = best.buffer.length - k; i >= 0 && budgetLeft(); i--) {
        const cand = [...best.buffer.slice(0, i), ...best.buffer.slice(i + k)];
        if (await tryCandidate(cand)) {
          improved = true;
          i = Math.min(i, best.buffer.length - k + 1);
        }
      }
    }
    // 2. Zero chunks.
    for (const k of [8, 4, 2]) {
      for (let i = 0; i + k <= best.buffer.length && budgetLeft(); i++) {
        if (best.buffer.slice(i, i + k).every((x) => x === 0)) continue;
        const cand = [...best.buffer];
        for (let j = i; j < i + k; j++) cand[j] = 0;
        if (await tryCandidate(cand)) improved = true;
      }
    }
    // 3. Minimise individual choices (binary search toward 0).
    for (let i = 0; i < best.buffer.length && budgetLeft(); i++) {
      let lo = 0;
      let hi = best.buffer[i];
      if (hi === 0) continue;
      const zero = [...best.buffer];
      zero[i] = 0;
      if (await tryCandidate(zero)) {
        improved = true;
        continue;
      }
      while (lo + 1 < hi && budgetLeft()) {
        const mid = Math.floor((lo + hi) / 2);
        const cand = [...best.buffer];
        cand[i] = mid;
        if (await tryCandidate(cand)) {
          hi = best.buffer[i] ?? mid;
          improved = true;
        } else {
          lo = mid;
        }
      }
    }
    // 4. Swap adjacent choices to sort toward smaller prefixes.
    for (let i = 0; i + 1 < best.buffer.length && budgetLeft(); i++) {
      if (best.buffer[i] <= best.buffer[i + 1]) continue;
      const cand = [...best.buffer];
      [cand[i], cand[i + 1]] = [cand[i + 1], cand[i]];
      if (await tryCandidate(cand)) improved = true;
    }
  }
  return { ...best, attempts, ms: Date.now() - t0 };
}

export class PropertyFailure extends Error {
  constructor(report) {
    super(report.message);
    this.name = "PropertyFailure";
    this.report = report;
  }
}

/**
 * Run a property. `predicate` may be async; it fails by throwing or by
 * returning `false`. Returns a summary `{ name, seed, runs, discarded }`.
 */
export async function check(name, arb, predicate, options = {}) {
  const runs = effectiveRuns(options.runs ?? 100);
  const forcedSeed = envInt("PROP_SEED");
  const seed = (forcedSeed ?? options.seed ?? hashSeed(name)) >>> 0;
  const rng = createRng(seed);
  const maxDiscard = options.maxDiscard ?? runs * 5;
  let discarded = 0;
  let passed = 0;
  for (let run = 0; passed < runs; run++) {
    const src = new ChoiceSource({ rng });
    src.size = run;
    const gen = generateFrom(arb, src);
    if (gen.invalid) {
      discarded++;
      if (discarded > maxDiscard) {
        throw Error(`[prop-check] ${name}: generator discarded ${discarded} cases (seed=${seed}): ${gen.error.message}`);
      }
      continue;
    }
    const res = await evaluate(predicate, gen.value);
    if (res.ok) {
      passed++;
      continue;
    }
    const shrunk = await shrinkBuffer(arb, predicate, { buffer: src.choices.slice(), value: gen.value, error: res.error }, {
      maxMs: envInt("PROP_SHRINK_MS") ?? options.shrinkMs ?? 10000,
      maxAttempts: options.shrinkAttempts ?? 5000,
    });
    const errText = shrunk.error instanceof Error ? `${shrunk.error.name}: ${shrunk.error.message}` : String(shrunk.error);
    const message = [
      `[prop-check] Property failed: ${name}`,
      `  seed=${seed} run=${run} passedBeforeFailure=${passed} (reproduce: PROP_SEED=${seed})`,
      `  shrink: ${shrunk.attempts} attempts in ${shrunk.ms} ms, ${shrunk.buffer.length} choices`,
      `  original counterexample: ${fmt(gen.value)}`,
      `  shrunk counterexample:   ${fmt(shrunk.value)}`,
      `  failure: ${errText}`,
    ].join("\n");
    throw new PropertyFailure({
      name,
      seed,
      run,
      original: gen.value,
      counterexample: shrunk.value,
      error: shrunk.error,
      message,
    });
  }
  return { name, seed, runs, discarded };
}

/** Collect `n` deterministic samples (for self-tests and generator debugging). */
export function sample(arb, n = 10, seed = 1) {
  const rng = createRng(seed);
  const out = [];
  while (out.length < n) {
    const gen = generateFrom(arb, new ChoiceSource({ rng }));
    if (!gen.invalid) out.push(gen.value);
  }
  return out;
}

/** Find a minimal failing value without throwing (used by library self-tests). */
export async function findCounterexample(name, arb, predicate, options = {}) {
  try {
    await check(name, arb, predicate, options);
    return null;
  } catch (e) {
    if (e instanceof PropertyFailure) return e.report;
    throw e;
  }
}

export const gen = {
  constant,
  int,
  intEdge,
  nat,
  bool,
  elements,
  oneOf,
  frequency,
  tuple,
  record,
  array,
  uniqueArray,
  option,
  shuffle,
  lazy,
  charFrom,
  string,
  unicodeChar,
  unicodeString,
  ipv4Int,
  ipv4InCidr,
  ipv6Groups,
  ipv6Text,
  port,
  dnsLabel,
  publicHostname,
  urlPath,
  httpUrl,
  markdownToken,
  markdownDoc,
};
