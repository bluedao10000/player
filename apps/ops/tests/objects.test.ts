import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { GET } from "../app/api/media/[id]/route";
import { checkStoredImage, mediaObjectId, objects } from "../src/server/db/objects";
import { OpsError } from "../src/server/db/validation";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aS2QAAAAASUVORK5CYII=", "base64");
const changed = Buffer.concat([png, Buffer.from([0])]);
const account = "0123456789abcdef0123456789abcdef";
const r2Credentials = {
  R2_ACCOUNT_ID: account,
  R2_ACCESS_KEY_ID: "test-access-key",
  R2_SECRET_ACCESS_KEY: "test-secret-key",
  R2_BUCKET_NAME: "folio-test",
};

function setEnv(t: TestContext, values: Record<string, string>): void {
  const previous = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]));
  Object.assign(process.env, values);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

function status(expected: number) {
  return (error: unknown) => error instanceof OpsError && error.status === expected;
}

test("local files are available only in demo mode with no R2 configuration", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "folio-objects-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  setEnv(t, {
    OPS_DEMO: "1", OPS_DATA_DIR: root,
    R2_ACCOUNT_ID: "", R2_ACCESS_KEY_ID: "", R2_SECRET_ACCESS_KEY: "", R2_BUCKET_NAME: "",
  });
  const id = randomUUID();
  const url = `/api/media/${id}`;
  assert.equal(mediaObjectId(url), id);
  assert.throws(() => mediaObjectId(`${url}?token=1`), status(400));
  assert.equal(await objects.put(id, png), url);
  assert.equal(await objects.put(id, png), url);
  assert.deepEqual(await objects.get(id), png);
  await checkStoredImage(id);
  await assert.rejects(() => objects.put(id, changed), status(409));
  await assert.rejects(() => objects.get(randomUUID()), status(404));
  assert.deepEqual(await readdir(join(root, "objects")), [`${id}.png`]);
  await objects.remove(id);
  await objects.remove(id);
  assert.deepEqual(await readdir(join(root, "objects")), []);
  await objects.put(id, png);

  process.env.R2_ACCOUNT_ID = account;
  await assert.rejects(() => objects.get(id), status(503));
  await assert.rejects(() => objects.put(id, png), status(503));
  await assert.rejects(() => objects.remove(id), status(503));
  process.env.R2_ACCOUNT_ID = "";
  process.env.OPS_DEMO = "0";
  await assert.rejects(() => objects.get(id), status(503));
});

test("the R2 adapter signs private PNG requests and preserves object immutability", async (t) => {
  setEnv(t, { ...r2Credentials, OPS_DEMO: "1" });
  const id = randomUUID();
  const url = `/api/media/${id}`;
  let uploaded: Buffer<ArrayBuffer> | undefined;
  const fetch = t.mock.method(globalThis, "fetch", async (request: Request) => {
    assert.equal(request.url, `https://${account}.r2.cloudflarestorage.com/folio-test/media/${id}.png`);
    assert.equal(request.redirect, "error");
    assert.match(request.headers.get("authorization") ?? "", /^AWS4-HMAC-SHA256 Credential=test-access-key\/\d{8}\/auto\/s3\/aws4_request/);
    assert.equal(request.url.includes("test-secret-key"), false);
    if (request.method === "PUT") {
      assert.equal(request.headers.get("content-type"), "image/png");
      assert.equal(request.headers.get("if-none-match"), "*");
      assert.match(request.headers.get("x-amz-content-sha256") ?? "", /^[a-f0-9]{64}$/);
      if (uploaded) return new Response(null, { status: 412 });
      const forwarded = new Request(request.url, {
        method: "PUT", headers: request.headers, body: request.body, duplex: "half",
      } as RequestInit);
      uploaded = Buffer.from(await forwarded.arrayBuffer());
      assert.equal(forwarded.headers.get("content-length"), String(uploaded.byteLength));
      return new Response(null);
    }
    if (request.method === "HEAD") {
      return uploaded ? new Response(null, {
        headers: { "content-type": "image/png", "content-length": String(uploaded.length) },
      }) : new Response(null, { status: 404 });
    }
    if (request.method === "DELETE") {
      const existed = Boolean(uploaded);
      uploaded = undefined;
      return new Response(null, { status: existed ? 204 : 404 });
    }
    assert.equal(request.method, "GET");
    return uploaded ? new Response(uploaded) : new Response(null, { status: 404 });
  });
  await assert.rejects(() => objects.get(id), status(404));
  await assert.rejects(() => checkStoredImage(id), status(404));
  assert.equal(await objects.put(id.toUpperCase(), png), url);
  await checkStoredImage(id);
  const lastRequest = fetch.mock.calls.at(-1)?.arguments[0];
  assert(lastRequest instanceof Request);
  assert.equal(lastRequest.method, "HEAD");
  assert.equal(await objects.put(id, png), url);
  assert.deepEqual(uploaded, png);
  await assert.rejects(() => objects.put(id, changed), status(409));
  const response = await GET(new Request(`https://folio.example${url}`), { params: Promise.resolve({ id }) });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "image/png");
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), png);

  const requestCount = fetch.mock.callCount();
  await assert.rejects(() => objects.get("../private"), status(400));
  await assert.rejects(() => objects.remove("../private"), status(400));
  await assert.rejects(() => objects.put(id, Buffer.from("not a PNG")), status(400));
  await assert.rejects(() => objects.put(id, Buffer.alloc(22 * 1024 * 1024 + 1)), status(400));
  assert.equal(fetch.mock.callCount(), requestCount);
  await objects.remove(id);
  await objects.remove(id);
  await assert.rejects(() => objects.get(id), status(404));
});

test("R2 errors and invalid stored PNGs fail closed", async (t) => {
  setEnv(t, { ...r2Credentials, OPS_DEMO: "0" });
  const id = randomUUID();
  let response = () => new Response("private upstream details", { status: 401 });
  t.mock.method(globalThis, "fetch", async () => response());
  await assert.rejects(() => objects.get(id), { message: "图片存储暂不可用", status: 503 });
  await assert.rejects(() => objects.put(id, png), { message: "图片存储暂不可用", status: 503 });
  await assert.rejects(() => objects.remove(id), { message: "图片存储暂不可用", status: 503 });
  response = () => new Response(null, { headers: { "content-type": "image/png", "content-length": String(22 * 1024 * 1024 + 1) } });
  await assert.rejects(() => checkStoredImage(id), status(503));
  response = () => new Response("not a PNG");
  await assert.rejects(() => objects.get(id), status(503));

  response = () => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(22 * 1024 * 1024 + 1));
    },
  }));
  await assert.rejects(() => objects.get(id), status(503));
});
