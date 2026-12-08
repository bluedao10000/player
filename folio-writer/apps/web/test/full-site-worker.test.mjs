import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const businessOrigin = 'https://business.example'
const contentOrigin = 'https://catalog.example'
const token = 'a'.repeat(64)
const proof = 'b'.repeat(64)
const uuid = '00000000-0000-4000-8000-000000000001'
const knowledge = '/api/v1/knowledge/'
const auth = '/reader-auth/'
const exploration = auth + 'exploration/tidepost'
const events = exploration + '/turns/' + uuid + '/events'
const tags = '<script type="module" crossorigin src="/assets/index-fixture.js"></script>\n<link rel="stylesheet" href="/assets/index-fixture.css">'
const shell = '<!doctype html><div id="app"></div><script type="module" src="/assets/index-fixture.js"></script>'
const digest = '1'.repeat(64)
let vite, worker, siteOrigin, imageOrigin, bindings

before(async () => {
  vite = await createServer({
    root: fileURLToPath(new URL('..', import.meta.url)),
    configFile: false,
    server: { middlewareMode: true, ws: false, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  })
  worker = (await vite.ssrLoadModule('/src/cloudflare-worker.ts')).default
  siteOrigin = (await vite.ssrLoadModule('/src/site.ts')).siteOrigin
  imageOrigin = (await vite.ssrLoadModule('/src/lib/images.ts')).imageOrigin
  bindings = {
    SITE_URL: siteOrigin,
    GLOBAL_IMAGE_ORIGIN: imageOrigin,
    KNOWLEDGE_API_URL: businessOrigin,
    GLOBAL_CONTENT_API_URL: contentOrigin,
    FOLIO_WORKER_FULL_SITE: 'true',
    FOLIO_WORKER_WECHAT: 'false',
  }
})
after(() => vite?.close())

function send(path, init, { origin = siteOrigin, assets = () => assert.fail('Unexpected asset lookup'), ...vars } = {}) {
  return worker.fetch(new Request(origin + path, init), { ...bindings, ...vars, ASSETS: { fetch: assets } })
}

function rejectFetch(t) {
  return t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected upstream request'))
}

function post(body = '{}', headers = {}) {
  return { method: 'POST', headers: { Origin: siteOrigin, 'Content-Type': 'application/json', ...headers }, body }
}

function privateResponse(response, status, cache = 'private, no-store') {
  assert.equal(response.status, status)
  assert.equal(response.headers.get('Cache-Control'), cache)
  assert.equal(response.headers.get('X-Robots-Tag'), 'noindex')
  assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff')
}

function assetTags(request) {
  assert.equal(request.url, siteOrigin + '/folio-assets.html')
  assert.equal(request.method, 'GET')
  assert.equal(request.headers.get('If-None-Match'), null)
  return new Response(tags)
}

test('full-site opt-in keeps the existing mixed and Global Worker routing isolated', async t => {
  const fetch = rejectFetch(t)
  const mixed = await send('/', undefined, { FOLIO_WORKER_FULL_SITE: undefined })
  assert.equal(mixed.status, 404)
  const global = await send('/', undefined, { FOLIO_WORKER_FULL_SITE: 'false', FOLIO_GLOBAL_PUBLIC_ONLY: 'true' })
  assert.equal(global.status, 308)
  assert.equal(global.headers.get('Location'), '/en/')
  for (const flag of ['FOLIO_GLOBAL_PUBLIC_ONLY', 'FOLIO_GLOBAL_READER']) {
    await assert.rejects(send('/healthz', undefined, { [flag]: 'true' }), /conflicts/)
  }
  assert.equal(await (await send('/healthz')).text(), 'ok\n')
  assert.equal(fetch.mock.callCount(), 0)
})

test('full-site rejects bad origins, build mismatches and unexpected hosts before dispatch', async t => {
  const fetch = rejectFetch(t)
  for (const [vars, message] of [
    [{ SITE_URL: undefined }, /SITE_URL/],
    [{ KNOWLEDGE_API_URL: undefined }, /KNOWLEDGE_API_URL/],
    [{ GLOBAL_CONTENT_API_URL: 'http://catalog.example' }, /GLOBAL_CONTENT_API_URL/],
    [{ KNOWLEDGE_API_URL: businessOrigin + '/api/..' }, /KNOWLEDGE_API_URL/],
    [{ GLOBAL_IMAGE_ORIGIN: 'https://user@image.example' }, /GLOBAL_IMAGE_ORIGIN/],
    [{ GLOBAL_IMAGE_ORIGIN: 'https://different.example' }, /must match/],
    [{ SITE_URL: 'https://different.example' }, /must match/],
    [{ KNOWLEDGE_API_URL: siteOrigin }, /different host/],
    [{ GLOBAL_CONTENT_API_URL: siteOrigin.replace('://', '://www.') }, /different host/],
  ]) await assert.rejects(send('/healthz', undefined, vars), message)
  for (const response of [
    await send('/', undefined, { origin: 'https://elsewhere.example' }),
    await send('/healthz', { headers: { Host: 'elsewhere.example', 'X-Forwarded-Host': new URL(siteOrigin).host } }),
  ]) {
    assert.equal(response.status, 421)
    assert.equal(response.headers.get('Cache-Control'), 'no-store')
  }
  assert.equal(fetch.mock.callCount(), 0)
})

test('www redirects all methods before assets or localized routing and preserves the raw query', async t => {
  const fetch = rejectFetch(t)
  const canonical = new URL(siteOrigin)
  const origin = 'http://www.' + canonical.hostname + ':8080'
  for (const [method, path] of [
    ['GET', '/assets/a.js?a=%2f&a=+'],
    ['HEAD', '//elsewhere.example/%2Fthing?x=%252F'],
    ['POST', '/en/account?x=%2B&x=+'],
  ]) {
    const response = await send(path, { method, body: method === 'POST' ? '{}' : undefined }, { origin })
    assert.equal(response.status, 308)
    assert.equal(response.headers.get('Location'), siteOrigin + path)
    assert.equal(response.body, null)
  }
  assert.equal(fetch.mock.callCount(), 0)
})

test('localized URLs redirect to domestic routes with a raw query and never invoke old actions', async t => {
  const fetch = rejectFetch(t)
  for (const [path, target] of [
    ['/en', '/'],
    ['/en/', '/'],
    ['/en/anime/tidepost/?explore=1&x=a%2fb&x=+', '/work/tidepost?explore=1&x=a%2fb&x=+'],
    ['/en/anime/tidepost/chapter/night-courier/', '/work/tidepost/chapter/night-courier'],
    ['/en/anime/tidepost/scene/dock', '/work/tidepost/scene/dock'],
    ['/en/anime/tidepost/character/mio', '/work/tidepost/character/mio'],
    ['/en/work/tidepost/', '/work/tidepost'],
    ['/en/character/mio/', '/character/mio'],
    ['/en/stories/?', '/stories?'],
    ['/en/sitemap.xml/', '/sitemap.xml'],
    ['/en/account/', '/me'],
    ['/en/shelf/', '/shelf'],
    ['/en/play/night-courier/', '/play/night-courier'],
    ['/en/knowledge/' + uuid, '/knowledge/' + uuid],
    ['/en/play/missing.js', '/'],
    ['/en/knowledge/missing.css', '/'],
    ['/en/unknown?keep=%2F', '/?keep=%2F'],
    ['/en//outside.example', '/'],
    ['/en/account/test-payment-orders?wallet=1', '/?wallet=1'],
  ]) {
    const response = await send(path, post())
    assert.equal(response.status, 302, path)
    assert.equal(response.headers.get('Location'), target, path)
    assert.equal(response.headers.get('Cache-Control'), 'no-store')
    assert.equal(response.body, null)
  }
  assert.equal(fetch.mock.callCount(), 0)
})

test('home and directory SSR use current asset tags, escaped home data and the built canonical origin', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url.href, contentOrigin + knowledge + 'discovery')
    assert.equal(options.redirect, 'manual')
    return Response.json({ items: [{
      title: '潮汐邮局 </script>', href: '/work/tidepost', slug: 'tidepost', origin: 'original',
      edition_label: '2026', intro: '港口', chapters: [], characters: [],
    }] })
  })
  const assets = t.mock.fn(assetTags)
  const response = await send('/', undefined, { assets })
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('Content-Type'), 'text/html; charset=utf-8')
  const html = await response.text()
  assert.ok(html.includes('rel="canonical" href="' + siteOrigin + '/"'))
  assert.ok(html.includes(tags + '</head>'))
  assert.doesNotMatch(html, /<!--# include/)
  assert.match(html, /id="app"/)
  const data = html.match(/id="folio-home-data" type="application\/json">([^<]*)<\/script>/)[1]
  assert.match(data, /\\u003c\/script>/)
  assert.equal(JSON.parse(data).featured[0].title, '潮汐邮局 </script>')
  for (const directory of ['works', 'characters', 'stories']) {
    const page = await send('/' + directory + '/?q=%E6%B8%AF', undefined, { assets })
    assert.equal(page.status, 200)
    assert.ok((await page.text()).includes(siteOrigin + '/' + directory + '"'))
  }
  const head = await send('/', { method: 'HEAD', headers: { 'If-None-Match': '"asset"' } }, { assets })
  assert.equal(head.status, 200)
  assert.equal(head.body, null)
  assert.equal(assets.mock.callCount(), 5)
  assert.equal(fetch.mock.callCount(), 5)

  const newer = tags.replace('index-fixture.js', 'index-next.js')
  const next = await send('/', undefined, { assets: async () => new Response(newer) })
  assert.ok((await next.text()).includes(newer))
})

