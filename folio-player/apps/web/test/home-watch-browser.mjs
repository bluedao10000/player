import assert from 'node:assert/strict'
import { createServer as createHTTPServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const first = { work: 'station', chapter: 'episode-four', episode: 4, workName: '末班站台', revision: 7 }
const second = { work: 'lighthouse', chapter: 'episode-three', episode: 3, workName: '灯塔电台', revision: 11 }
const scheduled = { ...first, chapter: 'episode-five', episode: 5, status: 'scheduled' }
const reading = target => `/work/${target.work}/chapter/${target.chapter}`
const chat = target => reading(target) + `?roleplay=1&latestRevision=${target.revision}#episode-roleplay`
const latest = [first, second].map(target => ({ ...target, status: 'aired', href: reading(target), image: '/art/bebop/old-town.webp',
  airedAt: '2026-12-01T10:00:00Z', availableAt: '2026-12-01T11:00:00Z' }))
const weekly = [...latest, scheduled, ...Array.from({ length: 22 }, (_, i) => ({
  ...scheduled, chapter: 'episode-' + (i + 6), episode: i + 6,
}))]
const upstream = createHTTPServer((request, response) => {
  const [path] = request.url.split('?')
  const items = path.endsWith('/latest-updates') ? latest : path.endsWith('/weekly-updates') ? weekly : []
  response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ items }))
})
await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve))
process.env.KNOWLEDGE_API_URL = 'http://127.0.0.1:' + upstream.address().port
const vite = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), server: { port: 0, ws: false } })
const reader = { id: '60000000-0000-4000-a000-000000000001', pending: false, bookmarks: [], positions: [] }
const guest = { id: '70000000-0000-4000-a000-000000000001' }
let browser
try {
  await vite.listen()
  const origin = 'http://127.0.0.1:' + vite.httpServer.address().port
  browser = await chromium.launch(process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN } : {})

  async function source(override = {}, javaScriptEnabled = true) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, javaScriptEnabled })
    const page = await context.newPage()
    page.setDefaultTimeout(8000)
    page.setDefaultNavigationTimeout(20_000)
    await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
    const state = { reader: null, watched: false, failedStatus: false, changedRevision: false, ...override }
    const writes = []
    await context.route('**/reader-auth/**', async route => {
      const request = route.request()
      const { pathname } = new URL(request.url())
      const path = pathname.slice('/reader-auth/'.length)
      const json = (value, status = 200) => route.fulfill({ status, json: value })
      const target = path.startsWith('roleplay/' + second.work) ? second : first
      const episode = { workTitle: target.workName, entries: [{
        id: 'platform', characterName: '小雪', label: '末班车', prompt: '还在等谁？',
      }], episode: target.episode, revision: state.changedRevision ? target.revision + 1 : target.revision, status: 'aired', watched: state.watched }
      if (path === 'state') return json(state.reader)
      if (path === 'weekly-follows') return json({ works: [] })
      if (path === 'weekly-watches') return json({ watched: [] })
      if (path.endsWith('/status')) {
        if (state.statusGate) await state.statusGate
        return state.failedStatus ? json({}, 503) : json(episode)
      }
      if (path === 'guest/session' || path.endsWith('/confirm')) {
        writes.push({ path, reader: request.headers()['x-reader-id'], body: request.postDataJSON() })
        if (path === 'guest/session') return json(guest)
        if (state.confirmConflict) return json({ code: 'revision_changed' }, 409)
        return json({ ...episode, watched: true })
      }
      if (path.startsWith('roleplay/')) {
        if (state.switchAccount) state.reader = reader
        return state.noGuestCookie ? json({}, 401) : json(episode)
      }
      return json({})
    })
    await context.route('**/work/*/chapter/*', route => route.fulfill({
      contentType: 'text/html', body: '<!doctype html><h1>这一集的普通或角色入口</h1>',
    }))
    if (!javaScriptEnabled) {
      const { landing } = await vite.ssrLoadModule('/src/features/seo/landing.server.ts')
      await context.route(origin + '/', async route => route.fulfill({
        contentType: 'text/html', body: await (await landing(new URL(origin))).text(),
      }))
    }
    await page.goto(origin, { waitUntil: 'domcontentloaded' })
    return { context, page, state, writes, origin }
  }

  const trial = await source({ noGuestCookie: true })
  const hero = trial.page.getByRole('button', { name: '看完了，聊第 4 集' })
  const title = trial.page.getByRole('heading', { name: /末班站台/ }).getByRole('link')
  await hero.waitFor()
  assert.deepEqual(trial.writes, [])
  await title.click()
  assert.equal(trial.page.url(), trial.origin + reading(first))
  const opened = await trial.context.newPage()
  await opened.goto(trial.origin + chat(first))
  assert.equal(opened.url(), trial.origin + chat(first))
  await opened.close()
  await trial.page.goBack({ waitUntil: 'domcontentloaded' })
  await trial.page.reload({ waitUntil: 'domcontentloaded' })
  await hero.waitFor()
  assert.deepEqual(trial.writes, [])
  const cover = trial.page.locator('.folio-agent-cover')
  assert.equal(await cover.getAttribute('href'), reading(first))
  const coverBounds = await cover.boundingBox()
  await cover.click({ position: { x: coverBounds.width - 8, y: coverBounds.height - 8 } })
  assert.equal(trial.page.url(), trial.origin + reading(first))
  await trial.page.goBack({ waitUntil: 'domcontentloaded' })
  assert.deepEqual(trial.writes, [])
  const reads = []
  trial.page.on('request', request => {
    const { pathname } = new URL(request.url())
    if (request.method() === 'GET' && pathname.startsWith('/reader-auth/roleplay/')) reads.push(pathname)
  })
  await trial.page.evaluate(() => {
    window.intermediate = []
    new MutationObserver(() => {
      if (/正在打开|分集角色对话/.test(document.body.textContent)) window.intermediate.push(document.body.innerText)
    }).observe(document.body, { childList: true, subtree: true, characterData: true })
  })
  await hero.dblclick()
  await trial.page.waitForURL(trial.origin + chat(first))
  await trial.page.locator('#episode-roleplay textarea').waitFor()
  assert.deepEqual(await trial.page.evaluate(() => window.intermediate), [])
  assert.deepEqual(reads.sort(), ['/reader-auth/roleplay/station/episode-four', '/reader-auth/roleplay/station/episode-four/status'])
  assert.deepEqual(trial.writes.map(({ path, reader, body }) => [path, reader, body]), [
    ['guest/session', '', {}],
    ['roleplay/station/episode-four/confirm', guest.id, { watched: true, expectedRevision: 7, expectedEpisode: 4 }],
  ])
  await trial.context.close()

  const watched = await source({ watched: true })
  assert.equal(await watched.page.evaluate(() => sessionStorage.getItem('folio.guest-id')), null)
  await watched.page.getByRole('button', { name: '看完了，聊第 3 集' }).click()
  await watched.page.waitForURL(watched.origin + chat(second))
  await watched.page.locator('#episode-roleplay textarea').waitFor()
  assert.deepEqual(watched.writes, [])
  await watched.context.close()

  const stale = await source({ reader, changedRevision: true })
  await stale.page.getByRole('button', { name: '看完了，聊第 4 集' }).click()
  await stale.page.getByText('本集的角色场景已更新，请重新选择。').waitFor()
  assert.equal(stale.page.url(), stale.origin + '/')
  assert.deepEqual(stale.writes, [])
  assert.equal(await stale.page.getByRole('link', { name: '查看本集场景' }).getAttribute('href'), reading(first) + '?roleplay=1#episode-roleplay')
  await stale.context.close()

  const conflict = await source({ reader, confirmConflict: true })
  await conflict.page.getByRole('button', { name: '看完了，聊第 4 集' }).click()
  await conflict.page.getByText('本集的角色场景已更新，请重新选择。').waitFor()
  assert.equal(conflict.page.url(), conflict.origin + '/')
  assert.deepEqual(conflict.writes, [{
    path: 'roleplay/station/episode-four/confirm', reader: reader.id,
    body: { watched: true, expectedRevision: 7, expectedEpisode: 4 },
  }])
  await conflict.context.close()

  const changed = await source({ switchAccount: true })
  await changed.page.getByRole('button', { name: '看完了，聊第 4 集' }).click()
  await changed.page.getByText('登录状态已变化，请确认后再试。').waitFor()
  assert.deepEqual(changed.writes, [])
  await changed.page.getByRole('button', { name: '看完了，聊第 4 集' }).click()
  await changed.page.waitForURL(changed.origin + chat(first))
  assert.equal(changed.writes[0].reader, reader.id)
  await changed.context.close()

  let releaseStatus
  const hidden = await source({ reader, statusGate: new Promise(resolve => { releaseStatus = resolve }) })
  const interruptedRequest = hidden.page.waitForRequest('**/reader-auth/roleplay/station/episode-four/status')
  await hidden.page.getByRole('button', { name: '看完了，聊第 4 集' }).click()
  await interruptedRequest
  await hidden.page.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }))
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
  })
  releaseStatus()
  const restored = hidden.page.getByRole('button', { name: '看完了，聊第 4 集' })
  await restored.waitFor()
  assert.deepEqual(hidden.writes, [])
  await restored.click()
  await hidden.page.waitForURL(hidden.origin + chat(first))
  assert.equal(hidden.writes.length, 1)
  await hidden.context.close()

  const retry = await source({ failedStatus: true, reader })
  const retryButton = retry.page.getByRole('button', { name: '看完了，聊第 4 集' })
  await retryButton.click()
  await retry.page.getByText('暂时连不上本集对话，请重试。').waitFor()
  assert.deepEqual(retry.writes, [])
  retry.state.failedStatus = false
  await retryButton.click()
  await retry.page.waitForURL(retry.origin + chat(first))
  assert.equal(retry.writes.length, 1)
  await retry.context.close()

  const disabled = await source({}, false)
  assert.equal(await disabled.page.getByRole('button', { name: /看完了，聊/ }).count(), 0)
  for (const js of [disabled, await source()]) {
    const week = js.page.getByRole('region', { name: '本周更新' })
    await week.waitFor()
    const filing = js.page.locator('footer').getByRole('link', { name: '闽ICP备2021001278号-1', exact: true })
    assert.equal(await filing.count(), 1)
    assert.equal(await filing.getAttribute('href'), 'https://beian.miit.gov.cn/')
    assert.equal(await filing.getAttribute('target'), '_blank')
    for (const width of [1280, 390]) {
      await js.page.setViewportSize({ width, height: 844 })
      await filing.click({ trial: true })
      assert(await js.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    }
    assert.equal(await week.locator('.folio-weekly-row:visible').count(), 24)
    await week.locator('summary').click()
    assert.equal(await week.locator('.folio-weekly-row:visible').count(), 25)
    assert.equal(await week.locator('.folio-weekly-row').last().getAttribute('href'), '/work/station')
    if (js !== disabled) await js.context.close()
  }
  await disabled.page.getByRole('link', { name: '聊第 4 集' }).click()
  assert.equal(disabled.page.url(), disabled.origin + chat(first))
  assert.deepEqual(disabled.writes, [])
  await disabled.context.close()
  console.log('PASS home watch entry, reading navigation, guest and account paths, stale recovery, page lifecycle, and no-script links')
} finally {
  await browser?.close()
  await vite.close()
  upstream.close()
}
