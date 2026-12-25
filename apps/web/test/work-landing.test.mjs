import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

test('the no-script work page keeps canonical chapter links and handles catalog failures', async t => {
  const vite = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), configFile: false,
    server: { middlewareMode: true, ws: false, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true } })
  t.after(() => vite.close())
  const { landing } = await vite.ssrLoadModule('/src/features/seo/landing.server.ts')
  const world = {
    work: { slug: 'sample', title: '夜班车站', intro: '邮局的故事', href: '/work/sample', origin: 'original' },
    world_setting: '港口与渡船', characters: [], scenes: [], reader_intro: null, completed_scope: null,
    storylines: [{ slug: 'route', title: '夜间邮路', chapters: [{ slug: 'one', label: '手记',
      href: '/work/sample/chapter/one', title: '夜班邮差', intro: '门口的信写着 <收件人>。' }] }],
  }
  const upstream = t.mock.method(globalThis, 'fetch', async () => Response.json(world))
  const url = new URL('https://example.org/work/sample')
  const res = await landing(url)
  assert.equal(res.status, 200)
  const html = await res.text()
  assert.doesNotMatch(html, /门口的信写着/)
  assert.match(html, /href="\/work\/sample\/chapter\/one"/)
  assert.doesNotMatch(html, /港口与渡船/)
  assert.match(html, /rel="canonical"/)
  assert.doesNotMatch(html, /<textarea|<收件人>/)
  assert.equal(upstream.mock.callCount(), 1)
  upstream.mock.mockImplementation(async () => new Response(null, { status: 404 }))
  const missing = await landing(url)
  assert.equal(missing.status, 404)
  assert.equal(missing.headers.get('X-Robots-Tag'), 'noindex')
  assert.match(await missing.text(), /没找到这一页。.*href="\/works">浏览作品目录/s)
  upstream.mock.mockImplementation(async () => new Response(null, { status: 503 }))
  const unavailable = await landing(url)
  assert.equal(unavailable.status, 503)
  assert.equal(unavailable.headers.get('Retry-After'), '60')
  assert.match(await unavailable.text(), /这页暂时打不开。.*href="\/work\/sample">重试/s)
})

test('overview leads into chapters, character profiles and chat without exposing scene text', async t => {
  const vite = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), configFile: false,
    server: { middlewareMode: true, ws: false, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true } })
  t.after(() => vite.close())
  const { createElement } = await import('react')
  const { renderToStaticMarkup } = await import('react-dom/server')
  const { WorkPage } = await vite.ssrLoadModule('/src/features/worlds/pages.tsx')
  const { workRoleplayLinks } = await vite.ssrLoadModule('/src/features/worlds/roleplay-status.ts')
  const work = { href: '/work/example-tv', slug: 'example-tv', title: '街角', intro: '一起走向街角。多余的下一句。', hero_asset_key: '/i/' + 'a'.repeat(64) }
  const chapters = ['one', 'two', 'three'].map((slug, index) => ({ slug, href: work.href + '/chapter/' + slug,
    episode: index + 1, title: '标题' + slug, label: '第 ' + (index + 1) + ' 集', intro: '不应展示的分集内容' }))
  const guest = { href: work.href + '/character/guest', slug: 'guest', name: '来客', role: '访客' }
  const world = { work, characters: [guest], scenes: [], chapters, world_setting: '不应展示的世界背景' }
  const render = model => renderToStaticMarkup(createElement(WorkPage, model))
  const html = render(world)
  assert.ok(html.includes('一起走向街角。'))
  assert.ok(html.includes('href="' + guest.href + '"'))
  assert.ok(html.includes('href="' + work.href + '?explore=1"'))
  assert.ok(html.includes('我的对话'))
  assert.ok(html.includes('href="' + chapters[1].href + '"'))
  assert.ok(html.indexOf('标题three') < html.indexOf('标题one'))
  assert.doesNotMatch(html, /不应展示|多余的下一句|<textarea|图集|世界观/)
  assert.match(render({ ...world, chapters: [], characters: [] }), /分集还在准备中/)
  assert.match(render({ ...world, work: { ...work, format: 'film' }, chapters: [chapters[0]] }), /全片/)
  t.mock.method(globalThis, 'fetch', async target => {
    const url = new URL(target)
    assert.equal(url.searchParams.get('characters'), 'guest,cast-73fb94cc1e6b')
    const index = chapters.findIndex(item => url.pathname.endsWith('/' + item.slug + '/status'))
    return Response.json({ episode: index + 1, status: index === 2 ? 'scheduled' : 'aired', revision: 17, characters: ['guest', 'other'] })
  })
  const firstMatches = []
  const targets = await workRoleplayLinks(work.slug, chapters, [guest], new AbortController().signal, result => firstMatches.push(result))
  assert.equal(firstMatches[0].get('guest').episode, 2)
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ episode: 3, status: 'aired', revision: 18, characters: ['cast-73fb94cc1e6b'] }))
  const find = people => workRoleplayLinks(work.slug, chapters, people, new AbortController().signal)
  assert.equal((await find([guest])).get('guest').href,
    chapters[2].href + '?roleplay=1&latestRevision=18&roleCharacter=cast-73fb94cc1e6b#episode-roleplay')
  assert.equal((await find([guest, { ...guest, slug: 'another' }])).size, 0)
  let scanned = 0
  t.mock.method(globalThis, 'fetch', async () => {
    scanned++
    return Response.json({ status: 'aired', episode: 1, revision: 1, characters: [] })
  })
  const series = Array.from({ length: 80 }, (_, index) => ({ slug: 'ep-' + index }))
  await workRoleplayLinks(work.slug, series, [guest], new AbortController().signal)
  assert.equal(scanned, 12)
  assert.equal(targets.size, 1)
  assert.equal(targets.get('guest').href, chapters[1].href + '?roleplay=1&latestRevision=17&roleCharacter=guest#episode-roleplay')
})

