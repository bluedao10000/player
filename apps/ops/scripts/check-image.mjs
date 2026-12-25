import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { resolveChromiumPath } from "../src/server/browser.ts";
import { isolateDemo } from "./demo-env.ts";
import { freePort, startPostgres } from "./postgres.ts";

const project = fileURLToPath(new URL("../", import.meta.url));
const build = join(project, ".next/standalone");
const skill = ".pi/skills/folio-campaign/SKILL.md";

async function checkDockerContext() {
  const dockerfile = (await readFile(join(project, "Dockerfile"), "utf8")).replace(/\\\r?\n\s*/g, " ");
  const sections = dockerfile.split(/^FROM node:24-bookworm-slim AS /gm);
  assert.equal(sections.length, 3, "Expected two Node 24 Bookworm stages");
  const [, buildStage, runtime] = sections;
  assert.match(buildStage, /^build\s/);
  assert.match(buildStage, /npm ci[\s\S]*npm run build/);
  assert.match(runtime, /^runtime\s/);
  for (const dependency of ["chromium", "fonts-noto-cjk", "fontconfig"]) {
    assert(runtime.split("\n").some(line => line.includes("apt-get install") && line.split(/\s+/).includes(dependency)));
  }
  for (const [source, destination] of [
    [".next/standalone/", "./"], [".next/static/", "./.next/static/"], ["public/", "./public/"], [skill, "./" + skill],
  ]) {
    assert(runtime.split("\n").some(line => line.startsWith("COPY --from=build ") &&
      line.endsWith(" /app/" + source + " " + destination)), "Missing runtime copy " + source);
  }
  for (const value of ["HOSTNAME=0.0.0.0", "PORT=3000", "CHROMIUM_PATH=/usr/bin/chromium", "OPS_APP_ROOT=/app",
    "USER node", "EXPOSE 3000", 'CMD ["node", "start-batch.cjs"]']) assert(runtime.includes(value), value);
  const ignored = (await readFile(join(project, ".dockerignore"), "utf8")).split(/\r?\n/);
  for (const item of ["**/.env*", "**/.dev.vars*", ".local", ".ops-data", ".wrangler", "node_modules", "!" + skill]) {
    assert(ignored.includes(item), "Check .dockerignore entry " + item);
  }
  for (const name of ["batch-loop.cjs", "start-batch.cjs"]) {
    assert(runtime.split("\n").some(line => line.startsWith("COPY ") && line.includes("scripts/" + name) && line.endsWith(" ./")));
    assert(ignored.includes("!scripts/" + name));
  }
  console.info("PASS · Dockerfile stages / context / runtime layout");
}

await checkDockerContext();

async function stageApp(app) {
  for (const path of ["server.js", ".next/BUILD_ID", ".next/server/app/api/chat/route.js"]) {
    assert(existsSync(join(build, path)), `Missing standalone ${path}. Run npm run build first.`);
  }
  for (const path of ["cloudflare", "node_modules/@cloudflare/containers", "node_modules/@sparticuz/chromium"]) {
    assert(!existsSync(join(build, path)), `Unexpected standalone file: ${path}`);
  }
  // Next copies .env and .env.production when present in a local build. The Docker context excludes them.
  await cp(build, app, {
    recursive: true,
    verbatimSymlinks: true,
    filter: source => ![".env", ".env.production"].includes(basename(source)),
  });
  await cp(join(project, ".next/static"), join(app, ".next/static"), { recursive: true });
  if (existsSync(join(project, "public"))) await cp(join(project, "public"), join(app, "public"), { recursive: true });
  await mkdir(join(app, ".pi/skills/folio-campaign"), { recursive: true });
  for (const name of ["batch-loop.cjs", "start-batch.cjs"]) {
    await cp(join(project, "scripts", name), join(app, name));
  }
  await cp(join(project, skill), join(app, skill));
  assert.match(await readFile(join(app, skill), "utf8"), /^name: folio-campaign$/m);
}

function checkPiImports(app, env) {
  execFileSync(process.execPath, ["--input-type=module", "--eval", `
    import assert from "node:assert/strict";
    for (const provider of ["google-generative-ai", "openai-responses"]) {
      const api = await import("@earendil-works/pi-ai/api/" + provider);
      assert.equal(typeof api.streamSimple, "function");
    }
    const ai = import.meta.resolve("@earendil-works/pi-ai");
    const { loadOpenAICodexOAuth } = await import(new URL("./auth/oauth/load.js", ai));
    assert((await loadOpenAICodexOAuth()).name);
  `], { cwd: app, env, timeout: 20_000, stdio: "inherit" });
}

async function request(origin, path, options = {}) {
  return fetch(origin + path, { signal: AbortSignal.timeout(45_000), ...options });
}

async function waitForServer(origin, child) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline && child.pid && child.exitCode === null && child.signalCode === null) {
    const res = await request(origin, "/api/brief", { signal: AbortSignal.timeout(1_000) }).catch(() => undefined);
    if (res) {
      await res.body?.cancel();
      assert.equal(res.status, 401);
      assert.match(res.headers.get("www-authenticate") ?? "", /^Basic /i);
      return;
    }
    await sleep(150);
  }
  throw Error("Standalone server did not start within 20 seconds");
}

