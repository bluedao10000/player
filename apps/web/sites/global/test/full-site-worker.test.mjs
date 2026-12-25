import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { readFile } from 'node:fs/promises'
import { readerLocales, textLanguages } from './chrome-assertion.mjs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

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
const policyMarker = '<!--folio-site-policy:global-->\n'
const shell = '<!doctype html><html lang="zh-CN" data-folio-site-policy="global"><div id="app"></div><script type="module" src="/assets/index-fixture.js"></script>'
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
  return new Response(policyMarker + tags)
}

test('full-site opt-in keeps the existing mixed and Global Worker routing isolated', async t => {
  const fetch = rejectFetch(t)
  const mixed = await send('/', undefined, { FOLIO_WORKER_FULL_SITE: undefined })
  assert.equal(mixed.status, 404)
  const global = await send('/', undefined, { FOLIO_WORKER_FULL_SITE: 'false', FOLIO_GLOBAL_PUBLIC_ONLY: 'true', FOLIO_LOCALE_ROUTING: 'true' })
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
    if (url.pathname === knowledge + 'weekly-updates') {
      assert.equal(url.href, businessOrigin + knowledge + 'weekly-updates?region=global')
      assert.equal(options.redirect, 'manual')
      return Response.json({ items: [{ work: 'tidepost', chapter: 'night-courier', workName: '潮汐邮局', episode: 1, status: 'aired' }] })
    }
    assert.equal(url.href, contentOrigin + knowledge + 'discovery')
    assert.equal(options.redirect, 'manual')
    return Response.json({ items: [{
      title: '潮汐邮局 </script>', href: '/work/tidepost', slug: 'tidepost', origin: 'original',
      edition_label: '2026', intro: '港口', characters: [],
      chapters: [{ slug: 'night-courier', title: '夜班邮差', href: '/story/night-courier', intro: '夜渡口', label: '第 1 集' }],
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
  assert.match(html, /\/work\/tidepost\/chapter\/night-courier\?roleplay=1#episode-roleplay/)
  assert.match(html, /第 1 集<\/span><span>海外已播/)
  const data = html.match(/id="folio-home-data" type="application\/json">([^<]*)<\/script>/)[1]
  assert.match(data, /\\u003c\/script>/)
  const home = JSON.parse(data)
  assert.equal(home.featured[0].title, '潮汐邮局 </script>')
  assert.deepEqual(home.stories, [{ title: '夜班邮差', href: '/story/night-courier', subtitle: '夜渡口',
    label: '第 1 集', work: '潮汐邮局 </script>' }])
  assert.equal(renderToStaticMarkup(createElement('small', null, home.stories[0].label)), '<small>第 1 集</small>')
  for (const directory of ['works', 'characters', 'stories']) {
    const page = await send('/' + directory + '/?q=%E6%B8%AF', undefined, { assets })
    assert.equal(page.status, 200)
    assert.ok((await page.text()).includes(siteOrigin + '/' + directory + '"'))
  }
  const head = await send('/', { method: 'HEAD', headers: { 'If-None-Match': '"asset"' } }, { assets })
  assert.equal(head.status, 200)
  assert.equal(head.body, null)
  assert.equal(assets.mock.callCount(), 5)
  assert.equal(fetch.mock.callCount(), 7)

  const newer = tags.replace('index-fixture.js', 'index-next.js')
  const next = await send('/', undefined, { assets: async () => new Response(policyMarker + newer) })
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
  assert.equal(assets.mock.calls.at(-1).arguments[0].method, 'GET')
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
    if (path === '/folio-assets.html') return assetTags(request)
    const headers = { 'Content-Type': 'text/javascript', ETag: '"chunk"' }
    if (request.headers.get('If-None-Match') === '"chunk"') return new Response(null, { status: 304, headers })
    if (request.headers.get('Range')) return new Response('abc', { status: 206, headers: { ...headers, 'Content-Range': 'bytes 0-2/6' } })
    if (path === '/assets/missing.js') return new Response('asset missing', { status: 404 })
    return new Response('abcdef', { headers })
  }
  const original = new Request(siteOrigin + '/assets/app.js?raw=%2f', { headers: { Range: 'bytes=0-2' } })
  const partial = await worker.fetch(original, { ...bindings, ASSETS: { fetch(request) {
    if (!request.url.endsWith('/folio-assets.html')) assert.equal(request, original)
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
      if (!request.url.endsWith('/folio-assets.html')) assert.equal(request.method, 'HEAD')
      return assets(request)
    } })
    assert.equal(head.status, path.endsWith('missing.js') || path === '/index.html' ? 404 : 200)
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

test('site-local work IDs keep using the business origin with shared public content configured', async t => {
  const ids = []
  t.mock.method(globalThis, 'fetch', url => {
    ids.push(url.href)
    return Response.json({ items: [] })
  })
  for (const path of ['works?q=tidepost', 'works/' + uuid, 'weekly-updates?region=global', 'discovery']) {
    assert.equal((await send(knowledge + path)).status, 200)
  }
  assert.deepEqual(ids, [
    businessOrigin + knowledge + 'works?q=tidepost',
    businessOrigin + knowledge + 'works/' + uuid,
    businessOrigin + knowledge + 'weekly-updates?region=global',
    contentOrigin + knowledge + 'discovery',
  ])
})

test('knowledge denies internal and unlisted paths without contacting the content origin', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ items: [] }))
  for (const prefix of ['sitemap-entries', '%73itemap-entries', 'worlds/tidepost/private']) {
    for (const method of ['GET', 'HEAD']) {
      const response = await send(knowledge + prefix, { method })
      assert.equal(response.status, 404)
      assert.equal(response.body, null)
    }
  }
  assert.equal(fetch.mock.callCount(), 0)
})

test('knowledge forwards only public headers and query, retains JSON status/cache and rejects successful HTML', async t => {
  const path = knowledge + 'works?limit=1&name=a%2fb&name=+'
  const fetch = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url.href, businessOrigin + path)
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
  privateResponse(await send(exploration, post('{"locale":"ja"}', { Origin: 'https://other.example' })), 403)
  privateResponse(await send(exploration, post(' '.repeat(8193))), 413)
  privateResponse(await send(auth + 'merge', post('é'.repeat(256 * 1024 + 1))), 413)
  assert.equal(fetch.mock.callCount(), 0)
})

test('auth relays normal turns, sessions, branch queries and allowed identity headers without retrying writes', async t => {
  const branch = exploration + '/branches/' + uuid
  const turn = exploration + '?session=' + uuid + '&opaque=a%2Fb'
  const question = '{ "question":"港口", "locale":"ja" }'
  const fetch = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url.href, businessOrigin + turn)
    assert.equal(options.method, 'POST')
    assert.equal(options.redirect, 'manual')
    assert.equal(options.cache, 'no-store')
    assert.equal(options.body, question)
    assert.deepEqual(Object.fromEntries(options.headers), {
      origin: businessOrigin, 'content-type': 'application/json; charset=utf-8',
      accept: 'application/json', 'x-reader-id': uuid, cookie: 'folio_reader=' + token,
    })
    return Response.json({ error: 'quota' }, { status: 402, headers: { 'Cache-Control': 'public, max-age=100' } })
  })
  const response = await send(turn, post(question, {
    'Content-Type': 'application/json; charset=utf-8', Accept: 'application/json', 'X-Reader-ID': uuid,
    Cookie: 'unrelated=1; folio_reader=' + token + '; folio_flow=' + proof,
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

test('Google navigation validates both redirects and reissues only action-scoped cookies', async t => {
  const options = { GOOGLE_CLIENT_ID: 'fixture', GLOBAL_RELAY_SECRET: 'fixture-relay', FOLIO_LOCALE_ROUTING: 'true' }
  const google = new URL('https://accounts.google.com/o/oauth2/v2/auth')
  const callbackOrigin = siteOrigin.startsWith('https://www.') ? siteOrigin : siteOrigin.replace('https://', 'https://www.')
  const wwwAlias = siteOrigin.replace('https://', 'https://www.')
  google.searchParams.set('client_id', options.GOOGLE_CLIENT_ID)
  google.searchParams.set('redirect_uri', callbackOrigin + '/api/auth/google/callback')
  const startPath = auth + 'google/start?locale=ja&returnTo=%2Fja%2Fme'
  const callbackPath = '/api/auth/google/callback?code=fixture'
  const upstreamCallbackPath = auth + 'google/callback?code=fixture'
  const fetch = t.mock.method(globalThis, 'fetch', async (url, upstream) => {
    assert.equal(url.href, businessOrigin + startPath)
    assert.equal(upstream.redirect, 'manual')
    assert.equal(upstream.headers.get('X-Global-Relay-Secret'), 'fixture-relay')
    assert.equal(upstream.headers.get('Cookie'), null)
    return new Response(null, { status: 302, headers: [
      ['Location', google.href],
      ['Set-Cookie', 'folio_google_flow=' + proof + '; Domain=business.example; Max-Age=600'],
      ['Set-Cookie', 'folio_reader=' + token],
    ] })
  })
  const start = await send(startPath, { headers: { 'X-Global-Relay-Secret': 'forged', Cookie: 'folio_google_flow=' + proof } }, options)
  privateResponse(start, 302)
  assert.equal(start.headers.get('Location'), google.href)
  assert.equal(start.headers.get('Referrer-Policy'), 'no-referrer')
  assert.deepEqual(start.headers.getSetCookie(), [
    'folio_google_flow=' + proof + '; Path=/api/auth/google/callback; Secure; HttpOnly; SameSite=Lax; Max-Age=600',
  ])
  const legacyCallback = await send(upstreamCallbackPath, { headers: { Cookie: 'folio_google_flow=' + proof } }, options)
  privateResponse(legacyCallback, 404)
  const wwwCallback = await worker.fetch(new Request(wwwAlias + callbackPath), {
    SITE_URL: siteOrigin, KNOWLEDGE_API_URL: businessOrigin, GLOBAL_IMAGE_ORIGIN: imageOrigin,
    FOLIO_WORKER_FULL_SITE: 'true', FOLIO_WORKER_WECHAT: 'false', ASSETS: { fetch: async () => new Response(null, { status: 404 }) },
  })
  assert.equal(wwwCallback.status, 307)
  assert.equal(wwwCallback.headers.get('Location'), siteOrigin + callbackPath)
  assert.equal(wwwCallback.headers.get('Cache-Control'), 'private, no-store')
  assert.equal(wwwCallback.headers.get('Referrer-Policy'), 'no-referrer')
  for (const target of [google.href.replace('/v2/auth', '/v2/auth/'), google.href.replace('client_id=fixture', 'client_id=other'),
    google.href.replace('client_id=fixture', 'client_id=fixture&client_id=fixture'), google.href.replace('accounts.google.com', 'other.example'),
    google.href.replace(encodeURIComponent(callbackOrigin), encodeURIComponent('https://elsewhere.example'))]) {
    fetch.mock.mockImplementation(async () => new Response(null, { status: 302, headers: { Location: target, 'Set-Cookie': 'folio_google_flow=' + proof } }))
    const invalid = await send(startPath, undefined, options)
    privateResponse(invalid, 502)
    assert.deepEqual(invalid.headers.getSetCookie(), [])
  }
  const location = '/ja/login?returnTo=%2Fja%2Fme&google=confirm-email'
  fetch.mock.mockImplementation(async (url, upstream) => {
    assert.equal(url.href, businessOrigin + upstreamCallbackPath)
    assert.equal(upstream.headers.get('Cookie'), 'folio_google_flow=' + proof)
    return new Response(null, { status: 303, headers: [
      ['Location', location],
      ['Set-Cookie', 'folio_google_flow=; Max-Age=0'],
      ['Set-Cookie', 'folio_google_continuation=' + proof + '; Max-Age=300'],
      ['Set-Cookie', 'folio_wallet_flow=' + proof],
    ] })
  })
  const callback = await send(callbackPath, { headers: { Cookie: 'folio_google_flow=' + proof + '; folio_wallet_flow=' + proof } }, options)
  privateResponse(callback, 303)
  assert.equal(callback.headers.get('Location'), location)
  assert.equal(callback.headers.get('Referrer-Policy'), 'no-referrer')
  assert.deepEqual(callback.headers.getSetCookie(), [
    'folio_google_flow=; Path=/api/auth/google/callback; Secure; HttpOnly; SameSite=Lax; Max-Age=0',
    'folio_google_continuation=' + proof + '; Path=/reader-auth; Secure; HttpOnly; SameSite=Lax; Max-Age=300',
  ])
  for (const [target, status] of [
    [businessOrigin + location, 303], ['//business.example/ja/login', 303], ['/ja/lo%67in', 303], ['/ja/me', 303],
    [location, 302], [location + '&returnTo=https://outside.example', 303],
    ['/ja/login?returnTo=%2F%2Foutside.example', 303], ['/ja/login?returnTo=%2Fja%2Flogin', 303],
  ]) {
    fetch.mock.mockImplementation(async () => new Response(null, { status, headers: { Location: target, 'Set-Cookie': 'folio_reader=' + token } }))
    const rejected = await send(callbackPath, undefined, options)
    privateResponse(rejected, 502)
    assert.equal(rejected.headers.get('Location'), null)
    assert.deepEqual(rejected.headers.getSetCookie(), [])
  }
  const calls = fetch.mock.callCount()
  privateResponse(await send(callbackPath, { headers: { Cookie: 'folio_google_flow=' + proof + '; folio_google_flow=' + proof } }, options), 400)
  assert.equal(fetch.mock.callCount(), calls)
})

test('full-site auth blocks domestic actions and fails closed on old or malformed capabilities and membership', async t => {
  const fetch = rejectFetch(t)
  for (const flag of ['true', undefined]) {
    await assert.rejects(send(auth + 'methods', undefined, { FOLIO_WORKER_WECHAT: flag }), /FOLIO_WORKER_WECHAT=false/)
  }
  for (const [action, init] of [
    ['wechat/start', post()], ['wechat/link', post()], ['callback/wechat', undefined], ['wechat/callback', undefined],
    ['membership/checkout', post()], ['%77echat/start', post()], ['callback/%77echat', undefined],
    ['membership/%63heckout', post()], ['membership%2Fcheckout', post()],
  ]) privateResponse(await send(auth + action, init), 404)
  assert.equal(fetch.mock.callCount(), 0)
  for (const [data, version] of [[{ wechat: true }, ''], [{ wechat: false, google: 'true', wallet: true }, '1']]) {
    fetch.mock.mockImplementation(async () => Response.json(data, { headers: { 'X-Global-Reader-Version': version } }))
    const methods = await send(auth + 'methods')
    privateResponse(methods, 200)
    assert.deepEqual(await methods.json(), { wechat: false, google: false, wallet: false })
  }
  fetch.mock.mockImplementation(async () => Response.json({ wechat: false, google: true, wallet: true, extra: true },
    { headers: { 'X-Global-Reader-Version': '1' } }))
  assert.deepEqual(await (await send(auth + 'methods')).json(), { wechat: false, google: true, wallet: true })
  const summary = {
    plan: 'free', periodStart: '2026-12-01T00:00:00Z', periodEnd: '2027-01-01T00:00:00Z',
    credits: 10, usedMicro: 1000000, creditUsage: [], wallets: [], paymentAvailable: false, offers: [],
  }
  for (const version of ['', '2', '1']) {
    fetch.mock.mockImplementation(async () => Response.json({ ...summary, fen: 20, alipay: true },
      { headers: { 'X-Global-Reader-Version': version } }))
    const membership = await (await send(auth + 'membership')).json()
    assert.equal(membership.credits, version === '1' ? 10 : 0)
    assert.equal(membership.paymentAvailable, false)
    assert.equal('alipay' in membership || 'fen' in membership, false)
  }
  fetch.mock.mockImplementation(async (url, upstream) => {
    assert.equal(url.origin, businessOrigin)
    assert.equal(upstream.headers.get('Cookie'), null)
    if (url.pathname === auth + 'state') return Response.json(null)
    return Response.json({ error: 'login' }, { status: 401 })
  })
  assert.equal(await (await send(auth + 'state')).json(), null)
  for (const path of [exploration, exploration + '/sessions', events + '?after=0']) {
    privateResponse(await send(path), 401)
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

const localeIds = Object.keys(readerLocales)
const targets = localeIds.filter(locale => locale !== 'zh')
const locations = xml => [...xml.matchAll(/<loc>(.*?)<\/loc>/g)].map(match => match[1])
function assertAlternates(html, path, locale, eligible = localeIds) {
  assert.deepEqual([...html.matchAll(/rel="canonical" href="([^"]+)"/g)].map(match => match[1]), [siteOrigin + '/' + locale + path])
  assert.match(html, new RegExp('property="og:locale" content="' + readerLocales[locale].og + '"'))
  const alternate = eligible.includes(locale) && eligible.length > 1 ? eligible : []
  const expected = alternate.map(id => [readerLocales[id].hreflang, siteOrigin + '/' + id + path])
  if (path === '/' && alternate.includes('en')) expected.push(['x-default', siteOrigin + '/en/'])
  assert.deepEqual([...html.matchAll(/rel="alternate" href="([^"]+)" hreflang="([^"]+)"/g)].map(([, href, lang]) => [lang, href]), expected)
  assert.deepEqual([...html.matchAll(/property="og:locale:alternate" content="([^"]+)"/g)].map(match => match[1]),
    alternate.filter(id => id !== locale).map(id => readerLocales[id].og))
}
const localeFlag = { FOLIO_LOCALE_ROUTING: 'true' }
const localeSend = (path, init, options) => send(path, init, { ...localeFlag, ...options })

test('locale rollout negotiates only at home, preserves raw aliases, and rejects reserved lookalikes', async t => {
  const fetch = rejectFetch(t)
  for (const method of ['GET', 'HEAD']) {
    for (const [header, locale, Cookie] of [
      ['ja, zh-Hans;q=0.9, en;q=0.5', 'ja'], ['ja-JP', 'ja'], ['ko', 'ko'], ['ko-KR', 'ko'],
      ['zh-TW', 'en'], ['fr', 'en'], ['en;q=0,zh;q=0,*', 'ja'], ['ja', 'ko', 'folio_locale=ko'],
    ]) {
      const response = await localeSend('/?x=%2f&x=+', { method, headers: { 'Accept-Language': header, ...(Cookie && { Cookie }) } })
      assert.equal(response.status, 302)
      assert.equal(response.headers.get('Location'), '/' + locale + '/?x=%2f&x=+')
      assert.equal(response.headers.get('Vary'), 'Cookie, Accept-Language')
      assert.equal(response.headers.get('Cache-Control'), 'private, no-store')
      assert.equal(response.headers.get('Set-Cookie'), null)
    }
  }
  for (const [path, location] of [
    ['/works?', '/en/works?'],
    ['/en', '/en/'],
    ['/zh/character/mio/?x=%2f&x=+', '/zh/anime/tidepost/character/mio?x=%2f&x=+'],
    ['/en/account', '/en/me'],
    ['/ja/account?term=A+B&term=%2F', '/ja/me?term=A+B&term=%2F'],
    ['/ko/story/last-ferry?', '/ko/anime/tidepost/chapter/last-ferry?'],
    ['/en/story/last-ferry', '/en/anime/tidepost/chapter/last-ferry'],
  ]) {
    const response = await localeSend(path, { method: 'HEAD', headers: { Cookie: 'folio_locale=zh-CN' } })
    assert.equal(response.status, 302, path)
    assert.equal(response.headers.get('Location'), location)
    assert.equal(response.body, null)
  }
  for (const path of ['/xx/sitemap.xml', '/xx/works', '/en//works',
    '/en/anime/tidepost/chapter/%78', '/en/account/test-payment-orders', '/en/works/extra']) {
    assert.equal((await localeSend(path)).status, 404, path)
  }
  const wrongHost = await localeSend('/', { headers: { Host: 'foreign.example' } })
  assert.equal(wrongHost.status, 421)
  const wrongMethod = await localeSend('/en/works', post())
  assert.equal(wrongMethod.status, 405)
  assert.equal(wrongMethod.headers.get('Allow'), 'GET, HEAD')
  assert.equal((await send('/en/account', post(), { FOLIO_LOCALE_ROUTING: 'false' })).headers.get('Location'), '/me')
  assert.equal(fetch.mock.callCount(), 0)
})

test('locale switch validates exact form and issues a host-only preference cookie', async t => {
  const fetch = rejectFetch(t)
  const form = (next, to = 'zh', headers = {}) => ({
    method: 'POST', headers: { Origin: siteOrigin, 'Content-Type': 'application/x-www-form-urlencoded', ...headers },
    body: new URLSearchParams({ to, next }).toString(),
  })
  const next = '/en/anime/tidepost/chapter/night-courier?x=%2f&x=+#passage-dock'
  for (const from of localeIds) for (const to of localeIds) {
    const changed = await localeSend('/locale/switch', form(next.replace('/en/', '/' + from + '/'), to))
    assert.equal(changed.status, 303)
    assert.equal(changed.headers.get('Location'), next.replace('/en/', '/' + to + '/'))
    assert.equal(changed.headers.get('Cache-Control'), 'private, no-store')
    assert.equal(changed.headers.get('Set-Cookie'), 'folio_locale=' + readerLocales[to].tag + '; Path=/; Max-Age=31536000; Secure; HttpOnly; SameSite=Lax')
  }
  const samePage = await localeSend('/en/me?x=%2f&x=+', form('/en/me?x=%2f&x=+'))
  assert.equal(samePage.status, 303)
  assert.equal(samePage.headers.get('Location'), '/zh/me?x=%2f&x=+')
  assert.equal((await localeSend('/en/me?x=1', form('/en/me?x=2'))).status, 400)
  const wrongMethod = await localeSend('/locale/switch')
  assert.equal(wrongMethod.status, 405)
  assert.equal(wrongMethod.headers.get('Allow'), 'POST')
  for (const [init, status] of [
    [form(next, 'xx'), 400], [form('/xx/me'), 400], [form('//evil.example/me'), 400],
    [form('/en/../me'), 400], [form('/en/%2e/works'), 400], [form('/reader-auth/state'), 400],
    [form('/en/me?' + 'x'.repeat(16_384)), 413], [form(next, 'zh', { Origin: 'https://other.example' }), 403],
    [form(next, 'zh', { 'Content-Type': 'application/json' }), 415],
    [{ ...form(next), body: 'to=en&to=zh&next=%2Fme' }, 400],
    [{ ...form(next), body: 'to=en&next=%2Fme&extra=x' }, 400],
  ]) {
    const response = await localeSend('/locale/switch', init)
    assert.equal(response.status, status)
    assert.equal(response.headers.get('Set-Cookie'), null)
  }
  assert.equal(fetch.mock.callCount(), 0)
})

test('localized private shells use clean assets and first-byte metadata and form', async t => {
  const fetch = rejectFetch(t)
  const mount = '<div id="app"><!--folio-noscript--></div>'
  const html = '<!doctype html><html lang="zh-CN" data-folio-site-policy="global"><head><!--folio-head--><title>Folio 时光</title><!--/folio-head-->' +
    tags + '</head><body>' + mount + '</body></html>'
  const assets = request => {
    assert.equal(request.url, siteOrigin + '/index.html')
    assert.equal(request.method, 'GET')
    assert.equal(request.headers.get('Cookie'), null)
    assert.equal(request.headers.get('If-None-Match'), null)
    return new Response(html, { headers: { 'Content-Type': 'text/html', 'Content-Length': '3', ETag: '"fixture"' } })
  }
  const [en, zh] = await Promise.all([
    localeSend('/en/me?x=%2f&x=+', { headers: { Cookie: 'folio_locale=zh-CN', 'If-None-Match': '"fixture"' } }, { assets }),
    localeSend('/zh/shelf', undefined, { assets }),
  ])
  assert.equal(en.status, 200)
  assert.equal(en.headers.get('Content-Language'), 'en')
  assert.equal(en.headers.get('Cache-Control'), 'private, no-store')
  assert.equal(en.headers.get('ETag'), null)
  assert.equal(en.headers.get('Content-Length'), null)
  const english = await en.text()
  assert.match(english, /<html lang="en" data-folio-localized="true" data-folio-site-policy="global">/)
  assert.match(english, /content="noindex,follow"/)
  assert.match(english, /property="og:locale" content="en_US"/)
  assert.ok(english.includes(siteOrigin + '/en/me"'))
  assert.match(english, /<form[^>]+method="post"[^>]*>/)
  assert.match(english, /value="\/en\/me\?x=%2f&amp;x=\+"/)
  assert.match(english, /name="to" value="en" lang="en" aria-current="true"/)
  assert.ok(english.includes(tags))
  assert.equal(zh.headers.get('Content-Language'), 'zh-CN')
  assert.match(await zh.text(), /<html lang="zh-CN"[^>]*>[\s\S]*我的书架/)
  for (const [locale, { tag, form, autonym }] of Object.entries(readerLocales)) {
    const response = await localeSend('/' + locale + '/me', undefined, { assets })
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('Content-Language'), tag)
    const html = await response.text()
    assert.match(html, /content="noindex,follow"/)
    assert.ok(html.includes('aria-label="' + form + '"'))
    assert.ok(html.includes(`<details class="reader-language"><summary class="reader-language-trigger" aria-label="${form}: ${autonym}"><span lang="${tag}">${autonym}</span></summary>`))
    assert.deepEqual([...html.matchAll(/name="to" value="([^"]+)" lang="([^"]+)"([^>]*)>([^<]+)</g)].map(([, id, lang, active, name]) =>
      [id, lang, active, name]), Object.entries(readerLocales).map(([id, { tag, autonym }]) =>
      [id, tag, id === locale ? ' aria-current="true"' : '', autonym]))
    const head = await localeSend('/' + locale + '/me', { method: 'HEAD' }, { assets })
    assert.equal(head.status, 200)
    assert.equal(head.body, null)
  }
  for (const broken of [
    shell,
    html.replace(mount, '<template>' + mount + '</template>'),
    html.replace(mount, '<noscript>' + mount + '</noscript>'),
    html.replace(mount, '<section inert>' + mount + '</section>'),
    html.replace(mount, '<div id="app"></div>' + mount),
    html.replace(mount, '<template id="app"></template>' + mount),
    html.replace(mount, '<div id="not-app"><!--folio-noscript--></div>'),
    html.replace(tags, ''),
    html.replace(tags, '<!--' + tags + '-->'),
    html.replace(tags, '').replace('<!--/folio-head-->', tags + '<!--/folio-head-->'),
    html.replace('/assets/index-fixture.js', 'https://elsewhere.example/index.js'),
  ]) {
    const malformed = await localeSend('/en/me', undefined, { assets: () => new Response(broken, { headers: { 'Content-Type': 'text/html' } }) })
    assert.equal(malformed.status, 503)
    assert.equal(malformed.headers.get('Retry-After'), '60')
  }
  assert.equal(fetch.mock.callCount(), 0)
})

test('localized public content and locale sitemaps share indexability and canonical identity', async t => {
  const work = { slug: 'tidepost', href: '/work/tidepost', title: '潮汐邮局', intro: '港口的邮局', origin: 'original' }
  const chapter = { slug: 'night-courier', href: '/story/night-courier', title: '夜班邮差', intro: '渡口', label: '第 1 集' }
  const xml = paths => '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
    paths.map(path => '<url><loc>' + contentOrigin + path + '</loc></url>').join('') + '</urlset>'
  const sitemap = () => new Response(xml(['/', '/works', work.href, chapter.href, '/work/tidepost/chapter/night-courier']), {
    headers: { 'Content-Type': 'application/xml' },
  })
  const fetch = t.mock.method(globalThis, 'fetch', async url => {
    if (url.pathname === '/sitemap.xml') return sitemap()
    if (url.pathname.endsWith('/discovery')) return Response.json({ items: [{ ...work, edition_label: '2026', chapters: [], characters: [] }] })
    assert.equal(url.pathname, knowledge + 'worlds/tidepost/chapters/night-courier')
    return Response.json({ work, chapter, scenes: [], blocks: [{ key: 'a', text: '她递出一封信。', anchors: ['reading-a', 'passage-dock'] }] })
  })
  const path = '/en/anime/tidepost/chapter/night-courier'
  const response = await localeSend(path + '?x=%2f', undefined, { assets: assetTags })
  assert.equal(response.status, 200)
  const html = await response.text()
  const { englishChrome } = await import('./chrome-assertion.mjs')
  assert.match(englishChrome(html), /Some material is shown in its original language/)
  assert.match(html, /id="passage-dock"/)
  assert.match(html, /"inLanguage":"en"/)
  assert.match(html, /"inLanguage":"zh-CN"/)
  assert.ok(html.includes(siteOrigin + path + '"'))
  assert.match(html, /noindex,follow/)
  assert.match(html, /<title data-landing>夜班邮差 · Folio<\/title>/)
  assert.doesNotMatch(html, /hreflang=|og:locale:alternate/)
  const head = await localeSend(path, { method: 'HEAD' }, { assets: assetTags })
  assert.equal(head.status, 200)
  assert.equal(head.body, null)
  const home = await (await localeSend('/en/', undefined, { assets: assetTags })).text()
  assert.equal(JSON.parse(home.match(/id="folio-home-data" type="application\/json">([^<]+)/)[1]).pathname, '/en/')
  const chinese = await (await localeSend('/zh/sitemap.xml')).text()
  assert.equal((chinese.match(/\/zh\/anime\/tidepost\/chapter\/night-courier/g) ?? []).length, 1)
  for (const locale of targets) {
    const target = await localeSend('/' + locale + '/sitemap.xml')
    assert.equal(target.status, 200)
    assert.deepEqual(locations(await target.text()), [])
  }
  const index = await (await localeSend('/sitemap.xml')).text()
  assert.match(index, /<sitemapindex/)
  assert.match(index, /\/zh\/sitemap.xml/)
  assert.deepEqual(locations(index), [siteOrigin + '/zh/sitemap.xml'])
  fetch.mock.mockImplementation(async () => new Response(xml(['/reader-auth/state']), { headers: { 'Content-Type': 'application/xml' } }))
  const invalid = await localeSend('/en/sitemap.xml')
  assert.equal(invalid.status, 503)
  assert.equal(invalid.headers.get('Retry-After'), '60')
})

test('localized Google callbacks preserve all four local return paths and SSE stays byte-identical', async t => {
  const frame = 'id: 7\nevent: delta\ndata: {"text":"片段"}\n\n'
  let location
  const fetch = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.headers.get('Cookie'), 'folio_reader=' + token)
    if (url.pathname.endsWith('/events')) {
      assert.equal(options.headers.get('Last-Event-ID'), '6')
      return new Response(frame, { headers: { 'Content-Type': 'text/event-stream' } })
    }
    const headers = new Headers({ Location: location })
    headers.append('Set-Cookie', 'folio_reader=' + token + '; Path=/')
    headers.append('Set-Cookie', 'folio_google_flow=; Max-Age=0')
    return new Response(null, { status: 303, headers })
  })
  const Cookie = 'folio_locale=en; folio_reader=' + token
  for (const locale of ['en', 'zh', 'ja', 'ko']) {
    const returnTo = '/' + locale + '/works?x=%2B&x=+'
    location = '/' + locale + '/login?' + new URLSearchParams({ returnTo })
    const callback = await localeSend('/api/auth/google/callback?code=fixture', { headers: { Cookie } })
    assert.equal(callback.status, 303)
    assert.equal(callback.headers.get('Location'), location)
    assert.equal(callback.headers.getSetCookie().length, 2)
  }
  const stream = await localeSend(events, { headers: { Cookie, 'Last-Event-ID': '6' } })
  assert.equal(stream.headers.get('Cache-Control'), 'private, no-store, no-transform')
  assert.equal(await stream.text(), frame)
  assert.equal(fetch.mock.callCount(), 5)
})

test('translation overlay uses compiled packs, live source and local representation validators', async t => {
  const { syntheticSources, translationFixture } = await import('./translation-fixtures.mjs')
  const model = syntheticSources()
  const fixture = await translationFixture(model)
  t.after(fixture.close)
  const selectors = '?locale=en&folio_meta=1'
  const url = knowledge + 'worlds/' + model.work.slug
  const api = { ...model.works[model.work.slug] }
  const catalog = structuredClone(model.listings.discovery)
  let sourceError
  let promote
  let malformed = false
  let kvReads = []
  const configuration = {
    assets: assetTags, FOLIO_LOCALE_ROUTING: 'true', FOLIO_TRANSLATION_OVERLAY: 'true',
    TRANSLATIONS_KV: { get(key) { kvReads.push(key); return fixture.binding.get(key) } },
  }
  const origin = t.mock.method(globalThis, 'fetch', async (input, init) => {
    const outgoing = new URL(input instanceof Request ? input.url : input)
    assert.equal(outgoing.origin, contentOrigin)
    assert.ok(!outgoing.searchParams.has('locale') && !outgoing.searchParams.has('folio_meta'))
    if (outgoing.pathname === '/sitemap.xml') {
      const paths = ['/', '/works', '/characters', '/stories', model.work.href, model.chapterDetail.chapter.href,
        model.characterDetail.character.href, model.sceneDetail.scene.href]
      return new Response('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
        paths.map(path => '<url><loc>' + contentOrigin + path + '</loc></url>').join('') + '</urlset>',
      { headers: { 'Content-Type': 'application/xml' } })
    }
    if (outgoing.pathname === knowledge + 'discovery') return Response.json(catalog)
    if (outgoing.pathname === knowledge + 'worlds') return Response.json(model.listings.home)
    if (outgoing.pathname === url) {
      assert.equal(new Headers(init.headers).get('If-None-Match'), null)
      if (sourceError) return new Response(null, { status: sourceError, headers: { 'Retry-After': '8' } })
      if (malformed) return new Response('{"bad"', { headers: { 'Content-Type': 'application/json' } })
      return Response.json(api.world, { headers: { ETag: '"origin-zh"', Vary: 'Accept-Encoding', 'Last-Modified': 'Thu, 01 Jan 1970 00:00:00 GMT' } })
    }
    for (const [kind, slug] of [['chapter', 'opening'], ['scene', 'station'], ['character', 'guide']]) {
      if (outgoing.pathname === url + '/' + kind + 's/' + slug) {
        if (kind === 'scene' && promote) {
          fixture.map.set('tr/v1/current', promote)
          promote = undefined
        }
        return Response.json(api[kind + '/' + slug])
      }
    }
    return new Response(null, { status: 404 })
  })
  const sendActive = (path, init) => send(path, init, configuration)
  for (const [query, status] of [['?locale=en&locale=zh', 400], ['?locale=xx', 400], ['?folio_meta=1', 400]]) {
    const response = await sendActive(url + query)
    assert.equal(response.status, status)
    assert.equal(response.headers.get('Cache-Control'), 'no-store')
  }
  assert.equal(origin.mock.callCount(), 0)
  for (const locale of ['ja', 'ko']) {
    const response = await sendActive(url + '?locale=' + locale)
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('Content-Language'), locale + ', zh-CN')
    const projection = await response.json()
    assert.equal(projection._i18n.locale, locale)
    assert.equal(projection.translation_status, 'complete')
  }
  const english = await sendActive(url + '?first=%2f&locale=en&next=+&folio_meta=1&first=%2F', {
    headers: { Cookie: 'folio_locale=zh-CN', 'Accept-Language': 'zh', 'If-None-Match': '"origin-zh"' },
  })
  assert.equal(new URL(origin.mock.calls.at(-1).arguments[0]).search, '?first=%2f&next=+&first=%2F')
  assert.equal(english.headers.get('Content-Language'), 'en, zh-CN')
  assert.equal(english.headers.get('Last-Modified'), null)
  assert.equal(english.headers.get('Vary'), 'Accept-Encoding')
  const resolved = await english.json()
  assert.equal(resolved._i18n.release, fixture.report.release)
  assert.equal(resolved.translation_status, 'complete')
  assert.equal(resolved.work._i18n.fields['/title'].state, 'reviewed')
  const normal = await sendActive(url + selectors)
  const etag = normal.headers.get('ETag')
  assert.match(etag, /^W\//)
  for (const method of ['GET', 'HEAD']) {
    const cached = await sendActive(url + selectors, { method, headers: { 'If-None-Match': '"other", ' + etag.slice(2) } })
    assert.equal(cached.status, 304)
    assert.equal(cached.headers.get('ETag'), etag)
    assert.equal(await cached.text(), '')
  }
  const head = await sendActive(url + selectors, { method: 'HEAD' })
  assert.equal(head.headers.get('ETag'), etag)
  assert.equal(await head.text(), '')
  assert.equal((await sendActive(url + selectors, { method: 'POST' })).status, 405)
  const chinese = await (await sendActive(url + '?locale=zh&folio_meta=1')).json()
  assert.equal(chinese.work.title, model.work.title)
  assert.deepEqual(chinese.reviewedLocales, ['en', 'ja', 'ko'])
  kvReads = []
  const raw = await (await sendActive(url + '?locale=zh')).json()
  assert.deepEqual(raw, model.world)
  assert.deepEqual(kvReads, [])
  const rolledBack = await (await send(url + selectors, undefined, { ...configuration, FOLIO_TRANSLATION_OVERLAY: 'false' })).json()
  assert.equal(rolledBack.work.title, model.work.title)
  assert.equal(rolledBack._i18n, undefined)
  assert.equal((await (await send(url + selectors, undefined, { ...configuration, TRANSLATIONS_KV: undefined })).json())._i18n, undefined)
  assert.equal((await (await sendActive(knowledge + 'worlds?placement=home' + selectors.replace('?', '&'))).json()).items[0].translation_status, 'complete')

  for (const path of ['/', '/works', '/characters', '/stories', '/anime/fixture-world',
    '/anime/fixture-world/chapter/opening', '/anime/fixture-world/character/guide', '/anime/fixture-world/scene/station']) {
    for (const locale of localeIds) {
      const response = await sendActive('/' + locale + path)
      assert.equal(response.status, 200)
      const html = await response.text()
      assert.match(html, /name="robots" content="index,follow"/)
      assert.equal(response.headers.get('Content-Language'), readerLocales[locale].tag)
      assertAlternates(html, path, locale)
      assert.doesNotMatch(html, /class="reader-source-notice"/)
      if (path === '/anime/fixture-world' && locale === 'en') {
        assert.ok(html.includes('<h1>' + resolved.work.title + '</h1>'))
        assert.ok(html.includes('"inLanguage":"en"'))
      }
    }
  }
  const next = await translationFixture({ ...model, locales: ['en'], target(locale, id, field) {
    if (id.page === 'scene/station' && field.path === '/scene/text') return 'New generation scene text'
  } })
  t.after(next.close)
  for (const [key, value] of next.map) if (key !== 'tr/v1/current') fixture.map.set(key, value)
  const oldPointer = fixture.map.get('tr/v1/current')
  promote = next.map.get('tr/v1/current')
  kvReads = []
  const pinned = await (await sendActive('/en/anime/fixture-world?chapter=opening&scene=station')).text()
  assert.match(pinned, /Reviewed fixture-world scene\/station \/scene\/text/)
  assert.doesNotMatch(pinned, /New generation scene text/)
  assert.equal(kvReads.filter(key => key === 'tr/v1/current').length, 1)
  const promoted = await (await sendActive(url + '/scenes/station' + selectors)).json()
  assert.equal(promoted.scene.text, 'New generation scene text')
  assert.equal(promoted._i18n.release, next.report.release)
  fixture.map.set('tr/v1/current', oldPointer)

  for (const locale of targets) {
    const initialSitemap = await (await sendActive('/' + locale + '/sitemap.xml')).text()
    assert.ok(locations(initialSitemap).includes(siteOrigin + '/' + locale + '/anime/fixture-world/chapter/opening'))
  }

  // Simulate a reviewed Japanese chapter built against a different source hash.
  const { canonical, digest: sha, reviewDigest } = await import('../src/features/translations/core.ts')
  const prefix = 'tr/v1/r/' + fixture.report.release + '/'
  const manifest = JSON.parse(fixture.map.get(prefix + 'manifest'))
  const artifacts = Object.fromEntries(Object.keys(manifest.artifacts).map(key => [key, fixture.map.get(prefix + key)]))
  const item = manifest.inventory['ja/fixture-world/chapter/opening']
  const pack = JSON.parse(artifacts[item.artifact])
  const record = pack['chapter/opening']
  record.source_hash = 'a'.repeat(64)
  record.review_digest = await reviewDigest(record)
  artifacts[item.artifact] = canonical(pack, false)
  manifest.artifacts[item.artifact] = await sha(artifacts[item.artifact])
  const manifestBytes = canonical(manifest)
  const staleRelease = await sha(manifestBytes)
  const stalePrefix = 'tr/v1/r/' + staleRelease + '/'
  fixture.map.set(stalePrefix + 'manifest', manifestBytes)
  for (const [key, value] of Object.entries(artifacts)) fixture.map.set(stalePrefix + key, value)
  fixture.map.set('tr/v1/current', JSON.stringify({ release: staleRelease }))
  const chapterPath = '/anime/fixture-world/chapter/opening'
  for (const locale of localeIds) {
    const html = await (await sendActive('/' + locale + chapterPath)).text()
    assertAlternates(html, chapterPath, locale, ['en', 'zh', 'ko'])
    assert.equal(html.includes('content="noindex,follow"'), locale === 'ja')
    assert.equal(html.includes('class="reader-source-notice"'), locale === 'ja')
  }
  fixture.map.set('tr/v1/current', oldPointer)
  catalog.items[1].intro = '更新過的來源，不變更版本。'
  api['chapter/opening'] = { ...model.chapterDetail, blocks: [{ ...model.chapterDetail.blocks[0], text: '改寫的段落。' }] }
  for (const path of ['/', '/anime/fixture-world/chapter/opening']) {
    for (const locale of localeIds) {
      const html = await (await sendActive('/' + locale + path)).text()
      assert.doesNotMatch(html, /hreflang=|og:locale:alternate/)
      if (locale !== 'zh') {
        assert.match(html, /noindex,follow/)
        assert.equal([...html.matchAll(/class="reader-source-notice"/g)].length, 1)
      }
    }
  }
  for (const locale of targets) {
    const stale = locations(await (await sendActive('/' + locale + '/sitemap.xml')).text())
    assert.ok(stale.includes(siteOrigin + '/' + locale + '/anime/fixture-world'))
    assert.ok(!stale.includes(siteOrigin + '/' + locale + '/anime/fixture-world/chapter/opening'))
    assert.ok(!stale.includes(siteOrigin + '/' + locale + '/works'))
  }
  const mixed = await (await sendActive(knowledge + 'discovery' + selectors)).json()
  assert.equal(mixed.translation_status, 'partial')
  assert.equal(mixed.items[0].translation_status, 'complete')
  assert.equal(mixed.items[1].translation_status, 'untranslated')
  const key = 'tr/v1/r/' + fixture.report.release + '/en/work/fixture-world'
  fixture.map.set(key, '{}')
  const corrupt = await sendActive(url + selectors)
  assert.equal(corrupt.headers.get('Cache-Control'), 'no-store')
  assert.equal((await corrupt.json()).work.title, model.work.title)
  fixture.map.delete(key)
  assert.equal((await (await sendActive(url + selectors)).json()).translation_status, 'untranslated')
  for (const status of [404, 429, 503]) {
    sourceError = status
    const response = await sendActive(url + selectors)
    assert.equal(response.status, status)
    assert.equal(response.headers.get('Retry-After'), '8')
  }
  sourceError = undefined
  malformed = true
  const invalid = await sendActive(url + selectors)
  assert.equal(invalid.status, 502)
  assert.equal(invalid.headers.get('Cache-Control'), 'no-store')
})

test('root sitemap uses overview-first validation and fails closed at a strict external origin budget', async t => {
  const { pilotSources, translationFixture } = await import('./translation-fixtures.mjs')
  const model = pilotSources(targets)
  const fixture = await translationFixture(model)
  t.after(fixture.close)
  const candidates = new Map()
  const paths = ['/', '/works', '/characters', '/stories']
  for (const [work, records] of Object.entries(model.works)) {
    // Match origin XML ordering where the detail entries can precede the overview.
    for (const [page, body] of Object.entries(records).reverse().filter(([page]) => page !== 'world')) {
      const [kind, slug] = page.split('/')
      candidates.set(knowledge + 'worlds/' + work + '/' + kind + 's/' + slug, body)
      paths.push(body[kind].href)
    }
    const body = records.world
    candidates.set(knowledge + 'worlds/' + work, body)
    paths.push(body.work.href)
  }
  const lastDetail = [...candidates.keys()].filter(path => path.split('/').length > 6).at(-1)
  const alias = '/story/night-courier'
  const missingWork = '/work/without-reviewed-records'
  let ceiling, valid, reads, kvReads, allowedTargets, inDiscovery
  t.mock.method(globalThis, 'fetch', async input => {
    const { pathname } = new URL(input)
    reads.push(pathname)
    if (reads.length > ceiling) throw new Error('Mock external fetch ceiling exceeded')
    if (pathname === '/sitemap.xml') return new Response('<urlset xmlns="' + namespace + '">' +
      [...paths, alias, missingWork].map(path => '<url><loc>' + contentOrigin + path + '</loc>' +
        (path === alias ? '<lastmod>2026-12-09</lastmod>' : '') + '</url>').join('') + '</urlset>',
    { headers: { 'Content-Type': 'application/xml' } })
    if (pathname === knowledge + 'discovery') return Response.json({ items: (inDiscovery ? model.listings.discovery.items :
      model.listings.discovery.items.slice(0, -1)).map(item => valid === 'all' ? item : { ...item, revision: item.revision + 1 }) })
    const body = candidates.get(pathname)
    assert.ok(body, pathname)
    return Response.json(valid === 'all' || valid === pathname ? body : { ...body, work: { ...body.work, revision: body.work.revision + 1 } })
  })
  const warn = t.mock.method(console, 'warn', () => {})
  const request = (path, limit, eligible, present = targets, discovery = true) => {
    ceiling = limit
    valid = eligible
    allowedTargets = present
    inDiscovery = discovery
    reads = []
    kvReads = []
    return send(path, undefined, {
      FOLIO_LOCALE_ROUTING: 'true', FOLIO_TRANSLATION_OVERLAY: 'true',
      TRANSLATIONS_KV: { get(key) {
        kvReads.push(key)
        const target = key.split('/')[4]
        return targets.includes(target) && !allowedTargets.includes(target) ? null : fixture.binding.get(key)
      } },
      ...(limit === 50 ? {} : { FOLIO_SITEMAP_SUBREQUEST_BUDGET: String(limit) }),
    })
  }
  const healthy = await request('/sitemap.xml', 50, 'all')
  assert.equal(healthy.status, 200)
  assert.deepEqual(reads, ['/sitemap.xml', knowledge + 'discovery', ...Object.keys(model.works).map(slug => knowledge + 'worlds/' + slug)])
  assert.equal(kvReads.length, 14)
  assert.deepEqual(kvReads.toSorted(), [...fixture.map.keys()].sort())
  const healthyXml = await healthy.text()
  assert.match(healthyXml, /<sitemapindex/)
  const children = ['/zh/sitemap.xml', ...targets.flatMap(locale => [
    '/' + locale + '/sitemap.xml', ...Object.keys(model.works).map(slug => '/' + locale + '/sitemaps/' + slug + '.xml'),
  ])]
  assert.equal(children.length, 13)
  assert.deepEqual(locations(healthyXml), children.map(path => siteOrigin + path))
  for (const path of children) {
    const response = await request(path, 50, 'all')
    assert.equal(response.status, 200)
    const xml = await response.text()
    assert.match(xml, /<urlset/)
    const locs = locations(xml)
    assert.equal(new Set(locs).size, locs.length)
    assert.equal(new Set(reads).size, reads.length)
    assert.ok(reads.length <= 50)
    assert.ok(kvReads.length <= 14)
    if (path.includes('/tidepost.xml') || path === '/zh/sitemap.xml') {
      assert.match(xml, /\/anime\/tidepost\/chapter\/night-courier<\/loc><lastmod>2026-12-09<\/lastmod>/)
    }
    assert.equal(xml.includes(missingWork.replace('/work/', '/anime/')), path === '/zh/sitemap.xml')
  }
  for (const locale of targets) {
    const empty = await request('/' + locale + '/sitemap.xml', 50, 'all', targets, false)
    assert.deepEqual(locations(await empty.text()), [])
  }
  const absent = await request('/sitemap.xml', 100, 'all', [])
  assert.deepEqual(locations(await absent.text()), [siteOrigin + '/zh/sitemap.xml'])
  assert.deepEqual(reads, ['/sitemap.xml', knowledge + 'discovery'])

  const allStale = await request('/sitemap.xml', 100)
  assert.equal(allStale.status, 200)
  assert.equal(reads.length, 63)
  assert.equal(new Set(reads).size, 63)
  assert.deepEqual(locations(await allStale.text()), [siteOrigin + '/zh/sitemap.xml'])
  const lastValid = await request('/sitemap.xml', 100, lastDetail, ['ja'])
  assert.equal(lastValid.status, 200)
  assert.equal(reads.at(-1), lastDetail)
  assert.equal(reads.length, 63)
  assert.deepEqual(locations(await lastValid.text()), [siteOrigin + '/zh/sitemap.xml', siteOrigin + '/ja/sitemaps/tidepost.xml'])
  const limited = await request('/sitemap.xml', 50)
  assert.equal(limited.status, 503)
  assert.equal(limited.headers.get('Cache-Control'), 'no-store')
  assert.equal(limited.headers.get('Retry-After'), '60')
  assert.equal(reads.length, 50)
  assert.deepEqual(warn.mock.calls.at(-1).arguments, ['localized-sitemap', {
    reason: 'external-subrequest-budget', budget: 50, externalFetches: 50, locale: 'root', shard: undefined,
  }])
})

test('Tidepost ETags are stable across reversed editorial shard latency and HEAD preserves JSON error headers', async t => {
  const { pilotSources, translationFixture } = await import('./translation-fixtures.mjs')
  const { canonical, digest: sha } = await import('../src/features/translations/core.ts')
  const { editorialDependencies } = await import('../src/features/translations/editorial.ts')
  const model = pilotSources()
  const page = 'chapter/night-courier'
  const chapter = model.works.tidepost[page]
  chapter.chapter.title = 'Original English Title'
  chapter.blocks[0].anchors = ['reading-opening']
  chapter.attribution = [{ uri: 'https://catalog.example/source', locator: '第一節の原典' },
    { uri: 'https://catalog.example/other-source', locator: '原典' }]
  const realReview = JSON.parse(await readFile(new URL('../../../../../content/translations/v1/en/apothecary-diaries-s3-2026/chapter/asa-to-minkan-shinko.review.json', import.meta.url), 'utf8'))
  const research = Object.fromEntries(['quote', 'locator'].map(field => [field,
    realReview.originals.find(({ path }) => path === '/research/paragraphs/0/cites/0/' + field).source]))
  chapter.research = { run_id: 'fixture', paragraphs: [{ episode: 56, kind: 'motive', text: '这里描述了药屋的故事。',
    cites: [{ id: 'original', url: 'https://catalog.example/source', ...research }] }] }
  const fixture = await translationFixture({ ...model, locales: targets, originals(locale, id, field) {
    if (id.page === page && field.path.startsWith('/research/paragraphs/0/cites/0/')) return 'ja'
    if (id.page === page && field.path === '/chapter/title') return 'en'
    if (id.page === page && field.path === '/attribution/0/locator') return 'ja'
    if (id.page === page && field.path === '/attribution/1/locator') return locale === 'ko' ? 'zh-cn' : 'ja'
  } })
  t.after(fixture.close)
  const originalPrefix = 'tr/v1/r/' + fixture.report.release + '/'
  const manifest = JSON.parse(fixture.map.get(originalPrefix + 'manifest'))
  const pack = JSON.parse(fixture.map.get(originalPrefix + 'en/work/tidepost'))
  const dependencies = editorialDependencies('tidepost', page)
  const stores = new Map(Object.keys(manifest.artifacts).map(artifact => [artifact, fixture.map.get(originalPrefix + artifact)]))
  for (const dep of dependencies) {
    const key = 'en/work/tidepost/' + dep
    const raw = canonical({ [dep]: pack[dep] }, false)
    manifest.inventory['en/tidepost/' + dep].artifact = key
    stores.set(key, raw)
    manifest.artifacts[key] = await sha(raw)
  }
  const manifestBytes = canonical(manifest)
  const release = await sha(manifestBytes)
  const prefix = 'tr/v1/r/' + release + '/'
  let order = [...dependencies]
  let completed = []
  const binding = { async get(key) {
    if (key === 'tr/v1/current') return JSON.stringify({ release })
    if (key === prefix + 'manifest') return manifestBytes
    const name = key.slice(prefix.length)
    const dep = dependencies.find(page => name === 'en/work/tidepost/' + page)
    if (dep) {
      await new Promise(resolve => setTimeout(resolve, 20 * order.indexOf(dep)))
      completed.push(dep)
    }
    return stores.get(name) ?? null
  } }
  let rateLimited = false
  t.mock.method(globalThis, 'fetch', async () => rateLimited
    ? Response.json({ message: 'Too many requests' }, { status: 429, headers: { 'Retry-After': '8', Vary: 'Accept' } })
    : Response.json(chapter))
  const options = { assets: assetTags, FOLIO_LOCALE_ROUTING: 'true', FOLIO_TRANSLATION_OVERLAY: 'true', TRANSLATIONS_KV: binding }
  const path = knowledge + 'worlds/tidepost/chapters/night-courier?locale=en'
  const get = await send(path, undefined, options)
  assert.equal(get.status, 200)
  assert.equal(get.headers.get('Content-Language'), 'en, ja')
  const etag = get.headers.get('ETag')
  const result = await get.json()
  assert.deepEqual(result.chapter._i18n.fields['/title'], { lang: 'en', state: 'original' })
  assert.deepEqual(Object.keys(result._folio_editorial), dependencies)
  assert.deepEqual(completed, dependencies)
  order.reverse()
  completed = []
  const cached = await send(path, { method: 'HEAD', headers: { 'If-None-Match': etag } }, options)
  assert.deepEqual(completed, order)
  assert.equal(cached.status, 304)
  assert.equal(cached.headers.get('ETag'), etag)
  assert.equal(cached.body, null)

  const source = await send(path.replace('locale=en', 'locale=zh&folio_meta=1'), undefined, options)
  assert.equal(source.status, 200)
  assert.equal(source.headers.get('Content-Language'), 'zh-CN, en, ja')
  const chinese = await source.json()
  assert.equal(chinese.chapter.title, chapter.chapter.title)
  assert.deepEqual(chinese.chapter._i18n.fields['/title'], { lang: 'en', state: 'original' })
  assert.deepEqual(chinese.attribution.map(({ locator }) => locator), chapter.attribution.map(({ locator }) => locator))
  assert.deepEqual(chinese._i18n.fields['/attribution/0/locator'], { lang: 'ja', state: 'original' })
  assert.deepEqual(chinese._i18n.fields['/attribution/1/locator'], { lang: 'zh-CN', state: 'original' })
  const htmlPath = '/anime/tidepost/chapter/night-courier'
  for (const locale of localeIds) {
    const response = await send('/' + locale + htmlPath, undefined, options)
    assert.equal(response.headers.get('Content-Language'), readerLocales[locale].tag)
    const html = await response.text()
    const body = '<html lang="' + readerLocales[locale].tag + '">' + html.slice(html.indexOf('<body'))
    assert.deepEqual(textLanguages(body, 'Original English Title'), ['en'])
    assert.deepEqual(textLanguages(body, '第一節の原典'), ['ja'])
    assert.equal(body.includes('<span lang="en" data-source-text="">Original English Title</span>'), locale !== 'en')
    assert.equal(body.includes('<span lang="ja" data-source-text="">第一節の原典</span>'), locale !== 'ja')
  }
  for (const locale of ['ja', 'ko']) {
    const response = await send(path.replace('locale=en', 'locale=' + locale), undefined, options)
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('Content-Language'), locale === 'ja' ? 'ja, en' : 'ko, en, ja, zh-CN')
    const data = await response.json()
    for (const field of ['quote', 'locator']) {
      const pointer = '/research/paragraphs/0/cites/0/' + field
      assert.equal(data.research.paragraphs[0].cites[0][field], research[field])
      assert.deepEqual(data._i18n.fields[pointer], { lang: 'ja', state: 'original' })
    }
  }
  const brokenArtifact = manifest.inventory['en/tidepost/' + dependencies[0]].artifact
  stores.set(brokenArtifact, '{}')
  const mixed = await (await send('/en/anime/tidepost/chapter/night-courier', undefined, options)).text()
  assert.match(mixed, /noindex,follow/)
  assert.doesNotMatch(mixed, /hreflang=/)
  assert.match(mixed, /"headline":"Original English Title".*?"inLanguage":"en"/)

  rateLimited = true
  const error = await send(path, undefined, options)
  const head = await send(path, { method: 'HEAD' }, options)
  assert.equal(error.status, 429)
  assert.equal(head.status, error.status)
  assert.deepEqual([...head.headers], [...error.headers])
  assert.equal(head.headers.get('Content-Type'), 'application/json')
  assert.equal(head.body, null)
  assert.deepEqual(await error.json(), { message: 'Too many requests' })
})

test('empty canonical directory shares ineligibility between HTML and sitemap', async t => {
  const { syntheticSources, translationFixture } = await import('./translation-fixtures.mjs')
  const model = syntheticSources()
  model.listings.discovery.items[0].characters = []
  const fixture = await translationFixture(model)
  t.after(fixture.close)
  t.mock.method(globalThis, 'fetch', async input => new URL(input).pathname === '/sitemap.xml'
    ? new Response('<urlset xmlns="' + namespace + '"><url><loc>' + contentOrigin + '/characters</loc></url><url><loc>' +
      contentOrigin + '/stories</loc></url></urlset>', { headers: { 'Content-Type': 'application/xml' } })
    : Response.json(model.listings.discovery))
  const options = { assets: assetTags, FOLIO_LOCALE_ROUTING: 'true', FOLIO_TRANSLATION_OVERLAY: 'true', TRANSLATIONS_KV: fixture.binding }
  for (const locale of targets) {
    assert.match(await (await send('/' + locale + '/characters', undefined, options)).text(), /noindex,follow/)
    assert.match(await (await send('/' + locale + '/stories', undefined, options)).text(), /index,follow/)
    const entries = locations(await (await send('/' + locale + '/sitemap.xml', undefined, options)).text())
    assert.deepEqual(entries, [siteOrigin + '/' + locale + '/stories'])
  }
})

const paypalPath = '/api/billing/paypal/webhook'
const paypalBody = new TextEncoder().encode(' {\r\n  "id": "fixture-event", "name": "日本語 <&> 🦊"\n}\n')
const paypalHeaders = {
  'Content-Type': 'application/json; charset=utf-8',
  'PAYPAL-AUTH-ALGO': 'fixture-algorithm',
  'PAYPAL-CERT-URL': 'https://cert.example.test/certificate',
  'PAYPAL-TRANSMISSION-ID': 'fixture-transmission',
  'PAYPAL-TRANSMISSION-SIG': 'fixture-signature',
  'PAYPAL-TRANSMISSION-TIME': '2026-12-01T00:00:00Z',
}
const paypalRelay = { GLOBAL_RELAY_SECRET: 'fixture-worker-relay', KNOWLEDGE_API_URL: 'https://relay.example.test' }

test('full-site forwards PayPal signature headers and bytes only on the dedicated webhook path', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', (url, init) => {
    assert.equal(url.href, 'https://relay.example.test/reader-auth/paypal/webhook')
    assert.equal(init.method, 'POST')
    assert.equal(init.redirect, 'manual')
    assert.deepEqual(init.body, paypalBody)
    assert.deepEqual(Object.fromEntries(init.headers), Object.fromEntries(new Headers({
      ...paypalHeaders, 'X-Global-Relay-Secret': paypalRelay.GLOBAL_RELAY_SECRET,
    })))
    return new Response(null, { status: 204, headers: { 'Set-Cookie': 'ignored=value', Location: '/ignored' } })
  })
  const response = await send(paypalPath, {
    method: 'POST', body: paypalBody,
    headers: { ...paypalHeaders, Cookie: 'folio_reader=' + token, Authorization: 'fake',
      'X-Global-Relay-Secret': 'fake', 'X-Reader-Site-Context': 'fake', 'X-Reader-ID': 'fake',
      Origin: 'https://other.example.test' },
  }, paypalRelay)
  privateResponse(response, 204)
  assert.equal(await response.text(), '')
  assert.equal(response.headers.get('Location'), null)
  assert.deepEqual(response.headers.getSetCookie(), [])
  assert.equal(fetch.mock.callCount(), 1)

  fetch.mock.mockImplementation(async () => new Response(null, { status: 307, headers: { Location: '/fixture' } }))
  const init = { method: 'POST', body: paypalBody, headers: paypalHeaders }
  const redirect = await send(paypalPath, init, paypalRelay)
  privateResponse(redirect, 502)
  assert.equal(redirect.headers.get('Location'), null)
  fetch.mock.mockImplementation(async () => { throw new DOMException('Timed out', 'TimeoutError') })
  privateResponse(await send(paypalPath, init, paypalRelay), 503)
})

