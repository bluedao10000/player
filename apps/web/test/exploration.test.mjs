import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'

test('exploration renders one composer dock on the work and scene routes in SSR', async (t) => {
  const vite = await createServer({
    root: fileURLToPath(new URL('..', import.meta.url)),
    configFile: false,
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  })
  t.after(() => vite.close())
  const { WorkPage, ScenePage } = await vite.ssrLoadModule('/src/features/worlds/pages.tsx')
  const work = { slug: 'example-tv', title: '作品名称', edition_label: '电视动画版', href: '/work/example-tv' }
  const chapter = { slug: 'first-episode', title: '第一集', href: work.href + '/chapter/first-episode' }
  const scene = { slug: 'scene-one', title: '第一幕', chapter_slug: chapter.slug, place: '广场', text: '场景正文', href: work.href + '/scene/scene-one' }
  const overview = { work, characters: [], storylines: [{ chapters: [chapter] }], scenes: [scene] }
  const story = renderToStaticMarkup(createElement(WorkPage, { ...overview, search: '?explore=1' }))
  assert.equal((story.match(/<textarea/g) ?? []).length, 1)
  assert.ok(story.indexOf('<textarea') < story.indexOf('aria-label="快捷提问"'))
  assert.match(story, /<span>这集一上来发生了什么？<\/span>/)
  assert.match(story, /placeholder="想聊哪段剧情，或者哪个角色？"/)
  assert.match(story, /新对话/)
  assert.match(story, /电视动画版/)
  assert.doesNotMatch(story, /class="exploration-dock"|class="world-cover/)
  const detail = renderToStaticMarkup(createElement(ScenePage, { work, chapter, scene, scene_cast: [],
    return_to: { href: work.href + '/chapter/first-episode#scene-one' }, attribution: [] }))
  assert.equal((detail.match(/class="exploration-dock"/g) ?? []).length, 1)
  assert.match(detail, /聊聊《作品名称》/)

})

test('exploration proxy is authenticated and only forwards known work actions', async (t) => {
  const vite = await createServer({
    root: fileURLToPath(new URL('..', import.meta.url)),
    configFile: false,
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  })
  t.after(() => vite.close())
  const { authRequest } = await vite.ssrLoadModule('/src/features/reader/proxy.server.ts')
  const { iosAccountRequest } = await vite.ssrLoadModule('/src/features/reader/ios-account.server.ts')
  const { explorationContentHref } = await vite.ssrLoadModule('/@fs/' +
    fileURLToPath(new URL('../../../packages/shared/exploration.ts', import.meta.url)))
  const path = 'exploration/example-tv'
  const url = 'https://reader.example/reader-auth/' + path
  const token = 'a'.repeat(64)
  const webCookie = { cookie: 'folio_reader=' + token }
  assert.equal((await authRequest(new Request(url), path)).status, 401)
  assert.equal((await authRequest(new Request(url), path + '/interrupt')).status, 404)
  assert.equal((await authRequest(new Request(url, { method: 'POST', headers: webCookie }), path)).status, 403)
  assert.equal((await iosAccountRequest(new Request(url), path + '/../state')).status, 404)
  const upstream = t.mock.method(globalThis, 'fetch', async () => Response.json({ turns: [] }))
  const session = 'aa093941-1556-4806-a108-ddafb7cad558'
  const scoped = url + '?session=' + session + '&other=discarded'
  const native = new Request(scoped, { method: 'POST', body: '{}', headers: {
    'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json', 'X-Reader-ID': 'reader-a',
  } })
  await authRequest(new Request(scoped, { headers: webCookie }), path)
  await iosAccountRequest(native, path + '/position')
  assert.equal(upstream.mock.callCount(), 2)
  assert.equal(upstream.mock.calls[0].arguments[0].pathname, '/api/v1/reader/' + path)
  assert.equal(upstream.mock.calls[0].arguments[0].search, '?session=' + session)
  assert.equal(upstream.mock.calls[0].arguments[1].headers.Authorization, 'Bearer ' + token)
  assert.equal(upstream.mock.calls[1].arguments[0].pathname, '/api/v1/reader/' + path + '/position')
  assert.equal(upstream.mock.calls[1].arguments[0].search, '?session=' + session)
  assert.equal(upstream.mock.calls[1].arguments[1].headers['X-Reader-ID'], 'reader-a')
  await authRequest(new Request(url + '?session=invalid', { headers: webCookie }), path + '/sessions')
  assert.equal(upstream.mock.calls[2].arguments[0].search, '')
  assert.equal(upstream.mock.calls[2].arguments[0].pathname, '/api/v1/reader/' + path + '/sessions')
  const scene = '/work/example-tv/scene/scene-one'
  assert.equal(explorationContentHref(scene), scene + '?explore=1')
  assert.equal(explorationContentHref('/work/example-tv/chapter/ch-1#reading-one'),
    '/work/example-tv/chapter/ch-1?explore=1#reading-one')
  assert.equal(explorationContentHref('/story/last-ferry#reading-one'),
    '/story/last-ferry?explore=1#reading-one')
  assert.equal(explorationContentHref('/character/mio'), '/character/mio?explore=1')
  assert.equal(explorationContentHref('//other.example'), undefined)
  assert.equal(explorationContentHref('javascript:alert(1)'), undefined)
})

test('a work URL pins the requested session to the same panel that receives the scene scope', async t => {
  const vite = await createServer({
    root: fileURLToPath(new URL('..', import.meta.url)), configFile: false,
    server: { middlewareMode: true, hmr: false, ws: false, watch: null }, optimizeDeps: { noDiscovery: true },
  })
  t.after(() => vite.close())
  const { WorkPage } = await vite.ssrLoadModule('/src/features/worlds/pages.tsx')
  const id = '60000000-0000-4000-a000-000000000001'
  const chapter = { slug: 'opening', title: '第一集' }
  const scene = { slug: 'arrival', chapter_slug: chapter.slug, title: '抵达' }
  const world = { work: { slug: 'example-tv' }, storylines: [{ chapters: [chapter] }], scenes: [scene] }
  const entry = '?explore=1&chapter=opening&scene=arrival'
  const start = WorkPage({ ...world, search: entry })
  assert.deepEqual(start.props.scene, scene)
  for (const search of [entry + '&session=' + id, '?explore=1&session=' + id, '?session=' + id]) {
    const resumed = WorkPage({ ...world, search })
    assert.equal(resumed.props.routeSession, id)
    assert.equal(resumed.props.scene, undefined)
    assert.equal(resumed.props.chapter, undefined)
  }
})
