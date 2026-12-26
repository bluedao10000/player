import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { after, before, beforeEach, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const fixture = JSON.parse(await readFile(new URL('../../api/internal/testsupport/knowledge/testdata/naruto-tv-2002.json', import.meta.url), 'utf8'))
const world = {
  work: { slug: fixture.world, title: fixture.title },
  completed_scope: { first: 1, last: 5, picks: [] },
  storylines: [{ slug: 'opening', chapters: fixture.episodes.map(ep => ({ slug: ep.slug, episode: ep.number, title: ep.title, intro: ep.number === 1 ? '鸣人与伊鲁卡在毕业考试相遇。' : '' })) }],
  characters: fixture.people.map(({ slug, name }) => ({ slug, name })),
  scenes: fixture.episodes.map(ep => ({ slug: ep.sceneSlug, chapter_slug: ep.slug })),
}

const workTopics = ['鸣人的护额为什么这么有分量？', '第七班哪一幕最能看出卡卡西的用意？']
let vite, companionTopics, scopeOf, answerMaterials, WorkPage
before(async () => {
  vite = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), configFile: false,
    server: { middlewareMode: true, hmr: false, ws: false, watch: null }, optimizeDeps: { noDiscovery: true } })
  ;({ companionTopics, scopeOf } = await vite.ssrLoadModule('/src/features/worlds/work-chat-data.ts'))
  ;({ answerMaterials } = await vite.ssrLoadModule('/src/features/worlds/answer-materials.ts'))
  ;({ WorkPage } = await vite.ssrLoadModule('/src/features/worlds/pages.tsx'))
})
after(() => vite?.close())
beforeEach(t => { t.mock.method(globalThis, 'fetch', (url) => assert.fail(`unexpected request: ${url}`)) })

// Shape the repository's public seed content as the overview/child endpoints do.
async function fixtureWorld(slug, origin) {
  const seed = JSON.parse(await readFile(new URL(`../../api/internal/testsupport/knowledge/worlddata/${slug}.json`, import.meta.url), 'utf8'))
  const href = '/work/' + slug
  const work = { slug, title: seed.name, edition_label: seed.edition, intro: seed.intro, href,
    origin, format: 'series', revision: 1, work_id: slug }
  const chapters = seed.chapters.map(c => ({ slug: c.slug, episode: c.episode, title: c.name, intro: c.intro,
    label: c.label, href: c.href ?? `${href}/chapter/${c.slug}` }))
  const characters = seed.people.map(p => ({ slug: p.slug, name: p.name, role: p.role, href: p.href ?? `${href}/character/${p.slug}` }))
  const scenes = seed.chapters.flatMap(c => c.scenes.map(s => ({ slug: s.slug, chapter_slug: c.slug, title: s.name, place: s.place, href: `${href}/scene/${s.slug}` })))
  const overview = { work, completed_scope: null, reader_intro: null, characters, scenes,
    storylines: seed.lines.map(line => ({ ...line, chapters: line.chapters.map(key => chapters.find(c => c.slug === key)) })) }
  const details = seed.chapters.map((c, i) => {
    const blocks = c.blocks.map(b => ({ ...b, anchors: c.scenes.filter(s => s.block === b.key).map(s => 'passage-' + s.slug) }))
    return { chapter: chapters[i], work, content_kind: origin === 'original' ? 'original' : 'editorial_guide',
      reader_passages: origin === 'original' ? null : blocks, blocks, research: null, scenes: scenes.filter(s => s.chapter_slug === c.slug) }
  })
  return { overview, details }
}
const bebop = await fixtureWorld('cowboy-bebop-tv', 'external')
test('SSR uses the same workspace for curated series and film editions without loading details', () => {
  const model = { ...world, work: { ...world.work, href: '/work/naruto-tv-2002', companion_topics: workTopics },
    storylines: [{ slug: 'opening', title: '开篇', chapters: [{ slug: 'enter-naruto', title: '毕业考试', href: '/work/naruto-tv-2002/chapter/enter-naruto' }] }],
    characters: [{ slug: 'naruto', name: '鸣人', href: '/work/naruto-tv-2002/character/naruto' }], scenes: [] }
  const html = renderToStaticMarkup(createElement(WorkPage, { ...model, search: '?explore=1' }))
  assert.equal(html.match(/<textarea\b/g)?.length, 1)
  assert.match(html, /class="wc-shortcuts"/)
  assert.ok(html.includes('href="/work/naruto-tv-2002/chapter/enter-naruto?explore=1"'))
  assert.ok(html.includes('href="/work/naruto-tv-2002/character/naruto?explore=1"'))
  for (const overview of [bebop.overview, { ...model, work: { ...model.work, slug: 'another', format: 'film', companion_topics: undefined } }]) {
    const page = renderToStaticMarkup(createElement(WorkPage, { ...overview, search: '?explore=1' }))
    assert.equal(page.match(/<textarea\b/g)?.length, 1)
    assert.ok(page.includes('想聊哪段剧情，或者哪个角色？'))
    assert.doesNotMatch(page, /预写故事|class="wc-shortcuts"/)
  }
  assert.equal(globalThis.fetch.mock.callCount(), 0)
})

