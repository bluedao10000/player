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

test('localized landing keeps passage anchors and navigation while identifying original fields', async t => {
  const vite = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), configFile: false,
    server: { middlewareMode: true, hmr: false, ws: false, watch: null }, optimizeDeps: { noDiscovery: true } })
  t.after(() => vite.close())
  const { landing } = await vite.ssrLoadModule('/src/features/seo/landing.server.ts')
  const { englishChrome } = await import('./chrome-assertion.mjs')
  const chapter = { slug: 'last-ferry', href: '/story/last-ferry', title: '末班船', intro: '潮汐邮局的故事' }
  const work = { slug: 'tidepost', href: '/work/tidepost', title: '潮汐邮局', intro: '港口' }
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    chapter, work, scenes: [], blocks: [{ key: 'ferry', anchors: ['passage-ferry'], text: '最后一艘渡船。' }],
  }))
  const page = { kind: 'detail', detail: 'chapter', work: 'tidepost', slug: 'last-ferry' }
  const response = await landing(new URL('https://reader.example/en/anime/tidepost/chapter/last-ferry'), { view: { locale: 'en', localized: true }, page })
  const html = await response.text()
  assert.equal(response.status, 200)
  assert.match(englishChrome(html), /Some material is shown in its original language/)
  assert.match(html, /<title data-landing>末班船 · Folio<\/title>/)
  assert.match(html, /content="Read the chapter and explore its characters and scenes\."/)
  assert.match(html, /id="passage-ferry"/)
  assert.match(html, /href="\/en\/anime\/tidepost"/)
})

test('chapter surfaces render generic labels in English and authored labels in source language', async t => {
  const { createElement } = await import('react')
  const { renderToStaticMarkup } = await import('react-dom/server')
  const { textLanguages, englishChrome } = await import('./chrome-assertion.mjs')
  const vite = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), configFile: false,
    server: { middlewareMode: true, hmr: false, ws: false, watch: null }, optimizeDeps: { noDiscovery: true } })
  t.after(() => vite.close())
  const { ReaderProvider } = await vite.ssrLoadModule('/src/features/i18n/provider.tsx')
  const { Reader } = await vite.ssrLoadModule('/src/features/post/editorial.tsx')
  const { Character } = await vite.ssrLoadModule('/src/features/post/character.tsx')
  const { AnswerGallery } = await vite.ssrLoadModule('/src/features/worlds/answer-gallery.tsx')
  const { ChapterPage } = await vite.ssrLoadModule('/src/features/worlds/pages.tsx')
  const { discoverDirectory, arrangeDiscoverHome } = await vite.ssrLoadModule('/src/features/worlds/discover.ts')
  const { DirectoryPage, DiscoverHome } = await vite.ssrLoadModule('/src/features/worlds/discover-pages.tsx')
  const work = { slug: 'tidepost', href: '/work/tidepost', title: '潮汐邮局', intro: '港口的邮局',
    edition_label: '2026', format: 'series', revision: 1, origin: 'original' }
  const person = { slug: 'mio', href: '/character/mio', name: '阿澪', role: '邮差' }
  const chapter = { slug: 'last-ferry', href: '/story/last-ferry', title: '末班船', intro: '渡船驶离港口。' }
  const scene = { slug: 'dock', chapter_slug: chapter.slug, image: '/art/night-post.webp',
    href: '/work/tidepost/scene/dock', title: '渡口的灯', place: '夜渡口' }
  const artwork = { image: scene.image }
  const discovery = { ...work, chapters: [], characters: [], scene }
  t.mock.method(globalThis, 'fetch', async () => Response.json({ items: [discovery] }))
  const render = (Component, props) => renderToStaticMarkup(createElement('html', { lang: 'en' },
    createElement('body', null, createElement(ReaderProvider, { view: { locale: 'en', localized: true } },
      createElement(Component, props)))))

  for (const [label, text, lang] of [['第 1 集', 'Episode 1', 'en'], ['渡口序曲', '渡口序曲', 'zh-CN']]) {
    const entry = { ...chapter, label }
    const chapterPage = { work, chapter: entry, blocks: [], scenes: [], attribution: [] }
    discovery.chapters = [entry]
    const stories = await discoverDirectory({ data: { kind: 'stories' }, locale: 'en' })
    for (const html of [
      render(Reader, { page: chapterPage }),
      render(Character, { work, character: person, appearances: [entry], scene_previews: [] }),
      render(ChapterPage, { ...chapterPage, accepted_art: [artwork] }),
      render(DirectoryPage, { kind: 'stories', page: stories, search: {} }),
      render(DiscoverHome, { page: arrangeDiscoverHome([discovery], 'en') }),
      render(AnswerGallery, {
        world: { work, chapters: [entry], scenes: [scene], characters: [] },
        turn: { chapter: entry.slug, revision: work.revision, question: '', answer: '', cards: [{ href: scene.href, text: '' }] },
        linkTo: href => href,
      }),
    ]) {
      const languages = textLanguages(html, text)
      assert.ok(languages.length && languages.every(language => language === lang), label)
      englishChrome(html)
    }
  }
  const works = await discoverDirectory({ data: { kind: 'works' }, locale: 'en' })
  const directory = englishChrome(render(DirectoryPage, { kind: 'works', page: works, search: {} }))
  assert.match(directory, /\b1 work\b/)
  assert.match(directory, /\b1 story to read\b/)
  assert.match(englishChrome(render(DiscoverHome, { page: arrangeDiscoverHome([discovery], 'en') })), /\bAll 1 work\b/)
})

