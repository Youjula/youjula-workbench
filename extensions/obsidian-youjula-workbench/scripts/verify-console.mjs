/**
 * Automated Playwright end-to-end verification for Stage 4B AI Console
 * (03 Command + V3 Card-Native Chat + Hermes Gateway mock)
 * against an isolated Obsidian 1.12.7 host on `--remote-debugging-port=19225`.
 */
import assert from "node:assert/strict";
import http from "node:http";
import { readdir, readFile, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { resolveCdpConfig } from "./lib/cdp-helpers.mjs";

if (process.argv.length !== 3 || process.argv[2] !== "--enable-host") {
  throw Error("Explicit --enable-host flag required");
}

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const {
  expectedVault,
  evidenceDir,
  discussionsDir,
  boardNotesDir,
  cdpUrl,
} = resolveCdpConfig(root);

// Ephemeral local mock server simulating Hermes Gateway (never touches live ports)
const capturedRequests = [];
let slowResponseTimer = null;

const mockGateway = http.createServer((req, res) => {
  if (req.url === "/health" && req.method === "GET") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, service: "hermes-gateway-mock" }));
    return;
  }
  if (req.url === "/v1/chat/completions" && req.method === "POST") {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      capturedRequests.push({ headers: req.headers, payload });
      const userPrompt = payload.messages?.at(-1)?.content ?? "";
      if (userPrompt.includes("CANCEL_TEST")) {
        slowResponseTimer = setTimeout(() => {
          if (!res.destroyed) {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ choices: [{ message: { content: "不应返回的延迟内容" } }] }));
          }
        }, 4500);
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          model: "hermes-mock-v1",
          choices: [
            {
              message: {
                content: [
                  "01 宿主架构一致：已收到选中卡片的宿主与便签摘要，未访问任何未选笔记。",
                  "",
                  "02 阶段 4B 闭环：支持范围预览、请求中途取消、以及手动摘录回画布并单步撤销。",
                ].join("\n"),
              },
            },
          ],
        }),
      );
    });
    return;
  }
  res.writeHead(404);
  res.end("not found");
});

await new Promise((r) => mockGateway.listen(0, "127.0.0.1", r));
const mockPort = mockGateway.address().port;
const mockGatewayUrl = `http://127.0.0.1:${mockPort}/v1/chat/completions`;

const browser = await chromium.connectOverCDP(cdpUrl);
const pageErrors = [];
const consoleErrors = [];