test('recent chats keep the latest valid conversation per work and character, up to five', async () => {
  const { recentChats } = await vite.ssrLoadModule('/src/features/reader/recent-chats.tsx')
  const first = { kind: 'roleplay', work: 'serial', chapter: 'four', characterName: '小雪',
    sessionId: '60000000-0000-4000-a000-000000000001', revision: 1, episode: 4 }
  const next = { ...first, sessionId: '60000000-0000-4000-a000-000000000002' }
  assert.deepEqual(recentChats([null, { ...first, kind: 'exploration' }, { ...first, sessionId: 'bad' },
    { ...first, revision: 0 }, { ...first, chapter: '../other' }]), [])
  const other = { ...next, work: 'other' }
  assert.deepEqual(recentChats([first, next, other]), [first, other])
  assert.equal(recentChats(Array.from({ length: 7 }, (_, i) => ({ ...first, work: 'work-' + i }))).length, 5)
})

test('delayed suggestion focus respects selection and edits made before the next frame', async () => {
  const { focusComposerTextarea } = await vite.ssrLoadModule('/src/features/worlds/suggestion-draft.ts')
  const events = []
  const el = { value: '手写内容', ownerDocument: {}, focus: () => events.push('focus'),
    setSelectionRange: (a, b) => events.push([a, b]) }
  const root = { querySelector: () => el }
  focusComposerTextarea(root, 'textarea', '原来的一句')
  el.ownerDocument.activeElement = el
  focusComposerTextarea(root)
  assert.deepEqual(events, [])
  el.ownerDocument.activeElement = null
  focusComposerTextarea(root, 'textarea', el.value)
  assert.deepEqual(events, ['focus', [4, 4]])
})

test('composer submits plain Enter once, leaving line breaks and IME confirmation to the browser', async () => {
  const { submitOnEnter } = await vite.ssrLoadModule('/src/features/worlds/chat-composer.tsx')
  for (const [key, prevented, submitted] of [
    [{}, true, true], [{ repeat: true }, true, false], [{ shiftKey: true }, false, false],
    [{ nativeEvent: { isComposing: true } }, false, false], [{ nativeEvent: { keyCode: 229 } }, false, false],
  ]) {
    const events = []
    submitOnEnter({ key: 'Enter', nativeEvent: {}, ...key, preventDefault: () => events.push('prevent'),
      currentTarget: { form: { requestSubmit: () => events.push('submit') } } })
    assert.equal(events.includes('prevent'), prevented)
    assert.equal(events.includes('submit'), submitted)
  }
})

test('the composer follows work topics and the actual published episode ranges', () => {
  const model = { ...world, work: { ...world.work, companion_topics: workTopics }, chapters: [
    { slug: 'one', title: '第一集', episode: 1 }, { slug: 'three', title: '第三集', episode: 3 },
    { slug: 'four', title: '第四集', episode: 4 },
  ] }
  const html = renderToStaticMarkup(createElement(WorkPage, { ...model, search: '?explore=1' }))
  assert.match(html, /可聊第 1、3–4 集/)
  assert.ok(html.includes(workTopics[0]) && html.indexOf(workTopics[0]) < html.indexOf('<textarea'))
  assert.deepEqual(companionTopics('work', model.work, { companion_topics: ['别串题？'] }), workTopics)
  assert.equal(scopeOf(model), '可聊第 1、3–4 集')
})

test('the first submission immediately replaces shortcuts with a reply composer and one message', async () => {
  const { WorkChat } = await vite.ssrLoadModule('/src/features/worlds/work-chat.tsx')
  const question = { id: 'first', chapter: 'asteroid-blues', scene: '', question: '两人去了哪里？' }
  const props = { world: bebop.overview, linkTo: href => href, signedIn: true, loading: false,
    controls: { draft: question.question, mode: 'sending', busy: true, error: '' } }
  for (const turns of [[], [{ ...question, status: 'running', answer: '', cards: [] }]]) {
    const html = renderToStaticMarkup(createElement(WorkChat, { ...props, turns, pending: question }))
    assert.equal((html.match(/class="wc-user"/g) ?? []).length, 1)
    assert.equal((html.match(/<textarea/g) ?? []).length, 1)
    assert.match(html, /placeholder="接着聊点什么…"/)
    assert.doesNotMatch(html, /class="wc-shortcuts"|class="wc-welcome"/)
    assert.match(html, turns.length ? /正在翻小本本/ : /正在发送/)
    assert.doesNotMatch(html, /思路与查证/)
  }
})

test('the reference shelf keeps the version and actual opening cast visible, and the synopsis available on demand', () => {
  const characters = ['iruka', 'kakashi', 'naruto'].map(slug => ({ ...world.characters.find(p => p.slug === slug), href: `/work/naruto-tv-2002/character/${slug}` }))
  const model = { ...world, work: { ...world.work, intro: '作品简介文字' }, characters, world_setting: '木叶的历代火影',
    storylines: [{ ...world.storylines[0], slug: 'opening', title: '开篇', intro: '第七班的结成经过' }] }
  const html = renderToStaticMarkup(createElement(WorkPage, { ...model, search: '?explore=1' }))
  const sidebar = html.match(/<aside[^>]*aria-label="剧情线索"[^>]*>([\s\S]*?)<\/aside>/)?.[1]
  assert.ok(sidebar)
  const [visible, materials] = sidebar.split('<details')
  assert.match(visible, /作品档案/)
  assert.match(visible, /href="\/work\/naruto-tv-2002\/character\/iruka\?explore=1"/)
  assert.match(visible, /href="\/work\/naruto-tv-2002\/character\/naruto\?explore=1"/)
  assert.doesNotMatch(visible, /卡卡西|木叶的历代火影|第七班的结成经过/)
  assert.doesNotMatch(materials.split('>')[0], /\bopen\b/)
  assert.ok(materials.includes(model.work.intro))
  assert.ok(!materials.includes(model.world_setting))
  assert.doesNotMatch(sidebar, /第七班的结成经过/)
})

