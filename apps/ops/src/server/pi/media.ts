import type { RoleplayTurn } from "./knowledge";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { timeouts } from "../timeouts";
import { demoPoster, demoPosterCss } from "./demo-poster";
import sharp from "sharp";
import { launchBrowser } from "../browser";
import type { Layout, Hooks, Provider, VisualStyle } from "../../contracts/ops-types";
import { apiKey, appRoot, boundedJson, imageModel, isDemo, magpie, opsAgentEnabled, OpsError, upstreamSignal } from "./config";
import { record, records, shortText } from "./validation";

function readerDomain() {
  const host = new URL(process.env.PLAYER_ORIGIN || "https://folio.example").hostname;
  return escapeHtml(host.replace(/^www\./, ""));
}

const pngLimit = 16 * 1024 * 1024;
const size = { width: 1080, height: 1440 };

type PictureOptions = {
  provider: Provider;
  model?: string;
  prompt: string;
  images: Uint8Array[];
  workSlug?: string;
  visualStyle?: VisualStyle;
  sourceStyle?: VisualStyle;
  signal: AbortSignal;
};

const providerCodes = {
  gemini: new Set(["INVALID_ARGUMENT", "UNAUTHENTICATED", "PERMISSION_DENIED", "NOT_FOUND", "RESOURCE_EXHAUSTED",
    "FAILED_PRECONDITION", "DEADLINE_EXCEEDED", "INTERNAL", "UNAVAILABLE"]),
  openai: new Set(["rate_limit_exceeded", "insufficient_quota", "invalid_api_key", "model_not_found",
    "invalid_image", "invalid_image_format", "content_policy_violation", "server_error"]),
};

class ImageProviderFailure extends Error {
  constructor(readonly status: number | null, readonly code: string) {
    super(code);
  }
}

async function fetchPicture(provider: Provider, url: string, options: RequestInit, signal: AbortSignal) {
  const requestSignal = upstreamSignal(signal, provider === "openai" ? timeouts().imageMs : 180_000);
  let response: Response;
  try {
    response = await fetch(url, {
      ...options, method: "POST", cache: "no-store", redirect: "error", signal: requestSignal,
    });
  } catch {
    throw new ImageProviderFailure(null, requestSignal.aborted ? "timeout" : "transport_error");
  }
  if (!response.ok) {
    const failure = record(record(await boundedJson(response, 16_384).catch(() => undefined)).error);
    const code = provider === "gemini" ? failure.status : failure.code;
    throw new ImageProviderFailure(response.status,
      typeof code === "string" && providerCodes[provider].has(code) ? code : "http_error");
  }
  try {
    const body = record(await boundedJson(response, Math.ceil(pngLimit * 4 / 3) + 8192));
    return { status: response.status, body };
  } catch {
    throw new ImageProviderFailure(response.status, requestSignal.aborted ? "timeout" : "malformed_response");
  }
}

function decodedImage(data: unknown, status: number) {
  if (typeof data !== "string") throw new ImageProviderFailure(status, "malformed_response");
  if (data.length > Math.ceil(pngLimit / 3) * 4 || data.length % 4 === 1
    || (data.endsWith("=") && data.length % 4 !== 0) || !/^[A-Za-z0-9+/]+={0,2}$/u.test(data)) {
    throw new ImageProviderFailure(status, "invalid_image");
  }
  return Buffer.from(data, "base64");
}

function isImageMime(value: unknown): boolean {
  return typeof value === "string" && /^image\/[^\s/]+$/i.test(value);
}