test('the domestic home keeps recent and featured chat links bound to the advertised episodes', async t => {
  const { createElement } = await import('react')
  const { renderToStaticMarkup } = await import('react-dom/server')
  const vite = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), configFile: false,
    server: { middlewareMode: true, ws: false, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true } })
  t.after(() => vite.close())
  const { landing } = await vite.ssrLoadModule('/src/features/seo/landing.server.ts')
  const { discoverHome } = await vite.ssrLoadModule('/src/features/worlds/discover.ts')
  const { DiscoverHome } = await vite.ssrLoadModule('/src/features/worlds/discover-pages.tsx')
  const episode = { work: 'test-serial', chapter: 'episode-ten', workName: '末班站台', episode: 10, status: 'aired' }
  const scheduled = { ...episode, chapter: 'episode-eleven', episode: 11, status: 'scheduled' }
  const work = { slug: 'discovery-work', href: '/work/discovery-work', title: '候车室', edition_label: '2026 动画', intro: '', chapters: [], characters: [], origin: 'original' }
  const opening = { slug: 'episode-one', episode: 1, title: '第一集', href: '/work/test-serial/chapter/episode-one' }
  const pharmacy = { ...work, slug: 'apothecary-diaries-s3-2026', href: '/work/apothecary-diaries-s3-2026',
    title: '药屋少女的呢喃', edition_label: '2026 动画', origin: 'external' }
  const pharmacyOpening = { ...opening, href: `${pharmacy.href}/chapter/episode-one`, image: '/i/' + 'a'.repeat(64),
    edition_question: '第一集的疑问为什么留下？' }
  const pharmacyEpisode = { slug: 'episode-eleven', episode: 11, title: '第十一集', href: `${pharmacy.href}/chapter/episode-eleven`,
    image: '/i/' + 'b'.repeat(64), edition_question: '猫猫为什么盯着纸条上的「东门 & 西门」？' }
  const pharmacyWork = { ...pharmacy, hero_asset_key: pharmacyOpening.image, chapters: [pharmacyOpening, pharmacyEpisode] }
  let discovery = [pharmacyWork, work, { ...work, slug: episode.work, href: '/work/test-serial', title: episode.workName, chapters: [opening] }]
  let pharmacyStatus = { status: 'aired', episode: 11, revision: 62 }
  const statusRequests = []
  let updates = [scheduled, { ...episode, title: '无效标题', href: 'https://wrong.example' },
    { ...episode, work: '//invalid', workName: '非法链接' }]
  const available = { airedAt: '2026-12-01T00:00:00Z', availableAt: '2026-12-12T00:00:00Z' }
  const recommendation = { ...episode, ...available, revision: 42, href: '/work/test-serial/chapter/episode-ten', image: '/i/' + 'c'.repeat(64) }
  const second = { ...recommendation, work: 'other-serial', chapter: 'episode-seven', episode: 7, revision: 19,
    workName: '灯塔电台', href: '/work/other-serial/chapter/episode-seven', hook: '谁关掉了灯塔的电台？' }
  let latest = [recommendation, { ...recommendation, chapter: opening.slug, episode: opening.episode, href: opening.href, workName: '同作旧集' },
    { ...second, image: 'https://private-r2.example/cover?signature=private', source: '私有来源' }]
  t.mock.method(globalThis, 'fetch', async target => {
    const url = new URL(target)
    if (url.pathname === '/api/v1/knowledge/discovery') return Response.json({ items: discovery })
    if (url.pathname === '/api/v1/knowledge/latest-updates') {
      assert.equal(url.searchParams.get('region'), 'cn')
      return latest ? Response.json({ items: latest }) : new Response(null, { status: 503 })
    }
    if (url.pathname === `/api/v1/reader/roleplay/${pharmacy.slug}/${pharmacyEpisode.slug}/status`) {
      statusRequests.push(pharmacyEpisode.slug)
      return pharmacyStatus ? Response.json(pharmacyStatus) : new Response(null, { status: 404 })
    }
    if (url.pathname === `/api/v1/reader/roleplay/${pharmacy.slug}/${pharmacyOpening.slug}/status`) {
      statusRequests.push(pharmacyOpening.slug)
      return Response.json({ status: 'aired', episode: 1, revision: 3 })
    }
    assert.equal(url.pathname, '/api/v1/knowledge/weekly-updates')
    assert.equal(url.searchParams.get('region'), 'cn')
    return updates ? Response.json({ items: updates }) : new Response(null, { status: 503 })
  })
  const home = new URL('https://reader.example/')
  const renderHome = async () => {
    const response = await landing(home)
    assert.equal(response.status, 200)
    return [await response.text(), renderToStaticMarkup(createElement(DiscoverHome, { page: await discoverHome() }))]
  }
  const section = (html, heading) => html.match(new RegExp(`<section\\b[^>]*aria-labelledby="${heading}"[^>]*>[\\s\\S]*?</section>`))?.[0] ?? ''
  const href = (chapter, revision) => `href="${chapter}?roleplay=1&amp;latestRevision=${revision}#episode-roleplay"`
  const [initialSeo, initialReact] = await renderHome()
  for (const [html, staticPage] of [[initialSeo, true], [initialReact, false]]) {
    const hero = section(html, 'home-agent-heading')
    const shelf = section(html, 'latest-updates-heading')
    const featured = section(html, 'featured-heading')
    const weekly = section(html, 'weekly-updates-heading')
    assert.ok(html.indexOf(hero) < html.indexOf(shelf) && html.indexOf(shelf) < html.indexOf(featured) && html.indexOf(featured) < html.indexOf(weekly))
    assert.match(hero, /id="home-agent-heading"><a [^>]+>末班站台<span>第 10 集<\/span>/)
    assert.ok(hero.includes(`href="${recommendation.href}"`))
    assert.match(hero, /映后剧情与角色对话/)
    assert.match(hero, /看完这一集，挑一幕/)
    assert.ok(hero.includes(recommendation.image))
    if (staticPage) {
      assert.ok(hero.includes(href(recommendation.href, 42)))
      assert.match(hero, /聊第 10 集<\/a>/)
    } else {
      assert.match(hero, /type="button"[^>]*>看完了，聊第 10 集<\/button>/)
      assert.doesNotMatch(hero, /href="[^"]+roleplay=1/)
    }
    assert.doesNotMatch(hero, /episode-one|explore=1/)
    assert.match(shelf, /最近可聊[\s\S]*灯塔电台[\s\S]*第 7 集/)
    assert.ok(shelf.includes(`href="${second.href}"`))
    if (staticPage) assert.ok(shelf.includes(href(second.href, 19)))
    else assert.match(shelf, /type="button"[^>]*>看完了，聊第 7 集<\/button>/)
    assert.doesNotMatch(shelf, /末班站台|药屋少女/)
    assert.match(featured, /药屋少女的呢喃/)
    assert.match(featured, /猫猫为什么盯着纸条上的「东门 &amp; 西门」？/)
    if (staticPage) assert.ok(featured.includes(href(pharmacyEpisode.href, 62)))
    else assert.match(featured, /type="button"[^>]*>看完了，聊第 11 集<\/button>/)
    assert.ok(!featured.includes(pharmacyOpening.image))
    assert.ok(featured.includes(`href="${work.href}"`))
    assert.doesNotMatch(featured, /第一集的疑问|episode-one\?roleplay=1|东门 & 西门/)
    assert.match(weekly, /本周更新/)
    assert.match(weekly, /第 10 集<\/span><span>已更新/)
    assert.match(weekly, /第 11 集<\/span><span>待更新/)
    assert.ok(weekly.includes(href(recommendation.href, 42)))
    assert.ok(weekly.includes('href="/work/test-serial"'))
    assert.doesNotMatch(weekly, /episode-eleven\?roleplay=1/)
    assert.doesNotMatch(html, /无效标题|wrong\.example|非法链接|私有来源|private-r2|同作旧集/)
  }
  assert.ok(section(initialSeo, 'featured-heading').includes(pharmacyEpisode.image))
  assert.match(section(initialReact, 'featured-heading'), /class="folio-art"[^>]+loading="lazy"[^>]+data-artwork-state="primary"/)
  assert.deepEqual(statusRequests, [pharmacyEpisode.slug, pharmacyEpisode.slug])

  const { titleSize } = await vite.ssrLoadModule('/src/features/worlds/home-agent.ts')
  assert.deepEqual([12, 13, 18, 19].map(n => titleSize('光'.repeat(n))), [undefined, 'compact', 'compact', 'long'])
  const originalLatest = latest
  latest = [{ ...recommendation, workName: '光'.repeat(21), hook: '为什么没赶上车？' }, second,
    { ...pharmacyEpisode, ...available, work: pharmacy.slug, workName: pharmacy.title,
      chapter: pharmacyEpisode.slug, status: 'aired', revision: 63 }]
  for (const html of await renderHome()) {
    const hero = section(html, 'home-agent-heading')
    assert.match(hero, /data-size="long"/)
    assert.match(hero, /为什么没赶上车？/)
  }
  latest = originalLatest
  const newHook = '猫猫为什么没有把纸条交出去？'
  latest = [...latest, { ...pharmacyEpisode, ...available, work: pharmacy.slug, workName: pharmacy.title,
    chapter: pharmacyEpisode.slug, status: 'aired', revision: 63, hook: newHook }]
  for (const [html, staticPage] of (await renderHome()).map((markup, index) => [markup, index === 0])) {
    const featured = section(html, 'featured-heading')
    assert.ok(featured.includes(newHook))
    if (staticPage) assert.ok(featured.includes(href(pharmacyEpisode.href, 63)))
    else assert.match(featured, /type="button"[^>]*>看完了，聊第 11 集<\/button>/)
    assert.doesNotMatch(featured, /猫猫为什么盯着/)
  }
  assert.equal(statusRequests.length, 2)
  latest = originalLatest

  for (const status of [{ status: 'scheduled', episode: 11, revision: 62 }, { status: 'aired', episode: 1, revision: 62 },
    { status: 'aired', episode: 11, revision: 0 }, null]) {
    pharmacyStatus = status
    for (const html of await renderHome()) {
      const featured = section(html, 'featured-heading')
      assert.doesNotMatch(featured, /猫猫为什么盯着|第一集的疑问|episode-eleven\?roleplay=1/)
      assert.ok(featured.includes(`href="${pharmacy.href}"`))
    }
  }

  pharmacyStatus = { status: 'aired', episode: 11, revision: 62 }
  const unsafeHook = '为什么有人写下 </script><script src=//inject.invalid/payload></script>？'
  pharmacyEpisode.edition_question = unsafeHook
  const [staticHome, reactHome] = await renderHome()
  for (const html of [staticHome, reactHome]) {
    assert.doesNotMatch(html, /inject\.invalid|第一集的疑问为什么留下？/)
    assert.ok(section(html, 'featured-heading').includes(`href="${pharmacy.href}"`))
  }
  const homeData = staticHome.match(/<script[^>]+id="folio-home-data"[^>]*>(.*?)<\/script>/s)?.[1]
  assert.doesNotThrow(() => JSON.parse(homeData))
  delete pharmacyEpisode.edition_question
  for (const html of await renderHome()) assert.doesNotMatch(section(html, 'featured-heading'), /第一集的疑问|episode-one\?roleplay=1/)
  assert.ok(!statusRequests.includes(pharmacyOpening.slug))
  pharmacyStatus = null

  const { iosReaderResponse } = await vite.ssrLoadModule('/src/features/reader/ios-data.server.ts')
  const bff = 'https://reader.example/ios-data/v1/latest-updates'
  const mobile = await iosReaderResponse('v1/latest-updates', new Request(bff))
  assert.deepEqual((await mobile.json()).items.map(({ work, revision, hook }) => [work, revision, hook]),
    [['test-serial', 42, undefined], ['other-serial', 19, second.hook]])
  assert.match(mobile.headers.get('Cache-Control'), /no-cache/)
  const tag = mobile.headers.get('ETag')
  const conditional = new Request(bff, { headers: { 'If-None-Match': tag } })
  assert.equal((await iosReaderResponse('v1/latest-updates', conditional)).status, 304)
  latest = [{ ...second, hook: '谁关了灯塔？\n这一行不应该出现。' }]
  const changed = await iosReaderResponse('v1/latest-updates', conditional)
  assert.notEqual(changed.headers.get('ETag'), tag)
  const [item] = (await changed.json()).items
  assert.equal(item.work, second.work)
  assert.equal(item.hook, undefined)
  latest = [{ ...second, hook: '猜'.repeat(90) + '？' }]
  assert.equal((await (await iosReaderResponse('v1/latest-updates', new Request(bff))).json()).items[0].hook, undefined)

  latest = [recommendation]
  updates = null
  for (const html of await renderHome()) {
    assert.match(html, /聊第 10 集/)
    assert.doesNotMatch(html, /id="latest-updates-heading"/)
    assert.match(section(html, 'weekly-updates-heading'), /本周的更新列表没加载出来。/)
  }
  latest = null
  discovery = [work]
  for (const html of await renderHome()) {
    assert.match(html, /Folio Agent · 剧情陪聊/)
    assert.match(html, /class="folio-agent-action" href="\/work\/discovery-work\?explore=1&amp;contextKind=work"/)
    assert.match(section(html, 'weekly-updates-heading'), /本周的更新列表没加载出来。/)
  }

  updates = [scheduled, episode]
  for (const html of await renderHome()) {
    assert.match(html, /Folio Agent · 剧情陪聊/)
    assert.match(section(html, 'weekly-updates-heading'), /第 11 集<\/span><span>待更新/)
  }

  discovery = []
  latest = []
  updates = []
  for (const html of await renderHome()) {
    assert.match(html, /角色对话暂未开放/)
    assert.doesNotMatch(html, /id="(?:latest-updates|weekly-updates)-heading"|这周没有新集。/)
    assert.match(html, /class="folio-agent-action" href="\/works">浏览作品目录/)
  }
})

