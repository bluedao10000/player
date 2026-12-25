import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const api = process.env.KNOWLEDGE_API_URL
const token = process.env.FOLIO_TEST_READER_TOKEN
assert.ok(api && token !== undefined)
const vite = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), server: { port: 0, ws: false } })
let browser
try {
  await vite.listen()
  const url = new URL('http://127.0.0.1:' + vite.httpServer.address().port)
  browser = await chromium.launch(process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN } : {})
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } })
  if (token) await context.addCookies([{ name: 'folio_reader', value: token, url: url.href }])
  const page = await context.newPage()
  page.setDefaultTimeout(10000)
  const base = '/reader-auth/exploration/tidepost'
  const isEvents = url => url.pathname.startsWith(base + '/turns/') && url.pathname.endsWith('/events')
  const isSnapshot = url => url.pathname.startsWith(base + '/turns/') && !isEvents(url)
  const stopButton = page.getByRole('button', { name: '停止回答' })
  const answer = page.locator('.wc-answer p').filter({ hasText: /^邮局的灯亮了。$/ })
  async function release(step) {
    const response = await fetch(new URL('/internal/test/exploration-stream/' + step, api), { method: 'POST' })
    assert.equal(response.status, 204)
  }
  async function ask(question) {
    await page.getByRole('textbox', { name: /关于.+的问题/ }).fill(question)
    await page.getByRole('button', { name: '发送' }).click()
  }

  await page.goto(new URL('/work/tidepost?explore=1', url).href)
  if (token) await page.waitForURL(u => u.searchParams.has('session'))
  else await page.getByRole('link', { name: '登录保存对话' }).waitFor()
  const connected = page.waitForResponse(r => isEvents(new URL(r.url())) && r.ok())
  let sessionPolls = 0
  const countSessionPoll = request => {
    if (request.method() === 'GET' && new URL(request.url()).pathname === base) sessionPolls++
  }
  await ask('灯是谁点亮的？')
  assert.match((await connected).headers()['content-type'], /^text\/event-stream/)
  await page.waitForURL(u => u.searchParams.has('session'))
  const session = new URL(page.url()).searchParams.get('session')
  const waiter = page.getByText('正在翻小本本对这段剧情…', { exact: true }).first()
  await waiter.waitFor()
  await release('preview')
  await answer.waitFor()
  await waiter.waitFor({ state: 'hidden' })
  assert.equal(await answer.count(), 1)
  assert.equal(await stopButton.isVisible(), true)
  page.on('request', countSessionPoll)
  await new Promise(resolve => setTimeout(resolve, 1600))
  page.off('request', countSessionPoll)
  assert.equal(sessionPolls, 0)
  await release('checkpoint')
  await page.getByRole('link', { name: /角色图鉴.*阿澪/ }).waitFor()
  assert.equal(await answer.count(), 1)
  const terminalRefresh = page.waitForResponse(r => new URL(r.url()).pathname === base && r.request().method() === 'GET')
  await release('finish')
  assert.equal((await terminalRefresh).status(), 200)
  await stopButton.waitFor({ state: 'hidden' })
  await page.reload()
  await answer.waitFor()

  await page.route(url => isEvents(url), route => route.fulfill({
    status: 409, json: { code: 'stream_unavailable', error: '使用回合快照' },
  }))
  await page.goto(new URL('/work/tidepost/scene/unstamped-letter?explore=1&session=' + session, url).href)
  const unsupported = page.waitForResponse(r => isEvents(new URL(r.url())) && r.status() === 409)
  const firstPoll = page.waitForResponse(r => isSnapshot(new URL(r.url())) && r.status() === 200)
  await ask('再问一个问题。')
  await unsupported
  const polled = await firstPoll
  assert.equal((await polled.json()).turn.status, 'running')
  await stopButton.click()
  await page.getByText('已停止', { exact: true }).waitFor()
  await stopButton.waitFor({ state: 'hidden' })
} finally {
  await browser?.close()
  await vite.close()
}