test('SSR preserves detail origins, selected scenes and published aliases with query', async t => {
  const work = { slug: 'tidepost', href: '/work/tidepost', title: '潮汐邮局', intro: '港口的邮局', revision: 1,
    origin: 'original', hero_asset_key: '/art/episode-scenes/' + digest + '.jpg' }
  const chapter = { slug: 'night-courier', href: '/story/night-courier', title: '夜班邮差', intro: '渡口', label: '第 1 集' }
  const scene = { slug: 'dock', href: '/work/tidepost/scene/dock', title: '码头', place: '港口', chapter_slug: chapter.slug, text: '码头场景正文' }
  const person = { slug: 'mio', href: '/character/mio', name: '澪', role: '邮差' }
  const fixture = {
    '/worlds/tidepost': { work, storylines: [{ chapters: [chapter] }], scenes: [scene], characters: [person] },
    '/worlds/tidepost/chapters/night-courier': { work, chapter, scenes: [], blocks: [] },
    '/worlds/tidepost/characters/mio': { work, character: person, appearances: [], scene_previews: [] },
    '/worlds/tidepost/scenes/dock': { work, chapter, scene, scene_cast: [], return_to: { href: chapter.href } },
  }
  const fetch = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url.origin, contentOrigin)
    assert.equal(options.redirect, 'manual')
    const value = fixture[url.pathname.slice(knowledge.length - 1)]
    assert.ok(value, url.href)
    return Response.json(value)
  })
  const assets = t.mock.fn(assetTags)
  const response = await send(work.href + '?chapter=night-courier&scene=dock', undefined, { assets })
  assert.equal(response.status, 200)
  const html = await response.text()
  assert.match(html, /码头场景正文/)
  assert.ok(html.includes('property="og:url" content="' + siteOrigin + work.href + '"'))
  assert.ok(html.includes('"@id":"' + siteOrigin + work.href + '#work"'))
  assert.ok(html.includes('property="og:image" content="' + imageOrigin + '/i/' + digest + '"'))
  assert.ok(html.includes(imageOrigin + '/i/' + digest + '?format=webp&amp;w=1200'))
  for (const path of [chapter.href, scene.href, person.href]) {
    const entity = await send(path, undefined, { assets })
    assert.equal(entity.status, 200)
    assert.ok((await entity.text()).includes(siteOrigin + path + '"'))
  }
  for (const [kind, slug, destination] of [
    ['chapter', 'night-courier', chapter.href],
    ['character', 'mio', person.href],
  ]) {
    const alias = await send(work.href + '/' + kind + '/' + slug + '/?ref=%2fa&ref=+', undefined, { assets })
    assert.equal(alias.status, 308)
    assert.equal(alias.headers.get('Location'), destination + '?ref=%2fa&ref=+')
    assert.equal(alias.body, null)
  }
  assert.equal(assets.mock.callCount(), 4)
  assert.equal(fetch.mock.callCount(), 7)
})

