/** Exercise a production Next build with a real Postgres cluster and no external credentials. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { cp, mkdtemp, rm, mkdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { Page } from "playwright-core";
import type { Brief, OpsEvent } from "../src/contracts/ops-types";
import { launchBrowser, resolveChromiumPath } from "../src/server/browser";
import { freePort, startPostgres } from "./postgres";
import { isolateDemo } from "./demo-env";

const root = await mkdtemp(join(tmpdir(), "folio-browser-"));
const db = await startPostgres(root);
isolateDemo(root, db.url);
const port = await freePort();
const origin = "http://127.0.0.1:" + port;
const password = randomBytes(24).toString("hex");
process.env.OPS_ACCESS_TOKEN = password;
process.env.METRICS_TOKEN = randomBytes(24).toString("hex");
process.env.CRON_SECRET = randomBytes(24).toString("hex");
process.env.OPS_METRICS_CRON_SECRET = randomBytes(24).toString("hex");
delete process.env.COMPANION_COVERAGE_MANIFEST_URL;
const { migrate, pool } = await import("../src/server/db/postgres");
const artifacts = ".local/browser";
await mkdir(artifacts, { recursive: true });

declare global { interface Window { chatBodies: Promise<string>[] } }

async function exercise(page: Page) {
  // Chromium omits SSE bodies from its network inspector. Read a clone of the real stream in the page.
  await page.addInitScript(() => {
    const nativeFetch = window.fetch.bind(window);
    const bodies: Promise<string>[] = window.chatBodies = [];
    window.fetch = async (...args) => {
      const response = await nativeFetch(...args);
      if (response.url === location.origin + "/api/chat") bodies.push(response.clone().text());
      return response;
    };
  });
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  page.setDefaultTimeout(20_000);
  const get = (id: string) => page.locator('[data-testid="' + id + '"]:visible').first();
  async function capture(name: string) {
    await page.waitForTimeout(name === "insights" ? 900 : 300);
    console.info("Verified view", name);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), name + " overflows");
    await page.screenshot({ path: join(artifacts, name + ".png") });
  }
  async function readBrief(): Promise<Brief> {
    const response = await page.request.get(origin + "/api/brief");
    assert.equal(response.status(), 200);
    return response.json();
  }
  async function send(text: string) {
    await get("prompt-input").fill(text);
    return chatAction(() => get("prompt-send").click());
  }
  async function chatAction(trigger: () => Promise<void>) {
    const response = page.waitForResponse(r => r.url() === origin + "/api/chat");
    await trigger();
    const output = await response;
    assert.equal(output.status(), 200);
    assert.match(output.headers()["content-type"], /^text\/event-stream/);
    assert.equal(output.headers()["x-accel-buffering"], "no");
    assert.match(output.headers()["cache-control"], /no-transform/);
    await page.waitForFunction(() => window.chatBodies.length > 0);
    const raw = await page.evaluate(() => window.chatBodies.shift()!);
    const events = raw.split(/\r?\n/).filter(line => line.startsWith("data:"))
      .map(line => JSON.parse(line.slice(5)) as OpsEvent);
    assert.deepEqual(events.filter(e => e.type === "error"), []);
    assert.equal(events[0]?.type, "session");
    assert.equal(events.at(-1)?.type, "done");
    assert.equal(events.filter(e => e.type === "done").length, 1);
    assert(events.some(e => e.type === "text_delta"));
    await get("prompt-send").waitFor();
    return events;
  }
  async function save(button: string) {
    const response = page.waitForResponse(r => r.url() === origin + "/api/packs");
    await get(button).click();
    assert.equal((await response).status(), 200);
  }
  await page.goto(origin);
  const crossSite = await page.request.post(origin + "/api/packs", { data: {}, headers: { Origin: "https://example.org" } });
  assert.equal(crossSite.status(), 403);
  const cron = (token: string) => fetch(origin + "/api/internal/cron", {
    method: "POST", headers: { Authorization: "Bearer " + token },
  });
  assert.equal((await cron(process.env.METRICS_TOKEN!)).status, 401);
  assert.equal((await cron(process.env.CRON_SECRET!)).status, 401);
  assert((await cron(process.env.OPS_METRICS_CRON_SECRET!)).ok);
  await page.getByRole("link", { name: /核对伴随角色/ }).click();
  await page.getByText(/核对清单共 0 个角色/).waitFor();
  await page.getByRole("link", { name: /返回 Folio Ops 工作台/ }).click();
  await get("brief-episode").waitFor();
  const before = await readBrief();
  assert(before.demo && before.episodes.length > 0);
  assert.match(await page.locator(".ops-brief-funnel").innerText(), /118/);
  await get("text-model").waitFor();
  assert.equal(await get("text-model").inputValue(), "demo/standard");
  assert.equal(await get("image-model").inputValue(), "demo/poster");
  assert.doesNotMatch(await page.locator(".ops-models").first().innerText(), /Gemini|OpenAI/i);
  await get("prompt-input").fill("我的草稿");
  await get("text-model").selectOption("demo/fast");
  assert.equal(await get("prompt-input").inputValue(), "我的草稿");
  await get("prompt-input").fill("");
  await page.reload();
  assert.equal(await get("text-model").inputValue(), "demo/fast");
  await capture("morning");
  await get("theme-toggle").click();
  assert(await page.locator("html.dark").count());
  await capture("morning-dark");
  await get("theme-toggle").click();
  const sample = await (await import("sharp")).default({ create: { width: 240, height: 320, channels: 3, background: "#345" } }).png().toBuffer();
  const uploadDone = page.waitForResponse(r => r.url() === origin + "/api/references" && r.request().method() === "POST");
  await page.locator('[data-testid="attach-image-input"]').first().setInputFiles({ name: "ref.png", mimeType: "image/png", buffer: sample });
  assert.equal((await uploadDone).status(), 201);
  await get("attached-image").waitFor();
  await get("prompt-input").fill("@");
  await page.getByRole("option", { name: /猫猫/ }).first().click();
  assert.equal(await get("text-model").inputValue(), "demo/fast");
  const created = await send("画一张夜宴海报，提升开聊转化率");
  assert(created.some(e => e.type === "tool" && e.tool === "generate_creative_meme" && e.phase === "end"));
  const session = created.find(e => e.type === "session");
  assert.equal(session?.model, "demo/fast");
  await get("pack-canvas").waitFor();
  const [pack] = (await readBrief()).packs;
  assert.equal(pack.status, "DRAFT");
  assert.equal(pack.selectedProvider, "openai");
  assert.equal(pack.visualStyle, "free");
  const copy = pack.assets.find(asset => asset.slot === "social_copy");
  assert(copy?.copyTitle && copy.copyBody);
  assert(!/[\r\n]/.test(copy.copyTitle) && [...copy.copyTitle].length <= 20);
  assert([...copy.copyBody].length <= 90);
  assert.equal(pack.piSessionId, session?.sessionId);
  const link = new URL(pack.link.targetUrl);
  assert.equal(link.pathname, "/work/" + pack.workSlug);
  assert.equal(link.searchParams.get("explore"), "1");
  assert.equal(link.searchParams.get("chapter"), pack.chapterSlug);
  assert.equal(link.searchParams.get("prompt"), pack.hookPrompt);
  assert.equal(link.searchParams.get("utm_content"), pack.id);
  assert.equal(link.searchParams.get("utm_source"), pack.link.channel);
  assert.equal(link.searchParams.get("utm_campaign"), pack.link.utmCampaign);
  for (const image of pack.assets.filter(a => a.mediaUrl)) {
    const bytes = await (await page.request.get(origin + image.mediaUrl)).body();
    const w = bytes.readUInt32BE(16), h = bytes.readUInt32BE(20);
    assert.equal(w * 4, h * 3);
    if (image.slot === "slide_2_chat") assert.deepEqual([w, h], [1080, 1440]);
  }
  await capture("studio");
  for (const id of ["poster-primary", "poster-alternate"]) {
    await get(id).click();
    const viewer = get("poster-lightbox");
    await viewer.waitFor();
    await viewer.locator("img").evaluate((img: HTMLImageElement) => img.decode());
    assert.equal(await viewer.locator("img").getAttribute("src"),
      pack.assets.find(a => a.slot === (id === "poster-primary" ? "slide_1_meme" : "slide_2_chat"))?.mediaUrl);
    await get("lightbox-zoom-in").click();
    assert.match(await viewer.innerText(), /150%/);
    if (id === "poster-primary") {
      await capture("lightbox");
      await page.keyboard.press("Escape");
    } else await get("lightbox-close").click();
    await viewer.waitFor({ state: "hidden" });
  }
  // Export directly from the new draft, before any status change.
  const downloaded = page.waitForEvent("download");
  await get("draft-export").click();
  const file = await downloaded;
  assert.match(file.suggestedFilename(), /\.zip$/);
  const zip = await readFile(await file.path());
  assert.equal(zip.readUInt32LE(0), 0x04034b50);
  assert.equal(zip.readUInt16LE(zip.length - 12), 4);
  for (const name of ["01-引流梗图.png", "02-站内试聊.png", "发布文案.txt", "试聊链接.txt", pack.link.targetUrl]) {
    assert(zip.includes(Buffer.from(name)));
  }
  assert.equal((await readBrief()).packs[0].status, "DRAFT");
  await save("finalize-pack");
  assert.equal((await readBrief()).packs[0].status, "APPROVED");
  await get("finalize-pack").waitFor({ state: "hidden" });
  const url = "https://example.org/posts/banquet";
  await get("publish-url").fill(url);
  await save("publish-pack");
  const published = (await readBrief()).packs[0];
  assert.equal(published.status, "PUBLISHED");
  assert.equal(published.link.externalPostUrl, url);
  const row = { utmContent: pack.id, syncedAt: new Date().toISOString(), clicks: 120, guestTurn1Users: 72, guestTurn2Users: 48, registeredUsers: 12 };
  const metrics = await fetch(origin + "/api/metrics", {
    method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + process.env.METRICS_TOKEN },
    body: JSON.stringify({ rows: [row] }),
  });
  assert(metrics.ok);
  assert.equal((await readBrief()).packs[0].link.guestTurn2Users, 48);
  await get("mode-gallery").click();
  await get("gallery-grid").waitFor();
  await send("/assets");
  await get("gallery-card").waitFor();
  await get("gallery-grid").getByText(/^60(?:\.0)?%$/).first().waitFor();
  assert.match(await get("gallery-grid").innerText(), /poster/);
  await capture("gallery");
  await get("gallery-view-table").click();
  await get("gallery-table").waitFor();
  assert.match(await get("gallery-table").innerText(), /药屋/);
  await capture("gallery-table");
  await get("gallery-view-grid").click();
  await get("mode-insights").click();
  await send("/funnel");
  await get("insights").waitFor();
  await capture("insights");
  await get("mode-studio").click();
  await get("text-model").selectOption("demo/standard");
  const body = page.locator(".ops-copy-text").first();
  await body.evaluate(node => {
    const range = new Range();
    range.selectNodeContents(node);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
  });
  await chatAction(() => page.getByRole("button", { name: "润色所选文案" }).click());

  await get("prompt-send").waitFor();
  const latest = (await readBrief()).packs;
  assert.equal(latest[0].selectedModel, "demo/standard");
  assert.notEqual(latest[0].id, pack.id);
  assert.notEqual(latest[0].assets.find(a => a.slot === "social_copy")?.copyBody,
    pack.assets.find(a => a.slot === "social_copy")?.copyBody);
  assert.equal(latest.find(p => p.id === pack.id)?.status, "PUBLISHED");
  async function cover(pack: Brief["packs"][number]) {
    const path = pack.assets.find(asset => asset.slot === "slide_1_meme")?.mediaUrl;
    assert(path);
    const response = await page.request.get(origin + path);
    assert.equal(response.status(), 200);
    return response.body();
  }
  let source = latest[0];
  for (const instruction of ["/edit 增强海报的电影光影，拉开主光和背景层次", "/edit 改成冷蓝色夜宴氛围"]) {
    const edited = await send(instruction);
    assert(edited.some(e => e.type === "tool" && e.tool === "edit_creative_meme" && e.phase === "end"));
    const next = (await readBrief()).packs[0];
    assert.notEqual(next.id, source.id);
    assert.equal(next.selectedModel, "demo/standard + demo/poster");
    assert.equal(next.visualStyle, pack.visualStyle);
    assert.equal(next.assets.find(a => a.slot === "slide_2_chat")?.mediaUrl,
      source.assets.find(a => a.slot === "slide_2_chat")?.mediaUrl);
    assert(!(await cover(next)).equals(await cover(source)));
    source = next;
  }
  for (const model of ["demo/fast", "demo/standard"]) {
    await get("text-model").selectOption(model);
    const rerun = await chatAction(() => get("regenerate-current").click());
    assert(rerun.some(e => e.type === "session" && e.model === model && e.sessionId === pack.piSessionId));
    assert(rerun.some(e => e.type === "tool" && e.tool === "generate_creative_meme" && e.phase === "end"));
    const { packs } = await readBrief();
    const next = packs[0];
    assert.equal(next.selectedModel, model + " + demo/poster");
    assert.equal(next.status, "DRAFT");
    assert.equal(next.link.utmContent, next.id);
    assert.notEqual(next.id, source.id);
    assert(!(await cover(next)).equals(await cover(source)), "a regenerated cover should be a new visual variant");
    assert.equal(next.link.channel, source.link.channel);
    assert.equal(next.workSlug, source.workSlug);
    assert.equal(next.chapterSlug, source.chapterSlug);
    assert.equal(next.characterSlug, source.characterSlug);
    assert.equal(next.hookPrompt, source.hookPrompt);
    assert.deepEqual(packs.find(p => p.id === source.id), source);
    assert.equal(await get("text-model").inputValue(), model);
    source = next;
  }
  await get("publish-url").fill("https://example.org/posts/second");
  await save("publish-pack");
  assert.equal((await readBrief()).packs[0].status, "PUBLISHED");
  await get("mode-gallery").click();
  await send("/gallery");
  await capture("gallery-collection");
  await get("mode-studio").click();
  await page.setViewportSize({ width: 390, height: 844 });
  await capture("mobile-studio");
  await page.getByRole("button", { name: "画布", exact: true }).click();
  await get("slide-2").waitFor();
  await capture("mobile-canvas");
  await get("poster-primary").click();
  await get("poster-lightbox").waitFor();
  await get("lightbox-close").click();
  await get("mode-insights").click();
  await capture("mobile-insights");
  const snapshot = {
    text: ["gpt-6.3-astra", "gpt-6.2-astra", "gpt-6.2-sol", "gpt-6.1-terra", "gpt-6.1-sol",
      "gpt-6-astra", "gpt-6-sol", "gpt-6-luna", "gpt-5.6-luna"].map(id => ({
        id: "codex/" + id, label: id.replace(/^gpt/, "GPT").replace(/-([a-z])/, (_, c) => "-" + c.toUpperCase()),
      })),
    image: [{ id: "codex/gpt-image-2", label: "GPT-Image 2" }],
    defaults: { text: "codex/gpt-6-luna", image: "codex/gpt-image-2" },
  };
  await get("prompt-input").fill("保留这条复盘草稿");
  let unavailable = true;
  await page.route("**/api/models*", route => unavailable ? route.fulfill({ status: 503 }) : route.fulfill({ json: snapshot }));
  await page.getByRole("button", { name: "刷新模型列表" }).click();
  await page.getByText("无法读取模型 · 重试").waitFor();
  assert(await get("prompt-send").isDisabled());
  unavailable = false;
  await page.getByText("无法读取模型 · 重试").click();
  await get("text-model").selectOption("codex/gpt-6.3-astra");
  assert.equal(await get("prompt-input").inputValue(), "保留这条复盘草稿");
  await get("prompt-input").fill("");
  assert.equal((await get("text-model").boundingBox())?.y, (await get("image-model").boundingBox())?.y);
  await capture("mobile-magpie");
  await page.setViewportSize({ width: 1440, height: 950 });
  await capture("desktop-magpie");
  await page.setViewportSize({ width: 390, height: 844 });
  await get("mode-gallery").click();
  await get("gallery-grid").waitFor();
  await capture("mobile-gallery");
  await get("gallery-view-table").click();
  await get("gallery-table").waitFor();
  await capture("mobile-table");
  await get("mode-morning").click();
  await capture("mobile");
  await page.unroute("**/api/models*");
  const decisions: {action:string;items:{chapter:string}[]}[]=[];
  await page.route("**/api/newsroom", route => {
    if(route.request().method()==="POST"){
      decisions.push(route.request().postDataJSON());
      return route.fulfill({json:{ok:true}});
    }
    return route.fulfill({json:{
    policy:{paused:true,calls:0,daily_calls:20,images:0,daily_images:20}, history:[],
    rows:Array.from({length:17},(_,i)=>({work:"demo",chapter:String(i),series:"测试",episode:i+1,
      stage:i===0?"verified":"decision",issue:i<4?"editor:核对正文":"visual:检查配图",version:1,metrics:{}})),
  }}); });
  await page.reload();
  await get("brief-episode").waitFor();
  // The Harness panel also uses .newsroom and .edition-row for its task families.
  await page.getByTestId("harness-desk").waitFor();
  const newsroom = page.locator(".newsroom").filter({has:page.getByLabel("内容筛选")});
  const editions = newsroom.locator(".edition-row");
  await editions.first().waitFor();
  assert.equal(await editions.count(),5);
  await page.getByRole("button",{name:/再显示 10 集/}).click();
  assert.equal(await editions.count(),15);
  assert(await newsroom.locator("details").first().evaluate(el => el.clientHeight >= el.scrollHeight));
  await page.getByLabel("内容筛选").selectOption("verified");
  assert.equal(await editions.count(),1);
  await page.getByLabel("内容筛选").selectOption("all");
  assert.equal(await editions.count(),5);
  await page.getByLabel("内容筛选").selectOption("issue:文稿审核");
  assert.equal(await editions.count(),3);
  await newsroom.getByText("全选可处理项",{exact:false}).click();
  await newsroom.getByText("已选 3 集").waitFor();
  await page.getByLabel("内容筛选").selectOption("all");
  assert.equal(await newsroom.locator("input:checked").count(),0);
  await newsroom.getByText("全选可处理项", {exact:false}).click();
  await newsroom.getByRole("checkbox").first().uncheck();
  await newsroom.locator("summary").first().evaluate(el=>el.scrollIntoView({block:"start"}));
  await capture("newsroom-multi");
  page.once("dialog", dialog=>dialog.accept());
  await newsroom.getByText("批量暂缓").click();
  await newsroom.getByText("已暂缓 15 集").waitFor();
  assert.equal(decisions[0].action,"defer");
  assert.equal(decisions[0].items.length,15);
  assert(decisions[0].items.every(item=>!["0","1"].includes(item.chapter)));
  await newsroom.getByText("全选可处理项",{exact:false}).click();
  page.once("dialog",dialog=>dialog.accept());
  await newsroom.getByText("批量重新制作").click();
  await newsroom.getByText("16 集已加入制作队列").waitFor();
  assert.equal(decisions[1].action,"retry");
  await page.locator(".ops-content-scroll").first().evaluate(el=>el.scrollTop=0);
  const desk = page.getByRole("region", { name: "批量创作" });
  await desk.getByRole("button", {name:"演示归组"}).click();
  await desk.getByRole("button", {name:"只选推荐"}).click();
  const topics = desk.locator(".batch-topic input");
  assert(await topics.count() >= 2);
  const actions = desk.locator(".batch-generate");
  const scroll = page.locator(".ops-content-scroll").filter({has:desk});
  await desk.getByRole("button",{name:"清空"}).click();
  await topics.first().check();
  for (const size of [{width:1440,height:760},{width:390,height:720}]) {
    await page.setViewportSize(size);
    await scroll.evaluate(el => { el.scrollTop = 0; });
    assert.equal(await desk.locator(".batch-list").first().evaluate(el => el.clientHeight >= el.scrollHeight),true);
    assert(await actions.getByText("已选 1 集").isVisible());
    await capture("batch-selection-"+size.width);
    assert(await actions.evaluate(el => {
      const rect = el.getBoundingClientRect();
      const parent = el.closest(".ops-content-scroll")!;
      return rect.bottom <= parent.getBoundingClientRect().bottom + 1 && rect.top > 0
        && parent.scrollWidth <= parent.clientWidth && el.contains(document.elementFromPoint(rect.x+20,rect.y+20));
    }));

  }
  await page.getByRole("button",{name:"展开创作输入框与模型设置"}).click();
  assert(await get("prompt-input").isVisible());
  await page.getByRole("button",{name:"收起输入框"}).click();
  await topics.last().scrollIntoViewIfNeeded();
  await topics.last().check();
  await page.setViewportSize({width:390,height:844});
  for(let i=1;i<await topics.count();i++) await topics.nth(i).uncheck();
  const batchBefore = (await readBrief()).packs;
  await desk.getByRole("button", {name:"生成 2 版草稿"}).click();
  await desk.getByRole("status").filter({hasText:/已加入后台队列/}).waitFor();
  await page.reload();
  await desk.getByTestId("batch-review").click();
  await desk.getByText(/AI 质检 90 分/).nth(1).waitFor({timeout:60000});
  const made=(await readBrief()).packs.filter(p=>!batchBefore.some(old=>old.id===p.id));
  assert.equal(made.length,2);
  assert.equal(new Set(made.map(p=>p.title)).size,2);
  assert(made.every(p=>p.status==="DRAFT" && !p.publishedAt));
  const group = desk.locator("section").filter({hasText:"角色与剧情"}).first();
  await group.locator("input").first().check();
  await group.locator("article input").last().uncheck();
  await capture("batch-mobile");
  await group.getByRole("button",{name:"通过 1 版"}).click();
  await desk.getByRole("status").filter({hasText:/已通过 1 版/}).waitFor();
  await group.locator("input").first().check();
  await group.getByRole("button",{name:"退回 1 版"}).click();
  await desk.getByLabel("修改意见").fill("改成线索式标题");
  await desk.getByRole("button",{name:"确认退回"}).click();
  await desk.getByRole("status").filter({hasText:/已退回 1 版/}).waitFor();
  const final=(await readBrief()).packs.filter(p=>made.some(m=>m.id===p.id));
  assert.deepEqual(final.map(p=>p.status).sort(),["APPROVED","RETURNED"]);
  assert(final.every(p=>!p.publishedAt));
  await desk.getByTestId("batch-returned").click();
  await desk.getByText(/退回意见.*改成线索式标题/).waitFor();
  await desk.getByRole("button",{name:"按意见返工"}).click();
  await desk.getByText(/返工稿.*改成线索式标题/).waitFor({timeout:60000});
  assert.equal((await readBrief()).packs.length,batchBefore.length+3);
  await group.getByRole("button",{name:"重新生成"}).first().click();
  await group.locator("article").nth(1).waitFor({timeout:60000});
  const regenerated=await readBrief();
  assert.equal(regenerated.packs.length,batchBefore.length+4);
  assert.equal(regenerated.packs[0].status,"DRAFT");
  await group.getByRole("button",{name:"修改"}).first().click();
  await get("slide-2").waitFor();
  console.info("PASS · grouping / exceptions / two variants / review / return without publishing");
  assert.deepEqual(errors, []);
}

