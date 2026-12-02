import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { createServer } from 'vite'

const api = process.env.KNOWLEDGE_API_URL
const token = process.env.FOLIO_TEST_READER_TOKEN
assert.ok(api && token)
const vite = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), server: { port: 0, ws: false } })
let browser
try {
  await vite.listen()
  const url = new URL('http://127.0.0.1:' + vite.httpServer.address().port)
  browser = await chromium.launch()
  const guest = await browser.newPage()
  await guest.goto(new URL('/work/tidepost?explore=1', url).href)
  await guest.getByRole('button', { name: '带我看看《海风里的夜班邮差》这段', exact: true }).click()
  await guest.waitForURL(u => u.pathname === '/login')
  const loginReturn = new URL(new URL(guest.url()).searchParams.get('returnTo'), url)
  assert.equal(loginReturn.searchParams.get('chapter'), 'night-courier')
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
  await composer.fill('末班渡船上发生了什么？')
  const firstPost = page.waitForResponse(r => new URL(r.url()).pathname === endpoint && r.request().method() === 'POST', { timeout: 8000 })
  await page.getByRole('button', { name: '发送' }).click()
  const first = await firstPost
  assert.equal(first.status(), 200, await first.text())
  await page.getByText('这个细节还没法确认。', { exact: true }).waitFor()

  await page.reload()
  await page.getByText('这个细节还没法确认。', { exact: true }).waitFor()
  await page.getByRole('button', { name: '挑个话题' }).click()
  const scopedPost = page.waitForResponse(r => new URL(r.url()).pathname === endpoint && r.request().method() === 'POST')
  await page.getByRole('button', { name: '开头讲的是哪件事？', exact: true }).click()
  const reply = await scopedPost
  assert.equal(reply.status(), 200, await reply.text())
  assert.equal((await reply.json()).chapter, secondChapter)
  await page.getByText('这个细节还没法确认。', { exact: true }).nth(1).waitFor()
  assert.deepEqual(submitted.map(({ chapter, scene, session }) => ({ chapter, scene, session })), [
    { chapter: secondChapter, scene: '', session: pinned },
    { chapter: secondChapter, scene: '', session: pinned },
  ])

  await page.getByRole('button', { name: '挑个话题' }).click()
  const switchPost = page.waitForResponse(r => new URL(r.url()).pathname === endpoint && r.request().method() === 'POST')
  await page.getByRole('button', { name: '带我看看《海风里的夜班邮差》这段', exact: true }).click()
  const switched = await switchPost
  assert.equal(switched.status(), 200, await switched.text())
  assert.equal((await switched.json()).chapter, 'night-courier')
  assert.equal(submitted.at(-1).chapter, 'night-courier')
  assert.equal(submitted.at(-1).session, pinned)
} finally {
  await browser?.close()
  await vite.close()
}
