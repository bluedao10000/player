import assert from 'node:assert/strict'
import { Server } from 'node:net'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const site = 'https://reader.example'
const globalBindings = { SITE_URL: site, FOLIO_GLOBAL_PUBLIC_ONLY: 'true', FOLIO_WORKER_FULL_SITE: 'false', FOLIO_LOCALE_ROUTING: 'true' }
const rejectAsset = () => assert.fail('Unexpected asset lookup')
let vite
let createReaderApiHandler
let parseReaderApiSettings
let importListenCalls

before(async t => {
  vite = await createServer({
    root: fileURLToPath(new URL('..', import.meta.url)),
    configFile: false,
    server: { middlewareMode: true, ws: false, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  })
  t.mock.property(process, 'env', { ...process.env, SITE_URL: 'invalid', FOLIO_GLOBAL_PUBLIC_ONLY: 'true' })
  const listen = t.mock.method(Server.prototype, 'listen', () => assert.fail('Handler opened a port'))
  try {
    const handler = await vite.ssrLoadModule('/src/reader-api-handler.ts')
    const settingsModule = await vite.ssrLoadModule('/src/features/global/site.server.ts')
    createReaderApiHandler = handler.createReaderApiHandler
    parseReaderApiSettings = settingsModule.parseReaderApiSettings
    importListenCalls = listen.mock.callCount()
  } finally {
    t.mock.restoreAll()
  }
})
after(() => vite?.close())

test('importing the handler does not start a listener or validate process.env', () => {
  assert.equal(typeof createReaderApiHandler, 'function')
  assert.equal(importListenCalls, 0)
})

test('settings enforce Global mode and Worker HTTPS with exact string flags', () => {
  assert.throws(() => parseReaderApiSettings({ FOLIO_GLOBAL_PUBLIC_ONLY: 'true' }), /SITE_URL is required/)
  assert.throws(() => parseReaderApiSettings({ SITE_URL: site, FOLIO_GLOBAL_READER: 'true' }), /requires Global public mode/)
  assert.throws(() => parseReaderApiSettings({
    ...globalBindings, SITE_URL: 'http://reader.example', FOLIO_GLOBAL_READER: 'true',
  }), /HTTPS SITE_URL/)
  for (const SITE_URL of ['invalid', 'ftp://reader.example', site + '/path', site + '?v=1', site + '#fragment', 'https://reader@reader.example']) {
    assert.throws(() => parseReaderApiSettings({ ...globalBindings, SITE_URL }))
  }
  assert.throws(() => parseReaderApiSettings({ ...globalBindings, GLOBAL_IMAGE_ORIGIN: site + '/image' }), /GLOBAL_IMAGE_ORIGIN/)
  for (const KNOWLEDGE_API_URL of [undefined, 'http://api.example', 'https://api.example/path', 'https://api.example?x=1']) {
    assert.throws(() => parseReaderApiSettings({ ...globalBindings, KNOWLEDGE_API_URL }, { requireHttpsKnowledgeOrigin: true }), /KNOWLEDGE_API_URL/)
  }
  const worker = parseReaderApiSettings({
    ...globalBindings, KNOWLEDGE_API_URL: 'https://API.example:443/',
    FOLIO_GLOBAL_READER: 'TRUE', WALLET_CHAIN_ID: '084532', GLOBAL_TEST_PAYMENT_ENABLED: 'true',
  }, { requireHttpsKnowledgeOrigin: true })
  assert.equal(worker.businessOrigin, 'https://api.example')
  assert.equal(worker.contentOrigin, worker.businessOrigin)
  assert.equal(worker.globalReader, false)
  assert.equal(worker.walletEnabled, false)
  assert.equal(worker.testPaymentEnabled, false)
  assert.ok(Object.isFrozen(worker))

  const domestic = parseReaderApiSettings({ SITE_URL: '', GLOBAL_IMAGE_ORIGIN: 'invalid', FOLIO_GLOBAL_PUBLIC_ONLY: '1' })
  assert.equal(domestic.globalEnabled, false)
  assert.equal(domestic.globalOnly, false)
  assert.equal(domestic.businessOrigin, 'http://127.0.0.1:4322')
  const mixed = parseReaderApiSettings({ SITE_URL: 'http://reader.example', KNOWLEDGE_API_URL: 'invalid' })
  assert.equal(mixed.globalEnabled, true)
  assert.equal(mixed.globalOnly, false)
  assert.equal(mixed.businessOrigin, 'invalid')
})

test('two handlers render separate settings concurrently and preserve the domestic request', async t => {
  const reads = []
  t.mock.method(globalThis, 'fetch', async url => {
    reads.push(url.href)
    assert.equal(url.pathname, '/api/v1/knowledge/sitemap-entries')
    return Response.json({ items: [{ href: '/work/fixture' }] })
  })
  const domesticFallback = t.mock.fn(async request => new Response(request.method === 'POST' ? await request.text() : 'domestic'))
  const first = createReaderApiHandler({
    settings: parseReaderApiSettings({ ...globalBindings, GLOBAL_CONTENT_API_URL: 'https://catalog-a.example' }),
    bundledAsset: rejectAsset,
    domesticFallback,
  })
  const second = createReaderApiHandler({
    settings: parseReaderApiSettings({ SITE_URL: 'https://reader-b.example', KNOWLEDGE_API_URL: 'https://catalog-b.example' }),
    bundledAsset: rejectAsset,
    domesticFallback,
  })
  const sitemap = new Request(site + '/en/sitemap.xml')
  const [a, b] = await Promise.all([first(sitemap), second(sitemap)])
  assert.deepEqual(reads.sort(), [
    'https://catalog-a.example/api/v1/knowledge/sitemap-entries',
    'https://catalog-b.example/api/v1/knowledge/sitemap-entries',
  ])
  assert.equal(a.headers.get('Cache-Control'), 'public, max-age=300')
  assert.match(await a.text(), /<loc>https:\/\/reader\.example\/en\/anime\/fixture<\/loc>/)
  assert.match(await b.text(), /<loc>https:\/\/reader-b\.example\/en\/anime\/fixture<\/loc>/)

  for (const path of ['/works', '/reader-auth/login', '/api/billing/alipay/notify', '/art/absent.webp']) {
    assert.equal((await first(new Request(site + path))).status, 404)
  }
  assert.equal(domesticFallback.mock.callCount(), 0)
  const post = new Request(site + '/api/billing/alipay/notify', { method: 'POST', body: 'fixture=data' })
  assert.equal((await second(post)).status, 404)
  assert.equal(domesticFallback.mock.callCount(), 0)
  for (const path of ['/works', '/art/bebop/spike.webp']) {
    assert.equal(await (await second(new Request(site + path))).text(), 'domestic')
  }
  const domestic = createReaderApiHandler({ settings: parseReaderApiSettings({}), bundledAsset: rejectAsset, domesticFallback })
  assert.equal(await (await domestic(sitemap)).text(), 'domestic')
})

test('Global redirects, 404s, caching and Allow headers retain their route semantics', async () => {
  const handle = createReaderApiHandler({ settings: parseReaderApiSettings(globalBindings), bundledAsset: rejectAsset })
  const send = (path, method = 'GET') => handle(new Request(site + path, { method }))
  const headers = await send('/robots.txt', 'HEAD')
  assert.equal(headers.status, 200)
  assert.equal(headers.body, null)
  assert.equal(headers.headers.get('Content-Type'), 'text/plain; charset=utf-8')
  assert.match(await (await send('/robots.txt')).text(), /Sitemap: https:\/\/reader\.example\/en\/sitemap\.xml/)
  for (const [path, location] of [
    ['/', '/en/'],
    ['/sitemap.xml', '/en/sitemap.xml'],
    ['/en?x=a%2Fb&x=2', '/en/?x=a%2Fb&x=2'],
    ['/work/cowboy-bebop/character/spike/?x=a%2Fb&x=2', '/en/anime/cowboy-bebop/character/spike?x=a%2Fb&x=2'],
    ['/story/last-ferry?ref=legacy', '/en/anime/tidepost/chapter/last-ferry?ref=legacy'],
    ['/en/story/last-ferry', '/en/anime/tidepost/chapter/last-ferry'],
    ['/character/mio', '/en/anime/tidepost/character/mio'],
  ]) {
    for (const method of ['GET', 'HEAD']) {
      const response = await send(path, method)
      assert.equal(response.status, 308)
      assert.equal(response.headers.get('Location'), location)
      assert.equal(response.body, null)
    }
  }
  for (const path of ['/', '/robots.txt', '/en/', '/healthz', '/work/cowboy-bebop', '/art/bebop/spike.webp']) {
    const response = await send(path, 'POST')
    assert.equal(response.status, 405)
    assert.equal(response.headers.get('Allow'), 'GET, HEAD')
  }
  for (const path of ['/missing', '/en/missing']) {
    const [get, head] = await Promise.all([send(path), send(path, 'HEAD')])
    assert.equal(get.status, 404)
    assert.equal(head.status, get.status)
    assert.deepEqual([...head.headers], [...get.headers])
    assert.equal(head.body, null)
  }
  assert.equal((await send('/en/missing')).headers.get('Cache-Control'), 'no-store')
})

test('HEAD cancels the response stream and preserves status text and separate cookies', async () => {
  const cookies = ['first=1; Secure', 'second=2; Secure']
  let cancelled = false
  const handle = createReaderApiHandler({
    settings: parseReaderApiSettings({}),
    bundledAsset: rejectAsset,
    domesticFallback(request) {
      assert.equal(request.method, 'HEAD')
      const headers = new Headers({ 'Cache-Control': 'no-store' })
      for (const cookie of cookies) headers.append('Set-Cookie', cookie)
      const stream = new ReadableStream({ cancel() { cancelled = true } })
      return new Response(stream, { status: 418, statusText: 'Fixture error', headers })
    },
  })
  const response = await handle(new Request(site + '/domestic', { method: 'HEAD' }))
  assert.equal(response.status, 418)
  assert.equal(response.statusText, 'Fixture error')
  assert.equal(response.body, null)
  assert.equal(response.headers.get('Cache-Control'), 'no-store')
  assert.deepEqual(response.headers.getSetCookie(), cookies)
  assert.equal(cancelled, true)
})

test('digest HEAD uses the image origin and cancels the non-200 stream', async t => {
  const path = '/i/' + 'a'.repeat(64)
  let cancelled = false
  const fetchMock = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url.href, 'https://images.example' + path)
    assert.equal(options.method ?? 'GET', 'GET')
    assert.ok(options.signal instanceof AbortSignal)
    const body = new ReadableStream({ cancel() { cancelled = true } })
    return new Response(body, { status: 404, headers: { 'Content-Type': 'image/webp' } })
  })
  const handle = createReaderApiHandler({
    settings: parseReaderApiSettings({ ...globalBindings, GLOBAL_CONTENT_API_URL: 'https://catalog.example', GLOBAL_IMAGE_ORIGIN: 'https://images.example' }),
    bundledAsset: rejectAsset,
  })
  const response = await handle(new Request(site + path + '?w=480', { method: 'HEAD' }))
  assert.equal(response.status, 404)
  assert.equal(response.headers.get('Content-Type'), 'image/webp')
  assert.equal(response.headers.get('Cache-Control'), 'no-cache')
  assert.equal(response.body, null)
  assert.equal(cancelled, true)
  assert.equal(fetchMock.mock.callCount(), 1)
})