try {
  await migrate();
  const { installDemoSnapshot } = await import("./demo-snapshot");
  await installDemoSnapshot(db.url);
  await cp(".next/static", ".next/standalone/.next/static", { recursive: true });
  for(const name of ["batch-loop.cjs","start-batch.cjs"])await cp("scripts/"+name,".next/standalone/"+name);
  const next = spawn(process.execPath, [".next/standalone/start-batch.cjs"], {
    stdio: "inherit",
    env: { ...process.env, HOSTNAME: "127.0.0.1", PORT: String(port), OPS_ORIGIN: origin,
      OPS_APP_ROOT: process.cwd(), CHROMIUM_PATH: await resolveChromiumPath() },
  });
  const exited = once(next, "exit");
  try {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (next.exitCode !== null) throw Error("Next start failed");
      const res = await fetch(origin + "/api/brief").catch(() => undefined);
      if (res) { assert.equal(res.status, 401); break; }
      await delay(150);
    }
    const browser = await launchBrowser();
    try {
      const page = await browser.newPage({ viewport: { width: 1440, height: 950 }, httpCredentials: { username: "ops", password, origin } });
      try { await exercise(page); }
      catch (error) {
        await page.screenshot({ path: join(artifacts, "failure.png") });
        throw error;
      }
      console.info("PASS · Next / Pi SSE / composition / zoom / ZIP / edits / gallery / publishing / metrics / cron");
    } finally { await browser.close(); }
  } finally {
    next.kill("SIGTERM");
    await exited;
  }
} finally {
  await pool.end();
  await db.stop();
  await rm(root, { recursive: true, force: true });
}
