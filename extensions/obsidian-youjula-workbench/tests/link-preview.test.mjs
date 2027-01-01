import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import timers from "node:timers";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as esbuild from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");

let tempDir;
let mod;

function createDiskVaultPort(vaultRoot) {
  const full = (rel) => resolve(vaultRoot, rel);
  return {
    async exists(rel) {
      try {
        await stat(full(rel));
        return true;
      } catch {
        return false;
      }
    },
    async mkdir(rel) {
      await mkdir(full(rel), { recursive: true });
    },
    async readText(rel) {
      return await readFile(full(rel), "utf8");
    },
    async writeText(rel, content) {
      const target = full(rel);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, content, "utf8");
    },
    async readBinary(rel) {
      return new Uint8Array(await readFile(full(rel)));
    },
    async writeBinary(rel, data) {
      const target = full(rel);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, data);
    },
    async remove(rel) {
      await rm(full(rel), { force: true });
    },
  };
}

function makePng(seed = 1) {
  return new Uint8Array([
    137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0,
    0, 0, 1, 8, 6, 0, 0, 0, 31, 21, 196, 137, 0, 0, 0, 13, 73, 68, 65, 84, 120,
    156, 99, seed & 0xff, 207, 192, 80, 15, 0, 4, 133, 1, 128, 132, 169, 140,
    194, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
  ]);
}

function makeJpegHeader() {
  return new Uint8Array([255, 216, 255, 224, 0, 16, 74, 70, 73, 70, 0, 1]);
}

function makeWebpHeader() {
  return new Uint8Array([
    82, 73, 70, 70, 24, 0, 0, 0, 87, 69, 66, 80, 86, 80, 56, 32, 0, 0, 0, 0,
  ]);
}

before(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "youjula-link-preview-test-"));
  const compiledPath = join(tempDir, "preview-bundle.cjs");
  const stubObsidianPlugin = {
    name: "stub-obsidian",
    setup(build) {
      build.onResolve({ filter: /^obsidian$/ }, () => ({
        path: "obsidian",
        namespace: "stub-obsidian",
      }));
      build.onLoad({ filter: /.*/, namespace: "stub-obsidian" }, () => ({
        contents: `export async function requestUrl() { throw new Error("stub requestUrl"); }`,
        loader: "js",
      }));
    },
  };
  await esbuild.build({
    stdin: {
      contents: `
        export { VaultStore } from ${JSON.stringify(resolve(root, "src/modules/vault/index.ts"))};
        export {
          LinkPreviewCache,
          LinkPreviewService,
          UnsafeUrlError,
          assertPublicUrl,
          assertPublicHost,
          createBuiltinPlatformResolvers,
          createPinnedLookup,
          extractBilibiliTarget,
          extractWikipediaTitle,
          normalizeBilibiliCover,
          detectHardBlock,
          extractScriptAssignment,
          isPrivateIp,
          resolvePinnedPublicAddresses,
          resolveRedirectCookie,
          resolveRedirectReferer,
        } from ${JSON.stringify(resolve(root, "src/modules/link-preview/index.ts"))};
        export {
          isLinkRefreshing,
          preservePreview,
          refreshLink,
          sharedLink,
          unavailableLinkPreview,
        } from ${JSON.stringify(resolve(root, "src/core/domain.ts"))};
        export { parseHtml } from ${JSON.stringify(resolve(root, "src/core/link-card.ts"))};
        export {
          createElectronDouyinFallback,
          isAllowedDouyinSubrequest,
        } from ${JSON.stringify(resolve(root, "src/app/electron-douyin-fallback.ts"))};
        export { createObsidianHttpFetcher } from ${JSON.stringify(resolve(root, "src/app/obsidian-http-fetcher.ts"))};
        export { allowHtmlTruncation, createHeadCloseFinder, createHeadStopProbe, hasUsableHeadSignals, isTransientTransportError } from ${JSON.stringify(resolve(root, "src/app/http-body-limits.ts"))};
        export {
          clearProxyDirectiveCache,
          destroyHttpAgents,
          getCachedProxyDirectives,
          getKeepAliveAgent,
          proxyDirectiveCacheSize,
          setCachedProxyDirectives,
        } from ${JSON.stringify(resolve(root, "src/app/http-connection-pool.ts"))};
        export { OEMBED_PAGE_GRACE_MS, fetchPageWithOembed, isUsableOembed } from ${JSON.stringify(resolve(root, "src/modules/link-preview/oembed.ts"))};
        export { preflightLinkPreview, watchLink } from ${JSON.stringify(resolve(root, "src/core/frontend/application/linkImport.ts"))};
        export { waitForLinkCardHeight } from ${JSON.stringify(resolve(root, "src/core/frontend/application/linkCardLayout.ts"))};
        export { isXiaohongshuHost } from ${JSON.stringify(resolve(root, "src/modules/link-preview/platforms/xiaohongshu.ts"))};
        export {
          createProxyAwareHostCheck,
          isNoProxyHost,
          parsePacProxyString,
          resolveEnvProxyForUrl,
          resolveProxyDirectives,
        } from ${JSON.stringify(resolve(root, "src/app/http-proxy.ts"))};
      `,
      resolveDir: root,
      loader: "ts",
    },
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node22",
    plugins: [stubObsidianPlugin],
    outfile: compiledPath,
  });
  mod = await import(pathToFileURL(compiledPath).href);
});