test('full-site rejects invalid or alternate PayPal webhook requests', async t => {
  const fetch = rejectFetch(t)
  const init = { method: 'POST', headers: paypalHeaders, body: paypalBody }
  const missing = { ...paypalHeaders }
  delete missing['PAYPAL-CERT-URL']
  for (const [path, request, options, status] of [
    [paypalPath, init, { ...paypalRelay, origin: 'https://other.example.test' }, 421],
    [paypalPath, init, { ...paypalRelay, FOLIO_WORKER_FULL_SITE: 'false' }, 404],
    [paypalPath, init, {}, 503],
    [paypalPath, { method: 'GET' }, paypalRelay, 405],
    [paypalPath + '?', init, paypalRelay, 400],
    [paypalPath + '?fixture=1', init, paypalRelay, 400],
    [paypalPath + '/', init, paypalRelay, 404],
    ['/api/billing/paypal/%77ebhook', init, paypalRelay, 404],
    [auth + 'paypal/webhook', init, paypalRelay, 404],
    [auth + 'paypal/orders', init, paypalRelay, 403],
    [paypalPath, { ...init, headers: missing }, paypalRelay, 400],
    [paypalPath, { ...init, headers: { ...paypalHeaders, 'paypal-transmission-sig': 'duplicate' } }, paypalRelay, 400],
    [paypalPath, { ...init, headers: { ...paypalHeaders, 'Content-Length': '262145' } }, paypalRelay, 413],
    [paypalPath, { ...init, headers: { ...paypalHeaders, 'Content-Type': 'text/plain' } }, paypalRelay, 415],
    [paypalPath, { ...init, headers: { ...paypalHeaders, 'Content-Encoding': 'gzip' } }, paypalRelay, 415],
    [paypalPath, { ...init, body: 'null' }, paypalRelay, 400],
    [paypalPath, { ...init, body: new Uint8Array([0x7b, 0xc0, 0x7d]) }, paypalRelay, 400],
  ]) assert.equal((await send(path, request, options)).status, status, path)

  let cancelled = false
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(262_144))
      controller.enqueue(new Uint8Array(1))
    },
    cancel() { cancelled = true },
  })
  privateResponse(await send(paypalPath, { ...init, body, duplex: 'half' }, paypalRelay), 413)
  assert.equal(cancelled, true)
  assert.equal(fetch.mock.callCount(), 0)
})

