import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

test('the no-script work page keeps canonical reading links for an unmarked opening', async t => {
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
  assert.doesNotMatch(html, /门口的信写着/)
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
  const { workSelection } = await vite.ssrLoadModule('/src/features/worlds/work-selection.ts')
  const work = { href: '/work/example-tv', slug: 'example-tv', title: '街角', edition_label: '1998 · TV 动画', intro: '一起走向街角。', revision: 3 }
  const chapter = { href: work.href + '/chapter/opening', slug: 'opening', label: '第 1 集', title: '街角来客', intro: '一家店的门开了。' }
  const later = { href: work.href + '/chapter/later', slug: 'later', label: '第 2 集', title: '重逢', image: '/art/bebop/chinatown.webp', image_caption: '以后才出现的秘密' }
  const scene = { href: work.href + '/scene/arrival', slug: 'arrival', chapter_slug: 'opening', title: '两人进店', place: '街角' }
  const person = { href: work.href + '/character/guest', slug: 'guest', name: '来客', role: '访客' }
  const initialScene = { work, chapter, scene: { ...scene, text: '客人朝柜台走来。' }, scene_cast: [person], return_to: { href: chapter.href + '#passage-arrival' } }
  const model = { work, characters: [person], scenes: [scene], storylines: [{ chapters: [chapter,later] }], world_setting: '街角居民的生活。' }
  const render = props => renderToStaticMarkup(createElement(WorkPage, props))
  const search = "?chapter=opening&scene=arrival"
  const html = render({ ...model, initialScene, search })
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
  assert.match(html, /继续看/)
  const gallery = html.slice(html.indexOf('id="gallery"'))
  assert.match(gallery, /<details[^>]*name="work-gallery-chapter"/)
  assert.match(gallery, /<a href="\/work\/example-tv\/chapter\/later"><span>/)
  assert.doesNotMatch(gallery.split('</section>')[0], /<img /)
  assert.doesNotMatch(html, /以后才出现的秘密|<textarea/)
  assert.equal(workSelection(model, new URLSearchParams('chapter=later&scene=arrival')).scene, undefined)
  const wrongVersion = render({ ...model, search, initialScene: { ...initialScene, work: { ...work, revision: 2 } } })
  assert.doesNotMatch(wrongVersion, /客人朝柜台走来。|<h2>本幕角色<\/h2>/)
  const empty = render({ ...model, storylines: [], scenes: [], characters: [], world_setting: null })
  assert.match(empty, /聊这部/)
  assert.doesNotMatch(empty, /开始阅读|id="chapters"|id="gallery"|id="characters"|id="world-setting"/)
  const film = render({ ...model, work: { ...work, format: 'film' }, storylines: [{ chapters: [chapter] }] })
  assert.match(film, /全片可聊/)
  assert.match(film, /全片导读/)
  assert.doesNotMatch(film, /第 1 集/)
  assert.match(html, /第 1 集/)
  const fragment = render({ ...model, work: { ...work, format: 'film' }, storylines: [{ chapters: [{ ...chapter, label: '画室片段' }] }] })
  assert.match(fragment, /画室片段/)
})

