import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const api = process.env.KNOWLEDGE_API_URL
const token = process.env.FOLIO_TEST_READER_TOKEN
assert.ok(api && token)
const vite = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), server: { port: 0, ws: false } })
let browser
try {
  await vite.listen()
  const url = new URL('http://127.0.0.1:' + vite.httpServer.address().port)
  browser = await chromium.launch({ executablePath: process.env.FOLIO_BROWSER_CHROME })
  const guest = await browser.newPage()
  await guest.goto(new URL('/work/tidepost?explore=1', url).href)
  await guest.getByText('登录后就能保存对话，下次接着聊。', { exact: true }).waitFor()
  const guestComposer = guest.getByRole('textbox', { name: /关于.+的问题/ })
  await guestComposer.pressSequentially('带我看看这部作品。')
  await guest.getByRole('button', { name: '发送' }).click()
  await guest.waitForURL(u => u.pathname === '/login')
  const loginReturn = new URL(new URL(guest.url()).searchParams.get('returnTo'), url)
  assert.equal(loginReturn.pathname, '/work/tidepost')
  assert.equal(loginReturn.searchParams.get('contextKind'), 'work')
  await guest.context().addCookies([{ name: 'folio_reader', value: token, url: url.href }])
  await guest.goto(loginReturn.href)
  await guest.waitForURL(u => u.searchParams.has('session'))
  await guest.waitForFunction(() => document.querySelector('textarea')?.value === '带我看看这部作品。')
  await guest.getByRole('button', { name: '发送' }).click()
  await guest.getByText('这个细节还没法确认。', { exact: true }).waitFor()
  await guest.close()

  const context = await browser.newContext({ viewport: { width: 390, height: 844 } })
  await context.addCookies([{ name: 'folio_reader', value: token, url: url.href }])
  const page = await context.newPage()
  page.setDefaultTimeout(10000)
  const root = '/work/tidepost'
  const secondChapter = 'last-ferry'
  const endpoint = '/reader-auth/exploration/tidepost'
  const submitted = []
  page.on('request', request => {
    if (new URL(request.url()).pathname === endpoint && request.method() === 'POST')
      submitted.push({ ...request.postDataJSON(), session: new URL(request.url()).searchParams.get('session') })
  })

  await page.goto(new URL(root + '?explore=1&chapter=' + secondChapter, url).href)
  await page.waitForURL(u => u.searchParams.has('session') && !u.searchParams.has('chapter'))
  const pinned = new URL(page.url()).searchParams.get('session')
  const composer = page.getByRole('textbox', { name: /关于.+的问题/ })
  const topic = text => page.locator('.wc-shortcuts button').filter({ has: page.getByText(text, { exact: true }) })
  const chapterTopic = topic('末班渡船从哪儿开走？')
  await chapterTopic.waitFor()
  assert.equal(await topic('白帆港为什么让人想留下？').count(), 0)
  const firstPost = page.waitForResponse(r => new URL(r.url()).pathname === endpoint && r.request().method() === 'POST', { timeout: 8000 })
  await chapterTopic.click()
  const first = await firstPost
  assert.equal(first.status(), 200, await first.text())
  await page.getByText('这个细节还没法确认。', { exact: true }).waitFor()

  await page.reload()
  await page.getByText('这个细节还没法确认。', { exact: true }).waitFor()
  await composer.fill('这一集开头发生了什么？')
  const scopedPost = page.waitForResponse(r => new URL(r.url()).pathname === endpoint && r.request().method() === 'POST')
  await page.getByRole('button', { name: '发送' }).click()
  const reply = await scopedPost
  assert.equal(reply.status(), 200, await reply.text())
  assert.equal((await reply.json()).chapter, secondChapter)
  await page.getByText('这个细节还没法确认。', { exact: true }).nth(1).waitFor()
  assert.deepEqual(submitted.map(({ chapter, scene, session, contextKind }) => ({ chapter, scene, session, contextKind })), [
    { chapter: secondChapter, scene: '', session: pinned, contextKind: 'chapter' },
    { chapter: secondChapter, scene: '', session: pinned, contextKind: 'chapter' },
  ])

  await page.goto(new URL('/work/tidepost/chapter/night-courier?explore=1&session=' + pinned, url).href)
  await page.locator('.exploration header').getByText(/^正在聊/).waitFor()
  await composer.fill('邮局里先发生了什么？')
  const switchPost = page.waitForResponse(r => new URL(r.url()).pathname === endpoint && r.request().method() === 'POST')
  await page.getByRole('button', { name: '发送' }).click()
  const switched = await switchPost
  assert.equal(switched.status(), 200, await switched.text())
  assert.equal((await switched.json()).chapter, 'night-courier')
  assert.equal(submitted.at(-1).chapter, 'night-courier')
  assert.equal(submitted.at(-1).session, pinned)
} finally {
  await browser?.close()
  await vite.close()
}