test('an older episode recommendation keeps the public episode and offers same-episode recovery', async t => {
  const vite = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), configFile: false,
    server: { middlewareMode: true, ws: false, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true } })
  t.after(() => vite.close())
  const { landing } = await vite.ssrLoadModule('/src/features/seo/landing.server.ts')
  let current = { workTitle: '公开作品标题', title: '本集标题', episode: 4, status: 'aired', revision: 5 }
  t.mock.method(globalThis, 'fetch', async (target, options) => {
    assert.equal(new URL(target).pathname, '/api/v1/reader/roleplay/test-serial/episode-four/status')
    assert.equal(options.cache, 'no-store')
    return current ? Response.json(current) : new Response(null, { status: 404 })
  })
  const path = 'https://reader.example/work/test-serial/chapter/episode-four?roleplay=1&latestRevision='
  assert.match(await (await landing(new URL(path + '5'))).text(), /公开作品标题/)
  const changed = await (await landing(new URL(path + '4'))).text()
  assert.match(changed, /公开作品标题/)
  assert.match(changed, /选择本集场景/)
  assert.doesNotMatch(changed, /请返回首页刷新|本集标题/)
  current = null
  const removed = await (await landing(new URL(path + '5'))).text()
  assert.match(removed, /暂未开放/)
  assert.match(removed, /查看作品/)
})