test('the home loader renders chapter labels from a legacy domestic payload', async t => {
  const { createElement } = await import('react')
  const { renderToStaticMarkup } = await import('react-dom/server')
  const vite = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), configFile: false,
    server: { middlewareMode: true, hmr: false, ws: false, watch: null }, optimizeDeps: { noDiscovery: true } })
  t.after(() => vite.close())
  const { loadHome } = await vite.ssrLoadModule('/src/features/worlds/route-data.ts')
  const { DiscoverHome } = await vite.ssrLoadModule('/src/features/worlds/discover-pages.tsx')
  const legacy = { total: 1, featured: [], covers: [], portraits: [], scenes: [], stories: [
    { title: '夜班邮差', href: '/story/night-courier', subtitle: '夜渡口', label: '第 1 集', work: '潮汐邮局' },
  ] }
  t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected discovery request'))
  globalThis.document = { getElementById: id => {
    assert.equal(id, 'folio-home-data')
    return { textContent: JSON.stringify(legacy) }
  } }
  let page
  try {
    page = await loadHome()
  } finally {
    delete globalThis.document
  }
  const html = renderToStaticMarkup(createElement(DiscoverHome, { page }))
  assert.match(html, /<small>潮汐邮局 · 第 1 集<\/small>/)
})

test('reviewed and original public pages share reciprocal alternate metadata on both delivery paths', async t => {
  const { createElement } = await import('react')
  const { renderToStaticMarkup } = await import('react-dom/server')
  const { createRouter, createRootRoute, createMemoryHistory, RouterProvider } = await import('@tanstack/react-router')
  const vite = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), configFile: false,
    server: { middlewareMode: true, hmr: false, ws: false, watch: null }, optimizeDeps: { noDiscovery: true } })
  t.after(() => vite.close())
  const { sourceCoverage, pageMetadata, metadataHead } = await vite.ssrLoadModule('/src/features/seo/metadata.ts')
  const { ReaderHead } = await vite.ssrLoadModule('/src/features/seo/reader-head.tsx')
  const { workHead } = await vite.ssrLoadModule('/src/features/seo/world.ts')
  const { landing } = await vite.ssrLoadModule('/src/features/seo/landing.server.ts')
  const origin = 'https://reader.example'
  const page = { kind: 'home' }
  const work = { slug: 'tidepost', title: '潮汐邮局', href: '/work/tidepost', intro: '港口' }
  t.mock.method(globalThis, 'fetch', async () => Response.json({ items: [] }))
  const { parse } = await import('parse5')
  const { readerLocales } = await import('./chrome-assertion.mjs')
  const locales = Object.keys(readerLocales)
  const headElements = html => {
    const head = parse(html).childNodes.find(node => node.tagName === 'html').childNodes.find(node => node.tagName === 'head')
    return head.childNodes.map(node => Object.fromEntries((node.attrs ?? []).map(({ name, value }) => [name, value])))
  }
  for (const reviewed of [[], ['en'], ['ja'], ['en', 'ko'], ['en', 'ja', 'ko']]) {
    const coverage = { ...sourceCoverage, reviewedLocales: reviewed }
    for (const [locale, { og }] of Object.entries(readerLocales)) {
      const view = { locale, localized: true }
      const eligible = locales.filter(id => id === 'zh' || reviewed.includes(id))
      const indexable = eligible.includes(locale)
      const alternate = indexable && eligible.length > 1 ? eligible : []
      const pairs = suffix => alternate.map(id => [readerLocales[id].hreflang, origin + '/' + id + suffix])
      const homeLinks = pairs('/')
      if (alternate.includes('en')) homeLinks.push(['x-default', origin + '/en/'])
      const peerOg = alternate.filter(id => id !== locale).map(id => readerLocales[id].og)
      const assertHead = html => {
        const tags = headElements(html)
        assert.deepEqual(tags.filter(tag => tag.rel === 'canonical').map(tag => tag.href), [origin + '/' + locale + '/'])
        assert.deepEqual(tags.filter(tag => tag.rel === 'alternate').map(tag => [tag.hreflang, tag.href]), homeLinks)
        assert.deepEqual(tags.filter(tag => tag.property === 'og:locale').map(tag => tag.content), [og])
        assert.deepEqual(tags.filter(tag => tag.property === 'og:locale:alternate').map(tag => tag.content), peerOg)
        assert.equal(tags.some(tag => tag.name === 'robots' && tag.content === 'noindex,follow'), !indexable)
      }
      const url = new URL(`/${locale}/`, origin)
      assertHead(await (await landing(url, { page, view, coverage })).text())
      const routeTree = createRootRoute({
        head: () => metadataHead(pageMetadata(view, page, coverage, origin)),
        component: ReaderHead,
      })
      const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: ['/'] }) })
      await router.load()
      assertHead(renderToStaticMarkup(createElement(RouterProvider, { router })))
      const entityHead = workHead({ work, characters: [], chapters: [], scenes: [] }, view, origin, coverage)
      assert.match(entityHead.meta.find(meta => meta.title).title, /^潮汐邮局 · Folio/)
      assert.deepEqual(entityHead.meta.filter(meta => meta.property === 'og:locale:alternate').map(meta => meta.content), peerOg)
      assert.deepEqual(entityHead.links.filter(link => link.rel === 'alternate').map(link => [link.hrefLang, link.href]), pairs('/anime/tidepost'))
    }
  }
})

