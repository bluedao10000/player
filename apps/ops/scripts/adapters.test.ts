import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { getHooks, roleplayReply, weeklyEpisodes } from "../src/server/pi/knowledge";
import { creativePicture, renderChat } from "../src/server/pi/media";
import { OpsError } from "../src/server/pi/config";

const signal = new AbortController().signal;
const prompt = "两人隔桌对望，前景是发簪。";
const sentinel = randomUUID();

test("image generation and editing stay on the selected provider, including after a failure", async (t) => {
  Object.assign(process.env, {
    OPS_DEMO: "0", GEMINI_API_KEY: randomUUID(), OPENAI_API_KEY: randomUUID(),
    OPS_OPENAI_IMAGE_MODEL: "gpt-image-2", OPS_GEMINI_IMAGE_MODEL: "gemini-nano-banana-3",
  });
  const png = await sharp({ create: {width: 192, height: 256, channels: 3, background: "#234"} }).png().toBuffer();
  const data = png.toString("base64");
  const requests: Request[] = [];
  t.mock.method(console, "error", () => {});
  let shouldFail = false;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const request = new Request(url, init);
    requests.push(request);
    if (shouldFail) return new Response(sentinel, { status: 503 });
    return Response.json(request.url.includes("googleapis.com") ? {
      candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/png", data } }] } }],
    } : { data: [{ b64_json: data }] });
  });
  for (const provider of ["gemini", "openai"] as const) {
    for (const images of [[], [png, png]]) {
      const result = await creativePicture({ provider, prompt, images, signal });
      assert.equal((await sharp(result).metadata()).width, 192);
      assert.equal(requests.length, 1);
      const req = requests.pop()!;
      assert.equal(req.method, "POST");
      if (provider === "gemini") {
        assert.equal(req.url, "https://generativelanguage.googleapis.com/v1beta/models/gemini-nano-banana-3:generateContent");
        assert.equal(req.headers.get("x-goog-api-key"), process.env.GEMINI_API_KEY);
        assert(!req.headers.has("authorization"));
        const body = await req.json();
        assert.deepEqual(body, {
          contents: [{ role: "user", parts: [
            ...images.map(() => ({ inlineData: { mimeType: "image/png", data } })), { text: prompt },
          ] }],
          generationConfig: {
            responseModalities: ["IMAGE"],
            thinkingConfig: { thinkingLevel: "HIGH", includeThoughts: false },
            imageConfig: { aspectRatio: "3:4", imageSize: "2K" },
          },
        });
      } else {
        assert.equal(req.headers.get("authorization"), "Bearer " + process.env.OPENAI_API_KEY);
        assert(!req.headers.has("x-goog-api-key"));
        if (images.length) {
          assert.equal(req.url, "https://api.openai.com/v1/images/edits");
          const form = await req.formData();
          assert.equal(form.get("model"), "gpt-image-2");
          assert.equal(form.get("prompt"), prompt);
          assert.equal(form.get("size"), "1536x2048");
          assert.equal(form.get("quality"), "high");
          assert.equal(form.get("output_format"), "png");
          assert.equal(form.getAll("image[]").length, images.length);
        } else {
          assert.equal(req.url, "https://api.openai.com/v1/images/generations");
          const body = await req.json();
          assert.deepEqual(body, { prompt, model: "gpt-image-2", size: "1536x2048", quality: "high", output_format: "png" });
        }
      }
    }
    shouldFail = true;
    await assert.rejects(creativePicture({ provider, prompt, images: [], signal }),
      (error: Error) => !error.message.includes(sentinel));
    assert.equal(requests.length, 1, "no retry through a different provider");
    requests.length = 0;
    shouldFail = false;
  }
});