test('SSR errors retain 404 and Retry-After semantics and require a valid asset manifest on success', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 404 }))
  const missing = await send('/work/missing')
  assert.equal(missing.status, 404)
  assert.equal(await missing.text(), '没找到这一页。')
  assert.equal(missing.headers.get('Cache-Control'), 'no-store')
  fetch.mock.mockImplementation(async () => new Response(null, { status: 503 }))
  const failed = await send('/work/missing', { method: 'HEAD' })
  assert.equal(failed.status, 503)
  assert.equal(failed.body, null)
  assert.equal(failed.headers.get('Retry-After'), '60')
  fetch.mock.mockImplementation(async (_url, options) => {
    assert.equal(options.redirect, 'manual')
    return new Response(null, { status: 302, headers: { Location: siteOrigin + '/' } })
  })
  assert.equal((await send('/')).status, 503)

  fetch.mock.mockImplementation(async () => Response.json({ items: [] }))
  for (const assets of [
    async () => new Response(null, { status: 404 }),
    async () => new Response('<script type="module" src="https://elsewhere.example/assets/app.js"></script>'),
    async () => new Response('<script src="/assets/app.js"></script>'),
    async () => new Response('<!doctype html><html><head>' + tags + '</head><body></body></html>'),
    async () => new Response(tags + '\n<!--# include virtual="/index.html" -->'),
    async () => new Response(tags + '\n<link rel="stylesheet" href="/other/app.css">'),
    async () => new Response('<script type="module" src="/elsewhere.js" src="/assets/app.js"></script>'),
  ]) {
    const response = await send('/', undefined, { assets })
    assert.equal(response.status, 503)
    assert.equal(response.headers.get('Cache-Control'), 'no-store')
    assert.equal(response.headers.get('Retry-After'), '60')
  }
})

const namespace = 'http://www.sitemaps.org/schemas/sitemap/0.9'
const xml = entries => '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="' + namespace + '">\n' + entries + '\n</urlset>\n'

