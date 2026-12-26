import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const vite = await createServer({
  root: fileURLToPath(new URL('..', import.meta.url)), configFile: false,
  server: { middlewareMode: true, ws: false, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true },
})
test.after(() => vite.close())
const { landing } = await vite.ssrLoadModule('/src/features/seo/landing.server.ts')
const { episodeRoleplayTarget, sharedRoleplayHref } = await vite.ssrLoadModule('/src/features/worlds/episode-roleplay-links.ts')
const { readRoleplayWorkContext } = await vite.ssrLoadModule('/src/features/worlds/episode-roleplay-context.ts')
const { roleplaySession, SceneChat } = await vite.ssrLoadModule('/src/features/worlds/episode-roleplay.tsx')
const parse = value => episodeRoleplayTarget(new URLSearchParams(value))

test('chapter links distinguish episode, character and exact scene scopes', () => {
  assert.deepEqual(parse('roleplay=1'), { kind: 'episode', revision: undefined })
  assert.deepEqual(parse('roleplay=1&latestRevision=7'), { kind: 'episode', revision: 7 })
  assert.deepEqual(parse('roleplay=1&latestRevision=7&roleCharacter=yuki'),
    { kind: 'character', revision: 7, character: 'yuki' })
  assert.deepEqual(parse('roleplay=1&latestRevision=7&roleScene=gate&roleCharacter=yuki'),
    { kind: 'scene', revision: 7, scene: 'gate', character: 'yuki' })
  assert.equal(sharedRoleplayHref('serial', 'four', 7, 'gate', 'yuki'),
    'https://www.folio.example/work/serial/chapter/four?roleplay=1&latestRevision=7&roleScene=gate&roleCharacter=yuki#episode-roleplay')
  assert.equal(sharedRoleplayHref('serial', 'four', 7, 'gate', undefined), undefined)
  for (const query of [
    'roleplay=1&latestRevision=7&roleScene=gate',
    'roleplay=1&roleScene=gate&roleCharacter=yuki',
    'roleplay=1&latestRevision=7&roleScene=&roleCharacter=yuki',
    'roleplay=1&latestRevision=7&roleCharacter=%20yuki',
    'roleplay=1&latestRevision=7&roleCharacter=yuki&roleCharacter=yuki',
    'roleplay=1&latestRevision=7&roleScene=gate&roleScene=gate&roleCharacter=yuki',
    'roleplay=1&latestRevision=7&latestRevision=7&roleScene=gate&roleCharacter=yuki',
    'roleplay=1&roleplay=1&latestRevision=7&roleScene=gate&roleCharacter=yuki',
    'roleplay=1&latestRevision=7&roleScene=gate%2Ftwo&roleCharacter=yuki',
    'roleplay=1&latestRevision=7e0&roleCharacter=yuki',
    'roleplay=1&latestRevision=0&roleCharacter=yuki',
    'roleplay=1&latestRevision=9007199254740992&roleCharacter=yuki',
    'roleplay=0&latestRevision=7&roleScene=gate&roleCharacter=yuki',
  ]) assert.deepEqual(parse(query), { kind: 'invalid' }, query)
})

test('exact scene landings use public status and published work context', async t => {
  const logged = []
  t.mock.method(globalThis, 'fetch', async target => {
    const url = new URL(target)
    logged.push(url.pathname)
    assert.equal(url.search, '')
    if (url.pathname.startsWith('/api/v1/knowledge/worlds/')) {
      const work = url.pathname.split('/').at(-1)
      return Response.json({
        work: { slug: work, title: '公开作品名', hero_asset_key: '/i/' + 'a'.repeat(64) },
        chapters: [{
          slug: 'one', episode: 1, href: '/work/' + work + '/chapter/one', title: '此前的剧情标题', intro: '不应展示的剧情',
        }, { slug: 'five', episode: 5, href: '/work/' + work + '/chapter/five', title: '以后才播出的剧情' }],
      })
    }
    return Response.json({ title: '公开分集名', episode: 4, status: 'aired', revision: 7,
      entries: [{ opening: '隐藏的场景开场', characterName: '隐藏的名称' }], prompt: '未确认前隐藏的提示' })
  })
  const path = '/work/serial/chapter/four'
  const exact = '&roleScene=gate&roleCharacter=yuki'
  const run = async (chapter, query) => {
    const response = await landing(new URL('https://reader.example' + chapter + '?' + query))
    assert.equal(response.headers.get('X-Robots-Tag'), 'noindex')
    return response.text()
  }
  const current = await run(path, 'roleplay=1&latestRevision=7' + exact)
  assert.match(current, /公开作品名/)
  assert.match(current, /href="\/work\/serial\/chapter\/one">第 1 集/)
  assert.match(current, /<img[^>]*aaaaaaaa/)
  assert.doesNotMatch(current, /隐藏的场景开场|隐藏的名称|未确认前隐藏的提示|不应展示的剧情|以后才播出的剧情|此前的剧情标题|选择本集场景/)
  const stale = await run(path, 'roleplay=1&latestRevision=6' + exact)
  assert.match(stale, /指向的版本已更新/)
  assert.match(stale, /href="\/work\/serial\/chapter\/four\?roleplay=1#episode-roleplay">选择本集场景/)
  assert.match(stale, /href="\/work\/serial">查看作品/)
  assert.match(await run(path, 'roleplay=1&latestRevision=7&roleScene=gate'), /角色链接不完整/)
  assert.deepEqual(logged, [
    '/api/v1/reader/roleplay/serial/four/status',
    '/api/v1/knowledge/worlds/serial',
    '/api/v1/reader/roleplay/serial/four/status',
    '/api/v1/knowledge/worlds/serial',
  ])
})