test("published knowledge and the rehearsal bridge use distinct credentials and omit private scene notes", async (t) => {
  Object.assign(process.env, {
    OPS_DEMO: "0", CONTENT_API_URL: "https://content.example", CONTENT_ROLEPLAY_TOKEN: randomUUID(),
    FOLIO_PREVIEW_URL: "https://rehearsal.example/turn", FOLIO_PREVIEW_TOKEN: randomUUID(),
  });
  let turn: Record<string, unknown> = {answer:"你看看落款。", mood:"guarded", cue:" 把信封翻了个面 "};
  const work = "tidepost", chapter = "episode-1", question = "你为什么把信交给我？";
  const airedAt = "2026-01-01T00:00:00Z";
  const requests: Request[] = [];
  t.mock.method(globalThis, "fetch", async (url: URL, init: RequestInit) => {
    const request = new Request(url, init);
    requests.push(request);
    const path = new URL(request.url).pathname;
    if (path.endsWith("/weekly-updates")) return Response.json({ items: [
      {work, chapter, workName: "潮汐邮局", episode: 1, airedAt, status: "aired"},
      {work, chapter: "later", workName: "潮汐邮局", episode: 2, airedAt, status: "scheduled"},
      {work: "night-train", workName: "夜班车", status: "scheduled"},
      {work: "invalid/slug", workName: "无效作品", status: "scheduled"},
    ] });
    if (path.endsWith("/chapters/" + chapter)) return Response.json({ work: { title: "潮汐邮局" }, chapter: {slug:chapter, title: "来信", episode:1}, blocks: [{text:"邮差退回了一封信。"}] });
    if (path.endsWith("/episodes/" + chapter + "/roleplay")) return Response.json({
      work, chapter, episode: 1, regions: {cn: airedAt},
      scenes: [{id:"letter", character:"postman", characterName:"邮差", prompt:question, knowledge:[{text:sentinel}]}],
      editorial:{commentary:[{sceneId:"letter", hook:"信封的字迹", question, setup:"明明投递了两次。"}]},
    });
    if (path === "/turn") return Response.json({session:{state:{turns:[turn]}}});
    return new Response(null, {status:404});
  });
  const brief = await weeklyEpisodes(signal);
  assert.equal(brief.episodes.length, 1);
  assert.deepEqual(brief.works, [
    { workSlug: work, workTitle: "潮汐邮局" },
    { workSlug: "night-train", workTitle: "夜班车" },
  ]);
  const hooks = await getHooks(brief.episodes[0], signal);
  assert.equal(hooks.question, question);
  assert(!JSON.stringify([brief, hooks]).includes(sentinel));
  const acted = await roleplayReply(hooks, question, signal);
  assert.deepEqual(acted, {answer:"你看看落款。", cue:"把信封翻了个面", mood:"guarded"});
  turn = { answer:acted.answer, mood:"constructor", cue:" " };
  const plain = await roleplayReply(hooks, question, signal);
  assert.deepEqual(plain, {answer:acted.answer, mood:undefined, cue:undefined});
  turn = {answer:"   ", mood:"warm"};
  await assert.rejects(roleplayReply(hooks, question, signal), /没有返回对话正文/);
  for (const req of requests) {
    if (req.url.includes("/roleplay")) {
      assert.equal(req.headers.get("authorization"), "Bearer " + process.env.CONTENT_ROLEPLAY_TOKEN);
    } else if (req.url.startsWith("https://rehearsal.example")) {
      assert.equal(req.headers.get("authorization"), "Bearer " + process.env.FOLIO_PREVIEW_TOKEN);
      const body = await req.json();
      assert.equal(body.turns[0].text, question);
      assert.equal(body.turns[0].action, "speak");
      assert.equal(body.sceneId, "letter");
    } else assert(!req.headers.has("authorization"));
  }
});

test("trial PNG keeps the footer fixed with optional acting and long dialogue", async () => {
  const {demoEpisodes, demoReplies} = await import("../src/server/pi/fixtures");
  const hooks = demoEpisodes[0];
  const {answer, mood, cue} = demoReplies[hooks.workSlug];
  assert(cue && !answer.includes(cue));
  const next = "他一夸，你还摘不摘？";
  const plain = await renderChat(hooks, hooks.question, {answer}, signal, next);
  const toned = await renderChat(hooks, hooks.question, {answer,mood}, signal, next);
  const acted = await renderChat(hooks, hooks.question, {answer,mood,cue}, signal, next);
  const long = await renderChat(hooks, "问".repeat(600), {answer:"答".repeat(2000),mood:"sharp",cue:"看".repeat(120)}, signal, next);
  const footer = (png: Buffer) => sharp(png).extract({top:1070,left:0,width:1080,height:370}).raw().toBuffer();
  for (const png of [plain,toned,acted,long]) {
    const {format,width,height} = await sharp(png).metadata();
    assert.deepEqual([format,width,height],["png",1080,1440]);
    assert((await footer(plain)).equals(await footer(png)));
  }
  assert(!plain.equals(toned));
  assert(!toned.equals(acted));
});