test('standalone English home renders spoiler-safe weekly updates and batches signed-in progress', async t => {
  const calls = []
  const session = 'b'.repeat(64)
  const episode = { work: 'test-serial', chapter: 'episode-four', workName: 'Stage & Rail', episode: 4, status: 'aired', airedAt: '2026-12-10T10:00:00Z' }
  const scheduled = { ...episode, chapter: 'episode-five', episode: 5, status: 'scheduled' }
  const id = '00000000-0000-4000-8000-000000000001'
  let more = []
  let available = true
  t.mock.method(globalThis, 'fetch', async (target, options) => {
    const url = new URL(target)
    calls.push([url.pathname, url.searchParams.getAll('episode')])
    if (url.pathname === '/api/v1/knowledge/discovery') return Response.json({ items: [] })
    if (url.pathname === '/api/v1/knowledge/weekly-updates') {
      assert.equal(url.searchParams.get('region'), 'global')
      return available ? Response.json({ items: [
        { ...episode, title: 'hidden episode title', href: 'https://wrong.example' }, scheduled, ...more,
      ] }) : new Response(null, { status: 503 })
    }
    assert.equal(options.headers.Authorization, 'Bearer ' + session)
    assert.equal(options.cache, 'no-store')
    if (url.pathname === '/api/v1/global-reader/session') return Response.json({ id })
    assert.equal(options.headers['X-Reader-ID'], id)
    if (url.pathname === '/api/v1/global-reader/weekly-follows') return Response.json({ works: ['last-serial'] })
    assert.equal(url.pathname, '/api/v1/global-reader/weekly-watches')
    assert.ok(url.searchParams.getAll('episode').length <= 24)
    return Response.json({ watched: ['test-serial/episode-four'] })
  })
  const handle = createReaderApiHandler({
    settings: parseReaderApiSettings({ ...globalBindings, FOLIO_GLOBAL_READER: 'true' }),
    bundledAsset: rejectAsset,
  })
  const visitor = await handle(new Request(site + '/en/'))
  assert.equal(visitor.status, 200)
  assert.equal(visitor.headers.get('Cache-Control'), 'public, max-age=60')
  const html = await visitor.text()
  assert.doesNotMatch(html, /reader-language|hreflang="(?:zh|ja|ko)/)
  assert.match(html, /This week|Stage &amp; Rail/)
  assert.match(html, /\/en\/anime\/test-serial\/chapter\/episode-four\?roleplay=1#episode-roleplay/)
  assert.match(html, /Episode 5<\/span><span>Scheduled internationally/)
  assert.doesNotMatch(html, /hidden episode title|wrong\.example|· Watched|· To watch/)
  assert.equal(calls.length, 2)
  assert.match(html, /datetime="2026-12-10T10:00:00Z"/)
  more = Array.from({ length: 24 }, (_, index) => ({
    ...episode, work: 'serial-' + index, chapter: 'episode-' + index, workName: 'Season ' + index,
  })).concat({ ...episode, work: 'last-serial', workName: 'Last Title' })

  const signedIn = await handle(new Request(site + '/en/', { headers: { Cookie: '__Host-folio_global_reader=' + session } }))
  assert.equal(signedIn.headers.get('Cache-Control'), 'private, no-store')
  const personal = await signedIn.text()
  assert.match(personal, /Episode 4<\/span><span>Aired internationally · Watched/)
  assert.match(personal, /data-weekly-follow="last-serial" aria-pressed="true"/)
  assert.ok(personal.indexOf('Last Title') < personal.indexOf('Stage &amp; Rail'))
  assert.equal([...personal.matchAll(/class="folio-weekly-row"/g)].length, 24)
  assert.deepEqual(calls.filter(([path]) => path.endsWith('/weekly-watches')).map(([, episodes]) => episodes.length), [24, 2])

  available = false
  const fallback = await handle(new Request(site + '/en/'))
  assert.equal(fallback.status, 200)
  assert.match(await fallback.text(), /This week’s schedule is temporarily unavailable/)
})

test('standalone Global H5 gates its chapter conversation and binds writes to the signed-in reader', async t => {
  const fixture = '0f'.repeat(32)
  const id = '00000000-0000-4000-8000-000000000001'
  const requests = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url.pathname === '/api/v1/global-reader/roleplay/serial/chapter-four/status') {
      assert.equal(init.headers.get('Authorization'), '')
      return Response.json({ title: 'Serial', episode: 4, status: 'aired' })
    }
    if (url.pathname === '/api/v1/global-reader/session') {
      assert.equal(init.headers.get('Authorization'), 'Bearer ' + fixture)
      return Response.json({ id })
    }
    assert.equal(url.pathname, '/api/v1/global-reader/roleplay/serial/chapter-four/confirm')
    assert.equal(init.headers.get('X-Reader-ID'), id)
    assert.equal(init.headers.get('Authorization'), 'Bearer ' + fixture)
    assert.deepEqual(JSON.parse(init.body), { watched: true })
    requests.push(url.pathname)
    return Response.json({ watched: true, entries: [{ prompt: 'Ask about the tickets' }] })
  })
  const settings = parseReaderApiSettings({ ...globalBindings, FOLIO_GLOBAL_READER: 'true',
    KNOWLEDGE_API_URL: 'https://business.example' })
  const handle = createReaderApiHandler({ settings, bundledAsset: rejectAsset })
  const send = (path, init) => handle(new Request(site + '/en/' + path, init))

  const page = await send('anime/serial/chapter/chapter-four?roleplay=1')
  assert.equal(page.status, 200)
  assert.equal(page.headers.get('Cache-Control'), 'no-store')
  const markup = await page.text()
  assert.match(markup, /data-episode-roleplay="\/en\/roleplay\/serial\/chapter-four"/)
  assert.match(markup, /Episode 4 — Aired/)
  assert.match(markup, /Enable JavaScript/)
  assert.doesNotMatch(markup, /Ask about the tickets/)
  const script = await send('roleplay-client.js')
  assert.match(script.headers.get('Content-Type'), /^text\/javascript/)
  assert.match(await script.text(), /Revisit this scene/)
  const status = await send('roleplay/serial/chapter-four/status')
  assert.deepEqual(await status.json(), { title: 'Serial', episode: 4, status: 'aired' })
  const confirmation = 'roleplay/serial/chapter-four/confirm'
  const request = { method: 'POST', headers: { Origin: site, 'Content-Type': 'application/json' },
    body: JSON.stringify({ watched: true }) }
  assert.equal((await send(confirmation, request)).status, 401)
  const authenticated = { ...request, headers: { ...request.headers, Cookie: '__Host-folio_global_reader=' + fixture } }
  assert.equal((await send(confirmation, { ...authenticated, headers: { ...authenticated.headers, Origin: 'https://untrusted.example' } })).status, 403)
  const result = await send(confirmation, authenticated)
  assert.equal(result.status, 200)
  assert.match(await result.text(), /Ask about the tickets/)
  assert.equal(requests.length, 1)
})