after(async () => {
  if (tempDir) {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("SSRF guard blocks local, private, credentialed, and non-HTTP URLs", async () => {
  const badUrls = [
    "file:///C:/Windows/win.ini",
    "javascript:alert(1)",
    "http://127.0.0.1/admin",
    "http://localhost:3000",
    "http://192.168.1.10/status",
    "http://10.0.0.5/internal",
    "http://169.254.169.254/latest/meta-data",
    "http://[::1]/",
    "http://user:pass@example.com/secret",
    "https://example.com:22/ssh",
    "https://example.com:8000/api",
    "http://myhost.local/test",
    "http://localhost./",
    "http://sub.localhost./",
    "http://[::127.0.0.1]/",
    "http://[::ffff:0:127.0.0.1]/",
    "http://[64:ff9b:1::1]/",
    "http://[64:ff9b:1::10.0.0.1]/",
    "http://198.18.0.1/",
  ];
  for (const url of badUrls) {
    assert.throws(
      () => mod.assertPublicUrl(url),
      mod.UnsafeUrlError,
      `Expected SSRF guard to reject ${url}`,
    );
  }
  assert.equal(mod.isPrivateIp("::ffff:127.0.0.1"), true);
  assert.equal(mod.isPrivateIp("::127.0.0.1"), true);
  assert.equal(mod.isPrivateIp("::7f00:1"), true);
  assert.equal(mod.isPrivateIp("::ffff:0:127.0.0.1"), true);
  assert.equal(mod.isPrivateIp("::ffff:0:7f00:1"), true);
  assert.equal(mod.isPrivateIp("64:ff9b:1::1"), true);
  assert.equal(mod.isPrivateIp("::ffff:8.8.8.8"), false);
  assert.equal(mod.isPrivateIp("2001:4860:4860::8888"), false);
  assert.equal(mod.isPrivateIp("8.8.8.8"), false);
  assert.equal(mod.assertPublicUrl("https://example.com/article?a=1").hostname, "example.com");

  await assert.rejects(
    () => mod.assertPublicHost("localhost."),
    mod.UnsafeUrlError,
  );
  await assert.rejects(
    () => mod.assertPublicHost("example.com", async () => new Promise(() => {}), { timeoutMs: 25 }),
    /超时/,
  );
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(
    () => mod.assertPublicHost("example.com", { signal: ac.signal }),
    /取消/,
  );

  // TUN Fake-IP (198.18.0.0/15): literal IP rejected above, domain resolution allowed; real private DNS IPs still blocked.
  await assert.rejects(() => mod.assertPublicHost("198.18.0.1"), mod.UnsafeUrlError);
  await mod.assertPublicHost("youtube.com", async () => [{ address: "198.18.0.42", family: 4 }]);
  await assert.rejects(
    () => mod.assertPublicHost("evil-loop.com", async () => [{ address: "127.0.0.1", family: 4 }]),
    mod.UnsafeUrlError,
  );
  await assert.rejects(
    () => mod.assertPublicHost("evil-lan.com", async () => [{ address: "192.168.1.5", family: 4 }]),
    mod.UnsafeUrlError,
  );
});

test("multi-image HTML page downloads up to 4 local attachments and marks complete", async () => {
  const vaultRoot = join(tempDir, "vault-multi");
  const store = new mod.VaultStore(createDiskVaultPort(vaultRoot));

  const html = `
    <!doctype html>
    <html>
      <head>
        <meta property="og:title" content="测试四图文章标题" />
        <meta property="og:description" content="这是一段完整的中文网页简介，用于验证多图抓图与本地持久化。" />
        <meta property="og:site_name" content="Example Press" />
        <meta name="author" content="测试作者" />
        <meta property="og:image" content="https://cdn.example.com/1.png" />
        <meta property="og:image" content="https://cdn.example.com/2.jpg" />
        <meta property="og:image" content="https://cdn.example.com/3.webp" />
        <meta property="og:image" content="https://cdn.example.com/4.png" />
        <meta property="og:image" content="https://cdn.example.com/5.png" />
      </head>
      <body></body>
    </html>
  `;

  const images = new Map([
    ["https://cdn.example.com/1.png", { ct: "image/png", bytes: makePng(11) }],
    ["https://cdn.example.com/2.jpg", { ct: "image/jpeg", bytes: makeJpegHeader() }],
    ["https://cdn.example.com/3.webp", { ct: "image/webp", bytes: makeWebpHeader() }],
    ["https://cdn.example.com/4.png", { ct: "image/png", bytes: makePng(44) }],
    ["https://cdn.example.com/5.png", { ct: "image/png", bytes: makePng(55) }],
  ]);

  const service = new mod.LinkPreviewService({
    store,
    hostCheck: async () => {},
    fetcher: async (url) => {
      if (url === "https://example.com/post") {
        return {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
          bytes: new TextEncoder().encode(html),
          url,
        };
      }
      const img = images.get(url);
      if (img) {
        return { status: 200, headers: { "content-type": img.ct }, bytes: img.bytes, url };
      }
      return { status: 404, headers: {}, bytes: new Uint8Array(), url };
    },
  });

  const meta = await service.preview("https://example.com/post");
  assert.equal(meta.status, "ready");
  assert.equal(meta.quality, "complete");
  assert.equal(meta.title, "测试四图文章标题");
  assert.equal(meta.siteName, "Example Press");
  assert.equal(meta.author, "测试作者");
  assert.equal(meta.imageIds.length, 4);
  assert.equal(meta.coverId, meta.imageIds[0]);
  assert.equal(meta.extractedImageCount, 4);

  const attachments = store.listAttachments();
  assert.equal(attachments.length, 4);
});

test("GBK Chinese HTML, YouTube oEmbed, and direct image URL extract cleanly", async () => {
  const vaultRoot = join(tempDir, "vault-formats");
  const store = new mod.VaultStore(createDiskVaultPort(vaultRoot));

  // Pre-encoded GBK bytes for "中文标题" and "中文简介测试"
  const gbkHtml = Buffer.concat([
    Buffer.from('<html><head><meta charset="gbk"><title>', "ascii"),
    Buffer.from([0xd6, 0xd0, 0xce, 0xc4, 0xb1, 0xea, 0xcc, 0xe2]), // 中文标题
    Buffer.from('</title><meta name="description" content="', "ascii"),
    Buffer.from([0xd6, 0xd0, 0xce, 0xc4, 0xbc, 0xf2, 0xbd, 0xe9, 0xb2, 0xe2, 0xca, 0xd4]), // 中文简介测试
    Buffer.from('"></head></html>', "ascii"),
  ]);

  const service = new mod.LinkPreviewService({
    store,
    hostCheck: async () => {},
    fetcher: async (url) => {
      if (url === "https://legacy.example.cn/gbk") {
        return {
          status: 200,
          headers: { "content-type": "text/html" },
          bytes: new Uint8Array(gbkHtml),
          url,
        };
      }
      if (url.startsWith("https://www.youtube.com/oembed")) {
        return {
          status: 200,
          headers: { "content-type": "application/json" },
          bytes: new TextEncoder().encode(
            JSON.stringify({
              type: "video",
              title: "YouTube Demo Video",
              author_name: "Demo Channel",
              provider_name: "YouTube",
              thumbnail_url: "https://i.ytimg.com/vi/abc/hqdefault.jpg",
            }),
          ),
          url,
        };
      }
      if (url === "https://www.youtube.com/watch?v=abc") {
        return {
          status: 200,
          headers: { "content-type": "text/html" },
          bytes: new TextEncoder().encode("<html><head><title>YouTube</title></head></html>"),
          url,
        };
      }
      if (url === "https://i.ytimg.com/vi/abc/hqdefault.jpg") {
        return {
          status: 200,
          headers: { "content-type": "image/jpeg" },
          bytes: makeJpegHeader(),
          url,
        };
      }
      if (url === "https://img.example.com/poster.png") {
        return {
          status: 200,
          headers: { "content-type": "image/png" },
          bytes: makePng(99),
          url,
        };
      }
      return { status: 404, headers: {}, bytes: new Uint8Array(), url };
    },
  });

  const gbkMeta = await service.preview("https://legacy.example.cn/gbk");
  assert.equal(gbkMeta.status, "ready");
  assert.equal(gbkMeta.title, "中文标题");
  assert.equal(gbkMeta.description, "中文简介测试");

  const ytMeta = await service.preview("https://www.youtube.com/watch?v=abc");
  assert.equal(ytMeta.status, "ready");
  assert.equal(ytMeta.title, "YouTube Demo Video");
  assert.equal(ytMeta.author, "Demo Channel");
  assert.equal(ytMeta.siteName, "YouTube");
  assert.equal(ytMeta.imageIds.length, 1);

  const directMeta = await service.preview("https://img.example.com/poster.png");
  assert.equal(directMeta.status, "ready");
  assert.equal(directMeta.title, "poster.png");
  assert.equal(directMeta.imageIds.length, 1);
});

test("partial image failure, blocked/network error, heavy platform hooks, and preservePreview behave safely", async () => {
  const vaultRoot = join(tempDir, "vault-partial");
  const store = new mod.VaultStore(createDiskVaultPort(vaultRoot));

  const html = `
    <html><head>
      <meta property="og:title" content="部分图片失败测试" />
      <meta property="og:description" content="前两张正常，第三张 404，第四张是伪装 SVG" />
      <meta property="og:image" content="https://cdn.example.com/ok1.png" />
      <meta property="og:image" content="https://cdn.example.com/ok2.png" />
      <meta property="og:image" content="https://cdn.example.com/missing.png" />
      <meta property="og:image" content="https://cdn.example.com/fake-svg.png" />
    </head></html>
  `;

  const service = new mod.LinkPreviewService({
    store,
    hostCheck: async () => {},
    fetcher: async (url) => {
      if (url === "https://example.com/partial") {
        return { status: 200, headers: { "content-type": "text/html" }, bytes: new TextEncoder().encode(html), url };
      }
      if (url === "https://cdn.example.com/ok1.png") {
        return { status: 200, headers: { "content-type": "image/png" }, bytes: makePng(1), url };
      }
      if (url === "https://cdn.example.com/ok2.png") {
        return { status: 200, headers: { "content-type": "image/png" }, bytes: makePng(2), url };
      }
      if (url === "https://cdn.example.com/fake-svg.png") {
        return {
          status: 200,
          headers: { "content-type": "image/svg+xml" },
          bytes: new TextEncoder().encode("<svg></svg>"),
          url,
        };
      }
      if (url === "https://down.example.com/err") {
        throw new Error("ECONNREFUSED");
      }
      return { status: 404, headers: {}, bytes: new Uint8Array(), url };
    },
  });

  const partial = await service.preview("https://example.com/partial");
  assert.equal(partial.status, "ready");
  assert.equal(partial.quality, "partial");
  assert.equal(partial.imageIds.length, 2);
  assert.equal(partial.imageSaveFailures, 2);
  assert.match(partial.reason, /2张图片未保存/);

  const blocked = await service.preview("https://down.example.com/err");
  assert.equal(blocked.status, "unavailable");
  assert.equal(blocked.quality, "blocked");
  assert.equal(blocked.originalUrl, "https://down.example.com/err");

  // Default heavy platform hook (Douyin / Xiaohongshu)
  const douyin = await service.preview("https://www.douyin.com/video/123456");
  assert.equal(douyin.status, "unavailable");
  assert.equal(douyin.previewSource, "obsidian-platform-hook:douyin");

  // Custom platform resolver hook
  service.registerPlatformResolver({
    name: "douyin-custom",
    match: (u) => u.hostname.includes("douyin.com"),
    resolve: async (url) => ({
      schemaVersion: 2,
      originalUrl: url,
      title: "自定义抖音解析器返回",
      siteName: "抖音",
      description: "通过扩展钩子解析",
      status: "ready",
      quality: "partial",
      previewSource: "custom-douyin-ext",
    }),
  });
  const douyinCustom = await service.preview("https://www.douyin.com/video/123456");
  assert.equal(douyinCustom.status, "ready");
  assert.equal(douyinCustom.title, "自定义抖音解析器返回");

  // preservePreview protects complete card when refresh fails
  const previousComplete = {
    schemaVersion: 2,
    originalUrl: "https://example.com/keep",
    title: "完整标题",
    siteName: "example.com",
    description: "完整简介",
    status: "ready",
    quality: "complete",
    coverId: partial.imageIds[0],
    imageIds: [partial.imageIds[0]],
  };
  const preserved = mod.preservePreview(previousComplete, {
    ...blocked,
    originalUrl: "https://example.com/keep",
  });
  assert.equal(preserved.status, "ready");
  assert.equal(preserved.quality, "complete");
  assert.equal(preserved.title, "完整标题");
  assert.equal(preserved.coverId, partial.imageIds[0]);
});

test("4th concurrent LinkPreviewService.preview() waits in bounded FIFO queue and resolves cleanly", async () => {
  const vaultRoot = join(tempDir, "vault-queue");
  const store = new mod.VaultStore(createDiskVaultPort(vaultRoot));

  const gates = new Map();
  const startedOrder = [];
  let activeCount = 0;
  let maxActiveSeen = 0;

  const service = new mod.LinkPreviewService({
    store,
    hostCheck: async () => {},
    maxConcurrent: 3,
    maxQueueSize: 16,
    fetcher: async (url) => {
      startedOrder.push(url);
      activeCount++;
      maxActiveSeen = Math.max(maxActiveSeen, activeCount);
      try {
        await new Promise((resolve) => {
          gates.set(url, resolve);
        });
        return {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
          bytes: new TextEncoder().encode(
            `<html><head><title>${url}</title><meta name="description" content="queued ok"></head></html>`,
          ),
          url,
        };
      } finally {
        activeCount--;
      }
    },
  });

  const urls = [
    "https://example.com/q1",
    "https://example.com/q2",
    "https://example.com/q3",
    "https://example.com/q4",
    "https://example.com/q5",
  ];
  const pending = urls.map((u) => service.preview(u));

  // Allow microtasks to schedule the first 3 active slots; 4th & 5th must wait.
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(startedOrder.length, 3);
  assert.equal(maxActiveSeen, 3);

  gates.get("https://example.com/q1")();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(startedOrder[3], "https://example.com/q4");

  gates.get("https://example.com/q2")();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(startedOrder[4], "https://example.com/q5");

  gates.get("https://example.com/q3")();
  gates.get("https://example.com/q4")();
  gates.get("https://example.com/q5")();

  const results = await Promise.all(pending);
  assert.equal(maxActiveSeen, 3);
  for (let i = 0; i < results.length; i++) {
    assert.equal(results[i].status, "ready");
    assert.equal(results[i].title, urls[i]);
  }

  // Queue overflow rejects cleanly once maxQueueSize is exceeded, and queue timeout releases safely.
  let holdFirst;
  const boundedService = new mod.LinkPreviewService({
    store,
    hostCheck: async () => {},
    maxConcurrent: 1,
    maxQueueSize: 1,
    timeoutMs: 80,
    fetcher: async (url) => {
      if (url.endsWith("/hold")) {
        await new Promise((resolve) => {
          holdFirst = resolve;
        });
      }
      return {
        status: 200,
        headers: { "content-type": "text/html" },
        bytes: new TextEncoder().encode("<html><head><title>ok</title></head></html>"),
        url,
      };
    },
  });

  const p1 = boundedService.preview("https://example.com/hold");
  await new Promise((r) => setTimeout(r, 10));
  const p2 = boundedService.preview("https://example.com/wait-timeout");
  const p3 = boundedService.preview("https://example.com/overflow");

  const [r2, r3] = await Promise.all([p2, p3]);
  assert.equal(r3.status, "unavailable");
  assert.match(r3.reason, /并发解析数量已达上限/);
  assert.equal(r2.status, "unavailable");
  assert.match(r2.reason, /超时/);

  holdFirst();
  await p1;
});

test("parseHtml() extracts metadata, entities, JSON-LD, icons, and oEmbed via fallback scanner with DOMParser parity", async () => {
  assert.equal(typeof globalThis.DOMParser, "undefined");

  const richHtml = `
    <!doctype html>
    <html>
      <head>
        <!-- <meta property="og:title" content="Commented Out Title" /> -->
        <script>const decoy = "<meta property='og:title' content='Script Decoy'>";</script>
        <style>/* <title>Style Decoy</title> */</style>
        <title>Fallback &amp; Title &#39;Demo&#39; &#x2605;</title>
        <meta property="og:title" content="OG &amp; &quot;Title&quot; &#39;One&#39; &apos;Two&apos;" />
        <meta name="twitter:title" content="Twitter Title" />
        <meta property="og:description" content="5 &gt; 3 &amp; 2 &lt; 4&nbsp;ok &amp;lt;literal&amp;gt;" />
        <meta name="description" content="Fallback 5 > 3 inside quoted attr" />
        <meta property="og:site_name" content="Example &amp; Co" />
        <meta property="og:type" content="article" />
        <meta name="twitter:card" content="summary" />
        <meta name="twitter:card" content="SUMMARY_LARGE_IMAGE" />
        <meta name="theme-color" content="#112233" />
        <meta name="theme-color" content="#445566" />
        <meta name="author" content="Alice &amp; Bob" />
        <meta property="article:published_time" content="2026-03-01T12:00:00Z" />
        <meta property="og:image" content="/img/cover.png" />
        <meta property="og:image:width" content="1200" />
        <meta property="og:image:height" content="630" />
        <meta property="og:image:alt" content="Cover &amp; Alt" />
        <meta name="twitter:image" content="https://cdn.example.com/tw.jpg" />
        <script type="application/ld+json">{ invalid json</script>
        <script type="application/ld+json">{"@type":"Article","headline":"LD Headline","author":{"name":"LD Author"}}</script>
        <link rel="mask-icon" href="/safari.svg" />
        <link rel="shortcut icon" href="/icons/fav.png?v=1&amp;s=32" />
        <link rel="alternate" type="application/json+oembed" href="/oembed?url=https%3A%2F%2Fexample.com&amp;format=json" />
      </head>
      <body><p>Body</p></body>
    </html>
  `;

  const baseUrl = "https://example.com/articles/1";
  const fallbackResult = mod.parseHtml(richHtml, baseUrl);

  assert.equal(fallbackResult.title, `OG & "Title" 'One' 'Two'`);
  assert.equal(fallbackResult.description, "5 > 3 & 2 < 4 ok &lt;literal&gt;");
  assert.equal(fallbackResult.siteName, "Example & Co");
  assert.equal(fallbackResult.ogType, "article");
  assert.equal(fallbackResult.twitterCard, "summary_large_image");
  assert.equal(fallbackResult.themeColor, "#445566");
  assert.equal(fallbackResult.author, "Alice & Bob");
  assert.equal(fallbackResult.publishedAt, "2026-03-01T12:00:00.000Z");
  assert.deepEqual(fallbackResult.images, [
    {
      url: "https://example.com/img/cover.png",
      width: 1200,
      height: 630,
      alt: "Cover & Alt",
    },
  ]);
  assert.equal(fallbackResult.favicon, "https://example.com/icons/fav.png?v=1&s=32");
  assert.equal(
    fallbackResult.oembedUrl,
    "https://example.com/oembed?url=https%3A%2F%2Fexample.com&format=json",
  );

  // Verify title + entity fallback, quoted '>' attribute handling, and JSON-LD fallback
  const fallbackOnly = mod.parseHtml(
    `<html><head>
      <title>Hello &amp; World &#65; &#x42; &#x2605;</title>
      <meta name="description" content="5 > 3 and 2 < 4" />
      <script type="application/ld+json">{"@graph":[{"@type":"Article","author":{"name":"JSON-LD Writer"},"image":"https://cdn.example.com/ld.jpg","datePublished":"2026-04-02T00:00:00Z"}]}</script>
    </head></html>`,
    baseUrl,
  );
  assert.equal(fallbackOnly.title, "Hello & World A B ★");
  assert.equal(fallbackOnly.description, "5 > 3 and 2 < 4");
  assert.equal(fallbackOnly.author, "JSON-LD Writer");
  assert.deepEqual(fallbackOnly.images, [{ url: "https://cdn.example.com/ld.jpg" }]);
  assert.equal(fallbackOnly.publishedAt, "2026-04-02T00:00:00.000Z");
  assert.equal(fallbackOnly.favicon, "https://example.com/favicon.ico");

  // Verify DOMParser branch executes and matches fallback output identically
  const makeEl = (attrs, textContent = "") => ({
    getAttribute: (k) => (Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null),
    textContent,
  });
  const metaEls = [
    makeEl({ property: "og:title", content: `OG & "Title" 'One' 'Two'` }),
    makeEl({ name: "twitter:title", content: "Twitter Title" }),
    makeEl({ property: "og:description", content: "5 > 3 & 2 < 4\u00a0ok &lt;literal&gt;" }),
    makeEl({ name: "description", content: "Fallback 5 > 3 inside quoted attr" }),
    makeEl({ property: "og:site_name", content: "Example & Co" }),
    makeEl({ property: "og:type", content: "article" }),
    makeEl({ name: "twitter:card", content: "summary" }),
    makeEl({ name: "twitter:card", content: "SUMMARY_LARGE_IMAGE" }),
    makeEl({ name: "theme-color", content: "#112233" }),
    makeEl({ name: "theme-color", content: "#445566" }),
    makeEl({ name: "author", content: "Alice & Bob" }),
    makeEl({ property: "article:published_time", content: "2026-03-01T12:00:00Z" }),
    makeEl({ property: "og:image", content: "/img/cover.png" }),
    makeEl({ property: "og:image:width", content: "1200" }),
    makeEl({ property: "og:image:height", content: "630" }),
    makeEl({ property: "og:image:alt", content: "Cover & Alt" }),
    makeEl({ name: "twitter:image", content: "https://cdn.example.com/tw.jpg" }),
  ];
  const ldEls = [
    makeEl({ type: "application/ld+json" }, "{ invalid json"),
    makeEl(
      { type: "application/ld+json" },
      '{"@type":"Article","headline":"LD Headline","author":{"name":"LD Author"}}',
    ),
  ];
  const linkEls = [
    makeEl({ rel: "mask-icon", href: "/safari.svg" }),
    makeEl({ rel: "shortcut icon", href: "/icons/fav.png?v=1&s=32" }),
    makeEl({
      rel: "alternate",
      type: "application/json+oembed",
      href: "/oembed?url=https%3A%2F%2Fexample.com&format=json",
    }),
  ];
  const titleEl = makeEl({}, "Fallback & Title 'Demo' ★");
  const oembedEl = linkEls[2];

  const prevDomParser = globalThis.DOMParser;
  globalThis.DOMParser = class MockDOMParser {
    parseFromString(_html, type) {
      assert.equal(type, "text/html");
      return {
        querySelectorAll(sel) {
          if (sel === "meta") return metaEls;
          if (sel === 'script[type="application/ld+json"]') return ldEls;
          if (sel === "link[rel]") return linkEls;
          return [];
        },
        querySelector(sel) {
          if (sel === "title") return titleEl;
          if (sel === 'link[rel~="alternate"][type="application/json+oembed"]') return oembedEl;
          return null;
        },
      };
    }
  };
  try {
    const domResult = mod.parseHtml(richHtml, baseUrl);
    assert.deepEqual(domResult, fallbackResult);
  } finally {
    globalThis.DOMParser = prevDomParser;
  }
});

test("sharedLink extracts clean URLs from Douyin/Xiaohongshu share copy without trailing CJK or brackets", () => {
  assert.equal(
    mod.sharedLink("95 【早安穿搭 - 小红书】 😆 http://xhslink.com/a/abc123XYZ复制后打开【小红书】查看笔记！"),
    "http://xhslink.com/a/abc123XYZ",
  );
  assert.equal(
    mod.sharedLink("4.82 复制打开抖音，看看【测试作品】 (https://v.douyin.com/H4ioO8vFFYU/)!"),
    "https://v.douyin.com/H4ioO8vFFYU/",
  );
  assert.equal(
    mod.sharedLink("「https://www.xiaohongshu.com/discovery/item/66aabbcc1122334455667788?xsec_token=t1」"),
    "https://www.xiaohongshu.com/discovery/item/66aabbcc1122334455667788?xsec_token=t1",
  );
  assert.equal(
    mod.sharedLink("参考资料：https://en.wikipedia.org/wiki/Foo_(bar)。"),
    "https://en.wikipedia.org/wiki/Foo_(bar)",
  );
  assert.equal(
    mod.sharedLink("多个链接 https://a.example.com 和 https://b.example.com"),
    null,
  );
});

test("resolveRedirectReferer keeps Referer on same-origin redirects and strips it cross-origin", () => {
  assert.equal(
    mod.resolveRedirectReferer(
      "https://www.xiaohongshu.com/explore/1",
      "https://www.xiaohongshu.com/explore/2",
      "https://www.xiaohongshu.com/",
    ),
    "https://www.xiaohongshu.com/",
  );
  assert.equal(
    mod.resolveRedirectReferer(
      "https://www.xiaohongshu.com/explore/1",
      "https://sns-webpic-qc.xhscdn.com/pic.jpg",
      "https://www.xiaohongshu.com/",
    ),
    undefined,
  );
});

test("Xiaohongshu resolver handles mobile & desktop __INITIAL_STATE__, 4 images, identity mismatch, and risk gates", async () => {
  const vaultRoot = join(tempDir, "vault-xhs");
  const store = new mod.VaultStore(createDiskVaultPort(vaultRoot));
  const noteId = "66aabbcc1122334455667788";
  const desktopId = "77aabbcc1122334455667799";
  const seenImageHeaders = [];

  const mobileState = {
    noteData: {
      data: {
        noteData: {
          noteId,
          title: "小红书四图实测",
          desc: "第一行简介\n第二行补充 undefined 保留字符串内容",
          user: { nickName: "创作者小A" },
          imageList: [
            { urlDefault: "//sns.example.com/1.png" },
            { urlDefault: "https://sns.example.com/2.jpg" },
            { urlPre: "https://sns.example.com/3.webp" },
            { url: "https://sns.example.com/4.png" },
            { url: "https://sns.example.com/5.png" },
          ],
        },
      },
    },
  };
  const mobileHtml = `<html><body><script>window.__INITIAL_STATE__=${JSON.stringify(mobileState).replace('"nickName":"创作者小A"', '"nickName":"创作者小A","extra":undefined')};</script></body></html>`;

  const desktopState = {
    note: {
      noteDetailMap: {
        [desktopId]: {
          note: {
            noteId: desktopId,
            title: "",
            desc: "无标题图文笔记首行当标题\n正文第二行",
            user: { nickname: "桌面作者" },
            imageList: [{ infoList: [{ url: "https://sns.example.com/1.png" }] }],
          },
        },
      },
    },
  };
  const desktopHtml = `<html><body><div>扫码登录</div><script>window.__INITIAL_STATE__=${JSON.stringify(desktopState)}</script></body></html>`;

  const service = new mod.LinkPreviewService({
    store,
    hostCheck: async () => {},
    platforms: mod.createBuiltinPlatformResolvers(),
    fetcher: async (url, opts) => {
      if (url === "http://xhslink.com/a/demo123" || url === "https://xhslink.cn/o/demo456") {
        assert.match(opts.userAgent ?? "", /iPhone/);
        return {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
          bytes: new TextEncoder().encode(mobileHtml),
          url: `https://www.xiaohongshu.com/discovery/item/${noteId}?xsec_token=abc`,
        };
      }
      if (url === `https://www.xiaohongshu.com/explore/${desktopId}`) {
        return {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
          bytes: new TextEncoder().encode(desktopHtml),
          url,
        };
      }
      if (url === `https://www.xiaohongshu.com/explore/${"11".repeat(12)}`) {
        return {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
          bytes: new TextEncoder().encode("<html><body>当前环境IP存在风险 error 300012</body></html>"),
          url,
        };
      }
      if (url === `https://www.xiaohongshu.com/explore/${"22".repeat(12)}`) {
        return {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
          bytes: new TextEncoder().encode(
            `<html><script>window.__INITIAL_STATE__={"noteData":{"data":{"noteData":{"noteId":"${"33".repeat(12)}","title":"wrong"}}}}</script></html>`,
          ),
          url,
        };
      }
      if (url.startsWith("https://sns.example.com/")) {
        seenImageHeaders.push({ url, referer: opts.referer, ua: opts.userAgent });
        const seed = url.charCodeAt(url.length - 5);
        const bytes = url.endsWith(".jpg")
          ? makeJpegHeader()
          : url.endsWith(".webp")
            ? makeWebpHeader()
            : makePng(seed);
        return { status: 200, headers: { "content-type": "image/png" }, bytes, url };
      }
      return { status: 404, headers: {}, bytes: new Uint8Array(), url };
    },
  });

  const mobile = await service.preview("http://xhslink.com/a/demo123");
  assert.equal(mobile.status, "ready");
  assert.equal(mobile.quality, "complete");
  assert.equal(mobile.title, "小红书四图实测");
  assert.equal(mobile.author, "创作者小A");
  assert.equal(mobile.siteName, "小红书");
  assert.equal(mobile.targetId, `xhs:${noteId}`);
  assert.equal(mobile.previewSource, "obsidian-platform:xiaohongshu");
  assert.equal(mobile.imageIds.length, 4);
  assert.ok(seenImageHeaders.every((h) => h.referer === "https://www.xiaohongshu.com/"));

  const xhsCn = await service.preview("https://xhslink.cn/o/demo456");
  assert.equal(xhsCn.status, "ready");
  assert.equal(xhsCn.previewSource, "obsidian-platform:xiaohongshu");

  const desktop = await service.preview(`https://www.xiaohongshu.com/explore/${desktopId}`);
  assert.equal(desktop.status, "ready");
  assert.equal(desktop.title, "无标题图文笔记首行当标题");
  assert.equal(desktop.author, "桌面作者");

  const riskBlocked = await service.preview(`https://www.xiaohongshu.com/explore/${"11".repeat(12)}`);
  assert.equal(riskBlocked.status, "unavailable");
  assert.equal(riskBlocked.quality, "blocked");
  assert.equal(riskBlocked.previewSource, "obsidian-platform:xiaohongshu-blocked");

  const mismatch = await service.preview(`https://www.xiaohongshu.com/explore/${"22".repeat(12)}`);
  assert.equal(mismatch.status, "unavailable");
  assert.equal(mismatch.quality, "blocked");
  assert.equal(mismatch.previewSource, "obsidian-platform:xiaohongshu-mismatch");
});

test("Douyin resolver extracts short-link target via manual redirect without desktop JS shell, handles note & anti-bot", async () => {
  const vaultRoot = join(tempDir, "vault-douyin");
  const store = new mod.VaultStore(createDiskVaultPort(vaultRoot));
  const vid = "7153412704651283743";
  const noteVid = "7253412704651283744";
  const captchaVid = "7353412704651283745";
  const shellVid = "7453412704651283746";
  let touchedDesktopShell = false;

  const videoRouterData = {
    loaderData: {
      "video_(id)/page": {
        videoInfoRes: {
          item_list: [
            {
              aweme_id: vid,
              desc: "测试视频文案第一行\n版本过低，升级后可展示全部信息",
              author: { nickname: "创作者小D" },
              video: {
                cover: { url_list: ["https://dyimg.example.com/cover.jpg"] },
                origin_cover: { url_list: ["https://dyimg.example.com/origin.jpg"] },
              },
            },
          ],
        },
      },
    },
  };

  const noteRouterData = {
    loaderData: {
      "note_(id)/page": {
        videoInfoRes: {
          item_list: [
            {
              aweme_id: noteVid,
              desc: "抖音图文作品标题",
              author: { nickname: "图文作者" },
              images: [
                { url_list: ["https://dyimg.example.com/n1.png"] },
                { url_list: ["https://dyimg.example.com/n2.png"] },
              ],
            },
          ],
        },
      },
    },
  };

  const service = new mod.LinkPreviewService({
    store,
    hostCheck: async () => {},
    platforms: mod.createBuiltinPlatformResolvers(),
    fetcher: async (url, opts) => {
      if (url === "https://v.douyin.com/H4ioO8vFFYU/") {
        assert.equal(opts.followRedirects, false);
        return {
          status: 302,
          headers: { location: `https://www.douyin.com/video/${vid}?previous_page=share` },
          bytes: new Uint8Array(0),
          url,
        };
      }
      if (url.startsWith("https://www.douyin.com/video/")) {
        touchedDesktopShell = true;
        return { status: 500, headers: {}, bytes: new Uint8Array(0), url };
      }
      if (url === `https://www.iesdouyin.com/share/video/${vid}/`) {
        return {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
          // Footer contains login prompt string; must NOT false-positive block valid _ROUTER_DATA!
          bytes: new TextEncoder().encode(
            `<html><body><footer>扫码登录</footer><script>window._ROUTER_DATA = ${JSON.stringify(videoRouterData)};</script></body></html>`,
          ),
          url,
        };
      }
      if (url === `https://www.iesdouyin.com/share/note/${noteVid}/`) {
        return {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
          bytes: new TextEncoder().encode(
            `<html><script>window._ROUTER_DATA = ${JSON.stringify(noteRouterData)};</script></html>`,
          ),
          url,
        };
      }
      if (url === `https://www.iesdouyin.com/share/video/${captchaVid}/`) {
        return {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
          bytes: new TextEncoder().encode("<html><title>验证码中间页</title>请拖动滑块完成验证</html>"),
          url,
        };
      }
      if (url === `https://www.iesdouyin.com/share/video/${shellVid}/`) {
        return {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
          bytes: new TextEncoder().encode("<html><head><title>抖音 - 记录美好生活</title></head><body></body></html>"),
          url,
        };
      }
      if (url.endsWith(".jpg")) {
        return { status: 200, headers: { "content-type": "image/jpeg" }, bytes: makeJpegHeader(), url };
      }
      if (url.endsWith(".png")) {
        const seed = url.charCodeAt(url.length - 5);
        return { status: 200, headers: { "content-type": "image/png" }, bytes: makePng(seed), url };
      }
      return { status: 404, headers: {}, bytes: new Uint8Array(), url };
    },
  });

  const videoRes = await service.preview("https://v.douyin.com/H4ioO8vFFYU/");
  assert.equal(touchedDesktopShell, false);
  assert.equal(videoRes.status, "ready");
  assert.equal(videoRes.quality, "partial");
  assert.equal(videoRes.title, "测试视频文案第一行");
  assert.equal(videoRes.author, "创作者小D");
  assert.equal(videoRes.imageIds.length, 1);
  assert.equal(videoRes.targetId, `douyin:${vid}`);
  assert.equal(videoRes.previewSource, "obsidian-platform:douyin");

  const noteRes = await service.preview(`https://www.douyin.com/note/${noteVid}`);
  assert.equal(noteRes.status, "ready");
  assert.equal(noteRes.quality, "complete");
  assert.equal(noteRes.imageIds.length, 2);

  const captchaRes = await service.preview(`https://www.douyin.com/video/${captchaVid}`);
  assert.equal(captchaRes.status, "unavailable");
  assert.equal(captchaRes.quality, "blocked");
  assert.equal(captchaRes.previewSource, "obsidian-platform:douyin-blocked");

  const shellRes = await service.preview(`https://www.douyin.com/video/${shellVid}`);
  assert.equal(shellRes.status, "unavailable");
  assert.equal(shellRes.quality, "blocked");
  assert.equal(shellRes.previewSource, "obsidian-platform:douyin-shell");

  // Built-ins can still be overridden by custom registerPlatformResolver (unshift)
  service.registerPlatformResolver({
    name: "custom-override",
    match: (u) => u.hostname.includes("douyin.com"),
    resolve: async (url) => ({
      schemaVersion: 2,
      originalUrl: url,
      title: "自定义覆盖返回",
      siteName: "抖音",
      description: "override ok",
      status: "ready",
      quality: "partial",
      previewSource: "custom-override",
    }),
  });
  const overridden = await service.preview("https://www.douyin.com/video/999999");
  assert.equal(overridden.previewSource, "custom-override");
});

test("WeChat verification gate, 10-min cache hit, manual force bypass, clearCache(), and VaultStore force forwarding", async () => {
  const vaultRoot = join(tempDir, "vault-cache");
  const store = new mod.VaultStore(createDiskVaultPort(vaultRoot));

  let articleFetchCount = 0;
  let blockedFetchCount = 0;
  let partialFailCount = 0;

  const service = new mod.LinkPreviewService({
    store,
    hostCheck: async () => {},
    cacheTtlMs: 10 * 60 * 1000,
    fetcher: async (url) => {
      if (url === "https://mp.weixin.qq.com/s/demo-verify") {
        blockedFetchCount++;
        return {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
          bytes: new TextEncoder().encode("<html><title>环境异常</title><div class='weui-msg'>当前环境异常，完成验证后即可继续访问 去验证</div></html>"),
          url,
        };
      }
      if (url === "https://example.com/cached-article") {
        articleFetchCount++;
        return {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
          bytes: new TextEncoder().encode(
            `<html><head><title>第${articleFetchCount}次标题</title><meta name="description" content="正文摘要"></head></html>`,
          ),
          url,
        };
      }
      if (url === "https://example.com/flaky-img-page") {
        partialFailCount++;
        return {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
          bytes: new TextEncoder().encode(
            `<html><head><meta property="og:title" content="坏图文章"><meta property="og:image" content="https://cdn.example.com/missing.png"></head></html>`,
          ),
          url,
        };
      }
      return { status: 404, headers: {}, bytes: new Uint8Array(), url };
    },
  });
  store.setLinkPreviewResolver((url, opts) => service.preview(url, opts));

  // 1. WeChat verification page must return blocked + unavailable and NEVER cache
  const wx1 = await service.preview("https://mp.weixin.qq.com/s/demo-verify");
  assert.equal(wx1.status, "unavailable");
  assert.equal(wx1.quality, "blocked");
  await service.preview("https://mp.weixin.qq.com/s/demo-verify");
  assert.equal(blockedFetchCount, 2);

  // 2. Partial image-save failures must NEVER cache
  const imgFail = await service.preview("https://example.com/flaky-img-page");
  assert.equal(imgFail.status, "ready");
  assert.equal(imgFail.imageSaveFailures, 1);
  await service.preview("https://example.com/flaky-img-page");
  assert.equal(partialFailCount, 2);

  // 3. Successful ready result hits 10-min cache, bypassed by force: true (including via VaultStore API)
  const res1 = await service.preview("https://example.com/cached-article");
  assert.equal(res1.title, "第1次标题");
  assert.equal(articleFetchCount, 1);

  const res2 = await service.preview("https://example.com/cached-article");
  assert.equal(res2.title, "第1次标题");
  assert.equal(articleFetchCount, 1);

  const apiRes = await store.handleFetch("/api/link-preview", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url: "https://example.com/cached-article", force: true }),
  });
  const apiJson = await apiRes.json();
  assert.equal(apiJson.title, "第2次标题");
  assert.equal(articleFetchCount, 2);

  service.clearCache();
  const resAfterClear = await service.preview("https://example.com/cached-article");
  assert.equal(resAfterClear.title, "第3次标题");
  assert.equal(articleFetchCount, 3);
});