test("weeklyEpisodes falls back to latest-updates and published worlds, preserves partial timeout results, and flags missing roleplay token", async (t) => {
  const token = randomUUID();
  Object.assign(process.env, {
    OPS_DEMO: "0", CONTENT_API_URL: "https://content.example", CONTENT_ROLEPLAY_TOKEN: token,
  });
  const enchanterAired = "2026-12-15T15:35:25Z";
  t.mock.method(globalThis, "fetch", async (url: URL, init: RequestInit) => {
    const req = new Request(url, init);
    const { pathname } = new URL(req.url);
    if (pathname.endsWith("/weekly-updates")) return Response.json({ items: [] });
    if (pathname.endsWith("/latest-updates")) return Response.json({ items: [
      { work: "enchanter-second-life-tv-2026", chapter: "episode-11", workName: "被放逐的作弊赋予魔术师享受随心所欲的第二人生。", episode: 11, airedAt: enchanterAired, status: "aired" },
    ] });
    if (pathname.endsWith("/worlds")) return Response.json({ items: [
      { slug: "enchanter-second-life-tv-2026", title: "被放逐的作弊赋予魔术师享受随心所欲的第二人生。" },
      { slug: "apothecary-diaries-s3-2026", title: "药屋少女的呢喃" },
    ] });
    if (pathname.endsWith("/worlds/apothecary-diaries-s3-2026")) return Response.json({
      chapters: [{ slug: "episode-11", episode: 11, read_state: "readable" }],
    });
    if (pathname.endsWith("/worlds/enchanter-second-life-tv-2026/chapters/episode-11")) return Response.json({
      work: { title: "被放逐的作弊赋予魔术师享受随心所欲的第二人生。" },
      chapter: { slug: "episode-11", episode: 11, title: "玛蒂娜重新走出家门", edition_hook: "玛蒂娜因冒称A级冒险者而躲进家中。", edition_question: "莉莉准备了什么作战计划？" },
      blocks: [], scenes: [],
    });
    if (pathname.endsWith("/worlds/enchanter-second-life-tv-2026/episodes/episode-11/roleplay")) {
      if (req.headers.get("authorization") !== "Bearer " + token) return new Response(null, { status: 404 });
      return Response.json({
        work: "enchanter-second-life-tv-2026", chapter: "episode-11", episode: 11,
        regions: { cn: enchanterAired },
        scenes: [{ id: "episode-conversation", character: "cast-rein", characterName: "雷恩", prompt: "玛蒂娜为何躲在家里？" }],
        editorial: {},
      });
    }
    if (pathname.endsWith("/worlds/apothecary-diaries-s3-2026/chapters/episode-11")) return Response.json({
      work: { title: "药屋少女的呢喃" },
      chapter: { slug: "episode-11", episode: 11, title: "宴席上的虫患与舞步", intro: "西都宴会暗流涌动。" },
      blocks: [], scenes: [{ slug: "banquet", title: "宴席" }],
    });
    if (pathname.endsWith("/worlds/apothecary-diaries-s3-2026/scenes/banquet")) return Response.json({
      scene_cast: [{ slug: "maomao", name: "猫猫" }],
    });
    return new Response(null, { status: 404 });
  });

  const full = await weeklyEpisodes(signal);
  assert.equal(full.warning, undefined);
  assert.deepEqual(full.episodes.map(e => `${e.workSlug}/${e.chapterSlug}`), [
    "enchanter-second-life-tv-2026/episode-11",
    "apothecary-diaries-s3-2026/episode-11",
  ]);
  assert.equal(full.episodes[0].characterName, "雷恩");
  assert.equal(full.episodes[0].sceneId, "episode-conversation");
  assert.equal(full.works.length, 2);

  delete process.env.CONTENT_ROLEPLAY_TOKEN;
  await assert.rejects(
    getHooks({ workSlug: "enchanter-second-life-tv-2026", chapterSlug: "episode-11" }, signal),
    (error: Error) => error instanceof OpsError && /CONTENT_ROLEPLAY_TOKEN/.test(error.message),
  );
  const partial = await weeklyEpisodes(signal);
  assert.equal(partial.episodes.length, 1);
  assert.equal(partial.episodes[0].workSlug, "apothecary-diaries-s3-2026");
  assert.ok(partial.warning);
});

