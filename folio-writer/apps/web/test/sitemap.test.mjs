import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

test('domestic sitemap and robots share the configured public origin', async t => {
  const vite = await createServer({
    root: fileURLToPath(new URL('..', import.meta.url)),
    configFile: false,
    server: { middlewareMode: true, ws: false, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  })
  t.after(() => vite.close())
  const publicOrigin = '/src/features/seo/public-origin.server.ts'
  const original = process.env.READER_PUBLIC_ORIGIN
  t.after(() => {
    if (original === undefined) delete process.env.READER_PUBLIC_ORIGIN
    else process.env.READER_PUBLIC_ORIGIN = original
  })
  delete process.env.READER_PUBLIC_ORIGIN
  const { siteOrigin } = await vite.ssrLoadModule('/src/site.ts')
  assert.equal((await vite.ssrLoadModule(publicOrigin + '?local')).readerPublicOrigin, siteOrigin)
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
  const { sitemap, robots } = await vite.ssrLoadModule('/src/features/seo/domestic-sitemap.server.ts')
  const upstream = t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(new URL(url).pathname, '/api/v1/knowledge/sitemap-entries')
    return Response.json({ items: [
      { href: '/work/sample', lastmod: null },
      { href: '/story/sample', lastmod: '2026-10-20T01:25:00Z' },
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
    ['/', '/works', '/characters', '/stories', '/work/sample', '/story/sample']
      .map(path => 'https://content.example.test' + path),
  )
  const { readPublicSitemap } = await vite.ssrLoadModule('/src/features/seo/sitemap.server.ts')
  assert.equal(readPublicSitemap(xml, 'https://content.example.test').entries.length, 6)
  assert.throws(() => readPublicSitemap(xml, 'https://wrong.example.test'), /Invalid public sitemap entry/)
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