test("Douyin Tier 2 browserFallback skips complete/blocked Tier 1, enriches partial/shell Tier 1, guards awemeId mismatch, and handles blocked/error safely", async () => {
  const vaultRoot = join(tempDir, "vault-douyin-tier2");
  const store = new mod.VaultStore(createDiskVaultPort(vaultRoot));
  const vidComplete = "7100000000000000001";
  const vidCaptcha = "7100000000000000002";
  const vidTitleOnly = "7100000000000000003";
  const vidShellNote = "7100000000000000004";
  const vidBlockedT2 = "7100000000000000005";
  const vidShellBlockedT2 = "7100000000000000006";
  const vidMismatchT2 = "7100000000000000007";
  const vidErrorT2 = "7100000000000000008";

  const completeRouterData = {
    loaderData: {
      "video_(id)/page": {
        videoInfoRes: {
          item_list: [
            {
              aweme_id: vidComplete,
              desc: "Tier 1 完整作品",
              author: { nickname: "作者1" },
              video: { cover: { url_list: ["https://dyimg.example.com/t1-cover.png"] } },
            },
          ],
        },
      },
    },
  };

  const fallbackCalls = [];
  const seenImgOpts = [];
  let nextFallbackImpl = async () => null;

  const service = new mod.LinkPreviewService({
    store,
    hostCheck: async () => {},
    timeoutMs: 35000,
    platforms: mod.createBuiltinPlatformResolvers({
      douyinBrowserFallback: async (target, opts) => {
        fallbackCalls.push({ target, opts });
        return await nextFallbackImpl(target, opts);
      },
    }),
    fetcher: async (url, opts) => {
      if (url === `https://www.iesdouyin.com/share/video/${vidComplete}/`) {
        return {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
          bytes: new TextEncoder().encode(
            `<html><script>window._ROUTER_DATA=${JSON.stringify(completeRouterData)};</script></html>`,
          ),
          url,
        };
      }
      if (url === `https://www.iesdouyin.com/share/video/${vidCaptcha}/`) {
        return {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
          bytes: new TextEncoder().encode("<html><title>验证码中间页</title>拖动滑块</html>"),
          url,
        };
      }
      if (
        url === `https://www.iesdouyin.com/share/video/${vidTitleOnly}/` ||
        url === `https://www.iesdouyin.com/share/video/${vidBlockedT2}/` ||
        url === `https://www.iesdouyin.com/share/video/${vidMismatchT2}/` ||
        url === `https://www.iesdouyin.com/share/video/${vidErrorT2}/`
      ) {
        return {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
          bytes: new TextEncoder().encode(
            `<html><head><title>Tier1 基础视频标题</title></head><body></body></html>`,
          ),
          url,
        };
      }
      if (
        url === `https://www.iesdouyin.com/share/note/${vidShellNote}/` ||
        url === `https://www.iesdouyin.com/share/video/${vidShellBlockedT2}/`
      ) {
        return {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
          bytes: new TextEncoder().encode(
            `<html><head><title>抖音 - 记录美好生活</title></head><body></body></html>`,
          ),
          url,
        };
      }
      if (url.startsWith("https://dycdn.example.com/")) {
        seenImgOpts.push({ url, userAgent: opts.userAgent, referer: opts.referer });
        const seed = url.charCodeAt(url.length - 5);
        return { status: 200, headers: { "content-type": "image/png" }, bytes: makePng(seed), url };
      }
      if (url === "https://dyimg.example.com/t1-cover.png") {
        return { status: 200, headers: { "content-type": "image/png" }, bytes: makePng(41), url };
      }
      return { status: 404, headers: {}, bytes: new Uint8Array(), url };
    },
  });

  // 1. Tier 1 complete -> Tier 2 NOT called
  const r1 = await service.preview(`https://www.douyin.com/video/${vidComplete}`);
  assert.equal(r1.status, "ready");
  assert.equal(r1.quality, "complete");
  assert.equal(r1.previewSource, "obsidian-platform:douyin");
  assert.equal(fallbackCalls.length, 0);

  // 2. Tier 1 blocked -> Tier 2 NOT called
  const r2 = await service.preview(`https://www.douyin.com/video/${vidCaptcha}`);
  assert.equal(r2.status, "unavailable");
  assert.equal(r2.quality, "blocked");
  assert.equal(fallbackCalls.length, 0);

  // 3. Tier 1 partial <title> -> Tier 2 enriches description + author + cover image
  nextFallbackImpl = async (target) => ({
    status: "ok",
    awemeId: target.id,
    description: "Tier2 完整视频文案标题 #标签",
    author: "Tier2 作者名",
    imageUrls: ["https://dycdn.example.com/t2-cover1.png"],
  });
  const r3 = await service.preview(`https://www.douyin.com/video/${vidTitleOnly}`);
  assert.equal(fallbackCalls.length, 1);
  assert.equal(r3.status, "ready");
  assert.equal(r3.quality, "complete");
  assert.equal(r3.title, "Tier2 完整视频文案标题 #标签");
  assert.equal(r3.author, "Tier2 作者名");
  assert.equal(r3.previewSource, "obsidian-platform:douyin-browser");
  assert.equal(r3.imageIds.length, 1);
  assert.equal(seenImgOpts[0].referer, "https://www.douyin.com/");
  assert.equal(seenImgOpts[0].userAgent, undefined);

  // 4. Tier 1 empty shell on /note/ -> Tier 2 returns 2 images
  nextFallbackImpl = async (target) => ({
    status: "ok",
    awemeId: target.id,
    description: "图文笔记完整正文",
    author: "图文创作者",
    imageUrls: [
      "https://dycdn.example.com/note-a.png",
      "https://dycdn.example.com/note-b.png",
    ],
  });
  const r4 = await service.preview(`https://www.douyin.com/note/${vidShellNote}`);
  assert.equal(r4.status, "ready");
  assert.equal(r4.quality, "complete");
  assert.equal(r4.previewSource, "obsidian-platform:douyin-browser");
  assert.equal(r4.imageIds.length, 2);

  // 5. Tier 1 <title> + Tier 2 blocked -> keeps Tier 1 partial title with honest reason
  nextFallbackImpl = async () => ({
    status: "blocked",
    reason: "抖音详情页触发安全验证，未绕过",
  });
  const r5 = await service.preview(`https://www.douyin.com/video/${vidBlockedT2}`);
  assert.equal(r5.status, "ready");
  assert.equal(r5.quality, "partial");
  assert.equal(r5.title, "Tier1 基础视频标题");
  assert.match(r5.reason, /安全验证/);

  // 6. Tier 1 empty shell + Tier 2 blocked -> blocked + unavailable
  const r6 = await service.preview(`https://www.douyin.com/video/${vidShellBlockedT2}`);
  assert.equal(r6.status, "unavailable");
  assert.equal(r6.quality, "blocked");
  assert.equal(r6.previewSource, "obsidian-platform:douyin-blocked");

  // 7. Tier 2 mismatched awemeId -> rejected without mixing wrong video
  nextFallbackImpl = async () => ({
    status: "ok",
    awemeId: "9999999999999999999",
    description: "错位的作品内容",
    author: "错误作者",
    imageUrls: ["https://dycdn.example.com/wrong.png"],
  });
  const r7 = await service.preview(`https://www.douyin.com/video/${vidMismatchT2}`);
  assert.equal(r7.status, "ready");
  assert.equal(r7.title, "Tier1 基础视频标题");
  assert.equal(r7.author, undefined);
  assert.equal(r7.imageIds, undefined);
  assert.equal(r7.previewSource, "obsidian-platform:douyin");

  // 8. Tier 2 throws -> safely falls back to Tier 1 without crashing
  nextFallbackImpl = async () => {
    throw new Error("remote window crashed");
  };
  const r8 = await service.preview(`https://www.douyin.com/video/${vidErrorT2}`);
  assert.equal(r8.status, "ready");
  assert.equal(r8.title, "Tier1 基础视频标题");
  assert.equal(r8.previewSource, "obsidian-platform:douyin");
});

test("isAllowedDouyinSubrequest filters heavy CDN UI/player scripts in fast mode and enforces host/resource boundaries", () => {
  assert.equal(
    mod.isAllowedDouyinSubrequest("https://www.douyin.com/video/7703956785496853798", "mainFrame"),
    true,
  );
  assert.equal(
    mod.isAllowedDouyinSubrequest("https://www.douyin.com/aweme/v1/web/aweme/detail?aweme_id=1", "xhr"),
    true,
  );
  // Security & cookie/signature CDN scripts stay allowed in fast mode
  for (const coreUrl of [
    "https://lf-douyin-pc-web.douyinstatic.com/obj/douyin-pc-web/bdms.123.js",
    "https://lf3-cdn-tos.bytescm.com/obj/goofy/secsdk/acrawler.js",
    "https://lf6-cdn-tos.bytescm.com/obj/security/mssdk-verify.js",
    "https://lf9-cdn-tos.bytescm.com/obj/passport/ttwid-loader.js",
  ]) {
    assert.equal(mod.isAllowedDouyinSubrequest(coreUrl, "script"), true);
  }
  // Heavy player / animation CDN scripts and Service Worker are blocked in fast mode, allowed when filterCdnScripts: false (except /sw.js)
  for (const heavyUrl of [
    "https://lf-douyin-pc-web.douyinstatic.com/obj/douyin-pc-web/ies/douyin_web/libs/pre-build-xgplayer.3614409a.js",
    "https://lf-douyin-pc-web.douyinstatic.com/obj/douyin-pc-web/ies/douyin_web/player-0.4f7a56ae.js",
    "https://lf-douyin-pc-web.douyinstatic.com/obj/douyin-pc-web/ies/douyin_web/lottie.bf6deed1.js",
  ]) {
    assert.equal(mod.isAllowedDouyinSubrequest(heavyUrl, "script"), false);
    assert.equal(
      mod.isAllowedDouyinSubrequest(heavyUrl, "script", { filterCdnScripts: false }),
      true,
    );
  }
  assert.equal(mod.isAllowedDouyinSubrequest("https://www.douyin.com/sw.js", "script"), false);

  // Blocked resource types regardless of host
  for (const rt of ["stylesheet", "media", "image", "font", "webSocket", "websocket"]) {
    assert.equal(
      mod.isAllowedDouyinSubrequest("https://www.douyin.com/assets/app.css", rt),
      false,
    );
    assert.equal(
      mod.isAllowedDouyinSubrequest("https://www.douyin.com/assets/app.css", rt, {
        filterCdnScripts: false,
      }),
      false,
    );
  }

  // Disallowed hosts, non-standard ports, credentials, and non-HTTP schemes
  for (const bad of [
    "https://evil.example.com/bdms.js",
    "http://127.0.0.1/aweme",
    "https://www.douyin.com:8443/video/1",
    "https://user:pass@www.douyin.com/video/1",
    "file:///C:/Windows/win.ini",
    "javascript:alert(1)",
  ]) {
    assert.equal(mod.isAllowedDouyinSubrequest(bad, "script"), false);
  }
});

test("isLinkRefreshing notifies subscribers immediately during refreshLink and clears cleanly afterwards", async () => {
  const url = "https://v.douyin.com/H4ioO8vFFYU/";
  const initialLink = mod.unavailableLinkPreview(url);
  let resolveApi;
  const apiPending = new Promise((resolve) => {
    resolveApi = resolve;
  });

  const observedDuringNotify = [];
  const committedActions = [];
  const port = {
    active: "board-1",
    writable: true,
    busy: false,
    error: "",
    rejectedDrafts: [],
    drafts: new Map(),
    state: {
      boards: [{ id: "board-1", name: "Main", revision: 1 }],
      sources: [{ id: "src-1", kind: "link", title: "v.douyin.com", revision: 1, versionId: "ver-1" }],
      placements: [{ id: "place-1", boardId: "board-1", sourceId: "src-1", x: 0, y: 0, w: 360, h: 180 }],
      relations: [],
      views: [],
    },
    async api(path) {
      assert.equal(path, "link-preview");
      return await apiPending;
    },
    async run(action, _expected, _history, committed) {
      committedActions.push(action);
      const res = { status: "committed", revisions: { "source:src-1": 2 } };
      committed?.(res);
      return res;
    },
    fail(err) {
      throw err instanceof Error ? err : new Error(String(err));
    },
    notify() {
      observedDuringNotify.push(mod.isLinkRefreshing(port, "src-1"));
    },
  };

  const card = {
    id: "place-1",
    boardId: "board-1",
    sourceId: "src-1",
    sourceRevision: 1,
    resolvedVersionId: "ver-1",
    title: "v.douyin.com",
    text: url,
    link: initialLink,
  };

  assert.equal(mod.isLinkRefreshing(port, "src-1"), false);
  const refreshPromise = mod.refreshLink(port, card, true);

  // notify() was invoked synchronously on start with isLinkRefreshing === true
  assert.equal(observedDuringNotify[0], true);
  assert.equal(mod.isLinkRefreshing(port, "src-1"), true);

  resolveApi({
    schemaVersion: 2,
    originalUrl: url,
    resolvedUrl: "https://www.douyin.com/video/7703956785496853798",
    title: "已抓取抖音标题",
    siteName: "抖音",
    description: "完整文案",
    status: "ready",
    quality: "complete",
    previewSource: "obsidian-platform:douyin-browser",
    fetchedAt: new Date().toISOString(),
  });
  await refreshPromise;

  assert.equal(mod.isLinkRefreshing(port, "src-1"), false);
  assert.equal(observedDuringNotify[observedDuringNotify.length - 1], false);
  assert.equal(committedActions.length, 1);
  assert.equal(committedActions[0].link.title, "已抓取抖音标题");
});

test("resolveRedirectCookie strips Cookie cross-origin and keeps same-origin", () => {
  assert.equal(
    mod.resolveRedirectCookie("https://www.douyin.com/video/1", "https://www.douyin.com/video/2", "ttwid=abc"),
    "ttwid=abc",
  );
  assert.equal(
    mod.resolveRedirectCookie("https://www.douyin.com/video/1", "https://www.iesdouyin.com/share/video/1/", "ttwid=abc"),
    undefined,
  );
  assert.equal(
    mod.resolveRedirectCookie("https://www.douyin.com/video/1", "https://www.douyin.com/video/2", undefined),
    undefined,
  );
});

