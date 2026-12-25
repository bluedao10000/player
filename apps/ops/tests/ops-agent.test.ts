import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import sharp from "sharp";
import { store } from "../src/server/db";
import { runChat } from "../src/server/pi";
import { magpie } from "../src/server/pi/config";
import { listModels } from "../src/server/pi/models";
import { creativePicture } from "../src/server/pi/media";
import { directCover } from "../src/server/pi/delivery";
import type { OpsEvent } from "../src/contracts/ops-types";

const token = "test-independent-ops-agent-credential";
const origin = "http://127.0.0.1:4326";
const base = origin + "/internal/ops/v1";
const models = { text: "agent/text", image: "agent/image" };

function setup(t: TestContext) {
  const old = process.env;
  process.env = { ...old, OPS_DEMO: "0", FOLIO_AGENT_OPS_URL: origin, FOLIO_AGENT_OPS_TOKEN: token,
    OPENAI_API_KEY: "", GEMINI_API_KEY: "", GOOGLE_API_KEY: "", FOLIO_AGENT_TOKEN: "",
    MAGPIE_BASE_URL: "", MAGPIE_API_KEY: "", MAGPIE_CONTENT_MODEL: "", MAGPIE_IMAGE_MODEL: "",
    MAGPIE_R2_IMAGE_BASE_URL: "", MAGPIE_R2_TASK_DIR: "", CONTENT_API_URL: "", CONTENT_RELEASE_DATABASE_URL: "",
  };
  t.after(() => { process.env = old; });
}

test("Pi and the original image tools only use the private Ops credential", async t => {
  setup(t);
  t.mock.method(store, "acquireSession", async () => ({ lease: "test", entries: "" }));
  t.mock.method(store, "finishSession", async () => {});
  const signal = AbortSignal.timeout(20000);
  const png = await sharp({ create: { width: 512, height: 512, channels: 3, background: "white" } }).png().toBuffer();
  const calls: Request[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    calls.push(req);
    if (req.url === base + "/models") return Response.json({ data: [
      { id: models.text, modalities: { input: ["text", "image"], output: ["text"] }, tool_call: true },
      { id: models.image, modalities: { output: ["image"] } },
      { id: "other/route", modalities: { input: ["text"], output: ["text"] }, tool_call: true },
    ] });
    if (req.url === base + "/responses") {
      const events = [
        { type: "response.created", response: { id: "resp_fixture", model: "codex/fixture" } },
        { type: "response.output_item.added", item: { type: "message", id: "msg_1", role: "assistant", content: [] } },
        { type: "response.content_part.added", part: { type: "output_text", text: "", annotations: [] } },
        { type: "response.output_text.delta", delta: "ok" },
        { type: "response.output_item.done", item: { type: "message", id: "msg_1", role: "assistant", content: [{ type: "output_text", text: "ok", annotations: [] }] } },
        { type: "response.completed", response: { status: "completed", model: "codex/fixture" } },
      ];
      return new Response(events.map(e => "data: " + JSON.stringify(e) + "\n\n").join("") + "data: [DONE]\n\n",
        { headers: { "Content-Type": "text/event-stream" } });
    }
    return Response.json({ model: models.image, data: [{ b64_json: png.toString("base64") }] });
  });
  const catalog = await listModels(true);
  assert.deepEqual(catalog.defaults, models);
  assert.deepEqual(catalog.text.map(item => item.id), [models.text]);
  const events: OpsEvent[] = [];
  await runChat({ provider: "openai", mode: "studio", message: "准备图文", models }, e => events.push(e), signal);
  assert.ok(events.some(e => e.type === "text_delta" && e.delta === "ok"));
  assert.equal(events.some(e => e.type === "error"), false);
  for (const images of [[], [png], [png, png]]) {
    const result = await creativePicture({ provider: "openai", prompt: "fixture", images, signal });
    const meta = await sharp(result).metadata();
    assert.equal(meta.width / meta.height, 0.75);
  }
  assert.deepEqual(calls.map(r => r.url), ["models", "responses", "images/generations", "images/edits", "images/edits"].map(p => base + "/" + p));
  for (const call of calls) {
    assert.equal(call.headers.get("authorization"), "Bearer " + token);
    assert.equal(call.redirect, "error");
  }
  const pi = await calls[1].json();
  assert.equal(pi.model, models.text);
  assert.equal(pi.stream, true);
  assert.equal(pi.store, false);
  assert.equal(pi.tools.length, 5);
  assert.equal((await calls[2].json()).model, models.image);
  assert.equal((await calls[3].formData()).getAll("image").length, 1);
  assert.equal((await calls[4].formData()).getAll("image[]").length, 2);
});

test("incomplete or conflicting private configuration never falls back to another provider", async t => {
  setup(t);
  const network = t.mock.method(globalThis, "fetch", () => { throw new Error("unexpected request"); });
  for (const bad of ["", "http://10.0.0.0", "https://example.org", "https://203.0.113.1", origin + "/api", origin + "?query", "https://user@10.0.0.0"]) {
    process.env.FOLIO_AGENT_OPS_URL = bad;
    assert.throws(() => magpie(), /Agent/);
  }
  process.env.FOLIO_AGENT_OPS_URL = "https://10.0.0.0:4326";
  assert.equal(magpie()?.text, models.text);
  process.env.FOLIO_AGENT_OPS_TOKEN = "";
  assert.throws(() => magpie(), /Agent/);
  process.env.FOLIO_AGENT_OPS_TOKEN = token;
  process.env.OPENAI_API_KEY = "unused";
  assert.throws(() => magpie(), /Agent/);
  process.env.OPENAI_API_KEY = "";
  const opts = { prompt: "fixture", images: [], signal: AbortSignal.timeout(5000) };
  await assert.rejects(creativePicture({ ...opts, provider: "gemini" }), /Agent/);
  await assert.rejects(creativePicture({ ...opts, provider: "openai", model: "codex/other" }), /Agent/);
  process.env.MAGPIE_R2_TASK_DIR = "unused";
  await assert.rejects(directCover("scope", "fixture", [], opts.signal), /Agent/);
  assert.equal(network.mock.callCount(), 0);
});