test('robots and the public sitemap agree with SSR origin and preserve valid upstream XML metadata', async t => {
  const source = xml('  <url><loc>' + contentOrigin + '/</loc></url>\n  <url><loc>' + contentOrigin +
    '/work/tidepost</loc><lastmod>2026-12-01T00:00:00.000Z</lastmod></url>')
  const fetch = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url.href, contentOrigin + '/sitemap.xml')
    assert.equal(options.redirect, 'manual')
    return new Response(source, { headers: { 'Content-Type': 'text/xml', 'Cache-Control': 'max-age=20', ETag: '"upstream"' } })
  })
  const robots = await send('/robots.txt')
  assert.match(robots.headers.get('Content-Type'), /^text\/plain/)
  assert.ok((await robots.text()).includes('Sitemap: ' + siteOrigin + '/sitemap.xml'))
  const sitemap = await send('/sitemap.xml')
  assert.equal(sitemap.status, 200)
  assert.equal(sitemap.headers.get('Cache-Control'), 'public, max-age=300')
  assert.equal(sitemap.headers.get('Content-Type'), 'application/xml; charset=utf-8')
  assert.equal(sitemap.headers.get('ETag'), null)
  assert.equal(await sitemap.text(), source.replaceAll(contentOrigin, siteOrigin))
  assert.equal((await send('/sitemap.xml', { method: 'HEAD' })).body, null)
  for (const path of ['/sitemap.xml', '/robots.txt', '/healthz']) {
    const denied = await send(path, post())
    assert.equal(denied.status, 405)
    assert.equal(denied.headers.get('Allow'), 'GET, HEAD')
  }
  assert.equal(fetch.mock.callCount(), 2)
})

test('sitemap failures reject foreign locations, unpublished paths and malformed or unexpected upstream data', async t => {
  const entry = loc => '<url><loc>' + loc + '</loc></url>'
  const fetch = t.mock.method(globalThis, 'fetch')
  for (const [body, status = 200, contentType = 'application/xml'] of [
    [xml('')],
    [xml(entry(contentOrigin + '.other.example/work/tidepost'))],
    [xml(entry(contentOrigin + '/me'))],
    [xml(entry(contentOrigin + '/work/tidepost') + '<url>')],
    [xml(entry(contentOrigin + '/work/tidepost')).replace(namespace, 'wrong-namespace')],
    [xml(entry(contentOrigin + '/work/tidepost')), 200, 'text/html'],
    ['<sitemapindex/>'],
    [null, 302],
    [null, 404],
  ]) {
    fetch.mock.mockImplementation(async () => new Response(body, { status, headers: { 'Content-Type': contentType } }))
    const response = await send('/sitemap.xml')
    assert.equal(response.status, 503, body)
    assert.equal(response.headers.get('Cache-Control'), 'no-store')
    assert.equal(response.headers.get('Retry-After'), '60')
  }
})

test('SPA paths refresh through the index asset and private namespaces never fall back to it', async t => {
  const fetch = rejectFetch(t)
  const assets = t.mock.fn(request => {
    assert.equal(request.url, siteOrigin + '/index.html')
    return new Response(shell, { headers: { 'Content-Type': 'text/html' } })
  })
  for (const path of ['/play/night-courier/', '/shelf/', '/me', '/login?returnTo=%2Fshelf', '/knowledge', '/knowledge/' + uuid + '/']) {
    const request = new Request(siteOrigin + path)
    const response = await worker.fetch(request, { ...bindings, ASSETS: { fetch: assets } })
    assert.equal(response.status, 200, path)
    assert.equal(await response.text(), shell)
    assert.equal(request.url, siteOrigin + path)
  }
  const head = await send('/me', { method: 'HEAD' }, { assets })
  assert.equal(head.body, null)
  assert.equal(assets.mock.calls.at(-1).arguments[0].method, 'HEAD')
  assert.equal((await send('/me', post(), { assets })).status, 405)
  for (const path of ['/shelf/deeper', '/play', '/play/a%2fb', '/knowledge/a/b', '/unknown', '//', '/api/private', '/api/v1/reader/state', '/api/billing/alipay/notify']) {
    assert.equal((await send(path, undefined, { assets })).status, 404, path)
  }
  assert.equal(assets.mock.callCount(), 7)
  assert.equal(fetch.mock.callCount(), 0)
})

test('missing files under SPA paths return 404 for GET and HEAD without an index lookup', async t => {
  const assets = t.mock.fn(() => new Response(shell))
  for (const method of ['GET', 'HEAD']) {
    for (const path of ['/play/missing.js', '/knowledge/missing.css']) {
      const response = await send(path, { method }, { assets })
      assert.equal(response.status, 404, `${method} ${path}`)
      if (method === 'HEAD') assert.equal(response.body, null)
    }
  }
  assert.deepEqual(assets.mock.calls.map(call => call.arguments[0].url), [])
})

test('static assets preserve original requests, 206, 304, misses and HEAD behavior', async () => {
  const assets = request => {
    const path = new URL(request.url).pathname
    const headers = { 'Content-Type': 'text/javascript', ETag: '"chunk"' }
    if (request.headers.get('If-None-Match') === '"chunk"') return new Response(null, { status: 304, headers })
    if (request.headers.get('Range')) return new Response('abc', { status: 206, headers: { ...headers, 'Content-Range': 'bytes 0-2/6' } })
    if (path === '/assets/missing.js') return new Response('asset missing', { status: 404 })
    return new Response('abcdef', { headers })
  }
  const original = new Request(siteOrigin + '/assets/app.js?raw=%2f', { headers: { Range: 'bytes=0-2' } })
  const partial = await worker.fetch(original, { ...bindings, ASSETS: { fetch(request) {
    assert.equal(request, original)
    return assets(request)
  } } })
  assert.equal(partial.status, 206)
  assert.equal(partial.headers.get('Content-Range'), 'bytes 0-2/6')
  assert.equal(await partial.text(), 'abc')
  const cached = await send('/assets/app.js', { headers: { 'If-None-Match': '"chunk"' } }, { assets })
  assert.equal(cached.status, 304)
  assert.equal(cached.headers.get('ETag'), '"chunk"')
  const miss = await send('/assets/missing.js', undefined, { assets })
  assert.equal(miss.status, 404)
  assert.equal(await miss.text(), 'asset missing')
  for (const path of ['/art/bebop/spike.webp', '/brand/folio-plane.png', '/index.html', '/root-file.svg', '/assets/missing.js']) {
    const head = await send(path, { method: 'HEAD' }, { assets: request => {
      assert.equal(request.method, 'HEAD')
      return assets(request)
    } })
    assert.equal(head.status, path.endsWith('missing.js') ? 404 : 200)
    assert.equal(head.body, null)
  }
  const favicon = await send('/favicon.ico')
  assert.equal(favicon.status, 302)
  assert.equal(favicon.headers.get('Location'), '/brand/folio-square.png')
})