test('incomplete world fixtures have no composer; published empty worlds can ask without invented topics', async () => {
  const empty = { ...bebop.overview, work: { ...bebop.overview.work, intro: '' }, storylines: [], characters: [], scenes: [] }
  assert.deepEqual(companionTopics('work', empty.work), [])
  const unavailable = renderToStaticMarkup(createElement(WorkPage, { ...empty, search: '?explore=1' }))
  assert.doesNotMatch(unavailable, /<textarea\b|更多问题/)
  assert.match(unavailable, /href="\/works">浏览其他作品/)
  const published = { ...empty, work: { ...empty.work, work_id: 'c2cd141e-43ac-4130-804d-afcfb7f07d15' } }
  const markup = renderToStaticMarkup(createElement(WorkPage, { ...published, search: '?explore=1' }))
  assert.equal((markup.match(/<textarea\b/g) ?? []).length, 1)
  assert.match(markup, /和 Folio 聊剧情、伏笔和角色关系/)
  assert.doesNotMatch(markup, /角色试聊|或指定一个角色/)
  assert.doesNotMatch(markup, /aria-label="快捷提问"/)
  assert.doesNotMatch(markup, /可聊 0 篇/)
  const invalid = { ...published, work: { ...published.work, slug: 'missing/edition' } }
  assert.doesNotMatch(renderToStaticMarkup(createElement(WorkPage, { ...invalid, search: '?explore=1' })), /<textarea\b/)
  assert.equal(globalThis.fetch.mock.callCount(), 0)
})

test('answer artwork follows cited paragraph anchors, publication revision and named characters', () => {
  const world = bebop.overview, chapter = world.storylines[0].chapters[0]
  const scene = { ...world.scenes.find(s => s.chapter_slug === chapter.slug), image: '/art/bebop/old-town.webp' }
  const person = world.characters[0], text = person.name + '出现在这里。'
  const href = chapter.href + '#passage-' + scene.slug
  const overview = { ...world, scenes: [scene] }
  const turn = { chapter: chapter.slug, revision: world.work.revision, answer: text,
    cards: [{ kind: 'evidence', id: 'work/release/chapter/evidence/one', href, text }] }
  const materials = answerMaterials(overview, turn)
  assert.deepEqual(materials.plates.map(p => [p.image, p.href]), [[scene.image, href]])
  assert.deepEqual(materials.people.map(p => p.slug), [person.slug])
  const unrelated = { ...turn, cards: [{ ...turn.cards[0], href: chapter.href + '#reading-other', text: '无名的旅客。' }] }
  for (const other of [unrelated, { ...turn, revision: 17 }, { ...turn, cards: [] }]) {
    assert.deepEqual(answerMaterials(overview, other).plates, [])
    assert.deepEqual(answerMaterials(overview, other).people, [])
  }
})

test('each knowledge-card row links its cited local or web evidence and only renders grounded rows', async () => {
  const { AnswerContent, CitedWebPages } = await vite.ssrLoadModule('/src/features/worlds/answer-research.tsx')
  const chapter = bebop.overview.storylines[0].chapters[0]
  const local = { id: 'chapter', kind: 'evidence', href: chapter.href + '#reading-first', title: '第一段', text: '段落内容' }
  const web = { id: 'release', kind: 'web', href: 'https://news.example/posts/new', title: '制作公告', source: '动画官网', text: '公开的档期',
    image: 'https://media.example/poster.jpg', publishedAt: '2026-11-25', retrievedAt: '2026-12-01T10:00:00Z' }
  const blocked = { ...web, id: 'invalid', href: 'javascript:alert(1)' }
  const linkTo = href => href.replace('#', '?session=reader#')
  const items = [
    { label: '首播', text: '第一集已经播出。', cardIds: [web.id, local.id] },
    { label: '传闻', text: '没有对应来源的内容', cardIds: ['missing', blocked.id] },
  ]
  for (const kind of ['answer', 'character', 'world', 'timeline']) {
    const turn = { status: 'completed', cards: [web, local, blocked], artifact: { kind, title: '发布记录', items } }
    const html = renderToStaticMarkup(createElement(AnswerContent, { turn, linkTo }))
    assert.match(html, new RegExp('class="wc-knowledge-card wc-k-' + kind + '"'))
    assert.ok(html.includes(linkTo(local.href)) && html.includes(web.href))
    assert.match(html, /target="_blank" rel="noopener noreferrer"/)
    assert.doesNotMatch(html, /传闻|没有对应来源|javascript:/i)
  }
  const html = renderToStaticMarkup(createElement(CitedWebPages, { turn: { cards: [web, blocked, local] } }))
  assert.match(html, /动画官网/); assert.match(html, /2026年11月25日/)
  assert.match(html, /<img\b[^>]*loading="lazy"/)
  assert.doesNotMatch(html, /<img\b[^>]*\bsrc=/)
  assert.doesNotMatch(html, /第一段|javascript:/)
  const privateImage = { ...web, image: 'https://127.0.0.1/photo' }
  assert.doesNotMatch(renderToStaticMarkup(createElement(CitedWebPages, { turn: { cards: [privateImage] } })), /<img\b/)
})

