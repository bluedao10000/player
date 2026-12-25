import { translationFixture } from './translation-fixtures.mjs'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { Readable } from 'node:stream'
import { readFile } from 'node:fs/promises'
import { assertMobileSwitcher, englishChrome, localizedChrome, openLanguageOptions, readerLocales, textLanguages } from './chrome-assertion.mjs'

const { chromium } = await import(process.env.FOLIO_BROWSER_PLAYWRIGHT ?? 'playwright-core')
const { default: worker } = await import('../dist/cloudflare/worker.mjs')
const siteOrigin = process.env.VITE_FOLIO_SITE_ORIGIN
const imageOrigin = process.env.VITE_FOLIO_IMAGE_ORIGIN
assert.ok(siteOrigin && imageOrigin, 'Source the release candidate build environment first.')

const contentOrigin = 'https://catalog.example'
const businessOrigin = 'https://business.example'
const seed = JSON.parse(await readFile(new URL('../../../../api/global/internal/testsupport/knowledge/worlddata/tidepost.json', import.meta.url)))
const work = { slug: seed.slug, href: '/work/tidepost', title: seed.name, intro: seed.intro, edition_label: seed.edition,
  origin: 'original', format: 'series', revision: 1, hero_asset_key: seed.image, work_id: '00000000-0000-4000-8000-000000000001' }
const chapters = seed.chapters.map(({ blocks: _, scenes: _scenes, cast: _cast, name, ...chapter }, i) => ({ ...chapter, title: name, label: i === 0 ? '第 1 集' : chapter.label }))
const chapter = chapters[0]
const scenes = seed.chapters.flatMap(chapter => chapter.scenes.map(({ name, ...scene }) => ({
  ...scene, title: name, chapter_slug: chapter.slug, href: `/work/tidepost/scene/${scene.slug}`,
})))
const scene = scenes[0]
const casts = seed.people.map(person => ({ ...person, href: person.href ?? '/work/tidepost/character/' + person.slug }))
const overview = { work, chapters, scenes, characters: casts, storylines: [], completed_scope: null, opening_scene: { slug: scene.slug, story_order: 1 } }
const discovery = { items: [{ ...work, chapters, characters: casts, scene }] }
const pages = { world: overview }
for (const item of chapters) {
  const chapterScenes = scenes.filter(scene => scene.chapter_slug === item.slug)
  const authored = seed.chapters.find(entry => entry.slug === item.slug)
  const blocks = authored.blocks.map(block => ({ ...block, anchors: [
    'reading-' + block.key, ...chapterScenes.filter(scene => scene.block === block.key).map(scene => 'passage-' + scene.slug),
  ] }))
  pages['chapter/' + item.slug] = {
    chapter: item, work, blocks, content_kind: 'original', scenes: chapterScenes, attribution: [{
      uri: 'https://catalog.example/reference', locator: '原文',
    }],
  }
}
for (const character of casts) pages['character/' + character.slug] = {
  work, character, appearances: chapters, intro: '白帆港的郵差。', scene_previews: scenes, attribution: [],
}
for (const item of scenes) {
  const parent = chapters.find(chapter => chapter.slug === item.chapter_slug)
  pages['scene/' + item.slug] = { scene: item, work, chapter: parent, scene_cast: casts.slice(0, 1), attribution: [],
    return_to: { href: parent.href + '#passage-' + item.slug } }
}
const originalChapter = pages['chapter/' + chapters[2].slug]
originalChapter.chapter = { ...originalChapter.chapter, title: 'Original English Title' }
originalChapter.attribution[0].locator = '第一節の原典'
const localeIds = Object.keys(readerLocales)
const translations = {
  en: { title: 'Reviewed Tidepost', name: 'Reviewed Mio', quote: 'Every letter belongs somewhere.',
    choice: 'choice', outcome: 'outcome', retry: 'Try another choice' },
  ja: { title: '潮の郵便局', name: 'ミオ', quote: 'どの手紙にも、届く先がある。',
    choice: '選ぶ', outcome: 'そのあと', retry: '別の行動を選ぶ' },
  ko: { title: '밀물 우체국', name: '미오', quote: '모든 편지에는 닿을 곳이 있어.',
    choice: '선택', outcome: '그 뒤', retry: '다른 선택 해 보기' },
}
const storyText = (locale, slug, key, index) => slug + ' ' + translations[locale][key] + ' ' + index
const translationConfig = {
  listings: { discovery, home: { items: [{ ...work, scene_previews: scenes }] } },
  works: { tidepost: pages }, locales: Object.keys(translations),
  originals(locale, identity, field) {
    if (identity.page !== 'chapter/' + originalChapter.chapter.slug) return
    if (field.path === '/chapter/title') return 'en'
    if (field.path === '/attribution/0/locator') return 'ja'
  },
  omit(locale, identity, field) {
    return identity.page === 'chapter/' + chapters[1].slug && field.path === '/blocks/0/text'
  },
  target(locale, identity, field) {
    if (identity.page === 'world' && field.raw === work.title) return translations[locale].title
    if (identity.page === 'character/mio' && field.path === '/character/name') return translations[locale].name
    if (identity.page === 'editorial/shared/mio' && field.path === '/quote') return translations[locale].quote
    if (identity.page.startsWith('editorial/story/')) {
      const slug = identity.page.split('/').at(-1)
      if (field.path.startsWith('/options/')) return storyText(locale, slug, 'choice', field.path.at(-1))
      if (field.path.startsWith('/replies/')) return storyText(locale, slug, 'outcome', field.path.at(-1))
    }
  },
}
const translation = await translationFixture(translationConfig)
let mixedDirectory
let overlay = false
let stale = false
let staleScene = false
let signedIn = false
let pendingImport = false
let artworkDelivery
const legacyPositions = new Map()
function saveLegacyPosition(entry) {
  // Guangzhou main@c22b4cd binds Entry and the state SQL selects these fields.
  const { href, title, work, percent, anchor, excerpt, recordedAt } = entry
  if ((legacyPositions.get(href)?.recordedAt ?? -1) < recordedAt) {
    legacyPositions.set(href, { href, title, work, percent, anchor, excerpt, recordedAt })
  }
}
const readerId = '00000000-0000-4000-8000-000000000002'
const sessionId = '00000000-0000-4000-8000-000000000003'
const readerToken = 'a'.repeat(64)
const companionAnswers = {
  'zh-CN': ['她在关门前停了一下。', '他回头时看到了什么？'],
  en: ['She paused before the door closed.', 'What did he see when he turned around?'],
  ja: ['扉が閉まる前に、彼女は立ち止まった。', '振り返った彼には何が見えた？'],
  ko: ['문이 닫히기 전에 그녀가 잠깐 멈췄다.', '뒤돌아본 그는 무엇을 보았을까?'],
}
const citationAnchor = 'reading-' + pages['chapter/' + chapter.slug].blocks[0].key
const citation = { id: 'door', kind: 'evidence', href: chapter.href + '#' + citationAnchor,
  title: '门边的原文', text: '她停在门边。', source: '原文' }
