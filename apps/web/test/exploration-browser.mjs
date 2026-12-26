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
  browser = await chromium.launch(process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN } : {})
  async function claim(page, email, code) {
    const link = page.getByRole('link', { name: '登录继续聊' })
    const returnTo = new URL(await link.getAttribute('href'), url).searchParams.get('returnTo')
    const response = await page.request.post(new URL('/reader-auth/verify', url).href, {
      headers: { origin: url.origin }, data: { email, code },
    })
    assert.equal(response.status(), 204)
    assert.ok(!(await page.context().cookies()).some(cookie => cookie.name === 'folio_guest'))
    const destination = new URL(returnTo, url).href
    if (page.url() === destination) await page.reload()
    else await page.goto(destination)
  }
  const guest = await browser.newPage()
  guest.setDefaultTimeout(10000)
  await guest.goto(new URL('/work/tidepost?prompt=' + encodeURIComponent('带我看看这部作品。'), url).href)
  const guestComposer = guest.getByRole('textbox', { name: /关于.+的问题/ })
  await guest.waitForFunction(() => document.querySelector('textarea')?.value === '带我看看这部作品。')
  assert.ok(!(await guest.context().cookies()).some(cookie => cookie.name === 'folio_guest'))
  const send = guest.getByRole('button', { name: '发送' })
  const attempts = []
  await guest.route('**/reader-auth/exploration/tidepost', async route => {
    if (route.request().method() !== 'POST') return route.continue()
    attempts.push(route.request().postDataJSON())
    if (attempts.length === 1) return route.abort('internetdisconnected')
    return route.continue()
  })
  await send.click()
  await guest.getByRole('button', { name: '重新发送' }).click()
  await guest.waitForURL(u => u.searchParams.has('session'))
  assert.deepEqual(attempts[0], attempts[1], 'network retry must replay the same turn ID and payload')
  await guest.unroute('**/reader-auth/exploration/tidepost')
  const trialSession = new URL(guest.url()).searchParams.get('session')
  const answers = guest.getByText('这个细节还没法确认。', { exact: true })
  await answers.first().waitFor()
  assert.equal(await (await guest.request.get(new URL('/reader-auth/state', url).href)).json(), null)
  await guest.reload()
  await answers.first().waitFor()
  await guestComposer.fill('邮局在哪里？')
  await send.click()
  await answers.nth(1).waitFor()
  for (let turn = 3; turn <= 10; turn++) {
    await guestComposer.fill(`第${turn}个问题`)
    await send.click()
    await answers.nth(turn - 1).waitFor()
  }
  await guestComposer.fill('第十一个问题')
  await send.click()
  await guest.getByText(/免费试聊 10 轮已用完/).waitFor()
  assert.equal(await guestComposer.inputValue(), '第十一个问题')
  assert.equal(await guest.evaluate(session => sessionStorage.getItem('folio.work-question.tidepost.' + session), trialSession), '第十一个问题')
  await claim(guest, 'guest-work@example.invalid', process.env.FOLIO_TEST_WORK_CODE)
  await answers.nth(9).waitFor()
  assert.equal(new URL(guest.url()).searchParams.get('session'), trialSession)
  await guest.waitForFunction(() => document.querySelector('textarea')?.value === '第十一个问题')
  await send.click()
  await answers.nth(10).waitFor()
  await guest.close()

  const role = await browser.newPage()
  role.setDefaultTimeout(10000)
  const roleWrites = []
  const roleReads = []
  role.on('request', request => {
    const path = new URL(request.url()).pathname
    if (request.method() === 'POST' && path.startsWith('/reader-auth/roleplay/'))
      roleWrites.push({ path, input: request.postDataJSON() })
  })
  role.on('response', response => {
    const path = new URL(response.url()).pathname
    if (response.request().method() === 'GET' && (path.startsWith('/reader-auth/roleplay/') || path === '/reader-auth/state'))
      roleReads.push([path.includes('/sessions/') ? 'saved scene' : path.split('/').at(-1), response.status()])
  })
  await role.goto(new URL('/work/test-serial/chapter/chapter-four?roleplay=1#episode-roleplay', url).href)
  const confirm = role.getByRole('button', { name: '看完了，开始聊' })
  await confirm.waitFor()
  assert.ok(!(await role.context().cookies()).some(cookie => cookie.name === 'folio_guest'))
  assert.deepEqual(roleWrites, [])
  await confirm.click()
  const line = role.getByRole('textbox', { name: /^想对.+说什么？$/ })
  await role.locator('.scene-speaker').waitFor()
  assert.equal(await line.inputValue(), '')
  assert.equal(await role.locator('.scene-options button').count(), 1)
  assert.equal(await role.getByRole('log').textContent(), '')
  assert.deepEqual(roleWrites.map(write => write.path.split('/').at(-1)), ['confirm'])
  for (const text of ['你好', '你要去哪里？', ...Array.from({ length: 8 }, (_, i) => `再问一次 ${i + 3}？`), '我可以一起去吗？']) {
    await line.fill(text)
    await role.getByRole('button', { name: '发送' }).click()
    if (text !== '我可以一起去吗？') await role.getByRole('log').getByText(text, { exact: false }).waitFor()
  }
  await role.getByText(/免费试聊 10 轮已用完/).waitFor()
  const held = roleWrites.at(-1)
  await claim(role, 'guest-role@example.invalid', process.env.FOLIO_TEST_ROLE_CODE)
  try {
    await line.waitFor()
  } catch (cause) {
    const get = async path => {
      const response = await role.request.get(new URL(path, url).href)
      return { status: response.status(), data: await response.json().catch(() => undefined) }
    }
    const [account, episode, session] = await Promise.all([
      get('/reader-auth/state'), get('/reader-auth/roleplay/test-serial/chapter-four'), get(held.path),
    ])
    const diagnostics = {
      browserReads: roleReads, onRoleplayPage: new URL(role.url()).pathname.includes('/chapter-four'),
      draftSaved: await role.evaluate(() => Boolean(sessionStorage.getItem('folio.roleplay/test-serial/chapter-four'))),
      signInAction: await role.getByRole('link', { name: /登录/ }).count(),
      account: { status: account.status, signedIn: Boolean(account.data?.id), pending: account.data?.pending },
      episode: { status: episode.status, watched: episode.data?.watched, resumableSessions: episode.data?.sessions?.filter(item => item.resumable).length },
      session: { status: session.status, code: session.data?.code, mode: session.data?.state?.mode, turns: session.data?.state?.turns?.length },
    }
    throw new Error('Roleplay did not restore its composer after login: ' + JSON.stringify(diagnostics), { cause })
  }
  assert.equal(new URL(role.url()).hash, '#episode-roleplay')
  assert.equal(await line.inputValue(), '我可以一起去吗？')
  assert.equal(await confirm.count(), 0)
  assert.deepEqual(roleWrites.at(-1), held)
  await role.getByRole('button', { name: '发送' }).click()
  await role.getByRole('log').getByText('我可以一起去吗？', { exact: true }).waitFor()
  assert.deepEqual(roleWrites.at(-1), held)
  await role.close()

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
  await page.getByRole('button', { name: /末班渡船从哪儿开走？/ }).waitFor()
  assert.equal(await page.getByRole('button', { name: '白帆港为什么让人想留下？' }).count(), 0)
  await page.getByRole('button', { name: /末班渡船从哪儿开走？/ }).click()
  assert.equal(await composer.inputValue(), '末班渡船从哪儿开走？')
  assert.equal(submitted.length, 0, 'clicking a topic suggestion must fill draft instead of auto-sending')
  const firstPost = page.waitForResponse(r => new URL(r.url()).pathname === endpoint && r.request().method() === 'POST', { timeout: 8000 })
  await page.getByRole('button', { name: '发送' }).click()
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
  await page.locator('.exploration header').getByText(/聊聊《/).waitFor()
  await composer.fill('邮局里先发生了什么？')
  const switchPost = page.waitForResponse(r => new URL(r.url()).pathname === endpoint && r.request().method() === 'POST')
  await page.getByRole('button', { name: '发送' }).click()
  const switched = await switchPost
  assert.equal(switched.status(), 200, await switched.text())
  assert.equal((await switched.json()).chapter, 'night-courier')
  assert.equal(submitted.at(-1).chapter, 'night-courier')
  assert.equal(submitted.at(-1).session, pinned)

  const unavailable = '10000000-0000-4000-8000-000000000001'
  await page.goto(new URL(root + '?explore=1&session=' + unavailable, url).href)
  await page.getByText('这段对话暂时打不开。').waitFor()
  await page.getByRole('link', { name: '回到剧情问答' }).click()
  await page.waitForURL(current => current.searchParams.has('session') && current.searchParams.get('session') !== unavailable)
} finally {
  await browser?.close()
  await vite.close()
}
