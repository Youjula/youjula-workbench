// Windows desktop acceptance. The only native window operated on belongs to our fresh profile.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { ensurePluginReadyAndDismissModals } from "./lib/cdp-helpers.mjs";
import { launchIsolatedObsidian, prepareIsolatedVault, stopIsolatedObsidian } from "./lib/isolated-vault-setup.mjs";

assert.ok(process.argv[2] === "--enable-host" && process.platform === "win32");
const pluginRoot = fileURLToPath(new URL("../", import.meta.url));
const base = resolve(pluginRoot, ".local");
await mkdir(base, { recursive: true });
const work = await mkdtemp(resolve(base, "desktop-examples-"));
const vaultDir = resolve(work, "vault"), profileDir = resolve(work, "profile");
await prepareIsolatedVault({ pluginRoot, vaultDir, profileDir, reset: false });
const { pid, cdpUrl } = await launchIsolatedObsidian({ profileDir, port: process.env.YJ_CDP_PORT || "19391" });
let browser, page;
try {
  browser = await chromium.connectOverCDP(cdpUrl);
  const context = browser.contexts()[0];
  page = context.pages().find(p => p.url().startsWith("app://obsidian.md/")) ??
    await context.waitForEvent("page", { timeout: 15000 });
  await page.waitForFunction(() => !!window.app?.vault?.adapter?.basePath);
  assert.equal(await page.evaluate(() => app.vault.adapter.basePath.replaceAll("\\", "/")), vaultDir.replaceAll("\\", "/"));
  const errors = [];
  page.on("pageerror", err => errors.push(err.message));
  assert.ok(Number.isSafeInteger(pid) && pid > 0);
  execFileSync("pwsh.exe", ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", `
    $ErrorActionPreference = "Stop"
    Add-Type -Name Win -Namespace Demo -MemberDefinition '
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hwnd, int cmd);
    [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr hwnd);'
    for ($attempt=0; $attempt -lt 50; $attempt++) {
      $hwnd = (Get-Process -Id ${pid}).MainWindowHandle
      if ($hwnd -ne 0) {
        [void][Demo.Win]::ShowWindow($hwnd, 3)
        if ([Demo.Win]::IsZoomed($hwnd)) { exit 0 }
      }
      Start-Sleep -Milliseconds 200
    }
    throw "Could not maximize the isolated host"
  `], { windowsHide: true });
  await page.waitForFunction(() => innerWidth >= screen.availWidth - 24 && innerHeight >= screen.availHeight - 48);
  await ensurePluginReadyAndDismissModals(page);
  await page.evaluate(() => app.commands.executeCommandById("youjula-workbench:open-youjula-workbench"));
  const root = page.locator(".youjula-workbench-root");
  const shot = filename => root.screenshot({ path: resolve(work, filename + ".png") });
  await root.locator(".yj-empty-guide").waitFor();
  const size = await page.evaluate(() => ({ screen: [screen.width, screen.height], window: [innerWidth, innerHeight],
    dpr: devicePixelRatio, available: [screen.availWidth, screen.availHeight] }));
  console.log("Maximized host", size, "workbench", await root.boundingBox(), work);
  const switchLanguage = async (language) => {
    await root.locator('[data-yj-trigger="settings"]').click();
    await root.locator('[data-language="' + language + '"]').click();
    await root.locator('[data-language="' + language + '"][aria-pressed=true]').waitFor();
    await root.locator('[data-yj-trigger="settings"]').click();
    await page.waitForFunction(lang => app.plugins.plugins["youjula-workbench"].settings.language === lang, language);
  };
  await switchLanguage("zh");
  const button = name => root.getByRole("button", { name, exact: true });
  for (const [key, title] of [["lunar-podcast", "月球来信"], ["product-launch", "新功能上线"],
    ["design-studio", "海岸咖啡品牌"], ["research", "城市夜间照明"], ["travel", "京都三日行"],
    ["lunar-podcast", "月球来信"]]) {
    if (await root.locator(".yj-empty-guide").count() === 0) await button("切换工作台画板").click();
    await button("打开示例画板").click();
    await page.waitForFunction(() => {
      const imgs = [...document.querySelectorAll(".yj-examples img")];
      return imgs.length === 5 && imgs.every(i => i.complete && i.naturalWidth > 0);
    });
    await page.mouse.move(5, 5);
    if (key === "product-launch") await shot("picker");
    await root.locator('[data-example="' + key + '"]').click();
    await root.locator(".yj-a3-board-title").filter({ hasText: title }).waitFor();
    await page.waitForFunction(() => {
      const cover = document.querySelector(".link-gallery img");
      return cover?.complete && cover.naturalWidth > 0 && document.querySelectorAll(".react-flow__edge").length >= 4;
    });
    await page.mouse.move(5, 5);
    await page.waitForTimeout(800);
    await shot(key);
    const geometry = await root.evaluate(root => {
      const canvas = root.getBoundingClientRect();
      const nodes = [...root.querySelectorAll(".react-flow__node")].map(el => el.getBoundingClientRect());
      return { count: nodes.length, zoom: root.querySelector(".yj-nav-zoom").textContent,
        left: Math.round(Math.min(...nodes.map(n => n.left)) - canvas.left),
        right: Math.round(canvas.right - Math.max(...nodes.map(n => n.right))),
        top: Math.round(Math.min(...nodes.map(n => n.top)) - canvas.top),
        bottom: Math.round(canvas.bottom - Math.max(...nodes.map(n => n.bottom))) };
    });
    console.log(key, geometry);
    assert.ok(geometry.count >= 6 && geometry.left >= 70 && geometry.right > 10 && geometry.top >= 54 && geometry.bottom > 40);
    if (key === "lunar-podcast") {
      await page.screenshot({ path: resolve(work, "desktop.png") });
      await page.evaluate(() => app.changeTheme("obsidian"));
      await page.waitForTimeout(520);
      await shot("lunar-dark");
      await page.evaluate(() => app.changeTheme("moonstone"));
    }
  }
  assert.equal(await page.evaluate(() => app.plugins.plugins["youjula-workbench"].store.snapshot().boards.length), 6);
  await switchLanguage("en");
  await button("Canvas settings").waitFor();
  await button("Switch boards").click();
  await button("Explore examples").click();
  await root.locator('[data-example="lunar-podcast"]').click();
  await root.locator(".yj-a3-board-title").filter({ hasText: "Moon Mail" }).waitFor();
  await page.waitForFunction(() => document.querySelector(".link-gallery img")?.naturalWidth > 0);
  await page.mouse.move(8, 9);
  await page.waitForTimeout(850);
  await shot("board-en");
  await page.evaluate(() => app.changeTheme("obsidian"));
  await page.waitForTimeout(800);
  await shot("board-en-dark");
  await button("Canvas settings").click();
  await shot("language-settings");
  await button("Canvas settings").click();
  await page.evaluate(() => {
    app.setting.open();
    app.setting.openTabById("youjula-workbench");
  });
  const dropdown = page.locator(".vertical-tab-content .setting-item").filter({ hasText: "界面语言 / Language" }).locator("select");
  assert.equal(await dropdown.inputValue(), "en");
  await dropdown.selectOption("zh");
  await page.waitForFunction(() => app.plugins.plugins["youjula-workbench"].settings.language === "zh");
  await page.evaluate(() => app.setting.close());
  await button("画布设置").waitFor();
  await button("切换工作台画板").click();
  await button("打开示例画板").click();
  await root.locator('[data-example="lunar-podcast"]').click();
  await root.locator(".yj-a3-board-title").filter({ hasText: "月球来信" }).waitFor();
  assert.equal(await page.evaluate(() => app.plugins.plugins["youjula-workbench"].store.snapshot().boards.length), 7);
  assert.deepEqual(errors, []);
  await writeFile(resolve(base, "last-examples.txt"), work);
} catch (e) {
  await page?.screenshot({path: resolve(work, "error.png")}).catch(() => {});
  console.error(work);
  throw e;
} finally {
  await browser?.close();
  await stopIsolatedObsidian(pid);
}
