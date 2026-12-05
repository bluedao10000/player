import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { after, before, beforeEach, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const fixture = JSON.parse(await readFile(new URL('../../api/internal/service/knowledge/testdata/naruto-tv-2002.json', import.meta.url), 'utf8'))
const world = {
  work: { slug: fixture.world, title: fixture.title },
  completed_scope: { first: 1, last: 5, picks: [] },
  storylines: [{ slug: 'opening', chapters: fixture.episodes.map(ep => ({ slug: ep.slug, episode: ep.number, title: ep.title })) }],
  characters: fixture.people.map(({ slug, name }) => ({ slug, name })),
  scenes: fixture.episodes.map(ep => ({ slug: ep.sceneSlug, chapter_slug: ep.slug })),
}

const expected = [
  ['没看过火影，它大概讲了什么？', [1], ['鸣人', '火影', '护额']],
  ['鸣人为什么总是一个人？', [1], ['父母', '秋千']],
  ['忍者平时都在做些什么？', [1, 4], ['忍者学校', '演习场', '铃铛']],
  ['木叶村是个什么样的地方？', [1], ['忍者村', '火影', '忍者学校']],
  ['鸣人小时候经历过什么？', [1], ['分身', '水木', '封印之书']],
  ['为什么村里的人不太愿意接近鸣人？', [1], ['九尾', '封印', '村民']],
  ['鸣人的第一条护额，是谁给他的？', [1], ['伊鲁卡', '护额', '毕业']],
  ['鸣人是怎么认识木叶丸的？', [2], ['忍者登记', '木叶丸', '三代火影']],
  ['第七班是怎么组成的？', [3], ['鸣人', '佐助', '小樱', '卡卡西']],
  ['两枚铃铛的考验后来怎么样了？', [4, 5], ['铃铛', '木桩', '便当']],
]

let vite, getStoryGuide, nextStoryQuestions, answerMaterials, publishedStoryTransport, WorkPage
before(async () => {
  vite = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), configFile: false,
    server: { middlewareMode: true, hmr: false, ws: false, watch: null }, optimizeDeps: { noDiscovery: true } })
  ;({ getStoryGuide } = await vite.ssrLoadModule('/src/features/worlds/work-chat-data.ts'))
  ;({ nextStoryQuestions, answerMaterials } = await vite.ssrLoadModule('/src/features/worlds/answer-materials.ts'))
  ;({ WorkPage } = await vite.ssrLoadModule('/src/features/worlds/pages.tsx'))
  ;({ publishedStoryTransport } = await vite.ssrLoadModule('/src/features/worlds/work-chat-transport.ts'))
})
after(() => vite?.close())
beforeEach(t => { t.mock.method(globalThis, 'fetch', (url) => assert.fail(`unexpected request: ${url}`)) })