test('first visit only features a verified opening, and scene prose requires a selection', async t => {
  const { createElement } = await import('react')
  const { renderToStaticMarkup } = await import('react-dom/server')
  const vite = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), configFile: false,
    server: { middlewareMode: true, ws: false, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true } })
  t.after(() => vite.close())
  const { WorkPage } = await vite.ssrLoadModule('/src/features/worlds/pages.tsx')
  const { landing } = await vite.ssrLoadModule('/src/features/seo/landing.server.ts')
  const path = '/work/look-back-film-2024'
  const chapter = { slug: 'full-film', href: path + '/chapter/full-film', intro: '不公开的章节细节', title: '蓦然回首 · 全片导读', label: '第 1 集', episode: 1 }
  const endingImage = '/i/' + 'c'.repeat(64)
  const end = { image: endingImage, slug: 'back-at-the-desk', href: path + '/scene/back-at-the-desk', title: '回到画桌', place: '工作室', chapter_slug: chapter.slug }
  const middle = { ...end, slug: 'middle', href: path + '/scene/middle', title: '中场', image: undefined }
  const opener = { ...end, slug: 'opening', href: path + '/scene/opening', title: '故事起点', image: undefined }
  const work = { slug: 'look-back-film-2024', title: '蓦然回首', href: path, revision: 1, intro: '两个女孩在学年报上画四格漫画。', format: 'film' }
  const world = { work, storylines: [{ chapters: [chapter] }], characters: [], scenes: [end] }
  const detail = { work, chapter, scene: { ...end, text: '结尾场景正文只用于验证实际输出。' }, scene_cast: [], return_to: { href: chapter.href } }
  const fetch = t.mock.method(globalThis, 'fetch', async url => Response.json(new URL(url).pathname.endsWith('/scenes/' + end.slug) ? detail : world))
  const render = (search = '') => renderToStaticMarkup(createElement(WorkPage, { ...world, search, initialScene: detail }))
  const staticPage = async (search = '') => (await landing(new URL('https://example.org' + path + search))).text()
  for (const scenes of [[end], [middle], [middle, end]]) {
    world.scenes = scenes
    work.hero_asset_key = scenes.includes(end) ? endingImage : null
    for (const html of [render(), await staticPage()]) {
      assert.match(html, /两个女孩在学年报上画四格漫画/)
      assert.doesNotMatch(html, /结尾场景正文|不公开的章节细节|开场场景|id="current-scene"/)
      assert.ok(!html.includes(endingImage))
    }
  }
  assert.equal(fetch.mock.callCount(), 3, 'default SSR never fetched a scene')
  world.scenes = [end, opener]
  world.opening_scene = { slug: opener.slug, story_order: 2 }
  assert.doesNotMatch(render(), /id="current-scene"/)
  assert.doesNotMatch(await staticPage(), /开场场景/)
  world.opening_scene.story_order = 1
  assert.match(render(), /id="current-scene"[\s\S]*故事起点/)
  assert.match(await staticPage(), /开场场景[\s\S]*故事起点/)
  assert.doesNotMatch(render(), /结尾场景正文/)
  const select = '?chapter=full-film&scene=back-at-the-desk'
  for (const html of [render(select), await staticPage(select)]) assert.match(html, /结尾场景正文/)
  for (const explore of ['&explore=1', '&session=60000000-0000-4000-a000-000000000001']) {
    assert.doesNotMatch(await staticPage(select + explore), /结尾场景正文/)
  }
})

test('series overview renders episode-1 hero artwork, illustrated episode cards, character portraits and AI companion entry', async t => {
  const { createElement } = await import('react')
  const { renderToStaticMarkup } = await import('react-dom/server')
  const vite = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), configFile: false,
    server: { middlewareMode: true, ws: false, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true } })
  t.after(() => vite.close())
  const { WorkPage } = await vite.ssrLoadModule('/src/features/worlds/pages.tsx')
  const ep1Img = `/art/episode-scenes/${'a'.repeat(64)}.jpg`
  const ep2Img = `/art/episode-scenes/${'b'.repeat(64)}.jpg`
  const portrait = `/art/portraits/${'c'.repeat(64)}.webp`
  const work = {
    slug: 'sample-series',
    title: '药屋少女测试',
    edition_label: '2026 TV · 第三季',
    intro: '回到花街后展开的新篇章。',
    href: '/work/sample-series',
    hero_asset_key: ep1Img,
    revision: 1,
  }
  const world = {
    work,
    opening_scene: null,
    storylines: [{
      chapters: [
        { slug: 'ep1', episode: 1, label: '第 1 集', title: '开篇第一话', href: work.href + '/chapter/ep1', image: ep1Img },
        { slug: 'ep2', episode: 2, label: '第 2 集', title: '第二话', href: work.href + '/chapter/ep2', image: ep2Img },
      ],
    }],
    scenes: [
      { slug: 's1', chapter_slug: 'ep1', title: '绿青馆的早餐', place: '花街', href: work.href + '/scene/s1', image: ep1Img },
    ],
    characters: [
      { slug: 'maomao', name: '猫猫', role: '药师', href: work.href + '/character/maomao', portrait },
    ],
    completed_scope: { first: 1, last: 2, picks: [] },
  }
  const html = renderToStaticMarkup(createElement(WorkPage, { ...world, search: '' }))
  assert.match(html, /wo-hero wo-illustrated/)
  assert.match(html, /wo-hero-frame/)
  assert.match(html, /wo-primary wo-primary-chat/)
  assert.match(html, /wo-companion-bar/)
  assert.match(html, /wo-companion-aside/)
  assert.match(html, /wo-directory wo-directory-visual/)
  assert.match(html, /wo-cast-avatar/)
  assert.match(html, /聊 TA/)
  assert.doesNotMatch(html, /<textarea/)
})

