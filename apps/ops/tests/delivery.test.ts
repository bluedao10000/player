import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { directCover } from "../src/server/pi/delivery";

const model = "codex/gpt-image-2";
const base = "http://host.docker.internal:34335/v1";
const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1]);
const signal = new AbortController().signal;

test("private delivery signs one object, replays after disconnect and verifies conflicts", async t => {
  const dir = await mkdtemp(join(tmpdir(), "ops-delivery-"));
  const old = process.env;
  process.env = { ...old, OPS_DEMO: "0", MAGPIE_CONTENT_MODEL: "codex/test-text", MAGPIE_IMAGE_MODEL: model,
    MAGPIE_BASE_URL: "http://127.0.0.1:3425/v1", MAGPIE_API_KEY: "fixture", MAGPIE_R2_IMAGE_BASE_URL: base,
    MAGPIE_R2_TASK_DIR: dir, R2_ACCOUNT_ID: "a".repeat(32), R2_ACCESS_KEY_ID: "b".repeat(32),
    R2_SECRET_ACCESS_KEY: "c".repeat(64), R2_BUCKET_NAME: "folio-ops-media" };
  t.after(async () => { process.env = old; await rm(dir, { recursive: true, force: true }); });
  const calls: Request[] = [];
  const storage: string[] = [];
  let mode = "disconnect";
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    if (request.url.startsWith("https://")) {
      storage.push(request.method);
      return new Response(request.method === "HEAD" ? null : png, { headers: {
        "content-type": "image/png", "content-length": mode === "wrong-length" ? "10" : String(png.length),
      } });
    }
    calls.push(request);
    if (calls.length === 1) throw new Error("lost reply");
    const id = request.headers.get("x-folio-object-id");
    const image = { object_id: id, url: "/api/media/" + id, content_type: "image/png", width: 1536,
      height: 2048, bytes: png.length, sha256: createHash("sha256").update(png).digest("hex") };
    if (mode === "wrong-id") image.object_id = randomUUID();
    if (mode === "unknown") return Response.json({ error: { code: "task_state_unknown" } }, { status: 409 });
    if (mode === "conflict" || mode === "bad-hash") {
      if (mode === "bad-hash") image.sha256 = "0".repeat(64);
      return Response.json({ image, error: { code: "r2_object_conflict", generated: true } }, { status: 409 });
    }
    return Response.json({ model, data: [image] });
  });
  const cover = await directCover("one", "original", [], signal);
  assert.ok(cover);
  assert.equal(calls.length, 2);
  assert.deepEqual(storage, ["HEAD"]);
  const resume = await directCover("one", "another prompt", [], signal);
  assert.equal(resume?.id, cover.id);
  for (const req of calls) {
    assert.equal(req.url, base + "/images/generations");
    assert.equal(req.redirect, "error");
    assert.equal(req.headers.get("idempotency-key"), calls[0].headers.get("idempotency-key"));
    assert.equal(req.headers.get("x-folio-delivery"), "r2-v1");
    assert.equal((await req.json()).prompt, "original");
    const url = new URL(req.headers.get("x-folio-upload-url")!);
    assert.equal(url.pathname, "/folio-ops-media/media/" + cover.id + ".png");
    assert.equal(url.searchParams.get("X-Amz-SignedHeaders"), "content-type;host;if-none-match");
    assert.equal(url.searchParams.get("X-Amz-Expires"), "900");
  }
  await cover.complete();
  assert.deepEqual(await readdir(dir), []);
  mode = "conflict";
  const edit = await directCover("edit", "change", [randomUUID()], signal);
  assert.ok(edit);
  assert.equal(calls.at(-1)?.url, base + "/images/edits");
  assert.ok((await calls.at(-1)!.formData()).has("image"));
  assert.deepEqual(storage.slice(-3), ["GET", "HEAD", "GET"]);
  for (mode of ["wrong-length", "bad-hash", "unknown", "wrong-id"]) {
    const before: number = calls.length;
    await assert.rejects(directCover(mode, "reject", [], signal));
    assert.equal(calls.length, before + 1);
  }
  process.env.MAGPIE_R2_IMAGE_BASE_URL = process.env.MAGPIE_BASE_URL;
  await assert.rejects(directCover("bad", "reject", [], signal), /直传地址/);
  assert.ok(!storage.includes("PUT"));
});
