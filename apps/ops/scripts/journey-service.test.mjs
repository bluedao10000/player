import assert from "node:assert/strict";
import { createServer } from "node:net";
import { test } from "node:test";
import { startLocalService } from "./journey-service.mjs";

async function port() {
  const server = createServer();
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const value = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return value;
}
const gone = pid => {
  assert.throws(() => process.kill(pid, 0), error => error.code === "ESRCH", "Service survived cleanup");
};
function service(port, status) {
  return `require('node:http').createServer((req,res)=>{res.writeHead(${status});res.end()})
    .listen(${port},'127.0.0.1',()=>console.log(process.pid))`;
}

test("a failed readiness response cannot pass and leaves no service running", { timeout: 10_000 }, async () => {
  const value = await port();
  let output = "";
  const started = Date.now();
  await assert.rejects(startLocalService({
    command: process.execPath, args: ["-e", service(value, 500)], probe: `http://127.0.0.1:${value}`,
    startupTimeoutMs: 800, onOutput: chunk => { output += chunk; },
  }), /expected HTTP 200, last HTTP 500/);
  assert(Date.now() - started < 4_000, "Readiness deadline multiplied by request timeouts");
  gone(Number(output.trim()));
});

test("a protected service may explicitly require 401 and cleanup is idempotent", { timeout: 10_000 }, async () => {
  const value = await port();
  let output = "";
  const server = await startLocalService({
    command: process.execPath, args: ["-e", service(value, 401)], probe: `http://127.0.0.1:${value}`,
    expectedStatus: 401, onOutput: chunk => { output += chunk; },
  });
  await server.stop();
  await server.stop();
  gone(Number(output.trim()));
});

test("a missing service executable rejects without an uncaught process error", { timeout: 10_000 }, async () => {
  await assert.rejects(startLocalService({
    command: "/no-such-folio-test-service", probe: "http://127.0.0.1:1", startupTimeoutMs: 500,
  }), /ENOENT/);
});

test("a redirect to a healthy login page is not a healthy service", { timeout: 6000 }, async () => {
  const value = await port();
  const code = `require('node:http').createServer((req, res) => {
    if (req.url === '/healthz') res.writeHead(302, { location: '/login' });
    else res.writeHead(200);
    res.end();
  }).listen(${value}, '127.0.0.1')`;
  let server;
  try {
    await assert.rejects(async () => {
      server = await startLocalService({
        command: process.execPath, args: ["-e", code], probe: `http://127.0.0.1:${value}/healthz`,
        startupTimeoutMs: 1000,
      });
    }, /expected HTTP 200, last HTTP 302/);
  } finally {
    await server?.stop();
  }
});

for (const pipes of ["inherit", "ignore"]) test(`shutdown kills TERM-resistant descendants with stdio=${pipes}`, {
  timeout: 10_000, skip: process.platform === "win32",
}, async () => {
  const value = await port();
  const code = `
    const child = require('node:child_process').spawn(process.execPath, ['-e',
      "process.on('SIGTERM',()=>{});setTimeout(()=>process.exit(),8000);process.send('ready')"],
      {stdio:['ignore','${pipes}','${pipes}','ipc']});
    child.on('message',()=>{console.log(child.pid);${service(value, 200)}});
  `;
  let output = "";
  const server = await startLocalService({
    command: process.execPath, args: ["-e", code], probe: `http://127.0.0.1:${value}`,
    shutdownTimeoutMs: 100, killTimeoutMs: 2_000, onOutput: chunk => { output += chunk; },
  });
  await server.stop();
  const pids = output.trim().split(/\s+/).map(Number);
  assert.equal(pids.length, 2);
  for (const pid of pids) gone(pid);
});