test('an answer appears once when its entire text is present in the visible, cited rows', async () => {
  const { WorkChat } = await vite.ssrLoadModule('/src/features/worlds/work-chat.tsx')
  const { AnswerContent } = await vite.ssrLoadModule('/src/features/worlds/answer-research.tsx')
  const cards = [{ id: 'a', kind: 'web', title: '发布记录', text: '访谈摘要', source: '官方编辑部',
    href: 'https://news.example/music', publishedAt: '2026-11-25T10:00:00Z' }]
  const props = { world: bebop.overview, signedIn: true, linkTo: href => href, loading: false, controls: { draft: '', mode: 'ready' } }
  const item = { label: '作曲', text: '音乐：菅野洋子', cardIds: ['a'] }
  const base = { id: 'latest', question: '谁创作了配乐？', chapter: '', scene: '', status: 'completed',
    answer: item.text, cards, artifact: { kind: 'answer', title: '配乐资料', items: [item] } }
  const page = renderToStaticMarkup(createElement(WorkChat, { ...props, turns: [base] }))
  assert.equal(page.split(item.text).length - 1, 1)
  assert.match(page, /class="wc-answer"/)
  assert.match(page, /看这次的出处/)
  assert.match(page, /官方编辑部/)
  const reading = turn => renderToStaticMarkup(createElement(AnswerContent, {
    turn, linkTo: props.linkTo, paragraphClass: 'exploration-answer',
  }))
  const rows = [{ ...item, label: '2026-11-25', text: '首映公告' }, { ...item, text: '公布了演出阵容。' }]
  const timeline = { ...base, answer: '2026-11-25 报道：首映公告\n公布了演出阵容。',
    artifact: { kind: 'timeline', title: '新闻时间线', items: rows } }
  assert.doesNotMatch(reading(timeline), /class="exploration-answer"/)
  assert.match(reading(timeline), /2026-11-25/)
  const oldQuote = '2026-11-25 报道，新闻标题：首映公告'
  const older = { ...timeline, answer: '2026-11-25 报道：' + oldQuote,
    artifact: { ...timeline.artifact, items: [{ ...rows[0], text: oldQuote }] } }
  assert.doesNotMatch(reading(older), /class="exploration-answer"/)
  for (const turn of [
    { ...base, answer: '据导演访谈，' + item.text },
    { ...base, artifact: undefined },
    { ...base, cards: [] },
    { ...timeline, artifact: { ...timeline.artifact, items: [rows[0], { ...rows[1], cardIds: ['missing'] }] } },
  ]) {
    assert.ok(reading(turn).includes('<p class="exploration-answer">' + turn.answer + '</p>'))
  }
})

test('source panel shows the selected turn’s actual web attempts; only cited pages enter its answer', async () => {
  const { WorkChat } = await vite.ssrLoadModule('/src/features/worlds/work-chat.tsx')
  const cited = { id: 'cited', kind: 'web', title: '官方新闻稿', text: '公告摘要', href: 'https://news.example/a', source: '制作委员会' }
  const candidate = { ...cited, id: 'candidate', title: '候选资料页', href: 'https://news.example/b' }
  const turn = { id: 'latest', question: '最近有消息吗？', chapter: '', scene: '', status: 'completed', answer: '作品有新的公告。',
    cards: [cited], research: [{ tool: 'search_web', query: '作品 官方公告', status: 'completed', cards: [cited, candidate] }] }
  const props = { world: bebop.overview, signedIn: true, linkTo: href => href, loading: false, controls: { draft: '', mode: 'ready' } }
  const older = { ...turn, id: 'earlier', question: '先前的问题', cards: [], research: [{ ...turn.research[0], query: '先前查找的词' }] }
  const html = renderToStaticMarkup(createElement(WorkChat, { ...props, turns: [older, turn] }))
  const body = html.match(/<section class="wc-center"[\s\S]+?<\/section><aside class="wc-side wc-right"/)[0]
  assert.match(body, /官方新闻稿/)
  assert.doesNotMatch(body, /候选资料页/)
  assert.doesNotMatch(body, /联网搜索 · 先前查找的词/)
  assert.match(body, /<details class="wc-origins">[\s\S]*看这次的出处：先前的问题/)
  const panel = html.match(/<aside class="wc-side wc-right"[\s\S]+?<\/aside>/)[0]
  assert.match(panel, /作品档案/)
  assert.doesNotMatch(panel, /作品 官方公告|候选资料页/)
  const { ResearchPanel } = await vite.ssrLoadModule('/src/features/worlds/answer-research.tsx')
  const drawer = renderToStaticMarkup(createElement(ResearchPanel, { turn, linkTo: props.linkTo }))
  assert.match(drawer, /作品 官方公告/); assert.match(drawer, /候选资料页/); assert.match(drawer, /2 条结果/)
  assert.doesNotMatch(panel, /先前查找的词/)
  for (const [status, label] of [['searching','搜索中'], ['failed','搜索失败'], ['interrupted','已停止'], ['completed','未找到结果']]) {
    const attempt = { ...turn.research[0], cards: [], status }
    const openTurn = { ...turn, status: status === 'searching' ? 'running' : 'completed', cards: [], research: [attempt] }
    const state = renderToStaticMarkup(createElement(ResearchPanel, { turn: openTurn, linkTo: props.linkTo }))
    assert.ok(state.includes(label))
  }
})

