// node scripts/verify-demo.mjs [https://…/youjula-workbench-demo/]
// Uses a fresh headless browser. No Obsidian host, user browser profile or real vault.
import { verifyDemoLinks } from "./verify-demo-links.mjs";
import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = resolve(root, "dist/demo");
const remote = process.argv[2] || process.env.YJ_DEMO_URL;
const evidence = resolve(root, ".local/demo-evidence", remote && new URL(remote).protocol === "https:" ? "live" : "local");
const desktop = { width: 1920, height: 1080 };
const scenarios = [
  ["product-launch", "新功能上线"],
  ["design-studio", "海岸咖啡品牌"],
  ["research", "城市夜间照明"],
  ["travel", "京都三日行"],
  ["lunar-podcast", "月球来信"],
];
const prefix = "/youjula-workbench-demo/";
const types = new Map(Object.entries({
  ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript",
  ".svg": "image/svg+xml", ".png": "image/png", ".webp": "image/webp", ".ico": "image/x-icon", ".woff2": "font/woff2",
}));

// Exercise the production subpath locally too. Root-relative URLs should fail here.
async function serveDemo() {
  assert.ok(existsSync(resolve(dist, "index.html")), "Build the demo first");
  const server = createServer(async (req, res) => {
    try {
      const path = new URL(req.url, "http://localhost").pathname;
      const name = path.slice(prefix.length) || "index.html";
      const type = types.get(extname(name));
      if (path.startsWith(prefix) && type && /^[\w.-]+(?:\/[\w.-]+)*$/.test(name) && !name.includes("..")) {
        const bytes = await readFile(resolve(dist, name));
        res.writeHead(200, { "Content-Type": type }).end(bytes);
        return;
      }
    } catch { /* missing asset */ }
    res.writeHead(404).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server;
}

async function verifyTour(page, url, shot) {
  const zh = new URL("canvas.html", url).href;
  const en = new URL("canvas-en.html", url).href;
  await page.goto(zh);
  for (const [lang, other] of [["zh", en], ["en", zh]]) {
    assert.equal(await page.locator("html").getAttribute("lang"), lang === "zh" ? "zh-CN" : "en");
    const links = scenarios.map(([key]) => new URL(`?lang=${lang}#${key}`, url).href).sort();
    assert.deepEqual(await page.locator("a.example").evaluateAll(els => els.map(el => el.href).sort()), links);
    await page.locator("img").evaluateAll(images => Promise.all(images.map(img => {
      img.loading = "eager";
      return img.decode();
    })));
    for (const viewport of [desktop, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "Tour overflows");
      await shot(`tour-${lang}-${viewport.width}`);
    }
    const task = page.locator("#canvas label").nth(1);
    const text = (await task.textContent()).trim();
    const markdown = page.locator('button[aria-controls="draft"]');
    const lines = page.locator("#task-lines");
    await markdown.click();
    await lines.waitFor();
    assert.ok((await lines.innerText()).includes("[ ] " + text));
    await page.locator('button[aria-controls="canvas"]').click();
    await task.getByRole("checkbox").check();
    await markdown.click();
    assert.ok((await lines.innerText()).includes("[x] " + text));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "Draft overflows");
    await shot("tour-draft-" + lang);
    await page.setViewportSize(desktop);

    // Verify that crawlers receive the feature text and links before scripts run.
    const [response] = await Promise.all([page.waitForResponse(other), page.locator("a.language").click()]);
    await page.waitForURL(other);
    const source = await response.text();
    assert.match(source, /<h1>[^<]+/);
    assert.equal((source.match(/<a class="example"/g) ?? []).length, scenarios.length);
  }
}

async function verify(page, url, errors) {
  const shot = (name) => page.screenshot({ path: resolve(evidence, name + ".png"), animations: "disabled" });
  const button = (name) => page.getByRole("button", { name, exact: true });
  const title = page.locator(".yj-a3-board-title");
  const board = title.filter({ hasText: "月球来信" });
  const nodes = page.locator(".react-flow__node");
  const edges = page.locator(".react-flow__edge");
  const target = nodes.filter({ hasText: "录制前的清单" });
  const checklist = target.locator(".yj-checklist-row");
  const task = checklist.nth(1).locator(".yj-checklist-box");
  const node = nodes.filter({ hasText: "月球来信 · 第 01 期" });
  const readyCover = () => page.waitForFunction(() =>
    [...document.querySelectorAll(".react-flow__node .card.link img")]
      .some((image) => image.complete && image.naturalWidth > 0));

  // Exercise the download independently of clipboard access, leaving the OS clipboard alone.
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async () => { throw new DOMException("Test denies clipboard access", "NotAllowedError"); } },
    });
  });
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });
  page.on("response", (res) => {
    if (res.status() >= 400) errors.push(res.status() + " " + res.url());
  });
  await page.context().routeWebSocket("**/*", (socket) => {
    errors.push("Unexpected WebSocket connection");
    return socket.close();
  });
  await page.context().route("**/*", async (route) => {
    const request = route.request();
    const target = new URL(request.url());
    if (["http:", "https:"].includes(target.protocol) &&
        (target.origin !== url.origin || request.method() !== "GET" ||
         ["fetch", "xhr", "websocket", "eventsource"].includes(request.resourceType()))) {
      errors.push("Unexpected network request: " + request.method() + " " + target.origin + target.pathname);
      return route.abort();
    }
    return route.continue();
  });
  await page.goto(url.href, { timeout: 30_000 });
  await board.waitFor();
  const project = "https://github.com/Youjula/youjula-workbench";
  assert.equal(await page.locator(".yj-demo-badge").getAttribute("href"), project);
  await button("体验指南").click();
  await page.locator('.yj-demo-resources a[href="./canvas.html"]').waitFor();
  assert.equal(await page.locator(".yj-demo-resources a").last().getAttribute("href"), project + "/releases/latest");
  await page.keyboard.press("Escape");
  await page.locator(".yj-demo-guide").waitFor({ state: "hidden" });
  await node.waitFor();
  await edges.nth(5).waitFor({ state: "attached" });
  await readyCover();
  await task.click({ trial: true });
  const initialNodes = await nodes.count();
  const initialEdges = await edges.count();
  assert.ok(initialNodes >= 10, "Expected a populated wide-screen board");
  assert.ok(initialEdges >= 6, "Expected connected example cards");
  assert.equal(await checklist.count(), 4);
  assert.equal(await task.getAttribute("aria-pressed"), "false");
  await page.mouse.move(4, 64);
  await shot("01-board");
  await nodes.locator(".card.link .link-copy").first().click();
  const linkTools = page.locator(".link-tools .yj-l1-bar");
  await linkTools.waitFor();
  const refresh = linkTools.locator('[data-yj-action="refresh-link"]');
  assert.equal(await refresh.count(), 1, "Expected the shared link toolbar");
  assert.equal(await refresh.isVisible(), false, "Offline templates cannot fetch a new preview");
  for (const label of ["修改标题", "修改简介", "适合内容高度"]) {
    await linkTools.getByRole("button", { name: label }).click({ trial: true });
  }
  await shot("01-link-tools");

  const start = await node.boundingBox();
  const x = start.x + 28, y = start.y + 18;
  await page.mouse.move(x, y);
  await page.mouse.down();
  // Drag inward so the right connection handle stays in view at a full-width initial fit.
  await page.mouse.move(x - 58, y - 33, { steps: 12 });
  await shot("02-mid-drag");
  const mid = await node.evaluate((el, pos) => ({
    hit: el.contains(document.elementFromPoint(pos.x, pos.y)),
    x: el.getBoundingClientRect().left,
  }), { x: x - 58, y: y - 33 });
  assert.ok(mid.hit && start.x - mid.x > 35, "Dragged note must follow the cursor and stay on top");
  await page.mouse.up();
  await page.locator(".react-flow__node.dragging").waitFor({ state: "hidden" });
  assert.ok(start.x - (await node.boundingBox()).x > 35, "Note snapped back after drop");

  await node.hover();
  const from = await node.locator('.react-flow__handle[data-handleid="out"]').boundingBox();
  const to = await target.locator('.react-flow__handle[data-handleid="in"]').boundingBox();
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 12 });
  await page.mouse.up();
  await edges.nth(initialEdges).waitFor({ state: "attached" });

  await task.click();
  await checklist.nth(1).locator('[aria-pressed="true"]').waitFor();
  const blank = await page.locator(".react-flow__pane").evaluate((el) => {
    const rect = el.getBoundingClientRect();
    for (let y = rect.top + 12; y < rect.bottom; y += 24) {
      for (let x = rect.left + 12; x < rect.right; x += 24) {
        if (document.elementFromPoint(x, y) === el) return { x, y };
      }
    }
  });
  assert.ok(blank, "Expected blank canvas space to clear the selection");
  await page.mouse.click(blank.x, blank.y);
  await button("切换主题").click();
  await page.locator("body.theme-dark").waitFor();
  await shot("03-dark");
  await button("切换主题").click();
  await page.locator("body.theme-dark").waitFor({ state: "detached" });

  await button("体验指南").click();
  await page.getByRole("dialog", { name: "体验指南" }).waitFor();
  await button("关闭指南").click();
  const gallery = page.locator(".yj-examples");
  for (const [key, label] of scenarios) {
    await button("切换示例").click();
    await gallery.waitFor();
    assert.equal(await gallery.locator("[data-example]").count(), scenarios.length);
    if (key === scenarios[0][0]) {
      await page.waitForFunction((count) => {
        const covers = [...document.querySelectorAll(".yj-examples [data-example] img")];
        return covers.length === count && covers.every((img) => img.complete && img.naturalWidth > 0);
      }, scenarios.length);
      await shot("examples-picker");
    }
    await gallery.locator(`[data-example="${key}"]`).click();
    await gallery.waitFor({ state: "hidden" });
    await page.mouse.move(4, 64);
    await title.filter({ hasText: label }).waitFor();
    await readyCover();
    await nodes.nth(9).waitFor();
    await edges.nth(5).waitFor({ state: "attached" });
    await page.waitForFunction(() => {
      const canvas = document.querySelector(".canvas").getBoundingClientRect();
      return [...document.querySelectorAll(".react-flow__node")].every((el) => {
        const b = el.getBoundingClientRect();
        return b.left >= canvas.left && b.right <= canvas.right && b.top >= canvas.top && b.bottom <= canvas.bottom;
      });
    });
    await shot("example-" + key);
  }
  assert.equal(await task.getAttribute("aria-pressed"), "true", "Round trip lost the checklist edit");
  assert.equal(await nodes.count(), initialNodes);
  assert.equal(await edges.count(), initialEdges + 1, "Round trip lost the new connection");
  await page.locator(".yj-demo-language").click();
  await title.filter({ hasText: "Moon Mail" }).waitFor();
  await page.locator('.yj-checklist-box[aria-pressed="false"]').first().waitFor();
  assert.equal(new URL(page.url()).searchParams.get("lang"), "en");
  assert.equal(await page.locator("html").getAttribute("lang"), "en");
  await readyCover();
  await button("Guide").click();
  await page.locator('.yj-demo-resources a[href="./canvas-en.html"]').waitFor();
  await page.keyboard.press("Escape");
  await page.locator(".yj-demo-guide").waitFor({ state: "hidden" });
  await button("Reset demo").click();
  const englishReset = page.getByRole("dialog", { name: "Reset all examples" });
  await englishReset.waitFor();
  await shot("reset-en");
  assert.equal(await englishReset.getByRole("button", { name: "Cancel" }).evaluate(el => el === document.activeElement), true,
    "The safe choice must have initial focus");
  await page.keyboard.press("Escape");
  await englishReset.waitFor({ state: "hidden" });
  await button("Canvas settings").click();
  await page.locator('[data-language="en"][aria-pressed="true"]').waitFor();
  await shot("language-en");
  await button("Canvas settings").click();
  const [englishDownload] = await Promise.all([page.waitForEvent("download"), button("Export Markdown").click()]);
  const english = await readFile(await englishDownload.path(), "utf8");
  assert.match(english, /## Sources/);
  assert.match(english, /Moon Mail/);
  await button("Timeline").click();
  await page.locator(".youjula-timeline-root .yj-tl-card").first().waitFor();
  await page.locator(".yj-demo-language").click();
  await button("返回画板").click();
  await board.waitFor();
  await task.waitFor();
  assert.equal(await task.getAttribute("aria-pressed"), "true", "Switching languages must keep edits");
  assert.equal(await edges.count(), initialEdges + 1);
  const [download] = await Promise.all([page.waitForEvent("download"), button("导出 Markdown").click()]);
  assert.match(download.suggestedFilename(), /\.md$/i);
  const md = await readFile(await download.path(), "utf8");
  assert.match(md, /为什么白天也能看见月亮/);
  assert.match(md, /\[x\]\s*录一段放学铃声/i, "Export must include the latest checklist change");

  await button("时间轴").click();
  const timeline = page.locator(".youjula-timeline-root");
  await timeline.locator(".yj-tl-card").first().waitFor();
  const islandVisible = await page.evaluate(() => document.querySelector(".yj-a3-island")
    ?.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }));
  assert.ok(!islandVisible, "Canvas toolbar must not cover timeline search");
  const compose = timeline.locator(".yj-composer-trigger");
  if (await compose.isVisible()) await compose.click();
  const memo = "今晚记录月亮升起的时间";
  const input = timeline.locator("textarea.yj-composer-textarea");
  await input.fill(memo);
  await input.press("Control+Enter");
  const memoCard = timeline.locator(".yj-tl-card", { hasText: memo }).first();
  await memoCard.waitFor();
  await shot("04-timeline");
  await memoCard.getByRole("button", { name: "放到画布" }).click();
  await board.waitFor();
  const newNode = page.locator(".react-flow__node", { hasText: memo });
  await newNode.waitFor();

  await button("全局搜索").click();
  await page.locator(".yj-global-search-input").fill("月食");
  const result = page.getByRole("option").filter({ hasText: "月食和月相的区别" });
  await result.locator(".yj-gsearch-loc.cross").waitFor();
  await shot("05-search");
  await result.click();
  await title.filter({ hasText: "月球观测" }).waitFor();
  await shot("06-other-board");
  await button("重置示例").click();
  const reset = page.getByRole("dialog", { name: "重置全部示例" });
  await reset.waitFor();
  await shot("reset-zh");
  await reset.getByRole("button", { name: "取消" }).click();
  await reset.waitFor({ state: "hidden" });
  assert.ok(await title.filter({ hasText: "月球观测" }).isVisible(), "Cancel should leave the current board open");
  await button("重置示例").click();
  await Promise.all([
    page.waitForEvent("domcontentloaded", { timeout: 30_000 }),
    reset.getByRole("button", { name: "重置全部示例" }).click(),
  ]);
  await board.waitFor();
  await task.waitFor();
  assert.equal(await task.getAttribute("aria-pressed"), "false");
  await edges.nth(initialEdges - 1).waitFor({ state: "attached" });
  assert.equal(await edges.count(), initialEdges);
  assert.equal(await nodes.count(), initialNodes);
  assert.equal(await newNode.count(), 0);
  await button("时间轴").click();
  await timeline.locator(".yj-tl-card").first().waitFor();
  assert.equal(await memoCard.count(), 0);
  await button("返回画板").click();
  await button("全局搜索").click();
  await page.locator(".yj-global-search-input").fill("月食");
  await result.getByRole("button", { name: "引回此板" }).click();
  await page.locator(".react-flow__node", { hasText: "月食和月相的区别" }).waitFor();
  assert.ok(await board.isVisible());
  assert.deepEqual(await page.evaluate(() => [localStorage.length, sessionStorage.length]), [0, 0],
    "Demo edits should not persist in shared origin storage");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await board.waitFor();
  await node.waitFor();
  await readyCover();
  assert.equal(await nodes.count(), initialNodes, "Reload should discard the cross-board reference");
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "Mobile page overflows");
  await shot("07-narrow");

  // Force a fresh document per deep link. Hash-only navigation would reuse the existing workspace.
  await page.setViewportSize(desktop);
  for (const [key, label] of scenarios) {
    await page.goto("about:blank");
    await page.goto(new URL("#" + key, url).href, { timeout: 30_000 });
    await title.filter({ hasText: label }).waitFor();
    await page.waitForFunction((name) => document.title.includes(name), label);
    await nodes.nth(9).waitFor();
    await edges.nth(5).waitFor({ state: "attached" });
    await readyCover();
    await shot("direct-" + key);
  }
  await verifyDemoLinks(page, url, shot);
  await verifyTour(page, url, shot);
  assert.deepEqual(errors, []);
}

await mkdir(evidence, { recursive: true });
const server = remote ? null : await serveDemo();
const errors = [];
let browser, page;
try {
  const url = new URL(remote || `http://127.0.0.1:${server.address().port}${prefix}`);
  const channel = process.env.YJ_BROWSER_CHANNEL || (existsSync(chromium.executablePath()) ? "chromium" : "chrome");
  browser = await chromium.launch({ channel, headless: true });
  page = await browser.newPage({
    locale: "zh-CN", viewport: desktop, colorScheme: "light", reducedMotion: "reduce", serviceWorkers: "block",
  });
  page.setDefaultTimeout(10_000);
  await verify(page, url, errors);
  console.log("Demo verification passed", url.href, browser.version(), evidence);
} catch (error) {
  if (page) await page.screenshot({ path: resolve(evidence, "failure.png") }).catch(() => {});
  if (errors.length) console.error(errors);
  throw error;
} finally {
  server?.close();
  await browser?.close();
}