test('a work hero pulled from episode art stays out of the gate even without a chapter image', async t => {
  const chapter = { slug: 'one', episode: 1, href: '/work/serial/chapter/one', image: null }
  t.mock.method(globalThis, 'fetch', async target => {
    assert.equal(new URL(target).pathname, '/api/v1/knowledge/worlds/serial')
    return Response.json({
      work: { slug: 'serial', title: '作品名', hero_asset_key: '/art/episode-scenes/' + 'a'.repeat(64) + '.jpg' },
      chapters: [chapter, { slug: 'two', episode: 2, href: '/work/serial/chapter/two' }],
    })
  })
  assert.deepEqual(await readRoleplayWorkContext('serial', 'one', 1), { title: '作品名', cover: undefined, earlier: [] })
})

test('character SSR only links aired episodes with a public availability match', async t => {
  const work = { slug: 'serial', href: '/work/serial', title: '候车厅' }
  const character = { slug: 'yuki', href: work.href + '/character/yuki', name: '小雪', role: '乘客' }
  const chapters = ['has-role', 'other-cast', 'unreleased'].map(slug => ({ slug, href: work.href + '/chapter/' + slug, title: slug }))
  const lookedUp = []
  t.mock.method(globalThis, 'fetch', async target => {
    const url = new URL(target)
    if (url.pathname === '/api/v1/knowledge/worlds/serial/characters/yuki') {
      return Response.json({ work, character, appearances: chapters, scene_previews: [], intro: null })
    }
    const [chapter, endpoint] = url.pathname.split('/').slice(-2)
    assert.equal(endpoint, 'status')
    assert.equal(url.search, '?character=yuki')
    lookedUp.push(chapter)
    return Response.json({ episode: 2, status: chapter === 'unreleased' ? 'scheduled' : 'aired',
      characterAvailable: chapter !== 'other-cast', revision: 7, prompt: 'SSR 必须隐藏的提示' })
  })
  const response = await landing(new URL('https://reader.example' + character.href))
  assert.equal(response.status, 200)
  const html = await response.text()
  const links = /(<section><h2>和小雪聊聊.*?<\/section>)/s.exec(html)?.[1]
  assert.match(links, /has-role\?roleplay=1&amp;latestRevision=7&amp;roleCharacter=yuki#episode-roleplay/)
  assert.doesNotMatch(links, /other-cast|unreleased|roleScene/)
  assert.doesNotMatch(html, /SSR 必须隐藏的提示/)
  assert.deepEqual(lookedUp.sort(), ['has-role', 'other-cast', 'unreleased'])
})

test('resolveCharacterRoleplay finds Ops cast-* scenes across recent work chapters', async t => {
  const { resolveCharacterRoleplay } = await vite.ssrLoadModule('/src/features/worlds/roleplay-status.ts')
  const { castAliasForName } = await vite.ssrLoadModule('/src/features/worlds/roleplay-cast.ts')
  const maomao = { slug: 'maomao', name: '猫猫' }
  const alias = castAliasForName(maomao.name)
  const seen = []
  t.mock.method(globalThis, 'fetch', async target => {
    const url = new URL(target)
    seen.push(url.pathname + url.search)
    if (url.pathname === '/api/v1/knowledge/worlds/apothecary') {
      return Response.json({
        work: { slug: 'apothecary', href: '/work/apothecary', title: '药屋' },
        chapters: [
          { slug: 'ep-9', episode: 9, href: '/work/apothecary/chapter/ep-9', title: '第9集' },
          { slug: 'ep-12', episode: 12, href: '/work/apothecary/chapter/ep-12', title: '第12集' },
        ],
        characters: [maomao],
        storylines: [],
        scenes: [],
      })
    }
    if (url.pathname.endsWith('/ep-12/status')) {
      return Response.json({ episode: 12, status: 'aired', revision: 3, characters: [alias] })
    }
    return Response.json({ episode: 9, status: 'aired', revision: 2, characters: ['maomao'] })
  })
  const result = await resolveCharacterRoleplay('apothecary', maomao, [
    { slug: 'ep-9', episode: 9, href: '/work/apothecary/chapter/ep-9', title: '第9集' },
  ])
  assert.deepEqual(result, {
    href: `/work/apothecary/chapter/ep-12?roleplay=1&latestRevision=3&roleCharacter=${alias}#episode-roleplay`,
    episode: 12,
  })
  assert.ok(seen.some(item => item.includes(`characters=maomao%2C${alias}`)))
})

const portrait = '/i/' + 'c'.repeat(64)
const variant = '/i/' + 'd'.repeat(64)
const scene = { id: 'station', character: 'yuki', characterName: '小雪', label: '末班车', prompt: '你在等谁？',
  moodPortraits: { wavering: variant } }
const turn = { id: '1', mode: 'acting', text: '哪班车？', answer: '末班。' }
const room = (turns, entry = scene) => ({ id: 'test', revisionChanged: false, entry, state: { mode: 'acting', turns } })

test('roleplay accepts old replies and optional performance fields, rejecting invalid values', () => {
  assert.ok(roleplaySession(room([turn], { ...scene, moodPortraits: undefined })))
  for (const mood of ['calm', 'guarded', 'wavering', 'flustered', 'warm', 'sharp']) {
    assert.ok(roleplaySession(room([{ ...turn, mood, cue: '手指按住车票', stage: 'guarded' }])))
  }
  for (const patch of [{ mood: 'tense' }, { mood: 'constructor' }, { stage: 'opened' }, { cue: [] }]) {
    assert.equal(roleplaySession(room([{ ...turn, ...patch }])), false)
  }
  for (const moodPortraits of [[], null, { wavering: 1 }, { tense: portrait }]) {
    assert.equal(roleplaySession(room([turn], { ...scene, moodPortraits })), false)
  }
})

test('roleplay speakers use character art, quiet cues and one milestone per promotion', () => {
  const render = (turns, characters = []) => {
    const current = room(turns)
    assert.ok(roleplaySession(current))
    const html = renderToStaticMarkup(createElement(SceneChat, {
      scene, current, reply: { message: '' }, storage: '', work: 'serial', chapter: 'four',
      placement: { world: { work: {}, characters } },
    }))
    return html.split('role="log"')[1].split('<form')[0]
  }
  const cast = [{ slug: 'yuki', name: '雪', portrait }]
  const html = render([turn, { ...turn, id: '2', mood: 'guarded', stage: 'guarded' },
    { ...turn, id: '3', mood: 'wavering', stage: 'wavering', cue: '指尖按住车票', answer: '我再等会儿。' },
    { ...turn, id: '4', mood: 'calm', stage: 'wavering', cue: '  ' },
    { ...turn, id: '5', mood: 'warm', stage: 'open' }, { ...turn, id: '6', stage: 'open' }], cast)
  assert.equal(html.match(/class="wc-avatar"/g).length, 6)
  assert.equal(html.match(/<img /g).length, 6)
  assert.equal(html.match(new RegExp('src="[^"]*' + portrait, 'g')).length, 5)
  assert.equal(html.match(new RegExp('src="[^"]*' + variant, 'g')).length, 1)
  assert.match(html, /✦ 态度松动.*data-mood="wavering".*动摇.*指尖按住车票.*我再等会儿。/)
  assert.match(html, /✦ 卸下心防.*柔和/)
  assert.equal(html.match(/scene-milestone/g).length, 2)
  assert.equal(html.match(/scene-cue/g).length, 1)
  assert.equal(html.match(/conversation-mood/g).length, 3)
  const legacy = render([turn, { ...turn, id: '2', stage: 'open' }])
  assert.match(legacy, /wc-avatar[^>]*>小<\/span>/)
  assert.doesNotMatch(legacy, /<img |scene-milestone|scene-cue|conversation-mood/)
})

test('paired highlights contain only earlier acting excerpts, without private questions or later replies', async () => {
  const { priorQuotes } = await vite.ssrLoadModule('/src/features/worlds/answer-share.tsx')
  const turns = [
    { mode: 'acting', text: '私人问题', answer: '守到天亮。', cue: ' 关灯 ' },
    { mode: 'analysis', answer: '不应出现' },
    { mode: 'acting', answer: ' ' },
    { mode: 'acting', answer: '这灯你来关。' },
    { mode: 'acting', answer: '再见。' },
  ]
  assert.deepEqual(priorQuotes(turns, turns[0]), [])
  assert.deepEqual(priorQuotes(turns, turns[3]), [{ number: 1, excerpt: '守到天亮。', cue: '关灯' }])
  assert.deepEqual(priorQuotes(turns, { ...turns[3] }), [])
})