let companion

function companionOrigin(url, init) {
  assert.equal(init.headers.get('Cookie'), 'folio_reader=' + readerToken)
  assert.equal(init.headers.get('X-Reader-ID'), readerId)
  const session = () => Response.json({
    work: work.slug, sessionId, turns: companion.bulkTurns ?? companion.turns,
    chapter: chapter.slug, scene: scene.slug, contextKind: 'scene',
  })
  if (url.pathname.endsWith('/sessions')) return Response.json({ sessions: [] })
  if (url.pathname.endsWith('/position')) return session()
  if (init.method === 'POST') {
    assert.equal(init.headers.get('Origin'), businessOrigin)
    assert.equal(url.searchParams.get('session'), sessionId)
    const input = JSON.parse(init.body)
    companion.submissions.push(input)
    const { id, question, chapter, scene, contextKind } = input
    companion.turns.push({ id, question, chapter, scene, contextKind, status: 'running',
      streamVersion: 1, streamAttempt: 1, seq: '0', answer: '', cards: [] })
    return session()
  }
  const match = /\/turns\/([^/]+)(\/events)?$/.exec(url.pathname)
  if (!match) return session()
  const turn = companion.turns.find(item => item.id === match[1])
  assert.ok(turn)
  assert.equal(url.searchParams.get('session'), sessionId)
  if (!match[2]) return Promise.resolve(companion.readTurn ? companion.readTurn(turn) : turn)
    .then(turn => Response.json({ work: work.slug, sessionId, turn }))
  if (companion.events) return companion.events(url, init)
  assert.equal(url.searchParams.get('after'), '0')
  assert.equal(init.headers.get('Accept-Encoding'), 'identity')
  const locale = companion.echo
  const [preview, followUp] = companionAnswers[locale ?? 'zh-CN']
  const metadata = locale ? { response_locale: locale } : {}
  const encoder = new TextEncoder()
  const body = new ReadableStream({
    start(controller) {
      const send = (event, data) => controller.enqueue(encoder.encode(
        (data.seq ? `id: ${data.seq}\n` : '') + `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`,
      ))
      send('delta', { delta: preview, attempt: 1, fromByte: 0, ...metadata })
      const content = { answer: preview, cards: [citation], media: [], followUps: [followUp],
        bindings: [{ paragraph: 1, cardIds: [citation.id] }] }
      companion.checkpoint = () => {
        Object.assign(turn, content, metadata, { seq: '1' })
        send('checkpoint', { seq: '1', ...content, ...metadata })
      }
      companion.finish = () => {
        const terminal = { status: 'completed', outcome: 'local_answer', answerStatus: 'full', seq: '2' }
        Object.assign(turn, terminal)
        send('done', { ...terminal, ...content, ...metadata })
        controller.close()
      }
    },
  })
  return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } })
}

const knowledge = { id: work.work_id, canonical_title: work.title, world_href: work.href, type: 'TV', season_year: 2026,
  status: 'FINISHED', episodes: 2, titles: [{ lang: 'zh-Hans', title: work.title }], studios: ['白帆港'],
  provenance: [{ source: '公开目录', repository: 'https://catalog.example', license: 'CC BY 4.0', version: '2026' }] }
const formats = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.webp': 'image/webp', '.png': 'image/png', '.svg': 'image/svg+xml' }
const upstreamFetch = globalThis.fetch
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input)
  if (url.origin === contentOrigin) {
    if (url.pathname.endsWith('/discovery')) return Response.json(discovery)
    const match = /\/worlds\/tidepost(?:\/(chapters|characters|scenes)\/([a-z-]+))?$/.exec(url.pathname)
    if (match) {
      const key = match[1] ? match[1].slice(0, -1) + '/' + match[2] : 'world'
      const item = pages[key]
      if (item) {
        if (artworkDelivery && key === 'world') {
          const { image, variant } = artworkDelivery
          return Response.json({ ...item, work: { ...item.work, hero_asset_key: image },
            chapters: item.chapters.map(c => c.slug === scene.chapter_slug ? { ...c, image, image_caption: '章节图注' } : c),
            scenes: item.scenes.map(s => s.slug === scene.slug ? { ...s, image: image + variant,
              image_caption: '场景的图注', image_credit: '插画署名' } : s),
          })
        }
        if (stale && key === 'chapter/night-courier') {
          return Response.json({ ...item, blocks: item.blocks.map((block, index) => index ? block : { ...block, text: '更新的段落。' }) })
        }
        if (staleScene && key === 'scene/' + scene.slug) {
          return Response.json({ ...item, scene_cast: [{ ...item.scene_cast[0], name: '同版變更的人物' }] })
        }
        return Response.json(item)
      }
    }
    return new Response(null, { status: 404 })
  }
  if (url.origin === businessOrigin) {
    if (url.pathname.endsWith('/works')) return Response.json({ items: [knowledge], next_cursor: null })
    if (url.pathname.endsWith('/works/' + knowledge.id)) return Response.json(knowledge)
    if (signedIn && companion && url.pathname.includes('/exploration/tidepost')) return companionOrigin(url, init)
    if (url.pathname.endsWith('/verify')) return Response.json({ error: '验证码无效。' }, { status: 400 })
    if (signedIn && url.pathname.endsWith('/state')) return Response.json({
      id: readerId, email: null, plan: 'free', pending: pendingImport, bookmarks: [],
      positions: [...legacyPositions.values()].sort((a, b) => b.recordedAt - a.recordedAt),
    })
    if (signedIn && url.pathname.endsWith('/progress')) {
      saveLegacyPosition(JSON.parse(init.body))
      return new Response(null, { status: 204 })
    }
    if (signedIn && url.pathname.endsWith('/merge')) {
      const payload = JSON.parse(init.body)
      assert.equal(payload.choice, 'merge')
      assert.ok(pendingImport)
      for (const entry of payload.positions) saveLegacyPosition(entry)
      pendingImport = false
      return new Response(null, { status: 204 })
    }
    if (signedIn && url.pathname.endsWith('/sessions')) return Response.json({ sessions: [] })
    if (signedIn && url.pathname.includes('/exploration/tidepost')) return Response.json({
      work: work.slug, sessionId, turns: [], chapter: chapter.slug, scene: scene.slug, contextKind: 'scene',
    })
    return Response.json(url.pathname.endsWith('/methods') ? { wechat: false } : null)
  }
  if (url.origin === imageOrigin) return new Response(null, { status: 404 })
  return upstreamFetch(input, init)
}