test('the selected scene never disguises episode topics or invents template shortcuts and links back to the work', async () => {
  const { WorkChat } = await vite.ssrLoadModule('/src/features/worlds/work-chat.tsx')
  const world = bebop.overview, chapter = { ...world.storylines[0].chapters[0], companion_topics: ['酒吧里那瓶药为什么重要？'] }, scene = world.scenes[0]
  const html = renderToStaticMarkup(createElement(WorkChat, { world, chapter, scene, turns: [], signedIn: true,
    linkTo: href => href, loading: false, controls: { draft: '', mode: 'ready' } }))
  const welcome = html.match(/class="wc-welcome">([\s\S]*?)<\/h2>/)[1]
  assert.ok(welcome.includes(scene.title))
  assert.doesNotMatch(html, /class="wc-shortcuts"|这一幕哪个细节最像伏笔|酒吧里那瓶药为什么重要|换一组/)
  assert.ok(html.includes('href="' + world.work.href + '"'))
})

test('historical gap prose is readable without a consent action', async () => {
  const { WorkChat } = await vite.ssrLoadModule('/src/features/worlds/work-chat.tsx')
  const turn = { id: 'old', chapter: '', scene: '', question: '然后呢？',
    status: 'completed', answerStatus: 'gap', outcome: 'no_evidence', answer: '留个悬念。', cards: [] }
  const html = renderToStaticMarkup(createElement(WorkChat, {
    world: bebop.overview, turns: [turn], controls: { draft: '', mode: 'ready' }, linkTo: href => href,
  }))
  assert.match(html, /留个悬念/)
  assert.doesNotMatch(html, /wc-gap-card|放开范围/)
})

test('the trace title follows the public lookup and switches when prose arrives', async () => {
  const { AnswerProcess } = await vite.ssrLoadModule('/src/features/worlds/answer-process.tsx')
  const show = patch => renderToStaticMarkup(createElement(AnswerProcess, { turn: { answer: '', status: 'running', ...patch } }))
  assert.match(show({}), /正在翻小本本对这段剧情/)
  assert.match(show({ research: [{ status: 'searching', query: '配音' }] }), /正在去扒幕后花絮/)
  assert.match(show({ research: [{ status: 'searching', query: '作品简介与版本资料' }] }), /正在找资料/)
  assert.match(show({ answer: '咦' }), /正在写回答/)
  for (const status of ['completed', 'interrupted', 'failed']) assert.equal(show({ status }), '')
  const onlySteps = show({ status: 'completed', artifact: { title: '资料' } })
  assert.match(onlySteps, /查了 1 步/)
  assert.doesNotMatch(onlySteps, /引用 0 处/)
  const onlySources = show({ status: 'completed', cards: [{ kind: 'web' }] })
  assert.match(onlySources, /引用 1 处/)
  assert.doesNotMatch(onlySources, /查了 0 步/)
})

test('the latest completed Go turn supplies the contextual follow-ups and failed turns offer retry', async () => {
  const { WorkChat } = await vite.ssrLoadModule('/src/features/worlds/work-chat.tsx')
  const chapter = bebop.overview.storylines[0].chapters[0]
  const turn = {
    question: '这一幕怎么回事？', chapter: chapter.slug, scene: '',
    status: 'completed', answer: '药瓶就放在他们中间。', outcome: 'local_answer', streamVersion: 1, cards: [],
  }
  const html = renderToStaticMarkup(createElement(WorkChat, {
    world: bebop.overview, chapter, signedIn: true, linkTo: href => href, loading: false,
    turns: [
      { ...turn, id: 'old', followUps: ['旧问题不该露出来？'] },
      { ...turn, id: 'new', followUps: ['阿西莫夫为什么盯着药瓶？'] },
      { ...turn, id: 'failure', status: 'failed', outcome: 'runtime_error', answer: '' },
    ],
    controls: { draft: '', mode: 'ready' },
  }))
  assert.doesNotMatch(html, /aria-label="接着聊"|阿西莫夫为什么盯着药瓶/)
  assert.doesNotMatch(html, /旧问题不该露出来/)
  assert.match(html, /对话暂时加载不出来。[\s\S]*重试/)
})