test('image variants stream raw query, validators, range data and allowed metadata from the image origin', async t => {
  const metadata = {
    'Content-Type': 'image/webp', ETag: '"variant"', 'Last-Modified': 'Mon, 07 Dec 2026 13:00:00 GMT', Vary: 'Accept',
    'Cache-Control': 'public, max-age=600', 'Content-Length': '3', 'Content-Range': 'bytes 0-2/8',
    'Accept-Ranges': 'bytes', 'Cross-Origin-Resource-Policy': 'cross-origin',
  }
  const fetch = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url.origin, imageOrigin)
    assert.equal(options.redirect, 'manual')
    if (url.pathname === '/i/' + uuid) {
      assert.equal(options.method, 'HEAD')
      return new Response(null, { headers: metadata })
    }
    assert.equal(url.pathname, '/i/' + digest)
    assert.equal(url.search, '?format=webp&w=480&raw=%2f')
    assert.equal(options.method, 'GET')
    assert.deepEqual(Object.fromEntries(options.headers), {
      accept: 'image/webp', range: 'bytes=0-2', 'if-range': '"variant"', 'if-none-match': '"older"',
    })
    return new Response(new Uint8Array([1, 2, 3]), { status: 206, headers: { ...metadata, 'Set-Cookie': 'bad=1' } })
  })
  const response = await send('/i/' + digest + '?format=webp&w=480&raw=%2f', { headers: {
    Accept: 'image/webp', Range: 'bytes=0-2', 'If-Range': '"variant"', 'If-None-Match': '"older"',
    Cookie: 'private=1', Authorization: 'Bearer private', 'X-Forwarded-Host': 'elsewhere.example',
  } })
  assert.equal(response.status, 206)
  for (const [name, value] of Object.entries(metadata)) assert.equal(response.headers.get(name), value)
  assert.equal(response.headers.get('Set-Cookie'), null)
  assert.deepEqual([...new Uint8Array(await response.arrayBuffer())], [1, 2, 3])
  const head = await send('/i/' + uuid, { method: 'HEAD' })
  assert.equal(head.status, 200)
  assert.equal(head.body, null)
  assert.equal((await send('/i/not-a-digest')).status, 404)
  assert.equal((await send('/i/' + digest + '/', { method: 'HEAD' })).body, null)
  assert.equal((await send('/i/' + digest, post())).status, 405)
  assert.equal(fetch.mock.callCount(), 2)

  fetch.mock.mockImplementation(async () => new Response(null, { status: 304, headers: { ETag: '"variant"' } }))
  assert.equal((await send('/i/' + digest)).status, 304)
  fetch.mock.mockImplementation(async () => new Response(null, { status: 302, headers: { Location: 'https://elsewhere.example/img' } }))
  const redirect = await send('/i/' + digest)
  assert.equal(redirect.status, 502)
  assert.equal(redirect.headers.get('Location'), null)
})

