import assert from "node:assert/strict";
import test from "node:test";
import { authorize, cronPath, discoveryCronPath, editorEmailHeader, editorRequestHeaders } from "../src/server/access";

const workstationOrigin = "https://ops.example.test";
const issuer = "https://folio-test.cloudflareaccess.com";
const audience = "folio-test-audience";
const credentials = "Basic " + btoa("ops:test-password");
const accessEnv = { CF_ACCESS_TEAM_DOMAIN: issuer, CF_ACCESS_AUD: audience, OPS_ACCESS_TOKEN: "test-password" };

async function rsaKey() {
  return crypto.subtle.generateKey({
    name: "RSASSA-PKCS1-v1_5",
    modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]),
    hash: "SHA-256",
  }, true, ["sign", "verify"]);
}

async function jwt(key: CryptoKey, kid: string, claims: Record<string, unknown> = {}, algorithm = "RS256") {
  const now = Math.floor(Date.now() / 1000);
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const payload = {
    iss: issuer, aud: [audience], email: "editor@example.test", type: "app",
    iat: now - 1, nbf: now - 1, exp: now + 60, ...claims,
  };
  const signed = encode({ alg: algorithm, kid }) + "." + encode(payload);
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(signed));
  return signed + "." + Buffer.from(signature).toString("base64url");
}

function request(path: string, init?: RequestInit): Request {
  return new Request(workstationOrigin + path, init);
}

function accessRequest(token: string): Request {
  return request("/gallery", {
    headers: {
      "cf-access-jwt-assertion": token,
      "cf-access-authenticated-user-email": "spoof@example.test",
      [editorEmailHeader]: "spoof@example.test",
    },
  });
}

function rejection(result: Awaited<ReturnType<typeof authorize>>, status: number): Response {
  assert.ok(result instanceof Response);
  assert.equal(result.status, status);
  return result;
}

test("Access verifies JWT signature, destination, lifetime and identity and refreshes rotated keys", async (t) => {
  const first = await rsaKey();
  const rotated = await rsaKey();
  const firstJwk = await crypto.subtle.exportKey("jwk", first.publicKey);
  const rotatedJwk = await crypto.subtle.exportKey("jwk", rotated.publicKey);
  let jwks = [{ ...firstJwk, kid: "first" }];
  const getKeys = t.mock.method(globalThis, "fetch", async (input: string) => {
    assert.equal(input, issuer + "/cdn-cgi/access/certs");
    return Response.json({ keys: jwks });
  });

  const valid = accessRequest(await jwt(first.privateKey, "first"));
  const identity = await authorize(valid, { ...accessEnv, OPS_BASIC_EDITOR_EMAIL: "basic@example.test" });
  assert.deepEqual(identity, { email: "editor@example.test" });
  assert.ok(!(identity instanceof Response));
  const headers = editorRequestHeaders(valid, identity);
  assert.equal(headers.get(editorEmailHeader), "editor@example.test");
  assert.equal(headers.has("cf-access-authenticated-user-email"), false);

  rejection(await authorize(accessRequest(await jwt(rotated.privateKey, "first")), accessEnv), 403);
  const invalidClaims = [
    { iss: "https://untrusted.cloudflareaccess.com" },
    { aud: ["different-app"] },
    { exp: 1 },
    { iat: Math.floor(Date.now() / 1000) + 120, exp: Math.floor(Date.now() / 1000) + 300 },
    { nbf: Math.floor(Date.now() / 1000) + 120, exp: Math.floor(Date.now() / 1000) + 300 },
    { email: undefined },
    { type: "org" },
  ];
  for (const claims of invalidClaims) {
    rejection(await authorize(accessRequest(await jwt(first.privateKey, "first", claims)), accessEnv), 403);
  }
  rejection(await authorize(accessRequest(await jwt(first.privateKey, "first", {}, "HS256")), accessEnv), 403);
  assert.equal(getKeys.mock.callCount(), 1);

  jwks = [{ ...firstJwk, kid: "first" }, { ...rotatedJwk, kid: "rotated" }];
  assert.deepEqual(await authorize(accessRequest(await jwt(rotated.privateKey, "rotated")), accessEnv), {
    email: "editor@example.test",
  });
  assert.equal(getKeys.mock.callCount(), 2);
  rejection(await authorize(accessRequest(await jwt(rotated.privateKey, "unknown")), accessEnv), 403);
  assert.equal(getKeys.mock.callCount(), 2);
});

