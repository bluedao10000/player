import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

test('the production no-script work page includes the published opening and canonical reading links', async t => {
  const vite = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), configFile: false,
    server: { middlewareMode: true, ws: false, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true } })
  t.after(() => vite.close())
  const { landing } = await vite.ssrLoadModule('/src/features/seo/landing.server.ts')
  const world = {
    work: { slug: 'tidepost', title: '潮汐邮局', intro: '邮局的故事', href: '/work/tidepost', origin: 'original' },
    world_setting: '港口与渡船', characters: [], scenes: [], reader_intro: null, completed_scope: null,
    storylines: [{ slug: 'route', title: '夜间邮路', chapters: [{ slug: 'night-courier', label: '手记',
      href: '/story/night-courier', title: '夜班邮差', intro: '门口的信写着 <收件人>。' }] }],
  }
  const upstream = t.mock.method(globalThis, 'fetch', async () => Response.json(world))
  const url = new URL('https://example.org/work/tidepost')
  const res = await landing(url)
  assert.equal(res.status, 200)
  const html = await res.text()
  assert.match(html, /门口的信写着 &lt;收件人&gt;。/)
  assert.match(html, /href="\/story\/night-courier"/)
  assert.match(html, /id="world-setting"/)
  assert.match(html, /rel="canonical"/)
  assert.doesNotMatch(html, /<textarea|<收件人>/)
  assert.equal(upstream.mock.callCount(), 1)
  upstream.mock.mockImplementation(async () => new Response(null, { status: 404 }))
  const missing = await landing(url)
  assert.equal(missing.status, 404)
  assert.equal(await missing.text(), '没找到这一页。')
  upstream.mock.mockImplementation(async () => new Response(null, { status: 503 }))
  const unavailable = await landing(url)
  assert.equal(unavailable.status, 503)
  assert.equal(await unavailable.text(), '这页暂时打不开，稍后再试。')
})

test('the overview keeps the opening, gallery spoilers, scene scope and archive fallbacks distinct', async t => {
  const { createElement } = await import('react')
  const { renderToStaticMarkup } = await import('react-dom/server')
  const vite = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), configFile: false,
    server: { middlewareMode: true, ws: false, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true } })
  t.after(() => vite.close())
  const { WorkPage } = await vite.ssrLoadModule('/src/features/worlds/pages.tsx')
  const { workSelection } = await vite.ssrLoadModule('/src/features/worlds/work-overview.tsx')
  const work = { href: '/work/example-tv', slug: 'example-tv', title: '街角', edition_label: '1998 · TV 动画', intro: '一起走向街角。', revision: 3 }
  const chapter = { href: work.href + '/chapter/opening', slug: 'opening', label: '第 1 集', title: '街角来客', intro: '一家店的门开了。' }
  const later = { href: work.href + '/chapter/later', slug: 'later', label: '第 2 集', title: '重逢', image: '/art/bebop/chinatown.webp', image_caption: '以后才出现的秘密' }
  const scene = { href: work.href + '/scene/arrival', slug: 'arrival', chapter_slug: 'opening', title: '两人进店', place: '街角' }
  const person = { href: work.href + '/character/guest', slug: 'guest', name: '来客', role: '访客' }
  const initialScene = { work, chapter, scene: { ...scene, text: '客人朝柜台走来。' }, scene_cast: [person], return_to: { href: chapter.href + '#passage-arrival' } }
  const model = { work, characters: [person], scenes: [scene], storylines: [{ chapters: [chapter,later] }], world_setting: '街角居民的生活。' }
  const render = props => renderToStaticMarkup(createElement(WorkPage, props))
  const html = render({ ...model, initialScene })
  assert.match(html, /<h1>街角<\/h1>/)
  assert.match(html, /开始阅读/)
  assert.match(html, /href="\/work\/example-tv\/chapter\/opening#passage-arrival"/)
  assert.match(html, /explore=1&amp;chapter=opening&amp;scene=arrival/)
  assert.match(html, /本幕角色/)
  assert.match(html, /可聊范围/)
  assert.match(html, /可聊 2 篇/)
  assert.match(html, /聊这一幕/)
  assert.match(html, /我的对话/)
  assert.match(html, /作品档案/)
  assert.match(html, /顺着聊/)
  const gallery = html.slice(html.indexOf('id="gallery"'))
  assert.match(gallery, /<details[^>]*name="work-gallery-chapter"/)
  assert.match(gallery, /<a href="\/work\/example-tv\/chapter\/later"><span>/)
  assert.doesNotMatch(gallery.split('</section>')[0], /<img /)
  assert.doesNotMatch(html, /以后才出现的秘密|<textarea/)
  assert.equal(workSelection(model, new URLSearchParams('chapter=later&scene=arrival')).scene, undefined)
  const wrongVersion = render({ ...model, initialScene: { ...initialScene, work: { ...work, revision: 2 } } })
  assert.doesNotMatch(wrongVersion, /客人朝柜台走来。|<h2>本幕角色<\/h2>/)
  const empty = render({ ...model, storylines: [], scenes: [], characters: [], world_setting: null })
  assert.match(empty, /聊这部/)
  assert.doesNotMatch(empty, /开始阅读|id="chapters"|id="gallery"|id="characters"|id="world-setting"/)
  const film = render({ ...model, work: { ...work, format: 'film' }, storylines: [{ chapters: [{...chapter, label:'开场'}] }] })
  assert.match(film, /全片可聊/)
  assert.match(film, /全片导读/)
  assert.doesNotMatch(film, /第 1 集/)
})