// Shape the repository's public seed content as the overview/child endpoints do.
async function fixtureWorld(slug, origin) {
  const seed = JSON.parse(await readFile(new URL(`../../api/internal/service/knowledge/worlddata/${slug}.json`, import.meta.url), 'utf8'))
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
const bebop = await fixtureWorld('cowboy-bebop-tv', 'external'), tide = await fixtureWorld('tidepost', 'original')
const allQuestions = world => getStoryGuide(world).groups.flatMap(g => g.questions)

function serve(overview, resource, slug, body, status = 200) {
  globalThis.fetch.mock.mockImplementation(url => {
    assert.equal(new URL(url).pathname, `/api/v1/knowledge/worlds/${overview.work.slug}/${resource}/${slug}`)
    return Response.json(body, { status })
  })
}

function ask(question, overview = world, previous = []) {
  return publishedStoryTransport.send(overview, [...previous, { question }], new AbortController().signal)
}

function checkFallback(answer) {
  assert.ok(answer.paragraphs.length)
  assert.deepEqual(answer.context.chapterSlugs, [])
  assert.deepEqual(answer.context.characterSlugs, [])
  assert.deepEqual(answer.context.sceneSlugs, [])
}

test('SSR uses the same workspace for curated, original, series and film editions without loading details', () => {
  const model = { ...world, work: { ...world.work, href: '/work/naruto-tv-2002' },
    storylines: [{ slug: 'opening', title: '开篇', chapters: [{ slug: 'enter-naruto', title: '毕业考试', href: '/work/naruto-tv-2002/chapter/enter-naruto' }] }],
    characters: [{ slug: 'naruto', name: '鸣人', href: '/work/naruto-tv-2002/character/naruto' }], scenes: [] }
  const html = renderToStaticMarkup(createElement(WorkPage, { ...model, search: '?explore=1' }))
  assert.equal(html.match(/<textarea\b/g)?.length, 1)
  assert.ok(html.includes('忍者学校的毕业考试') && html.includes('鸣人的第一条护额，是谁给他的？'))
  assert.ok(html.includes('href="/work/naruto-tv-2002/chapter/enter-naruto?explore=1"'))
  assert.ok(html.includes('href="/work/naruto-tv-2002/character/naruto?explore=1"'))
  for (const overview of [bebop.overview, tide.overview, { ...model, work: { ...model.work, slug: 'another', format: 'film' } }]) {
    const guide = getStoryGuide(overview), page = renderToStaticMarkup(createElement(WorkPage, { ...overview, search: '?explore=1' }))
    assert.equal(page.match(/<textarea\b/g)?.length, 1)
    assert.ok(page.includes(guide.opening.question) && page.includes('想聊哪段剧情，或者哪个角色？'))
    assert.doesNotMatch(page, /预写故事/)
  }
  assert.equal(globalThis.fetch.mock.callCount(), 0)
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

test('the opening places three direct questions after the composer and offers another batch', async () => {
  const html = renderToStaticMarkup(createElement(WorkPage, { ...world, search: '?explore=1' }))
  const opening = html.match(/<div class="wc-welcome">([\s\S]*?)<\/div>/)?.[1]
  assert.ok(opening)
  assert.match(opening, /毕业考试/)
  assert.match(opening, /分身/)
  const primary = expected[6][0]
  const shortcuts = html.match(/<nav class="wc-shortcuts"[^>]*>([\s\S]*?)<\/nav>/)?.[1]
  assert.ok(shortcuts && html.indexOf('<textarea') < html.indexOf(shortcuts))
  const direct = expected.map(([q]) => q).filter(q => shortcuts.includes(q))
  assert.equal(direct.length, 3)
  assert.ok(direct.includes(primary))
  assert.ok(shortcuts.includes('换一组'))
  assert.deepEqual(getStoryGuide(world).positions.get(primary), { chapter: 'enter-naruto', scene: '' })
  const first = await ask(primary)
  assert.deepEqual(first.context.chapterSlugs, ['enter-naruto'])
  assert.deepEqual(first.followUps, ['鸣人为什么总是一个人？'])
  const next = await ask(first.followUps[0], world, [{ question: primary, answer: first }])
  assert.ok(next.paragraphs.join('').includes('秋千'))
  assert.ok(!next.followUps.includes(primary))
})

test('the first submission immediately replaces shortcuts with a reply composer and one message', async () => {
  const { WorkChat } = await vite.ssrLoadModule('/src/features/worlds/work-chat.tsx')
  const question = { id: 'first', chapter: 'asteroid-blues', scene: '', question: '两人去了哪里？' }
  const props = { world: bebop.overview, linkTo: href => href, signedIn: true, loading: false,
    controls: { draft: question.question, mode: 'sending', busy: true, error: '' } }
  for (const turns of [[], [{ ...question, status: 'running', cards: [] }]]) {
    const html = renderToStaticMarkup(createElement(WorkChat, { ...props, turns, pending: question }))
    assert.equal((html.match(/class="wc-user"/g) ?? []).length, 1)
    assert.equal((html.match(/<textarea/g) ?? []).length, 1)
    assert.match(html, /placeholder="接着聊点什么…"/)
    assert.doesNotMatch(html, /class="wc-shortcuts"|class="wc-welcome"/)
    assert.match(html, turns.length ? /正在理解问题/ : /正在发送/)
    if (turns.length) assert.match(html, /思路与查证/)
  }
})

test('the reference shelf keeps the version and actual opening cast visible, and the synopsis available on demand', () => {
  const characters = ['iruka', 'kakashi', 'naruto'].map(slug => ({ ...world.characters.find(p => p.slug === slug), href: `/work/naruto-tv-2002/character/${slug}` }))
  const model = { ...world, characters, world_setting: '木叶的历代火影',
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
  assert.ok(materials.includes(model.world_setting))
  assert.doesNotMatch(sidebar, /第七班的结成经过/)
})

test('the guide presents the ten questions in the requested groups', () => {
  const guide = getStoryGuide(world)
  assert.deepEqual(guide.groups.map(g => [g.title, g.questions.length]), [
    ['第一次认识火影', 4], ['先认识鸣人', 3], ['跟着剧情往下看', 3],
  ])
  assert.deepEqual(guide.groups.flatMap(g => g.questions), expected.map(([question]) => question))
  const noOpening = { ...world, completed_scope: { first: 2, last: 2, picks: [] } }
  assert.equal(getStoryGuide(noOpening).opening.question, expected[7][0])
  assert.deepEqual(allQuestions(noOpening), [expected[7][0]])
  assert.equal(getStoryGuide({ ...world, storylines: [] }).opening.question, null)
})

test('each question has its own answer, with references to the relevant episodes', async t => {
  const fetch = globalThis.fetch
  const titles = await Promise.all(expected.map(async ([question, numbers, content]) => {
    const answer = await ask(question)
    const episodes = fixture.episodes.filter(ep => numbers.includes(ep.number))
    const story = answer.paragraphs.join('')
    for (const fact of content) assert.ok(story.includes(fact), `${question} 缺少剧情事实 ${fact}`)
    assert.deepEqual(answer.context.chapterSlugs, episodes.map(ep => ep.slug))
    for (const slug of answer.context.characterSlugs) assert.ok(episodes.some(ep => ep.people.some(p => p.slug === slug)))
    for (const slug of answer.context.sceneSlugs) assert.ok(episodes.some(ep => ep.sceneSlug === slug))
    assert.ok(answer.followUps.length)
    for (const followUp of answer.followUps) {
      assert.notEqual(followUp, question)
      assert.ok(expected.some(([q]) => q === followUp))
    }
    return answer.title
  }))
  assert.equal(new Set(titles).size, expected.length)
  assert.equal(fetch.mock.callCount(), 0)
})

test('a missing source chapter suppresses every answer that needs it', async () => {
  await Promise.all(expected.flatMap(([question, numbers]) => numbers.map(async missing => {
    const overview = { ...world, storylines: [{ chapters: world.storylines[0].chapters.filter(c => c.episode !== missing) }] }
    const answer = await ask(question, overview)
    checkFallback(answer)
    await Promise.all(answer.followUps.map(async followUp => {
      const next = await ask(followUp, overview, [{ question, answer }])
      assert.ok(next.context.chapterSlugs.length)
    }))
  })))
})

test('both the scope and episode identity must agree with the chapter', async () => {
  const question = expected.at(-1)[0]
  const chapters = world.storylines[0].chapters.map(c => c.episode === 5 ? { ...c, episode: 6 } : c)
  const [outsideScope, wrongEpisode, noScope] = await Promise.all([
    ask(question, { ...world, completed_scope: { first: 1, last: 4, picks: [] } }),
    ask(question, { ...world, storylines: [{ chapters }] }),
    ask(question, { ...world, completed_scope: null }),
  ])
  checkFallback(outsideScope)
  checkFallback(wrongEpisode)
  assert.deepEqual(noScope.context.chapterSlugs, ['survival-test', 'kakashis-decision'])
})

test('a scene must belong to its specific chapter and a character must exist in this world', async () => {
  const answer = await ask(expected.at(-1)[0], { ...world, characters: world.characters.filter(p => p.slug === 'kakashi'),
    scenes: world.scenes.map(s => s.slug === 'shared-lunch' ? { ...s, chapter_slug: 'survival-test' } : s) })
  assert.deepEqual(answer.context.characterSlugs, ['kakashi'])
  assert.deepEqual(answer.context.sceneSlugs, ['two-bells'])
})

test('the newest question selects the intent, with punctuation and known paraphrases accepted', async () => {
  const question = expected[7][0]
  const [canonical, paraphrase, unrelated, anotherWork] = await Promise.all([
    ask(question), ask('  鸣人和木叶丸是怎么认识的? ', world, [{ question: expected[1][0] }]),
    ask('鸣人和木叶丸后来谁当上了火影？', world, [{ question }]),
    ask(question, { ...world, work: { slug: 'another-world' } }),
  ])
  assert.equal(paraphrase.title, canonical.title)
  checkFallback(unrelated)
  checkFallback(anotherWork)
  assert.ok(anotherWork.followUps.every(q => !expected.some(([question]) => q === question)))
})

test('a request is pending until delivery and can be cancelled independently', async () => {
  const controller = new AbortController()
  const history = [{ question: getStoryGuide(bebop.overview).opening.question }]
  let release
  globalThis.fetch.mock.mockImplementation(() => new Promise(resolve => { release = resolve }))
  const pending = publishedStoryTransport.send(bebop.overview, history, controller.signal)
  const other = ask(expected[7][0])
  controller.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  release(Response.json(bebop.details[0]))
  await assert.rejects(publishedStoryTransport.send(bebop.overview, history, controller.signal), { name: 'AbortError' })
  assert.deepEqual((await other).context.chapterSlugs, ['konohamaru'])
})

test('series and original guides open on the chapter intro and answer from real reading paragraphs', async () => {
  for (const { overview, details: [first] } of [bebop, tide]) {
    const guide = getStoryGuide(overview)
    assert.deepEqual([guide.opening.title, guide.opening.text], [first.chapter.title, first.chapter.intro])
    serve(overview, 'chapters', first.chapter.slug, { ...first, research: { paragraphs: [{ text: '草稿' }] } })
    const answer = await ask(guide.opening.question, overview)
    assert.deepEqual(answer.paragraphs, first.blocks.slice(0, 2).map(b => b.text))
    assert.deepEqual(answer.context.chapterSlugs, [first.chapter.slug])
    assert.equal(answer.followUps.length, 1)
    const person = overview.characters.find(p => answer.followUps[0].includes(p.name))
    assert.ok(person && answer.context.characterSlugs.includes(person.slug))
    serve(overview, 'characters', person.slug, { work: overview.work, character: person, appearances: [first.chapter,
      { ...first.chapter, slug: 'not-in-this-edition' }, { ...overview.storylines[0].chapters[1], episode: 999 }], intro: person.role })
    const next = await ask(answer.followUps[0], overview, [{ question: guide.opening.question, answer }])
    assert.deepEqual(next.context.chapterSlugs, [first.chapter.slug])
    assert.deepEqual(next.context.characterSlugs, [person.slug])
    assert.ok(next.paragraphs.includes(person.role))
    assert.ok(!next.followUps.includes(guide.opening.question))
  }
})

test('film opening uses the full-film chapter rather than the first (possibly final) scene', async () => {
  const work = { ...bebop.overview.work, slug: 'film', title: '电影样本', format: 'film' }
  const chapter = { ...bebop.details[0].chapter, slug: 'whole-film', title: '电影样本 · 全片导读', label: '全片', intro: '全片的故事介绍。' }
  const overview = { ...bebop.overview, work, storylines: [{ chapters: [chapter] }], scenes: [
    { slug: 'finale', chapter_slug: chapter.slug, title: '片尾告别', place: '站台' }], characters: [] }
  const guide = getStoryGuide(overview)
  assert.equal(guide.opening.text, chapter.intro)
  assert.equal(guide.opening.question, '电影开场讲了什么？')
  serve(overview, 'chapters', chapter.slug, { ...bebop.details[0], work, chapter,
    reader_passages: [{ text: chapter.intro, anchors: [] }, { text: '首段正文。', anchors: [] }], blocks: [{ text: '并非定稿' }] })
  const answer = await ask(guide.opening.question, overview)
  assert.deepEqual(answer.paragraphs, ['首段正文。'])
  assert.deepEqual(answer.context.sceneSlugs, [])
  const next = await ask(answer.followUps[0], overview, [{ question: guide.opening.question, answer }])
  assert.deepEqual(next.context.sceneSlugs, ['finale'])
  assert.ok(next.paragraphs.join('').includes('站台'))
})

test('generic guide reads published chapters outside the illustrated range', async () => {
  const overview = { ...bebop.overview, completed_scope: { first: 5, last: 7, picks: [] } }
  const first = bebop.details[0]
  serve(overview, 'chapters', first.chapter.slug, first)
  assert.deepEqual((await ask(getStoryGuide(overview).opening.question, overview)).context.chapterSlugs, [first.chapter.slug])
})

test('missing, withdrawn and cross-edition details never expose research or raw substitutes', async () => {
  for (const { overview, details: [page] } of [bebop, tide]) {
    const guide = getStoryGuide(overview)
    const cases = [{ reader_passages: [] }, { work: { ...page.work, slug: 'other-work' } },
      { work: { ...page.work, revision: page.work.revision + 1 } }, { work: { ...page.work, work_id: 'other-id' } },
      { chapter: { ...page.chapter, slug: 'other-chapter' } }, { chapter: { ...page.chapter, episode: 999 } }]
    if (overview.work.origin === 'external') cases.push({ reader_passages: null }, { reader_passages: undefined })
    for (const patch of cases) {
      serve(overview, 'chapters', page.chapter.slug, { ...page, blocks: [{ text: '不得展示', anchors: [] }],
        research: { paragraphs: [{ text: '不得展示' }] }, ...patch })
      const answer = await ask(guide.opening.question, overview)
      checkFallback(answer)
      assert.doesNotMatch(answer.paragraphs.join(''), /不得展示/)
    }
    serve(overview, 'chapters', page.chapter.slug, {}, 404)
    checkFallback(await ask(guide.opening.question, overview))
    globalThis.fetch.mock.mockImplementation(() => Promise.reject(new TypeError('offline')))
    await assert.rejects(ask(guide.opening.question, overview), /offline/)
  }
})

test('ambiguous names or chapter titles do not silently select someone else', async () => {
  const page = bebop.details[0], work = page.work
  const characters = ['one', 'two'].map(slug => ({ slug, name: '同名', role: '领航员' }))
  const chapters = ['one', 'two', 'three'].map((slug, i) => ({ ...page.chapter, slug, episode: i + 1, label: '同一标签' }))
  const overview = { ...bebop.overview, work, storylines: [{ chapters }, { chapters: [chapters[0]] }], characters, scenes: [] }
  const all = allQuestions(overview)
  assert.equal(all.length, new Set(all).size)
  checkFallback(await ask('同名是什么来头？', overview))
  const personQuestions = all.filter(q => q.startsWith('同名'))
  assert.equal(personQuestions.length, characters.length)
  for (const [i, q] of personQuestions.entries()) {
    const person = characters[i]
    serve(overview, 'characters', person.slug, { character: person, work, intro: '角色资料', appearances: [] })
    assert.deepEqual((await ask(q, overview)).context.characterSlugs, [person.slug])
    for (const incorrect of [{ character: characters[1-i], work }, { character: person, work: { ...work, revision: 0 } }]) {
      serve(overview, 'characters', person.slug, { ...incorrect, intro: '别人的资料', appearances: [] })
      checkFallback(await ask(q, overview))
    }
  }
  const questions = getStoryGuide(overview).groups[0].questions
  assert.equal(questions.length, 3)
  for (const [i, q] of questions.entries()) {
    serve(overview, 'chapters', chapters[i].slug, { ...page, chapter: chapters[i] })
    assert.deepEqual((await ask(q, overview)).context.chapterSlugs, [chapters[i].slug])
  }
})

test('incomplete world fixtures have no composer; published empty worlds can ask without invented topics', async () => {
  const empty = { ...bebop.overview, work: { ...bebop.overview.work, intro: '' }, storylines: [], characters: [], scenes: [] }
  const guide = getStoryGuide(empty)
  assert.equal(guide.opening.question, null)
  assert.deepEqual(guide.groups, [])
  assert.deepEqual((await ask('随便的问题', empty)).followUps, [])
  assert.doesNotMatch(renderToStaticMarkup(createElement(WorkPage, { ...empty, search: '?explore=1' })), /<textarea\b|更多问题/)
  const published = { ...empty, work: { ...empty.work, work_id: 'c2cd141e-43ac-4130-804d-afcfb7f07d15' } }
  const markup = renderToStaticMarkup(createElement(WorkPage, { ...published, search: '?explore=1' }))
  assert.equal((markup.match(/<textarea\b/g) ?? []).length, 1)
  assert.match(markup, /角色、剧情或设定都可以直接聊/)
  assert.doesNotMatch(markup, /aria-label="快捷提问"|可聊 0 篇/)
  const invalid = { ...published, work: { ...published.work, slug: 'missing/edition' } }
  assert.doesNotMatch(renderToStaticMarkup(createElement(WorkPage, { ...invalid, search: '?explore=1' })), /<textarea\b/)
  const isolated = { ...empty, world_setting: '公开的世界设定。' }, single = getStoryGuide(isolated)
  const answer = await ask(single.opening.question, isolated)
  assert.notEqual(single.opening.text, isolated.world_setting)
  assert.deepEqual(answer.paragraphs, [isolated.world_setting])
  assert.deepEqual(answer.followUps, [])
  assert.equal(globalThis.fetch.mock.callCount(), 0)
})

test('a follow-up uses the latest cited scene or character without repeating an earlier question', () => {
  const { overview } = bebop
  const scene = overview.scenes[0], person = overview.characters[0]
  const turn = { revision: overview.work.revision, answer: '', status: 'completed', question: '他们去了哪里？', chapter: scene.chapter_slug, scene: scene.slug,
    cards: [{ kind: 'scene', href: scene.href }, { kind: 'character', href: person.href }] }
  const follow = nextStoryQuestions(overview, [turn])
  assert.ok(follow[0].includes(scene.title))
  const withFollow = [turn, { ...turn, question: follow[0] }]
  assert.ok(nextStoryQuestions(overview, withFollow)[0].includes(person.name))
  const chapter = overview.storylines[0].chapters.find(c => c.slug === turn.chapter)
  const passageOnly = { ...turn, cards: [{ kind: 'evidence', href: chapter.href + '#reading-first' }] }
  assert.ok(nextStoryQuestions(overview, [passageOnly])[0].includes(chapter.title))
  for (const patch of [{ cards: [] }, { status: 'running' }, { cards: [{ kind: 'scene', href: '/another-work' }] }])
    assert.deepEqual(nextStoryQuestions(overview, [{ ...turn, ...patch }]), [])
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
  assert.doesNotMatch(body, /候选资料页|先前查找的词/)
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

test('the selected scene offers only questions about this scene and the overview return preserves its position', async () => {
  const { WorkChat } = await vite.ssrLoadModule('/src/features/worlds/work-chat.tsx')
  const world = bebop.overview, chapter = world.storylines[0].chapters[0], scene = world.scenes[0]
  const html = renderToStaticMarkup(createElement(WorkChat, { world, chapter, scene, turns: [], signedIn: true,
    linkTo: href => href, loading: false, controls: { draft: '', mode: 'ready' } }))
  const welcome = html.match(/class="wc-welcome">([\s\S]*?)<\/div>/)[1]
  const shortcuts = html.match(/<nav class="wc-shortcuts"[^>]*>([\s\S]*?)<\/nav>/)[1]
  assert.ok(welcome.includes(scene.title))
  assert.match(shortcuts, /这场戏里最值得注意的细节/)
  assert.doesNotMatch(shortcuts, /换一组|第 2 集/)
  assert.ok(html.includes('chapter=' + chapter.slug + '&amp;scene=' + scene.slug + '#current-scene'))
})

test('spoiler-protected gap replies render an explicit callout with a one-click allow-spoilers action', async () => {
  const { WorkChat } = await vite.ssrLoadModule('/src/features/worlds/work-chat.tsx')
  const gapTurn = {
    id: 'gap-1',
    question: '故事的背景设定是怎样的？',
    chapter: 'asteroid-blues',
    scene: '',
    status: 'completed',
    answerStatus: 'gap',
    answer: '你目前看到的进度里，还没讲到这一块。',
    cards: [],
  }
  const html = renderToStaticMarkup(createElement(WorkChat, {
    world: bebop.overview,
    chapter: bebop.overview.storylines[0].chapters[0],
    turns: [gapTurn],
    signedIn: true,
    linkTo: href => href,
    loading: false,
    controls: { draft: '', mode: 'ready' },
  }))
  assert.match(html, /class="[^"]*\bwc-gap-card\b/)
  assert.match(html, /防剧透保护/)
  assert.match(html, /允许剧透重答/)
  assert.match(html, /其他方式/)
  assert.match(html, /class="wc-spoiler-toggle"/)
  assert.match(html, /class="wc-center-bar"/)
  assert.doesNotMatch(html, /class="wc-head"/)
})

test('Go gap outcomes follow the answer and offer only their own actions', async () => {
  const { WorkChat } = await vite.ssrLoadModule('/src/features/worlds/work-chat.tsx')
  const chapter = bebop.overview.storylines[0].chapters[0]
  const outcomes = [
    ['spoiler_blocked', '放开剧透'],
    ['scope_consent_required', '放开范围并查证'],
    ['no_evidence', null],
  ]
  for (const [outcome, button] of outcomes) {
    const answer = '我翻了翻，这一处还真没细讲。'
    const html = renderToStaticMarkup(createElement(WorkChat, {
      world: bebop.overview, chapter, signedIn: true, linkTo: href => href, loading: false,
      turns: [{
        id: outcome, question: '这一幕怎么回事？', chapter: chapter.slug, scene: '',
        status: 'completed', answer, answerStatus: 'gap', outcome, streamVersion: 1, cards: [],
      }],
      controls: { draft: '', mode: 'ready' },
    }))
    const turn = html.match(/<article class="wc-turn">([\s\S]*?)<\/article>/)[1]
    assert.ok(turn.indexOf(answer) >= 0)
    if (button) {
      assert.ok(turn.indexOf(button) > turn.indexOf(answer))
      assert.doesNotMatch(turn, /第 2 集|Stray Dog Strut|允许剧透重答/)
    } else {
      assert.doesNotMatch(turn, /也可以挑个镜头|wc-gap-card|放开剧透|放开范围并查证|允许剧透重答/)
    }
  }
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
  assert.match(html, /aria-label="接着聊"[\s\S]*阿西莫夫为什么盯着药瓶/)
  assert.doesNotMatch(html, /旧问题不该露出来/)
  assert.match(html, /这回没聊完。[\s\S]*再试一次/)
})