test("Basic authentication is the fallback when both Access settings are absent", async () => {
  const forged = request("/assets", {
    headers: { authorization: credentials, [editorEmailHeader]: "spoof@example.test" },
  });
  rejection(await authorize(forged, accessEnv), 403);
  rejection(await authorize(forged, { ...accessEnv, CF_ACCESS_AUD: "" }), 503);
  const fallback = { OPS_ACCESS_TOKEN: "test-password" };
  const basic = await authorize(forged, fallback);
  assert.ok(!(basic instanceof Response));
  assert.equal(editorRequestHeaders(forged, basic).has(editorEmailHeader), false);
  assert.match(rejection(await authorize(request("/assets"), fallback), 401).headers.get("WWW-Authenticate")!, /^Basic/);

  const demoEnv = { OPS_DEMO: "1" };
  const loopback = new Request("http://localhost:3000/api/chat", {
    method: "POST", headers: { host: "127.0.0.1:3000", origin: "http://127.0.0.1:3000", "content-type": "application/json" },
  });
  assert.deepEqual(await authorize(loopback, { OPS_DEMO: "1" }, true), { email: undefined });
  const local = new Request("http://127.0.0.1:3000/gallery");
  assert.ok(!((await authorize(local, demoEnv, true)) instanceof Response));
  rejection(await authorize(local, demoEnv), 503);
  rejection(await authorize(request("/gallery", { headers: { host: "localhost" } }), demoEnv, true), 503);
});

test("A configured Basic editor email is inserted only after successful non-demo authentication", async () => {
  const fallback = { OPS_ACCESS_TOKEN: "test-password", OPS_BASIC_EDITOR_EMAIL: "editor@example.test" };
  const forged = { [editorEmailHeader]: "spoof@example.test", "cf-access-authenticated-user-email": "spoof@example.test" };
  const verified = request("/api/discovery", { headers: { ...forged, authorization: credentials } });
  const identity = await authorize(verified, fallback);
  assert.ok(!(identity instanceof Response));
  assert.equal(editorRequestHeaders(verified, identity).get(editorEmailHeader), "editor@example.test");
  rejection(await authorize(request("/api/discovery", { headers: forged }), fallback), 401);
  rejection(await authorize(verified, { ...fallback, CF_ACCESS_TEAM_DOMAIN: issuer }), 503);

  const local = new Request("http://localhost:3000/api/discovery", { headers: forged });
  for (const entry of [verified, local]) {
    const demo = await authorize(entry, {
      OPS_DEMO: "1", OPS_BASIC_EDITOR_EMAIL: fallback.OPS_BASIC_EDITOR_EMAIL,
      OPS_ACCESS_TOKEN: entry === verified ? fallback.OPS_ACCESS_TOKEN : undefined,
    }, true);
    assert.ok(!(demo instanceof Response));
    assert.equal(editorRequestHeaders(entry, demo).has(editorEmailHeader), false);
  }
  const malformed = await authorize(verified, { ...fallback, OPS_BASIC_EDITOR_EMAIL: "editor\n@example.test" });
  assert.ok(!(malformed instanceof Response));
  assert.equal(editorRequestHeaders(verified, malformed).has(editorEmailHeader), false);
});

test("Editor mutations enforce origin and JSON; machine paths require separate credentials", async () => {
  const editor = { ...accessEnv, CF_ACCESS_AUD: "", CF_ACCESS_TEAM_DOMAIN: "", OPS_ORIGIN: workstationOrigin };
  const headers = { authorization: credentials, origin: workstationOrigin, "content-type": "application/json" };
  assert.ok(!((await authorize(request("/api/packs", { method: "POST", headers }), editor)) instanceof Response));
  rejection(await authorize(request("/api/packs", {
    method: "POST", headers: { ...headers, origin: "https://other.example.test" },
  }), editor), 403);
  rejection(await authorize(request("/api/packs", {
    method: "POST", headers: { ...headers, "content-type": "text/plain" },
  }), editor), 415);

  const machine = { ...accessEnv, CRON_SECRET: "cron-secret", METRICS_TOKEN: "metrics-secret" };
  const machineRequest = (path: string, token: string) => request(path, {
    method: "POST", headers: { authorization: "Bearer " + token },
  });
  assert.ok(!((await authorize(machineRequest(cronPath, "cron-secret"), machine)) instanceof Response));
  assert.ok(!((await authorize(machineRequest("/api/metrics", "metrics-secret"), machine)) instanceof Response));
  rejection(await authorize(machineRequest(cronPath, "metrics-secret"), machine), 401);
  rejection(await authorize(machineRequest("/api/metrics", "cron-secret"), machine), 401);
  const metricsOnly = { ...machine, CRON_SECRET: "", OPS_METRICS_CRON_SECRET: "metrics-only" };
  assert.deepEqual(await authorize(machineRequest(cronPath, "metrics-only"), metricsOnly), {});
  rejection(await authorize(machineRequest(cronPath, "cron-secret"), metricsOnly), 401);
  for (const path of [discoveryCronPath, "/api/internal/batches"])
    rejection(await authorize(machineRequest(path, "metrics-only"), metricsOnly), 503);
  rejection(await authorize(request(cronPath), machine), 405);
  assert.deepEqual(await authorize(machineRequest(discoveryCronPath, "cron-secret"), machine), {});
  rejection(await authorize(machineRequest(discoveryCronPath, "metrics-secret"), machine), 401);
  rejection(await authorize(machineRequest(discoveryCronPath, "cron-secret"), { ...machine, CRON_SECRET: "" }), 503);
  assert.equal(rejection(await authorize(request(discoveryCronPath), machine), 405).headers.get("Allow"), "POST");
});
