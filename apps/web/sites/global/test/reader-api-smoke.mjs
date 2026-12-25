import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { createServer as createViteServer } from 'vite'

const entry = fileURLToPath(new URL('../dist/reader-api/reader-api.js', import.meta.url))
const host = '127.0.0.1'
const imagePath = '/art/bebop/spike.webp'

async function listen(server) {
  server.listen(0, host)
  await once(server, 'listening')
  return server.address().port
}

async function withReaderApi(overrides, verify) {
  const probe = createServer()
  const port = await listen(probe)
  await new Promise((resolve, reject) => probe.close(error => error ? reject(error) : resolve()))
  const server = spawn(process.execPath, [entry], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      SITE_URL: undefined,
      GLOBAL_IMAGE_ORIGIN: undefined,
      GLOBAL_CONTENT_API_URL: undefined,
      READER_PUBLIC_ORIGIN: undefined,
      FOLIO_GLOBAL_PUBLIC_ONLY: 'false',
      FOLIO_GLOBAL_READER: 'false',
      READER_API_TRUSTED_PROXY_IP: undefined,
      READER_API_HOST: host,
      READER_API_PORT: String(port),
      ...overrides,
    },
  })
  const closed = once(server, 'close')
  let output = ''
  for (const stream of [server.stdout, server.stderr]) stream.on('data', chunk => { output += chunk })

  try {
    const url = 'http://' + host + ':' + port
    let ready = false
    for (let attempt = 0; attempt < 50 && !ready && server.exitCode === null; attempt++) {
      try {
        const health = await fetch(url + '/healthz', { signal: AbortSignal.timeout(250) })
        ready = health.ok && (await health.text()) === 'ok\n'
      } catch {
        await delay(50)
      }
    }
    assert.ok(ready, 'Built reader API did not start:\n' + output)
    await verify(url)
  } finally {
    const forceExit = setTimeout(() => server.kill('SIGKILL'), 3000)
    server.kill('SIGTERM')
    try {
      const [code, signal] = await closed
      assert.equal(signal, null, 'Reader API failed to shut down gracefully:\n' + output)
      assert.equal(code, 0, output)
    } finally {
      clearTimeout(forceExit)
    }
  }
}

test('built Node entry serves health, domestic and mixed sitemap routes, and bundled Global WebP', async t => {
  const seen = []
  let sitemapAvailable = true
  const fixture = createServer((request, response) => {
    seen.push(request.url)
    if (request.url !== '/api/v1/knowledge/sitemap-entries') {
      response.writeHead(404).end()
      return
    }
    if (!sitemapAvailable) {
      response.writeHead(503).end()
      return
    }
    response.setHeader('Content-Type', 'application/json').end(JSON.stringify({
      items: [{ href: '/work/cowboy-bebop', lastmod: '2026-01-01' }],
    }))
  })
  const upstreamPort = await listen(fixture)
  t.after(() => new Promise(resolve => fixture.close(resolve)))
  const knowledge = 'http://' + host + ':' + upstreamPort

  await withReaderApi({ NODE_ENV: 'development', SITE_URL: 'http://reader.example', KNOWLEDGE_API_URL: knowledge }, async url => {
    const domestic = await fetch(url + '/sitemap.xml')
    assert.equal(domestic.status, 200)
    assert.equal(domestic.headers.get('Cache-Control'), 'public, max-age=300')
    assert.match(await domestic.text(), /<loc>https:\/\/www\.folio\.example\/work\/cowboy-bebop<\/loc>/)
    const english = await fetch(url + '/en/sitemap.xml')
    assert.equal(english.status, 200)
    assert.match(await english.text(), /<loc>http:\/\/reader\.example\/en\/anime\/cowboy-bebop<\/loc>/)
    assert.equal((await fetch(url + imagePath)).status, 404)
  })

  await withReaderApi({ NODE_ENV: 'production', SITE_URL: 'https://reader.example', KNOWLEDGE_API_URL: knowledge }, async url => {
    const calls = seen.length
    for (const path of ['/sitemap.xml', '/robots.txt']) {
      for (const method of ['GET', 'HEAD']) {
        const result = await fetch(url + path, { method })
        assert.equal(result.status, 503)
        assert.equal(result.headers.get('Cache-Control'), 'no-store')
        if (method === 'HEAD') assert.equal(result.body, null)
        else assert.doesNotMatch(await result.text(), /folio\.example|reader\.example/)
      }
    }
    assert.equal(seen.length, calls)
  })

  await withReaderApi({
    NODE_ENV: 'production', SITE_URL: 'https://reader.example', READER_PUBLIC_ORIGIN: 'https://CATALOG.example:443/', KNOWLEDGE_API_URL: knowledge,
  }, async url => {
    const sitemap = await fetch(url + '/sitemap.xml')
    assert.equal(sitemap.status, 200)
    assert.match(sitemap.headers.get('Content-Type'), /^application\/xml/)
    assert.deepEqual([...((await sitemap.text()).matchAll(/<loc>([^<]+)<\/loc>/g))].map(([, loc]) => loc),
      ['/', '/works', '/characters', '/stories', '/work/cowboy-bebop'].map(path => 'https://catalog.example' + path))
    const head = await fetch(url + '/sitemap.xml', { method: 'HEAD' })
    assert.equal(head.status, 200)
    assert.equal(head.headers.get('Cache-Control'), sitemap.headers.get('Cache-Control'))
    assert.equal(head.headers.get('Content-Type'), sitemap.headers.get('Content-Type'))
    assert.equal(head.body, null)
    assert.match(await (await fetch(url + '/robots.txt')).text(), /Sitemap: https:\/\/catalog.example\/sitemap.xml/)
    assert.equal((await fetch(url + '/api/v1/knowledge/sitemap-entries')).status, 404)
    sitemapAvailable = false
    for (const method of ['GET', 'HEAD']) {
      const failure = await fetch(url + '/sitemap.xml', { method })
      assert.equal(failure.status, 503)
      assert.equal(failure.headers.get('Cache-Control'), 'no-store')
      assert.equal(failure.headers.get('Retry-After'), '60')
      if (method === 'HEAD') assert.equal(failure.body, null)
      else assert.match(await failure.text(), /temporarily unavailable/)
    }
  })

  await withReaderApi({
    NODE_ENV: 'production', SITE_URL: 'https://reader.example', FOLIO_GLOBAL_PUBLIC_ONLY: 'true', KNOWLEDGE_API_URL: knowledge,
  }, async url => {
    const robots = await fetch(url + '/robots.txt')
    assert.equal(robots.status, 200)
    assert.match(await robots.text(), /Sitemap: https:\/\/reader\.example\/en\/sitemap.xml/)
    const image = await fetch(url + imagePath)
    assert.equal(image.status, 200)
    assert.equal(image.headers.get('Content-Type'), 'image/webp')
    const expected = await readFile(new URL('../public' + imagePath, import.meta.url))
    assert.deepEqual(Buffer.from(await image.arrayBuffer()), expected)
    const head = await fetch(url + imagePath, { method: 'HEAD' })
    assert.equal(head.status, 200)
    assert.equal(head.headers.get('Content-Type'), 'image/webp')
    assert.equal(head.body, null)
  })
  assert.deepEqual(seen, Array(6).fill('/api/v1/knowledge/sitemap-entries'))
})

