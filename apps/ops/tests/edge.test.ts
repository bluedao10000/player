import assert from "node:assert/strict";
import test from "node:test";
import { handleEdge, runDiscoveryCron, runMetricsCron, type EdgeEnvironment } from "../cloudflare/edge";
import { cronPath, discoveryCronPath, editorEmailHeader } from "../src/server/access";

const id = "123e4567-e89b-42d3-a456-426614174000";
const mediaPath = "/api/media/" + id;
const workstationOrigin = "https://ops.example.test";
const authorization = "Basic " + btoa("ops:edge-password");
const bytes = new Uint8Array([137, 80, 78, 71]);

function request(path: string, init?: RequestInit): Request {
  return new Request(workstationOrigin + path, init);
}

function environment(overrides: Partial<EdgeEnvironment> = {}): EdgeEnvironment {
  return {
    OPS_ACCESS_TOKEN: "edge-password",
    MEDIA_BUCKET: {
      get: async () => null,
      head: async () => null,
    },
    ...overrides,
  };
}

test("Media authenticates before R2, serves private PNGs and never wakes the app", async () => {
  const reads: string[] = [];
  const env = environment({
    MEDIA_BUCKET: {
      get: async (key) => {
        reads.push(key);
        return key.endsWith(id + ".png") ? { body: new Response(bytes).body!, size: bytes.length } : null;
      },
      head: async (key) => {
        reads.push(key);
        return { size: bytes.length };
      },
    },
  });
  const noContainer = async () => assert.fail("Media should never wake a container");
  assert.equal((await handleEdge(request(mediaPath), env, noContainer)).status, 401);
  assert.equal((await handleEdge(request("/api/media/invalid", { headers: { authorization } }), env, noContainer)).status, 404);
  assert.deepEqual(reads, []);
  const image = await handleEdge(request(mediaPath, { headers: { authorization } }), env, noContainer);
  assert.equal(image.status, 200);
  assert.equal(image.headers.get("Content-Type"), "image/png");
  assert.equal(image.headers.get("Cache-Control"), "private, max-age=60");
  assert.equal(image.headers.get("X-Content-Type-Options"), "nosniff");
  assert.deepEqual(new Uint8Array(await image.arrayBuffer()), bytes);
  const head = await handleEdge(request(mediaPath, { method: "HEAD", headers: { authorization } }), env, noContainer);
  assert.equal(head.body, null);
  assert.equal(head.headers.get("Content-Length"), String(bytes.length));
  assert.deepEqual(reads, ["media/" + id + ".png", "media/" + id + ".png"]);
  assert.equal((await handleEdge(request("/api/media/00000000-0000-0000-0000-000000000000", {
    headers: { authorization },
  }), env, noContainer)).status, 404);
});

test("Forwarding preserves open SSE streams and strips untrusted identity and transport headers", { timeout: 3000 }, async () => {
  const encoder = new TextEncoder();
  let stream: ReadableStreamDefaultController<Uint8Array>;
  const upstreamHeaders = { "Content-Type": "text/event-stream; charset=utf-8", [editorEmailHeader]: "internal" };
  const response = await handleEdge(request("/api/chat", {
    method: "POST",
    body: "{}",
    headers: {
      authorization,
      "Content-Type": "application/json",
      "Accept-Encoding": "gzip",
      origin: workstationOrigin,
      [editorEmailHeader]: "spoof",
      "cf-access-authenticated-user-email": "spoof",
      "cf-container-target-port": "9001",
      "x-middleware-subrequest": "spoof",
    },
  }), environment(), async (forwarded, slot) => {
    assert.equal(slot, 0);
    assert.equal(await forwarded.text(), "{}");
    assert.equal(forwarded.headers.get("Accept-Encoding"), "identity");
    for (const name of [editorEmailHeader, "cf-access-authenticated-user-email", "cf-container-target-port", "x-middleware-subrequest"]) {
      assert.equal(forwarded.headers.has(name), false);
    }
    return new Response(new ReadableStream({
      start(controller) {
        stream = controller;
        stream.enqueue(encoder.encode("data: first\n\n"));
      },
    }), { headers: upstreamHeaders });
  });
  assert.equal(response.headers.get("Cache-Control"), "private, no-store, no-transform");
  assert.equal(response.headers.get("X-Accel-Buffering"), "no");
  assert.equal(response.headers.has(editorEmailHeader), false);
  const reader = response.body!.getReader();
  assert.equal(new TextDecoder().decode((await reader.read()).value), "data: first\n\n");
  stream!.enqueue(encoder.encode("data: last\n\n"));
  stream!.close();
  assert.equal(new TextDecoder().decode((await reader.read()).value), "data: last\n\n");
  assert.equal((await reader.read()).done, true);
});

