import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

// Fixture: a disposable logged-in reader with one completed, cited exploration turn.
const {
  KNOWLEDGE_API_URL: api,
  FOLIO_TEST_READER_TOKEN: token,
  FOLIO_TEST_WORK: work,
  FOLIO_TEST_SESSION: session,
} = process.env
assert.ok(api && token && work && session, 'Supply the isolated reader API, token, work and session')
assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(new URL(api).hostname))
const vite = await createServer({
  root: fileURLToPath(new URL('..', import.meta.url)),
  server: { port: 0, ws: false },
})
let browser
try {
  await vite.listen()
  const origin = 'http://127.0.0.1:' + vite.httpServer.address().port
  browser = await chromium.launch({ executablePath: process.env.FOLIO_BROWSER_CHROME, channel: process.env.FOLIO_TEST_BROWSER_CHANNEL || undefined })
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } })
  await context.addCookies([{ name: 'folio_reader', value: token, url: origin }])
  const page = await context.newPage()
  await page.goto(
    origin + '/work/' + encodeURIComponent(work) + '?explore=1&session=' + encodeURIComponent(session),
  )
  await page.getByText('我的故事线', { exact: true }).click()
  const create = page.getByRole('button', { name: '新建故事线' })
  async function createBranch() {
    const created = page.waitForResponse(
      (r) => r.request().method() === 'POST' && new URL(r.url()).pathname.endsWith('/branches'),
    )
    await create.click()
    const response = await created
    assert.ok(response.ok(), await response.text())
    const { branch } = await response.json()
    await page.waitForFunction(
      (id) => document.querySelector('.story-branch-body select')?.value === id, branch.id,
    )
    return branch.id
  }
  const first = await createBranch()
  await createBranch()
  await page.getByLabel('下一幕想发生什么？').fill('在这个港口写一封未寄出的告别信。')
  assert.ok(await page.getByRole('button', { name: '续写这一幕' }).isEnabled())
  await page.getByLabel('对比另一条故事线').selectOption(first)
  await page.getByRole('button', { name: '看看哪里不同' }).click()
  await page.getByText('这两条故事线目前没有差别。', { exact: true }).waitFor()
  await page.getByText('加一条故事约定', { exact: true }).click()
  const agreement = '这条支线只写信件送达之前的事。'
  await page.getByLabel('这条故事线要记住什么前提？').fill(agreement)
  await page.getByRole('button', { name: '保存约定' }).click()
  await page.getByRole('heading', { name: new RegExp(agreement) }).waitFor()
  await page.getByRole('button', { name: '看看哪里不同' }).click()
  await page.getByText(new RegExp('记忆 / .+' + agreement)).waitFor()
  const restored = page.waitForResponse(
    (r) => r.request().method() === 'POST' && new URL(r.url()).pathname.endsWith('/rollback'),
  )
  await page.getByRole('button', { name: '回到这一幕重开' }).click()
  const result = await restored
  assert.ok(result.ok(), await result.text())
  const { branch: restoredBranch } = await result.json()
  assert.equal(restoredBranch.parentRevision, 0)
  await page.waitForFunction(
    (id) => document.querySelector('.story-branch-body select')?.value === id,
    restoredBranch.id,
  )
  assert.equal(await page.getByRole('heading', { name: new RegExp(agreement) }).count(), 0)
  console.log(
    'Mobile reader created two branches, saved and compared a private agreement, then restored the earlier checkpoint.',
  )
} finally {
  await browser?.close()
  await vite.close()
}
