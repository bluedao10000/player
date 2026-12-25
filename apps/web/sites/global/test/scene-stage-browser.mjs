// Run against the built full-site bundle. All sessions and network responses stay in the fixture.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
const { chromium } = await import(process.env.FOLIO_BROWSER_PLAYWRIGHT ?? 'playwright-core')
const root = fileURLToPath(new URL('../dist/site', import.meta.url))
const html = readFileSync(root + '/index.html', 'utf8').replace('<html ', '<html data-folio-localized="true" data-folio-overlay="true" ')
const account = 'b9da87c0-cf15-4b86-814f-ef08a16a0c49'
const work = 'sekamajo-tv-2026'
const chapter = 'episode-11'
const entry = { id: 'casino', characterName: '罗娜', label: '王都赌场', prompt: '你最想试试什么？' }
const status = { episode: 11, status: 'aired', title: '测试作品', revision: 7 }
const browser = await chromium.launch({ executablePath: process.env.FOLIO_BROWSER_CHROME })
try {
  for (const [locale, name, width] of [['zh', '罗娜', 390], ['en', 'Lorna', 390], ['ja', 'ローナ', 1280], ['ko', '로나', 320]]) {
    const page = await browser.newPage({ viewport: { width, height: 844 }, reducedMotion: locale === 'en' ? 'no-preference' : 'reduce' })
    page.setDefaultTimeout(6000)
    const errors = [], turns = []
    let room, watched = false
    const href = '/' + locale + '/anime/' + work + '/chapter/' + chapter
    const url = 'https://reader.example' + href + '?roleplay=1&roleScene=casino&latestRevision=7#episode-roleplay'
    page.on('pageerror', err => errors.push(err.message))
    await page.addInitScript(() => {
      addEventListener('pagereveal', event => {
        window.transitionEnabled = Boolean(event.viewTransition)
      })
    })
    await page.route('**/*', route => {
      const req = route.request()
      const path = new URL(req.url()).pathname
      const json = value => route.fulfill({ json: value })
      if (path === '/start') {
        const styles = html.match(/<style>[^<]*<\/style>|<link rel="stylesheet"[^>]+>/g).join('')
        return route.fulfill({ contentType: 'text/html', body: '<!doctype html>' + styles +
          '<article class="folio-lead"><a href="' + url + '">Open</a></article>' })
      }
      if (req.resourceType() === 'document') return route.fulfill({ contentType: 'text/html', body: html })
      if (path.startsWith('/assets/')) return route.fulfill({ path: root + path })
      if (path.endsWith('/worlds/' + work)) {
        assert.ok(watched)
        return json({ work: { slug: work, title: 'Witch', href: '/work/' + work }, characters: [], scenes: [], storylines: [],
          chapters: [{ href, slug: chapter, episode: 11, title: 'Arrival', intro: 'New in town.' }] })
      }
      if (path.endsWith('/state')) return json({ id: account, pending: false })
      if (path.endsWith('/status')) return json(status)
      if (path.includes('/exploration/')) return json({ work, chapter, sessionId: account, turns: [], contextKind: 'chapter' })
      if (!path.includes('/roleplay/')) return json({})
      if (path.endsWith('/confirm')) watched = true
      const body = req.postDataJSON()
      if (path.endsWith('/sessions')) {
        assert.ok(!room)
        room = { id: body.id, scene: entry.id, entry, revisionChanged: false, state: { mode: 'acting', turns: [] } }
        return json(room)
      }
      if (path.includes('/sessions/')) {
        assert.ok(path.endsWith('/' + room.id))
        if (body) {
          turns.push(body)
          if (turns.length === 1) return route.fulfill({ status: 503, json: {} })
          room.state.turns.push({ id: body.id, text: body.text, answer: 'Received!', mode: 'acting', locale })
        }
        return json(room)
      }
      return json({ ...status, watched, entries: watched ? [entry] : [], sessions: room ? [{ id: room.id, scene: entry.id }] : [] })
    })
    await page.goto('https://reader.example/start')
    await page.locator('.folio-lead a').focus()
    const source = await page.locator('.folio-lead').evaluate(el => getComputedStyle(el).viewTransitionName)
    assert.equal(source, locale === 'en' ? 'episode-cover' : 'none')
    await page.locator('.folio-lead a').click()
    await page.locator('.episode-roleplay-enter').first().waitFor()
    if (await page.evaluate(() => 'onpagereveal' in window)) {
      assert.equal(await page.evaluate(() => window.transitionEnabled), locale === 'en')
    }
    assert.equal(await page.locator('.scene-stage').count(), 0)
    await page.locator('.episode-roleplay-enter').first().click()
    await page.getByText('New in town.', { exact: true }).first().waitFor()
    assert.equal(await page.locator('.scene-speaker strong').innerText(), name)
    const field = page.locator('.scene-role textarea')
    assert.equal(await field.inputValue(), '')
    await page.locator('.scene-options button').first().click()
    assert.ok(await field.inputValue())
    assert.ok(!room)
    await field.fill('private draft')
    await page.locator('.scene-switch button').last().click()
    await page.locator('.scene-ask textarea').fill('separate draft')
    await page.locator('.scene-switch button').first().click()
    assert.equal(await field.inputValue(), 'private draft')
    assert.equal(await page.locator('.scene-toolbar dialog input').inputValue(), url)
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await page.locator('.scene-compose button').last().click()
    await page.locator('[role=alert] button').first().click()
    await page.getByText(/Received!/).waitFor()
    assert.equal(await field.inputValue(), '')
    assert.equal(turns.length, 2)
    assert.equal(turns[0].locale, locale)
    assert.deepEqual(turns[0], turns[1])
    await page.reload()
    await page.getByText(/Received!/).waitFor()
    await page.goto(url.replace('latestRevision=7', 'latestRevision=6'))
    await page.locator('#episode-roleplay a').waitFor()
    assert.equal(await page.locator('.scene-stage').count(), 0)
    assert.deepEqual(errors, [])
    console.log(locale, 'PASS')
    await page.close()
  }
} finally { await browser.close() }