test('the domestic weekly episode link serves a safe page without fetching chapter material', async t => {
  const upstream = t.mock.method(globalThis, 'fetch', async target => {
    const path = new URL(target).pathname
    if (path === '/api/v1/knowledge/worlds/serial') {
      return Response.json({ work: { slug: 'serial', title: '夜班车站' }, chapters: [] })
    }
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
  assert.match(markup, /夜班车站/)
  assert.match(markup, /id="episode-roleplay"><p>第 4 集 · 已播出/)
  assert.doesNotMatch(markup, /unsafe prompt/)
  const unavailable = await read('/story/retired')
  assert.equal(unavailable.status, 404)
  assert.deepEqual(upstream.mock.calls.map(call => new URL(call.arguments[0]).pathname), [
    '/api/v1/reader/roleplay/serial/episode-four/status', '/api/v1/knowledge/worlds/serial',
  ])
})

test('Tidepost hero and cast portraits resolve to the image service', async t => {
  const vite = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), configFile: false,
    server: { middlewareMode: true, ws: false, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true } })
  t.after(() => vite.close())
  const { imageUrl } = await vite.ssrLoadModule('/src/lib/images.ts')
  const { overviewHero } = await vite.ssrLoadModule('/src/features/worlds/work-selection.ts')
  const hero = overviewHero({ work: { hero_asset_key: '/art/night-post.webp' }, chapters: [], scenes: [] })
  for (const ref of [hero, '/art/mio.webp', '/art/captain.webp', '/art/keeper.webp'])
    assert.match(imageUrl(ref), /^https:\/\/img\.folio\.example\/i\/[a-f0-9]{64}$/)
})
