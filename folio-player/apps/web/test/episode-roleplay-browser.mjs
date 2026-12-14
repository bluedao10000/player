import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const vite = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), server: { port: 0, ws: false } })
const episode = '/work/test-serial/chapter/four'
const query = '?roleplay=1&latestRevision=7&roleScene=station&roleCharacter=yuki#episode-roleplay'
const current = { title: '末班站台', episode: 4, status: 'aired', revision: 7 }
const correct = { id: 'station', character: 'yuki', characterName: '小雪', label: '等末班车', prompt: '你在这里等谁？' }
const other = { id: 'hall', character: 'kaito', characterName: '海斗', label: '隔壁候车厅', prompt: '另一幕的私密提示' }
const actor = { id: 'b9da87c0-cf15-4b86-814f-ef08a16a0c49', pending: false }
const guest = { id: '530b47f6-275d-4db6-9fc4-d62ef2669685' }
let browser

try {
  await vite.listen()
  const base = new URL('http://127.0.0.1:' + vite.httpServer.address().port)
  browser = await chromium.launch(process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN } : {})

  async function mock(override = {}) {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
    const state = { actor: null, watched: false, revision: 7, statusCode: 200, turnCode: 200, resumeFailures: 0, ...override }
    const writes = [], reads = []
    const saved = new Map()
    await page.context().addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async value => { window.copiedScene = value } } })
    })
    await page.route('**/reader-auth/**', async route => {
      const request = route.request()
      const path = new URL(request.url()).pathname.replace('/reader-auth/', '')
      const status = { ...current, revision: state.revision }
      const catalog = { ...status, watched: state.watched, entries: state.watched ? [correct, other] : undefined,
        sessions: [...saved.values()].map(item => ({ id: item.id, scene: item.scene, resumable: true })),
        editorial: state.watched ? { commentary: [{ text: '整集点评在限定链接里隐藏', sceneId: 'hall' }] } : undefined }
      const method = request.method()
      const input = method === 'POST' ? request.postDataJSON() : undefined
      const json = (value, code = 200) => route.fulfill({ status: code, json: value })
      if (input) writes.push({ path, input })
      else reads.push(path)
      if (path === 'state') return json(state.actor)
      if (path === 'guest/session') return json(guest)
      if (!path.startsWith('roleplay/')) return json({})
      if (path.endsWith('/status')) return state.statusCode === 200 ? json(status) : json({}, state.statusCode)
      if (path.endsWith('/confirm')) {
        if (input.expectedRevision && input.expectedRevision !== state.revision) return json({ code: 'revision_changed' }, 409)
        state.watched = true
        return json({ ...catalog, watched: true, entries: [correct, other], revision: state.revision })
      }
      if (path.endsWith('/sessions')) {
        const entry = [correct, other].find(item => item.id === input.scene)
        assert.equal(input.expectedRevision, state.revision)
        assert.equal(input.expectedCharacter, entry.character)
        assert.equal(state.watched, true)
        const record = { id: input.id, scene: entry.id, revision: state.revision, entry, opening: '开场白',
          state: { mode: 'acting', turns: [] }, revisionChanged: false }
        saved.set(input.id, record)
        return json(record)
      }
      if (path.includes('/sessions/')) {
        const id = path.split('/').at(-1)
        const record = saved.get(id)
        if (!record) return json({}, 404)
        if (!input) {
          if (state.resumeFailures-- > 0) return json({}, 503)
          return json(record)
        }
        if (state.turnCode === 401) return json({ code: 'unauthorized' }, 401)
        if (state.turnCode === 403) return json({ code: 'guest_trial_exhausted', error: '免费试聊已用完' }, 403)
        if (state.turnCode === 503) return json({ code: 'unavailable' }, 503)
        if (record.revision !== state.revision) return json({ code: 'revision_changed' }, 409)
        record.state.turns.push({ id: input.id, text: input.text, answer: '我来等一位朋友。', mode: 'acting' })
        return json(record)
      }
      if (path.endsWith('/reveal')) return json({ items: [] })
      return json(catalog)
    })
    page.setDefaultTimeout(10000)
    return { page, state, writes, reads, go: path => page.goto(new URL(path, base).href) }
  }

  const watch = page => page.getByRole('button', { name: '我看完了' })
  const choose = page => page.getByRole('button', { name: '找小雪聊聊' })
  const composer = page => page.getByRole('textbox', { name: '想对小雪说什么？' })
  const send = page => page.getByRole('button', { name: '发送' })

  const precise = await mock({ actor, watched: true })
  await precise.go(episode + query)
  await watch(precise.page).waitFor()
  assert.deepEqual(precise.writes, [])
  assert.ok(precise.reads.filter(path => path.startsWith('roleplay/')).every(path => path.endsWith('/status')))
  assert.equal(await precise.page.getByText(correct.prompt).count(), 0)
  await watch(precise.page).click()
  await choose(precise.page).waitFor()
  assert.equal(await precise.page.getByText(other.prompt).count(), 0)
  assert.equal(await precise.page.getByText('整集点评在限定链接里隐藏').count(), 0)
  await choose(precise.page).click()
  assert.equal(await composer(precise.page).inputValue(), correct.prompt)
  assert.equal(await precise.page.getByRole('log').textContent(), '')
  await precise.page.getByRole('button', { name: '复制场景链接' }).click()
  assert.equal(await precise.page.evaluate(() => window.copiedScene), 'https://www.codeiy.com' + episode + query)
  assert.ok((await precise.page.locator('.episode-roleplay').boundingBox()).x >= 16)
  assert.deepEqual(precise.writes.map(item => item.path.split('/').at(-1)), ['confirm', 'sessions'])
  await composer(precise.page).fill('你要等到几点？')
  await send(precise.page).click()
  await precise.page.getByText('我来等一位朋友。').waitFor()
  precise.state.revision = 8
  await composer(precise.page).fill('这一句要先等一下。')
  await send(precise.page).click()
  await precise.page.getByText(/这一幕更新了/).waitFor()
  await precise.page.getByRole('button', { name: '重试' }).click()
  await precise.page.getByText(/这一幕更新了/).waitFor()
  assert.equal(await choose(precise.page).count(), 0)
  assert.ok(await precise.page.getByRole('link', { name: '选择本集场景' }).isVisible())
  await precise.page.close()

  const original = await mock()
  await original.go('/story/last-ferry' + query)
  await watch(original.page).click()
  await choose(original.page).click()
  await composer(original.page).waitFor()
  assert.ok(original.writes.some(item => item.path === 'roleplay/tidepost/last-ferry/sessions'))
  await original.page.close()

  const ordinary = await mock({ revision: 8 })
  await ordinary.go(episode + '?roleplay=1&latestRevision=7#episode-roleplay')
  await watch(ordinary.page).click()
  await choose(ordinary.page).waitFor()
  assert.equal(ordinary.writes.find(item => item.path.endsWith('/confirm')).input.expectedRevision, 8)
  await ordinary.page.close()

  const wrong = await mock()
  await wrong.go(episode + query.replace('roleCharacter=yuki', 'roleCharacter=kaito'))
  await watch(wrong.page).click()
  await wrong.page.getByText('这个角色场景暂不可用。').waitFor()
  assert.equal(await choose(wrong.page).count(), 0)
  assert.equal(await wrong.page.getByText(other.prompt).count(), 0)
  assert.ok(!wrong.writes.some(item => item.path.endsWith('/sessions')))
  await wrong.page.close()

  const invalid = await mock()
  await invalid.go(episode + query.replace('latestRevision=7', 'latestRevision=7e0'))
  await invalid.page.getByText('这条角色链接不完整。').waitFor()
  assert.ok(!invalid.reads.some(path => path.startsWith('roleplay/')))
  await invalid.page.close()

  const offline = await mock({ statusCode: 503 })
  await offline.go(episode + query)
  await offline.page.getByText('暂时无法加载这集的角色对话。').waitFor()
  assert.equal(await offline.page.getByRole('link', { name: '看本集' }).getAttribute('href'), episode)
  offline.state.statusCode = 200
  await offline.page.getByRole('button', { name: '重试' }).click()
  await watch(offline.page).waitFor()
  assert.equal(new URL(offline.page.url()).pathname, episode)
  assert.deepEqual(offline.writes, [])
  await offline.page.close()

  const trial = await mock({ turnCode: 403 })
  await trial.go(episode + query)
  await watch(trial.page).click()
  await choose(trial.page).click()
  await composer(trial.page).fill('这句留给原来的会话。')
  await send(trial.page).click()
  const login = trial.page.getByRole('link', { name: '登录继续聊' })
  const returnTo = new URL(await login.getAttribute('href'), base).searchParams.get('returnTo')
  const failed = trial.writes.at(-1)
  assert.equal(returnTo, episode + query)
  trial.state.actor = actor
  trial.state.resumeFailures = 1
  trial.state.turnCode = 503
  await trial.page.reload()
  await trial.page.getByText('暂时无法加载这集的角色对话。').waitFor()
  await trial.page.getByRole('button', { name: '重试' }).click()
  assert.equal(await composer(trial.page).inputValue(), '这句留给原来的会话。')
  assert.equal(trial.writes.at(-1), failed)
  await send(trial.page).click()
  await trial.page.getByRole('alert').getByRole('button', { name: '重试' }).waitFor()
  trial.state.turnCode = 200
  await trial.page.getByRole('alert').getByRole('button', { name: '重试' }).click()
  await trial.page.getByText('我来等一位朋友。').waitFor()
  assert.equal(await composer(trial.page).inputValue(), '')
  assert.deepEqual(trial.writes.slice(-3), [failed, failed, failed])
  assert.equal(await trial.page.evaluate(() => sessionStorage.getItem('folio.roleplay/test-serial/four')), null)
  await trial.page.close()
} finally {
  await browser?.close()
  await vite.close()
}