test('the domestic home opens work chat at the first chapter above featured and keeps the weekly calendar', async t => {
  const vite = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), configFile: false,
    server: { middlewareMode: true, ws: false, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true } })
  t.after(() => vite.close())
  const { landing } = await vite.ssrLoadModule('/src/features/seo/landing.server.ts')
  const episode = { work: 'test-serial', chapter: 'episode-four', workName: '末班站台', episode: 4, status: 'aired' }
  const scheduled = { ...episode, chapter: 'episode-five', episode: 5, status: 'scheduled' }
  const work = { slug: 'discovery-work', href: '/work/discovery-work', title: '候车室', edition_label: '2026 动画', intro: '', chapters: [], characters: [] }
  let discovery = [work, { ...work, slug: episode.work, href: '/work/test-serial', title: '末班站台',
    chapters: [{ slug: 'episode-one', episode: 1, title: '第一集', href: '/work/test-serial/chapter/episode-one' }] }]
  let updates = [scheduled, { ...episode, title: '剧透标题', href: 'https://wrong.example' },
    { ...episode, work: '//invalid', workName: '非法链接' }]
  const available = { airedAt: '2026-12-01T00:00:00Z', availableAt: '2026-12-12T00:00:00Z' }
  const recommendation = { ...episode, ...available, revision: 4, href: '/work/test-serial/chapter/episode-four' }
  const second = { ...recommendation, work: 'other-serial', workName: '灯塔电台', href: '/work/other-serial/chapter/episode-four' }
  let latest = [recommendation, { ...recommendation, chapter: 'episode-one', workName: '同作旧集' },
    { ...second, image: 'https://private-r2.example/cover?signature=private', source: '私有来源' }]
  t.mock.method(globalThis, 'fetch', async target => {
    const url = new URL(target)
    if (url.pathname === '/api/v1/knowledge/discovery') return Response.json({ items: discovery })
    if (url.pathname === '/api/v1/knowledge/latest-updates') {
      assert.equal(url.searchParams.get('region'), 'cn')
      return latest ? Response.json({ items: latest }) : new Response(null, { status: 503 })
    }
    assert.equal(url.pathname, '/api/v1/knowledge/weekly-updates')
    assert.equal(url.searchParams.get('region'), 'cn')
    return updates ? Response.json({ items: updates }) : new Response(null, { status: 503 })
  })
  const home = new URL('https://reader.example/')
  const response = await landing(home)
  assert.equal(response.status, 200)
  const html = await response.text()
  assert.match(html, /id="home-agent-heading">末班站台<span>第 4 集<\/span>/)
  assert.match(html, /class="folio-agent-action" href="\/work\/test-serial\?explore=1&amp;chapter=episode-one"/)
  assert.ok(html.indexOf('id="home-agent-heading"') < html.indexOf('id="latest-updates-heading"'))
  assert.ok(html.indexOf('id="latest-updates-heading"') < html.indexOf('id="featured-heading"'))
  assert.ok(html.indexOf('id="featured-heading"') < html.indexOf('id="weekly-updates-heading"'))
  const shelf = html.slice(html.indexOf('id="latest-updates-heading"'), html.indexOf('id="featured-heading"'))
  assert.match(shelf, /灯塔电台/)
  assert.match(shelf, /href="\/work\/other-serial\?explore=1&amp;contextKind=work"/)
  assert.doesNotMatch(html, /latestRevision=/)
  assert.doesNotMatch(shelf, /末班站台/)
  assert.match(html, /本周更新/)
  assert.match(html, /第 4 集<\/span><span>国内已播/)
  assert.match(html, /\/work\/test-serial\/chapter\/episode-four\?roleplay=1#episode-roleplay/)
  assert.doesNotMatch(html, /剧透标题|wrong\.example|非法链接|私有来源|private-r2|同作旧集/)
  const { iosReaderResponse } = await vite.ssrLoadModule('/src/features/reader/ios-data.server.ts')
  const bff = 'https://reader.example/ios-data/v1/latest-updates'
  const mobile = await iosReaderResponse('v1/latest-updates', new Request(bff))
  assert.deepEqual((await mobile.json()).items.map(({ work, revision }) => [work, revision]), [['test-serial', 4], ['other-serial', 4]])
  assert.match(mobile.headers.get('Cache-Control'), /no-cache/)
  const tag = mobile.headers.get('ETag')
  const conditional = new Request(bff, { headers: { 'If-None-Match': tag } })
  assert.equal((await iosReaderResponse('v1/latest-updates', conditional)).status, 304)
  latest = [second]
  const changed = await iosReaderResponse('v1/latest-updates', conditional)
  assert.notEqual(changed.headers.get('ETag'), tag)
  assert.equal((await changed.json()).items[0].work, second.work)

  latest = [recommendation]
  updates = null
  const missedCalendar = await (await landing(home)).text()
  assert.match(missedCalendar, /聊这部/)
  assert.match(missedCalendar, /本周的更新列表没加载出来。/)
  latest = null
  const fallback = await landing(home)
  assert.equal(fallback.status, 200)
  const fallbackHtml = await fallback.text()
  assert.match(fallbackHtml, /Folio Agent · 剧情陪聊/)
  assert.match(fallbackHtml, /class="folio-agent-action" href="\/work\/discovery-work\?explore=1&amp;contextKind=work"/)
  assert.match(fallbackHtml, /本周的更新列表没加载出来。/)

  updates = [scheduled, episode]
  const upcomingHtml = await (await landing(home)).text()
  assert.match(upcomingHtml, /Folio Agent · 剧情陪聊/)
  assert.match(upcomingHtml, /第 5 集<\/span><span>国内待播/)

  discovery = []
  latest = []
  updates = []
  const emptyHtml = await (await landing(home)).text()
  assert.match(emptyHtml, /角色对话暂未开放/)
  assert.match(emptyHtml, /这周没有新集。/)
  assert.match(emptyHtml, /class="folio-agent-action" href="\/works">浏览作品目录/)
})

