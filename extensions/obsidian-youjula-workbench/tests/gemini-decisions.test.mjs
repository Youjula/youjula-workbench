import http from "node:http";
import net from "node:net";
import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = process.cwd();
const outFile = join(tmpdir(), `yj-gemini-decisions-test-${Date.now()}.mjs`);

await build({
  stdin: {
    contents: `
      export * from ${JSON.stringify(join(root, "src/modules/console/gemini-decisions.ts"))};
      export { formatTransportError } from ${JSON.stringify(join(root, "src/modules/console/error-redaction.ts"))};
      export { createProxyAwareAiHttpTransport } from ${JSON.stringify(join(root, "src/app/ai-proxy-transport.ts"))};
      export { DEFAULT_AI_SETTINGS, normalizeSettings } from ${JSON.stringify(join(root, "src/shared/index.ts"))};
    `,
    resolveDir: root,
    loader: "ts",
  },
  bundle: true,
  platform: "node",
  format: "esm",
  outfile: outFile,
  plugins: [
    {
      name: "mock-obsidian",
      setup(b) {
        b.onResolve({ filter: /^obsidian$/ }, () => ({ path: "obsidian", namespace: "mock-obs" }));
        b.onLoad({ filter: /.*/, namespace: "mock-obs" }, () => ({
          contents: "export const requestUrl = async () => ({ status: 0, text: '', headers: {} });",
          loader: "js",
        }));
      },
    },
  ],
});

const mod = await import(pathToFileURL(outFile).href);
test.after(async () => {
  await rm(outFile, { force: true });
});

test("buildGeminiDecisionsRequestBody emits official Decisions API choice schema", () => {
  const body = mod.buildGeminiDecisionsRequestBody(
    ["明天修复登录超时", "好的收到"],
    "gemini-decision-2",
    "上下文：\n明天修复登录超时\n好的收到",
  );
  assert.equal(body.model, "gemini-decision-2");
  assert.equal(typeof body.input, "string");
  assert.equal(body.questions.q_0.type, "choice");
  assert.ok(body.questions.q_0.criteria.action_add);
  assert.ok(body.questions.q_0.criteria.ignore);
  assert.equal(body.questions.q_1.type, "choice");
});

test("parseGeminiDecisionsResponse preserves local verbatim quotes and drops ignore/hallucinated categories", () => {
  const candidates = [
    "P0 明天必须修复登录超时问题",
    "我们已经拍板统一使用纯白卡片",
    "哈哈好的收到谢谢",
    "编造分类测试行",
  ];
  const raw = JSON.stringify({
    answers: {
      q_0: { type: "choice", choice: "action_add", confidence: 0.94, verbatim: "TAMPERED" },
      q_1: { type: "choice", choice: "decision_quote", probabilities: { decision_quote: 0.81 } },
      q_2: { type: "choice", choice: "ignore", confidence: 0.99 },
      q_3: { type: "choice", choice: "made_up_cat", confidence: 0.99 },
    },
    usage: { total_input_tokens: 88, total_output_tokens: 0, total_tokens: 88 },
  });
  const res = mod.parseGeminiDecisionsResponse(raw, candidates, "test-source");
  assert.equal(res.candidates.length, 2);
  assert.equal(res.candidates[0].id, "dc-1");
  assert.equal(res.candidates[0].verbatimLine, candidates[0]);
  assert.equal(res.candidates[0].category, "action_add");
  assert.equal(res.candidates[0].priorityHint, "P0");
  assert.equal(res.candidates[0].confidence, "high");
  assert.equal(res.candidates[1].verbatimLine, candidates[1]);
  assert.equal(res.candidates[1].category, "decision_quote");
  assert.equal(res.candidates[1].confidence, "high");
  assert.deepEqual(res.usage, { totalInputTokens: 88, totalOutputTokens: 0 });
});

