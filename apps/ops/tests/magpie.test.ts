import assert from "node:assert/strict";
import { test } from "node:test";
import sharp from "sharp";
import { store } from "../src/server/db";
import { runChat } from "../src/server/pi";
import { magpie } from "../src/server/pi/config";
import { creativePicture } from "../src/server/pi/media";
import type { OpsEvent } from "../src/contracts/ops-types";

test("Magpie routes Pi, generation and edits through a single credential", async t => {
  const base = "http://127.0.0.1:3425/v1";
  const old = process.env;
  process.env = { ...old, OPS_DEMO: "0", MAGPIE_CONTENT_MODEL: "codex/test-text", MAGPIE_IMAGE_MODEL: "codex/gpt-image-2",
    MAGPIE_BASE_URL: base, MAGPIE_API_KEY: "fixture", OPENAI_API_KEY: "unused", CONTENT_API_URL: "", CONTENT_RELEASE_DATABASE_URL: "" };
  t.after(() => { process.env = old; });
  t.mock.method(store, "acquireSession", async () => ({ lease: "test", entries: "" }));
  t.mock.method(store, "finishSession", async () => {});
  const calls: Request[] = [];
  const png = await sharp({ create: { width: 512, height: 512, channels: 3, background: "white" } }).png().toBuffer();
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    if (req.url === base + "/models") {
      assert.equal(req.headers.get("authorization"), "Bearer fixture");
      return Response.json({ data: [
        { id: "codex/test-text", modalities: { input: ["text"] } },
        { id: "codex/alternative", modalities: { input: ["text", "image"] }, tool_call: true },
        { id: "codex/no-tools", modalities: { input: ["text"] }, tool_call: false },
      ] });
    }
    calls.push(req);
    if (req.url.endsWith("/responses")) {
      const events = [
        { type: "response.created", response: { id: "resp_fixture", model: "codex/test-text" } },
        { type: "response.output_item.added", item: { type: "message", id: "msg_1", role: "assistant", content: [] } },
        { type: "response.content_part.added", part: { type: "output_text", text: "", annotations: [] } },
        { type: "response.output_text.delta", delta: "ok" },
        { type: "response.output_item.done", item: { type: "message", id: "msg_1", role: "assistant", content: [{ type: "output_text", text: "ok", annotations: [] }] } },
        { type: "response.completed", response: { status: "completed", model: "codex/test-text" } },
      ];
      return new Response(events.map(e => "data: " + JSON.stringify(e) + "\n\n").join("") + "data: [DONE]\n\n",
        { headers: { "Content-Type": "text/event-stream" } });
    }
    return Response.json({ model: "codex/gpt-image-2", data: [{ b64_json: png.toString("base64") }] });
  });
  const events: OpsEvent[] = [];
  const signal = AbortSignal.timeout(20000);
  await runChat({ provider: "openai", mode: "studio", message: "你好" }, e => events.push(e), signal);
  assert.deepEqual(calls.map(r => r.url), [base + "/responses"]);
  assert.equal((await calls[0].json()).model, "codex/test-text");
  assert.deepEqual(events.filter(e => e.type === "error"), []);
  assert.ok(events.some(e => e.type === "text_delta" && e.delta === "ok"));
  for (const images of [[], [png]]) {
    const result = await creativePicture({ provider: "openai", prompt: "fixture", images, signal });
    const meta = await sharp(result).metadata();
    assert.equal(meta.width / meta.height, 0.75);
  }
  assert.deepEqual(calls.slice(1).map(r => r.url), [base + "/images/generations", base + "/images/edits"]);
  for (const call of calls) {
    assert.equal(call.headers.get("authorization"), "Bearer fixture");
    assert.equal(call.redirect, "error");
  }
  const json = await calls[1].json();
  assert.equal(json.model, "codex/gpt-image-2");
  assert.equal(json.response_format, "b64_json");
  const form = await calls[2].formData();
  assert.equal(form.get("model"), json.model);
  assert.ok(form.has("image"));
  const { listModels } = await import("../src/server/pi/models");
  const catalog = await listModels();
  assert.deepEqual(catalog.text.map(m => m.id), ["codex/test-text", "codex/alternative"]);
  assert.deepEqual(catalog.image.map(m => m.id), [json.model]);
  const selected = { text: "codex/alternative", image: json.model };
  for (const models of [{ ...selected, image: selected.text }, { ...selected, text: "codex/no-tools" }, selected]) {
    const seen: OpsEvent[] = [];
    await runChat({ provider: "openai", mode: "studio", message: "你好", models }, e => seen.push(e), signal);
    assert.equal(seen.some(e => e.type === "error"), models !== selected);
    assert.equal(seen.some(e => e.type === "session"), models === selected);
  }
  assert.equal((await calls[3].json()).model, selected.text);
  process.env.MAGPIE_API_KEY = "";
  assert.throws(() => magpie(), /Magpie/);
  assert.equal(calls.length, 4);
});
