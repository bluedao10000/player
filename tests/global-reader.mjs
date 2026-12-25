// Run from the repository root against an isolated, local PostgreSQL test server.
// Exercise the built Worker, Node relay and Go API. Never follow the OAuth redirect.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import worker from '../apps/web/sites/global/dist/cloudflare/worker.mjs'

const database = new URL(process.env.KNOWLEDGE_TEST_DATABASE_URL)
assert.equal(database.hostname, '127.0.0.1')
assert.ok(database.port && ['postgresql:', 'postgres:'].includes(database.protocol))
assert.deepEqual([...database.searchParams.keys()].filter(k => k !== 'sslmode'), [])
const db = 'global_smoke_' + randomBytes(8).toString('hex')
const env = { PATH: process.env.PATH, HOME: process.env.HOME }
const pg = { ...env, PGHOST: database.hostname, PGPORT: database.port,
  PGUSER: decodeURIComponent(database.username), PGPASSWORD: decodeURIComponent(database.password) }
database.pathname = '/' + db
const site = process.env.VITE_FOLIO_SITE_ORIGIN || 'https://www.folio.example'
const settings = {
  SITE_URL: site, KNOWLEDGE_API_URL: 'https://relay.example.test',
  GLOBAL_IMAGE_ORIGIN: process.env.VITE_FOLIO_IMAGE_ORIGIN || 'https://img.folio.example',
  GLOBAL_RELAY_SECRET: randomBytes(32).toString('hex'),
  GOOGLE_CLIENT_ID: 'fixture-client', GOOGLE_REDIRECT_URI: site + '/api/auth/google/callback',
  FOLIO_WORKER_FULL_SITE: 'true', FOLIO_WORKER_WECHAT: 'false', FOLIO_LOCALE_ROUTING: 'true',
  ASSETS: { fetch: () => assert.fail('Unexpected asset request') },
}
const dir = await mkdtemp(join(tmpdir(), 'global-smoke-'))
const binary = join(dir, 'api')
const servers = []
const localFetch = globalThis.fetch
async function port() {
  const listener = createServer().listen(0, '127.0.0.1')
  await once(listener, 'listening')
  const value = listener.address().port
  await new Promise(resolve => listener.close(resolve))
  return String(value)
}
async function serve(program, args, vars, origin) {
  const child = spawn(program, args, { env: vars, stdio: ['ignore', 'ignore', 'inherit'] })
  servers.push(child)
  for (let n = 0; n < 100; n++) {
    assert.equal(child.exitCode, null, 'Server exited before health check')
    if (await localFetch(origin + '/healthz').then(r => r.ok).catch(() => false)) return
    await wait(100)
  }
  assert.fail('Server did not start')
}
let created = false
try {
  execFileSync('go', ['build', '-o', binary, './apps/api/cmd/api'], { stdio: 'inherit' })
  execFileSync('createdb', [db], { env: pg })
  created = true
  const identity = { GLOBAL_SITE_URL: site, SITE_URL: site, GOOGLE_CLIENT_ID: settings.GOOGLE_CLIENT_ID,
    GOOGLE_REDIRECT_URI: settings.GOOGLE_REDIRECT_URI }
  const go = { ...env, ...identity, FOLIO_MARKET: 'global', GLOBAL_DATABASE_URL: database.href,
    GOOGLE_CLIENT_SECRET: randomBytes(24).toString('hex'), GIN_MODE: 'release',
    API_HOST: '127.0.0.1', API_PORT: await port() }
  const api = 'http://127.0.0.1:' + go.API_PORT
  execFileSync(binary, ['--migrate-only'], { env: go, stdio: 'inherit' })
  await serve(binary, [], { ...go, KNOWLEDGE_VERIFY_SCHEMA_ONLY: 'true' }, api)
  const relayPort = await port()
  const relay = 'http://127.0.0.1:' + relayPort
  await serve(process.execPath, ['apps/web/sites/global/dist/reader-api/reader-api.js'], {
    ...env, ...identity, KNOWLEDGE_API_URL: api, READER_API_PORT: relayPort,
    FOLIO_GLOBAL_PUBLIC_ONLY: 'false', FOLIO_GLOBAL_READER: 'false',
    GLOBAL_RELAY_SECRET: settings.GLOBAL_RELAY_SECRET, FOLIO_READER_API_UPSTREAM_GLOBAL: 'true',
  }, relay)
  assert.equal((await localFetch(api + '/api/v1/reader/methods')).status, 404)
  assert.equal((await localFetch(api + '/api/v1/knowledge/weekly-updates?region=cn')).status, 400)
  assert.equal((await localFetch(relay + '/reader-auth/methods')).status, 404)
  globalThis.fetch = (url, init) => {
    assert.equal(url.origin, settings.KNOWLEDGE_API_URL)
    assert.ok(url.pathname.startsWith('/reader-auth/'))
    return localFetch(relay + url.pathname + url.search, { ...init, redirect: 'manual' })
  }
  const request = (path, cookie = '') => worker.fetch(new Request(site + path, { headers: { cookie } }), settings)
  const methods = await (await request('/reader-auth/methods')).json()
  assert.equal(methods.google, true)
  assert.equal(methods.wechat, false)
  for (const action of ['paypal/orders', 'payment-orders']) {
    assert.equal((await request('/reader-auth/' + action)).status, 401)
  }
  for (const locale of ['zh', 'en', 'ja', 'ko']) {
    const start = await request('/reader-auth/google/start?locale=' + locale + '&returnTo=/' + locale + '/me')
    assert.equal(start.status, 302)
    const target = new URL(start.headers.get('Location'))
    assert.equal(target.origin, 'https://accounts.google.com')
    assert.equal(target.searchParams.get('redirect_uri'), settings.GOOGLE_REDIRECT_URI)
    assert.equal(target.searchParams.get('code_challenge_method'), 'S256')
    const cookie = start.headers.getSetCookie().find(c => c.startsWith('folio_google_flow='))
    assert.match(cookie, /Path=\/api\/auth\/google\/callback; Secure; HttpOnly; SameSite=Lax/)
    const path = '/api/auth/google/callback?error=access_denied&state=' + target.searchParams.get('state')
    for (const expected of ['cancelled', 'expired']) {
      const result = await request(path, cookie.split(';')[0])
      assert.equal(result.status, 303)
      const location = new URL(result.headers.get('Location'), site)
      assert.equal(location.searchParams.get('google'), expected)
      if (expected === 'cancelled') {
        assert.equal(location.pathname, '/' + locale + '/login')
        assert.equal(location.searchParams.get('returnTo'), '/' + locale + '/me')
      }
    }
  }
  console.log('PASS isolated Global migration, payment gates and four-locale Google redirect, cancellation and replay')
} finally {
  globalThis.fetch = localFetch
  for (const child of servers.reverse()) {
    if (child.exitCode !== null || child.signalCode !== null) continue
    const stopped = once(child, 'exit')
    child.kill()
    await stopped
  }
  if (created) execFileSync('dropdb', [db], { env: pg })
  await rm(dir, { recursive: true, force: true })
}