test("Douyin Tier 1.5 pure-HTTP path uses Share Set-Cookie ttwid, skips BrowserWindow, guards mismatch/blocked, and falls back only on non-blocked empty response", async () => {
  const vaultRoot = join(tempDir, "vault-douyin-tier15");
  const store = new mod.VaultStore(createDiskVaultPort(vaultRoot));
  const vidHttp = "7200000000000000001";
  const vidNoteHttp = "7200000000000000002";
  const vidMismatchHttp = "7200000000000000003";
  const vidForbiddenHttp = "7200000000000000004";
  const vidShellBlockedHttp = "7200000000000000005";
  const vidEmptyFallback = "7200000000000000006";

  const fallbackCalls = [];
  const seenDetailReqs = [];
  const seenImgReqs = [];

  const service = new mod.LinkPreviewService({
    store,
    hostCheck: async () => {},
    timeoutMs: 35000,
    platforms: mod.createBuiltinPlatformResolvers({
      douyinBrowserFallback: async (target, opts) => {
        fallbackCalls.push({ target, opts });
        return {
          status: "ok",
          awemeId: target.id,
          description: "Tier2 兜底正文",
          author: "兜底作者",
          imageUrls: ["https://dy15.example.com/t2-cover.png"],
        };
      },
    }),
    fetcher: async (url, opts) => {
      if (url.startsWith("https://www.iesdouyin.com/share/")) {
        const isShell = url.includes(vidShellBlockedHttp);
        const cookieHeader = url.includes(vidNoteHttp)
          ? "__ac_nonce=12345678, ttwid=1%7Cnote_ttwid_token_value%7C1700000000; Path=/; Domain=.douyin.com"
          : "ttwid=1%7Cvideo_ttwid_token_value%7C1700000000; Path=/; HttpOnly";
        return {
          status: 200,
          headers: {
            "content-type": "text/html; charset=utf-8",
            "set-cookie": cookieHeader,
          },
          bytes: new TextEncoder().encode(
            isShell
              ? "<html><head><title>抖音 - 记录美好生活</title></head><body></body></html>"
              : "<html><head><title>Tier1 基础原标题</title></head><body></body></html>",
          ),
          url,
        };
      }
      if (url.startsWith("https://www.douyin.com/aweme/v1/web/aweme/detail?")) {
        seenDetailReqs.push({
          url,
          cookie: opts.cookie,
          referer: opts.referer,
          followRedirects: opts.followRedirects,
        });
        if (url.includes(`aweme_id=${vidHttp}`)) {
          return {
            status: 200,
            headers: { "content-type": "application/json; charset=utf-8" },
            bytes: new TextEncoder().encode(
              JSON.stringify({
                aweme_detail: {
                  aweme_id: vidHttp,
                  desc: "纯HTTP抖音极速标题\n完整描述正文",
                  author: { nickname: "极速创作者" },
                  video: { cover: { url_list: ["https://dy15.example.com/v1-cover.jpg"] } },
                },
              }),
            ),
            url,
          };
        }
        if (url.includes(`aweme_id=${vidNoteHttp}`)) {
          return {
            status: 200,
            headers: { "content-type": "application/json; charset=utf-8" },
            bytes: new TextEncoder().encode(
              JSON.stringify({
                aweme_detail: {
                  aweme_id: vidNoteHttp,
                  desc: "纯HTTP图文笔记标题",
                  author: { nickname: "图文作者" },
                  images: [
                    { url_list: ["https://dy15.example.com/n1.png"] },
                    { url_list: ["https://dy15.example.com/n2.png"] },
                  ],
                },
              }),
            ),
            url,
          };
        }
        if (url.includes(`aweme_id=${vidMismatchHttp}`)) {
          return {
            status: 200,
            headers: { "content-type": "application/json; charset=utf-8" },
            bytes: new TextEncoder().encode(
              JSON.stringify({
                aweme_detail: {
                  aweme_id: "9999999999999999999",
                  desc: "错误的视频标题",
                  author: { nickname: "错误作者" },
                  video: { cover: { url_list: ["https://dy15.example.com/wrong.jpg"] } },
                },
              }),
            ),
            url,
          };
        }
        if (url.includes(`aweme_id=${vidForbiddenHttp}`) || url.includes(`aweme_id=${vidShellBlockedHttp}`)) {
          return { status: 403, headers: {}, bytes: new Uint8Array(), url };
        }
        if (url.includes(`aweme_id=${vidEmptyFallback}`)) {
          return { status: 200, headers: { "content-type": "application/json" }, bytes: new Uint8Array(), url };
        }
      }
      if (url.startsWith("https://dy15.example.com/")) {
        seenImgReqs.push({ url, referer: opts.referer, cookie: opts.cookie });
        if (url.endsWith(".jpg")) {
          return { status: 200, headers: { "content-type": "image/jpeg" }, bytes: makeJpegHeader(), url };
        }
        const seed = url.charCodeAt(url.length - 5);
        return { status: 200, headers: { "content-type": "image/png" }, bytes: makePng(seed), url };
      }
      return { status: 404, headers: {}, bytes: new Uint8Array(), url };
    },
  });

  // 1. Video resolves purely via HTTP detail without touching BrowserWindow
  const r1 = await service.preview(`https://www.douyin.com/video/${vidHttp}`);
  assert.equal(fallbackCalls.length, 0);
  assert.equal(r1.status, "ready");
  assert.equal(r1.quality, "complete");
  assert.equal(r1.previewSource, "obsidian-platform:douyin-http");
  assert.equal(r1.title, "纯HTTP抖音极速标题");
  assert.equal(r1.author, "极速创作者");
  assert.equal(r1.imageIds.length, 1);
  assert.equal(seenDetailReqs[0].cookie, "ttwid=1%7Cvideo_ttwid_token_value%7C1700000000");
  assert.equal(seenDetailReqs[0].referer, `https://www.douyin.com/video/${vidHttp}`);
  assert.equal(seenDetailReqs[0].followRedirects, false);
  assert.equal(seenImgReqs[0].referer, "https://www.douyin.com/");
  assert.equal(seenImgReqs[0].cookie, undefined);

  // 2. Note resolves multiple images via Tier 1.5 HTTP
  const r2 = await service.preview(`https://www.douyin.com/note/${vidNoteHttp}`);
  assert.equal(fallbackCalls.length, 0);
  assert.equal(r2.previewSource, "obsidian-platform:douyin-http");
  assert.equal(r2.author, "图文作者");
  assert.equal(r2.imageIds.length, 2);
  assert.equal(seenDetailReqs[1].cookie, "ttwid=1%7Cnote_ttwid_token_value%7C1700000000");

  // 3. aweme_id mismatch in Tier 1.5 is rejected and never mixes wrong metadata (Tier 2 fallback supplies clean title/author)
  const r3 = await service.preview(`https://www.douyin.com/video/${vidMismatchHttp}`);
  assert.notEqual(r3.title, "错误的视频标题");
  assert.notEqual(r3.author, "错误作者");
  assert.equal(r3.title, "Tier2 兜底正文");
  assert.equal(r3.author, "兜底作者");
  assert.equal(fallbackCalls.length, 1);

  // 4. Tier 1.5 HTTP 403 -> stops without invoking BrowserWindow, keeps Tier 1 partial title if present
  const fallbackBeforeBlocked = fallbackCalls.length;
  const r4 = await service.preview(`https://www.douyin.com/video/${vidForbiddenHttp}`);
  assert.equal(fallbackCalls.length, fallbackBeforeBlocked);
  assert.equal(r4.status, "ready");
  assert.equal(r4.quality, "partial");
  assert.equal(r4.title, "Tier1 基础原标题");
  assert.match(r4.reason, /安全验证/);

  // 5. Tier 1 shell + Tier 1.5 HTTP 403 -> blocked + unavailable without invoking BrowserWindow
  const r5 = await service.preview(`https://www.douyin.com/video/${vidShellBlockedHttp}`);
  assert.equal(fallbackCalls.length, fallbackBeforeBlocked);
  assert.equal(r5.status, "unavailable");
  assert.equal(r5.quality, "blocked");
  assert.equal(r5.previewSource, "obsidian-platform:douyin-blocked");

  // 6. Non-blocked empty HTTP 200 falls back cleanly to Tier 2 BrowserWindow
  const r6 = await service.preview(`https://www.douyin.com/video/${vidEmptyFallback}`);
  assert.equal(fallbackCalls.length, fallbackBeforeBlocked + 1);
  assert.equal(r6.status, "ready");
  assert.equal(r6.previewSource, "obsidian-platform:douyin-browser");
  assert.equal(r6.author, "兜底作者");
});

test("anti-bot false-positive resilience, balanced script extraction, and cache partial exclusion", () => {
  // Valid SSR pages with timestamp 1730001299 or captcha JS strings must NOT falsely block
  const validXhsHtml = `<html><head><title>美食笔记</title></head><body>1730001299<script>window.__INITIAL_STATE__={"note":{"noteDetailMap":{}}}</SCRIPT></body></html>`;
  assert.equal(mod.detectHardBlock(validXhsHtml, "https://www.xiaohongshu.com/explore/abc"), null);

  const validDouyinHtml = `<html><script>window.captcha_verify="sdk";</script><script>window._ROUTER_DATA={"loaderData":{}};</script></html>`;
  assert.equal(mod.detectHardBlock(validDouyinHtml, "https://www.douyin.com/video/123"), null);

  // Actual block pages without state still trigger
  assert.ok(
    mod.detectHardBlock("<html><body>当前环境IP存在风险</body></html>", "https://www.xiaohongshu.com/explore/abc"),
  );
  assert.ok(
    mod.detectHardBlock("<html><body>请拖动滑块完成验证</body></html>", "https://www.douyin.com/video/123"),
  );

  // Balanced JSON extraction ignores trailing SSR IIFE & uppercase </SCRIPT>
  const trailingIifeHtml = `<script>window.__INITIAL_STATE__={"ok":true,"nested":{"v":"</script>fake"}};(function(){var s=document.currentScript;})();</SCRIPT>`;
  const extracted = mod.extractScriptAssignment(trailingIifeHtml, /window\.__INITIAL_STATE__\s*=\s*/i);
  assert.equal(extracted, `{"ok":true,"nested":{"v":"</script>fake"}}`);
  assert.deepEqual(JSON.parse(extracted), { ok: true, nested: { v: "</script>fake" } });

  // Cache refuses partial and reason-bearing degraded metadata
  const cache = new mod.LinkPreviewCache();
  assert.equal(
    cache.set("https://example.com/p", {
      schemaVersion: 2,
      originalUrl: "https://example.com/p",
      title: "Partial",
      siteName: "Example",
      description: "",
      status: "ready",
      quality: "partial",
    }),
    false,
  );
  assert.equal(
    cache.set("https://example.com/r", {
      schemaVersion: 2,
      originalUrl: "https://example.com/r",
      title: "Degraded",
      siteName: "Example",
      description: "",
      status: "ready",
      quality: "complete",
      reason: "封面未获取",
    }),
    false,
  );
  assert.equal(
    cache.set("https://example.com/ok", {
      schemaVersion: 2,
      originalUrl: "https://example.com/ok",
      title: "Clean",
      siteName: "Example",
      description: "Full text",
      status: "ready",
      quality: "complete",
    }),
    true,
  );
});

test("createElectronDouyinFallback serializes concurrency, bounds clearStorageData, falls through Pass 1 error to Pass 2, and disposes cleanly", async () => {
  const events = [];
  let activeWindows = 0;
  let maxActiveWindows = 0;
  let createdCount = 0;
  let destroyedCount = 0;
  let hangStorage = false;
  let passAttempt = 0;

  class MockBrowserWindow {
    constructor(opts) {
      createdCount++;
      activeWindows++;
      maxActiveWindows = Math.max(maxActiveWindows, activeWindows);
      this._destroyed = false;
      this._listeners = new Map();
      this._passIdx = ++passAttempt;
      events.push(`create:${this._passIdx}:sandbox=${opts.webPreferences.sandbox}`);
      this.webContents = {
        session: {
          webRequest: { onBeforeRequest: () => {} },
          on: () => {},
          removeAllListeners: () => {},
          clearStorageData: () => {
            events.push(`clearStorage:${this._passIdx}`);
            return hangStorage ? new Promise(() => {}) : Promise.resolve();
          },
        },
        getURL: () => "https://www.douyin.com/video/7153412704651283743",
        loadURL: async () => {
          await new Promise((r) => setTimeout(r, 15));
          for (const cb of this._listeners.get("dom-ready") ?? []) cb();
        },
        executeJavaScript: async (code) => {
          if (this._passIdx === 1 && !code.includes("fetch(")) {
            throw new Error("pass1 eval boom");
          }
          if (!code.includes("fetch(")) {
            return { title: "视频页", body: "a".repeat(250), hasRealShell: true };
          }
          return {
            status: "ok",
            awemeId: "7153412704651283743",
            description: "Pass2 兜底成功正文",
            author: "Pass2作者",
            imageUrls: ["https://dycdn.example.com/c.jpg"],
            postText: "ok",
          };
        },
        stop: () => {},
        on: (ev, cb) => {
          const arr = this._listeners.get(ev) ?? [];
          arr.push(cb);
          this._listeners.set(ev, arr);
        },
        removeListener: () => {},
        setWindowOpenHandler: () => {},
      };
    }
    isDestroyed() {
      return this._destroyed;
    }
    destroy() {
      if (!this._destroyed) {
        this._destroyed = true;
        destroyedCount++;
        activeWindows = Math.max(0, activeWindows - 1);
        events.push(`destroy:${this._passIdx}`);
      }
    }
    close() {
      this.destroy();
    }
  }

  const ctrl = mod.createElectronDouyinFallback({
    loadRemote: () => ({ BrowserWindow: MockBrowserWindow }),
    assertHost: async () => {},
    clearStorageTimeoutMs: 30,
  });

  // 1. Pass 1 executeJavaScript throws -> settles Pass 1 immediately and succeeds via Pass 2 with hanging clearStorageData
  hangStorage = true;
  const t0 = Date.now();
  const r1 = await ctrl.fallback({ kind: "video", id: "7153412704651283743" }, { timeoutMs: 12000 });
  assert.equal(r1?.status, "ok");
  assert.equal(r1?.author, "Pass2作者");
  assert.ok(Date.now() - t0 < 2500, "Hanging clearStorageData and Pass 1 error must NOT stall");
  assert.ok(events.indexOf("destroy:1") < events.indexOf("clearStorage:1"), "win.destroy must precede clearStorageData");

  // 2. 3 concurrent calls run strictly serially (maxActiveWindows === 1) + dispose cleanly drains
  hangStorage = false;
  const runs = Promise.all([
    ctrl.fallback({ kind: "video", id: "7153412704651283743" }, { timeoutMs: 10000 }),
    ctrl.fallback({ kind: "video", id: "7153412704651283744" }, { timeoutMs: 10000 }),
    ctrl.fallback({ kind: "video", id: "7153412704651283745" }, { timeoutMs: 10000 }),
  ]);
  const results = await runs;
  assert.equal(results.every((r) => r?.status === "ok"), true);
  assert.equal(maxActiveWindows, 1);

  await ctrl.dispose();
  assert.equal(destroyedCount, createdCount, "Zero leaked BrowserWindows");
});

test("createObsidianHttpFetcher requestUrl fallback rejects cookies and re-validates resolved URLs against SSRF", async () => {
  const fetcherCookie = mod.createObsidianHttpFetcher(
    {
      assertPublicUrl: mod.assertPublicUrl,
      assertPublicHost: async () => {},
    },
    {
      nodeModules: null,
      proxyOverrides: { resolveElectronProxy: () => null, env: {} },
      requestUrlFn: async () => ({
        status: 200,
        headers: {},
        arrayBuffer: new ArrayBuffer(0),
      }),
    },
  );
  await assert.rejects(
    fetcherCookie("https://example.com/a", {
      accept: "application/json",
      timeoutMs: 2000,
      maxBytes: 1024,
      cookie: "ttwid=secret",
    }),
    /Cookie/,
  );

  const fetcherUnsafeRedirect = mod.createObsidianHttpFetcher(
    {
      assertPublicUrl: mod.assertPublicUrl,
      assertPublicHost: async () => {},
    },
    {
      nodeModules: null,
      proxyOverrides: { resolveElectronProxy: () => null, env: {} },
      requestUrlFn: async () => ({
        status: 200,
        url: "http://127.0.0.1/secret",
        headers: { "content-type": "text/html" },
        arrayBuffer: new TextEncoder().encode("<html></html>").buffer,
      }),
    },
  );
  await assert.rejects(
    fetcherUnsafeRedirect("https://example.com/redir", {
      accept: "text/html",
      timeoutMs: 2000,
      maxBytes: 1024,
    }),
    mod.UnsafeUrlError,
  );
});

test("proxy parsing, NO_PROXY matching, Electron/env precedence, and createProxyAwareHostCheck", async () => {
  assert.deepEqual(mod.parsePacProxyString("PROXY 127.0.0.1:7897; DIRECT"), [
    { type: "http", host: "127.0.0.1", port: 7897 },
    { type: "direct" },
  ]);
  assert.deepEqual(
    mod.parsePacProxyString("HTTP [::1]:8080; SOCKS5 127.0.0.1:1080; HTTPS corp.example:8443"),
    [
      { type: "http", host: "::1", port: 8080 },
      { type: "unsupported", scheme: "socks5", raw: "SOCKS5 127.0.0.1:1080" },
      { type: "unsupported", scheme: "https", raw: "HTTPS corp.example:8443" },
    ],
  );
  assert.deepEqual(mod.parsePacProxyString("PROXY badhost:99999; ; INVALID"), []);

  const authEnv = { HTTPS_PROXY: "http://alice:p%40ss@proxy.corp.local:8443" };
  assert.deepEqual(mod.resolveEnvProxyForUrl("https://www.youtube.com/watch?v=1", authEnv), [
    {
      type: "http",
      host: "proxy.corp.local",
      port: 8443,
      authHeader: `Basic ${Buffer.from("alice:p@ss").toString("base64")}`,
    },
  ]);

  const socksCredEnv = { ALL_PROXY: "socks5h://user:secret@127.0.0.1:1080" };
  const socksDirectives = mod.resolveEnvProxyForUrl("https://github.com", socksCredEnv);
  assert.equal(socksDirectives[0].type, "unsupported");
  assert.equal(socksDirectives[0].scheme, "socks5h");
  assert.equal(socksDirectives[0].raw.includes("secret"), false);

  const noProxyEnv = {
    HTTPS_PROXY: "http://127.0.0.1:7897",
    NO_PROXY: ".corp.local,localhost,example.com:8080,[::1]",
  };
  assert.deepEqual(mod.resolveEnvProxyForUrl("https://api.corp.local/v1", noProxyEnv), [{ type: "direct" }]);
  assert.deepEqual(mod.resolveEnvProxyForUrl("http://example.com:8080/a", noProxyEnv), [{ type: "direct" }]);
  assert.equal(mod.resolveEnvProxyForUrl("https://badcorp.local/a", noProxyEnv)[0].type, "http");
  assert.equal(mod.resolveEnvProxyForUrl("https://example.com:443/a", noProxyEnv)[0].type, "http");

  const fromElectron = await mod.resolveProxyDirectives("https://www.youtube.com", {
    overrides: {
      resolveElectronProxy: async () => "PROXY 127.0.0.1:7897; DIRECT",
      env: { HTTPS_PROXY: "http://127.0.0.1:9999" },
    },
  });
  assert.deepEqual(fromElectron, [
    { type: "http", host: "127.0.0.1", port: 7897 },
    { type: "direct" },
  ]);

  const fallbackEnv = await mod.resolveProxyDirectives("https://www.youtube.com", {
    overrides: {
      resolveElectronProxy: async () => "DIRECT",
      env: { HTTPS_PROXY: "http://127.0.0.1:8888" },
    },
  });
  assert.deepEqual(fallbackEnv, [{ type: "http", host: "127.0.0.1", port: 8888 }]);

  let baseHostCalls = 0;
  const hostCheckProxied = mod.createProxyAwareHostCheck(
    async () => {
      baseHostCalls++;
      throw Error("ENOTFOUND split-dns");
    },
    { resolveElectronProxy: () => "PROXY 127.0.0.1:7897", env: {} },
  );
  await hostCheckProxied("www.youtube.com", { url: "https://www.youtube.com/watch?v=1" });
  assert.equal(baseHostCalls, 0);
  await assert.rejects(() => hostCheckProxied("localhost"), mod.UnsafeUrlError);
  await assert.rejects(() => hostCheckProxied("127.0.0.1", { url: "http://127.0.0.1/secret" }), mod.UnsafeUrlError);

  const hostCheckDirect = mod.createProxyAwareHostCheck(
    async () => { baseHostCalls++; },
    { resolveElectronProxy: () => "DIRECT", env: {} },
  );
  await hostCheckDirect("example.com", { url: "https://example.com/" });
  assert.equal(baseHostCalls, 1);
});