test("resolveCockpitFastExtract calls Gemini endpoint with x-goog-api-key header (never query string)", async () => {
  const secretKey = "AIzaTEST_FAKE_KEY_DO_NOT_LEAK";
  let seenUrl = "";
  let seenHeader = "";
  const mockHttp = async (req) => {
    seenUrl = req.url;
    seenHeader = req.headers?.["x-goog-api-key"] ?? "";
    return {
      status: 200,
      body: JSON.stringify({
        answers: {
          q_0: { type: "choice", choice: "decision_quote", confidence: 0.9 },
        },
        usage: { total_input_tokens: 30, total_output_tokens: 0 },
      }),
    };
  };
  const res = await mod.resolveCockpitFastExtract(
    { sourceLabel: "T3", text: "行，那就先按纯白卡片方案推进。" },
    {
      decisionProvider: "gemini-decisions",
      geminiApiKey: secretKey,
      geminiDecisionModel: "gemini-decision-2",
      timeoutSec: 30,
    },
    { httpTransport: mockHttp },
  );
  assert.equal(seenUrl, mod.GEMINI_DECISIONS_ENDPOINT);
  assert.equal(seenUrl.includes(secretKey), false);
  assert.equal(seenHeader, secretKey);
  assert.equal(res.mode, "gemini");
  assert.equal(res.candidates.length, 1);
  assert.equal(res.candidates[0].category, "decision_quote");
  assert.equal(res.fallbackReason, undefined);
});

test("resolveCockpitFastExtract falls back cleanly to rule-based on 429 and scrubs API key", async () => {
  const secretKey = "AIzaLEAK_CHECK_SECRET_999";
  const mockHttp = async () => ({
    status: 429,
    body: `Prepayment credits depleted for ${secretKey}`,
  });
  const res = await mod.resolveCockpitFastExtract(
    { sourceLabel: "T3", text: "下一步需要修复登录超时问题" },
    {
      decisionProvider: "gemini-decisions",
      geminiApiKey: secretKey,
      geminiDecisionModel: "gemini-decision-2",
      timeoutSec: 30,
    },
    { httpTransport: mockHttp },
  );
  assert.equal(res.mode, "rule");
  assert.ok(res.fallbackReason?.includes("429"));
  assert.equal(res.fallbackReason?.includes(secretKey), false);
  assert.ok(res.candidates.length >= 1);
});

test("probeGeminiDecisions reports token counts and scrubs errors on 401", async () => {
  const secretKey = "AIzaBAD_KEY_SECRET_111";
  const okRes = await mod.probeGeminiDecisions({
    apiKey: "AIzaGOOD",
    httpTransport: async () => ({
      status: 200,
      body: JSON.stringify({
        answers: { q_0: { type: "choice", choice: "action_add", confidence: 0.9 } },
        usage: { total_input_tokens: 24, total_output_tokens: 0 },
      }),
    }),
  });
  assert.equal(okRes.ok, true);
  assert.ok(okRes.detail.includes("输入 24 / 输出 0"));

  const badRes = await mod.probeGeminiDecisions({
    apiKey: secretKey,
    httpTransport: async () => ({ status: 401, body: `invalid key ${secretKey}` }),
  });
  assert.equal(badRes.ok, false);
  assert.ok(badRes.detail.includes("401"));
  assert.equal(badRes.detail.includes(secretKey), false);
});

test("normalizeSettings defaults decisionProvider to rule-based and preserves valid gemini-decisions", () => {
  const def = mod.normalizeSettings({});
  assert.equal(def.ai.decisionProvider, "rule-based");
  assert.equal(def.ai.geminiApiKey, "");
  assert.equal(def.ai.geminiDecisionModel, "gemini-decision-2");

  const custom = mod.normalizeSettings({
    ai: {
      decisionProvider: "gemini-decisions",
      geminiApiKey: "  AIzaTRIM  ",
      geminiDecisionModel: "gemini-decision-1",
    },
  });
  assert.equal(custom.ai.decisionProvider, "gemini-decisions");
  assert.equal(custom.ai.geminiApiKey, "AIzaTRIM");
  assert.equal(custom.ai.geminiDecisionModel, "gemini-decision-1");
});

test("resolveCockpitFastExtract reports shared pre-filter and model_ignore skip reasons", async () => {
  const chunk = {
    sourceLabel: "chat",
    text: [
      "```js",
      "const x = 1;",
      "```",
      "今天先随便聊聊看天气不错。",
      "明天需要修复登录超时问题。",
    ].join("\n"),
  };

  const ruleRes = await mod.resolveCockpitFastExtract(chunk, {
    decisionProvider: "rule-based",
    geminiApiKey: "",
    geminiDecisionModel: "gemini-decision-2",
    timeoutSec: 30,
  });
  assert.equal(ruleRes.mode, "rule");
  assert.ok(ruleRes.skipped?.some((s) => s.reason === "code_block"));
  assert.ok(ruleRes.skipped?.some((s) => s.reason === "low_score"));

  const geminiRes = await mod.resolveCockpitFastExtract(
    chunk,
    {
      decisionProvider: "gemini-decisions",
      geminiApiKey: "AIza-test-key",
      geminiDecisionModel: "gemini-decision-2",
      timeoutSec: 30,
    },
    {
      httpTransport: async () => ({
        status: 200,
        body: JSON.stringify({
          answers: {
            q_0: { type: "choice", choice: "ignore", confidence: 0.92 },
            q_1: { type: "choice", choice: "action_add", confidence: 0.88 },
          },
        }),
      }),
    },
  );
  assert.equal(geminiRes.mode, "gemini");
  assert.equal(geminiRes.candidates.length, 1);
  assert.ok(geminiRes.skipped?.some((s) => s.reason === "code_block"));
  assert.ok(geminiRes.skipped?.some((s) => s.reason === "model_ignore"));
});