async function checkRoutes(origin, password, chromiumPath) {
  const authorization = "Basic " + Buffer.from(`ops:${password}`).toString("base64");
  const headers = { authorization };
  const briefResponse = await request(origin, "/api/brief", { headers });
  assert.equal(briefResponse.status, 200);
  const { demo, episodes } = await briefResponse.json();
  assert(demo && episodes.length > 0);

  const page = await request(origin, "/", { headers });
  assert.equal(page.status, 200);
  const script = (await page.text()).match(/src="(\/_next\/static\/[^"?]+\.js)"/)?.[1];
  assert(script, "Missing client script in standalone page");
  const staticResponse = await request(origin, script, { headers });
  assert.equal(staticResponse.status, 200);
  await staticResponse.body?.cancel();

  const chat = await request(origin, "/api/chat", {
    method: "POST",
    headers: { ...headers, origin, "content-type": "application/json" },
    body: JSON.stringify({
      provider: "openai",
      mode: "studio",
      message: chromiumPath ? "/pack" : "你好",
      episode: episodes[0],
      channel: "xiaohongshu",
      visualStyle: "diagonal_split",
    }),
  });
  assert.equal(chat.status, 200);
  assert.match(chat.headers.get("content-type") ?? "", /^text\/event-stream/);
  assert(!chat.headers.has("content-encoding"), "Standalone compressed the event stream");
  const events = (await chat.text()).split(/\r?\n/).filter(line => line.startsWith("data: ")).map(line => JSON.parse(line.slice(6)));
  assert.equal(events[0]?.type, "session");
  assert.equal(events.at(-1)?.type, "done");
  const failure = events.find(event => event.type === "error");
  assert(!failure, `Standalone Pi turn failed: ${failure?.message}`);
  assert(events.some(event => event.type === "text_delta"), "Pi returned no text");
  if (!chromiumPath) return;

  const pack = events.find(event => event.type === "artifact" && event.artifact.kind === "pack")?.artifact.pack;
  assert(pack, "Pi returned no saved pack in the demo turn");
  assert.equal(pack.piSessionId, events[0].sessionId);
  for (const slot of ["slide_1_meme", "slide_2_chat"]) {
    const url = pack.assets.find(asset => asset.slot === slot)?.mediaUrl;
    assert.match(url ?? "", /^\/api\/media\/[0-9a-f-]{36}$/i);
    const denied = await request(origin, url);
    assert.equal(denied.status, 401);
    await denied.body?.cancel();
    const res = await request(origin, url, { headers });
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") ?? "", /^image\/png/);
    const png = Buffer.from(await res.arrayBuffer());
    assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
    const width = png.readUInt32BE(16);
    const height = png.readUInt32BE(20);
    assert.equal(width * 4, height * 3);
    if (slot === "slide_2_chat") assert.deepEqual([width, height], [1080, 1440]);
  }
}

function checkFonts(env) {
  const fonts = ["Noto Sans CJK SC", "Noto Serif CJK SC"];
  try {
    const found = fonts.every(font => execFileSync("fc-match", ["--format=%{family}", `${font}:lang=zh-cn`], {
      encoding: "utf8", env, timeout: 5_000, stdio: ["ignore", "pipe", "ignore"],
    }).split(",").includes(font));
    if (found) console.info("PASS · Noto Sans / Serif CJK SC");
    else console.info("SKIP · Noto CJK fonts are unavailable on this host");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    console.info("SKIP · fontconfig is unavailable on this host");
  }
}

process.chdir(project);
const root = await mkdtemp(join(tmpdir(), "folio-image-"));
let database;
try {
  const app = join(root, "app");
  await stageApp(app);
  database = await startPostgres(join(root, "db"));
  const data = join(root, "data");
  isolateDemo(data, database.url);
  const { migrate, pool } = await import("../src/server/db/postgres.ts");
  try { await migrate(); }
  finally { await pool.end(); }

  let chromiumPath;
  try { chromiumPath = resolve(await resolveChromiumPath()); }
  catch (error) {
    if (process.env.CHROMIUM_PATH || (process.platform === "linux" && process.arch === "x64")) throw error;
    console.info("SKIP · Chromium is unavailable on this host");
  }
  const home = join(root, "home");
  await mkdir(home);
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const password = randomBytes(24).toString("hex");
  const env = {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    FONTCONFIG_PATH: process.env.FONTCONFIG_PATH,
    LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH,
    HOME: home,
    TMPDIR: root,
    NODE_ENV: "production",
    NEXT_TELEMETRY_DISABLED: "1",
    HOSTNAME: "0.0.0.0",
    PORT: String(port),
    OPS_APP_ROOT: app,
    OPS_DATA_DIR: data,
    OPS_DEMO: "1",
    OPS_ACCESS_TOKEN: password,
    OPS_ORIGIN: origin,
    DATABASE_URL: database.url,
    PLAYER_ORIGIN: process.env.PLAYER_ORIGIN,
    CHROMIUM_PATH: chromiumPath,
  };
  checkPiImports(app, env);

  const child = spawn(process.execPath, ["start-batch.cjs"], { cwd: app, env, stdio: ["ignore", "pipe", "pipe"] });
  const closed = new Promise(done => child.once("close", done));
  let log = "";
  const capture = chunk => { log = (log + chunk).slice(-16_384); };
  child.on("error", capture);
  child.stdout.on("data", capture);
  child.stderr.on("data", capture);
  try {
    await waitForServer(origin, child);
    await checkRoutes(origin, password, chromiumPath);
    console.info("PASS · Standalone Next / Basic Auth / Pi SDK / campaign skill" + (chromiumPath ? " / Chromium PNGs" : ""));
    checkFonts(env);
  } catch (error) {
    console.error(log.trimEnd());
    throw error;
  } finally {
    child.kill("SIGTERM");
    const force = setTimeout(() => child.kill("SIGKILL"), 5_000);
    try { await closed; }
    finally { clearTimeout(force); }
  }
} finally {
  try { await database?.stop(); }
  finally { await rm(root, { recursive: true, force: true }); }
}
