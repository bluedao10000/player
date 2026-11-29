// Run beside the loopback preview; this check never follows public links.
import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
const { pilot, validate } = createRequire(import.meta.url)(
  "../contract/validate.cjs",
);
const origin = "http://127.0.0.1:5197",
  browsers = [];
try {
  for (const [type, viewport] of [
    [chromium, { width: 1280, height: 800 }],
    [webkit, { width: 390, height: 844 }],
    [chromium, { width: 360, height: 740 }],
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
    await page.locator(".cameraControls summary").click();
    await page.getByRole("button", { name: "向右绕看" }).click();
    await page.waitForFunction((v) => {
      const s = document.querySelector('.pin[data-id="village"]').style;
      return s.left + "," + s.top !== v;
    }, before);
    await page.locator(".cameraControls summary").click();
    await page.getByRole("button", { name: "回到全景" }).click();
    assert.equal(await page.locator('[data-id="lunch-post"]').count(), 0);
    await page.getByRole("button", { name: "切换天气，当前晴日" }).click();
    await page.getByRole("button", { name: "切换天气，当前薄雾" }).waitFor();
    await page.locator('.chips a[href$="training-ground"]').click();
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
    await page.keyboard.press("Escape");
    await page.locator(".detail").waitFor({ state: "detached" });
    await page.waitForFunction(() =>
      document.activeElement?.getAttribute("href")?.endsWith("training-ground"),
    );
    if (viewport.width > 760) {
      const fieldPin = page.locator('.tags [data-id="training-ground"]');
      await fieldPin
        .getByRole("button", { name: "木叶演习场", exact: true })
        .click();
      await page
        .getByRole("heading", { name: "木叶演习场", exact: true })
        .waitFor();
      await page.evaluate(
        () =>
          new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)),
          ),
      );
      const beforeEvent = await fieldPin.evaluate(
        (el) => el.style.left + "," + el.style.top,
      );
      await fieldPin
        .getByRole("button", { name: "读「两枚铃铛」", exact: true })
        .click();
      await page
        .getByRole("heading", { name: "两枚铃铛", exact: true })
        .waitFor();
      await page.waitForFunction((before) => {
        const pin = document.querySelector('.tags [data-id="training-ground"]');
        return (
          pin?.style.left && pin.style.left + "," + pin.style.top !== before
        );
      }, beforeEvent);
      assert.match(
        await page.locator(".detail .readlink").getAttribute("href"),
        /survival-test#passage-two-bells$/,
      );
      await page.goBack();
      await page
        .getByRole("heading", { name: "木叶演习场", exact: true })
        .waitFor();
    }
    await page.getByRole("button", { name: /第5集/ }).click();
    await page
      .locator('.pin[data-id="lunch-post"]')
      .waitFor({ state: "attached" });
    await page
      .getByRole("link", { name: "分享午饭", exact: true })
      .first()
      .click();
    await page.locator(".detail h2").filter({ hasText: "分享午饭" }).waitFor();
    await page.waitForFunction(() => {
      const canvas = document
        .querySelector(".viewport canvas")
        .getBoundingClientRect();
      const sheet = document.querySelector(".detail").getBoundingClientRect();
      return (
        canvas.right <= sheet.left + 0.5 || canvas.bottom <= sheet.top + 0.5
      );
    });
    const dimensions = await page.evaluate(() => {
      const canvas = document
        .querySelector(".viewport canvas")
        .getBoundingClientRect();
      const sheet = document.querySelector(".detail").getBoundingClientRect();
      return {
        width: canvas.width,
        height: canvas.height,
        sheetHeight: sheet.height,
        overlap:
          Math.min(canvas.right, sheet.right) >
            Math.max(canvas.left, sheet.left) + 0.5 &&
          Math.min(canvas.bottom, sheet.bottom) >
            Math.max(canvas.top, sheet.top) + 0.5,
        sheetBottom: sheet.bottom,
        windowHeight: innerHeight,
      };
    });
    console.log(type.name(), viewport.width + "px open sheet", dimensions);
    assert(!dimensions.overlap);
    assert(dimensions.height >= 220);
    assert(dimensions.sheetHeight >= 155);
    assert(dimensions.sheetBottom <= dimensions.windowHeight);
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
    await page.getByRole("button", { name: /第4集/ }).click();
    await page.locator(".chips").getByRole("link", { name: "伊鲁卡" }).click();
    assert.match(await page.locator(".detail").innerText(), /本幕没有位置记录/);
    await page.goto(origin + "/#/world/bells/event/shared-lunch");
    await page.locator(".detail").waitFor({ state: "detached" });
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
  const lost = await browser.newPage({ reducedMotion: "reduce" });
  await lost.goto(origin + "/#/world/lunch/event/shared-lunch");
  await lost.getByRole("button", { name: "回到全景", exact: true }).waitFor();
  await lost
    .locator(".viewport canvas")
    .dispatchEvent("webglcontextlost", { cancelable: true });
  await lost
    .getByRole("heading", { name: "用地图继续逛", exact: true })
    .waitFor();
  assert.equal(await lost.locator(".viewport canvas").count(), 0);
  assert.match(
    await lost.locator(".detail .readlink").getAttribute("href"),
    /#passage-shared-lunch$/,
  );
  await lost.getByRole("button", { name: "重试立体画面", exact: true }).click();
  await lost.getByRole("button", { name: "回到全景", exact: true }).waitFor();
  assert.equal(await lost.locator(".viewport canvas").count(), 1);
  await lost.close();
  console.log(
    "WebGL context loss: keeps selection, disposes canvas, and retries once",
  );

  const variant = JSON.parse(readFileSync(pilot, "utf8"));
  const early = variant.timeStates[0];
  early.id = "before-trial";
  early.label = "第4集 · 公布规则";
  variant.initialStateId = early.id;
  variant.timeStates[1].afterStateId = early.id;
  variant.events.find((event) => event.id === "two-bells").stateId = early.id;
  variant.timeStates.push({
    ...structuredClone(early),
    id: "waiting-at-gate",
    episode: 5,
    label: "第5集 · 尚未分饭",
    afterStateId: early.id,
    eventIds: [],
  });
  for (const hotspot of variant.hotspots) {
    hotspot.stateIds = hotspot.stateIds.map((id) =>
      id === "bells" ? early.id : id,
    );
  }
  validate(variant);
  const branched = await browser.newPage();
  await branched.route("**/contract/naruto-pilot.json*", (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: `export default ${JSON.stringify(variant)};`,
    }),
  );
  await branched.goto(origin + "/#/world/waiting-at-gate/event/team-accepted");
  await branched
    .getByRole("button", { name: "第5集 · 尚未分饭", exact: true })
    .waitFor();
  assert.equal(await branched.locator(".detail").count(), 0);
  assert.equal(
    await branched.locator('.chips a[href$="two-bells"]').count(),
    1,
  );
  assert.equal(
    await branched.locator('.chips a[href$="shared-lunch"]').count(),
    0,
  );
  assert.equal(
    await branched.locator('.chips a[href$="team-accepted"]').count(),
    0,
  );
  await branched.locator('.chips a[href$="two-bells"]').click();
  assert.equal(
    await branched.locator('.detail a[href$="shared-lunch"]').count(),
    0,
  );
  await branched
    .getByRole("button", { name: "第4集 · 公布规则", exact: true })
    .click();
  await branched.waitForURL(/#\/world\/before-trial(?:\/|$)/);
  await branched.close();
  console.log(
    "Opaque state IDs and sibling episode branches preserve lineage visibility",
  );
  const plain = await browser.newContext({ javaScriptEnabled: false });
  const noJS = await plain.newPage();
  await noJS.goto(origin);
  await noJS.getByRole("link", { name: "第 4 集：两枚铃铛" }).waitFor();
  console.log("JavaScript disabled: edition and chapter links OK");
} finally {
  await Promise.all(browsers.map((b) => b.close()));
}