test("Database egress is inaccessible through Worker ingress; machine paths authorize before waking the app", async () => {
  const noContainer = async () => assert.fail("Rejected requests should not wake a container");
  const env = environment({ CRON_SECRET: "cron-test", METRICS_TOKEN: "metrics-test" });
  const internal = new Request("http://folio-db.internal/", {
    method: "POST", headers: { authorization, "Content-Type": "application/json" },
    body: JSON.stringify({ method: "list", args: [] }),
  });
  assert.equal((await handleEdge(internal, env, noContainer)).status, 404);

  const post = (path: string, auth: string) => request(path, { method: "POST", headers: { authorization: auth } });
  assert.equal((await handleEdge(post(cronPath, authorization), env, noContainer)).status, 401);
  assert.equal((await handleEdge(post(discoveryCronPath, authorization), env, noContainer)).status, 401);
  assert.equal((await handleEdge(post(discoveryCronPath, "Bearer metrics-test"), env, noContainer)).status, 401);
  assert.equal((await handleEdge(request(discoveryCronPath), env, noContainer)).status, 405);
  assert.equal((await handleEdge(post("/api/metrics", "Bearer cron-test"), env, noContainer)).status, 401);
  const valid = await handleEdge(post("/api/metrics", "Bearer metrics-test"), env, async (forwarded, slot) => {
    assert.equal(slot, 0);
    assert.equal(forwarded.headers.get("authorization"), "Bearer metrics-test");
    return Response.json({ ok: true });
  });
  assert.equal(valid.status, 200);
});

test("Discovery cron uses the private container in active and shadow modes without metrics", async () => {
  const noContainer = async () => assert.fail("Disabled or unauthenticated discovery should not wake a container");
  for (const mode of [undefined, "", "off", "unexpected"]) {
    await runDiscoveryCron({ OPS_DISCOVERY_MODE: mode, CRON_SECRET: "cron-test" }, noContainer);
  }
  await assert.rejects(runDiscoveryCron({ OPS_DISCOVERY_MODE: "active" }, noContainer), /CRON_SECRET/);
  for (const mode of ["active", "shadow"]) {
    let responseCancelled = false;
    await runDiscoveryCron({ OPS_DISCOVERY_MODE: mode, CRON_SECRET: "cron-test" }, async (outgoing, slot) => {
      assert.equal(slot, 0);
      assert.equal(outgoing.method, "POST");
      assert.equal(outgoing.url, "https://folio-ops.internal" + discoveryCronPath);
      assert.equal(outgoing.headers.get("Authorization"), "Bearer cron-test");
      return new Response(new ReadableStream({ cancel() { responseCancelled = true; } }));
    });
    assert.ok(responseCancelled);
  }
});

test("A failed discovery request hides container errors and leaves metrics independent", async () => {
  const env = {
    CRON_SECRET: "cron-test", OPS_DISCOVERY_MODE: "active", PLAYER_METRICS_URL: "https://player.example.test/metrics",
  };
  const forwarded: string[] = [];
  const jobs = await Promise.allSettled([
    runMetricsCron(env, async (request) => {
      forwarded.push(new URL(request.url).pathname);
      return new Response(null, { status: 204 });
    }),
    runDiscoveryCron(env, async (request) => {
      forwarded.push(new URL(request.url).pathname);
      throw new Error("private endpoint details");
    }),
  ]);
  assert.deepEqual(forwarded, [cronPath, discoveryCronPath]);
  assert.deepEqual(jobs, [
    { status: "fulfilled", value: undefined },
    { status: "rejected", reason: new Error("Discovery cron failed") },
  ]);
});

test("Scheduled metrics stays idle until configured and sends a private authenticated POST", async () => {
  const noContainer = async () => assert.fail("Unconfigured cron should not wake a container");
  await runMetricsCron({ CRON_SECRET: "cron-test" }, noContainer);
  const source = { PLAYER_METRICS_URL: "https://player.example.test/metrics" };
  await assert.rejects(runMetricsCron(source, noContainer), /CRON_SECRET/);
  await runMetricsCron({ ...source, CRON_SECRET: "cron-test" }, async (outgoing, slot) => {
    assert.equal(slot, 0);
    assert.equal(outgoing.method, "POST");
    assert.equal(new URL(outgoing.url).pathname, cronPath);
    assert.equal(outgoing.headers.get("Authorization"), "Bearer cron-test");
    return new Response(null, { status: 204 });
  });
  await assert.rejects(runMetricsCron(
    { ...source, CRON_SECRET: "cron-test" }, async () => new Response(null, { status: 503 }),
  ), /HTTP 503/);
});