test('a stale latest recommendation checks the live revision before rendering episode details', async t => {
  const vite = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), configFile: false,
    server: { middlewareMode: true, ws: false, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true } })
  t.after(() => vite.close())
  const { landing } = await vite.ssrLoadModule('/src/features/seo/landing.server.ts')
  let current = { title: '公开角色场景', episode: 4, status: 'aired', revision: 5 }
  t.mock.method(globalThis, 'fetch', async (target, options) => {
    assert.equal(new URL(target).pathname, '/api/v1/reader/roleplay/test-serial/episode-four/status')
    assert.equal(options.cache, 'no-store')
    return current ? Response.json(current) : new Response(null, { status: 404 })
  })
  const path = 'https://reader.example/work/test-serial/chapter/episode-four?roleplay=1&latestRevision='
  assert.match(await (await landing(new URL(path + '5'))).text(), /公开角色场景/)
  const changed = await (await landing(new URL(path + '4'))).text()
  assert.match(changed, /请返回首页刷新/)
  assert.doesNotMatch(changed, /公开角色场景/)
  current = null
  assert.match(await (await landing(new URL(path + '5'))).text(), /请返回首页刷新/)
})

test('the domestic weekly episode link serves a safe page without fetching chapter material', async t => {
  const upstream = t.mock.method(globalThis, 'fetch', async target => {
    const path = new URL(target).pathname
    assert.match(path, /^\/api\/v1\/reader\/roleplay\/[^/]+\/[^/]+\/status$/)
    return path.includes('/serial/') ? Response.json({
      title: '末班站台', episode: 4, status: 'aired', prompt: 'unsafe prompt',
    }) : new Response(null, { status: 404 })
  })
  const vite = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), configFile: false,
    server: { middlewareMode: true, ws: false, watch: null }, optimizeDeps: { noDiscovery: true } })
  t.after(() => vite.close())
  const { landing } = await vite.ssrLoadModule('/src/features/seo/landing.server.ts')
  const read = path => landing(new URL('https://example.org' + path + '?roleplay=1'))
  const active = await read('/work/serial/chapter/episode-four')
  assert.equal(active.status, 200)
  assert.equal(active.headers.get('X-Robots-Tag'), 'noindex')
  const markup = await active.text()
  assert.match(markup, /末班站台/)
  assert.match(markup, /id="episode-roleplay"><p>第 4 集 · 已播出/)
  assert.doesNotMatch(markup, /unsafe prompt/)
  const unavailable = await read('/story/last-ferry')
  assert.match(await unavailable.text(), /暂未开放/)
  assert.equal(upstream.mock.callCount(), 2)
})