const ASSETS = {
  async fetch(req) {
    const { pathname } = new URL(req.url)
    const extension = /\.[a-z]+$/i.exec(pathname)?.[0]
    if (!formats[extension] || pathname.includes('..') || pathname.includes('%')) return new Response(null, { status: 404 })
    try {
      const asset = await readFile(new URL('../dist/site' + pathname, import.meta.url))
      return new Response(asset, { headers: { 'Content-Type': formats[extension] } })
    } catch {
      return new Response(null, { status: 404 })
    }
  },
}
const server = createServer(async (incoming, reply) => {
  try {
    const headers = new Headers(incoming.headers)
    headers.delete('Host')
    const localOrigin = 'http://' + incoming.headers.host
    if (headers.get('Origin') === localOrigin) headers.set('Origin', siteOrigin)
    const req = new Request(siteOrigin + incoming.url, { method: incoming.method, headers,
      ...(incoming.method === 'POST' ? { body: Readable.toWeb(incoming), duplex: 'half' } : {}) })
    const response = await worker.fetch(req, {
      SITE_URL: siteOrigin, GLOBAL_IMAGE_ORIGIN: imageOrigin,
      GLOBAL_CONTENT_API_URL: contentOrigin, KNOWLEDGE_API_URL: businessOrigin,
      FOLIO_WORKER_FULL_SITE: 'true', FOLIO_WORKER_WECHAT: 'false', FOLIO_LOCALE_ROUTING: 'true', ASSETS,
      ...(overlay ? { FOLIO_TRANSLATION_OVERLAY: 'true', TRANSLATIONS_KV: (mixedDirectory ?? translation).binding } : {}),
    })
    for (const [name, value] of response.headers) if (name !== 'set-cookie') reply.setHeader(name, value)
    if (response.headers.has('set-cookie')) reply.setHeader('Set-Cookie', response.headers.getSetCookie())
    reply.writeHead(response.status)
    if (response.body) Readable.fromWeb(response.body).pipe(reply)
    else reply.end()
  } catch (error) {
    reply.writeHead(500)
    reply.end(String(error))
  }
})

