import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, before, test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { bundleForTests, createMemoryVaultPort, src } from "./lib/bundle-for-tests.mjs";

let services;
let cleanup;
before(async () => {
  const bundle = await bundleForTests("yj-service-regression-", {
    services: `
      export { hostFetch, registerHostRuntime } from ${src("src/shared/index.ts")};
      export { createDesktopHttpTransport } from ${src("src/modules/console/ai-transport.ts")};
      export { raceWithAbortAndTimeout } from ${src("src/modules/link-preview/ssrf.ts")};
      export { matchesPlatformId } from ${src("src/modules/link-preview/platforms/anti-bot.ts")};
      export { VaultStore, assertSafeVaultRelPath } from ${src("src/modules/vault/index.ts")};
      export { sanitizeFilename } from ${src("src/modules/vault/vault-types.ts")};
    `,
  });
  services = bundle.mods.services;
  cleanup = bundle.cleanup;
});
after(async () => cleanup?.());

test("a cancelled DNS lookup observes subsequent rejection and preserves the cancellation error", async () => {
  for (const [options, reason] of [
    [{ signal: AbortSignal.abort() }, /请求已取消/],
    [{ timeoutMs: 0 }, /DNS 解析超时/],
  ]) {
    const lookup = Promise.withResolvers();
    await assert.rejects(services.raceWithAbortAndTimeout(lookup.promise, options), reason);
    lookup.reject(Error("late resolver failure"));
    // The test runner flags unhandled rejections after one turn of the event loop.
    await setImmediate();
  }
  await assert.rejects(services.raceWithAbortAndTimeout(Promise.reject(Error("resolver failed")), {
    timeoutMs: 1000,
  }), /resolver failed/);
});

test("backup with an alternate config directory still protects both configuration trees", () => {
  const opts = { configDir: "custom-config", pluginId: "youjula-workbench", allowPluginData: true };
  const ownData = "custom-config/plugins/youjula-workbench/state.json";
  assert.equal(services.assertSafeVaultRelPath(ownData, opts), ownData);
  for (const path of ["custom-config/app.json", ".obsidian/app.json", ".obsidian/plugins/youjula-workbench/state.json"]) {
    assert.throws(() => services.assertSafeVaultRelPath(path, opts));
  }
  for (let code = 0; code < 32; code++) {
    const path = "板" + String.fromCharCode(code) + "一.md";
    assert.throws(() => services.assertSafeVaultRelPath(path, opts));
    assert.equal(services.sanitizeFilename(path, "fallback"), "板 一.md");
  }
});

test("vault HTTP routes reject non-text bodies before executing any operation", async () => {
  const store = new services.VaultStore(createMemoryVaultPort());
  try {
    for (const path of ["commands", "attachments", "link-preview", "link-readable", "trash/restore", "trash/empty"]) {
      const res = await store.handleFetch("/api/" + path, { method: "POST", body: new Blob(["{}"]) });
      assert.equal(res.status, 400, path);
      assert.match((await res.json()).error, /JSON/);
    }
    const ok = await store.handleFetch("/api/attachments", {
      method: "POST", body: JSON.stringify({ base64: "eHl6", name: "notes.txt" }),
    });
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).size, 3);
  } finally {
    store.dispose();
  }
});

test("an explicit non-scalar platform ID cannot impersonate an expected item", () => {
  for (const [raw, expected] of [[123, "123"], ["ABC", "abc"], [undefined, "123"]]) {
    assert.equal(services.matchesPlatformId(raw, expected), true);
  }
  for (const raw of [["123"], { id: "123" }, "456"]) {
    assert.equal(services.matchesPlatformId(raw, "123"), false);
  }
});

test("vault requests stay local before registration, while attached and after closing", async t => {
  const network = t.mock.method(globalThis, "fetch", () => { throw Error("Unexpected network request"); });
  const path = "/api/attachments/test/preview";
  const options = { headers: { "x-workbench-token": "test-value" } };
  await assert.rejects(services.hostFetch(path, options), /not connected/);
  const calls = [];
  const detach = services.registerHostRuntime({}, async (url, init) => {
    calls.push([url, init]);
    return new Response("local preview");
  });
  try {
    assert.equal(await (await services.hostFetch(path, options)).text(), "local preview");
    for (const invalid of ["https://example.invalid/api/file", "//example.invalid", "data:text/plain,preview"]) {
      await assert.rejects(services.hostFetch(invalid, options), /local workbench/);
    }
    assert.deepEqual(calls, [[path, options]]);
  } finally {
    detach();
  }
  await assert.rejects(services.hostFetch(path, options), /not connected/);
  assert.equal(network.mock.callCount(), 0);
});

test("desktop transport streams before completion, supports cancellation and times out stalled replies", async t => {
  const network = t.mock.method(globalThis, "fetch", () => { throw Error("Unexpected browser transport"); });
  const server = createServer((req, res) => {
    if (req.url === "/stream") {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write("data: 第一段\n\n");
    }
    // Both routes deliberately leave the connection open.
  });
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  try {
    const send = services.createDesktopHttpTransport();
    const base = "http://127.0.0.1:" + server.address().port;
    const ctrl = new AbortController();
    const seen = [];
    await assert.rejects(send({
      method: "POST", url: base + "/stream", signal: ctrl.signal, timeoutMs: 3000,
      onChunk(text) { seen.push(text); ctrl.abort(); },
    }), { name: "AbortError" });
    assert.equal(seen.join(""), "data: 第一段\n\n");
    await assert.rejects(send({ method: "GET", url: base + "/stall", timeoutMs: 80 }), /超时|timed out/i);
    await assert.rejects(send({ method: "GET", url: "file:///example", timeoutMs: 80 }), /HTTP/);
    assert.equal(network.mock.callCount(), 0);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});