test("createObsidianHttpFetcher routes HTTP proxy, CONNECT tunnels, aborts, and SOCKS5 fallback cleanly", async () => {
  const http = await import("node:http");
  const seenForwardRequests = [];
  const seenConnects = [];
  let tlsClientHelloSeen = false;
  const hangingSockets = new Set();

  const targetServer = http.createServer((req, res) => {
    if (req.url === "/redir-loopback") {
      res.writeHead(302, { location: "http://127.0.0.1:8642/secret" });
      res.end();
      return;
    }
    if (req.url === "/huge") {
      res.writeHead(200, { "content-type": "text/html" });
      res.end("x".repeat(4096));
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end("<html><title>ProxyOK</title></html>");
  });

  const proxyServer = http.createServer((req, res) => {
    seenForwardRequests.push({
      url: req.url,
      host: req.headers.host,
      proxyAuth: req.headers["proxy-authorization"],
    });
    const parsedTarget = new URL(req.url);
    const upstream = http.request(
      {
        host: "127.0.0.1",
        port: targetServer.address().port,
        method: "GET",
        path: `${parsedTarget.pathname}${parsedTarget.search}`,
        agent: false,
      },
      (upRes) => {
        res.writeHead(upRes.statusCode ?? 200, upRes.headers);
        upRes.pipe(res);
      },
    );
    upstream.on("error", (err) => {
      res.writeHead(502);
      res.end(err.message);
    });
    upstream.end();
  });

  proxyServer.on("connect", (req, clientSocket) => {
    seenConnects.push({
      url: req.url,
      host: req.headers.host,
      proxyAuth: req.headers["proxy-authorization"],
    });
    if (req.url === "reject.test:443") {
      clientSocket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
      return;
    }
    if (req.url === "hang.test:443") {
      hangingSockets.add(clientSocket);
      clientSocket.on("close", () => hangingSockets.delete(clientSocket));
      clientSocket.on("end", () => clientSocket.destroy());
      clientSocket.resume();
      return;
    }
    if (req.url === "tls.test:443") {
      clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      clientSocket.once("data", (chunk) => {
        // First TLS ClientHello byte is 0x16 (handshake record)
        if (chunk[0] === 0x16) tlsClientHelloSeen = true;
        clientSocket.destroy();
      });
      return;
    }
    clientSocket.end("HTTP/1.1 404 Not Found\r\n\r\n");
  });

  await new Promise((res) => targetServer.listen(0, "127.0.0.1", res));
  await new Promise((res) => proxyServer.listen(0, "127.0.0.1", res));

  try {
    const proxyPort = proxyServer.address().port;
    const proxyCheck = mod.createProxyAwareHostCheck(
      async () => { throw Error("should not call local DNS"); },
      { env: { HTTP_PROXY: `http://bob:pw@127.0.0.1:${proxyPort}`, HTTPS_PROXY: `http://bob:pw@127.0.0.1:${proxyPort}` } },
    );

    const fetcherHttp = mod.createObsidianHttpFetcher(
      { assertPublicUrl: mod.assertPublicUrl, assertPublicHost: proxyCheck },
      {
        proxyOverrides: {
          resolveElectronProxy: () => null,
          env: {
            HTTP_PROXY: `http://bob:pw@127.0.0.1:${proxyPort}`,
            HTTPS_PROXY: `http://bob:pw@127.0.0.1:${proxyPort}`,
          },
        },
      },
    );

    const okPage = await fetcherHttp("http://example.test/page", {
      accept: "text/html",
      timeoutMs: 3000,
      maxBytes: 4096,
    });
    assert.equal(okPage.status, 200);
    assert.equal(new TextDecoder().decode(okPage.bytes).includes("ProxyOK"), true);
    assert.equal(seenForwardRequests[0].url, "http://example.test/page");
    assert.equal(seenForwardRequests[0].host, "example.test");
    assert.equal(
      seenForwardRequests[0].proxyAuth,
      `Basic ${Buffer.from("bob:pw").toString("base64")}`,
    );

    await assert.rejects(
      fetcherHttp("http://example.test/huge", {
        accept: "text/html",
        timeoutMs: 3000,
        maxBytes: 64,
      }),
      /响应体积超出上限/,
    );

    await assert.rejects(
      fetcherHttp("https://reject.test/video", {
        accept: "text/html",
        timeoutMs: 3000,
        maxBytes: 1024,
      }),
      /代理隧道失败 \(HTTP 502\)/,
    );

    const ac = new AbortController();
    setTimeout(() => ac.abort(), 40);
    await assert.rejects(
      fetcherHttp("https://hang.test/video", {
        accept: "text/html",
        timeoutMs: 3000,
        maxBytes: 1024,
        signal: ac.signal,
      }),
      /请求已取消/,
    );
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(hangingSockets.size, 0);

    await assert.rejects(
      fetcherHttp("https://tls.test/video", {
        accept: "text/html",
        timeoutMs: 3000,
        maxBytes: 1024,
      }),
    );
    assert.equal(tlsClientHelloSeen, true);

    // SOCKS5 connects via RFC 1928 tunnel without local DNS lookup, supports isolated cookies, and blocks 302 -> loopback
    const net = await import("node:net");
    const socksServer = net.createServer((clientSock) => {
      let stage = "greeting";
      let buf = Buffer.alloc(0);
      clientSock.on("data", (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        if (stage === "greeting" && buf.length >= 2) {
          stage = "connect";
          buf = buf.subarray(2 + buf[1]);
          clientSock.write(Buffer.from([0x05, 0x00]));
        }
        if (stage === "connect" && buf.length >= 7) {
          stage = "relay";
          clientSock.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, 0, 0]));
          const upstream = net.connect({ host: "127.0.0.1", port: targetServer.address().port });
          const rest = buf.subarray(7 + buf[4]);
          if (rest.length > 0) upstream.write(rest);
          clientSock.pipe(upstream);
          upstream.pipe(clientSock);
          upstream.on("error", () => clientSock.destroy());
          clientSock.on("error", () => upstream.destroy());
        }
      });
    });
    await new Promise((res) => socksServer.listen(0, "127.0.0.1", res));
    try {
      const socksPort = socksServer.address().port;
      let dnsCalled = 0;
      const fetcherSocks = mod.createObsidianHttpFetcher(
        {
          assertPublicUrl: mod.assertPublicUrl,
          assertPublicHost: async () => { dnsCalled++; },
        },
        {
          proxyOverrides: { resolveElectronProxy: () => `SOCKS5 127.0.0.1:${socksPort}`, env: {} },
        },
      );
      const socksRes = await fetcherSocks("http://example.test/page", {
        accept: "text/html",
        timeoutMs: 2000,
        maxBytes: 4096,
        cookie: "ttwid=secret",
      });
      assert.equal(socksRes.status, 200);
      assert.equal(new TextDecoder().decode(socksRes.bytes).includes("ProxyOK"), true);
      assert.equal(dnsCalled, 0);

      await assert.rejects(
        fetcherSocks("http://example.test/redir-loopback", {
          accept: "text/html",
          timeoutMs: 2000,
          maxBytes: 4096,
        }),
        mod.UnsafeUrlError,
      );

      const fetcherSocks4 = mod.createObsidianHttpFetcher(
        { assertPublicUrl: mod.assertPublicUrl, assertPublicHost: async () => {} },
        {
          proxyOverrides: { resolveElectronProxy: () => "SOCKS4 127.0.0.1:1080", env: {} },
          requestUrlFn: async () => ({ status: 200, headers: {}, arrayBuffer: new ArrayBuffer(0) }),
        },
      );
      await assert.rejects(
        fetcherSocks4("https://www.douyin.com/video/1", {
          accept: "text/html",
          timeoutMs: 2000,
          maxBytes: 4096,
          cookie: "ttwid=secret",
        }),
        /当前代理协议/,
      );
    } finally {
      socksServer.closeAllConnections?.();
      await new Promise((res) => socksServer.close(() => res()));
    }
  } finally {
    for (const sock of hangingSockets) sock.destroy();
    proxyServer.closeAllConnections?.();
    targetServer.closeAllConnections?.();
    await Promise.all([
      new Promise((res) => proxyServer.close(() => res())),
      new Promise((res) => targetServer.close(() => res())),
    ]);
  }
});

test("dns-pin helpers enforce fail-closed validation, support all 3 lookup signatures, and pin direct/redirect hops", async () => {
  const { EventEmitter } = await import("node:events");
  const lookupAsync = (fn, hostname, opts) =>
    new Promise((resolve, reject) => {
      const cb = (err, address, family) => (err ? reject(err) : resolve({ address, family }));
      if (opts === undefined) fn(hostname, cb);
      else fn(hostname, opts, cb);
    });

  // Fail closed on mixed public + loopback records and empty DNS results.
  await assert.rejects(
    mod.resolvePinnedPublicAddresses("mixed.test", {
      customLookup: async () => [
        { address: "93.184.216.34", family: 4 },
        { address: "127.0.0.1", family: 4 },
      ],
    }),
    mod.UnsafeUrlError,
  );
  await assert.rejects(
    mod.resolvePinnedPublicAddresses("empty.test", { customLookup: async () => [] }),
    mod.UnsafeUrlError,
  );

  // All 3 Node dns.lookup signatures work strictly against pinned records with zero OS fallback.
  const pinnedLookup = mod.createPinnedLookup("Pinned.Example.", [
    { address: "93.184.216.34", family: 4 },
    { address: "2606:2800:220:1:248:1893:25c8:1946", family: 6 },
  ]);
  const r2 = await lookupAsync(pinnedLookup, "pinned.example");
  assert.deepEqual(r2, { address: "93.184.216.34", family: 4 });
  const r4 = await lookupAsync(pinnedLookup, "pinned.example", 4);
  assert.deepEqual(r4, { address: "93.184.216.34", family: 4 });
  const r6 = await lookupAsync(pinnedLookup, "pinned.example", { family: 6 });
  assert.deepEqual(r6, { address: "2606:2800:220:1:248:1893:25c8:1946", family: 6 });
  const rAll = await lookupAsync(pinnedLookup, "pinned.example", { all: true });
  assert.equal(rAll.address.length, 2);
  assert.equal(rAll.address[0].address, "93.184.216.34");
  const r4Only = mod.createPinnedLookup("v4.test", [{ address: "93.184.216.34", family: 4 }]);
  await assert.rejects(lookupAsync(r4Only, "v4.test", 6), /ENOTFOUND/);
  await assert.rejects(lookupAsync(r4Only, "other.test", 4), mod.UnsafeUrlError);

  // Mock Node transports verifying direct hop pins IP even when guards is omitted.
  const makeMockTransport = (responder) => ({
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
      return req;
    },
  });

  const capturedHttpsOpts = [];
  let rebindCalls = 0;
  const mockHttps = makeMockTransport(async (options, reply) => {
    capturedHttpsOpts.push(options);
    // Simulate Node net.connect calling options.lookup after TOCTOU window: must still yield pinned IP!
    const looked = await lookupAsync(options.lookup, options.hostname, { all: true });
    assert.deepEqual(looked.address, [{ address: "93.184.216.34", family: 4 }]);
    reply(200, { "content-type": "text/html" }, "<html><title>Pinned</title></html>");
  });
  const fetcherDirect = mod.createObsidianHttpFetcher(undefined, {
    proxyOverrides: { resolveElectronProxy: () => "DIRECT", env: {} },
    dnsLookup: async () => {
      rebindCalls++;
      return rebindCalls === 1
        ? [{ address: "93.184.216.34", family: 4 }]
        : [{ address: "127.0.0.1", family: 4 }];
    },
    nodeModules: { http: mockHttps, https: mockHttps, zlib: null },
  });

  const okDirect = await fetcherDirect("https://rebind.test/post", {
    accept: "text/html",
    timeoutMs: 2000,
    maxBytes: 4096,
  });
  assert.equal(okDirect.status, 200);
  assert.equal(rebindCalls, 1);
  assert.equal(capturedHttpsOpts.length, 1);
  assert.equal(capturedHttpsOpts[0].hostname, "rebind.test");
  assert.equal(capturedHttpsOpts[0].agent, false);
  assert.equal(capturedHttpsOpts[0].servername, "rebind.test");
  assert.equal(capturedHttpsOpts[0].rejectUnauthorized, true);
  assert.equal(capturedHttpsOpts[0].headers.Host, "rebind.test");
  assert.equal(capturedHttpsOpts[0].headers.Connection, "close");

  // Redirect to a rebinding target host resolves uncached and blocks before connecting to hop 2.
  let hopCount = 0;
  const fetcherRedirect = mod.createObsidianHttpFetcher(undefined, {
    proxyOverrides: { resolveElectronProxy: () => "DIRECT", env: {} },
    dnsLookup: async (host) => {
      if (host === "start.test") return [{ address: "93.184.216.34", family: 4 }];
      if (host === "evil-rebind.test") return [{ address: "127.0.0.1", family: 4 }];
      return [];
    },
    nodeModules: {
      http: makeMockTransport((_o, reply) => {
        hopCount++;
        reply(302, { location: "https://evil-rebind.test/secret" });
      }),
      https: makeMockTransport((_o, reply) => {
        hopCount++;
        reply(302, { location: "https://evil-rebind.test/secret" });
      }),
      zlib: null,
    },
  });
  await assert.rejects(
    fetcherRedirect("https://start.test/go", { accept: "text/html", timeoutMs: 2000, maxBytes: 4096 }),
    mod.UnsafeUrlError,
  );
  assert.equal(hopCount, 1);

  // Invalid empty/CRLF redirect Location and direct loopback redirect are rejected even without guards.
  const fetcherBadLoc = mod.createObsidianHttpFetcher(undefined, {
    proxyOverrides: { resolveElectronProxy: () => "DIRECT", env: {} },
    dnsLookup: async () => [{ address: "93.184.216.34", family: 4 }],
    nodeModules: {
      http: makeMockTransport((_o, reply) => reply(302, { location: "  \r\n " })),
      https: makeMockTransport((_o, reply) => reply(302, { location: "https://evil.test/\r\nbad" })),
      zlib: null,
    },
  });
  await assert.rejects(
    fetcherBadLoc("https://badloc.test/1", { accept: "text/html", timeoutMs: 2000, maxBytes: 4096 }),
    /重定向目标地址无效/,
  );

  // fetchViaRequestUrl rejects followRedirects:false and still enforces public checks when guards is omitted.
  const fetcherReqUrlNoGuards = mod.createObsidianHttpFetcher(undefined, {
    nodeModules: null,
    proxyOverrides: { resolveElectronProxy: () => "DIRECT", env: {} },
    requestUrlFn: async () => ({
      status: 200,
      url: "http://127.0.0.1/ssrf",
      headers: { "content-type": "text/html" },
      arrayBuffer: new TextEncoder().encode("<html></html>").buffer,
    }),
  });
  await assert.rejects(
    fetcherReqUrlNoGuards("https://93.184.216.34/start", {
      accept: "text/html",
      timeoutMs: 2000,
      maxBytes: 1024,
      followRedirects: false,
    }),
    /禁止重定向/,
  );
  await assert.rejects(
    fetcherReqUrlNoGuards("https://93.184.216.34/start", {
      accept: "text/html",
      timeoutMs: 2000,
      maxBytes: 1024,
    }),
    mod.UnsafeUrlError,
  );

  // fetchViaRequestUrl fails closed when requestUrl response omits a verifiable final url (prevents blind 302 SSRF)
  const fetcherReqUrlMissingUrl = mod.createObsidianHttpFetcher(undefined, {
    nodeModules: null,
    proxyOverrides: { resolveElectronProxy: () => "DIRECT", env: {} },
    requestUrlFn: async () => ({
      status: 200,
      headers: { "content-type": "text/html" },
      arrayBuffer: new TextEncoder().encode("<html></html>").buffer,
    }),
  });
  await assert.rejects(
    fetcherReqUrlMissingUrl("https://93.184.216.34/start", {
      accept: "text/html",
      timeoutMs: 2000,
      maxBytes: 1024,
    }),
    mod.UnsafeUrlError,
  );
});

test("Bilibili target parsing covers BV / av / mobile hosts and rejects non-video paths", () => {
  const t = (u) => mod.extractBilibiliTarget(new URL(u));
  assert.deepEqual(t("https://www.bilibili.com/video/BV1GJ411x7h7/"), { kind: "bvid", id: "BV1GJ411x7h7" });
  assert.deepEqual(t("https://bilibili.com/video/bv1GJ411x7h7?spm_id_from=333"), { kind: "bvid", id: "BV1GJ411x7h7" });
  assert.deepEqual(t("https://m.bilibili.com/video/av170001?p=3"), { kind: "aid", id: "170001", page: 3 });
  assert.equal(t("https://www.bilibili.com/video/BV1GJ411x7/"), null);
  assert.equal(t("https://space.bilibili.com/video/BV1GJ411x7h7/"), null);
  assert.equal(t("https://www.bilibili.com/bangumi/play/ep1"), null);
  assert.equal(t("https://evil.example.com/video/BV1GJ411x7h7/"), null);
  assert.equal(
    mod.normalizeBilibiliCover("http://i0.hdslb.com/bfs/archive/abc.jpg"),
    "https://i0.hdslb.com/bfs/archive/abc.jpg",
  );
  assert.equal(mod.normalizeBilibiliCover("http://127.0.0.1/x.jpg"), null);
  assert.equal(
    mod.sharedLink("【分享】https://www.bilibili.com/video/BV1GJ411x7h7/ 点击观看"),
    "https://www.bilibili.com/video/BV1GJ411x7h7/",
  );
});

test("Bilibili resolver uses the public view API (BV / av / b23.tv), Referer-guarded cover download, and degrades on errors", async () => {
  const vaultRoot = join(tempDir, "vault-bilibili");
  const store = new mod.VaultStore(createDiskVaultPort(vaultRoot));
  const API = "https://api.bilibili.com/x/web-interface/view";
  const calls = [];
  const json = (body, status = 200) => ({
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
    bytes: new TextEncoder().encode(JSON.stringify(body)),
  });
  const view = (over) => ({
    code: 0,
    message: "0",
    data: {
      bvid: "BV1GJ411x7h7",
      aid: 80433022,
      title: "【官方 MV】Never Gonna Give You Up",
      desc: "第一行简介\n第二行",
      pic: "http://i0.hdslb.com/bfs/archive/cover-main.jpg",
      owner: { name: "索尼音乐中国" },
      ...over,
    },
  });
  const apiResponses = new Map([
    [`${API}?bvid=BV1GJ411x7h7`, () => json(view())],
    [`${API}?aid=170001`, () => json(view({ bvid: "BV17x411w7KC", aid: 170001, title: "av 号视频", desc: "-", pic: "//i1.hdslb.com/bfs/archive/cover-av.png" }))],
    [`${API}?bvid=BV1xx411c7mD`, () => json({ code: -412, message: "请求被拦截" }, 412)],
    [`${API}?bvid=BV1Ab4y1C7dE`, () => json({ code: -404, message: "啥都木有" })],
    [`${API}?bvid=BV1zz4y1Z7zz`, () => json(view({ bvid: "BV1yy4y1Y7yy" }))],
    [`${API}?bvid=BV1Qq4y1Q7qq`, () => json(view({ bvid: "BV1Qq4y1Q7qq", pic: "https://i2.hdslb.com/bfs/archive/forbidden.jpg" }))],
    [`${API}?bvid=BV1Rr4y1R7rr`, () => json(view({ bvid: "BV1Rr4y1R7rr" }))],
  ]);
  let noManualRedirects = false;

  const service = new mod.LinkPreviewService({
    store,
    hostCheck: async () => {},
    platforms: mod.createBuiltinPlatformResolvers(),
    fetcher: async (url, opts) => {
      calls.push({ url, referer: opts.referer, cookie: opts.cookie, followRedirects: opts.followRedirects });
      assert.ok(!url.startsWith("https://www.bilibili.com/video/"), `video page must not be fetched: ${url}`);
      if (url.startsWith("https://b23.tv/")) {
        if (opts.followRedirects === false && noManualRedirects) throw Error("当前运行环境不支持禁止重定向请求");
        const dest = {
          "https://b23.tv/AbCdEf1": "https://www.bilibili.com/video/BV1GJ411x7h7/?share_source=copy_web&p=2",
          "https://b23.tv/Live123": "https://live.bilibili.com/123456",
          "https://b23.tv/Evil999": "http://127.0.0.1:8080/admin",
          "https://b23.tv/Fallbk1": "https://www.bilibili.com/video/BV1Rr4y1R7rr/",
        }[url];
        if (opts.followRedirects === false) {
          return { status: 302, headers: { location: dest }, bytes: new Uint8Array(), url };
        }
        // followed mode: the (mocked) fetcher returns the guarded page's final URL with 412
        return { status: 412, headers: { "content-type": "text/html" }, bytes: new Uint8Array(), url: dest };
      }
      const api = apiResponses.get(url);
      if (api) {
        assert.equal(opts.referer, "https://www.bilibili.com/");
        assert.equal(opts.cookie, undefined);
        return { ...api(), url };
      }
      if (/^https:\/\/i\d\.hdslb\.com\//.test(url)) {
        assert.equal(opts.referer, "https://www.bilibili.com/", "cover download carries clean Referer");
        if (url.endsWith("forbidden.jpg")) return { status: 403, headers: {}, bytes: new Uint8Array(), url };
        return { status: 200, headers: { "content-type": "image/png" }, bytes: makePng(url.length), url };
      }
      throw Error(`unexpected request ${url}`);
    },
  });

  const shared = mod.sharedLink("【分享】https://www.bilibili.com/video/BV1GJ411x7h7/ 点击观看");
  const bv = await service.preview(shared);
  assert.equal(bv.status, "ready");
  assert.equal(bv.quality, "complete");
  assert.equal(bv.title, "【官方 MV】Never Gonna Give You Up");
  assert.equal(bv.description, "第一行简介\n第二行");
  assert.equal(bv.author, "索尼音乐中国");
  assert.equal(bv.siteName, "哔哩哔哩");
  assert.equal(bv.resolvedUrl, "https://www.bilibili.com/video/BV1GJ411x7h7/");
  assert.equal(bv.targetId, "bilibili:BV1GJ411x7h7");
  assert.equal(bv.previewSource, "obsidian-platform:bilibili");
  assert.equal(bv.imageIds.length, 1);
  assert.equal(bv.coverId, bv.imageIds[0]);
  assert.ok(calls.some((c) => c.url === "https://i0.hdslb.com/bfs/archive/cover-main.jpg"), "http:// cover normalised to https://");

  const av = await service.preview("https://m.bilibili.com/video/av170001?p=2");
  assert.equal(av.status, "ready");
  assert.equal(av.title, "av 号视频");
  assert.equal(av.description, "", "placeholder '-' description dropped");
  assert.equal(av.resolvedUrl, "https://www.bilibili.com/video/BV17x411w7KC/?p=2");
  assert.equal(av.targetId, "bilibili:BV17x411w7KC");
  assert.equal(av.imageIds.length, 1);

  const shortLink = await service.preview("https://b23.tv/AbCdEf1");
  assert.equal(shortLink.status, "ready");
  assert.equal(shortLink.resolvedUrl, "https://www.bilibili.com/video/BV1GJ411x7h7/?p=2");
  assert.ok(calls.some((c) => c.url === "https://b23.tv/AbCdEf1" && c.followRedirects === false));

  noManualRedirects = true;
  const followed = await service.preview("https://b23.tv/Fallbk1");
  assert.equal(followed.status, "ready", "falls back to fetcher-followed redirects when manual hops are unsupported");
  assert.equal(followed.targetId, "bilibili:BV1Rr4y1R7rr");
  noManualRedirects = false;

  const live = await service.preview("https://b23.tv/Live123");
  assert.equal(live.status, "unavailable");
  assert.equal(live.quality, "blocked");
  assert.match(live.reason, /未指向公开视频/);

  const before = calls.length;
  const evil = await service.preview("https://b23.tv/Evil999");
  assert.equal(evil.status, "unavailable");
  assert.ok(calls.slice(before).every((c) => !c.url.includes("127.0.0.1")), "private redirect target never fetched");

  const limited = await service.preview("https://www.bilibili.com/video/BV1xx411c7mD");
  assert.equal(limited.status, "unavailable");
  assert.equal(limited.quality, "blocked");
  assert.equal(limited.siteName, "哔哩哔哩");
  assert.equal(limited.targetId, "bilibili:BV1xx411c7mD");
  assert.match(limited.reason, /限流/);
  assert.doesNotMatch(limited.reason, /网页解析失败/);

  const missing = await service.preview("https://www.bilibili.com/video/BV1Ab4y1C7dE");
  assert.equal(missing.status, "unavailable");
  assert.match(missing.reason, /不存在/);

  const mismatch = await service.preview("https://www.bilibili.com/video/BV1zz4y1Z7zz");
  assert.equal(mismatch.status, "unavailable");
  assert.equal(mismatch.previewSource, "obsidian-platform:bilibili-mismatch");

  const coverFail = await service.preview("https://www.bilibili.com/video/BV1Qq4y1Q7qq/");
  assert.equal(coverFail.status, "ready");
  assert.equal(coverFail.quality, "partial");
  assert.equal(coverFail.imageSaveFailures, 1);
  assert.equal(coverFail.imageIds, undefined);
});