async function geminiPicture({ model, prompt, images, signal }: PictureOptions, key: string) {
  const payload = {
    contents: [{ role: "user", parts: [
      ...images.map(bytes => ({ inlineData: { mimeType: "image/png", data: Buffer.from(bytes).toString("base64") } })),
      { text: prompt },
    ] }],
    generationConfig: {
      responseModalities: ["IMAGE"],
      thinkingConfig: { thinkingLevel: "HIGH", includeThoughts: false },
      imageConfig: { aspectRatio: "3:4", imageSize: "2K" },
    },
  };
  const name = encodeURIComponent(model ?? imageModel("gemini"));
  const { body, status } = await fetchPicture("gemini",
    `https://generativelanguage.googleapis.com/v1beta/models/${name}:generateContent`, {
    headers: { "x-goog-api-key": key, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  }, signal);
  const image = records(body.candidates)
    .flatMap(candidate => records(record(candidate.content).parts))
    .filter(part => part.thought !== true)
    .map(part => record(part.inlineData))
    .find(part => isImageMime(part.mimeType) && typeof part.data === "string");
  return { status, bytes: decodedImage(image?.data, status) };
}

import { imageRequest } from "./image-request";
export { imageRequest };

async function openAiPicture({ model, prompt, images, signal }: PictureOptions, key: string, gateway: ReturnType<typeof magpie>) {
  const base = gateway?.base ?? "https://api.openai.com/v1";
  const request = imageRequest(gateway?.image ?? model ?? imageModel("openai"), prompt, images, Boolean(gateway));
  const { body, status } = await fetchPicture("openai", `${base}/images/${request.path}`, {
    headers: { Authorization: `Bearer ${key}`, ...(typeof request.body === "string" && { "Content-Type": "application/json" }) },
    body: request.body,
  }, signal);
  if (gateway && body.model !== gateway.image) throw new ImageProviderFailure(status, "model_mismatch");
  return { status, bytes: decodedImage(records(body.data)[0]?.b64_json, status) };
}

export async function creativePicture(options: PictureOptions) {
  const { provider, signal } = options;
  signal.throwIfAborted();
  if (isDemo()) return demoPicture(options);

  if (opsAgentEnabled() && (provider !== "openai" || (options.model && options.model !== "agent/image"))) {
    throw new OpsError("请使用私网 Agent 指定的图片模型");
  }
  const configured = provider === "openai" ? magpie() : undefined;
  const gateway = configured && { ...configured, image: options.model ?? configured.image };
  const key = gateway?.key ?? apiKey(provider);
  const label = gateway ? "Magpie" : provider === "gemini" ? "Gemini" : "OpenAI";
  if (!key) throw new OpsError(`请配置 ${label} 服务密钥`);
  let responseStatus: number | null = null;
  try {
    const { status, bytes } = await (provider === "gemini" ? geminiPicture(options, key) : openAiPicture(options, key, gateway));
    responseStatus = status;
    signal.throwIfAborted();
    const image = sharp(bytes, { limitInputPixels: 24_000_000 });
    const meta = await image.metadata();
    // Magpie may return a different native canvas. Preserve the entire composition.
    if ((gateway?.image === "codex/gpt-image-2" || gateway?.image === "agent/image") && meta.width && meta.height && Math.min(meta.width, meta.height) >= 512
        && ["png", "webp", "jpeg"].includes(meta.format ?? "") && Math.abs(meta.width / meta.height - 0.75) > 0.0075) {
      image.rotate().resize(1536, 2048, { fit: "contain", background: "#eeeeee" });
    } else if (!meta.width || !meta.height || Math.abs(meta.width / meta.height - 0.75) > 0.0075) {
      throw new Error("Unexpected image aspect ratio");
    }
    const png = await image.png().toBuffer();
    signal.throwIfAborted();
    if (png.byteLength > pngLimit) throw new Error("Image exceeded size limit");
    return png;
  } catch (error) {
    signal.throwIfAborted();
    const { status, code } = error instanceof ImageProviderFailure
      ? error : { status: responseStatus, code: "invalid_image" };
    console.error("[folio-ops] Image provider request failed", { provider, status, code });
    if (code === "timeout") throw new OpsError(`${label} 图片传输超时，可能已生成，请核对用量后再决定是否重试`);
    throw new OpsError(`${label} 图片服务未返回可用的竖版图片`);
  }
}

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, char => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
})[char]!);

async function screenshot(markup: string, css: string, signal: AbortSignal): Promise<Buffer> {
  signal.throwIfAborted();
  const browser = await launchBrowser().catch(() => {
    throw new OpsError("请检查 Chromium 路径和系统依赖");
  });
  const close = () => { void browser.close().catch(() => {}); };
  signal.addEventListener("abort", close, { once: true });
  try {
    signal.throwIfAborted();
    const page = await browser.newPage({ viewport: size, deviceScaleFactor: 1, javaScriptEnabled: false });
    await page.route("**/*", route => route.abort());
    await page.setContent(`<!doctype html>
      <html lang="zh-CN"><head><meta charset="utf-8">
      <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
      <style>
        *{box-sizing:border-box} html,body{width:1080px;height:1440px;margin:0;overflow:hidden}
        body{font-family:"Noto Sans CJK SC","PingFang SC","Microsoft YaHei",sans-serif}
        ${css}
      </style></head><body>${markup}</body></html>`, { timeout: 12000 });
    const output = await page.screenshot({ type: "png", timeout: 12000 });
    signal.throwIfAborted();
    return output;
  } catch {
    signal.throwIfAborted();
    throw new OpsError("页面渲染未完成，请检查 Chromium 与中文字体");
  } finally {
    signal.removeEventListener("abort", close);
    await browser.close().catch(() => {});
  }
}

