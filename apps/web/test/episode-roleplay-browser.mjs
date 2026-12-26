import assert from 'node:assert/strict'
import { createServer as createHTTPServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const workHref = '/work/test-serial'
const overview = {
  characters: [{ slug: 'yuki', name: '小雪', href: workHref + '/character/yuki' }],
  storylines: [], scenes: [],
  work: { href: workHref, slug: 'test-serial', title: '站台纪事', intro: '最后一趟车，谁还没来？', hero_asset_key: '/i/' + 'a'.repeat(64) },
  chapters: ['one', 'two', 'three', 'four', 'five'].map((slug, index) => ({
    slug, episode: index + 1, label: '第 ' + (index + 1) + ' 集', href: workHref + '/chapter/' + slug,
    title: '不应显示的章节标题 ' + (index + 1), intro: '不应显示的剧情预告', image: '/i/' + 'b'.repeat(64),
  })),
}
const upstream = createHTTPServer((request, response) => {
  if (request.url === '/api/v1/knowledge/discovery') return response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
    items: [{ ...overview.work, chapters: overview.chapters, edition_label: '动画' }],
  }))
  if (request.url !== '/api/v1/knowledge/worlds/test-serial') return response.writeHead(404).end()
  response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(overview))
})
await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve))
process.env.KNOWLEDGE_API_URL = 'http://127.0.0.1:' + upstream.address().port
const vite = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), server: { port: 0, ws: false } })
const episode = '/work/test-serial/chapter/four'
const query = '?roleplay=1&latestRevision=7&roleScene=station&roleCharacter=yuki#episode-roleplay'
const current = { title: '末班站台', episode: 4, status: 'aired', revision: 7 }
const correct = {
  id: 'station', character: 'yuki', characterName: '小雪', label: '等末班车',
  prompt: '你在这里等谁？', opening: '小雪把时刻表翻回第一页。',
  readerStarters: ['你在这里等谁？', '末班车还有多久？', '先喝口热茶吧。'],
}
const other = { id: 'hall', character: 'kaito', characterName: '海斗', label: '隔壁候车厅', prompt: '另一幕的私密提示' }
const actor = { id: 'b9da87c0-cf15-4b86-814f-ef08a16a0c49', pending: false }
const guest = { id: '530b47f6-275d-4db6-9fc4-d62ef2669685' }
let browser

