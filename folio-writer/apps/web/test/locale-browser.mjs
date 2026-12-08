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
const chapters = seed.chapters.map((chapter, i) => ({ ...chapter, title: chapter.name, label: i === 0 ? '第 1 集' : chapter.label }))
const chapter = chapters[0]
const scenes = chapter.scenes.map(scene => ({ ...scene, title: scene.name, chapter_slug: chapter.slug,
  href: `/work/tidepost/scene/${scene.slug}` }))
const blocks = chapter.blocks.map(block => ({ ...block, anchors: [
  'reading-' + block.key, ...scenes.filter(scene => scene.block === block.key).map(scene => 'passage-' + scene.slug),
] }))
const detail = { chapter, work, blocks, content_kind: 'original', scenes }
const scene = scenes[0]
const casts = seed.people.map(person => ({ ...person, href: person.href ?? '/work/tidepost/character/' + person.slug }))
const overview = { work, chapters, scenes, characters: casts, storylines: [], completed_scope: null }
const discovery = { items: [{ ...work, chapters, characters: casts, scene }] }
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
    if (url.pathname.endsWith('/characters/mio')) return Response.json({
      work, character: casts[0], appearances: chapters, intro: '白帆港的邮差。', scene_previews: scenes, attribution: [],
    })
    if (url.pathname.endsWith('/worlds/tidepost')) return Response.json(overview)
    if (url.pathname.endsWith('/chapters/' + chapter.slug)) return Response.json(detail)
    if (url.pathname.endsWith('/scenes/' + scene.slug)) {
      return Response.json({ scene, work, chapter, scene_cast: casts.slice(0, 1), attribution: [],
        return_to: { href: chapter.href + '#passage-' + scene.slug } })
    }
    return new Response(null, { status: 404 })
  }
  if (url.origin === businessOrigin) {
    if (url.pathname.endsWith('/verify')) return Response.json({ error: '验证码无效。' }, { status: 400 })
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
  console.log('PASS mobile release candidate with JavaScript enabled and disabled, locale cookies, raw query and fragments, mounted heads, and concurrent requests')
} finally {
  await browser?.close()
  globalThis.fetch = upstreamFetch
  await new Promise(resolve => server.close(resolve))
}
