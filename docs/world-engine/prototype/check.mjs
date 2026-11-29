// Run beside the loopback preview; this check never follows public links.
import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
const origin = "http://127.0.0.1:5197",
  browsers = [];
try {
  for (const [type, viewport] of [
    [chromium, { width: 1280, height: 800 }],
    [webkit, { width: 390, height: 844 }],
  ]) {
    const browser = await type.launch();
    browsers.push(browser);
    const page = await browser.newPage({
      viewport,
      hasTouch: viewport.width < 500,
      reducedMotion: "reduce",
    });
    const errors = [],
      requests = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("request", (r) => requests.push(r.url()));
    await page.goto(origin + "/#/discover");
    await page.getByRole("heading", { name: "发现作品世界" }).waitFor();
    await page.locator(".discoveryHero").click();
    await page.getByRole("heading", { name: "木叶村手帖" }).waitFor();
    assert(!requests.some((u) => u.includes("village.js")));
    await page.getByText("进入村落", { exact: true }).click();
    await page.getByRole("button", { name: "回到全景" }).waitFor();
    await page.waitForFunction(
      () => document.querySelector('.pin[data-id="village"]')?.style.left,
    );
    const anchor = () =>
      page
        .locator('.pin[data-id="village"]')
        .evaluate((el) => el.style.left + "," + el.style.top);
    const before = await anchor();
    await page.getByRole("button", { name: "向右绕看" }).click();
    await page.waitForFunction((v) => {
      const s = document.querySelector('.pin[data-id="village"]').style;
      return s.left + "," + s.top !== v;
    }, before);
    await page.getByRole("button", { name: "回到全景" }).click();
    assert.equal(await page.locator('[data-id="lunch-post"]').count(), 0);
    await page.getByRole("button", { name: "切换天气，当前晴日" }).click();
    await page.getByRole("button", { name: "切换天气，当前薄雾" }).waitFor();
    await page
      .locator('.tags [data-id="training-ground"] button')
      .first()
      .click();
    await page
      .locator(".detail h2")
      .filter({ hasText: "木叶演习场" })
      .waitFor();
    await page
      .locator(".detail")
      .getByRole("link", { name: "鸣人", exact: true })
      .click();
    await page.locator(".detail h2").filter({ hasText: "鸣人" }).waitFor();
    assert((await page.locator(".detail").innerText()).includes("木叶演习场"));
    await page.getByRole("button", { name: "关闭手帖" }).click();
    await page.getByRole("button", { name: /第 5 集/ }).click();
    await page
      .locator('.pin[data-id="lunch-post"]')
      .waitFor({ state: "attached" });
    if (viewport.width > 700)
      await page
        .getByRole("button", { name: "读「分享午饭」", exact: true })
        .click();
    else {
      await page
        .locator(".categories")
        .getByRole("link", { name: "事件" })
        .click();
      await page.locator('.chips a[href$="shared-lunch"]').click();
    }
    await page.locator(".detail h2").filter({ hasText: "分享午饭" }).waitFor();
    assert.match(
      await page.locator(".detail blockquote").first().innerText(),
      /便当分给鸣人/,
    );
    assert.match(
      await page.locator(".detail .readlink").getAttribute("href"),
      /kakashis-decision#passage-shared-lunch$/,
    );
    await page
      .locator(".detail")
      .getByRole("link", { name: "鸣人", exact: true })
      .click();
    assert((await page.locator(".detail").innerText()).includes("木桩边"));
    await page.getByRole("button", { name: /第 4 集/ }).click();
    await page.locator(".chips").getByRole("link", { name: "伊鲁卡" }).click();
    assert.match(await page.locator(".detail").innerText(), /本幕没有位置记录/);
    await page.goto(origin + "/#/world/bells/event/shared-lunch");
    assert.equal(await page.locator(".detail").count(), 0);
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    assert.deepEqual(errors, []);
    assert(
      requests.every((u) => u.startsWith(origin) || u.startsWith("data:")),
    );
    console.log(
      type.name(),
      viewport.width +
        "px: discovery, 3D, camera, pins, weather, cast, chapter link, spoiler gate, archived character OK",
    );
    await page.close();
  }
  const browser = browsers[0],
    page = await browser.newPage();
  await page.addInitScript(() => {
    const orig = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (kind, ...args) {
      return kind.includes("webgl") ? null : orig.call(this, kind, ...args);
    };
  });
  await page.goto(origin + "/#/world/lunch");
  await page.getByText("用地图继续逛").waitFor();
  await page.locator(".categories").getByRole("link", { name: "事件" }).click();
  await page.locator('.chips a[href$="team-accepted"]').click();
  assert.match(
    await page.locator(".detail .readlink").getAttribute("href"),
    /chapter\/kakashis-decision$/,
  );
  console.log("WebGL denied: 2D directory and anchorless chapter link OK");
  const plain = await browser.newContext({ javaScriptEnabled: false });
  const noJS = await plain.newPage();
  await noJS.goto(origin);
  await noJS.getByRole("link", { name: "第 4 集：两枚铃铛" }).waitFor();
  console.log("JavaScript disabled: edition and chapter links OK");
} finally {
  await Promise.all(browsers.map((b) => b.close()));
}