test("Wikipedia resolver fills missing og:description / og:image from the REST summary API only when needed", async () => {
  const vaultRoot = join(tempDir, "vault-wikipedia");
  const store = new mod.VaultStore(createDiskVaultPort(vaultRoot));
  assert.deepEqual(mod.extractWikipediaTitle(new URL("https://en.wikipedia.org/wiki/Foo_(bar)")), { lang: "en", title: "Foo_(bar)" });
  assert.deepEqual(mod.extractWikipediaTitle(new URL("https://zh.m.wikipedia.org/wiki/%E9%B2%81%E8%BF%85")), { lang: "zh", title: "鲁迅" });
  assert.equal(mod.extractWikipediaTitle(new URL("https://de.wikipedia.org/wiki/Foo")), null);
  assert.equal(mod.extractWikipediaTitle(new URL("https://en.wikipedia.org/w/index.php?title=Foo")), null);
  const calls = [];
  const html = (head) => ({
    status: 200,
    headers: { "content-type": "text/html; charset=utf-8" },
    bytes: new TextEncoder().encode(`<html><head>${head}</head><body></body></html>`),
  });
  const service = new mod.LinkPreviewService({
    store,
    hostCheck: async () => {},
    platforms: mod.createBuiltinPlatformResolvers(),
    fetcher: async (url, opts) => {
      calls.push(url);
      if (url === "https://en.wikipedia.org/wiki/Foo_(bar)") {
        return { ...html('<meta property="og:title" content="Foo (bar) - Wikipedia"><meta property="og:site_name" content="Wikipedia">'), url };
      }
      if (url === "https://en.wikipedia.org/api/rest_v1/page/summary/Foo_(bar)") {
        assert.equal(opts.accept, "application/json");
        return {
          status: 200,
          headers: { "content-type": "application/json" },
          bytes: new TextEncoder().encode(JSON.stringify({
            title: "Foo (bar)",
            extract: "Foo is a placeholder.",
            thumbnail: { source: "https://upload.wikimedia.org/thumb/foo.png" },
            originalimage: { source: "http://127.0.0.1/evil.png" },
          })),
          url,
        };
      }
      if (url === "https://zh.wikipedia.org/wiki/%E5%AE%8C%E6%95%B4") {
        return { ...html('<meta property="og:title" content="完整"><meta property="og:description" content="已有摘要"><meta property="og:image" content="https://upload.wikimedia.org/full.png">'), url };
      }
      if (url === "https://zh.wikipedia.org/wiki/%E5%A4%B1%E8%B4%A5") {
        return { status: 503, headers: {}, bytes: new Uint8Array(), url };
      }
      if (url.startsWith("https://zh.wikipedia.org/api/rest_v1/page/summary/")) {
        return { status: 404, headers: {}, bytes: new Uint8Array(), url };
      }
      if (url.startsWith("https://upload.wikimedia.org/")) {
        return { status: 200, headers: { "content-type": "image/png" }, bytes: makePng(url.length), url };
      }
      throw Error(`unexpected request ${url}`);
    },
  });

  const filled = await service.preview("https://en.wikipedia.org/wiki/Foo_(bar)");
  assert.equal(filled.status, "ready");
  assert.equal(filled.title, "Foo (bar) - Wikipedia");
  assert.equal(filled.description, "Foo is a placeholder.");
  assert.equal(filled.imageIds.length, 1);
  assert.equal(filled.previewSource, "obsidian-platform:wikipedia-summary");
  assert.ok(!calls.includes("http://127.0.0.1/evil.png"));

  const complete = await service.preview("https://zh.wikipedia.org/wiki/%E5%AE%8C%E6%95%B4");
  assert.equal(complete.description, "已有摘要");
  assert.equal(complete.previewSource, "obsidian-platform:wikipedia");
  assert.ok(!calls.some((u) => u.includes("summary/%E5%AE%8C%E6%95%B4")), "summary API skipped when HTML is complete");

  const failed = await service.preview("https://zh.wikipedia.org/wiki/%E5%A4%B1%E8%B4%A5");
  assert.equal(failed.status, "unavailable");
  assert.match(failed.reason, /HTTP 503/);
});

// ---------------------------------------------------------------------------
// Round 3: oversized HTML prefix truncation, rednote.com, transient retry,
// Douyin network-error identity, Bilibili 412 proxy-split hint.
// ---------------------------------------------------------------------------

function makeStreamingTransport(responder, log = {}) {
  return {
    request(options, cb) {
      return makeStreamingRequest(options, cb, responder, log);
    },
  };
}

function makeStreamingRequest(options, cb, responder, log) {
  const { EventEmitter } = log.__events;
  const { Readable } = log.__stream;
  const req = new EventEmitter();
  let res = null;
  req.destroy = () => {
    log.reqDestroyed = (log.reqDestroyed ?? 0) + 1;
    try { res?.destroy(); } catch {}
  };
  req.end = () => {
    queueMicrotask(() => {
      const spec = responder(options);
      if (spec.error) {
        req.emit("error", spec.error);
        return;
      }
      const body = spec.body;
      const chunkSize = spec.chunkSize ?? 16 * 1024;
      let offset = 0;
      log.bytesPushed = 0;
      res = new Readable({
        read() {
          if (offset >= body.byteLength) return this.push(null);
          const piece = body.subarray(offset, offset + chunkSize);
          offset += piece.byteLength;
          log.bytesPushed += piece.byteLength;
          this.push(piece);
        },
      });
      res.statusCode = spec.status ?? 200;
      res.headers = spec.headers;
      res.on("close", () => { log.resClosed = true; });
      cb?.(res);
    });
  };
  return req;
}

async function makeOversizedFetcherHarness(responder) {
  const { EventEmitter } = await import("node:events");
  const stream = await import("node:stream");
  const zlib = await import("node:zlib");
  const log = { __events: { EventEmitter }, __stream: stream };
  const transport = makeStreamingTransport(responder, log);
  const fetcher = mod.createObsidianHttpFetcher(undefined, {
    proxyOverrides: { resolveElectronProxy: () => "DIRECT", env: {} },
    dnsLookup: async () => [{ address: "93.184.216.34", family: 4 }],
    nodeModules: { http: transport, https: transport, zlib },
  });
  return { fetcher, log, zlib };
}

function bigHtml(totalBytes, head = "") {
  const prefix = `<!doctype html><html><head><meta charset="utf-8">${head}</head><body>`;
  const filler = "<p>正文段落 lorem ipsum dolor sit amet</p>\n";
  const enc = new TextEncoder();
  const fillerBytes = enc.encode(filler);
  const out = new Uint8Array(totalBytes);
  const pre = enc.encode(prefix);
  out.set(pre, 0);
  let off = pre.byteLength;
  while (off + fillerBytes.byteLength <= totalBytes) {
    out.set(fillerBytes, off);
    off += fillerBytes.byteLength;
  }
  out.fill(0x20, off);
  return out;
}

test("oversized inline HTML is truncated to a maxBytes prefix (plain + gzip) while images/JSON/attachments stay strictly rejected", async () => {
  const maxBytes = 64 * 1024;
  const html = bigHtml(1024 * 1024, `<title>Big</title>`);
  let gz = null;
  const routes = {};
  const { fetcher, log, zlib } = await makeOversizedFetcherHarness((options) => routes[options.path](options));
  // High-entropy body so the compressed stream is large enough to observe an early stop.
  const { randomBytes } = await import("node:crypto");
  const noisy = new TextEncoder().encode(`<html><head><title>Noisy</title></head><body>${randomBytes(768 * 1024).toString("base64")}</body></html>`);
  gz = zlib.gzipSync(noisy);
  routes["/plain"] = () => ({ headers: { "content-type": "text/html; charset=utf-8", "content-length": String(html.byteLength) }, body: html });
  routes["/xhtml"] = () => ({ headers: { "content-type": "application/xhtml+xml" }, body: html });
  routes["/gzip"] = () => ({ headers: { "content-type": "text/html", "content-encoding": "gzip", "content-length": String(gz.byteLength) }, body: gz, chunkSize: 1024 });
  routes["/image"] = () => ({ headers: { "content-type": "image/png" }, body: html });
  routes["/image-declared"] = () => ({ headers: { "content-type": "image/jpeg", "content-length": String(html.byteLength) }, body: html });
  routes["/json"] = () => ({ headers: { "content-type": "application/json" }, body: html });
  routes["/attachment"] = () => ({ headers: { "content-type": "text/html", "content-disposition": "attachment; filename=a.html" }, body: html });
  routes["/gzip-json"] = () => ({ headers: { "content-type": "application/json", "content-encoding": "gzip" }, body: gz, chunkSize: 1024 });
  routes["/small"] = () => ({ headers: { "content-type": "text/html" }, body: html.subarray(0, 1000) });

  const opts = { accept: "text/html", timeoutMs: 5000, maxBytes, truncateHtmlOnMaxBytes: true };

  log.reqDestroyed = 0;
  const plain = await fetcher("https://mp.weixin.qq.com/plain", opts);
  assert.equal(plain.status, 200);
  assert.equal(plain.truncated, true);
  assert.equal(plain.bytes.byteLength, maxBytes);
  assert.deepEqual(Buffer.from(plain.bytes), Buffer.from(html.subarray(0, maxBytes)));
  assert.ok(log.reqDestroyed >= 1, "transport torn down after truncation");
  assert.ok(log.bytesPushed < html.byteLength, `stream stopped early (${log.bytesPushed} pushed)`);

  const xhtml = await fetcher("https://example.com/xhtml", opts);
  assert.equal(xhtml.truncated, true);
  assert.equal(xhtml.bytes.byteLength, maxBytes);

  const gzRes = await fetcher("https://mp.weixin.qq.com/gzip", opts);
  assert.equal(gzRes.truncated, true);
  assert.equal(gzRes.bytes.byteLength, maxBytes);
  assert.deepEqual(Buffer.from(gzRes.bytes), Buffer.from(noisy.subarray(0, maxBytes)));
  assert.ok(log.bytesPushed < gz.byteLength / 2, `compressed stream stopped early (${log.bytesPushed}/${gz.byteLength})`);

  const small = await fetcher("https://example.com/small", opts);
  assert.equal(small.truncated, undefined, "under-limit HTML is not marked truncated");
  assert.equal(small.bytes.byteLength, 1000);

  for (const path of ["/image", "/image-declared", "/json", "/attachment", "/gzip-json"]) {
    await assert.rejects(fetcher(`https://example.com${path}`, opts), /响应体积超出上限/, `${path} must stay strict`);
  }
  // Without the opt-in flag HTML is rejected strictly as before.
  await assert.rejects(fetcher("https://example.com/plain", { ...opts, truncateHtmlOnMaxBytes: undefined }), /响应体积超出上限/);
  await assert.rejects(fetcher("https://example.com/gzip", { ...opts, truncateHtmlOnMaxBytes: false }), /响应体积超出上限/);

  // requestUrl fallback path applies the same content-type policy.
  const makeReqUrlFetcher = (headers) =>
    mod.createObsidianHttpFetcher(
      { assertPublicUrl: mod.assertPublicUrl, assertPublicHost: async () => {} },
      {
        nodeModules: null,
        proxyOverrides: { resolveElectronProxy: () => null, env: {} },
        requestUrlFn: async ({ url }) => ({
          status: 200,
          headers,
          arrayBuffer: html.buffer.slice(html.byteOffset, html.byteOffset + html.byteLength),
          url,
        }),
      },
    );
  const ru = await makeReqUrlFetcher({ "Content-Type": "text/html; charset=utf-8" })("https://example.com/ru", opts);
  assert.equal(ru.truncated, true);
  assert.equal(ru.bytes.byteLength, maxBytes);
  assert.equal(ru.bytes.buffer.byteLength, maxBytes, "truncated prefix does not retain the oversized buffer");
  await assert.rejects(makeReqUrlFetcher({ "content-type": "text/html" })("https://example.com/ru", { ...opts, truncateHtmlOnMaxBytes: false }), /响应体积超出上限/);
  await assert.rejects(makeReqUrlFetcher({ "content-type": "image/png" })("https://example.com/ru", opts), /响应体积超出上限/);
  await assert.rejects(makeReqUrlFetcher({ "content-type": "application/json" })("https://example.com/ru", opts), /响应体积超出上限/);
  await assert.rejects(
    makeReqUrlFetcher({ "content-type": "text/html", "content-disposition": "Attachment; filename=x.html" })("https://example.com/ru", opts),
    /响应体积超出上限/,
  );

  assert.equal(mod.allowHtmlTruncation({ truncateHtmlOnMaxBytes: true }, { "content-type": " TEXT/HTML ; charset=gbk" }), true);
  assert.equal(mod.allowHtmlTruncation({ truncateHtmlOnMaxBytes: true }, {}), false);
  assert.equal(mod.allowHtmlTruncation({}, { "content-type": "text/html" }), false);
});

test("LinkPreviewService extracts og metadata from a 3.98 MB WeChat-style article via HTML truncation (main page only)", async () => {
  const vaultRoot = join(tempDir, "vault-truncate");
  const store = new mod.VaultStore(createDiskVaultPort(vaultRoot));
  const head =
    `<title>公众号长文</title>` +
    `<meta property="og:title" content="公众号长文标题">` +
    `<meta property="og:description" content="一篇超过 2MB 的长文章摘要">` +
    `<meta property="og:image" content="https://mmbiz.qpic.cn/cover.png">`;
  const html = bigHtml(Math.round(3.98 * 1024 * 1024), head);
  const png = makePng(7);
  const seenOpts = [];
  for (const gzip of [false, true]) {
    const { fetcher: inner, zlib } = await makeOversizedFetcherHarness((options) => {
      if (options.path.startsWith("/s/")) {
        const body = gzip ? zlib.gzipSync(html) : html;
        return {
          headers: {
            "content-type": "text/html; charset=utf-8",
            "content-length": String(body.byteLength),
            ...(gzip ? { "content-encoding": "gzip" } : {}),
          },
          body,
          chunkSize: gzip ? 4096 : 64 * 1024,
        };
      }
      if (options.path === "/cover.png") return { headers: { "content-type": "image/png" }, body: png };
      return { error: Error(`unexpected ${options.path}`) };
    });
    const service = new mod.LinkPreviewService({
      store,
      hostCheck: async () => {},
      platforms: mod.createBuiltinPlatformResolvers(),
      fetcher: async (url, opts) => {
        seenOpts.push({ url, truncate: opts.truncateHtmlOnMaxBytes });
        return inner(url, opts);
      },
    });
    const meta = await service.preview(`https://mp.weixin.qq.com/s/${gzip ? "gz" : "plain"}Article`);
    assert.equal(meta.status, "ready", meta.reason);
    assert.equal(meta.title, "公众号长文标题");
    assert.equal(meta.description, "一篇超过 2MB 的长文章摘要");
    assert.equal(meta.imageIds.length, 1);
    assert.doesNotMatch(meta.reason ?? "", /响应体积超出上限/);
  }
  const pageCalls = seenOpts.filter((c) => c.url.includes("/s/"));
  const imageCalls = seenOpts.filter((c) => c.url.endsWith("/cover.png"));
  assert.equal(pageCalls.length, 2);
  assert.ok(pageCalls.every((c) => c.truncate === true), "main HTML fetch opts into truncation");
  assert.ok(imageCalls.length >= 1 && imageCalls.every((c) => c.truncate !== true), "image downloads never truncate");
});

test("Xiaohongshu accepts rednote.com international redirects with a rednote Referer and keeps the xiaohongshu canonical URL", async () => {
  const vaultRoot = join(tempDir, "vault-rednote");
  const store = new mod.VaultStore(createDiskVaultPort(vaultRoot));
  const noteId = "6a1b2c3d4e5f60718293a4b5";
  const state = {
    noteData: {
      data: {
        noteData: {
          noteId,
          title: "rednote 国际站笔记",
          desc: "简介第一行",
          user: { nickName: "海外作者" },
          imageList: [{ urlDefault: "https://sns-webpic.rednote.com/cover.png" }],
        },
      },
    },
  };
  const html = `<html><head><title>rednote</title></head><body><script>window.__INITIAL_STATE__=${JSON.stringify(state)}</script></body></html>`;
  const imageReferers = [];
  const service = new mod.LinkPreviewService({
    store,
    hostCheck: async () => {},
    platforms: mod.createBuiltinPlatformResolvers(),
    fetcher: async (url, opts) => {
      if (url === "http://xhslink.com/a/rednote1" || url === `https://www.xiaohongshu.com/explore/${noteId}`) {
        assert.notEqual(opts.truncateHtmlOnMaxBytes, true, "platform HTML fetch does not opt into truncation");
        return {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
          bytes: new TextEncoder().encode(html),
          url: `https://www.rednote.com/discovery/item/${noteId}?xsec_token=abc&source=web`,
        };
      }
      if (url === "https://www.xiaohongshu.com/explore/5a1b2c3d4e5f60718293a4b5") {
        return { status: 200, headers: { "content-type": "text/html" }, bytes: new TextEncoder().encode("<html></html>"), url: "https://www.rednote.com/website-login/captcha?redirect=1" };
      }
      if (url === "https://www.rednote.com/explore/4a1b2c3d4e5f60718293a4b5") {
        return { status: 200, headers: { "content-type": "text/html" }, bytes: new TextEncoder().encode(`<html><head><meta property="og:title" content="rednote"></head></html>`), url };
      }
      if (url === "https://sns-webpic.rednote.com/cover.png") {
        imageReferers.push(opts.referer);
        assert.notEqual(opts.truncateHtmlOnMaxBytes, true);
        return { status: 200, headers: { "content-type": "image/png" }, bytes: makePng(11), url };
      }
      throw Error(`unexpected request ${url}`);
    },
  });

  for (const input of ["http://xhslink.com/a/rednote1", `https://www.xiaohongshu.com/explore/${noteId}`]) {
    const meta = await service.preview(input);
    assert.equal(meta.status, "ready", meta.reason);
    assert.equal(meta.title, "rednote 国际站笔记");
    assert.equal(meta.siteName, "小红书");
    assert.equal(meta.resolvedUrl, `https://www.xiaohongshu.com/explore/${noteId}`);
    assert.equal(meta.targetId, `xhs:${noteId}`);
    assert.equal(meta.imageIds.length, 1);
  }
  assert.ok(imageReferers.length >= 1);
  assert.ok(imageReferers.every((r) => r === "https://www.rednote.com/"), `rednote Referer used: ${imageReferers}`);

  const login = await service.preview("https://www.xiaohongshu.com/explore/5a1b2c3d4e5f60718293a4b5");
  assert.equal(login.status, "unavailable");
  assert.equal(login.siteName, "小红书");
  assert.match(login.reason, /登录|验证/);

  const shell = await service.preview("https://www.rednote.com/explore/4a1b2c3d4e5f60718293a4b5");
  assert.equal(shell.status, "unavailable");
  assert.equal(shell.previewSource, "obsidian-platform:xiaohongshu-shell", "generic 'rednote' OG title treated as empty shell");

  for (const host of ["www.rednote.com", "m.rednote.com", "rednote.com", "www.xiaohongshu.com"]) {
    assert.equal(mod.isXiaohongshuHost(new URL(`https://${host}/discovery/item/${noteId}`)), true, host);
  }
  assert.equal(mod.isXiaohongshuHost(new URL("https://rednote.com.evil.test/")), false);
  assert.equal(mod.isXiaohongshuHost(new URL("https://notrednote.com/")), false);
  assert.match(mod.detectHardBlock("", "https://www.rednote.com/website-login/error"), /小红书/);
});