test('a localized work keeps reviewed and fallback field markers separate', async t => {
  const { createElement } = await import('react')
  const { renderToStaticMarkup } = await import('react-dom/server')
  const vite = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), configFile: false,
    server: { middlewareMode: true, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true } })
  t.after(() => vite.close())
  const { WorkPage } = await vite.ssrLoadModule('/src/features/worlds/pages.tsx')
  const { ReaderProvider } = await vite.ssrLoadModule('/src/features/i18n/provider.tsx')
  const { RouteCoverage } = await vite.ssrLoadModule('/src/features/global/reader-view.tsx')
  const { pageCoverage } = await vite.ssrLoadModule('/src/features/translations/provenance.ts')
  const { syntheticSources } = await import('./translation-fixtures.mjs')
  const { world } = syntheticSources()
  world.work = { ...world.work, title: 'Reviewed work sentinel', _i18n: {
    locale: 'en', source: 'zh-CN', release: 'a'.repeat(64),
    fields: { '/title': { lang: 'en', state: 'reviewed' } },
  } }
  world._i18n = { ...world.work._i18n, reviewedLocales: [] }
  const html = renderToStaticMarkup(createElement(ReaderProvider, { view: { localized: true, overlay: true, locale: 'en' } },
    createElement(RouteCoverage.Provider, { value: pageCoverage(world) }, createElement(WorkPage, world))))
  assert.match(html, /<h1>Reviewed work sentinel<\/h1>/)
  assert.match(html, /<span lang="zh-CN" data-source-text="">故事大綱<\/span>/)
  assert.equal([...html.matchAll(/class="reader-source-notice"/g)].length, 1)
})