test('knowledge forwards only public headers and query, retains JSON status/cache and rejects successful HTML', async t => {
  const path = knowledge + 'works?limit=1&name=a%2fb&name=+'
  const fetch = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url.href, contentOrigin + path)
    assert.equal(options.redirect, 'manual')
    assert.equal(options.method, 'GET')
    assert.deepEqual(Object.fromEntries(options.headers), { accept: 'application/json', 'if-none-match': '"works"' })
    return Response.json({ items: [] }, { headers: { 'Cache-Control': 'public, max-age=20', ETag: '"works"', 'Set-Cookie': 'forbidden=1' } })
  })
  const response = await send(path, { headers: {
    Accept: 'application/json', 'If-None-Match': '"works"', Cookie: 'folio_reader=' + token,
    Authorization: 'Bearer private', Host: new URL(siteOrigin).host, 'X-Forwarded-Host': 'elsewhere.example', 'X-Reader-ID': uuid,
  } })
  assert.deepEqual(await response.json(), { items: [] })
  assert.equal(response.headers.get('Cache-Control'), 'public, max-age=20')
  assert.equal(response.headers.get('ETag'), '"works"')
  assert.equal(response.headers.get('Set-Cookie'), null)
  assert.equal((await send(path, post())).status, 405)
  assert.equal((await send(knowledge + 'works%252f%252e%252e%252freader')).status, 404)
  assert.equal(fetch.mock.callCount(), 1)

  fetch.mock.mockImplementation(async () => Response.json({ error: 'missing' }, { status: 404 }))
  const missing = await send(path)
  assert.equal(missing.status, 404)
  assert.equal(missing.headers.get('Cache-Control'), 'no-cache')
  assert.deepEqual(await missing.json(), { error: 'missing' })
  fetch.mock.mockImplementation(async (_url, { method }) => {
    assert.equal(method, 'HEAD')
    return new Response(null, { status: 304, headers: { ETag: '"works"' } })
  })
  const cached = await send(path, { method: 'HEAD' })
  assert.equal(cached.status, 304)
  assert.equal(cached.body, null)
  fetch.mock.mockImplementation(async () => new Response('<html>fallback</html>', { headers: { 'Content-Type': 'text/html' } }))
  const invalid = await send(path)
  assert.equal(invalid.status, 502)
  assert.equal(invalid.headers.get('Cache-Control'), 'no-store')
  fetch.mock.mockImplementation(() => { throw new Error('transport unavailable') })
  const failed = await send(path)
  assert.equal(failed.status, 503)
  assert.equal(failed.headers.get('Cache-Control'), 'no-store')
})

test('auth rejects invalid methods, Origin, media types and oversized writes before network', async t => {
  const fetch = rejectFetch(t)
  for (const request of [
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' },
    post('{}', { Origin: 'null' }),
    post('{}', { Origin: siteOrigin.replace('://', '://www.'), 'X-Forwarded-Host': new URL(siteOrigin).host }),
    post('{}', { Origin: siteOrigin + '/' }),
    post('{}', { 'Content-Type': 'text/plain' }),
  ]) privateResponse(await send(auth + 'code', request), 403)
  privateResponse(await send(auth + 'bogus', post()), 404)
  privateResponse(await send(exploration + '/turns/' + uuid + '/events', post()), 404)
  const head = await send(auth + 'state', { method: 'HEAD' })
  privateResponse(head, 405)
  assert.equal(head.headers.get('Allow'), 'GET, POST')
  assert.equal(head.body, null)
  privateResponse(await send(auth + 'code', post('é'.repeat(4097))), 413)
  privateResponse(await send(auth + 'merge', post('é'.repeat(256 * 1024 + 1))), 413)
  assert.equal(fetch.mock.callCount(), 0)
})

test('auth relays normal turns, sessions, branch queries and allowed identity headers without retrying writes', async t => {
  const branch = exploration + '/branches/' + uuid
  const turn = exploration + '?session=' + uuid + '&opaque=a%2Fb'
  const fetch = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url.href, businessOrigin + turn)
    assert.equal(options.method, 'POST')
    assert.equal(options.redirect, 'manual')
    assert.equal(options.cache, 'no-store')
    assert.equal(options.body, '{"question":"港口"}')
    assert.deepEqual(Object.fromEntries(options.headers), {
      origin: businessOrigin, 'content-type': 'application/json; charset=utf-8',
      accept: 'application/json', 'x-reader-id': uuid, cookie: 'folio_reader=' + token + '; folio_flow=' + proof,
    })
    return Response.json({ error: 'quota' }, { status: 402, headers: { 'Cache-Control': 'public, max-age=100' } })
  })
  const response = await send(turn, post('{"question":"港口"}', {
    'Content-Type': 'application/json; charset=utf-8', Accept: 'application/json', 'X-Reader-ID': uuid,
    Cookie: 'unrelated=1; folio_reader=' + token + '; folio_flow=invalid; folio_flow=' + proof,
    Authorization: 'Bearer private', Referer: siteOrigin + '/login', 'X-Forwarded-Host': 'elsewhere.example',
    Host: new URL(siteOrigin).host, 'User-Agent': 'fixture', 'Last-Event-ID': '33',
  }))
  privateResponse(response, 402)
  assert.deepEqual(await response.json(), { error: 'quota' })

  for (const [path, body] of [
    [exploration + '/sessions', '{}'], [exploration + '/position?session=' + uuid, '{}'],
    [exploration + '/interrupt?session=' + uuid, '{}'], [branch + '/turns?session=' + uuid, '{}'],
    [branch + '/rollback?session=' + uuid, '{}'], [branch + '/compare?other=' + uuid, undefined],
    [branch + '/memories?q=%E6%B8%AF&scope=work', undefined],
    [branch + '/memories/%E7%A0%81%E5%A4%B4/history?session=' + uuid, undefined],
    [auth + 'email/link', '{}'], [auth + 'progress', '{}'], [auth + 'bookmark', '{}'],
    [auth + 'membership/checkout', '{}'], [auth + 'membership', undefined],
    [auth + 'merge', ' '.repeat(512 * 1024 - 2) + '{}'], [auth + 'code', ' '.repeat(8190) + '{}'],
    [auth + 'analytics', '{}'],
  ]) {
    fetch.mock.mockImplementation(async (url, options) => {
      assert.equal(url.href, businessOrigin + path)
      assert.equal(options.body, body)
      assert.equal(options.method, body === undefined ? 'GET' : 'POST')
      assert.equal(options.headers.get('Origin'), body === undefined ? null : businessOrigin)
      assert.equal(options.headers.get('User-Agent'), path.endsWith('/analytics') ? 'fixture' : null)
      return new Response(null, { status: 204 })
    })
    const init = body === undefined ? undefined : post(body, { 'User-Agent': 'fixture' })
    privateResponse(await send(path, init), 204)
  }
  fetch.mock.mockImplementation(() => { throw new Error('unavailable after write') })
  const calls = fetch.mock.callCount()
  privateResponse(await send(turn, post()), 503)
  assert.equal(fetch.mock.callCount(), calls + 1)
})