function displayText(text: string, limit: number) {
  const excerpt = shortText(text, limit);
  return escapeHtml(excerpt + (excerpt.length < text.trim().length ? "…" : ""));
}

export async function typeset(base: Uint8Array, episode: Pick<Hooks, "workSlug"|"workTitle"|"episode">,
  title: string, layout: Layout, signal: AbortSignal) {
  const png = await sharp(base, {limitInputPixels: 24_000_000}).resize(1080,1440).png().toBuffer();
  if (layout === "clean") return png;
  const season = episode.workSlug.match(/-s(\d{1,2})-\d{4}$/)?.[1];
  const showSeason = season && !/第\s*[一二三四五六七八九十百0-9]+\s*季/u.test(episode.workTitle);
  const label = displayText(episode.workTitle, 20) + (showSeason ? "　第" + season + "季" : "") + " · 第" + episode.episode + "集";
  const font = Math.min(layout === "subtitle" ? 54 : 88, Math.floor(938 / Array.from(title).length));
  return screenshot(`<img src="data:image/png;base64,${png.toString("base64")}"><footer class="${layout}">
    <small>${label}</small><b>${escapeHtml(title)}</b></footer>`, `
    img{display:block}footer{position:absolute;inset:auto 0 0;padding:230px 48px 76px;text-align:center;color:white;
    background:linear-gradient(transparent,rgba(14,18,50,.73));text-shadow:0 2px 7px #15142855}
    small{display:block;font-size:32px;letter-spacing:1px;margin-bottom:16px}
    b{display:block;white-space:nowrap;font-size:${font}px;line-height:1.3}
    .subtitle small{display:none}.subtitle b{font-weight:500;text-shadow:1px 2px 4px #000}
    .magazine{padding:270px 64px 86px;text-align:left}.magazine b{font-family:"Noto Serif CJK SC",serif}
    .magazine small{border-top:2px solid currentColor;padding-top:20px;font-size:30px;letter-spacing:3px}
    `,signal);
}

const moodLabels: Record<NonNullable<RoleplayTurn["mood"]>, string> = {
  calm: "神色如常", guarded: "暗自戒备", wavering: "神色微动",
  flustered: "有点破防", warm: "语气放软", sharp: "唇枪舌剑",
};