test('full-site projects PayPal offers and relays order requests through the browser trust boundary', async t => {
  const offer = { plan: 'plus', currency: 'USD', amountMinor: 499, credits: 125, termHours: 720, environment: 'sandbox' }
  const pro = { ...offer, plan: 'pro', amountMinor: 1999, credits: 625 }
  let paypalOffers = [{ ...offer, ignored: 'fixture' }, pro]
  const fetch = t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url.origin, 'https://relay.example.test')
    assert.equal(init.headers.get('X-Global-Relay-Secret'), paypalRelay.GLOBAL_RELAY_SECRET)
    if (url.pathname === auth + 'membership') return Response.json({
      plan: 'plus', periodStart: '2026-12-01T00:00:00Z', periodEnd: '2026-12-31T00:00:00Z',
      credits: 125, usedMicro: 0, creditUsage: [], wallets: [], paymentAvailable: false, offers: [],
      paypalAvailable: true, paypalOffers,
    }, { headers: { 'X-Global-Reader-Version': '1' } })
    assert.match(url.pathname, /^\/reader-auth\/paypal\/orders(?:\/ORDER1\/capture)?$/)
    assert.equal(init.headers.get('Origin'), 'https://relay.example.test')
    assert.equal(init.headers.get('X-Reader-ID'), uuid)
    assert.equal(init.headers.get('Authorization'), null)
    assert.equal(init.headers.get('Cookie'), 'folio_reader=' + token)
    assert.equal(init.body, '{}')
    return Response.json({})
  })
  const read = () => send(auth + 'membership', undefined, paypalRelay).then(response => response.json())
  assert.deepEqual((await read()).paypalOffers, [offer, pro])
  paypalOffers = [offer, { ...pro, environment: 'live' }]
  const summary = await read()
  assert.equal(summary.plan, 'plus')
  assert.deepEqual(summary.paypalOffers, [])
  assert.equal(summary.paypalAvailable, false)
  const headers = { Cookie: 'unrelated=ignored; folio_reader=' + token, Authorization: 'ignored', 'X-Reader-ID': uuid }
  for (const path of ['paypal/orders', 'paypal/orders/ORDER1/capture']) {
    privateResponse(await send(auth + path, post('{}', { ...headers, Origin: 'https://other.example.test' }), paypalRelay), 403)
    privateResponse(await send(auth + path, post(JSON.stringify({ value: 'x'.repeat(8192) }), headers), paypalRelay), 413)
    privateResponse(await send(auth + path, post('{}', headers), paypalRelay), 200)
  }
  assert.equal(fetch.mock.callCount(), 4)
})