test('local-only citations avoid duplicate inspect buttons and hide the topic strip when follow-ups exist', async () => {
  const { WorkChat } = await vite.ssrLoadModule('/src/features/worlds/work-chat.tsx')
  const { formatSessionEntries } = await vite.ssrLoadModule('/src/features/worlds/work-chat-data.ts')
  const chapter = { ...bebop.overview.storylines[0].chapters[0], companion_topics: ['药瓶里装的到底是什么？', '法耶在这集出场了吗？'] }
  const localCard = { id: 'c1', kind: 'scene', title: '酒吧对峙', text: '两人隔着桌子对视。', href: chapter.href + '#scene-1' }
  const webCard = { id: 'w1', kind: 'web', title: '官方公告', text: '制作说明', source: '官网', href: 'https://news.example/post' }
  const props = { world: bebop.overview, chapter, lockChapter: true, signedIn: true, linkTo: href => href, loading: false, controls: { draft: '', mode: 'ready' } }

  const localTurn = {
    id: 'local-only', question: '这一幕有什么暗线？', chapter: chapter.slug, scene: '',
    status: 'completed', answer: '他们都在试探彼此。', outcome: 'local_answer', streamVersion: 1,
    cards: [localCard], followUps: ['阿西莫夫为什么一直盯着门口？'],
  }
  const localHtml = renderToStaticMarkup(createElement(WorkChat, { ...props, turns: [localTurn] }))
  assert.match(localHtml, /<details class="wc-origins"><summary>回看线索<\/summary>/)
  assert.doesNotMatch(localHtml, /wc-trace-completed|wc-turn-meta|<sup/)
  assert.match(localHtml, /class="wc-source-chip"[^>]*aria-label="出处 1 · 酒吧对峙"/)
  assert.doesNotMatch(localHtml, /wc-open-research|看出处/)
  assert.match(localHtml, /aria-label="接着聊"/)
  assert.doesNotMatch(localHtml, /class="ui-topic-strip"/)
  assert.match(localHtml, /挑个话题/)

  const mixedTurn = { ...localTurn, id: 'mixed', cards: [localCard, webCard], followUps: [] }
  const mixedHtml = renderToStaticMarkup(createElement(WorkChat, { ...props, turns: [mixedTurn] }))
  assert.match(mixedHtml, /class="wc-source-chip"[^>]*aria-label="出处 1 · 酒吧对峙"/)
  assert.match(mixedHtml, /class="wc-open-research"[^>]*>[\s\S]*查证记录/)
  assert.match(mixedHtml, /class="ui-topic-strip"/)

  const formatted = formatSessionEntries([
    { id: 's1', title: '帮我顺一下这集的前因后果', chapter: chapter.slug, scene: '' },
    { id: 's2', title: '帮我顺一下这集的前因后果', chapter: chapter.slug, scene: '' },
    { id: 's3', title: '新的探索', chapter: '', scene: '' },
  ], bebop.overview)
  assert.equal(formatted[0].displayTitle, '第 1 集 · 帮我顺一下这集的前因后果')
  assert.equal(formatted[1].displayTitle, '第 1 集 · 帮我顺一下这集的前因后果（2）')
  assert.equal(formatted[2].displayTitle, '新对话')
})

test('dimension groups classify real editorial questions without template fallback', async () => {
  const { topicGroups, openingTopics, questionKey } = await vite.ssrLoadModule('/src/features/worlds/work-chat-data.ts')
  const model = { ...bebop.overview, work: { ...bebop.overview.work, companion_topics: ['谁的选择最关键？', '谁的选择最关键!', '这集有哪些线索？', '谁负责配音？'] } }
  const groups = topicGroups(model, 'work')
  const first = id => groups.find(g => g.id === id)?.items[0]?.question
  assert.equal(first('people'), '谁的选择最关键？')
  assert.equal(first('details'), '这集有哪些线索？')
  assert.equal(first('production'), '谁负责配音？')
  assert.deepEqual(openingTopics(groups).map(t => t.question), ['谁的选择最关键？', '这集有哪些线索？', '谁负责配音？'])
  assert.ok(groups.every(g => g.items.length >= 1 && g.items.length <= 5))
  const keys = groups.flatMap(g => g.items.map(t => questionKey(t.question)))
  assert.equal(keys.length, new Set(keys).size)
})

test('trace steps reflect recorded local sources, every search and the returned artifact', async () => {
  const { traceSteps } = await vite.ssrLoadModule('/src/features/worlds/answer-process.tsx')
  const turn = { status: 'running', cards: [{ kind: 'scene' }, { kind: 'web' }],
    research: [{ query: '甲', status: 'failed', cards: [] }, { query: '乙', status: 'searching', cards: [] }],
    artifact: { title: '时间线' } }
  assert.deepEqual(traceSteps(turn).map(s => [s.title, s.detail]), [
    ['读取作品资料', '1 处本地出处'], ['联网搜索 · 甲', '搜索失败'], ['联网搜索 · 乙', '搜索中'], ['整理成卡片', '时间线'],
  ])
  assert.equal(traceSteps(turn)[1].failed, true)
  assert.equal(traceSteps(turn)[2].active, true)
  assert.equal(traceSteps({ ...turn, status: 'interrupted' })[2].detail, '已结束')
  assert.deepEqual(traceSteps({ cards: [{ kind: 'web' }], process: [{ kind: 'stage', name: 'check' }] }), [])
})

test('citation previews use the referenced source, preserve local navigation and validate web links', async () => {
  const { CitationPreview, AnswerContent } = await vite.ssrLoadModule('/src/features/worlds/answer-research.tsx')
  const linkTo = href => href + '?explore=1'
  const card = { id: 'local', kind: 'assertion', assertionType: 'fact', title: '资料标题', text: '原文摘录', href: '/work/example/chapter/first' }
  const render = card => renderToStaticMarkup(createElement(CitationPreview, { card, number: 2, linkTo }))
  assert.match(render(card), /出处 2 · 剧情片段.*资料标题.*原文摘录.*href="[^"]+\?explore=1".*跳到原文/)
  assert.match(render({ ...card, kind: 'web', href: 'https://news.example/article' }), /网页.*target="_blank".*noopener noreferrer.*打开网页/)
  assert.equal(render({ ...card, kind: 'web', href: 'javascript:alert(1)' }), '')
  const turn = { answer: '回答', status: 'completed', streamVersion: 1, cards: [card],
    bindings: [{ paragraph: 1, cardIds: ['missing', card.id, card.id] }] }
  const markup = renderToStaticMarkup(createElement(AnswerContent, { turn, linkTo }))
  assert.doesNotMatch(markup, /<sup|wc-cite|aria-haspopup="dialog"/)
  assert.doesNotMatch(markup, /<a /)
})