test('Worker forwards percent-encoded Unicode branch memory history through the built Node gateway', async t => {
  const token = 'a'.repeat(64)
  const branch = 'exploration/tidepost/branches/00000000-0000-4000-8000-000000000001/memories/'
  const session = '00000000-0000-4000-8000-000000000002'
  const history = `${branch}${encodeURIComponent('码头')}/history?session=${session}`
  const seen = []
  const fixture = createServer((request, response) => {
    seen.push([request.url, request.headers.authorization])
    response.setHeader('Content-Type', 'application/json').end(JSON.stringify({ items: ['码头'] }))
  })
  const upstreamPort = await listen(fixture)
  t.after(() => new Promise(resolve => fixture.close(resolve)))

  const vite = await createViteServer({
    root: fileURLToPath(new URL('..', import.meta.url)),
    configFile: false,
    server: { middlewareMode: true, ws: false, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  })
  t.after(() => vite.close())
  const { default: worker } = await vite.ssrLoadModule('/src/cloudflare-worker.ts')
  const { siteOrigin } = await vite.ssrLoadModule('/src/site.ts')
  const { imageOrigin } = await vite.ssrLoadModule('/src/lib/images.ts')
  const businessOrigin = 'https://business.example'
  const bindings = {
    SITE_URL: siteOrigin,
    GLOBAL_IMAGE_ORIGIN: imageOrigin,
    KNOWLEDGE_API_URL: businessOrigin,
    FOLIO_WORKER_FULL_SITE: 'true',
    FOLIO_WORKER_WECHAT: 'false',
    GLOBAL_RELAY_SECRET: 'fixture-private-relay',
    ASSETS: { fetch: () => assert.fail('Unexpected asset lookup') },
  }
  const init = { headers: { Cookie: 'folio_reader=' + token } }
  await withReaderApi({
    KNOWLEDGE_API_URL: 'http://' + host + ':' + upstreamPort,
    FOLIO_READER_API_UPSTREAM_GLOBAL: 'true', GLOBAL_RELAY_SECRET: bindings.GLOBAL_RELAY_SECRET,
  }, async nodeOrigin => {
    const realFetch = globalThis.fetch
    const bridge = t.mock.method(globalThis, 'fetch', (url, options) => {
      assert.equal(url.origin, businessOrigin)
      return realFetch(nodeOrigin + url.pathname + url.search, options)
    })
    const send = action => worker.fetch(new Request(siteOrigin + '/reader-auth/' + action, init), bindings)
    const response = await send(history)
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { items: ['码头'] })
    assert.equal(bridge.mock.calls[0].arguments[0].href, businessOrigin + '/reader-auth/' + history)

    for (const action of [branch + '码%2F头/history', branch + '码%5C头/history', branch + '%E7/history', 'callback%2Fwechat']) {
      assert.equal((await send(action)).status, 404)
      assert.equal((await realFetch(nodeOrigin + '/reader-auth/' + action, init)).status, 404)
    }
    assert.equal(bridge.mock.callCount(), 1)
    assert.deepEqual(seen, [['/api/v1/global-reader/' + history, 'Bearer ' + token]])
  })
})