try {
  await vite.listen()
  const base = new URL('http://127.0.0.1:' + vite.httpServer.address().port)
  browser = await chromium.launch(process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN } : {})

  async function mock(override = {}) {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, userAgent: 'Mozilla/5.0 Chrome/144.0' })
    const state = { actor: null, guestKnown: false, watched: false, revision: 7, episode: 4, airing: 'aired',
      statusCode: 200, turnCode: 200, resumeFailures: 0, ...override }
    const writes = [], reads = []
    const saved = new Map()
    await page.context().addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async value => { window.copiedScene = value } } })
    })
    await page.route('**/*', route => new URL(route.request().url()).origin === base.origin ? route.continue() : route.abort())
    await page.route('**/reader-auth/**', async route => {
      const request = route.request()
      const path = new URL(request.url()).pathname.replace('/reader-auth/', '')
      const status = { ...current, revision: state.revision, episode: state.episode, status: state.airing }
      const catalog = { ...status, watched: state.watched, entries: state.watched ? [correct, other] : undefined,
        sessions: [...saved.values()].map(item => ({ id: item.id, scene: item.scene, resumable: true })),
        editorial: state.watched ? { predictions: [{ title: '赶上末班车' }, { title: '留在站台' }], commentary: [{ text: '整集点评在限定链接里隐藏', sceneId: 'hall' }] } : undefined }
      const method = request.method()
      const input = method === 'POST' ? request.postDataJSON() : undefined
      const json = (value, code = 200) => route.fulfill({ status: code, json: value })
      if (path === 'pack/visit') {
        state.visits ??= []
        state.visits.push(request.headers()['x-pack-visit'])
        assert.equal(request.headers().referer, undefined)
        return json({})
      }
      if (input?.action === 'speak') state.pack = request.headers()['x-pack-visit']
      if (input && !path.startsWith('exploration/')) writes.push({ path, input })
      else reads.push(path)
      if (path === 'state') return json(state.actor)
      if (path === 'membership') return json({ enabled: false, plan: 'free', periodStart: '2026-01-01', periodEnd: '2026-02-01',
        credits: 100, usedMicro: 0, plans: [], orders: [] })
      if (path === 'code') return json({})
      if (path === 'verify') {
        state.actor = { ...actor, bookmarks: [], plan: 'free', email: input.email }
        return json({})
      }
      if (path === 'methods') return json({ wechat: true })
      if (path === 'guest/allowance') return json({ remaining: 2, used: 8, freeCredits: 100 })
      if (path === 'activity' && state.history) return json({ conversations: [...saved.values()].map(item => ({
        kind: 'roleplay', work: 'test-serial', chapter: 'four', characterName: '小雪', sessionId: item.id, revision: 7, episode: 4,
      })) })
      if (path === 'activity') return json({ conversations: [
        { kind: 'roleplay', work: 'test-serial', chapter: 'four' },
        { kind: 'roleplay', work: 'other-work', chapter: 'two' },
      ] })
      if (path === 'guest/session') {
        state.guestKnown = true
        return json(guest)
      }
      if (path.startsWith('exploration/')) {
        state.questions ??= []
        state.questions.push({ path, input, session: new URL(request.url()).searchParams.get('session') })
        if (input?.question && state.sendFailure) return json({ error: '发送中断' }, 503)
        if (state.loadFailure && !input?.question) return json({ error: '加载中断' }, 503)
        if (path.endsWith('/sessions')) state.askId = input.id
        if (state.generationFailure && input?.question) {
          state.failedTurn = { ...input, status: 'failed', streamAttempt: 1, errorCode: 'execution_failed', answer: '', cards: [] }
        }
        if (input?.retryFailed) state.failedTurn = undefined
        return json({ sessionId: state.askId, work: 'test-serial', contextKind: 'chapter', chapter: 'four', turns: state.failedTurn ? [state.failedTurn] : [] })
      }
      if (!path.startsWith('roleplay/')) return json({})
      if (path.endsWith('/status') && state.preview && new URL(request.url()).searchParams.has('preview'))
        return json({ ...status, preview: correct })
      if (path.endsWith('/status')) return state.statusCode === 200 ? json({ ...status, characters: ['yuki'] }) : json({}, state.statusCode)
      if (!state.actor && !state.guestKnown) return json({}, 401)
      if (path.endsWith('/confirm')) {
        if (state.reviseAtConfirm) {
          state.reviseAtConfirm = false
          state.revision++
        }
        if ((input.expectedRevision && input.expectedRevision !== state.revision) ||
            (input.expectedEpisode && input.expectedEpisode !== state.episode)) return json({ code: 'revision_changed' }, 409)
        state.watched = true
        return json({ ...catalog, watched: true, entries: [correct, other], revision: state.revision })
      }
      if (path.endsWith('/sessions')) {
        const entry = [correct, other].find(item => item.id === input.scene)
        assert.equal(input.expectedRevision, state.revision)
        assert.equal(input.expectedCharacter, entry.character)
        assert.equal(state.watched, true)
        const record = { id: input.id, scene: entry.id, revision: state.revision, entry, opening: entry.opening,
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
          if (state.restoreMode) record.state.mode = state.restoreMode
          return json(record)
        }
        if (state.turnCode === 408) {
          await new Promise(resolve => setTimeout(resolve, 1500))
          return json({}, 408)
        }
        if (state.turnCode === 401) return json({ code: 'unauthorized' }, 401)
        if (state.turnCode === 403) return json({ code: 'guest_trial_exhausted', error: '免费试聊已用完' }, 403)
        if (state.turnCode === 503) return json({ code: 'unavailable' }, 503)
        if (record.revision !== state.revision) return json({ code: 'revision_changed' }, 409)
        if (input.action === 'reroll') {
          assert.equal(input.targetId, record.state.turns.at(-1).id)
          record.state.turns.at(-1).answer = '还想等一个人。'
          record.rerollAvailable = false
          return json(record)
        }
        assert.equal(input.action, 'speak')
        record.rerollAvailable = true
        record.state.turns.push({ id: input.id, text: input.text, answer: '我来等一位朋友。', mode: 'acting' })
        return json(record)
      }
      if (path.endsWith('/guess')) return json({ guess: input ?? null })
      if (path.endsWith('/reveal')) return json({ items: [] })
      return json(catalog)
    })
    page.setDefaultTimeout(10000)
    return { page, state, writes, reads, go: path => page.goto(new URL(path, base).href, { waitUntil: 'domcontentloaded', timeout: 30000 }) }
  }

  const watch = page => page.getByRole('button', { name: '看完了，开始聊' })
  const choose = page => page.getByRole('button', { name: '找小雪聊聊' })
  const composer = page => page.getByRole('textbox', { name: '想对小雪说什么？' })
  const send = page => page.getByRole('button', { name: '发送' })

  const linked = await mock({ preview: true, history: true })
  const promotion = workHref + '?explore=1&chapter=four&roleScene=station&roleCharacter=yuki&utm_content=391f0012-e71d-49e8-a751-e3d2aa1af56e&prompt=为什么还不走'
  await linked.go(promotion)
  await composer(linked.page).waitFor()
  assert.equal(await composer(linked.page).inputValue(), '为什么还不走')
  assert.equal(await watch(linked.page).count(), 0)
  assert.equal(linked.writes.length, 0)
  await linked.page.getByText(/发送即确认已看完/).waitFor()
  const button = await send(linked.page).boundingBox()
  assert.ok(button.y >= 0 && button.y + button.height <= 844, JSON.stringify(button))
  assert.equal(await linked.page.getByText('不应显示的剧情预告').count(), 0)
  if (process.env.FOLIO_TEST_SHOTS) await linked.page.screenshot({ path: process.env.FOLIO_TEST_SHOTS + '/landing.png' })
  await composer(linked.page).fill('我改过的草稿')
  await linked.page.reload()
  await composer(linked.page).waitFor()
  assert.equal(await composer(linked.page).inputValue(), '我改过的草稿')
  await send(linked.page).click()
  await linked.page.getByText('我来等一位朋友。').waitFor()
  assert.deepEqual(linked.writes.map(row => row.path.split('/').at(-1)).slice(0, 3), ['session', 'confirm', 'sessions'])
  assert.equal(linked.writes.length, 4)
  assert.ok(linked.state.visits.length >= 2)
  assert.equal(new Set(linked.state.visits).size, 1)
  assert.equal(linked.state.pack, linked.state.visits[0])
  assert.equal(linked.writes[3].input.text, '我改过的草稿')
  await linked.page.getByText(/免登录还剩 2 轮/).waitFor()
  await composer(linked.page).fill('回来以后想问的事')
  await linked.page.locator('.trial-reminder a').click()
  await linked.page.locator('input[type=email]').waitFor()
  assert.equal(await linked.page.getByText(/使用微信扫码登录/).count(), 0)
  await linked.page.getByText(/免费账户每月有 100 积分/).waitFor()
  if (process.env.FOLIO_TEST_SHOTS) await linked.page.screenshot({ path: process.env.FOLIO_TEST_SHOTS + '/login.png' })
  assert.ok(!new URL(linked.page.url()).searchParams.get('returnTo').includes('prompt='))
  await linked.page.locator('.login-back').click()
  await linked.page.getByText('我来等一位朋友。').waitFor()
  assert.equal(await composer(linked.page).inputValue(), '回来以后想问的事')
  assert.ok(await composer(linked.page).isEditable())
  assert.ok(await send(linked.page).isEnabled())
  await linked.page.locator('.trial-reminder a').click()
  await linked.page.locator('input[type=email]').fill('reader@example.invalid')
  await linked.page.locator('.login-email-form button.reader-primary').click()
  await linked.page.locator('.login-otp-input').fill('012345')
  await linked.page.locator('.login-email-form button.reader-primary').click()
  await linked.page.getByText('我来等一位朋友。').waitFor()
  assert.equal(await composer(linked.page).inputValue(), '回来以后想问的事')
  await linked.go('/me')
  const direct = linked.page.locator('.me-resume')
  await direct.waitFor()
  assert.match(await direct.getAttribute('href'), /#resume-[a-f0-9-]+$/)
  if (process.env.FOLIO_TEST_SHOTS) await linked.page.screenshot({ path: process.env.FOLIO_TEST_SHOTS + '/recent.png' })
  await direct.click()
  await linked.page.getByText('我来等一位朋友。').waitFor()
  await composer(linked.page).waitFor()
  assert.equal(linked.writes.filter(row => row.path.startsWith('roleplay/')).length, 3)
  linked.state.revision++
  await linked.page.reload()
  await linked.page.getByText(/这段对话已过期或已更新/).waitFor()
  assert.equal(await composer(linked.page).count(), 0)
  assert.equal(linked.writes.filter(row => row.path.startsWith('roleplay/')).length, 3)
  linked.state.actor = null
  await linked.page.setViewportSize({ width: 1280, height: 800 })
  await linked.go('/login')
  await linked.page.getByText('使用邮箱验证码登录').waitFor()
  await linked.page.close()

  const withdrawn = await mock({ statusCode: 404 })
  await withdrawn.go(promotion)
  await withdrawn.page.getByText('这集角色场景暂未开放。').waitFor()
  assert.equal(withdrawn.state.visits, undefined)
  await withdrawn.page.close()

  const optedOut = await mock({ preview: true })
  await optedOut.page.addInitScript(() => localStorage.setItem('folio.baidu.enabled', '0'))
  await optedOut.go(promotion)
  await composer(optedOut.page).waitFor()
  await send(optedOut.page).click()
  await optedOut.page.getByText('我来等一位朋友。').waitFor()
  assert.equal(optedOut.state.visits, undefined)
  assert.equal(optedOut.state.pack, undefined)
  await optedOut.page.close()

  const updatedShare = await mock({ preview: true, revision: 8 })
  await updatedShare.go(episode + query)
  await composer(updatedShare.page).waitFor()
  assert.equal(updatedShare.writes.length, 0)
  assert.equal(await composer(updatedShare.page).inputValue(), correct.readerStarters[0])
  await composer(updatedShare.page).fill('新版本')
  await send(updatedShare.page).click()
  await updatedShare.page.getByText('我来等一位朋友。').waitFor()
  assert.equal(updatedShare.writes[1].input.expectedRevision, 8)
  await updatedShare.page.close()

  const overviewPage = await mock({ guestKnown: true, watched: true })
  await overviewPage.go(workHref)
  const cast = overviewPage.page.locator('.wo-cast a')
  await cast.getByText('第 4 集 · 开聊').waitFor()
  assert.equal(await cast.getAttribute('href'), episode + query.replace('&roleScene=station', ''))
  await overviewPage.page.locator('.wo-history summary').click()
  const history = overviewPage.page.locator('.wo-history nav')
  const resume = history.getByRole('link', { name: /接着聊/ })
  assert.equal(await resume.getAttribute('href'), episode + '?roleplay=1&continue=1#episode-roleplay')
  assert.equal(await history.getByRole('link').count(), 2)
  const rect = await history.boundingBox()
  assert.ok(rect.x >= 0 && rect.x + rect.width <= 390)
  await resume.click()
  await choose(overviewPage.page).waitFor()
  assert.deepEqual(overviewPage.writes, [])
  await overviewPage.page.close()

  const ask = await mock({ guestKnown: true, watched: true, sendFailure: true })
  await ask.go(episode + query)
  await ask.page.getByRole('button', { name: '剧情问答' }).click()
  const panel = ask.page.locator('.scene-ask')
  const question = '第11集里莉莉准备了什么作战计划？请区分本集明确交代的事实和推测，不确定就说不知道。'
  await panel.locator('textarea').fill(question)
  await panel.getByRole('button', { name: '发送问题', exact: true }).click()
  await panel.getByText('发送中断').waitFor()
  const originalQuestion = ask.state.questions.find(item => item.input?.question)
  assert.equal(originalQuestion.input.question, question)
  assert.equal(originalQuestion.session, ask.state.askId)
  ask.state.sendFailure = false
  await panel.getByRole('button', { name: '重新发送' }).click()
  await panel.getByText('登录保存对话').waitFor()
  await ask.page.waitForFunction(() => !document.querySelector('.scene-ask textarea').value)
  assert.deepEqual(ask.state.questions.filter(item => item.input?.question), [originalQuestion, originalQuestion])
  await panel.locator('textarea').fill('哪部分还不知道？')
  const target = new URL(await panel.getByText('登录保存对话').getAttribute('href'), base).searchParams.get('returnTo')
  assert.ok(target.includes('discussion=1'))
  ask.state.actor = actor
  ask.state.loadFailure = true
  await ask.page.reload()
  await panel.getByText('加载中断').waitFor()
  ask.state.loadFailure = false
  await panel.getByRole('button', { name: '重试' }).click()
  await ask.page.waitForFunction(() => document.querySelector('.scene-ask textarea')?.value === '哪部分还不知道？')
  await panel.getByRole('button', { name: '发送问题', exact: true }).click()
  await ask.page.waitForFunction(() => !document.querySelector('.scene-ask textarea').value)
  assert.equal(ask.state.questions.filter(item => item.input?.question).at(-1).session, originalQuestion.session)
  assert.equal(ask.state.questions.filter(item => item.path.endsWith('/sessions')).length, 1)
  ask.state.generationFailure = true
  await panel.locator('textarea').fill('再说说她的目的。')
  await panel.getByRole('button', { name: '发送问题' }).click()
  await panel.locator('.wc-retry button').waitFor()
  ask.state.generationFailure = false
  const failedId = ask.state.failedTurn.id
  await panel.locator('.wc-retry button').click()
  await panel.locator('.wc-retry button').waitFor({ state: 'detached' })
  const retried = ask.state.questions.filter(item => item.input?.question).at(-1)
  assert.equal(retried.input.retryFailed, true)
  assert.equal(retried.input.id, failedId)
  await ask.page.close()

  const precise = await mock({ actor, watched: true })
  await precise.go(episode + query)
  await composer(precise.page).waitFor()
  assert.deepEqual(precise.writes, [])
  assert.equal(await watch(precise.page).count(), 0)
  assert.ok(await precise.page.getByText(correct.opening).isVisible())
  assert.equal(await precise.page.getByText(other.prompt).count(), 0)
  assert.equal(await precise.page.getByText('整集点评在限定链接里隐藏').count(), 0)
  assert.equal(await composer(precise.page).inputValue(), '')
  const ideas = precise.page.locator('.scene-options button')
  assert.equal(await ideas.count(), 3)
  await ideas.first().click()
  assert.equal(await composer(precise.page).inputValue(), correct.prompt)
  await composer(precise.page).fill('我的草稿')
  await ideas.last().click()
  assert.equal(await composer(precise.page).inputValue(), '我的草稿')
  await precise.page.getByRole('button', { name: '剧情问答' }).click()
  assert.equal(new URL(precise.page.url()).searchParams.get('discussion'), '1')
  await precise.page.locator('.scene-ask textarea').fill('问 Folio 的草稿')
  await precise.page.getByRole('button', { name: '和小雪聊' }).click()
  assert.equal(new URL(precise.page.url()).searchParams.has('discussion'), false)
  await precise.page.getByRole('button', { name: '剧情问答' }).click()
  assert.equal(await precise.page.locator('.scene-ask textarea').inputValue(), '问 Folio 的草稿')
  await precise.page.getByRole('button', { name: '和小雪聊' }).click()
  assert.equal(await composer(precise.page).inputValue(), '我的草稿')
  await composer(precise.page).dispatchEvent('keydown', { key: 'Enter', isComposing: true })
  assert.deepEqual(precise.writes, [])
  assert.equal(await precise.page.getByRole('log').textContent(), '')
  await precise.page.getByRole('button', { name: '分享场景' }).click()
  await precise.page.getByRole('button', { name: '复制场景链接' }).click()
  assert.equal(await precise.page.evaluate(() => window.copiedScene), base.origin + episode + query)
  await precise.page.keyboard.press('Escape')
  assert.ok((await precise.page.locator('.episode-roleplay').boundingBox()).x >= 16)
  assert.deepEqual(precise.writes, [])
  await composer(precise.page).fill('你要等到几点？')
  await send(precise.page).click()
  await precise.page.getByText('我来等一位朋友。').waitFor()
  const sessionId = precise.writes[0].input.id
  assert.equal(precise.writes[1].path.split('/').at(-1), sessionId)
  const reroll = precise.page.getByRole('button', { name: '换个回答' })
  await reroll.click()
  await precise.page.getByText('还想等一个人。').waitFor()
  assert.equal(await reroll.count(), 0)
  await composer(precise.page).fill('这是原作台词吗？')
  await send(precise.page).click()
  await precise.page.getByText('我来等一位朋友。').waitFor()
  assert.equal(precise.writes.at(-1).input.action, 'speak')
  assert.ok(await composer(precise.page).isEditable())
  precise.state.restoreMode = 'analysis'
  await precise.page.reload()
  await precise.page.getByText('我来等一位朋友。').waitFor()
  assert.equal(await watch(precise.page).count(), 0)
  assert.ok(await composer(precise.page).isEditable())
  assert.equal(precise.writes.length, 4)
  assert.equal(await precise.page.getByRole('link', { name: '选择本集场景' }).getAttribute('href'), episode + '?roleplay=1#episode-roleplay')
  await precise.page.getByRole('button', { name: '开始新对话' }).click()
  await precise.page.getByRole('button', { name: '接着上次聊' }).click()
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

  const ordinaryPage = await mock({ actor: { ...actor, bookmarks: [] }, watched: true })
  await ordinaryPage.go(episode)
  await choose(ordinaryPage.page).waitFor()
  const vote = ordinaryPage.page.getByRole('radio', { name: '留在站台' })
  await vote.check()
  await ordinaryPage.page.getByRole('textbox', { name: '留一句话（可选）' }).fill('有人还没到')
  await ordinaryPage.page.getByRole('button', { name: '就押这个' }).click()
  await ordinaryPage.page.getByText('已记下你的猜想').waitFor()
  assert.deepEqual(ordinaryPage.writes.at(-1).input, { revision: 7, predictionIndex: 1, note: '有人还没到' })
  await choose(ordinaryPage.page).click()
  await composer(ordinaryPage.page).waitFor()
  await ordinaryPage.page.close()

  const archived = await mock({ statusCode: 404 })
  await archived.go(episode)
  await archived.page.locator('.exploration textarea').waitFor()
  assert.equal(await watch(archived.page).count(), 0)
  assert.deepEqual(archived.writes, [])
  await archived.page.close()

  const interrupted = await mock({ actor, watched: true, turnCode: 408 })
  await interrupted.go(episode + query)
  await composer(interrupted.page).fill('先等等')
  await send(interrupted.page).click()
  await interrupted.page.getByRole('button', { name: '停止等待' }).click()
  await interrupted.page.waitForFunction(() => document.querySelector('.scene-compose textarea')?.value === '先等等')
  interrupted.state.turnCode = 200
  await send(interrupted.page).click()
  await interrupted.page.getByText('我来等一位朋友。').waitFor()
  const attempts = interrupted.writes.filter(write => write.path.includes('/sessions/'))
  if (attempts.length === 2) assert.deepEqual(attempts[0], attempts[1])
  assert.equal(await interrupted.page.getByRole('log').getByText('先等等').count(), 1)
  await interrupted.page.close()

  const original = await mock()
  await original.go(episode + query.replace('#', '&watched=1#'))
  await watch(original.page).waitFor()
  const workLink = original.page.getByRole('link', { name: '查看作品 · 站台纪事' })
  await workLink.waitFor()
  assert.equal(await workLink.getAttribute('href'), '/work/test-serial')
  assert.ok(await original.page.getByRole('heading', { name: '第 4 集 · 角色对话' }).isVisible())
  const prior = original.page.getByRole('navigation', { name: '此前各集' })
  assert.deepEqual(await prior.locator('strong').allTextContents(), ['第 3 集', '第 2 集', '第 1 集'])
  assert.ok((await prior.getByRole('link').first().boundingBox()).height >= 44)
  assert.equal(await original.page.locator('#episode-roleplay').evaluate(node => getComputedStyle(node).borderTopWidth), '0px')
  assert.match(await original.page.locator('.episode-roleplay-entry-context img').getAttribute('src'), /aaaaaaaa/)
  assert.doesNotMatch(await original.page.locator('#episode-roleplay').innerText(), /不应显示|小雪|等末班车/)
  assert.deepEqual(original.writes, [])
  await watch(original.page).click()
  await composer(original.page).waitFor()
  assert.equal(await watch(original.page).count(), 0)
  assert.ok(original.writes.every(item => !item.path.includes('/sessions')))
  await original.page.locator('.scene-options button').first().click()
  await send(original.page).click()
  await original.page.getByText('我来等一位朋友。').waitFor()
  assert.ok(original.writes.some(item => item.path === 'roleplay/test-serial/four/sessions'))
  await original.page.close()

  const returningGuest = await mock({ guestKnown: true, watched: true })
  await returningGuest.go(episode + query)
  await composer(returningGuest.page).waitFor()
  assert.equal(await watch(returningGuest.page).count(), 0)
  assert.equal(await returningGuest.page.evaluate(() => sessionStorage.getItem('folio.guest-id')), null)
  assert.deepEqual(returningGuest.writes, [])
  await returningGuest.page.close()

  const ordinary = await mock({ revision: 8 })
  await ordinary.go(episode + '?roleplay=1&latestRevision=7#episode-roleplay')
  await watch(ordinary.page).click()
  await choose(ordinary.page).waitFor()
  assert.equal(ordinary.writes.find(item => item.path.endsWith('/confirm')).input.expectedRevision, 8)
  await ordinary.page.close()

  const changed = await mock({ actor, reviseAtConfirm: true })
  await changed.go(episode + '?roleplay=1&latestRevision=7#episode-roleplay')
  await watch(changed.page).click()
  await changed.page.getByText('本集对话已更新，请确认当前版本。').waitFor()
  assert.deepEqual(changed.writes.map(item => item.input.expectedRevision), [7])
  await watch(changed.page).click()
  await choose(changed.page).waitFor()
  assert.deepEqual(changed.writes.map(item => item.input.expectedRevision), [7, 8])
  assert.ok(changed.writes.every(item => item.input.expectedEpisode === 4))
  await changed.page.close()

  const scheduled = await mock({ episode: 1, airing: 'scheduled' })
  await scheduled.go(episode + '?roleplay=1#episode-roleplay')
  await scheduled.page.getByRole('link', { name: '查看作品 · 站台纪事' }).waitFor()
  assert.match(await scheduled.page.locator('#episode-roleplay').innerText(), /第 1 集 · 角色对话\s+待播出/)
  assert.equal(await scheduled.page.getByRole('navigation', { name: '此前各集' }).count(), 0)
  assert.equal(await watch(scheduled.page).count(), 0)
  assert.deepEqual(scheduled.writes, [])
  await scheduled.page.close()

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
  assert.equal(await offline.page.getByRole('link', { name: '剧情问答' }).getAttribute('href'), episode + '?explore=1')
  offline.state.statusCode = 200
  await offline.page.getByRole('button', { name: '重试' }).click()
  await watch(offline.page).waitFor()
  assert.equal(new URL(offline.page.url()).pathname, episode)
  assert.deepEqual(offline.writes, [])
  await offline.page.close()

  const trial = await mock({ turnCode: 403 })
  await trial.go(episode + query)
  await watch(trial.page).click()
  await composer(trial.page).fill('这句留给原来的会话。')
  await send(trial.page).click()
  const login = trial.page.getByRole('link', { name: '登录继续聊' })
  const returnTo = new URL(await login.getAttribute('href'), base).searchParams.get('returnTo')
  const failed = trial.writes.at(-1)
  assert.equal(returnTo, episode + query)
  trial.state.actor = { ...actor, pending: true }
  trial.state.resumeFailures = 1
  trial.state.turnCode = 503
  await trial.page.reload()
  await trial.page.getByText('暂时无法加载这集的角色对话。').waitFor()
  await trial.page.getByRole('button', { name: '重试' }).click()
  assert.equal(await composer(trial.page).inputValue(), '这句留给原来的会话。')
  assert.equal(await trial.page.getByRole('link', { name: '登录继续聊' }).count(), 0)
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
  console.log('PASS roleplay deep links, drafts, cancellation, retries and watch gate')
} finally {
  await browser?.close()
  await vite.close()
  upstream.close()
}
