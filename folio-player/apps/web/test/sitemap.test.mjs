import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

async function seoServer(t) {
  const { NODE_ENV, READER_PUBLIC_ORIGIN } = process.env
  t.after(() => {
    if (NODE_ENV === undefined) delete process.env.NODE_ENV
    else process.env.NODE_ENV = NODE_ENV
    if (READER_PUBLIC_ORIGIN === undefined) delete process.env.READER_PUBLIC_ORIGIN
    else process.env.READER_PUBLIC_ORIGIN = READER_PUBLIC_ORIGIN
  })
  const vite = await createServer({
    root: fileURLToPath(new URL('..', import.meta.url)),
    configFile: false,
    server: { middlewareMode: true, ws: false, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  })
  t.after(() => vite.close())
  return vite
}

test('domestic sitemap and robots reject requests in production without a public origin', async t => {
  const vite = await seoServer(t)
  process.env.NODE_ENV = 'production'
  delete process.env.READER_PUBLIC_ORIGIN
  const log = t.mock.method(console, 'error', () => {})
  const upstream = t.mock.method(globalThis, 'fetch', async () => Response.json({ items: [] }))
  const { sitemap, robots } = await vite.ssrLoadModule('/src/features/seo/sitemap.server.ts')
  for (const response of [robots(), await sitemap(), await sitemap(true)]) {
    assert.equal(response.status, 503)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    assert.equal(await response.text(), '')
  }
  assert.match(log.mock.calls[0].arguments[0], /READER_PUBLIC_ORIGIN is required in production/)
  assert.equal(upstream.mock.callCount(), 0)
})

test('domestic sitemap and robots share the configured public origin in production', async t => {
  const vite = await seoServer(t)
  const publicOrigin = '/src/features/seo/public-origin.server.ts'
  process.env.NODE_ENV = 'development'
  delete process.env.READER_PUBLIC_ORIGIN
  assert.equal((await vite.ssrLoadModule(publicOrigin + '?local')).readerPublicOrigin, 'https://www.folio.example')
  process.env.NODE_ENV = 'production'
  const invalidOrigins = [
    '', 'http://content.example.test', 'https://reader:test-password@content.example.test',
    'https://@content.example.test', 'https://content.example.test/path',
    'https://content.example.test/./', 'https://content.example.test?', 'https://content.example.test/#',
    'https://content.example.test\\path', 'https://content.example.test\n',
  ]
  for (const [index, invalid] of invalidOrigins.entries()) {
    t.mock.method(console, 'error', () => {})
    process.env.READER_PUBLIC_ORIGIN = invalid
    await assert.rejects(
      vite.ssrLoadModule(publicOrigin + '?invalid=' + index),
      /READER_PUBLIC_ORIGIN must be a bare HTTPS origin/,
    )
    t.mock.restoreAll()
  }

  process.env.READER_PUBLIC_ORIGIN = 'https://CONTENT.example.test:443/'
  const { sitemap, robots } = await vite.ssrLoadModule('/src/features/seo/sitemap.server.ts')
  const upstream = t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(new URL(url).pathname, '/api/v1/knowledge/sitemap-entries')
    return Response.json({ items: [
      { href: '/story/sample', lastmod: null },
      { href: '/work/sample', lastmod: null },
      { href: '/work/sample/chapter/four', lastmod: '2026-10-20T01:25:00Z' },
      { href: 'https://wrong.example.test/work/sample', lastmod: null },
      { href: '/api/v1/knowledge/sitemap-entries', lastmod: null },
    ] })
  })
  process.env.READER_PUBLIC_ORIGIN = 'https://changed.example.test'
  const get = await sitemap()
  const head = await sitemap(true)
  assert.equal(get.status, 200)
  assert.equal(head.status, get.status)
  assert.deepEqual([...head.headers], [...get.headers])
  assert.match(get.headers.get('content-type'), /^application\/xml/)
  assert.equal(get.headers.get('cache-control'), 'public, max-age=300')
  assert.equal(await head.text(), '')
  const xml = await get.text()
  assert.deepEqual(
    [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map(match => match[1]),
    ['/', '/works', '/characters', '/work/sample', '/work/sample/chapter/four']
      .map(path => 'https://content.example.test' + path),
  )
  assert.match(xml, /<lastmod>2026-10-20T01:25:00.000Z<\/lastmod>/)
  assert.match(await robots().text(), /Sitemap: https:\/\/content.example.test\/sitemap.xml\n/)

  t.mock.method(console, 'error', () => {})
  upstream.mock.mockImplementation(async () => new Response(null, { status: 503 }))
  for (const headRequest of [false, true]) {
    const failure = await sitemap(headRequest)
    assert.equal(failure.status, 503)
    assert.equal(failure.headers.get('cache-control'), 'no-store')
    assert.equal(failure.headers.get('retry-after'), '60')
    assert.equal(await failure.text(), headRequest ? '' : 'Sitemap temporarily unavailable\n')
  }
})
