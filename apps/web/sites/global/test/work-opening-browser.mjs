import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const upstream = process.env.KNOWLEDGE_API_URL
assert.ok(upstream, 'set KNOWLEDGE_API_URL to the public knowledge API origin')
const path = '/work/look-back-film-2024'
const api = new URL('/api/v1/knowledge/worlds/look-back-film-2024', upstream).href
const work = await (await fetch(api)).json()
assert.equal(work.work.format, 'film')
assert.equal(work.storylines[0].chapters[0].label, '第 1 集')
assert.deepEqual(work.scenes.map(scene => scene.slug), ['back-at-the-desk'])
const detail = await (await fetch(api + '/scenes/back-at-the-desk')).json()
const ending = detail.scene.text
assert.ok(ending.length > 20)

const vite = await createServer({
  root: fileURLToPath(new URL('..', import.meta.url)),
  server: { port: 0, ws: false },
})
let browser
try {
  await vite.listen()
  const origin = 'http://127.0.0.1:' + vite.httpServer.address().port
  const ssr = await fetch(origin + path)
  assert.equal(ssr.status, 200)
  const html = await ssr.text()
  assert.ok(html.includes('蓦然回首') && !html.includes(ending) && !html.includes('id="current-scene"'))

  const { landing } = await vite.ssrLoadModule('/src/features/seo/landing.server.ts')
  const staticPage = await landing(new URL(origin + path))
  assert.equal(staticPage.status, 200)
  const noScript = await staticPage.text()
  assert.ok(noScript.includes('蓦然回首') && !noScript.includes(ending) && !noScript.includes('开场场景'))

  browser = await chromium.launch({ executablePath: process.env.FOLIO_BROWSER_CHROME })
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
  const sceneRequests = []
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
  page.on('request', request => {
    if (request.url().includes('/scenes/')) sceneRequests.push(request.url())
  })
  await page.goto(origin + path)
  await page.getByRole('heading', { level: 1, name: '蓦然回首', exact: true }).waitFor()
  assert.equal(await page.getByText(ending, { exact: true }).count(), 0)
  assert.equal(await page.getByText('第 1 集', { exact: true }).count(), 0)
  assert.equal(await page.getByText('全片导读', { exact: true }).count(), 1)
  assert.equal(sceneRequests.length, 0)
  await page.getByText('本篇场景', { exact: true }).click()
  await page.locator('.wo-scene-list a').filter({ has: page.getByText('回到画桌', { exact: true }) }).click()
  await page.getByText(ending, { exact: true }).waitFor()
  console.log('PASS published Look Back, H5 SSR, no-script SEO, mobile navigation, and the explicit ending')
} finally {
  await browser?.close()
  await vite.close()
}