export async function renderChat(hooks: Hooks, question: string, turn: RoleplayTurn, signal: AbortSignal,
  followUp?: string) {
  const plane = await readFile(join(appRoot(), "public/brand/folio-plane.svg"), "utf8");
  const { answer, mood } = turn;
  const cue = shortText(turn.cue, 60);
  const tone = mood && Object.hasOwn(moodLabels, mood) ? moodLabels[mood] : "当面回应";
  const length = Array.from(answer).length;
  const qLength = Array.from(question).length;
  const compact = qLength > 45 || length + Array.from(cue).length > 110;
  const name = hooks.characterName;
  const season = hooks.workSlug?.match(/-s(\d{1,2})-\d{4}$/)?.[1];
  const showSeason = season && !/第\s*[一二三四五六七八九十百0-9]+\s*季/u.test(hooks.workTitle);
  const episode = `${showSeason ? "第 " + season + " 季 · " : ""}第 ${hooks.episode} 集`;
  return screenshot(`
    <main>
      <header>${plane}Folio 时光 <small>${isDemo() ? "演示试聊" : "角色试聊"}　02 / 02</small></header>
      <section>
        <div class="context">${displayText(hooks.workTitle, 19)}　${episode}</div>
        <p class="reader">${displayText(question, 95)}</p>
        <div class="speaker">${plane}<b>${displayText(name, 16)}</b><em>${tone}</em></div>
        ${cue ? `<p class="cue">${escapeHtml(cue)}</p>` : ""}
        <p class="reply">${displayText(answer, 210)}</p>
      </section>
      <footer>
        ${followUp ? `<small>接着聊</small><p class="next">${displayText(followUp, 40)}</p>` : ""}
        <div class="composer">想对${displayText(name, 12)}说什么？<strong>↑</strong></div>
        <aside>AI 角色试聊<span>${readerDomain()}</span></aside>
      </footer>
    </main>`, `
    main{height:100%;padding:0 60px 40px;background:#0b0e1a;color:#f4f6ff;display:flex;flex-direction:column}
    header,.speaker,.composer,aside{display:flex;align-items:center;gap:20px}
    header{flex:none;height:144px;font-size:46px;font-weight:700;border-bottom:2px solid #262d43}
    svg{width:68px;height:68px;flex:none}
    small,aside,.context{font-size:31px;color:#b3bfda;font-weight:400}
    small,span,strong{margin-left:auto}
    section{padding-top:32px;min-height:0;overflow:hidden}
    .context{line-height:42px;color:#b3bfda;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    p{margin:0;overflow-wrap:anywhere;display:-webkit-box;-webkit-box-orient:vertical;overflow:hidden}
    .reader{text-wrap:balance;width:fit-content;max-width:88%;margin:28px 0 30px auto;background:#20334c;border-radius:48px 48px 10px 48px;padding:22px 40px;font-size:${compact ? 32 : 44}px;line-height:${compact ? 46 : 64}px;-webkit-line-clamp:${compact ? 5 : 3}}
    .speaker{font-size:40px;line-height:58px}
    .speaker b{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .speaker em{flex:none}
    .speaker svg{width:58px;height:58px}
    em{font-size:28px;color:#ff94bf;font-style:normal}
    .cue{margin-top:12px;border-left:4px solid #ff94bf99;padding-left:16px;font-size:30px;line-height:42px;color:#c4cce4;display:block;white-space:nowrap;text-overflow:ellipsis}
    .reply{margin-top:16px;font-size:${compact ? 34 : length > 76 ? 40 : 48}px;line-height:1.5;-webkit-line-clamp:${!compact && length <= 76 ? 4 : 5}}
    footer{flex:none;margin-top:auto;padding-top:22px;line-height:1.4}
    .next{color:#8dd1ff;font-size:36px;margin:12px 0 30px;line-height:1.45;-webkit-line-clamp:2}
    .composer{background:#151b2f;border:2px solid #303b57;color:#a8b5d2;border-radius:62px;padding:15px 18px 15px 42px;font-size:38px}
    strong{background:#ff8fb8;border-radius:50%;text-align:center;color:#151427;width:90px;line-height:90px;font-size:55px}
    aside{margin-top:24px;font-size:28px}
  `, signal);
}

const demoComposition: Record<VisualStyle, string> = {
  original: "", scene: "", free: "",
  diagonal_split: "",
  micro_expression: `
    main svg{transform:scale(1.7);transform-origin:42% 44%}
    main::after{content:"";position:absolute;inset:0;background:radial-gradient(ellipse at 42% 45%,transparent 25%,#160d18b8 84%);pointer-events:none;z-index:-1}
    main{isolation:isolate}main svg{z-index:-2}
    main h1{top:auto;bottom:152px;left:65px;font-size:116px;transform:none}
    main strong{bottom:370px;left:auto;right:45px;font-size:56px}
    main article{bottom:110px}main article h1{font-size:88px}
  `,
  contrast_comic: `
    main svg{transform:scale(.96);transform-origin:center}
    main::after{content:"";position:absolute;inset:0;pointer-events:none;background:linear-gradient(0deg,#15387588 0 44%,#fff3ca 44% 45%,#ff7b2620 45%);mix-blend-mode:hard-light}
    main header,main h1,main strong,main article{z-index:1}main h1{transform:none}
  `,
  clue_board: `
    main svg{transform:scale(.77) rotate(-7deg);border:12px solid #f5d6a1;box-shadow:0 18px 68px #1b101a}
    main{background:#552831}
    main::after{content:"";position:absolute;inset:0;pointer-events:none;background:
      linear-gradient(25deg,transparent 39%,#e5484d 39.2% 39.6%,transparent 39.8%),
      linear-gradient(145deg,transparent 55%,#e5484d 55.2% 55.6%,transparent 55.8%)}
    main header,main h1,main strong,main article{z-index:1}
    main h1{left:94px;top:180px;font-size:113px}
    main strong{left:auto;right:46px;bottom:124px;border-radius:4px;transform:rotate(5deg);font-size:67px}
  `,
};