test('verification and logout relay only scoped host cookies, with expiry and deletion intact', async t => {
  const expiry = 'Wed, 09 Dec 2026 00:00:00 GMT'
  const fetch = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url.href, businessOrigin + auth + 'verify')
    assert.equal(options.headers.get('Cookie'), null)
    return new Response(null, { status: 204, headers: [
      ['Set-Cookie', 'folio_reader=' + token + '; Domain=business.example; Path=/; SameSite=None; Max-Age=60; Expires=' + expiry],
      ['Set-Cookie', 'folio_flow=invalid; Path=/'],
      ['Set-Cookie', 'different=' + token + '; Path=/'],
    ] })
  })
  const verify = await send(auth + 'verify', post())
  privateResponse(verify, 204)
  assert.deepEqual(verify.headers.getSetCookie(), [
    'folio_reader=' + token + '; Path=/reader-auth; Secure; HttpOnly; SameSite=Lax; Max-Age=60; Expires=' + expiry,
  ])
  fetch.mock.mockImplementation(async (url, options) => {
    assert.equal(url.href, businessOrigin + auth + 'logout')
    assert.equal(options.headers.get('Cookie'), 'folio_reader=' + token)
    return new Response(null, { status: 204, headers: { 'Set-Cookie': 'folio_reader=; Domain=.business.example; Max-Age=0' } })
  })
  const logout = await send(auth + 'logout', post('{}', { Cookie: 'folio_reader=' + token }))
  privateResponse(logout, 204)
  assert.deepEqual(logout.headers.getSetCookie(), ['folio_reader=; Path=/reader-auth; Secure; HttpOnly; SameSite=Lax; Max-Age=0'])
})

test('callback preserves both cookie fields and rebases only expected local 303 destinations', async t => {
  const path = auth + 'callback/wechat?state=a%2fb&code=hello+there'
  const location = '/login?returnTo=%2Fshelf'
  const fetch = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url.href, businessOrigin + path)
    assert.equal(options.method, 'GET')
    assert.equal(options.redirect, 'manual')
    assert.equal(options.headers.get('Cookie'), 'folio_flow=' + proof)
    return new Response(null, { status: 303, headers: [
      ['Location', businessOrigin + location],
      ['Set-Cookie', 'folio_reader=' + token + '; Domain=.business.example; Path=/'],
      ['Set-Cookie', 'folio_flow=; Domain=.business.example; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT'],
    ] })
  })
  const callback = await send(path, { headers: { Cookie: 'folio_flow=' + proof } })
  privateResponse(callback, 303)
  assert.equal(callback.headers.get('Location'), location)
  assert.equal(callback.headers.get('Referrer-Policy'), 'no-referrer')
  assert.deepEqual(callback.headers.getSetCookie(), [
    'folio_reader=' + token + '; Path=/reader-auth; Secure; HttpOnly; SameSite=Lax',
    'folio_flow=; Path=/reader-auth; Secure; HttpOnly; SameSite=Lax; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT',
  ])
  fetch.mock.mockImplementation(async () => new Response(null, { status: 303, headers: { Location: '/login?wechat=expired' } }))
  assert.equal((await send(path)).headers.get('Location'), '/login?wechat=expired')
  for (const [target, status] of [
    ['https://elsewhere.example/login', 303], ['//business.example/login', 303],
    [businessOrigin + '//elsewhere.example/login', 303], ['/./../..//elsewhere.example/login', 303],
    ['//elsewhere.example/login', 303], ['/\\outside.example/login', 303], ['login', 303], ['/login', 302],
  ]) {
    fetch.mock.mockImplementation(async () => new Response(null, { status, headers: { Location: target, 'Set-Cookie': 'folio_reader=' + token } }))
    const rejected = await send(path)
    privateResponse(rejected, 502)
    assert.equal(rejected.headers.get('Location'), null)
    assert.deepEqual(rejected.headers.getSetCookie(), [])
  }
  fetch.mock.mockImplementation(async () => new Response(null, { status: 303, headers: { Location: '/login' } }))
  privateResponse(await send(auth + 'state'), 502)
})