let browser
try {
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  const origin = 'http://localhost:' + server.address().port
  browser = await chromium.launch({
    executablePath: process.env.FOLIO_BROWSER_CHROME ?? '/usr/bin/google-chrome',
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  })
  for (const [id, { tag }] of Object.entries(readerLocales)) {
    const response = await fetch(origin + '/' + id + '/')
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('Content-Language'), tag)
    await response.text()
  }
  const screenshots = process.env.FOLIO_LOCALE_SCREENSHOTS
  const touch = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  const home = await touch.newPage()
  home.setDefaultTimeout(10_000)
  await home.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort())
  await home.goto(origin + '/en/?x=%2f#main')
  const homepageSwitcher = home.locator('header.mast details.reader-language')
  const homepageTrigger = homepageSwitcher.locator('summary')
  const homepageOptions = homepageSwitcher.locator('form')
  await homepageTrigger.waitFor()
  await homepageTrigger.scrollIntoViewIfNeeded()
  assert.equal(await home.locator('.reader-language:visible').count(), 1)
  assert.equal(await homepageOptions.isVisible(), false)
  if (screenshots) await home.screenshot({ path: `${screenshots}/mobile-home.png` })
  await homepageTrigger.press('Enter')
  await homepageOptions.waitFor()
  await home.keyboard.press('Tab')
  assert.equal(await home.locator(':focus').getAttribute('value'), 'en')
  await home.keyboard.press('Escape')
  await homepageOptions.waitFor({ state: 'hidden' })
  assert.equal(await homepageTrigger.evaluate(node => node === document.activeElement), true)
  await homepageTrigger.press('Space')
  await homepageOptions.waitFor()
  await home.keyboard.press('Shift+Tab')
  await homepageOptions.waitFor({ state: 'hidden' })
  await homepageTrigger.tap()
  await homepageOptions.waitFor()
  if (screenshots) await home.screenshot({ path: `${screenshots}/mobile-language-menu.png` })
  await home.touchscreen.tap(5, 320)
  await homepageOptions.waitFor({ state: 'hidden' })
  await homepageTrigger.tap()
  await homepageOptions.locator('[name=to][value=ja]').tap()
  await home.waitForURL(origin + '/ja/?x=%2f#main')
  await homepageTrigger.waitFor()
  assert.equal(await homepageTrigger.textContent(), '日本語')
  assert.equal((await touch.cookies()).find(cookie => cookie.name === 'folio_locale')?.value, 'ja')
  await home.goto(origin + '/')
  await home.waitForURL(origin + '/ja/')
  for (const width of [320, 680]) {
    await home.setViewportSize({ width, height: 844 })
    for (const locale of localeIds) {
      await home.goto(origin + '/' + locale + '/')
      await homepageTrigger.waitFor()
      const layout = await homepageTrigger.evaluate(trigger => {
        const bounds = trigger.getBoundingClientRect()
        const mast = trigger.closest('.mast-inner')
        const shelf = mast.querySelector('.shelf-link').getBoundingClientRect()
        const nav = mast.querySelector('.top-nav').getBoundingClientRect()
        return [document.documentElement.scrollWidth, mast.getBoundingClientRect().right, nav.right, shelf.left, shelf.right, bounds.left, bounds.right]
      })
      const [pageWidth, mastRight, navRight, shelfLeft, shelfRight, triggerLeft, triggerRight] = layout
      assert.ok(pageWidth === width && navRight <= shelfLeft && shelfRight < triggerLeft && triggerRight <= mastRight + 1,
        JSON.stringify({ width, locale, layout }))
    }
  }
  await touch.close()

  const desktop = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  desktop.setDefaultTimeout(10_000)
  await desktop.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort())
  await desktop.goto(origin + '/en/')
  const desktopForm = await openLanguageOptions(desktop.locator('header.mast details.reader-language'))
  assert.equal(await desktopForm.locator('[aria-current=true]').textContent(), 'English')
  if (screenshots) await desktop.screenshot({ path: `${screenshots}/desktop-language-menu.png` })
  await desktop.goto(origin + '/en/anime/tidepost?explore=1')
  const railForm = await openLanguageOptions(desktop.locator('.wc-rail-top details.reader-language'))
  assert.equal(await desktop.locator('.reader-language:visible').count(), 1)
  if (screenshots) await desktop.screenshot({ path: `${screenshots}/desktop-work-menu.png` })
  await railForm.locator('[name=to][value=ko]').click()
  await desktop.waitForURL(origin + '/ko/anime/tidepost?explore=1')
  await desktop.close()

  const path = '/anime/tidepost/chapter/' + chapter.slug
  const query = '?x=%2f&x=+'
  const fragment = '#passage-' + scene.slug
  for (const javaScriptEnabled of [true, false]) {
    const context = await browser.newContext({ javaScriptEnabled, viewport: { width: 390, height: 844 } })
    if (javaScriptEnabled) await context.addInitScript(slugs => {
      localStorage.setItem('tidepost.shelf.v1', JSON.stringify(slugs))
    }, chapters.slice(0, 2).map(chapter => chapter.slug))
    const page = await context.newPage()
    page.setDefaultTimeout(10_000)
    const fixtureOrigin = new URL(origin).origin
    await page.route('**/*', route => {
      const url = route.request().url()
      return url.startsWith(fixtureOrigin) || url.startsWith('data:') ? route.continue() : route.abort()
    })
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    const disclosure = page.locator(javaScriptEnabled ? 'header.mast details.reader-language:visible, .wc-mobile-bar details.reader-language:visible' : 'main details.reader-language').first()
    const mounted = () => disclosure.waitFor()
    const checkHead = async (tag, ogLocale) => {
      assert.equal(await page.locator('html').getAttribute('lang'), tag)
      assert.equal(await page.locator('head title').count(), 1)
      assert.equal(await page.locator('head link[rel=canonical]').count(), 1)
      assert.equal(await page.locator('head meta[property="og:locale"]').count(), 1)
      assert.equal(await page.locator('head meta[property="og:locale"]').getAttribute('content'), ogLocale)
      assert.equal(await page.locator('head meta[name=robots]').count(), tag !== 'zh-CN' || page.url().includes('/me') ? 1 : 0)
    }
    await page.goto(origin + '/en' + path + query + fragment)
    await mounted()
    await checkHead('en', 'en_US')
    assert.equal(await page.locator(fragment).count(), 1)
    await page.waitForFunction(id => {
      const position = document.getElementById(id)?.getBoundingClientRect()
      return position && position.top >= -1 && position.top < window.innerHeight
    }, fragment.slice(1))
    englishChrome(await page.content())
    const chapterForm = await assertMobileSwitcher(disclosure, 'en')
    const [posted] = await Promise.all([
      page.waitForResponse(response => response.request().method() === 'POST'),
      page.waitForURL(origin + '/zh' + path + query + fragment),
      chapterForm.locator('[name=to][value=zh]').click(),
    ])
    const formData = new URLSearchParams(posted.request().postData())
    assert.equal(formData.get('next'), '/en' + path + query + (javaScriptEnabled ? fragment : ''))
    assert.equal(posted.status(), 303)
    assert.equal(posted.headers().location, '/zh' + path + query + (javaScriptEnabled ? fragment : ''))
    await mounted()
    await checkHead('zh-CN', 'zh_CN')
    assert.equal(await page.locator(fragment).count(), 1)
    await page.waitForFunction(id => {
      const position = document.getElementById(id)?.getBoundingClientRect()
      return position && position.top >= -1 && position.top < window.innerHeight
    }, fragment.slice(1))
    assert.equal((await context.cookies()).find(cookie => cookie.name === 'folio_locale')?.value, 'zh-CN')
    await page.goBack()
    await mounted()
    assert.equal(page.url(), origin + '/en' + path + query + fragment)
    await page.reload()
    await mounted()
    assert.equal(page.url(), origin + '/en' + path + query + fragment)
    if (javaScriptEnabled) {
      await page.goto(origin + '/en/anime/tidepost/scene/' + scene.slug)
      await mounted()
      await page.reload()
      await mounted()
      await checkHead('en', 'en_US')
    }
    await page.goto(origin + '/zh/me' + query + '#account')
    await mounted()
    if (javaScriptEnabled) assert.equal(await page.locator('main details.reader-language').count(), 0)
    for (const [from, to] of [['zh', 'ja'], ['ja', 'ko'], ['ko', 'en']]) {
      const form = await assertMobileSwitcher(disclosure, from)
      await Promise.all([page.waitForURL(origin + '/' + to + '/me' + query + '#account'),
        form.locator('[name=to][value=' + to + ']').click()])
      await mounted()
      await checkHead(readerLocales[to].tag, readerLocales[to].og)
    }
    assert.equal(await page.locator('#account').count(), 1)
    englishChrome(await page.content())
    assert.equal((await context.cookies()).find(cookie => cookie.name === 'folio_locale')?.value, 'en')
    if (javaScriptEnabled) {
      const shelf = page.locator('.guest-books')
      for (const [text, lang] of [['Episode 1', 'en'], [chapters[1].label, 'zh-CN']]) {
        await shelf.getByText(text).first().waitFor()
        assert.deepEqual(textLanguages(`<html lang="en">${await shelf.evaluate(node => node.outerHTML)}</html>`, text), [lang])
      }
      for (const route of ['/', '/works', '/characters', '/stories', '/anime/tidepost', '/anime/tidepost?explore=1',
        '/anime/tidepost/character/mio', '/knowledge', '/knowledge/' + knowledge.id, '/play/night-courier', '/shelf', '/login']) {
        try {
          const response = await page.goto(origin + '/en' + route)
          assert.equal(response.status(), 200)
          await mounted()
          englishChrome(await page.content())
          if (route.endsWith('?explore=1')) {
            const menu = await assertMobileSwitcher(disclosure, 'en')
            await Promise.all([page.waitForURL(origin + '/ja' + route), menu.locator('[name=to][value=ja]').click()])
            const japanese = await assertMobileSwitcher(disclosure, 'ja')
            await Promise.all([page.waitForURL(origin + '/en' + route), japanese.locator('[name=to][value=en]').click()])
          }
        } catch (error) {
          throw new Error('English chrome at ' + route, { cause: error })
        }
      }
      await page.locator('input[type="email"]').fill('fixture@reader.example')
      await page.getByRole('button', { name: 'Get a code' }).click()
      await page.getByText('We sent a code to fixture@reader.example').waitFor()
      await page.getByRole('textbox', { name: '6-digit code' }).fill('000000')
      await page.getByRole('button', { name: 'Confirm sign-in' }).click()
      await page.getByRole('alert').getByText('The code is invalid or expired. Request a new one.').waitFor()
      englishChrome(await page.content())
    }
    assert.deepEqual(errors, [])
    await context.close()
  }
  overlay = true
  for (const javaScriptEnabled of [false, true]) {
    const context = await browser.newContext({ javaScriptEnabled, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
    const page = await context.newPage()
    page.setDefaultTimeout(10_000)
    await page.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort())
    const disclosure = page.locator(javaScriptEnabled ? 'header.mast details.reader-language:visible, .wc-mobile-bar details.reader-language:visible' : 'main details.reader-language').first()
    const loaded = () => disclosure.waitFor()
    for (const [locale, { tag, og }] of Object.entries(readerLocales)) {
      for (const suffix of ['/', '/works', '/characters', '/stories']) {
        await page.goto(origin + '/' + locale + suffix)
        await loaded()
        assert.equal(await page.locator('html').getAttribute('lang'), tag)
        assert.equal(await page.locator('head link[rel=canonical]').getAttribute('href'), siteOrigin + '/' + locale + suffix)
        assert.deepEqual(await page.locator('head link[hreflang]').evaluateAll(links => links.map(link => [link.hreflang, link.href])),
          [...Object.entries(readerLocales).map(([id, { hreflang }]) => [hreflang, siteOrigin + '/' + id + suffix]),
            ...(suffix === '/' ? [['x-default', siteOrigin + '/en/']] : [])])
        assert.deepEqual(await page.locator('head meta[property="og:locale:alternate"]').evaluateAll(nodes => nodes.map(node => node.content)),
          Object.values(readerLocales).map(value => value.og).filter(value => value !== og))
      }
      await assertMobileSwitcher(disclosure, locale)
      if (locale === 'zh') continue
      const copy = translations[locale]
      await page.goto(origin + '/' + locale + '/anime/tidepost')
      await loaded()
      const title = page.getByRole('heading', { name: copy.title, exact: true })
      await title.waitFor()
      assert.equal(await title.locator('[data-source-text]').count(), 0)
      assert.equal(await page.locator('.reader-source-notice').count(), 0)
      assert.equal(await page.locator('meta[name=robots]').getAttribute('content'), 'index,follow')
      assert.ok(localizedChrome(await page.content(), locale).includes(readerLocales[locale].form))
      await page.goto(origin + '/' + locale + '/anime/tidepost/character/mio#captain')
      await loaded()
      await page.getByRole('heading', { name: copy.name, exact: true }).waitFor()
      await page.getByText(copy.quote).waitFor()
      assert.equal(await page.locator('#captain').count(), 1)
    }
    stale = true
    await page.goto(origin + '/en' + path + fragment)
    await loaded()
    const fallback = page.getByText('更新的段落。', { exact: true })
    await fallback.waitFor()
    assert.equal(await fallback.getAttribute('lang'), 'zh-CN')
    assert.equal(await page.locator('.reader-source-notice').count(), 1)
    assert.equal(await page.locator('meta[name=robots]').getAttribute('content'), 'noindex,follow')
    assert.equal(await page.locator('link[hreflang]').count(), 0)
    assert.equal(await page.locator(fragment).count(), 1)
    stale = false
    await page.reload()
    await loaded()
    assert.equal(await page.locator('link[hreflang="zh-Hans"]').count(), 1)
    const effectiveLang = (locator, text) => locator.evaluate((node, expected) => {
      const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT)
      const languages = new Set()
      for (let leaf; (leaf = walker.nextNode());) {
        if (leaf.textContent.trim() && (!expected || leaf.textContent.includes(expected))) {
          languages.add(leaf.parentElement.closest('[lang]')?.getAttribute('lang'))
        }
      }
      return [...languages]
    }, text)
    for (const locale of localeIds) {
      await page.goto(origin + '/' + locale + '/anime/tidepost/chapter/' + originalChapter.chapter.slug)
      await loaded()
      const locator = page.locator('a[href="https://catalog.example/reference"]').filter({ hasText: '第一節の原典' })
      await locator.waitFor()
      assert.deepEqual(await effectiveLang(locator, '第一節の原典'), ['ja'])
      assert.equal(await locator.locator('span[lang=ja][data-source-text]').count(), locale === 'ja' ? 0 : 1)
      const title = page.locator('h1')
      await title.waitFor()
      assert.equal(await title.textContent(), 'Original English Title')
      assert.equal(await title.locator('[lang=en][data-source-text]').count(), locale === 'en' ? 0 : 1)
    }
    if (javaScriptEnabled) {
      const chapterTitle = 'Reviewed tidepost chapter/' + chapter.slug + ' /chapter/title'
      await page.goto(origin + '/en' + path)
      await loaded()
      const guestTitle = page.locator('.exploration-dock-guest strong')
      await guestTitle.waitFor()
      assert.equal(await guestTitle.textContent(), chapterTitle)
      assert.deepEqual(await effectiveLang(guestTitle), ['en'])

      signedIn = true
      await page.reload()
      await loaded()
      const composerTitle = page.locator('.exploration-dock .chat-scope-title')
      await composerTitle.waitFor()
      assert.equal(await composerTitle.textContent(), chapterTitle)
      assert.deepEqual(await effectiveLang(composerTitle), ['en'])
      const starterMenu = page.locator('.exploration-dock .chat-scope-trigger')
      if (await starterMenu.evaluate(node => node.tagName === 'BUTTON')) {
        await starterMenu.click()
        assert.deepEqual(await effectiveLang(page.locator('.chat-tray-foot > span'), chapterTitle), ['en'])
      }

      // The session first resolves its scene from the overview, then loads its
      // detail at the same revision and release after the origin cast changes.
      staleScene = true
      const sessionPage = origin + '/en/anime/tidepost?explore=1&session=' + sessionId
      await page.goto(sessionPage)
      await loaded()
      const drifted = page.locator('.wc-right').getByText('同版變更的人物', { exact: true }).first()
      await drifted.waitFor({ state: 'attached' })
      assert.deepEqual(await effectiveLang(drifted), ['zh-CN'])
      const tab = page.locator('.wc-tab')
      assert.equal(await tab.textContent(), 'Reviewed Tidepost')
      assert.deepEqual(await effectiveLang(tab), ['en'])
      assert.equal(await page.locator('.reader-source-notice').count(), 1)
      assert.equal(await page.locator('meta[name=robots]').getAttribute('content'), 'noindex,follow')
      assert.equal(await page.locator('link[hreflang]').count(), 0)
      staleScene = false

      companion = { turns: [], submissions: [] }
      await context.addCookies([{ name: 'folio_reader', value: readerToken, url: origin }])
      const detail = origin + '/en' + path + '?explore=1&session=' + sessionId
      const chatAnswer = page.locator('.wc-answer')
      const detailAnswer = page.locator('.exploration-answer')
      const chips = page.locator('.wc-follow')
      const assertLanguage = async (container, text, language) => {
        const found = container.getByText(text, { exact: true }).first()
        await found.waitFor({ state: 'attached' })
        assert.deepEqual(await effectiveLang(found, text), [language], text)
        return found
      }
      const submitQuestion = async question => {
        const composer = page.locator('.chat-inputbox textarea')
        await composer.fill(question)
        await page.locator('.chat-send[type=submit]').click()
      }
      async function checkLive(answerContainer, echoed, requestTag, submit) {
        const language = echoed ?? 'zh-CN'
        const [preview, followUp] = companionAnswers[language]
        companion.echo = echoed
        companion.checkpoint = companion.finish = undefined
        await submit()
        const live = await assertLanguage(answerContainer, preview, language)
        assert.equal(typeof companion.finish, 'function', 'first delta is visible before the origin closes')
        assert.equal(companion.submissions.at(-1).locale, requestTag)
        assert.match(companion.submissions.at(-1).id, /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/)
        companion.checkpoint()
        await live.locator('..').locator('sup button.wc-cite').waitFor({ state: 'attached' })
        await assertLanguage(answerContainer, preview, language)
        companion.finish()
        await assertLanguage(chips, followUp, language)
      }

      await page.goto(sessionPage)
      await loaded()
      await checkLive(chatAnswer, undefined, 'en', () => submitQuestion('What does she do at the door?'))
      await page.goto(detail)
      await loaded()
      await assertLanguage(detailAnswer, companionAnswers['zh-CN'][0], 'zh-CN')
      const oldChip = await assertLanguage(chips, companionAnswers['zh-CN'][1], 'zh-CN')
      await checkLive(detailAnswer, 'en', 'en', () => oldChip.click())
      assert.equal(companion.submissions[1].question, companionAnswers['zh-CN'][1])
      assert.notEqual(companion.submissions[0].id, companion.submissions[1].id)

      await page.goto(sessionPage)
      await loaded()
      const englishChip = await assertLanguage(chips, companionAnswers.en[1], 'en')
      const citationTrigger = chatAnswer.filter({ hasText: companionAnswers.en[0] }).locator('sup button.wc-cite')
      await citationTrigger.click()
      const preview = page.locator('dialog.wc-citation-preview[open]')
      await preview.waitFor()
      const localCitation = preview.getByRole('link')
      const citationUrl = new URL(await localCitation.getAttribute('href'), origin)
      assert.equal(citationUrl.pathname, '/en' + path)
      assert.equal(citationUrl.searchParams.get('session'), sessionId)
      assert.equal(citationUrl.hash, '#' + citationAnchor)
      await localCitation.click()
      await page.waitForURL(citationUrl.toString())
      await page.locator('#' + citationAnchor).waitFor({ state: 'attached' })
      await assertLanguage(page.locator('.exploration-cards'), citation.text, 'zh-CN')
      await assertLanguage(chips, companionAnswers.en[1], 'en')

      await page.goto(sessionPage)
      await loaded()
      await checkLive(chatAnswer, 'ja', 'en', () => englishChip.click())
      await page.goto(detail.replace('/en/', '/zh/'))
      await loaded()
      await assertLanguage(chips, companionAnswers.ja[1], 'ja')
      await checkLive(detailAnswer, 'ko', 'zh-CN', () => submitQuestion('门外发生了什么？'))
      await page.reload()
      await loaded()
      for (const [language, [answer]] of Object.entries(companionAnswers)) {
        await assertLanguage(detailAnswer, answer, language)
      }
      await assertLanguage(chips, companionAnswers.ko[1], 'ko')
      // The API records response language only. Reader-authored questions may use any language.
      const questions = page.locator('.exploration-turns h3')
      await assertLanguage(questions, '门外发生了什么？', '')
      await assertLanguage(questions, 'What does she do at the door?', '')

      const cached = {
        ...companion.turns.find(turn => turn.response_locale === 'ja'),
        seq: '5', streamVersion: 1, streamAttempt: 2,
      }
      const korean = {
        ...cached, seq: '4', response_locale: 'ko', answer: companionAnswers.ko[0], followUps: [companionAnswers.ko[1]],
      }
      const stopAnswer = page.locator('.chat-stop')
      const snapshotEvent = (event, turn) => new Response(
        `id: ${turn.seq}\nevent: ${event}\ndata: ${JSON.stringify({ seq: turn.seq, turn })}\n\n`,
        { headers: { 'Content-Type': 'text/event-stream' } },
      )
      for (const status of ['running', 'completed']) {
        const reset = { ...korean, status }
        const release = Promise.withResolvers()
        const finish = Promise.withResolvers()
        const cursors = []
        companion = {
          turns: [{ ...cached, status: 'running' }],
          readTurn: () => release.promise,
          async events(url, init) {
            const after = url.searchParams.get('after')
            assert.equal(init.headers.get('Last-Event-ID'), after)
            cursors.push(after)
            if (cursors.length === 1) return snapshotEvent(status === 'running' ? 'snapshot' : 'done', reset)
            assert.equal(status, 'running')
            await finish.promise
            const completed = { ...reset, status: 'completed', seq: '5' }
            companion.turns = [completed]
            return snapshotEvent('done', completed)
          },
        }
        const turnRead = page.waitForRequest(request => new URL(request.url()).pathname.endsWith('/turns/' + cached.id))
        await page.goto(sessionPage)
        await loaded()
        assert.equal(new URL((await turnRead).url()).searchParams.get('session'), sessionId)
        await assertLanguage(chatAnswer, cached.answer, 'ja')
        await stopAnswer.waitFor()
        companion.turns = [reset]
        const reconnect = status === 'running' && page.waitForRequest(request =>
          new URL(request.url()).pathname.endsWith('/turns/' + cached.id + '/events'))
        release.resolve(reset)
        await assertLanguage(chatAnswer, reset.answer, 'ko')
        if (status === 'running') {
          assert.equal(new URL((await reconnect).url()).searchParams.get('after'), '4')
          assert.equal(await stopAnswer.isVisible(), true)
          finish.resolve()
        }
        await stopAnswer.waitFor({ state: 'hidden' })
        await assertLanguage(chips, companionAnswers.ko[1], 'ko')
        assert.deepEqual(cursors, status === 'running' ? ['5', '4'] : ['5'])
      }

      const releaseBulkRead = Promise.withResolvers()
      companion = { turns: [cached], readTurn: () => releaseBulkRead.promise }
      await page.goto(sessionPage)
      await loaded()
      await assertLanguage(chatAnswer, cached.answer, 'ja')
      companion.bulkTurns = [{ ...korean, status: 'completed' }]
      const bulkRead = page.waitForRequest(request => new URL(request.url()).pathname.endsWith('/turns/' + cached.id))
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
      assert.equal(new URL((await bulkRead).url()).searchParams.get('session'), sessionId)
      await assertLanguage(chatAnswer, cached.answer, 'ja')
      assert.equal(await chatAnswer.getByText(korean.answer, { exact: true }).count(), 0)
      const verified = { ...korean, status: 'completed', seq: '5' }
      companion.turns = [verified]
      companion.bulkTurns = undefined
      releaseBulkRead.resolve(verified)
      await assertLanguage(chatAnswer, verified.answer, 'ko')

      companion = undefined
      signedIn = false
      await context.clearCookies({ name: 'folio_reader' })

      for (const [item, textLang] of [[chapter, 'en'], [chapters[1], 'zh-CN']]) {
        const body = pages['chapter/' + item.slug]
        const anchor = 'reading-' + body.blocks[0].key
        const detail = '/anime/tidepost/chapter/' + item.slug
        const key = 'tidepost.progress.' + item.slug
        await page.goto(origin + '/en' + detail + '#' + anchor)
        await loaded()
        await page.waitForFunction(({ key, anchor, textLang }) => {
          const data = JSON.parse(localStorage.getItem(key) ?? '[]')
          return data[1] === anchor && data[6] === 'en' && data[8] === textLang
        }, { key, anchor, textLang })
        const saved = await page.evaluate(key => JSON.parse(localStorage.getItem(key)), key)
        await page.goto(origin + '/en/')
        await loaded()
        const continued = page.locator('.continue strong')
        await continued.waitFor()
        assert.equal(await continued.textContent(), saved[4])
        assert.deepEqual(await effectiveLang(continued), ['en'])

        await page.goto(origin + '/en/me')
        await loaded()
        const form = await openLanguageOptions(disclosure)
        await Promise.all([page.waitForURL(origin + '/zh/me'),
          form.locator('[name=to][value=zh]').click()])
        await loaded()
        const savedTitle = page.locator('.guest-feature h2')
        const savedExcerpt = page.locator('.guest-feature blockquote')
        await savedExcerpt.waitFor()
        assert.equal(await savedTitle.textContent(), saved[4])
        assert.deepEqual(await effectiveLang(savedTitle.locator('span')), ['en'])
        assert.equal(await savedExcerpt.textContent(), saved[2])
        assert.deepEqual(await effectiveLang(savedExcerpt.locator('span')), [textLang])
        const resume = page.locator('.guest-feature a[href="/zh' + detail + '#' + anchor + '"]')
        await resume.click()
        await page.waitForURL(origin + '/zh' + detail + '#' + anchor)
        await loaded()
        assert.equal(await page.locator('#' + anchor).count(), 1)
        // Reopen the English view so guest import exercises its localized data.
        await page.goto(origin + '/en' + detail + '#' + anchor)
        await page.waitForFunction(({ key, anchor, textLang }) => {
          const data = JSON.parse(localStorage.getItem(key) ?? '[]')
          return data[1] === anchor && data[6] === 'en' && data[8] === textLang
        }, { key, anchor, textLang })
      }

      const progressExcerpt = item => {
        const text = pages['chapter/' + item.slug].blocks[0].text.trim()
        return text.length > 40 ? text.slice(0, 40) + '…' : text
      }
      const checkReplay = async (readerPage, item) => {
        const anchor = 'reading-' + pages['chapter/' + item.slug].blocks[0].key
        for (const [index, locale] of localeIds.entries()) {
          const feature = readerPage.locator('.guest-feature')
          await feature.locator('blockquote').waitFor()
          for (const [selector, text] of [['h2', item.title], ['small span[lang]', work.title], ['blockquote', progressExcerpt(item)]]) {
            const field = feature.locator(selector)
            if (selector === 'small span[lang]') await field.first().waitFor()
            assert.equal(await field.first().textContent(), text)
            assert.deepEqual(await effectiveLang(field.first()), ['zh-CN'])
          }
          assert.equal(await feature.locator('a[href="/' + locale + '/anime/tidepost/chapter/' + item.slug + '#' + anchor + '"]').count(), 1)
          const next = localeIds[index + 1]
          if (next) {
            const form = await openLanguageOptions(readerPage.locator('header.mast details.reader-language'))
            await Promise.all([readerPage.waitForURL(origin + '/' + next + '/me'),
              form.locator('[name=to][value=' + next + ']').click()])
          }
        }
      }
      const replayInFreshSession = async item => {
        const fresh = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
        try {
          const replay = await fresh.newPage()
          replay.setDefaultTimeout(10_000)
          await replay.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort())
          await replay.goto(origin + '/en/me')
          await checkReplay(replay, item)
        } finally {
          await fresh.close()
        }
      }
      signedIn = true
      for (const item of [chapter, chapters[1]]) {
        const anchor = 'reading-' + pages['chapter/' + item.slug].blocks[0].key
        await Promise.all([page.waitForResponse(response => response.url() === origin + '/reader-auth/progress' && response.status() === 204),
          page.goto(origin + '/en/anime/tidepost/chapter/' + item.slug + '#' + anchor)])
        const record = legacyPositions.get(item.href)
        assert.deepEqual([record.title, record.work, record.excerpt, record.anchor], [item.title, work.title, progressExcerpt(item), anchor])
        assert.ok(!Object.keys(record).some(key => key.endsWith('Lang')))
        await replayInFreshSession(item)
      }
      await page.goto(origin + '/en/')
      legacyPositions.clear()
      pendingImport = true
      await page.goto(origin + '/en/login')
      await Promise.all([page.waitForResponse(response => response.url() === origin + '/reader-auth/merge' && response.status() === 204),
        page.waitForURL(origin + '/en/me'),
        page.locator('.login-merge-card button').first().click()])
      for (const item of [chapter, chapters[1]]) {
        const record = legacyPositions.get(item.href)
        assert.deepEqual([record.title, record.work, record.excerpt], [item.title, work.title, progressExcerpt(item)])
        const guest = await page.evaluate(slug => JSON.parse(localStorage.getItem('tidepost.progress.' + slug)), item.slug)
        assert.equal(guest[6], 'en')
        assert.equal(guest[8], item === chapter ? 'en' : 'zh-CN')
      }
      await replayInFreshSession(chapters[1])
      signedIn = false
      legacyPositions.clear()

      await page.goto(origin + '/en/anime/tidepost/scene/' + scene.slug)
      await loaded()
      await page.locator('main a[href="' + '/en' + path + fragment + '"]').first().click()
      await page.waitForURL(origin + '/en' + path + fragment)
      await loaded()
      assert.equal(await page.locator(fragment).count(), 1)

      // Return an independently valid JSON response with a different release.
      // The loader retries and the mounted overview keeps the pinned generation.
      const sceneApi = '**/api/v1/knowledge/worlds/tidepost/scenes/**'
      let sceneReads = 0
      const future = async route => {
        sceneReads++
        const response = await route.fetch()
        const data = await response.json()
        data._i18n.release = 'f'.repeat(64)
        data.scene.text = 'Scene from a different generation'
        await route.fulfill({ response, json: data })
      }
      await page.route(sceneApi, future)
      const selectedScene = origin + '/en/anime/tidepost?chapter=' + chapter.slug + '&scene=' + scene.slug
      await page.goto(selectedScene)
      await loaded()
      assert.ok(sceneReads >= 2)
      assert.equal(await page.getByText('Scene from a different generation', { exact: true }).count(), 0)
      assert.equal(await page.locator('meta[name=robots]').getAttribute('content'), 'noindex,follow')
      await page.unroute(sceneApi, future)

      let started
      let finish
      const requested = new Promise(resolve => { started = resolve })
      const release = new Promise(resolve => { finish = resolve })
      const late = async route => {
        started()
        await release
        await route.continue().catch(() => {})
      }
      await page.route(sceneApi, late)
      await page.goto(selectedScene, { waitUntil: 'domcontentloaded' })
      await requested
      await page.goto(origin + '/en/anime/tidepost')
      finish()
      await loaded()
      assert.equal(await page.locator('meta[name=robots]').getAttribute('content'), 'index,follow')
      await page.unroute(sceneApi, late)

      mixedDirectory = await translationFixture({ ...translationConfig,
        omit: (locale, identity, field) => identity.page === 'discovery' && field.path === '/edition_label',
      })
      await page.goto(origin + '/en/stories?work=tidepost')
      await loaded()
      assert.equal(await page.locator('select[name=work]').inputValue(), 'tidepost')
      const option = page.locator('option[value=tidepost]')
      assert.equal(await option.textContent(), 'Reviewed tidepost discovery /title')
      assert.deepEqual(await effectiveLang(option), ['en'])
      await mixedDirectory.close()
      mixedDirectory = undefined
      for (const locale of Object.keys(translations)) for (const { slug } of chapters) {
        await page.goto(origin + '/' + locale + '/play/' + slug)
        await loaded()
        assert.equal(await page.locator('.reader-source-notice').count(), 0)
        assert.equal(await page.locator('meta[name=robots]').getAttribute('content'), 'noindex,follow')
        const retry = page.getByRole('button', { name: translations[locale].retry, exact: true })
        if (locale !== 'en') {
          await page.getByText(storyText(locale, slug, 'outcome', 1), { exact: true }).waitFor()
          await retry.click()
        }
        for (const index of [0, 1]) {
          const choice = page.getByRole('button', { name: storyText(locale, slug, 'choice', index), exact: true })
          assert.equal(await choice.locator('[data-source-text]').count(), 0)
          await choice.click()
          const outcome = page.getByText(storyText(locale, slug, 'outcome', index), { exact: true })
          await outcome.waitFor()
          assert.equal(await outcome.getAttribute('data-source-text'), null)
          if (index === 1) {
            await page.reload()
            await loaded()
            await outcome.waitFor()
          } else await retry.click()
        }
      }
      const media = '/i/' + 'a'.repeat(64)
      const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+nm1sAAAAASUVORK5CYII=', 'base64')
      await page.route(candidate => candidate.pathname === media, route => route.fulfill({ contentType: 'image/png', body: png }))
      const selection = '/zh/anime/tidepost?chapter=' + scene.chapter_slug + '&scene=' + scene.slug
      for (const variant of ['', '?format=webp&w=480']) {
        artworkDelivery = { image: media, variant }
        const staticHtml = await (await fetch(origin + selection)).text()
        assert.match(staticHtml, /class="folio-static-hero"/)
        assert.match(staticHtml, /<h2>当前场景<\/h2>/)
        assert.doesNotMatch(staticHtml, /<figcaption>|场景的图注|章节图注/)
        await page.goto(origin + selection)
        await loaded()
        await page.locator('#current-scene').waitFor()
        assert.equal(await page.locator('.wo-hero-frame img').count(), 1)
        assert.equal(await page.locator('.wo-scene-art img').count(), 0)
        const gallery = page.locator('#gallery details').first()
        await gallery.locator('summary').click()
        await gallery.locator('figcaption').first().waitFor()
        assert.deepEqual(await gallery.locator('figcaption').allTextContents(), ['场景的图注插画署名'])
        await gallery.locator('figure').first().evaluate(e => e.scrollIntoView({ behavior: 'instant', block: 'center' }))
        await page.waitForFunction(() => document.querySelector('#gallery details[open] img')?.getAttribute('src'))
        const src = await gallery.locator('img').getAttribute('src')
        assert.match(src, new RegExp(media))
        if (variant) assert.ok(src.endsWith(variant))
      }
      artworkDelivery = undefined
    } else {
      await page.goto(origin + '/en/play/night-courier')
      await loaded()
      assert.equal(await page.locator('.reader-source-notice').count(), 0)
    }
    await context.close()
  }
  console.log('PASS mobile Worker locale routes, reviewed overlays, source drift, reading progress, companion streams, history and locale recovery, citation anchors, and Tidepost choices')
} finally {
  await browser?.close()
  await mixedDirectory?.close()
  await translation.close()
  globalThis.fetch = upstreamFetch
  await new Promise(resolve => server.close(resolve))
}
