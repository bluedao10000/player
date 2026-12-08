import { translationFixture } from './translation-fixtures.mjs'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { Readable } from 'node:stream'
import { readFile } from 'node:fs/promises'
import { englishChrome, textLanguages } from './chrome-assertion.mjs'

const { chromium } = await import(process.env.FOLIO_BROWSER_PLAYWRIGHT ?? 'playwright')
const { default: worker } = await import('../dist/cloudflare/worker.mjs')
const siteOrigin = process.env.VITE_FOLIO_SITE_ORIGIN
const imageOrigin = process.env.VITE_FOLIO_IMAGE_ORIGIN
assert.ok(siteOrigin && imageOrigin, 'Source the release candidate build environment first.')

const contentOrigin = 'https://catalog.example'
const businessOrigin = 'https://business.example'
const seed = JSON.parse(await readFile(new URL('../../api/internal/service/knowledge/worlddata/tidepost.json', import.meta.url)))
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
const translationConfig = {
  listings: { discovery, home: { items: [{ ...work, scene_previews: scenes }] } },
  works: { tidepost: pages }, locales: ['en'],
  originals(locale, identity, field) {
    if (identity.page !== 'chapter/' + originalChapter.chapter.slug) return
    if (field.path === '/chapter/title') return 'en'
    if (field.path === '/attribution/0/locator') return 'ja'
  },
  omit(locale, identity, field) {
    return identity.page === 'chapter/' + chapters[1].slug && field.path === '/blocks/0/text'
  },
  target(locale, identity, field) {
    if (identity.page === 'world' && field.raw === work.title) return 'Reviewed Tidepost'
    if (identity.page === 'character/mio' && field.path === '/character/name') return 'Reviewed Mio'
    if (identity.page === 'editorial/shared/mio' && field.path === '/quote') return 'Every letter belongs somewhere.'
    if (identity.page.startsWith('editorial/story/')) {
      const slug = identity.page.split('/').at(-1)
      if (field.path.startsWith('/options/')) return slug + ' choice ' + field.path.at(-1)
      if (field.path.startsWith('/replies/')) return slug + ' outcome ' + field.path.at(-1)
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
const knowledge = { id: work.work_id, canonical_title: work.title, world_href: work.href, type: 'TV', season_year: 2026,
  status: 'FINISHED', episodes: 2, titles: [{ lang: 'zh-Hans', title: work.title }], studios: ['白帆港'],
  provenance: [{ source: '公开目录', repository: 'https://catalog.example', license: 'CC BY 4.0', version: '2026' }] }
const formats = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.webp': 'image/webp', '.png': 'image/png', '.svg': 'image/svg+xml' }
const upstreamFetch = globalThis.fetch
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input)
  if (url.origin === contentOrigin) {
    if (url.pathname.endsWith('/discovery')) return Response.json(discovery)
    if (url.pathname.endsWith('/works')) return Response.json({ items: [knowledge], next_cursor: null })
    if (url.pathname.endsWith('/works/' + knowledge.id)) return Response.json(knowledge)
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
      FOLIO_WORKER_FULL_SITE: 'true', FOLIO_LOCALE_ROUTING: 'true', ASSETS,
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
  const [english, chinese] = await Promise.all(['/en/', '/zh/'].map(path => fetch(origin + path)))
  assert.equal(english.headers.get('Content-Language'), 'en')
  assert.equal(chinese.headers.get('Content-Language'), 'zh-CN')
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
    const mounted = async () => {
      if (javaScriptEnabled) await page.locator('header.mast form.reader-languages').first().waitFor()
      else await page.locator('main form.reader-languages').first().waitFor()
    }
    const form = () => page.locator(javaScriptEnabled ? 'header.mast form.reader-languages' : 'main form.reader-languages').first()
    const checkHead = async (tag, ogLocale) => {
      assert.equal(await page.locator('html').getAttribute('lang'), tag)
      assert.equal(await page.locator('head title').count(), 1)
      assert.equal(await page.locator('head link[rel=canonical]').count(), 1)
      assert.equal(await page.locator('head meta[property="og:locale"]').count(), 1)
      assert.equal(await page.locator('head meta[property="og:locale"]').getAttribute('content'), ogLocale)
      assert.equal(await page.locator('head meta[name=robots]').count(), tag === 'en' || page.url().includes('/me') ? 1 : 0)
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
    assert.equal(await form().locator('[name=to][value=en]').getAttribute('aria-current'), 'true')
    await Promise.all([page.waitForURL(origin + '/zh' + path + query + fragment),
      form().locator('[name=to][value=zh]').click()])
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
    if (javaScriptEnabled) assert.equal(await page.locator('main form.reader-languages').count(), 1)
    await Promise.all([page.waitForURL(origin + '/en/me' + query + '#account'),
      form().locator('[name=to][value=en]').click()])
    await mounted()
    await checkHead('en', 'en_US')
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
        await page.goto(origin + '/en' + route)
        await mounted()
        try {
          englishChrome(await page.content())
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
    const loaded = () => page.locator(javaScriptEnabled ? 'header.mast form.reader-languages' : 'main form.reader-languages').first().waitFor()
    await page.goto(origin + '/en/')
    await loaded()
    assert.equal(await page.locator('head link[hreflang="x-default"]').count(), 1)
    await page.goto(origin + '/en/anime/tidepost')
    await loaded()
    const title = page.getByRole('heading', { name: 'Reviewed Tidepost', exact: true })
    await title.waitFor()
    assert.equal(await title.locator('[data-source-text]').count(), 0)
    assert.equal(await page.locator('.reader-source-notice').count(), 0)
    assert.equal(await page.locator('meta[name=robots]').getAttribute('content'), 'index,follow')
    await page.goto(origin + '/en/anime/tidepost/character/mio#captain')
    await loaded()
    await page.getByRole('heading', { name: 'Reviewed Mio' }).waitFor()
    await page.getByText('Every letter belongs somewhere.').waitFor()
    assert.equal(await page.locator('#captain').count(), 1)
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
    await page.goto(origin + '/zh/anime/tidepost/chapter/' + originalChapter.chapter.slug)
    await loaded()
    assert.equal(await page.locator('h1 [lang=en]').textContent(), 'Original English Title')
    assert.equal(await page.getByText('第一節の原典', { exact: true }).getAttribute('lang'), 'ja')
    if (javaScriptEnabled) {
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
      const tab = page.locator('.wc-tab')
      await tab.waitFor({ state: 'attached' })
      assert.equal(await tab.textContent(), 'Reviewed Tidepost')
      assert.deepEqual(await effectiveLang(tab), ['en'])
      const drifted = page.locator('.wc-right').getByText('同版變更的人物', { exact: true }).first()
      await drifted.waitFor({ state: 'attached' })
      assert.deepEqual(await effectiveLang(drifted), ['zh-CN'])
      assert.equal(await page.locator('.reader-source-notice').count(), 1)
      assert.equal(await page.locator('meta[name=robots]').getAttribute('content'), 'noindex,follow')
      assert.equal(await page.locator('link[hreflang]').count(), 0)
      staleScene = false
      signedIn = false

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
        await Promise.all([page.waitForURL(origin + '/zh/me'),
          page.locator('header.mast form.reader-languages [name=to][value=zh]').click()])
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
        for (const locale of ['en', 'zh']) {
          const feature = readerPage.locator('.guest-feature')
          await feature.locator('blockquote').waitFor()
          for (const [selector, text] of [['h2', item.title], ['small span[lang]', work.title], ['blockquote', progressExcerpt(item)]]) {
            const field = feature.locator(selector)
            if (selector === 'small span[lang]') await field.first().waitFor()
            assert.equal(await field.first().textContent(), text)
            assert.deepEqual(await effectiveLang(field.first()), ['zh-CN'])
          }
          assert.equal(await feature.locator('a[href="/' + locale + '/anime/tidepost/chapter/' + item.slug + '#' + anchor + '"]').count(), 1)
          if (locale === 'en') {
            await Promise.all([readerPage.waitForURL(origin + '/zh/me'),
              readerPage.locator('header.mast form.reader-languages [name=to][value=zh]').click()])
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
      for (const { slug } of chapters) {
        await page.goto(origin + '/en/play/' + slug)
        await loaded()
        assert.equal(await page.locator('.reader-source-notice').count(), 0)
        assert.equal(await page.locator('meta[name=robots]').getAttribute('content'), 'noindex,follow')
        for (const index of [0, 1]) {
          const choice = page.getByRole('button', { name: slug + ' choice ' + index, exact: true })
          assert.equal(await choice.locator('[data-source-text]').count(), 0)
          await choice.click()
          const outcome = page.getByText(slug + ' outcome ' + index, { exact: true })
          await outcome.waitFor()
          assert.equal(await outcome.getAttribute('data-source-text'), null)
          if (index === 1) {
            await page.reload()
            await loaded()
            await outcome.waitFor()
          } else await page.getByRole('button', { name: 'Try another choice' }).click()
        }
      }
      const media = '/i/' + 'a'.repeat(64)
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
        assert.match(await gallery.locator('img').getAttribute('src'), new RegExp(media))
        if (variant) assert.ok((await gallery.locator('img').getAttribute('src')).endsWith(variant))
      }
      artworkDelivery = undefined
    } else {
      await page.goto(origin + '/en/play/night-courier')
      await loaded()
      assert.equal(await page.locator('.reader-source-notice').count(), 0)
    }
    await context.close()
  }
  console.log('PASS mobile Worker with JavaScript enabled and disabled, baseline and reviewed overlays, source drift, fragment links, release mismatch, late scenes, Mio, and all Tidepost choices')
} finally {
  await browser?.close()
  await mixedDirectory?.close()
  await translation.close()
  globalThis.fetch = upstreamFetch
  await new Promise(resolve => server.close(resolve))
}
