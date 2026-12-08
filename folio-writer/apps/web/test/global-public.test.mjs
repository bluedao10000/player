import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

test('English public pages reuse published identities and render without a reader session', async t => {
  t.mock.property(process, 'env', { ...process.env, FOLIO_WORKER_FULL_SITE: 'false', FOLIO_LOCALE_ROUTING: 'true', GLOBAL_IMAGE_ORIGIN: 'https://images.global.example.test', GLOBAL_CONTENT_API_URL: 'https://content.global.example.test' })
  const vite = await createServer({
    root: fileURLToPath(new URL('..', import.meta.url)),
    configFile: false,
    server: { middlewareMode: true, ws: false, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  })
  t.after(() => vite.close())
  const { globalPublic } = await vite.ssrLoadModule('/src/features/global/public.server.ts')
  const workPath = '/work/cowboy-bebop'
  const enPath = '/en/anime/cowboy-bebop'
  const imagePath = '/i/' + '8'.repeat(64)
  const work = { href: workPath, title: 'Cowboy Bebop', intro: '原文 <script>', hero_asset_key: imagePath }
  const person = { name: 'Spike Spiegel', href: workPath + '/character/spike' }
  const chapter = { title: 'Asteroid Blues', href: workPath + '/chapter/asteroid-blues' }
  const scene = { title: 'The opening scene', href: workPath + '/scene/opening', text: '原シーン' }
  const catalog = new Map([
    ['discovery', { items: [{ ...work, characters: [person], chapters: [chapter] }, { title: 'Bad URL', href: 'https://example.test/elsewhere' }] }],
    ['sitemap-entries', { items: [...[work, work, person, chapter, scene], { href: '/story/other' }] }],
    ['worlds/cowboy-bebop', { work, characters: [person], chapters: [chapter], scenes: [scene] }],
    ['worlds/cowboy-bebop/characters/spike', { work, character: person, intro: '人物紹介', appearances: [chapter] }],
    ['worlds/cowboy-bebop/chapters/asteroid-blues', { work, chapter, blocks: [{ key: 'opening', text: '原文段落', anchors: ['passage-opening'] }], scenes: [scene] }],
    ['worlds/cowboy-bebop/scenes/opening', { work, chapter, scene, scene_cast: [person], return_to: { href: chapter.href + '#passage-opening' } }],
  ])
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.headers, undefined)
    assert.equal(url.origin, 'https://content.global.example.test')
    const item = catalog.get(url.pathname.replace('/api/v1/knowledge/', ''))
    return item ? Response.json(item) : new Response(null, { status: 404 })
  })
  const request = (path) => globalPublic(new Request('https://untrusted.test' + path))

  const redirect = await request('/en?q=cowboy')
  assert.equal(redirect.status, 308)
  assert.equal(redirect.headers.get('Location'), '/en/?q=cowboy')

  const home = await request('/en/')
  assert.equal(home.headers.get('Content-Language'), 'en')
  const homeHTML = await home.text()
  assert.match(homeHTML, /<html lang="en">/)
  assert.match(homeHTML, /Discover anime worlds/)
  assert.match(homeHTML, /class="folio-feature"/)
  assert.match(homeHTML, /Meet the characters/)
  assert.match(homeHTML, /Read an episode/)
  assert.ok(homeHTML.includes(enPath))
  assert.ok(homeHTML.includes('https://images.global.example.test' + imagePath))
  assert.doesNotMatch(homeHTML, /Bad URL|untrusted\.test/)

  const detail = await (await request(enPath)).text()
  assert.match(detail, /English translation is unavailable/)
  assert.match(detail, /原文 &lt;script&gt;/)
  assert.match(detail, /application\/ld\+json/)
  assert.match(detail, /hreflang="en"/)
  assert.doesNotMatch(detail, /hreflang="(ja|ko|zh)/)
  assert.ok(detail.includes(enPath + '/character/spike'))

  for (const [path, text] of [
    [enPath + '/character/spike', '人物紹介'],
    [enPath + '/chapter/asteroid-blues', '原文段落'],
    [enPath + '/scene/opening', '原シーン'],
  ]) {
    const response = await request(path)
    assert.equal(response.status, 200)
    assert.ok((await response.text()).includes(text))
  }

  const chapterHtml = await (await request(enPath + '/chapter/asteroid-blues')).text()
  assert.match(chapterHtml, /id="passage-opening"/)
  assert.match(chapterHtml, /id="reading-opening"/)
  assert.ok((await (await request(enPath + '/scene/opening')).text()).includes('/chapter/asteroid-blues#passage-opening'))

  const sitemap = await request('/en/sitemap.xml')
  assert.match(sitemap.headers.get('Content-Type'), /application\/xml/)
  const xml = await sitemap.text()
  assert.equal(xml.split(enPath + '</loc>').length - 1, 1)
  assert.ok(xml.includes(enPath + '/scene/opening'))
  assert.doesNotMatch(xml, /story\/other/)

  const missing = await request('/en/anime/unpublished')
  assert.equal(missing.status, 404)
  assert.match(await missing.text(), /noindex/)

  t.mock.method(console, 'error', () => {})
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 503 }))
  const unavailable = await request('/en/sitemap.xml')
  assert.equal(unavailable.status, 503)
  assert.equal(unavailable.headers.get('Retry-After'), '60')
})
