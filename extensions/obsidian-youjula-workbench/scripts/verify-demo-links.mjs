import assert from "node:assert/strict";

// Runs inside verify-demo's isolated context, which rejects all third-party requests.
export async function verifyDemoLinks(page, url, shot) {
  const start = new URL(url);
  start.searchParams.set("lang", "zh");
  start.searchParams.set("links", "1");
  start.hash = "product-launch";
  await page.goto("about:blank");
  await page.goto(start.href);
  const trigger = page.locator(".yj-demo-links");
  const picker = page.locator(".yj-link-picker");
  const field = picker.locator("input");
  const cards = page.locator(".react-flow__node .card.link");
  const template = art => picker.locator(`button[data-link-sample="${art}"]`);
  const ready = async (card, count) => {
    await card.waitFor();
    await card.locator(".link-gallery img").nth(count - 1).waitFor();
    await page.waitForFunction(({ title, count }) => {
      const node = [...document.querySelectorAll(".react-flow__node .card.link")]
        .find(el => el.querySelector(".link-copy strong")?.textContent === title);
      const images = [...node?.querySelectorAll(".link-gallery img") ?? []];
      return images.length === count && images.every(i => i.naturalWidth > 0) &&
        node.offsetHeight > 260 && node.querySelector(".link-scroll").clientHeight > 200;
    }, { title: await card.locator(".link-copy strong").innerText(), count });
  };
  await cards.first().waitFor();
  await picker.waitFor();
  start.searchParams.delete("links");
  await page.waitForFunction(() => {
    const images = [...document.querySelectorAll(".yj-link-sample-art img")];
    return images.length === 6 && images.every(i => i.naturalWidth > 0);
  });
  await shot("links-gallery");
  await field.fill("https://name:pass@example.org/");
  await field.press("Enter");
  await picker.locator('[role="alert"]').waitFor();
  await template("phases").click();
  await picker.waitFor({ state: "hidden" });
  const moon = cards.filter({ hasText: "一个月亮，四种模样" });
  await ready(moon, 4);
  assert.equal(await moon.locator(".link-footer a").getAttribute("href"), "https://science.nasa.gov/moon/moon-phases/");
  assert.equal(await page.locator('.yj-l1-wrap [title="刷新预览"]:visible').count(), 0);
  await shot("links-phases");

  // Paste into the canvas without changing the system clipboard.
  const href = "https://kyoto.travel/en/?ref=demo#walk";
  await page.locator(".canvas-region .canvas").first().evaluate((el, raw) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", raw);
    el.focus();
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
  }, href);
  const kyoto = cards.filter({ hasText: "京都漫步 · 鸭川两岸" });
  await ready(kyoto, 1);
  assert.equal(await kyoto.locator(".link-footer a").getAttribute("href"), href);
  await trigger.click();
  await field.fill("https://example.org/my-notes#draft");
  await field.press("Enter");
  const bookmark = cards.filter({ hasText: "example.org" });
  await ready(bookmark, 1);
  assert.equal(await bookmark.locator(".link-footer a").getAttribute("href"), "https://example.org/my-notes#draft");
  await page.locator('.yj-l1-wrap [title="修改标题"]').click();
  const edit = page.locator('.yj-l1-drawer [aria-label="链接显示标题"]');
  await edit.fill("试用 · 自定义标题");
  await edit.press("Enter");
  await cards.filter({ hasText: "试用 · 自定义标题" }).waitFor();
  await shot("links-custom");
  await page.locator('.yj-a3-palette [aria-label="链接"]').click();
  const entry = page.locator(".node-dialog.link-entry");
  await entry.getByText(/不会向网站发送请求/).waitFor();
  await entry.locator("input").fill("https://fonts.google.com/specimen/Fraunces");
  await entry.locator("input").press("Enter");
  await ready(cards.filter({ hasText: "海岸咖啡的字标实验" }), 1);
  start.searchParams.set("lang", "en");
  await page.goto(start.href);
  await cards.first().waitFor();
  await trigger.click();
  await template("design-studio").click();
  await ready(cards.filter({ hasText: "Lettering for Coast Coffee" }), 1);
  await shot("links-en");

  const desktop = page.viewportSize();
  await page.setViewportSize({ width: 390, height: 844 });
  await trigger.click();
  await picker.locator(".yj-link-sample-art img").nth(5).waitFor();
  assert.ok(await picker.evaluate(el => el.scrollWidth <= el.clientWidth), "Link gallery overflows the dialog");
  await template("phases").click();
  const narrow = cards.filter({ hasText: "One Moon, four phases" });
  await ready(narrow, 4);
  assert.ok(await narrow.evaluate(el => {
    const rect = el.getBoundingClientRect();
    return rect.left >= 0 && rect.top >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight;
  }), "New link card must be visible after an off-screen placement");
  await shot("links-narrow");
  await page.setViewportSize(desktop);
}