test("transient TLS/socket disconnects retry once on the same proxy directive; non-transient errors never retry", async () => {
  const { EventEmitter } = await import("node:events");
  const TLS_MSG = "Client network socket disconnected before secure TLS connection was established";
  const tlsErr = () => Object.assign(Error(TLS_MSG), { code: "ECONNRESET" });
  const certErr = () => Object.assign(Error("unable to verify the first certificate"), { code: "UNABLE_TO_VERIFY_LEAF_SIGNATURE" });

  const makeHarness = (plan, electronProxy) => {
    const log = { connects: 0, directs: 0, tunneled: 0 };
    const reply = (cb) => {
      const res = new EventEmitter();
      res.statusCode = 200;
      res.headers = { "content-type": "text/html" };
      res.destroy = () => {};
      res.pipe = (d) => d;
      cb?.(res);
      queueMicrotask(() => {
        res.emit("data", Buffer.from("<html><title>Retried</title></html>"));
        res.emit("end");
      });
    };
    const http = {
      request(options) {
        const req = new EventEmitter();
        req.destroy = () => {};
        req.end = () => {
          queueMicrotask(() => {
            assert.equal(options.method, "CONNECT");
            const step = plan[log.connects++] ?? "ok";
            if (step !== "ok") return req.emit("error", step());
            const socket = new EventEmitter();
            socket.destroy = () => {};
            req.emit("connect", { statusCode: 200 }, socket, Buffer.alloc(0));
          });
        };
        return req;
      },
    };
    const https = {
      request(options, cb) {
        const req = new EventEmitter();
        req.destroy = () => {};
        req.end = () => {
          if (options.socket) log.tunneled++;
          else log.directs++;
          queueMicrotask(() => reply(cb));
        };
        return req;
      },
    };
    const fetcher = mod.createObsidianHttpFetcher(undefined, {
      proxyOverrides: { resolveElectronProxy: () => electronProxy, env: {} },
      dnsLookup: async () => [{ address: "93.184.216.34", family: 4 }],
      nodeModules: { http, https, zlib: null },
    });
    return { fetcher, log };
  };
  const opts = { accept: "text/html", timeoutMs: 5000, maxBytes: 4096 };

  // Proxy-only: first CONNECT drops mid-TLS, second attempt through the same proxy succeeds.
  const a = makeHarness([tlsErr, "ok"], "PROXY 127.0.0.1:7890");
  const started = Date.now();
  const okA = await a.fetcher("https://www.douyin.com/video/1", opts);
  assert.equal(okA.status, 200);
  assert.equal(a.log.connects, 2, "retried exactly once via proxy");
  assert.equal(a.log.tunneled, 1);
  assert.equal(a.log.directs, 0);
  assert.ok(Date.now() - started >= 140, "waits ~150ms before retry");

  // Proxy with DIRECT fallback: transient retry stays on the proxy and does not jump to direct.
  const b = makeHarness([tlsErr, "ok"], "PROXY 127.0.0.1:7890; DIRECT");
  assert.equal((await b.fetcher("https://www.douyin.com/video/2", opts)).status, 200);
  assert.equal(b.log.connects, 2);
  assert.equal(b.log.directs, 0, "same activeDirective reused for the transient retry");

  // Two transient failures on proxy-only: exactly one retry, then the error surfaces.
  const c = makeHarness([tlsErr, tlsErr, "ok"], "PROXY 127.0.0.1:7890");
  await assert.rejects(c.fetcher("https://www.douyin.com/video/3", opts), /socket disconnected before secure TLS/);
  assert.equal(c.log.connects, 2);

  // Certificate errors are not transient: no retry.
  const d = makeHarness([certErr, "ok"], "PROXY 127.0.0.1:7890");
  await assert.rejects(d.fetcher("https://www.douyin.com/video/4", opts), /unable to verify the first certificate/);
  assert.equal(d.log.connects, 1);

  // Too little budget left (<= 1200ms): no transient retry.
  const e = makeHarness([tlsErr, "ok"], "PROXY 127.0.0.1:7890");
  await assert.rejects(e.fetcher("https://www.douyin.com/video/5", { ...opts, timeoutMs: 1000 }), /socket disconnected/);
  assert.equal(e.log.connects, 1);

  // Abort during the backoff cancels the retry.
  const f = makeHarness([tlsErr, "ok"], "PROXY 127.0.0.1:7890");
  const ac = new AbortController();
  const pending = f.fetcher("https://www.douyin.com/video/6", { ...opts, signal: ac.signal });
  setTimeout(() => ac.abort(), 30);
  await assert.rejects(pending, /请求已取消/);
  assert.equal(f.log.connects, 1);

  // Classifier: only transient transport disconnects qualify.
  assert.equal(mod.isTransientTransportError(tlsErr()), true);
  assert.equal(mod.isTransientTransportError(Object.assign(Error("write"), { code: "EPIPE" })), true);
  assert.equal(mod.isTransientTransportError(Object.assign(Error("x"), { code: "ECONNABORTED" })), true);
  assert.equal(mod.isTransientTransportError(Error("socket hang up")), true);
  assert.equal(mod.isTransientTransportError(Error("连接意外中断")), true);
  assert.equal(mod.isTransientTransportError(new mod.UnsafeUrlError("socket hang up")), false);
  assert.equal(mod.isTransientTransportError(Object.assign(new mod.UnsafeUrlError("blocked"), { code: "ECONNRESET" })), false);
  assert.equal(mod.isTransientTransportError(Object.assign(Error("请求已取消"), { code: "ECONNRESET" })), false);
  assert.equal(mod.isTransientTransportError(Error("请求超时")), false);
  assert.equal(mod.isTransientTransportError(Error("响应体积超出上限")), false);
  assert.equal(mod.isTransientTransportError(certErr()), false);
  assert.equal(mod.isTransientTransportError("ECONNRESET"), false);
});

test("Douyin network failures keep siteName 抖音 with the underlying error; Bilibili 412 suggests proxy split", async () => {
  const vaultRoot = join(tempDir, "vault-round3-net");
  const store = new mod.VaultStore(createDiskVaultPort(vaultRoot));
  const TLS_MSG = "Client network socket disconnected before secure TLS connection was established";
  const vid = "7553412704651283747";
  const API = "https://api.bilibili.com/x/web-interface/view";
  const service = new mod.LinkPreviewService({
    store,
    hostCheck: async () => {},
    platforms: mod.createBuiltinPlatformResolvers(),
    fetcher: async (url) => {
      if (url === "https://v.douyin.com/NetFail1/") throw Object.assign(Error(TLS_MSG), { code: "ECONNRESET" });
      if (url === "https://v.douyin.com/Unsafe01/") throw new mod.UnsafeUrlError("跳转目标为内网地址");
      if (url === `https://www.iesdouyin.com/share/video/${vid}/`) throw Error("socket hang up");
      const json = (body, status) => ({ status, headers: { "content-type": "application/json" }, bytes: new TextEncoder().encode(JSON.stringify(body)), url });
      if (url === `${API}?bvid=BV1Pp4y1P7pp`) return json({ code: -412, message: "请求被拦截" }, 412);
      if (url === `${API}?bvid=BV1Tt4y1T7tt`) return json({ code: -509, message: "请求过于频繁" }, 429);
      throw Error(`unexpected request ${url}`);
    },
  });

  const shortFail = await service.preview("https://v.douyin.com/NetFail1/");
  assert.equal(shortFail.status, "unavailable");
  assert.equal(shortFail.siteName, "抖音");
  assert.match(shortFail.reason, /抖音短链网络请求失败（Client network socket disconnected before secure TLS connection was established）/);
  assert.match(shortFail.reason, /可稍后刷新预览/);

  const shareFail = await service.preview(`https://www.douyin.com/video/${vid}`);
  assert.equal(shareFail.status, "unavailable");
  assert.equal(shareFail.siteName, "抖音");
  assert.equal(shareFail.targetId, `douyin:${vid}`);
  assert.equal(shareFail.resolvedUrl, `https://www.douyin.com/video/${vid}`);
  assert.match(shareFail.reason, /抖音分享页网络请求失败（socket hang up）/);

  const unsafe = await service.preview("https://v.douyin.com/Unsafe01/");
  assert.equal(unsafe.status, "unavailable");
  assert.doesNotMatch(unsafe.reason ?? "", /网络请求失败/, "UnsafeUrlError is propagated, not masked as a network error");

  const b412 = await service.preview("https://www.bilibili.com/video/BV1Pp4y1P7pp");
  assert.equal(b412.status, "unavailable");
  assert.equal(b412.siteName, "哔哩哔哩");
  assert.equal(
    b412.reason,
    "B站接口限流 (HTTP 412)，未绕过风控（若开启了全局代理，请将 B 站切回直连分流后刷新）；原链接已保留，可稍后刷新预览",
  );

  const b429 = await service.preview("https://www.bilibili.com/video/BV1Tt4y1T7tt");
  assert.match(b429.reason, /B站接口限流 \(HTTP 429\)/);
  assert.doesNotMatch(b429.reason, /直连分流/);
});

// ---------------------------------------------------------------------------
// v1.0.2 Plan A link card speed
// ---------------------------------------------------------------------------

const planAEnc = new TextEncoder();
const hex64 = (n) => n.toString(16).padStart(64, "a");

function planAStore() {
  const saved = [];
  return {
    saved,
    async putPreviewImage(_bytes, name) {
      saved.push(name);
      return { id: hex64(saved.length) };
    },
  };
}

/** Fake fetcher: oEmbed JSON, PNG thumbnails, and a page that settles after `pageDelayMs` unless aborted. */
function planAFetcher({ pageUrlPrefix, pageHtml, pageDelayMs, oembed, pageError }) {
  const log = { pageOpts: null, pageAborted: false, imageCalls: 0, oembedCalls: 0 };
  const fetcher = async (url, opts) => {
    if (/\/oembed|publish\.twitter\.com/.test(url)) {
      log.oembedCalls++;
      if (oembed === null) return { status: 404, headers: {}, bytes: new Uint8Array(0), url };
      return { status: 200, headers: { "content-type": "application/json" }, bytes: planAEnc.encode(JSON.stringify(oembed)), url };
    }
    if (url.startsWith("https://img.test/")) {
      log.imageCalls++;
      return { status: 200, headers: { "content-type": "image/png" }, bytes: makePng(log.imageCalls), url };
    }
    if (url.startsWith(pageUrlPrefix)) {
      log.pageOpts = opts;
      if (pageError) throw pageError;
      return await new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => resolve({ status: 200, headers: { "content-type": "text/html; charset=utf-8" }, bytes: planAEnc.encode(pageHtml), url }),
          pageDelayMs,
        );
        opts.signal?.addEventListener("abort", () => {
          clearTimeout(timer);
          log.pageAborted = true;
          reject(Error("请求已取消"));
        }, { once: true });
      });
    }
    throw Error(`unexpected request ${url}`);
  };
  return { fetcher, log };
}

