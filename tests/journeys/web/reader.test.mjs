import assert from 'node:assert/strict'
import { before, after, test } from 'node:test'
import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { chromium } from 'playwright-core'
import { createFixture, episode, chapterPath, chatPath, character, answer, uuid4 } from './fixture.mjs'

let browser
const startedAt = new Date().toISOString()
const runId = startedAt.replace(/[:.]/g, '-') + '-' + randomUUID().slice(0, 8)
const artifacts = resolve(process.env.FOLIO_TEST_ARTIFACT_DIR || '.local/test-results/web-journeys', runId)
const report = { schema: 'folio-browser-contracts/v1', runId, startedAt, status: 'running', problems: [],
  scenarios: ['WEB-01', 'WEB-02', 'WEB-03', 'WEB-04', 'WEB-05'].map(id => ({ id, status: 'pending' })) }
const saveReport = () => writeFile(resolve(artifacts, 'report.json'), JSON.stringify(report, null, 2) + '\n')
before(async () => {
  await mkdir(artifacts, { recursive: true })
  await saveReport()
  try {
    const executablePath = process.env.CHROME_BIN || process.env.FOLIO_BROWSER_CHROME || process.env.CHROMIUM_EXECUTABLE ||
      ['/usr/bin/google-chrome', '/usr/bin/chromium', chromium.executablePath()].find(existsSync)
    assert.ok(executablePath, 'Chromium is required. Set CHROME_BIN to its executable or run npx playwright-core install chromium.')
    browser = await chromium.launch({ executablePath, chromiumSandbox: false, args: ['--disable-dev-shm-usage'] })
  } catch (error) {
    report.problems.push('Browser setup failed: ' + error.message)
    report.status = 'failed'
    for (const scenario of report.scenarios) Object.assign(scenario, { status: 'failed', phase: 'setup', error: error.message })
    await saveReport()
    throw error
  }
})
after(async () => {
  try { await browser?.close() } catch (error) { report.problems.push('Browser cleanup failed: ' + error.message) }
  for (const scenario of report.scenarios) {
    if (scenario.status === 'pending') Object.assign(scenario, { status: 'failed', error: 'Required scenario did not complete.' })
  }
  report.status = !report.problems.length && report.scenarios.every(scenario => scenario.status === 'passed') ? 'passed' : 'failed'
  report.finishedAt = new Date().toISOString()
  await saveReport()
  console.log('Browser contract report: ' + resolve(artifacts, 'report.json'))
  assert.equal(report.status, 'passed', 'Browser contract run or its cleanup failed; see report.json')
})

async function journey(id, options, run) {
  const result = report.scenarios.find(scenario => scenario.id === id)
  const began = Date.now()
  const errors = []
  let fixture, context, page, failure
  try {
    fixture = await createFixture(options)
    context = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' })
    await context.tracing.start({ screenshots: true, snapshots: true })
    // External images are irrelevant to these contracts. No request can reach
    // the production API, analytics or a real model from this browser run.
    await context.route('**/*', route => new URL(route.request().url()).origin === fixture.origin ? route.continue() : route.abort())
    page = await context.newPage()
    page.setDefaultTimeout(8_000)
    page.setDefaultNavigationTimeout(15_000)
    page.on('pageerror', error => errors.push(error.message))
    await run({ page, ...fixture })
    assert.deepEqual(fixture.unexpected, [], 'Every HTTP request must have an explicit fixture contract')
    assert.deepEqual(errors, [], 'The built page must not throw in the browser')
    await context.tracing.stop()
  } catch (error) {
    failure = error
    result.evidence = []
    if (page) await page.screenshot({ path: resolve(artifacts, id + '.png'), fullPage: true })
      .then(() => result.evidence.push(id + '.png')).catch(() => {})
    if (context) await context.tracing.stop({ path: resolve(artifacts, id + '.trace.zip') })
      .then(() => result.evidence.push(id + '.trace.zip')).catch(() => {})
    await writeFile(resolve(artifacts, id + '.json'), JSON.stringify({ error: error.stack, pageErrors: errors,
      unexpectedRequests: fixture?.unexpected, writes: fixture?.writes }, null, 2))
    result.evidence.push(id + '.json')
  } finally {
    const cleanup = await Promise.allSettled([context?.close(), fixture?.close()])
    const cleanupErrors = cleanup.filter(item => item.status === 'rejected').map(item => item.reason)
    if (cleanupErrors.length) failure = new AggregateError([failure, ...cleanupErrors].filter(Boolean),
      [failure?.message, ...cleanupErrors.map(error => 'Cleanup failed: ' + error.message)].filter(Boolean).join('; '))
    result.status = failure ? 'failed' : 'passed'
    result.durationMs = Date.now() - began
    if (failure) result.error = failure.message
    await saveReport()
  }
  if (failure) throw failure
}
const openButton = page => page.getByRole('button', { name: '看完了，聊第 4 集', exact: true })
const composer = page => page.getByRole('textbox', { name: `想对${character}说什么？`, exact: true })
const confirmWrites = writes => writes.filter(write => write.path.endsWith('/confirm'))