test('disabled WeChat methods stay local and guest state and exploration preserve the upstream gate', async t => {
  const fetch = rejectFetch(t)
  for (const flag of ['false', undefined]) {
    const methods = await send(auth + 'methods', undefined, { FOLIO_WORKER_WECHAT: flag })
    privateResponse(methods, 200)
    assert.deepEqual(await methods.json(), { wechat: false })
    for (const action of ['wechat/start', 'wechat/link']) {
      privateResponse(await send(auth + action, post(), { FOLIO_WORKER_WECHAT: flag }), 404)
    }
  }
  assert.equal(fetch.mock.callCount(), 0)
  fetch.mock.mockImplementation(async (url, options) => {
    assert.equal(url.origin, businessOrigin)
    assert.equal(options.headers.get('Cookie'), null)
    if (url.pathname === auth + 'methods') return Response.json({ wechat: true })
    if (url.pathname === auth + 'state') return Response.json(null)
    return Response.json({ error: 'login' }, { status: 401 })
  })
  const enabled = await send(auth + 'methods', undefined, { FOLIO_WORKER_WECHAT: 'true' })
  assert.deepEqual(await enabled.json(), { wechat: true })
  const state = await send(auth + 'state')
  privateResponse(state, 200)
  assert.equal(await state.json(), null)
  for (const path of [exploration, exploration + '/sessions', events + '?after=0']) {
    const guest = await send(path, { headers: { Cookie: 'folio_reader=invalid' } })
    privateResponse(guest, 401)
    assert.deepEqual(await guest.json(), { error: 'login' })
  }
})

test('SSE forwards cursors and emits each frame before later data, without a live-body deadline', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const path = events + '?session=' + uuid + '&after=7'
  const first = new TextEncoder().encode(': keepalive\n\n')
  const second = new TextEncoder().encode('event: delta\ndata: {"text":"潮"}\n\nid: 8\nevent: done\ndata: {}\n\n')
  let controller, upstreamSignal
  const stream = new ReadableStream({ start(value) { controller = value; value.enqueue(first) } })
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url.href, businessOrigin + path)
    assert.equal(options.cache, 'no-store')
    assert.deepEqual(Object.fromEntries(options.headers), {
      accept: 'text/event-stream', 'accept-encoding': 'identity', 'last-event-id': '7',
      'x-reader-id': uuid, cookie: 'folio_reader=' + token,
    })
    upstreamSignal = options.signal
    return new Response(stream, { headers: {
      'Content-Type': 'text/event-stream; charset=utf-8', 'Content-Length': '100', 'Content-Encoding': 'identity',
    } })
  })
  const response = await send(path, { headers: {
    Accept: 'application/json', 'Last-Event-ID': '7', Cookie: 'folio_reader=' + token, 'X-Reader-ID': uuid,
  } })
  privateResponse(response, 200, 'private, no-store, no-transform')
  assert.match(response.headers.get('Content-Type'), /^text\/event-stream/)
  assert.equal(response.headers.get('X-Accel-Buffering'), 'no')
  assert.equal(response.headers.get('Content-Length'), null)
  assert.equal(response.body, stream)
  const reader = response.body.getReader()
  assert.deepEqual(await reader.read(), { value: first, done: false })
  t.mock.timers.tick(60_000)
  assert.equal(upstreamSignal.aborted, false)
  controller.enqueue(second)
  controller.close()
  assert.deepEqual(await reader.read(), { value: second, done: false })
  assert.deepEqual(await reader.read(), { value: undefined, done: true })
})

test('SSE propagates downstream cancellation and the client abort signal', async t => {
  let cancelled, upstreamSignal
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    upstreamSignal = options.signal
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(Uint8Array.of(1))
        upstreamSignal.addEventListener('abort', () => controller.error(upstreamSignal.reason), { once: true })
      },
      cancel(reason) { cancelled = reason },
    })
    return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } })
  })
  const response = await send(events)
  const reader = response.body.getReader()
  await reader.read()
  await reader.cancel('disconnect')
  assert.equal(cancelled, 'disconnect')

  const client = new AbortController()
  const aborting = await send(events, { signal: client.signal })
  const pendingReader = aborting.body.getReader()
  await pendingReader.read()
  const pending = pendingReader.read()
  client.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  assert.equal(upstreamSignal.aborted, true)
})

test('SSE enforces a header deadline and preserves failure status and Retry-After', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const fetch = t.mock.method(globalThis, 'fetch', async (_url, { signal }) =>
    new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })),
  )
  const pending = send(events)
  t.mock.timers.tick(4500)
  privateResponse(await pending, 503)
  for (const status of [400, 401, 403, 404, 409, 429, 503]) {
    fetch.mock.mockImplementation(async () => Response.json({ error: 'unavailable' }, { status, headers: { 'Retry-After': '11' } }))
    const response = await send(events)
    privateResponse(response, status)
    assert.equal(response.headers.get('Retry-After'), '11')
    assert.deepEqual(await response.json(), { error: 'unavailable' })
  }
  let cancelled = false
  fetch.mock.mockImplementation(async () => new Response(new ReadableStream({
    cancel() { cancelled = true },
  }), { headers: { 'Content-Type': 'application/json' } }))
  privateResponse(await send(events), 502)
  assert.ok(cancelled)
  fetch.mock.mockImplementation(async () => new Response(null, { headers: { 'Content-Type': 'text/event-stream' } }))
  privateResponse(await send(events), 502)
})