try {
  const ctx = browser.contexts()[0];
  let page = ctx.pages().find((p) => p.url().startsWith("app://obsidian.md/"));
  for (let i = 0; i < 20 && !page; i++) {
    await new Promise((r) => setTimeout(r, 250));
    page = ctx.pages().find((p) => p.url().startsWith("app://obsidian.md/"));
  }
  assert.ok(page, "Expected Obsidian app://obsidian.md/ window");

  page.on("pageerror", (err) => pageErrors.push(err.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });

  const vaultPath = (
    await page.evaluate(() => app.vault.adapter.basePath)
  ).replaceAll("\\", "/");
  assert.equal(
    vaultPath.toLowerCase(),
    expectedVault.toLowerCase(),
    `Refusing unexpected vault: ${vaultPath}`,
  );

  await page.waitForFunction(
    () => Boolean(window.app?.plugins?.plugins?.["youjula-workbench"]),
    null,
    { timeout: 15000 },
  );

  await page.evaluate(() => {
    try {
      window.moveTo(40, 30);
      window.resizeTo(1480, 920);
    } catch {}
  });
  await page.waitForTimeout(250);

  // 1) Open Youjula Workbench & trigger command to expand AI Console
  await page.evaluate(() =>
    window.app.commands.executeCommandById("youjula-workbench:open-youjula-console"),
  );

  const consoleEl = page.locator(".youjula-workbench-root .console.yj-cmd-console");
  await consoleEl.waitFor({ state: "visible", timeout: 15000 });
  await consoleEl.locator(".yj-cmd-header").waitFor({ state: "visible", timeout: 10000 });
  await page.waitForTimeout(300);

  // Verify zero banned emojis & single-row Command header
  const uiChecks = await page.evaluate(() => {
    const el = document.querySelector(".youjula-workbench-root .console.yj-cmd-console");
    const text = el?.textContent ?? "";
    const banned = ["📌", "📍", "🔗", "📝", "📅", "☀️", "🌙", "✅", "⛔", "✨", "🤖"];
    const foundBanned = banned.filter((g) => text.includes(g));
    const header = el?.querySelector(".yj-cmd-header");
    const tabs = [...(el?.querySelectorAll(".yj-cmd-tab") ?? [])];
    return {
      foundBanned,
      headerH: header?.getBoundingClientRect().height ?? 0,
      tabCount: tabs.length,
    };
  });
  assert.deepEqual(uiChecks.foundBanned, [], `Unexpected emojis in console: ${uiChecks.foundBanned}`);
  assert.equal(uiChecks.tabCount, 4);
  assert.ok(uiChecks.headerH <= 54, `Header height wrapped/bloated: ${uiChecks.headerH}`);

  // 2) Test all window controls: Ghost (instant translucent even while hovered) -> Dock Left -> Float -> Dock Right -> Minimize (to top AI btn, zero Studio pill) -> Expand
  await consoleEl.getByRole("button", { name: "Ghost" }).click();
  await page.waitForTimeout(220);
  const ghostSnapshot = await consoleEl.evaluate((el) => ({
    hasGhost: el.classList.contains("ghost"),
    opacity: Number(getComputedStyle(el).opacity),
  }));
  assert.equal(ghostSnapshot.hasGhost, true);
  assert.ok(ghostSnapshot.opacity < 0.4, `Expected instant translucent ghost opacity < 0.4, got ${ghostSnapshot.opacity}`);

  await consoleEl.getByRole("button", { name: "Ghost" }).click();
  await page.waitForTimeout(220);
  const restoredSnapshot = await consoleEl.evaluate((el) => ({
    hasGhost: el.classList.contains("ghost"),
    opacity: Number(getComputedStyle(el).opacity),
  }));
  assert.equal(restoredSnapshot.hasGhost, false);
  assert.ok(restoredSnapshot.opacity >= 0.9, `Expected restored console opacity >= 0.9, got ${restoredSnapshot.opacity}`);

  await consoleEl.getByRole("button", { name: "Dock Left" }).click();
  assert.equal(await consoleEl.evaluate((el) => el.classList.contains("left")), true);
  await consoleEl.getByRole("button", { name: "Float" }).click();
  assert.equal(await consoleEl.evaluate((el) => el.classList.contains("float")), true);

  // Verify 8-direction resize handles in float mode (w, s, sw, e)
  const dragHandle = async (dir, dx, dy) => {
    const hBox = await consoleEl.locator(`.resize.${dir}`).boundingBox();
    assert.ok(hBox, `Expected float resize handle .resize.${dir}`);
    const sx = hBox.x + hBox.width / 2;
    const sy = hBox.y + hBox.height / 2;
    await page.mouse.move(sx, sy);
    await page.mouse.down();
    await page.mouse.move(sx + dx, sy + dy, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(80);
  };
  const r0 = await consoleEl.boundingBox();
  assert.ok(r0);
  await dragHandle("w", 40, 0);
  const rAfterWIn = await consoleEl.boundingBox();
  assert.ok(
    rAfterWIn && rAfterWIn.width <= r0.width - 28 && rAfterWIn.x >= r0.x + 28,
    `Expected West inward resize to shrink width & shift x: ${JSON.stringify(r0)} -> ${JSON.stringify(rAfterWIn)}`,
  );
  await dragHandle("w", -30, 0);
  const rAfterWOut = await consoleEl.boundingBox();
  assert.ok(
    rAfterWOut && rAfterWOut.width >= rAfterWIn.width + 20 && rAfterWOut.x <= rAfterWIn.x - 20,
    `Expected West outward resize width grow: ${rAfterWIn.width} -> ${rAfterWOut?.width}`,
  );
  await dragHandle("s", 0, -50);
  const rAfterSIn = await consoleEl.boundingBox();
  assert.ok(rAfterSIn && rAfterSIn.height <= rAfterWOut.height - 35, `Expected South inward resize height shrink: ${rAfterWOut.height} -> ${rAfterSIn?.height}`);
  await dragHandle("s", 0, 40);
  const rAfterS = await consoleEl.boundingBox();
  assert.ok(rAfterS && rAfterS.height >= rAfterSIn.height + 28, `Expected South outward resize height grow: ${rAfterSIn.height} -> ${rAfterS?.height}`);
  await dragHandle("sw", 30, -25);
  const rAfterSW = await consoleEl.boundingBox();
  assert.ok(rAfterSW && rAfterSW.width <= rAfterS.width - 20 && rAfterSW.height <= rAfterS.height - 15);
  await dragHandle("e", 35, 0);
  const rAfterE = await consoleEl.boundingBox();
  assert.ok(rAfterE && rAfterE.width >= rAfterSW.width + 25);

  await consoleEl.getByRole("button", { name: "Dock Right" }).click();
  assert.equal(await consoleEl.evaluate((el) => el.classList.contains("right")), true);

  await consoleEl.getByRole("button", { name: "Minimize" }).click();
  await consoleEl.waitFor({ state: "hidden", timeout: 3000 });
  assert.equal(
    await page.locator(".youjula-workbench-root .yj-collapsed-inner").count(),
    0,
    "Floating Studio pill must not appear when console is minimized",
  );
  await page.locator(".youjula-workbench-root").getByRole("button", { name: "打开 AI 控制台" }).click();
  await consoleEl.waitFor({ state: "visible", timeout: 3000 });

  // 3) Check "系统" tab: probe unreachable port honestly -> update to mock Gateway -> testConnection succeeds
  await consoleEl.getByRole("tab", { name: "系统" }).click();
  await consoleEl.getByRole("button", { name: /对话模型/ }).click();
  await consoleEl.getByLabel("Gateway 本地地址").fill("http://127.0.0.1:1/v1/chat/completions");
  await consoleEl.getByRole("button", { name: "测试连接" }).click();
  await consoleEl.locator(".yj-hero-status.warn").waitFor({ state: "visible", timeout: 5000 });
  assert.match(await consoleEl.locator(".yj-hero-status").textContent(), /连接不可达/);

  await consoleEl.getByLabel("Gateway 本地地址").fill(mockGatewayUrl);
  await consoleEl.getByRole("button", { name: "测试连接" }).click();
  await page.waitForFunction(
    () =>
      Boolean(
        document
          .querySelector(".youjula-workbench-root .yj-hero-status")
          ?.textContent?.includes("已连通 Hermes Gateway"),
      ),
    null,
    { timeout: 5000 },
  );
  const shotSettingsPath = resolve(evidenceDir, "09-console-settings.png");
  await page.screenshot({ path: shotSettingsPath });

  // 4) Switch to "对话" (V3): fit canvas, select 2 canvas cards -> auto-focus scope preview -> test mid-flight cancel -> send real question
  await consoleEl.getByRole("tab", { name: "对话" }).click();
  const wbRoot = page.locator(".youjula-workbench-root");
  await wbRoot.getByRole("button", { name: "适配全部" }).click();
  await page.waitForTimeout(300);
  await wbRoot.getByTestId("rf__node-place-link-single").locator(".link-copy").click();
  await wbRoot
    .getByTestId("rf__node-place-note-idea")
    .locator(".note-body")
    .click({ modifiers: ["Shift"] });
  await consoleEl.locator(".yj-ctx-chip").nth(1).waitFor({ state: "visible", timeout: 5000 });
  const chipLayout = await consoleEl.evaluate((el) =>
    [...el.querySelectorAll(".yj-ctx-chip-title")].map((btn) => {
      const cs = getComputedStyle(btn);
      return { display: cs.display, textAlign: cs.textAlign };
    }),
  );
  assert.ok(chipLayout.length >= 2 && chipLayout.every((c) => c.display === "block" && c.textAlign === "left"));

  // Verify upward scope preview popover
  await consoleEl.getByRole("button", { name: "发送范围预览" }).click();
  await consoleEl.getByRole("dialog", { name: "发送范围预览" }).waitFor({ state: "visible", timeout: 5000 });
  await consoleEl.getByRole("button", { name: "关闭预览" }).click();

  // Verify cancellation mid-flight
  await consoleEl.getByLabel("向 AI 控制台提问").fill("CANCEL_TEST 请等待取消");
  await consoleEl.getByRole("button", { name: "发送", exact: true }).click();
  const stopBtn = consoleEl.getByRole("button", { name: "停止", exact: true });
  await stopBtn.waitFor({ state: "visible", timeout: 3000 });
  await stopBtn.click();
  await consoleEl.getByText(/已取消本次请求/).waitFor({ state: "visible", timeout: 5000 });

  // Verify real question & strict R15 scope payload
  await consoleEl.getByLabel("向 AI 控制台提问").fill("请分析这两张卡片的关系");
  await consoleEl.getByRole("button", { name: "发送", exact: true }).click();
  const aiCard = consoleEl.locator(".yj-cn-ai-card", { hasText: "宿主架构一致" }).first();
  await aiCard.waitFor({ state: "visible", timeout: 8000 });

  const lastPayload = capturedRequests.at(-1)?.payload;
  assert.ok(lastPayload, "Expected mock gateway to receive chat payload");
  const sysAndUser = lastPayload.messages
    .map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)))
    .join("\n");
  assert.ok(sysAndUser.includes("Youjula Workbench · ItemView 单页宿主方案"));
  assert.ok(sysAndUser.includes("阶段 1 体验要点"));
  assert.ok(!sysAndUser.includes("WELCOME"), "Unselected WELCOME.md must NEVER leak into AI payload");

  const shotChatPath = resolve(evidenceDir, "10-console-chat-v3.png");
  await page.screenshot({ path: shotChatPath });

  // 5) Open optional segment split -> Excerpt checked segments back to Canvas -> verify note card + .md file -> test Undo -> re-excerpt & verify persistence across plugin reload
  await aiCard.getByRole("button", { name: /按段拆分/ }).click();
  await aiCard.getByRole("button", { name: /摘录 \(2\)/ }).click();
  await consoleEl.locator(".yj-inline-toast").waitFor({ state: "visible", timeout: 5000 });
  await wbRoot.getByText(/AI 摘录 · 宿主架构一致/).first().waitFor({ state: "visible", timeout: 5000 });

  // Fit canvas so the spawned AI card is clearly visible next to docked console
  await wbRoot.getByRole("button", { name: "适配全部" }).click();
  await page.waitForTimeout(350);

  const shotExcerptPath = resolve(evidenceDir, "11-console-excerpt-card.png");
  await page.screenshot({ path: shotExcerptPath });

  const notesAfterExcerpt = await readdir(boardNotesDir);
  assert.ok(notesAfterExcerpt.some((f) => f.includes("AI 摘录 · 宿主架构一致")));

  // Click Undo in toast -> verify both canvas card and .md file removed
  await consoleEl.locator(".yj-inline-toast").getByRole("button", { name: "撤销" }).click();
  await page.waitForTimeout(450);
  const notesAfterUndo = await readdir(boardNotesDir);
  assert.equal(notesAfterUndo.some((f) => f.includes("AI 摘录 · 宿主架构一致")), false);

  // Re-excerpt cleanly, then verify board discussion persistence across plugin disable/enable
  await aiCard.getByRole("button", { name: /摘录 \(2\)/ }).click();
  await wbRoot.getByText(/AI 摘录 · 宿主架构一致/).first().waitFor({ state: "visible", timeout: 5000 });
  await page.waitForTimeout(300);

  const discFiles = await readdir(discussionsDir);
  assert.ok(discFiles.length >= 1, `Expected board discussion JSON in ${discussionsDir}`);

  await page.evaluate(async () => {
    for (const leaf of window.app.workspace.getLeavesOfType("youjula-workbench")) {
      leaf.detach();
    }
    await window.app.plugins.disablePlugin("youjula-workbench");
  });
  await page.waitForTimeout(300);
  await page.evaluate(async () => {
    await window.app.plugins.enablePlugin("youjula-workbench");
  });
  await page.waitForFunction(
    () => Boolean(window.app?.plugins?.plugins?.["youjula-workbench"]),
    null,
    { timeout: 15000 },
  );
  await page.evaluate(() =>
    window.app.commands.executeCommandById("youjula-workbench:open-youjula-console"),
  );
  await consoleEl.locator(".yj-cn-ai-card", { hasText: "宿主架构一致" }).first().waitFor({
    state: "visible",
    timeout: 15000,
  });

  // 6) Verify Scheme C4 Console tabs: 资产 (3-col thumbnail gallery + detail drawer) & 项目 (boards + batch library)
  await consoleEl.getByRole("tab", { name: "资产" }).click();
  await consoleEl.locator(".yj-c4-seg").getByRole("tab", { name: /媒体画廊/ }).waitFor({ state: "visible", timeout: 5000 });
  await page.waitForFunction(
    () => {
      const imgs = [...document.querySelectorAll(".youjula-workbench-root .yj-c4-asset-grid img")];
      return imgs.length >= 5 && imgs.every((img) => img.complete && img.naturalWidth > 0);
    },
    null,
    { timeout: 10000 },
  );
  const drawerText = await consoleEl.locator(".yj-c4-detail-drawer").textContent();
  assert.match(drawerText || "", /\b(KB|MB|B)\b/, "Asset detail drawer must show human-readable file size");
  assert.equal(await consoleEl.locator(".yj-c4-detail-drawer").getByRole("button", { name: /导出原件/ }).isVisible(), true);
  const shotC4AssetsPath = resolve(evidenceDir, "18-console-c4-assets.png");
  await page.screenshot({ path: shotC4AssetsPath });

  await consoleEl.getByRole("tab", { name: "项目" }).click();
  await consoleEl.locator(".yj-c4-board-list").waitFor({ state: "visible", timeout: 5000 });
  assert.equal(await consoleEl.locator(".yj-c4-page select").count(), 0, "C4 board manager must not use truncated <select>");

  // Inline board rename round-trip (restores exact starter board title afterward)
  await consoleEl.getByRole("button", { name: "重命名画板 示例工作台 · 链接卡与画布" }).click();
  await consoleEl.getByLabel("重命名画板标题").fill("C4 重命名校验");
  await consoleEl.getByRole("button", { name: "保存画板名称" }).click();
  await consoleEl.locator(".yj-c4-board-title", { hasText: "C4 重命名校验" }).waitFor({ state: "visible", timeout: 5000 });
  await consoleEl.getByRole("button", { name: "重命名画板 C4 重命名校验" }).click();
  await consoleEl.getByLabel("重命名画板标题").fill("示例工作台 · 链接卡与画布");
  await consoleEl.getByRole("button", { name: "保存画板名称" }).click();
  await consoleEl.locator(".yj-c4-board-title", { hasText: "示例工作台 · 链接卡与画布" }).waitFor({ state: "visible", timeout: 5000 });

  // Switch to 全库资料 -> verify single-line ellipsis truncation + batch select & atomic placement + undo
  await consoleEl.locator(".yj-c4-seg").getByRole("tab", { name: /全库资料/ }).click();
  await consoleEl.locator(".yj-c4-source-list .yj-c4-source-row").first().waitFor({ state: "visible", timeout: 5000 });
  const titleWidths = await consoleEl.evaluate((el) =>
    [...el.querySelectorAll(".yj-c4-source-title")].map((n) => ({
      text: n.textContent?.trim() ?? "",
      clientWidth: n.clientWidth,
      overflowX: getComputedStyle(n).overflowX,
      textOverflow: getComputedStyle(n).textOverflow,
    })),
  );
  assert.ok(titleWidths.length >= 4 && titleWidths.every((t) => t.overflowX === "hidden" && t.textOverflow === "ellipsis"));

  const nodesBeforeBatch = await wbRoot.locator(".react-flow__node").count();
  const checkboxes = consoleEl.locator(".yj-c4-source-list input[type='checkbox']");
  await checkboxes.nth(0).check();
  await checkboxes.nth(1).check();
  await consoleEl.getByRole("button", { name: "批量引用到当前画板 (2)" }).waitFor({ state: "visible", timeout: 3000 });
  const shotC4ProjectsPath = resolve(evidenceDir, "19-console-c4-projects.png");
  await page.screenshot({ path: shotC4ProjectsPath });

  await consoleEl.getByRole("button", { name: "批量引用到当前画板 (2)" }).click();
  await page.waitForFunction(
    (expected) => document.querySelectorAll(".youjula-workbench-root .react-flow__node").length >= expected,
    nodesBeforeBatch + 2,
    { timeout: 8000 },
  );
  await consoleEl.locator(".yj-c4-toast").getByRole("button", { name: "撤销" }).click();
  await page.waitForFunction(
    (expected) => document.querySelectorAll(".youjula-workbench-root .react-flow__node").length === expected,
    nodesBeforeBatch,
    { timeout: 8000 },
  );

  // Restore Console to collapsed state so subsequent serial scripts (`verify-canvas`) start clean.
  await consoleEl.getByRole("button", { name: "Minimize" }).click();
  await consoleEl.waitFor({ state: "hidden", timeout: 3000 });
  await page.waitForTimeout(450);

  assert.equal(pageErrors.length, 0, `Page errors: ${pageErrors.join("; ")}`);
  assert.equal(consoleErrors.length, 0, `Console errors: ${consoleErrors.join("; ")}`);

  console.log(
    JSON.stringify(
      {
        status: "PASS",
        vaultPath,
        mockGatewayUrl,
        discussionFiles: discFiles,
        screenshots: [shotSettingsPath, shotChatPath, shotExcerptPath, shotC4AssetsPath, shotC4ProjectsPath].map((p) =>
          p.replaceAll("\\", "/"),
        ),
        pageErrors,
        consoleErrors,
      },
      null,
      2,
    ),
  );
} catch (err) {
  try {
    const pages = browser.contexts()[0]?.pages() ?? [];
    const obsidianPage = pages.find((p) => p.url().startsWith("app://obsidian.md/"));
    if (obsidianPage) {
      await obsidianPage.screenshot({
        path: resolve(evidenceDir, "debug-console-failure.png"),
      });
    }
  } catch {}
  throw err;
} finally {
  if (slowResponseTimer) clearTimeout(slowResponseTimer);
  await browser.close();
  await new Promise((r) => mockGateway.close(r));
}