test('full-site weekly episode links keep chapter material out of the shell', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url.href, businessOrigin + '/reader-auth/roleplay/serial/chapter-four/status')
    return Response.json({ title: 'Serial', episode: 4, status: 'aired', opening: 'unsafe actor opening' })
  })
  const response = await send('/en/anime/serial/chapter/chapter-four?roleplay=1', undefined, {
    assets: assetTags, FOLIO_LOCALE_ROUTING: 'true',
  })
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('X-Robots-Tag'), 'noindex')
  const markup = await response.text()
  assert.match(markup, /\/assets\/index-fixture\.js/)
  assert.match(markup, /id="episode-roleplay"><p>Episode 4 · Aired/)
  assert.match(markup, /Serial/)
  assert.doesNotMatch(markup, /unsafe actor opening/)
  assert.equal(fetch.mock.callCount(), 1)
})

test('localized roleplay gate matches the exact reviewed work title without requesting chapter content', async t => {
  const { syntheticSources, translationFixture } = await import('./translation-fixtures.mjs')
  const model = syntheticSources()
  const fixture = await translationFixture(model)
  t.after(fixture.close)
  const config = { assets: assetTags, FOLIO_LOCALE_ROUTING: 'true', FOLIO_TRANSLATION_OVERLAY: 'true', TRANSLATIONS_KV: fixture.binding }
  let title = model.work.title
  const fetch = t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url.href, businessOrigin + '/reader-auth/roleplay/fixture-world/opening/status')
    return Response.json({ title, episode: 1, status: 'aired', opening: 'spoiler' })
  })
  const path = '/en/anime/fixture-world/chapter/opening?roleplay=1'
  const html = await (await send(path, undefined, config)).text()
  assert.match(html, /data-title="Reviewed fixture-world home \/title"/)
  assert.doesNotMatch(html, /spoiler|測試作品/)
  title = 'Changed title'
  const stale = await (await send(path, undefined, config)).text()
  assert.doesNotMatch(stale, /data-title=|spoiler/)
  assert.match(stale, /Changed title/)
  assert.equal(fetch.mock.callCount(), 2)
})