test('paragraph entities consume the longest full name, protect citation markers and skip repeats and ambiguity', async () => {
  const { characterMatches } = await vite.ssrLoadModule('/src/features/worlds/work-chat-data.ts')
  const people = ['小林', '小林光', '重名', '重名', '林', '12'].map((name, i) => ({ name, slug: String(i) }))
  const text = '小林光和小林光见到小林。[12]重名与林。'
  const matches = characterMatches(text, people)
  assert.deepEqual(matches.map(m => text.slice(m.start, m.end)), ['小林光', '小林'])
  assert.deepEqual(characterMatches('小林', people, true), [])
  assert.deepEqual(characterMatches('小林光', people, true).map(m => m.person.name), ['小林光'])
  assert.deepEqual(characterMatches('小林', people).map(m => m.person.name), ['小林'])
})

test('mention candidates filter normalized names and replace only the existing prefix', async () => {
  const { mentionCandidates, prefixMention } = await vite.ssrLoadModule('/src/features/worlds/work-chat-data.ts')
  const people = ['阿明', 'Anna Lee', '安娜'].map(name => ({ name }))
  assert.deepEqual(mentionCandidates(people, 'ＡＮＮ'), [people[1]])
  assert.deepEqual(mentionCandidates(people, ''), people)
  assert.deepEqual(mentionCandidates(people, '无名'), [])
  assert.equal(prefixMention('@Anna Lee 下一集呢？', '安娜', people), '@安娜 下一集呢？')
})

test('the share excerpt uses one paragraph and truncates at a grapheme boundary', async () => {
  const { shareExcerpt } = await vite.ssrLoadModule('/src/features/worlds/answer-share.tsx')
  assert.equal(shareExcerpt('  第一行\n第二行。\r\n \r\n下一段'), '第一行 第二行。')
  assert.equal(shareExcerpt('👩‍🚀甲乙丙', 3), '👩‍🚀甲…')
  assert.equal(shareExcerpt('甲乙丙', 3), '甲乙丙')
})

test('roleplay uses only the published scene entries for the requested character', async () => {
  const { roleplayEntries } = await vite.ssrLoadModule('/src/features/worlds/episode-roleplay.tsx')
  const entries = [{ id: 'one', characterName: '甲' }, { id: 'two', characterName: '乙' }]
  assert.deepEqual(roleplayEntries(entries, '甲'), [entries[0]])
  assert.deepEqual(roleplayEntries(entries, '丙'), [])
  assert.deepEqual(roleplayEntries(entries), entries)
})

test('chat cast leads with scene and episode characters, then fills eight unique published portraits', async () => {
  const { chatCast } = await vite.ssrLoadModule('/src/features/worlds/work-chat-data.ts')
  const people = Array.from({ length: 10 }, (_, i) => ({ slug: String(i), name: String(i), portrait: 'image-' + i }))
  const result = chatCast(people, [{ slug: '7', name: '7' }], ['7', '9'])
  assert.deepEqual(result.map(p => p.slug), ['7', '9', '0', '1', '2', '3', '4', '5'])
  assert.equal(result[0].portrait, 'image-7')
  assert.equal(chatCast(people.slice(0, 3), [], ['0']).length, 3)
})

test('optional dimensions require published material and eligible roleplay characters', async () => {
  const { topicGroups } = await vite.ssrLoadModule('/src/features/worlds/work-chat-data.ts')
  const model = { work: { title: '测试作品', origin: 'original' }, characters: [], storylines: [], scenes: [] }
  assert.deepEqual(topicGroups(model, 'work'), [])
  const person = { slug: 'cat', name: '猫猫', portrait: '/i/cat' }
  const withTopics = {
    ...model,
    work: { ...model.work, companion_topics: ['宫中的世界观设定最怪在哪？', '猫猫为什么死盯着试毒勺？', '和猫猫来一段同人对话'] },
    characters: [person],
    world_setting: '宫中',
  }
  const groups = topicGroups(withTopics, 'work', undefined, undefined, { fanNames: ['猫猫'] })
  assert.ok(groups.some(g => g.id === 'setting'))
  assert.ok(groups.find(g => g.id === 'fan').items.every(t => t.question.includes('猫猫')))
  assert.equal(groups.find(g => g.id === 'people').items[0].person, person)
  const noFan = topicGroups(withTopics, 'work', undefined, undefined, { fanNames: [] })
  assert.equal(noFan.find(g => g.id === 'fan'), undefined)
})

test('scoped topic suggestions omit other chapters, places, characters and broader editorial questions', async () => {
  const { topicGroups } = await vite.ssrLoadModule('/src/features/worlds/work-chat-data.ts')
  const chapter = { slug: 'one', title: '开场', episode: 1, intro: '猫猫进门', companion_topics: ['壬氏是谁？', '第 2 集有什么伏笔？', '第九集的线索是什么？', '别院有哪些细节？', '猫猫的动机是什么？'] }
  const next = { slug: 'two', title: '后续转折', episode: 2 }
  const scene = { slug: 's', title: '早饭', chapter_slug: 'one', place: '绿青馆' }
  const model = { work: { title: '剧', companion_topics: ['全作的结局是什么？'] }, chapters: [chapter, next], storylines: [],
    scenes: [scene, { title: '夜谈', place: '别院', chapter_slug: 'two' }], characters: ['猫猫','壬氏'].map(name => ({ name, slug: name })) }
  const chapterQuestions = topicGroups(model, 'chapter', chapter, scene, { fanNames: ['壬氏'] }).flatMap(g => g.items.map(i => i.question)).join(' ')
  assert.match(chapterQuestions, /猫猫的动机是什么/)
  assert.doesNotMatch(chapterQuestions, /壬氏|第 2 集|第九集|后续转折|别院|全作的结局/)
  const sceneGroups = topicGroups(model, 'scene', chapter, scene, { fanNames: ['壬氏'] })
  assert.deepEqual(sceneGroups, [])
})

