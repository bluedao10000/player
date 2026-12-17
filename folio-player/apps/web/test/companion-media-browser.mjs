import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const { KNOWLEDGE_API_URL: api, FOLIO_TEST_READER_TOKEN: token, FOLIO_TEST_ASSET: asset, COMPANION_MEDIA_DRILL_DIR: dir } = process.env
assert.ok(api && token && asset && dir)
const vite = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), server: { port: 0, ws: false } })
let browser
try {
  await vite.listen()
  const origin = 'http://127.0.0.1:' + vite.httpServer.address().port
  const artPath = '/reader-auth/companion-art/' + asset + '/thumbnail'
  const exposurePath = '/reader-auth/companion-exposure'
  browser = await chromium.launch(process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN } : {})
  // Exercise the observer on an isolated API configured for test accounting.
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    userAgent: 'Mozilla/5.0 CompanionFixture Safari/605.1.15',
  })
  await context.addCookies([{ name: 'folio_reader', value: token, url: origin }])
  await context.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, 'webdriver', { get: () => false })
    if (!sessionStorage.getItem('fixture-choice-set')) {
      localStorage.setItem('folio.analytics.consent', 'off')
      sessionStorage.setItem('fixture-choice-set', '1')
    }
  })
  const page = await context.newPage()
  page.setDefaultTimeout(12_000)
  const exposed = []
  page.on('request', request => {
    if (new URL(request.url()).pathname === exposurePath) exposed.push(request.postDataJSON())
  })
  await page.goto(origin + '/work/tidepost?explore=1')
  await page.waitForURL(url => url.searchParams.has('session'))
  const connected = page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/events') && response.ok())
  await page.getByRole('textbox', { name: /关于.+的问题/ }).fill('红邮筒里面有什么？')
  await page.getByRole('button', { name: '发送' }).click()
  await connected
  assert.equal((await fetch(api + '/fixture-deliver', { method: 'POST' })).status, 204)
  await page.locator('.wc-answer p').getByText('红邮筒里有一封没贴邮票的信。', { exact: true }).waitFor()
  const downloaded = page.waitForResponse(response => new URL(response.url()).pathname === artPath)
  assert.equal((await fetch(api + '/fixture-publish', { method: 'POST' })).status, 204)

  const image = page.locator('.wc-setting-scene img')
  await image.scrollIntoViewIfNeeded()
  await image.evaluate(img => img.decode())
  const response = await downloaded
  assert.equal(response.status(), 200)
  assert.equal(response.headers()['content-type'], 'image/webp')
  assert.equal(response.headers()['cache-control'], 'no-store, no-transform')
  const digest = bytes => createHash('sha256').update(bytes).digest('hex')
  assert.equal(digest(await response.body()), digest(await readFile(join(dir, 'thumbnail.webp'))))
  assert.equal(await image.evaluate(img => img.naturalWidth), 240)
  assert.equal(exposed.length, 0)
  const report = page.waitForResponse(response => new URL(response.url()).pathname === exposurePath)
  await page.evaluate(() => {
    localStorage.setItem('folio.analytics.consent', new Date().toISOString())
    window.dispatchEvent(new Event('folio-analytics-choice'))
  })
  assert.equal((await report).status(), 204)
  assert.equal(exposed.length, 1)
  assert.equal(exposed[0].asset_id, asset)
  await page.screenshot({ path: join(dir, 'h5-companion-scene.png') })
  await page.reload()
  await image.scrollIntoViewIfNeeded()
  await image.evaluate(img => img.decode())
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  assert.equal(exposed.length, 1)
  console.log('scene card displayed; opted-out image excluded; visible opt-in counted once; history replay excluded')
} finally {
  await browser?.close()
  await vite.close()
}