async function demoPicture({ provider, prompt, images, workSlug, visualStyle = "diagonal_split", sourceStyle, signal }: PictureOptions) {
  const source = sourceStyle ? images[0] : undefined;
  // Only the offline fixtures use these locally typeset headlines and alternate palettes.
  const instruction = prompt.split("\n")[0];
  const enlarge = /(?:放大.{0,6}标题|标题.{0,8}(?:大|放大))/u.test(instruction);
  const expression = /微表情|嫌弃|夸张.{0,8}表情/u.test(instruction);
  const domain = instruction.includes("域名") || instruction.includes(readerDomain());
  const warm = /暖|宫灯|夕照/u.test(instruction);
  const cool = /冷|蓝|夜色/u.test(instruction);
  const palette = prompt.includes("青蓝逆光") ? "main{filter:hue-rotate(175deg)}" :
    prompt.includes("金紫撞色") ? "main{filter:hue-rotate(-60deg) saturate(1.2)}" :
      source && warm ? "main{filter:sepia(.25) saturate(1.35) brightness(1.14)}" :
        source && cool ? "main{filter:hue-rotate(160deg) saturate(.8)}" :
          provider === "openai" ? "main{filter:hue-rotate(-12deg) saturate(1.13)}" : "";
  const frame = demoComposition[visualStyle];
  const domainLine = domain ? `<aside>Folio 时光 · ${readerDomain()}</aside>` : "";
  const domainCss = "aside{position:absolute;bottom:36px;right:50px;z-index:2;color:#fff3cd;font-size:26px;font-weight:700;text-shadow:2px 2px #1e1720}";
  const localTypesetting = !source || enlarge || warm || expression || domain || sourceStyle !== visualStyle;
  if (localTypesetting && workSlug === "cowboy-bebop-tv") {
    return screenshot(`
      <main><header>FOLIO 时光 <span>演示样张</span></header><article><p>星际牛仔 · 第 1 集</p>
      <h1>两个人进门<br>一双眼睛找退路</h1><small>她在看出口，他在看买家。</small></article>${domainLine}</main>`, `
        body{background:#211521;color:#fce7c2}main{height:100%;position:relative;isolation:isolate;padding:74px 71px;background:
        repeating-linear-gradient(142deg,transparent 0,transparent 62px,#ffa5450d 64px,#ffa5450d 65px),
        radial-gradient(ellipse at 73% 42%,#f3a15c 0 15%,#a63f38 25%,#522b42 46%,#211521 69%)}
        main::before{content:"";position:absolute;inset:15% -32% 18% 30%;transform:rotate(-21deg);border:23px solid #241522;
        background:repeating-linear-gradient(90deg,#251624 0 56px,transparent 57px 178px),linear-gradient(0deg,#281823,#692a2f 31%,transparent 74%);box-shadow:0 0 0 12px #f6a35355;z-index:-1}
        main::after{content:"";position:absolute;inset:0;background:linear-gradient(0deg,#211521 4%,transparent 62%);z-index:-1}
        header{display:flex;justify-content:space-between;font-size:31px;letter-spacing:3px;font-weight:800}
        span{font-size:22px;color:#ffd5b8}article{position:absolute;bottom:111px}
        p{font-size:32px;letter-spacing:4px;color:#ffa776;margin:0 0 14px}
        h1{font:800 103px/1.12 "Noto Serif CJK SC","Songti SC",serif;margin:0 0 36px;letter-spacing:0}
        small{display:inline-block;border-top:8px solid #e5484d;padding-top:22px;font-size:35px}
        ${palette}${frame}${domainCss}
        ${enlarge ? "main article h1{font-size:125px;text-decoration:underline #E5484D .1em}" : ""}
        ${expression ? "main::before{transform:rotate(-31deg) scale(1.24)}" : ""}
    `, signal);
  }
  if (localTypesetting) {
    const headline = enlarge ? "main h1{font-size:166px;left:33px;letter-spacing:0;text-decoration:underline #E5484D .1em}" : "";
    const faces = expression ? "main svg{transform:scale(1.2) rotate(4deg);transform-origin:73% 59%}main strong{transform:scale(1.15) rotate(-17deg)}" : "";
    const markup = demoPoster.replace("</main>", `${domainLine}</main>`);
    return screenshot(markup, demoPosterCss + palette + frame + headline + faces + domainCss, signal);
  }
  const image = Buffer.from(source).toString("base64");
  return screenshot(`<main><img src="data:image/png;base64,${image}" alt=""></main>`,
    `main,img{width:100%;height:100%}img{object-fit:cover}img{filter:${cool ? "hue-rotate(160deg) saturate(.8)" : "saturate(1.16) brightness(.94)"}}`, signal);
}