// These are browser contracts, not live-model or database E2E. Each expectation
// states a reader outcome that survives changes to internal functions/classes.
test('WEB-01 · a guest opens the advertised episode directly and reaches its character', { timeout: 30_000 }, async () => {
  await journey('WEB-01', {}, async ({ page, origin, writes, state }) => {
    await page.goto(origin)
    await openButton(page).waitFor()
    assert.equal(state.watched, false, 'Browsing the homepage must not mark an episode watched')
    assert.deepEqual(writes, [])
    const title = page.getByRole('heading', { name: new RegExp(episode.workName) }).first().getByRole('link')
    await title.click()
    await page.waitForURL(origin + chapterPath)
    await page.getByRole('button', { name: '看完了，开始聊', exact: true }).waitFor()
    assert.deepEqual(writes, [], 'Opening details is read-only')
    await page.goto(origin)
    const documents = []
    page.on('request', request => { if (request.resourceType() === 'document') documents.push(request.url()) })
    await openButton(page).click()
    await page.waitForURL(origin + chatPath)
    await composer(page).waitFor()
    assert.deepEqual(documents, [], 'The chat entry must navigate directly without an intermediate document')
    assert.equal(confirmWrites(writes).length, 1)
    assert.deepEqual(confirmWrites(writes)[0].body, { watched: true, expectedRevision: 7, expectedEpisode: 4 })
    assert.equal(await page.getByRole('textbox').count(), 1)
  })
})

test('WEB-02 · a failed episode lookup can be retried without a false watched record', { timeout: 30_000 }, async () => {
  await journey('WEB-02', { statusFailures: 1 }, async ({ page, origin, writes }) => {
    await page.goto(origin)
    await openButton(page).click()
    await page.getByText('暂时连不上本集对话，请重试。', { exact: true }).waitFor()
    assert.equal(page.url(), origin + '/')
    assert.deepEqual(writes, [])
    await openButton(page).click()
    await page.waitForURL(origin + chatPath)
    await composer(page).waitFor()
    assert.equal(confirmWrites(writes).length, 1)
  })
})

test('WEB-03 · a stale recommendation recovers to the same episode before confirming', { timeout: 30_000 }, async () => {
  await journey('WEB-03', { revision: 8 }, async ({ page, origin, writes }) => {
    await page.goto(origin)
    await openButton(page).click()
    await page.getByText('本集的角色场景已更新，请重新选择。', { exact: true }).waitFor()
    assert.deepEqual(writes, [])
    const recovery = page.getByRole('link', { name: '查看本集场景', exact: true })
    assert.equal(await recovery.getAttribute('href'), chapterPath + '?roleplay=1#episode-roleplay')
    await recovery.click()
    await page.waitForURL(origin + chapterPath + '?roleplay=1#episode-roleplay')
    await page.getByRole('button', { name: '看完了，开始聊', exact: true }).click()
    await composer(page).waitFor()
    assert.equal(confirmWrites(writes).length, 1)
    assert.equal(confirmWrites(writes)[0].body.expectedRevision, 8)
    assert.equal(confirmWrites(writes)[0].body.expectedEpisode, 4)
  })
})

async function retryTurn(id, options, committedBeforeRetry) {
  const draft = '今晚还有人陪我等车吗？'
  await journey(id, options, async ({ page, origin, writes, sessions }) => {
    await page.goto(origin)
    await openButton(page).click()
    await composer(page).fill(draft)
    await page.getByRole('button', { name: '发送', exact: true }).click()
    const alert = page.getByRole('alert')
    await alert.getByRole('button', { name: '重试', exact: true }).waitFor()
    assert.equal(await composer(page).inputValue(), draft)
    assert.equal(sessions.size, 1)
    const [session] = sessions.values()
    assert.match(session.id, uuid4)
    assert.equal(session.state.turns.length, committedBeforeRetry)
    await alert.getByRole('button', { name: '重试', exact: true }).click()
    await page.getByText(answer, { exact: true }).waitFor()
    assert.equal(await composer(page).inputValue(), '')
    assert.equal(await page.getByText(answer, { exact: true }).count(), 1)
    assert.equal(sessions.size, 1)
    const turns = writes.filter(write => write.path.includes('/sessions/'))
    assert.equal(turns.length, 2)
    assert.equal(turns[0].path, `/reader-auth/roleplay/${episode.work}/${episode.chapter}/sessions/${session.id}`)
    assert.match(turns[0].body.id, uuid4)
    assert.equal(turns[0].body.action, 'speak')
    assert.equal(turns[0].body.text, draft)
    assert.deepEqual(turns[1], turns[0], 'A retry must preserve the session, idempotency key and complete input')
    assert.equal(session.state.turns.length, 1)
    assert.equal(session.state.turns[0].id, turns[0].body.id)
    assert.equal(session.state.turns[0].text, draft)
    assert.equal(new URL(page.url()).pathname, chapterPath)
    assert.ok(!page.url().includes(encodeURIComponent(draft)))
  })
}

test('WEB-04 · a failed reply preserves the draft and retries the same turn once', { timeout: 30_000 },
  () => retryTurn('WEB-04', { turnFailures: 1 }, 0))

test('WEB-05 · a lost response after commit replays the original turn', { timeout: 30_000 },
  () => retryTurn('WEB-05', { loseFirstResponse: true }, 1))