test('credit errors link to membership and ordinary failures keep retry and edit actions', async () => {
  const { isCreditError, ReaderRequestError } = await vite.ssrLoadModule('/src/features/reader/account.ts')
  const { ChatComposer } = await vite.ssrLoadModule('/src/features/worlds/chat-composer.tsx')
  function render(status) {
    const creditsExhausted = isCreditError(new ReaderRequestError('error', status))
    return renderToStaticMarkup(createElement(ChatComposer, { controls: { creditsExhausted, error: 'error', mode: 'retry', draft: '' } }))
  }
  assert.match(render(402), /href="\/me#membership">升级账号/)
  assert.doesNotMatch(render(402), /重新发送|继续编辑/)
  assert.match(render(503), /重新发送.*继续编辑/)
})

test('source titles prefer editorial titles, assertion labels, linked chapter or scene, then kind', async () => {
  const { sourceTitle } = await vite.ssrLoadModule('/src/features/worlds/answer-research.tsx')
  const chapter = { slug: 'locusts', href: '/work/example/chapter/locusts', title: '蝗 · 全剧第 49 话' }
  const card = { kind: 'evidence', href: chapter.href + '#a', title: chapter.slug }
  assert.equal(sourceTitle({ ...card, title: '收成的变化' }, [chapter]), '收成的变化')
  assert.equal(sourceTitle({ ...card, kind: 'assertion', assertionType: 'fact' }, [chapter]), '剧情片段')
  assert.equal(sourceTitle(card, [chapter]), chapter.title)
  assert.equal(sourceTitle({ ...card, title: '' }, [], [chapter]), chapter.title)
  assert.equal(sourceTitle(card), '片段')
})

test('possessives and punctuation remain attached to the character chip', async () => {
  const { AnswerContent } = await vite.ssrLoadModule('/src/features/worlds/answer-research.tsx')
  const plain = renderToStaticMarkup(createElement(AnswerContent, {
    turn: { status: 'completed', answer: '猫猫的笔记' },
    people: [{ slug: 'maomao', name: '猫猫' }], linkTo: () => undefined,
  }))
  assert.ok(plain.includes('class="wc-entity-word"'))
  assert.doesNotMatch(plain, /wc-avatar|ui-entity-chip|<img/)
  assert.doesNotMatch(plain, /data-suffix/)
  for (const suffix of ["'s", '’s', ',', '.', ';', ':', '!', '?', ')', '、', '。', '，']) {
    const html = renderToStaticMarkup(createElement(AnswerContent, {
      turn: { status: 'completed', answer: 'Maomao' + suffix + ' next' },
      people: [{ slug: 'maomao', name: 'Maomao' }], linkTo: () => undefined,
    }))
    assert.ok(html.includes('class="wc-entity-word" data-suffix="true"'))
    assert.ok(html.includes('</button>' + suffix.replace("'", '&#x27;') + '</span> next'))
  }
})

test('role invitations keep the watched gate and only accept chapters in the current work', () => {
  const render = search => renderToStaticMarkup(createElement(WorkPage, { ...bebop.overview, search }))
  const query = '?explore=1&chapter=' + bebop.details[0].chapter.slug
  const landing = render(query + '&roleScene=scene-a&prompt=private-question')
  assert.match(landing, /conversation-landing/)
  assert.match(landing, /id="episode-roleplay"/)
  assert.doesNotMatch(landing, /private-question|<textarea/)
  assert.doesNotMatch(render(query + '&prompt=hello'), /conversation-landing/)
  assert.doesNotMatch(render('?explore=1&chapter=unknown&roleScene=scene-a'), /conversation-landing/)
  assert.match(render(query + '&utm_content=391f0012-e71d-49e8-a751-e3d2aa1af56e&prompt=真的吗'), /conversation-landing/)
  assert.match(render(query + '&roleCharacter=spike'), /conversation-landing/)
  assert.doesNotMatch(render(query + '&roleCharacter=spike&roleCharacter=faye'), /conversation-landing/)
  assert.match(render(query + '&utm_content=391f0012-e71d-49e8-a751-e3d2aa1af56e&prompt=猫猫，怎么了'), /conversation-landing/)
})

test('chapter conversations show work and episode instead of repeating the question', async () => {
  const { WorkChat } = await vite.ssrLoadModule('/src/features/worlds/work-chat.tsx')
  const chapter = { ...bebop.details[0].chapter, label: '第 9 集' }
  const html = renderToStaticMarkup(createElement(WorkChat, {
    world: bebop.overview, chapter, lockChapter: true, signedIn: true, loading: false,
    controls: { draft: '', mode: 'ready' }, linkTo: href => href,
    turns: [{ id: 'one', question: '哪里不对劲？', status: 'completed', answer: '看他手里。', chapter: chapter.slug }],
  }))
  assert.ok(html.includes('<small>第 9 集</small><strong>' + bebop.overview.work.title + '</strong>'))
  assert.doesNotMatch(html, /<strong>哪里不对劲？|wc-turn-meta|wc-trace-completed/)
})
