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
  const { ChapterPage, PersonPage, WorkPage, ScenePage } = await vite.ssrLoadModule('/src/features/worlds/pages.tsx')
  const { AnswerProcess, explorationProgressLabel } = await vite.ssrLoadModule('/src/features/worlds/answer-process.tsx')
  const activeTurn = {
    id: 'public-turn', question: '故事背景是怎样的？', chapter: '', scene: '', status: 'running', answer: '', cards: [],
    lastTool: 'get_context',
    process: [
      { kind: 'lookup', name: 'get_world_knowledge', count: 2 },
      { kind: 'stage', name: 'check' },
    ],
  }
  assert.equal(explorationProgressLabel(activeTurn), '正在翻小本本对这段剧情…')
  const process = renderToStaticMarkup(createElement(AnswerProcess, { turn: activeTurn }))
  assert.match(process, /role="status"/)
  assert.doesNotMatch(process, /思路与查证|get_context|get_world_knowledge/)
  assert.match(renderToStaticMarkup(createElement(AnswerProcess, {
    turn: { ...activeTurn, answer: '首字', cards: [{ id: 'source-1' }] },
  })), /正在写回答/)
  const work = { slug: 'example-tv', title: '作品名称', edition_label: '电视动画版', href: '/work/example-tv', companion_topics: ['哪个动作最有意思？'] }
  const chapter = { slug: 'first-episode', title: '第一集', href: work.href + '/chapter/first-episode' }
  const scene = { slug: 'scene-one', title: '第一幕', chapter_slug: chapter.slug, place: '广场', text: '场景正文', href: work.href + '/scene/scene-one' }
  const overview = { work, characters: [], storylines: [{ chapters: [chapter] }], scenes: [scene] }
  const story = renderToStaticMarkup(createElement(WorkPage, { ...overview, search: '?explore=1' }))
  assert.equal((story.match(/<textarea/g) ?? []).length, 1)
  assert.ok(story.includes('aria-label="快捷提问"') && story.indexOf('aria-label="快捷提问"') < story.indexOf('<textarea'))
  assert.match(story, /<span>哪个动作最有意思？<\/span>/)
  assert.match(story, /placeholder="想聊哪段剧情，或者哪个角色？"/)
  assert.match(story, /新对话/)
  assert.match(story, /电视动画版/)
  assert.doesNotMatch(story, /class="exploration-dock"|class="world-cover/)
  const detail = renderToStaticMarkup(createElement(ScenePage, { work, chapter, scene, scene_cast: [],
    return_to: { href: work.href + '/chapter/first-episode#scene-one' }, attribution: [] }))
  assert.equal((detail.match(/class="exploration-dock"/g) ?? []).length, 1)
  assert.match(detail, /聊聊《作品名称》/)
  assert.match(detail, /class="exploration-dock-card"/)
  assert.match(detail, /class="[^"]*\bchat-dot-matrix\b/)
  assert.match(detail, /class="foot-inner"/)
  assert.match(detail, /class="foot-links"/)
  const profile = renderToStaticMarkup(createElement(PersonPage, {
    work, character: { slug: 'sister', name: '姐姐', role: '配角', href: work.href + '/character/sister' }, appearances: [chapter],
  }))
  assert.match(profile, /href="#exploration">和 Folio 聊聊姐姐/)
  assert.doesNotMatch(profile, /和姐姐说话/)
  const chapterPage = renderToStaticMarkup(createElement(ChapterPage, {
    work, chapter, scenes: [], attribution: [], blocks: [],
  }))
  assert.match(chapterPage, /href="#exploration">和 Folio 聊剧情/)
  assert.doesNotMatch(chapterPage, /">找角色/)
  const firstEpisode = renderToStaticMarkup(createElement(ChapterPage, {
    work, chapter: { ...chapter, episode: 1 }, scenes: [], attribution: [], blocks: [],
    guide: { questions: [], choices: [], recap: [], details: [], previous: 'wrong-previous', connection: '旧剧情提示', source: 'https://example.org' },
  }))
  assert.doesNotMatch(firstEpisode, /上一集|wrong-previous|旧剧情提示/)

  const { DiscoverHome } = await vite.ssrLoadModule('/src/features/worlds/discover-pages.tsx')
  const { ChatComposer } = await vite.ssrLoadModule('/src/features/worlds/chat-composer.tsx')
  const home = renderToStaticMarkup(createElement(DiscoverHome, {
    page: {
      featured: [],
      total: 1,
      covers: [{ href: '/work/example-tv', title: '作品名称', edition: 'TV 动画', image: '/art/example.webp' }],
      portraits: [],
      stories: [],
      scenes: [],
    },
  }))
  assert.doesNotMatch(home, /href="\/knowledge"|查作品/)
  assert.match(home, /Folio Agent · 剧情陪聊/)
  assert.match(home, /class="folio-agent-action" href="\/work\/example-tv\?explore=1&amp;contextKind=work"/)
  assert.match(home, /class="foot-inner"/)
  assert.match(home, /class="foot-brand"/)
  assert.match(home, /class="foot-links"/)

  const emptyHome = renderToStaticMarkup(createElement(DiscoverHome, {
    page: { featured: [], total: 0, covers: [], portraits: [], stories: [], scenes: [] },
  }))
  assert.doesNotMatch(emptyHome, /href="\/knowledge"|查作品/)
  assert.match(emptyHome, /href="\/works"/)

  const noop = () => {}
  const composer = renderToStaticMarkup(createElement(ChatComposer, {
    controls: {
      draft: '',
      setDraft: noop,
      mode: 'ready',
      busy: false,
      error: '',
      retrySend: noop,
      edit: noop,
      reconnect: noop,
      stop: noop,
    },
    send: noop,
    label: '关于这个场景的问题',
    placeholder: '想聊这一幕的哪一段？',
    context: { scope: '本幕', title: '第一幕', fullChatHref: '/work/example-tv?explore=1' },
    starters: [{ label: '这一幕讲了什么', prompt: '这一幕发生了什么？' }],
  }))
  assert.match(composer, /class="chat-plus-btn"/)
  assert.match(composer, /class="chat-scope-trigger"/)
  assert.match(composer, /class="chat-scope-kind">本幕<\/span>/)
  assert.match(composer, /class="chat-send"/)

  const { ReaderLogin } = await vite.ssrLoadModule('/src/features/reader/login.tsx')
  const { GuestLibrary } = await vite.ssrLoadModule('/src/features/reader/guest.tsx')
  const { Membership } = await vite.ssrLoadModule('/src/features/reader/membership.tsx')
  const { LinkEmail } = await vite.ssrLoadModule('/src/features/reader/wechat.tsx')
  const loginHtml = renderToStaticMarkup(createElement(ReaderLogin, { returnTo: '/me', chapters: [] }))
  assert.match(loginHtml, /class="reader-login"/)
  assert.match(loginHtml, /class="login-brand"/)
  const meHtml = renderToStaticMarkup(createElement(GuestLibrary, { catalog: [] }))
  assert.match(meHtml, /class="me-header"/)
  assert.match(meHtml, /class="me-interactive-card"/)
  const memberHtml = renderToStaticMarkup(createElement(Membership, { readerId: 'reader-1' }))
  assert.match(memberHtml, /class="me-card me-membership"/)
  assert.doesNotMatch(memberHtml, /<details/)
  const linkEmailHtml = renderToStaticMarkup(createElement(LinkEmail, { readerId: 'reader-1' }))
  assert.match(linkEmailHtml, /class="me-bind-email-block"/)
  assert.doesNotMatch(linkEmailHtml, /<details/)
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
  const stop = new AbortController()
  const turnPath = 'roleplay/example-tv/ch-1/sessions/' + session
  const turn = await authRequest(new Request('https://reader.example/reader-auth/' + turnPath, {
    method: 'POST', body: '{}', signal: stop.signal,
    headers: { ...webCookie, origin: 'https://reader.example', 'Content-Type': 'application/json', 'X-Reader-ID': session },
  }), turnPath)
  assert.equal(turn.status, 200)
  const upstreamSignal = upstream.mock.calls.at(-1).arguments[1].signal
  assert.equal(upstreamSignal.aborted, false)
  stop.abort()
  assert.equal(upstreamSignal.aborted, true)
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
