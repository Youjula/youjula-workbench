// Self-tests for tests/lib/prop-check.mjs: determinism, generator ranges, and
// that automatic buffer shrinking reaches minimal counterexamples.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  PropertyFailure,
  check,
  createRng,
  findCounterexample,
  gen as g,
  sample,
} from "./lib/prop-check.mjs";

test("prop-check: seeded PRNG and generators are fully deterministic", () => {
  const a = createRng(42);
  const b = createRng(42);
  for (let i = 0; i < 100; i++) assert.equal(a.nextU32(), b.nextU32());
  const arb = g.tuple(g.int(-50, 50), g.unicodeString({ max: 6 }), g.array(g.bool(), { max: 5 }));
  assert.deepEqual(sample(arb, 25, 7), sample(arb, 25, 7));
  assert.notDeepEqual(sample(arb, 25, 7), sample(arb, 25, 8));
});

test("prop-check: int/array/ipv4InCidr respect their bounds", async () => {
  await check("int bounds", g.tuple(g.int(-7, 300), g.int(5, 9), g.int(-9, -5)), ([a, b, c]) =>
    a >= -7 && a <= 300 && b >= 5 && b <= 9 && c >= -9 && c <= -5, { runs: 500 });
  await check("array bounds", g.array(g.nat(3), { min: 2, max: 6 }), (xs) => xs.length >= 2 && xs.length <= 6, { runs: 300 });
  await check("cidr bounds", g.ipv4InCidr("172.16.0.0", 12), (n) => n >= 0xac100000 && n <= 0xac1fffff, { runs: 300 });
});

test("prop-check: shrinking finds minimal integer and list counterexamples", async () => {
  const r1 = await findCounterexample("ints below 1000", g.int(0, 100000), (n) => n < 1000, { runs: 500 });
  assert.ok(r1);
  assert.equal(r1.counterexample, 1000);

  const r2 = await findCounterexample("no list contains a 7", g.array(g.int(0, 20), { max: 30 }), (xs) => !xs.includes(7), { runs: 500 });
  assert.ok(r2);
  assert.deepEqual(r2.counterexample, [7]);

  const r3 = await findCounterexample(
    "string never contains 'ab'",
    g.string({ alphabet: "abc", max: 30 }),
    (s) => !s.includes("ab"),
    { runs: 500 },
  );
  assert.ok(r3);
  assert.equal(r3.counterexample, "ab");
});

test("prop-check: failure report carries seed, shrunk value, and reproduces with the same seed", async () => {
  let failure;
  try {
    await check("sum stays small", g.array(g.int(0, 50), { max: 12 }), (xs) => xs.reduce((a, b) => a + b, 0) < 60, { runs: 300 });
  } catch (e) {
    failure = e;
  }
  assert.ok(failure instanceof PropertyFailure);
  assert.match(failure.message, /seed=\d+/);
  assert.match(failure.message, /shrunk counterexample/);
  const sum = failure.report.counterexample.reduce((a, b) => a + b, 0);
  assert.equal(sum, 60, `minimal failing sum must be exactly 60, got ${JSON.stringify(failure.report.counterexample)}`);
  const again = await findCounterexample("sum stays small", g.array(g.int(0, 50), { max: 12 }), (xs) => xs.reduce((a, b) => a + b, 0) < 60, {
    runs: 300,
    seed: failure.report.seed,
  });
  assert.deepEqual(again.original, failure.report.original);
});