test('standalone follows, guesses, and reveals stay tied to the active reader', async t => {
  const token = 'a'.repeat(64)
  const id = '00000000-0000-4000-8000-000000000001'
  const oldId = '00000000-0000-4000-8000-000000000002'
  const called = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.pathname.endsWith('/session')) return Response.json({ id })
    assert.equal(options.headers.get('Authorization'), 'Bearer ' + token)
    assert.equal(options.headers.get('X-Reader-ID'), id)
    assert.equal(options.cache, 'no-store')
    called.push(url.pathname)
    if (url.pathname.endsWith('/weekly-follows')) {
      assert.deepEqual(JSON.parse(options.body), { work: 'serial', following: true })
      return Response.json({ works: ['serial'] })
    }
    if (url.pathname.endsWith('/guess')) {
      assert.deepEqual(JSON.parse(options.body), { revision: 1, predictionIndex: 0 })
      return Response.json({ guess: { revision: 1, predictionIndex: 0 } })
    }
    assert.ok(url.pathname.endsWith('/reveal'))
    return Response.json({ items: [] })
  })
  const handle = createReaderApiHandler({
    settings: parseReaderApiSettings({ ...globalBindings, FOLIO_GLOBAL_READER: 'true' }),
    bundledAsset: rejectAsset,
  })
  const send = (path, reader = '', body, expected = id) => handle(new Request(site + '/en/' + path, {
    ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
    headers: { Origin: site, 'Content-Type': 'application/json', Cookie: reader, 'X-Reader-ID': expected },
  }))
  const auth = '__Host-folio_global_reader=' + token
  const role = 'roleplay/serial/four/'
  for (const path of ['weekly-follows', role + 'guess', role + 'reveal']) {
    assert.equal((await send(path, 'folio_guest=' + token)).status, 401)
  }
  assert.equal((await send(role + 'reveal', auth, {})).status, 404)
  const follow = { work: 'serial', following: true }
  assert.equal((await send('weekly-follows', auth, follow, oldId)).status, 409)
  assert.deepEqual(called, [])
  const followed = await send('weekly-follows', auth, follow)
  assert.equal(followed.headers.get('Cache-Control'), 'private, no-store')
  assert.deepEqual(await followed.json(), { works: ['serial'] })
  const guess = { revision: 1, predictionIndex: 0 }
  assert.deepEqual(await (await send(role + 'guess', auth, guess)).json(), { guess })
  assert.deepEqual(await (await send(role + 'reveal', auth)).json(), { items: [] })
  assert.equal(called.length, 3)
})