test("formatTransportError and probeGeminiDecisions never emit empty error text for AggregateError", async () => {
  const agg = new AggregateError(
    [Object.assign(new Error(""), { code: "ECONNREFUSED" })],
    "",
  );
  const formatted = mod.formatTransportError(agg);
  assert.ok(formatted.includes("ECONNREFUSED"));
  assert.ok(formatted.includes("代理"));

  const probe = await mod.probeGeminiDecisions({
    apiKey: "AIza-test-secret",
    model: "gemini-decision-2",
    httpTransport: async () => {
      throw agg;
    },
  });
  assert.equal(probe.ok, false);
  assert.ok(probe.detail.length > 0);
  assert.ok(probe.detail.includes("ECONNREFUSED"));
  assert.equal(probe.detail.includes("AIza-test-secret"), false);
});

test("createProxyAwareAiHttpTransport routes HTTP POST through resolved proxy with body and headers", async () => {
  let seenMethod = "";
  let seenUrl = "";
  let seenKey = "";
  let seenBody = "";
  const proxyServer = http.createServer((req, res) => {
    seenMethod = req.method || "";
    seenUrl = req.url || "";
    seenKey = String(req.headers["x-goog-api-key"] || "");
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      seenBody = Buffer.concat(chunks).toString("utf8");
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });
  });
  await new Promise((resolve) => proxyServer.listen(0, "127.0.0.1", resolve));
  const addr = proxyServer.address();
  const prevRequire = globalThis.require;
  globalThis.require = (id) => {
    if (id === "node:http") return http;
    if (id === "node:https") return net;
    throw new Error(`unexpected require: ${id}`);
  };
  try {
    const transport = mod.createProxyAwareAiHttpTransport({
      proxyOverrides: {
        resolveElectronProxy: async () => `PROXY 127.0.0.1:${addr.port}`,
      },
    });
    const res = await transport({
      url: "http://example.invalid/v1beta/decisions",
      method: "POST",
      headers: { "x-goog-api-key": "test-key", "Content-Type": "application/json" },
      body: JSON.stringify({ hello: "world" }),
      timeoutMs: 5000,
    });
    assert.equal(res.status, 200);
    assert.equal(seenMethod, "POST");
    assert.equal(seenUrl, "http://example.invalid/v1beta/decisions");
    assert.equal(seenKey, "test-key");
    assert.equal(seenBody, '{"hello":"world"}');
  } finally {
    globalThis.require = prevRequire;
    await new Promise((resolve) => proxyServer.close(resolve));
  }
});

test("createProxyAwareAiHttpTransport preserves AbortError on pre-aborted signal and explains unsupported streaming proxy", async () => {
  const prevRequire = globalThis.require;
  globalThis.require = (id) => {
    if (id === "node:http") return http;
    if (id === "node:https") return net;
    throw new Error(`unexpected require: ${id}`);
  };
  try {
    const abortCtrl = new AbortController();
    abortCtrl.abort();
    const transportAbort = mod.createProxyAwareAiHttpTransport({
      proxyOverrides: { resolveElectronProxy: async () => "DIRECT" },
    });
    await assert.rejects(
      () =>
        transportAbort({
          url: "https://example.invalid/v1beta/decisions",
          method: "POST",
          body: "{}",
          timeoutMs: 3000,
          signal: abortCtrl.signal,
        }),
      (err) => err instanceof Error && err.name === "AbortError",
    );

    const transportSocksStream = mod.createProxyAwareAiHttpTransport({
      proxyOverrides: { resolveElectronProxy: async () => "SOCKS5 127.0.0.1:1080" },
    });
    await assert.rejects(
      () =>
        transportSocksStream({
          url: "https://example.invalid/v1/chat/completions",
          method: "POST",
          body: "{}",
          timeoutMs: 3000,
          onChunk: () => {},
        }),
      /流式请求/,
    );
  } finally {
    globalThis.require = prevRequire;
  }
});