test("Gemini accepts JPEG and WebP for generation and editing, then returns PNG bytes", async (t) => {
  Object.assign(process.env, { OPS_DEMO: "0", GEMINI_API_KEY: randomUUID() });
  const source = sharp({ create: { width: 192, height: 256, channels: 3, background: "#267" } });
  const reference = await source.clone().png().toBuffer();
  let mime = "";
  let data = "";
  t.mock.method(globalThis, "fetch", async () => Response.json({
    candidates: [{ content: { parts: [
      { thought: true, inlineData: { mimeType: "image/png", data: "ignored" } },
      { text: sentinel },
      { inlineData: { mimeType: "text/plain", data: "ignored" } },
      { inlineData: { mimeType: mime, data } },
    ] } }],
  }));
  for (const format of ["jpeg", "webp"] as const) {
    mime = "image/" + format;
    data = (await source.clone().toFormat(format).toBuffer()).toString("base64");
    for (const images of [[], [reference]]) {
      const png = await creativePicture({ provider: "gemini", prompt, signal, images });
      const meta = await sharp(png).metadata();
      assert.deepEqual([meta.format, meta.width, meta.height], ["png", 192, 256]);
    }
  }
});

test("image diagnostics report provider, HTTP status and safe codes without leaking model input or credentials", async (t) => {
  const key = randomUUID();
  Object.assign(process.env, { OPS_DEMO: "0", OPENAI_API_KEY: key, GEMINI_API_KEY: key });
  const privateText = [key, prompt, sentinel].join(" ");
  const logs: unknown[][] = [];
  t.mock.method(console, "error", (...args: unknown[]) => { logs.push(args); });
  let reply: Response | undefined;
  t.mock.method(globalThis, "fetch", async () => {
    if (!reply) throw new Error(privateText);
    return reply;
  });
  async function check(provider: "gemini" | "openai", response: Response | undefined, code: string) {
    reply = response;
    await assert.rejects(creativePicture({ provider, prompt, signal, images: [] }), (error) => {
      assert(error instanceof OpsError);
      assert.match(error.message, /图片/);
      for (const text of [key, prompt, sentinel]) assert(!error.message.includes(text));
      return true;
    });
    assert.equal(logs.length, 1);
    const log = logs.pop()!;
    for (const text of [key, prompt, sentinel]) assert(!JSON.stringify(log).includes(text));
    assert.deepEqual(log.at(-1), { provider, status: response?.status ?? null, code });
  }
  await check("gemini", Response.json({
    error: { status: "RESOURCE_EXHAUSTED", message: privateText },
  }, { status: 429 }), "RESOURCE_EXHAUSTED");
  await check("openai", Response.json({
    error: { code: "rate_limit_exceeded", message: privateText },
  }, { status: 429 }), "rate_limit_exceeded");
  await check("openai", Response.json({ error: { code: privateText } }, { status: 403 }), "http_error");
  await check("gemini", new Response(privateText, { status: 502 }), "http_error");
  await check("gemini", new Response(privateText), "malformed_response");
  await check("gemini", Response.json({ candidates: [] }), "malformed_response");
  await check("openai", Response.json({ data: [{ b64_json: Buffer.from(privateText).toString("base64") }] }), "invalid_image");
  const wrongRatio = await sharp({ create: { width: 192, height: 250, channels: 3, background: "#234" } }).png().toBuffer();
  await check("gemini", Response.json({ candidates: [{ content: { parts: [
    { inlineData: { mimeType: "image/png", data: wrongRatio.toString("base64") } },
  ] } }] }), "invalid_image");
  await check("openai", undefined, "transport_error");
});