async function withUnhandledRejectionGuard(fn) {
  const seen = [];
  const onUnhandled = (reason) => seen.push(reason);
  process.on("unhandledRejection", onUnhandled);
  try {
    await fn();
    await new Promise((r) => setTimeout(r, 30));
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
  assert.deepEqual(seen, [], "no unhandled rejections from aborted page fetches");
}

test("Plan A oEmbed fast path: usable oEmbed cuts a slow page after the grace window; fast <head> still enriches; incomplete oEmbed waits for the page", async () => {
  await withUnhandledRejectionGuard(async () => {
    const yt = "https://www.youtube.com/watch?v=planA";
    const ytOembed = { title: "YT oEmbed title", author_name: "Chan", provider_name: "YouTube", thumbnail_url: "https://img.test/yt.png" };
    const pageHtml = `<html><head><meta property="og:title" content="Page title"><meta property="og:description" content="Page head description"><meta property="og:image" content="https://img.test/page.png"></head><body></body></html>`;

    // 1) Slow page (5s) is aborted ~150ms after a usable oEmbed; never waits for the body.
    {
      const { fetcher, log } = planAFetcher({ pageUrlPrefix: yt, pageHtml, pageDelayMs: 5000, oembed: ytOembed });
      const service = new mod.LinkPreviewService({ fetcher, store: planAStore(), hostCheck: async () => {} });
      const started = Date.now();
      const meta = await service.preview(yt);
      const elapsed = Date.now() - started;
      assert.ok(elapsed < 1500, `fast path finished in ${elapsed}ms`);
      assert.ok(elapsed >= mod.OEMBED_PAGE_GRACE_MS - 20, `page got its grace window (${elapsed}ms)`);
      assert.equal(log.pageAborted, true, "slow page aborted after the grace window");
      assert.equal(log.pageOpts.stopAfterHead, true, "generic page fetch opts into stopAfterHead");
      assert.equal(log.pageOpts.truncateHtmlOnMaxBytes, true);
      assert.equal(meta.status, "ready");
      assert.equal(meta.title, "YT oEmbed title");
      assert.equal(meta.author, "Chan");
      assert.equal(meta.quality, "complete");
      assert.equal(meta.imageIds.length, 1);
      assert.equal(log.imageCalls, 1, "only the oEmbed thumbnail is saved");
    }

    // 2) A page whose <head> arrives inside the grace window still contributes the description.
    {
      const { fetcher, log } = planAFetcher({ pageUrlPrefix: yt, pageHtml, pageDelayMs: 20, oembed: ytOembed });
      const service = new mod.LinkPreviewService({ fetcher, store: planAStore(), hostCheck: async () => {} });
      const meta = await service.preview(yt);
      assert.equal(log.pageAborted, false);
      assert.equal(meta.title, "YT oEmbed title", "oEmbed stays primary for providers");
      assert.equal(meta.description, "Page head description");
    }

    // 3) Incomplete oEmbed (YouTube without thumbnail) falls back to awaiting the full page.
    {
      const { thumbnail_url: _drop, ...noThumb } = ytOembed;
      const { fetcher, log } = planAFetcher({ pageUrlPrefix: yt, pageHtml, pageDelayMs: 300, oembed: noThumb });
      const service = new mod.LinkPreviewService({ fetcher, store: planAStore(), hostCheck: async () => {} });
      const started = Date.now();
      const meta = await service.preview(yt);
      assert.ok(Date.now() - started >= 280, "waited for the full page");
      assert.equal(log.pageAborted, false);
      assert.equal(meta.description, "Page head description");
      assert.equal(meta.imageIds.length, 1, "page og:image used when oEmbed has no thumbnail");
    }

    // 4) oEmbed failure (404) falls back to the full page result.
    {
      const { fetcher, log } = planAFetcher({ pageUrlPrefix: yt, pageHtml, pageDelayMs: 200, oembed: null });
      const service = new mod.LinkPreviewService({ fetcher, store: planAStore(), hostCheck: async () => {} });
      const meta = await service.preview(yt);
      assert.equal(log.pageAborted, false);
      assert.equal(meta.title, "Page title");
    }

    // 5) UnsafeUrlError from the page before the abort still propagates (no oEmbed card).
    {
      const { fetcher, log } = planAFetcher({ pageUrlPrefix: yt, pageHtml, pageDelayMs: 0, oembed: ytOembed, pageError: new mod.UnsafeUrlError("planA unsafe redirect") });
      const service = new mod.LinkPreviewService({ fetcher, store: planAStore(), hostCheck: async () => {} });
      const meta = await service.preview(yt);
      assert.equal(meta.quality, "blocked");
      assert.match(meta.reason, /planA unsafe redirect/);
      assert.equal(log.imageCalls, 0, "no thumbnail saved for an unsafe page");
    }

    // 6) X oEmbed with quote text is usable without a thumbnail.
    {
      const x = "https://x.com/someone/status/123";
      const { fetcher, log } = planAFetcher({
        pageUrlPrefix: x,
        pageHtml,
        pageDelayMs: 5000,
        oembed: { html: "<blockquote><p>hello from a tweet</p></blockquote>", author_name: "someone", provider_name: "X" },
      });
      const service = new mod.LinkPreviewService({ fetcher, store: planAStore(), hostCheck: async () => {} });
      const started = Date.now();
      const meta = await service.preview(x);
      assert.ok(Date.now() - started < 1500);
      assert.equal(log.pageAborted, true);
      assert.equal(meta.description, "hello from a tweet");
      assert.equal(meta.status, "ready");
    }
  });
});

test("Plan A fetchPageWithOembed forwards parent aborts to the linked page controller and isUsableOembed gates identity", async () => {
  const provider = { name: "YouTube", hosts: [], endpoint: "" };
  const parent = new AbortController();
  let pageSignal;
  const pending = mod.fetchPageWithOembed({
    provider,
    signal: parent.signal,
    fetchPage: (s) => {
      pageSignal = s;
      return new Promise((_, reject) => s.addEventListener("abort", () => reject(Error("请求已取消")), { once: true }));
    },
    fetchOembed: () => new Promise((resolve) => parent.signal.addEventListener("abort", () => resolve(null), { once: true })),
  });
  assert.notEqual(pageSignal, parent.signal, "page runs on its own linked controller");
  parent.abort();
  const out = await pending;
  assert.equal(pageSignal.aborted, true);
  assert.equal(out.oe, null);
  assert.equal(out.page.status, "rejected");
  assert.match(String(out.page.reason), /请求已取消/);

  // Without a provider the page uses the parent signal directly.
  let directSignal;
  const parent2 = new AbortController();
  const direct = await mod.fetchPageWithOembed({
    provider: undefined,
    signal: parent2.signal,
    fetchPage: async (s) => { directSignal = s; return "page"; },
    fetchOembed: async () => { throw Error("must not be called"); },
  });
  assert.equal(directSignal, parent2.signal);
  assert.deepEqual(direct, { page: { status: "fulfilled", value: "page" }, oe: null });

  const yt = { name: "YouTube" };
  const xp = { name: "X" };
  assert.equal(mod.isUsableOembed({ title: "t", thumbnail: { url: "https://i/x.png" } }, yt), true);
  assert.equal(mod.isUsableOembed({ title: "t" }, yt), false);
  assert.equal(mod.isUsableOembed({ thumbnail: { url: "https://i/x.png" } }, yt), false);
  assert.equal(mod.isUsableOembed({ text: "quote" }, xp), true);
  assert.equal(mod.isUsableOembed(null, xp), false);
  assert.equal(mod.isUsableOembed({ title: "t", thumbnail: { url: "https://i/x.png" } }, undefined), false);
});

test("Plan A </head> detector: finds the marker across every chunk split, ignores </header>, and gates on head signals", () => {
  const text = `<html><head><title>x</title></HeAd><body><header>h</header></body>`;
  const bytes = planAEnc.encode(text);
  const expectedEnd = text.toLowerCase().indexOf("</head>") + 7;
  const feed = (chunks) => {
    const find = mod.createHeadCloseFinder();
    let offset = 0;
    for (const c of chunks) {
      const end = find(c);
      if (end >= 0) return offset + end;
      offset += c.byteLength;
    }
    return -1;
  };
  for (let i = 0; i <= bytes.byteLength; i++) {
    assert.equal(feed([bytes.subarray(0, i), bytes.subarray(i)]), expectedEnd, `split at ${i}`);
  }
  for (let i = 1; i < bytes.byteLength - 1; i++) {
    assert.equal(feed([bytes.subarray(0, i), bytes.subarray(i, i + 1), bytes.subarray(i + 1)]), expectedEnd, `3-way split at ${i}`);
  }
  assert.equal(feed(Array.from(bytes, (b) => Uint8Array.of(b))), expectedEnd, "1-byte chunks");
  assert.equal(feed([planAEnc.encode("<header></header><HEAD></head")]), -1, "no full </head> marker");

  assert.equal(mod.hasUsableHeadSignals(`<meta property="og:title" content="x">`), true);
  assert.equal(mod.hasUsableHeadSignals(`<meta name="twitter:image" content="x">`), true);
  assert.equal(mod.hasUsableHeadSignals(`<script type="application/ld+json">{}</script>`), true);
  assert.equal(mod.hasUsableHeadSignals(`<link rel="alternate" type="application/json+oembed" href="/o">`), true);
  assert.equal(mod.hasUsableHeadSignals(`<TITLE lang="en"> Real </TITLE>`), true);
  assert.equal(mod.hasUsableHeadSignals(`<title>   </title><meta charset="utf-8">`), false);
  assert.equal(mod.hasUsableHeadSignals(`<meta name="viewport" content="width=device-width">`), false);

  // Probe decides once: an empty head disables it for the rest of the stream.
  const probe = mod.createHeadStopProbe(1024);
  assert.equal(probe(planAEnc.encode("<head><meta charset=utf-8></head>"), []), null);
  assert.equal(probe(planAEnc.encode("<title>late</title></head>"), []), null, "never re-checks later chunks");
  const probe2 = mod.createHeadStopProbe(1024);
  const prior = [planAEnc.encode("<head><title>T</ti")];
  const hit = probe2(planAEnc.encode("tle></head><body>"), prior);
  assert.equal(new TextDecoder().decode(hit), "<head><title>T</title></head>");
  assert.equal(mod.createHeadStopProbe(8)(planAEnc.encode("<head><title>T</title></head>"), []), null, "never exceeds maxBytes");
});

test("Plan A stopAfterHead streams only the <head> prefix (plain, split marker, gzip) and keeps streaming when the head has no signals", async () => {
  const maxBytes = 64 * 1024;
  const routes = {};
  const { fetcher, log, zlib } = await makeOversizedFetcherHarness((options) => routes[options.path](options));
  const ogHtml = bigHtml(1024 * 1024, `<meta property="og:title" content="Head OG">`);
  const splitPrefix = `<html><head><title>Split</title>`;
  const splitHtml = planAEnc.encode(`${splitPrefix}</HEAD><body>${"z".repeat(200 * 1024)}</body></html>`);
  const emptyHeadHtml = bigHtml(1024 * 1024, "");
  const { randomBytes } = await import("node:crypto");
  // High-entropy body so the compressed stream is large enough to observe the early stop.
  const gz = zlib.gzipSync(planAEnc.encode(`<html><head><meta property="og:image" content="https://img.test/a.png"></head><body>${randomBytes(512 * 1024).toString("base64")}</body></html>`));
  routes["/og"] = () => ({ headers: { "content-type": "text/html" }, body: ogHtml, chunkSize: 4096 });
  routes["/split"] = () => ({ headers: { "content-type": "text/html" }, body: splitHtml, chunkSize: splitPrefix.length + 3 });
  routes["/empty-head"] = () => ({ headers: { "content-type": "text/html" }, body: emptyHeadHtml, chunkSize: 4096 });
  routes["/gzip"] = () => ({ headers: { "content-type": "text/html", "content-encoding": "gzip" }, body: gz, chunkSize: 1024 });
  routes["/small"] = () => ({ headers: { "content-type": "text/html" }, body: ogHtml.subarray(0, 3000) });
  const opts = { accept: "text/html", timeoutMs: 5000, maxBytes, truncateHtmlOnMaxBytes: true, stopAfterHead: true };

  log.reqDestroyed = 0;
  const og = await fetcher("https://example.com/og", opts);
  const ogText = new TextDecoder().decode(og.bytes);
  assert.equal(og.status, 200);
  assert.equal(og.truncated, true);
  assert.ok(ogText.endsWith("</head>"), "prefix ends exactly at </head>");
  assert.match(ogText, /Head OG/);
  assert.ok(log.bytesPushed <= 4096 * 3, `stopped right after <head> (${log.bytesPushed} pushed)`);
  assert.ok(log.reqDestroyed >= 1, "transport torn down after settling");

  const split = await fetcher("https://example.com/split", opts);
  assert.equal(new TextDecoder().decode(split.bytes), `${splitPrefix}</HEAD>`, "marker split across chunks is found");
  assert.equal(split.truncated, true);

  const empty = await fetcher("https://example.com/empty-head", opts);
  assert.equal(empty.truncated, true);
  assert.equal(empty.bytes.byteLength, maxBytes, "no head signals: keeps streaming to maxBytes");

  const gzRes = await fetcher("https://example.com/gzip", opts);
  assert.equal(gzRes.truncated, true);
  assert.ok(new TextDecoder().decode(gzRes.bytes).endsWith("</head>"));
  assert.ok(log.bytesPushed < gz.byteLength / 4, `compressed stream stopped early (${log.bytesPushed}/${gz.byteLength})`);

  // stopAfterHead never applies without the HTML truncation opt-in.
  const strict = await fetcher("https://example.com/small", { ...opts, truncateHtmlOnMaxBytes: undefined });
  assert.equal(strict.truncated, undefined);
  assert.equal(strict.bytes.byteLength, 3000);
  const small = await fetcher("https://example.com/small", { ...opts, stopAfterHead: undefined });
  assert.equal(small.truncated, undefined, "no early stop unless requested");
});

test("Plan A zero-DOM parseHtml: never constructs DOMParser, stops at </head> when the head has metadata, still reads body JSON-LD", () => {
  const original = globalThis.DOMParser;
  globalThis.DOMParser = class {
    constructor() {
      throw Error("DOMParser must not be used by parseHtml");
    }
  };
  try {
    const head = mod.parseHtml(
      `<HTML><HEAD><TITLE>Head title</TITLE><META NAME="description" CONTENT="Head desc"></HEAD><BODY><meta property="og:title" content="Late body og"><title>svg</title></BODY></HTML>`,
      "https://e.com/p",
    );
    assert.equal(head.title, "Head title", "body metas skipped once <head> produced metadata");
    assert.equal(head.description, "Head desc");

    const ld = mod.parseHtml(
      `<html><head><title>T</title></head><body><script type="application/ld+json">{"@type":"Article","headline":"H","description":"LD desc","image":"https://e.com/ld.png"}</script></body></html>`,
      "https://e.com/p",
    );
    assert.equal(ld.title, "T");
    assert.equal(ld.description, "LD desc", "body JSON-LD is still scanned");
    assert.deepEqual(ld.images, [{ url: "https://e.com/ld.png" }]);

    const header = mod.parseHtml(
      `<html><head><header>x</header><meta property="og:image" content="/a.png"></head><body></body></html>`,
      "https://e.com/p",
    );
    assert.deepEqual(header.images, [{ url: "https://e.com/a.png" }], "</header> is not </head>");

    const emptyTitle = mod.parseHtml(
      `<html><head><title></title></head><body><meta property="og:description" content="bd"></body></html>`,
      "https://e.com/p",
    );
    assert.equal(emptyTitle.description, "bd", "an empty head <title> does not trigger the early exit");

    const scriptHead = mod.parseHtml(
      `<head><script>var s="</head>";</script><title>S</title></head><body><link rel="icon" href="/late.ico"></body>`,
      "https://e.com/p",
    );
    assert.equal(scriptHead.title, "S", "</head> inside a script is not the head end");

    const ws = mod.parseHtml(`<head>\n\t<meta\vname="x"\fcontent="y" > <meta name=a content=b><title>W</title></head>`, "https://e.com/");
    assert.equal(ws.title, "W");

    const big = `<html><head><meta property="og:title" content="Big"></head><body>${"<p class='a'>lorem</p>\n".repeat(80000)}</body></html>`;
    assert.equal(mod.parseHtml(big, "https://e.com/").title, "Big");
  } finally {
    if (original === undefined) delete globalThis.DOMParser;
    else globalThis.DOMParser = original;
  }
});

test("Plan A paste preflight warms link-preview once, is consumed by the first refresh, and watchLink polls at 120ms", async () => {
  const url = "https://example.com/preflight";
  const calls = [];
  let resolveApi;
  const port = {
    active: "board-1",
    writable: true,
    busy: false,
    error: "",
    rejectedDrafts: [],
    drafts: new Map(),
    state: {
      boards: [{ id: "board-1", name: "Main", revision: 1 }],
      sources: [{ id: "src-1", kind: "link", title: "example.com", revision: 1, versionId: "ver-1" }],
      placements: [{ id: "place-1", boardId: "board-1", sourceId: "src-1", x: 0, y: 0, w: 360, h: 180 }],
      relations: [],
      views: [],
    },
    api(path, body) {
      calls.push({ path, body });
      return new Promise((resolve) => { resolveApi = resolve; });
    },
    async run(_action, _expected, _history, committed) {
      const res = { status: "committed", revisions: { "source:src-1": 2 } };
      committed?.(res);
      return res;
    },
    fail() {},
    notify() {},
  };

  mod.preflightLinkPreview(port, "not a url");
  mod.preflightLinkPreview(port, "https://a.test/x https://b.test/y");
  assert.equal(calls.length, 0, "invalid / multi links never fire");

  mod.preflightLinkPreview(port, `  ${url}  `);
  assert.deepEqual(calls, [{ path: "link-preview", body: { url } }]);

  const card = {
    id: "place-1", boardId: "board-1", sourceId: "src-1", sourceRevision: 1, resolvedVersionId: "ver-1",
    title: "example.com", text: url, link: mod.unavailableLinkPreview(url),
  };
  const refresh = mod.refreshLink(port, card, true);
  resolveApi({ ...mod.unavailableLinkPreview(url), status: "ready", title: "Warm", description: "d", quality: "partial", fetchedAt: new Date().toISOString() });
  await refresh;
  assert.equal(calls.length, 1, "the first refresh reuses the in-flight preflight instead of a second request");

  // Rejected preflights are swallowed and fall back to a real request.
  const port2 = { ...port, api: (path, body) => { calls.push({ path, body }); return calls.length === 2 ? Promise.reject(Error("boom")) : Promise.resolve({ ...mod.unavailableLinkPreview(url), status: "ready", title: "Retry", description: "d", quality: "complete" }); } };
  mod.preflightLinkPreview(port2, url);
  await new Promise((r) => setTimeout(r, 5));
  await mod.refreshLink(port2, card, true);
  assert.equal(calls.length, 3, "failed preflight retried once by the refresh");

  // watchLink default interval is 120ms (self-stop behaviour untouched).
  const realSetInterval = timers.setInterval;
  const intervals = [];
  timers.setInterval = (fn, ms) => { intervals.push(ms); return realSetInterval(fn, 1e9); };
  try {
    const pendingPort = { ...port, api: () => new Promise(() => {}) };
    void mod.refreshLink(pendingPort, card, true); // marks the source as requested => watchable work
    const otherBoard = { ...card, boardId: "board-other" };
    const stop = mod.watchLink(pendingPort, () => otherBoard);
    stop();
    assert.deepEqual(intervals, [120]);
  } finally {
    timers.setInterval = realSetInterval;
  }
});

function fakeLinkCardElement({ version = "v1", geometryActive = false, images = [] } = {}) {
  const el = {
    isConnected: true,
    dataset: { linkVersion: version },
    closest: () => ({ getAttribute: () => (geometryActive ? "true" : null) }),
    querySelector: () => null,
    querySelectorAll: () => images,
  };
  return el;
}
function fakeImg(complete) {
  const t = new EventTarget();
  t.complete = complete;
  t.listeners = 0;
  const add = t.addEventListener.bind(t);
  const remove = t.removeEventListener.bind(t);
  t.addEventListener = (...a) => { t.listeners++; add(...a); };
  t.removeEventListener = (...a) => { t.listeners--; remove(...a); };
  return t;
}

test("Plan A waitForLinkCardHeight measures immediately when settled, waits on image events otherwise, and is bounded", async () => {
  const allDone = (el) => () => el.querySelectorAll("img").every((i) => i.complete);

  // 0 ms: already settled.
  const ready = fakeLinkCardElement({ images: [fakeImg(true)] });
  let reads = 0;
  const started = Date.now();
  assert.equal(await mod.waitForLinkCardHeight(ready, allDone(ready), () => { reads++; return 321; }, "v1"), 321);
  assert.ok(Date.now() - started < 20);
  assert.equal(reads, 1);

  // Event-driven: resolves right after the pending image loads, well before maxWaitMs.
  const img = fakeImg(false);
  const pending = fakeLinkCardElement({ images: [img] });
  const t0 = Date.now();
  const waiting = mod.waitForLinkCardHeight(pending, allDone(pending), () => 400, "v1", 5000);
  setTimeout(() => { img.complete = true; img.dispatchEvent(new Event("load")); }, 40);
  assert.equal(await waiting, 400);
  const waited = Date.now() - t0;
  assert.ok(waited >= 35 && waited < 1000, `woke on load (${waited}ms)`);
  assert.equal(img.listeners, 0, "image listeners removed");

  // Bounded: a never-loading image gives up at maxWaitMs and reads once.
  const stuck = fakeLinkCardElement({ images: [fakeImg(false)] });
  const t1 = Date.now();
  assert.equal(await mod.waitForLinkCardHeight(stuck, allDone(stuck), () => 222, "v1", 60), 222);
  assert.ok(Date.now() - t1 < 1000);

  // Guards: version mismatch, geometry gesture, detached.
  assert.equal(await mod.waitForLinkCardHeight(fakeLinkCardElement({ version: "v2", images: [] }), () => true, () => 1, "v1", 30), undefined);
  assert.equal(await mod.waitForLinkCardHeight(fakeLinkCardElement({ geometryActive: true }), () => true, () => 1, "v1"), undefined);
  const detached = fakeLinkCardElement();
  detached.isConnected = false;
  assert.equal(await mod.waitForLinkCardHeight(detached, () => true, () => 1), undefined);
  assert.equal(await mod.waitForLinkCardHeight(null, () => true, () => 1), undefined);
});

test("Plan A proxy directive TTL/LRU cache (live resolution only) and bounded memory preview cache defaults", async () => {
  mod.clearProxyDirectiveCache();
  const saved = { HTTPS_PROXY: process.env.HTTPS_PROXY, https_proxy: process.env.https_proxy, ALL_PROXY: process.env.ALL_PROXY, all_proxy: process.env.all_proxy, NO_PROXY: process.env.NO_PROXY, no_proxy: process.env.no_proxy };
  try {
    for (const k of Object.keys(saved)) delete process.env[k];
    process.env.HTTPS_PROXY = "http://127.0.0.1:7890";
    const first = await mod.resolveProxyDirectives("https://cache.test/a");
    assert.deepEqual(first, [{ type: "http", host: "127.0.0.1", port: 7890 }]);
    delete process.env.HTTPS_PROXY;
    const second = await mod.resolveProxyDirectives("https://cache.test/other/path?q=1");
    assert.deepEqual(second, first, "same origin served from the TTL cache");
    second[0].port = 1;
    assert.equal((await mod.resolveProxyDirectives("https://cache.test/"))[0].port, 7890, "cache hands out copies");
    assert.deepEqual(await mod.resolveProxyDirectives("https://other.test/"), [{ type: "direct" }]);

    // Injected overrides are never cached (deterministic tests).
    const size = mod.proxyDirectiveCacheSize();
    const overridden = await mod.resolveProxyDirectives("https://cache.test/a", { overrides: { resolveElectronProxy: () => "DIRECT", env: {} } });
    assert.deepEqual(overridden, [{ type: "direct" }]);
    assert.equal(mod.proxyDirectiveCacheSize(), size);

    mod.clearProxyDirectiveCache();
    assert.deepEqual(await mod.resolveProxyDirectives("https://cache.test/a"), [{ type: "direct" }]);

    // TTL (10s) and LRU bound (128 origins).
    mod.setCachedProxyDirectives("https://ttl.test/", [{ type: "direct" }], 1000);
    assert.deepEqual(mod.getCachedProxyDirectives("https://ttl.test/x", 10_999), [{ type: "direct" }]);
    assert.equal(mod.getCachedProxyDirectives("https://ttl.test/x", 11_001), null);
    for (let i = 0; i < 140; i++) mod.setCachedProxyDirectives(`https://h${i}.test/`, [{ type: "direct" }]);
    assert.equal(mod.proxyDirectiveCacheSize(), 128);
    assert.equal(mod.getCachedProxyDirectives("https://h0.test/"), null, "oldest origin evicted");
    assert.ok(mod.getCachedProxyDirectives("https://h139.test/"));
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    mod.clearProxyDirectiveCache();
  }

  const cache = new mod.LinkPreviewCache();
  const meta = (i) => ({ ...mod.unavailableLinkPreview(`https://c${i}.test/`), status: "ready", quality: "complete", title: `t${i}`, reason: undefined });
  for (let i = 0; i < 300; i++) cache.set(`https://c${i}.test/`, meta(i), 0);
  assert.equal(cache.size, 256, "default maxEntries is 256");
  assert.ok(cache.get("https://c299.test/", 29 * 60 * 1000), "default TTL keeps entries for 30 minutes");
  assert.equal(cache.get("https://c298.test/", 30 * 60 * 1000 + 1), null);

  // Concurrency wiring stays in main.ts; the service default (3) is unchanged.
  const mainSrc = await readFile(resolve(root, "src/main.ts"), "utf8");
  assert.match(mainSrc, /maxConcurrent: 6,\s*maxQueueSize: 32/);
  assert.match(mainSrc, /onunload\(\)[\s\S]*clearProxyDirectiveCache\(\);\s*destroyHttpAgents\(\);/);
});

test("Plan A keep-alive pool: direct requests reuse one socket over a real keep-alive server; truncating HTML and mock transports stay agent:false", async () => {
  const http = await import("node:http");
  const zlib = await import("node:zlib");
  let connections = 0;
  const seenConnectionHeaders = [];
  const server = http.createServer({ keepAlive: true }, (req, res) => {
    seenConnectionHeaders.push(req.headers.connection);
    const body = req.url.startsWith("/json") ? JSON.stringify({ ok: req.url }) : `<html><head><title>${req.url}</title></head><body>${"x".repeat(2000)}</body></html>`;
    res.writeHead(200, { "content-type": req.url.startsWith("/json") ? "application/json" : "text/html", "content-length": Buffer.byteLength(body) });
    res.end(body);
  });
  server.on("connection", () => { connections++; });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  // Route the public-looking URL to the local server while keeping the real Agent pool.
  const transport = {
    Agent: http.Agent,
    request: (options, cb) => http.request({ ...options, hostname: "127.0.0.1", host: undefined, port, lookup: undefined }, cb),
  };
  const fetcher = mod.createObsidianHttpFetcher(undefined, {
    proxyOverrides: { resolveElectronProxy: () => "DIRECT", env: {} },
    dnsLookup: async () => [{ address: "93.184.216.34", family: 4 }],
    nodeModules: { http: transport, https: transport, zlib },
  });
  try {
    const opts = { accept: "application/json", timeoutMs: 5000, maxBytes: 64 * 1024 };
    for (let i = 0; i < 4; i++) {
      const r = await fetcher(`http://keepalive.test/json/${i}`, opts);
      assert.equal(r.status, 200);
      assert.deepEqual(JSON.parse(new TextDecoder().decode(r.bytes)), { ok: `/json/${i}` });
      assert.equal(r.truncated, undefined, "complete keep-alive response is not a premature close");
    }
    assert.equal(connections, 1, "4 sequential direct requests reused one keep-alive socket");
    assert.deepEqual(seenConnectionHeaders, ["keep-alive", "keep-alive", "keep-alive", "keep-alive"]);
    assert.equal(mod.getKeepAliveAgent(false, transport), mod.getKeepAliveAgent(false, transport), "agent is reused");

    const html = await fetcher("http://keepalive.test/page", { accept: "text/html", timeoutMs: 5000, maxBytes: 64 * 1024, truncateHtmlOnMaxBytes: true, stopAfterHead: true });
    assert.equal(html.status, 200);
    assert.equal(seenConnectionHeaders.at(-1), "close", "truncation-capable HTML fetches never use keep-alive");
    assert.equal(connections, 2);
    assert.equal(mod.getKeepAliveAgent(true, { request() {} }), false, "transports without Agent fall back to agent:false");
  } finally {
    mod.destroyHttpAgents();
    await new Promise((r) => server.close(r));
  }
});
