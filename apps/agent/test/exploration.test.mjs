import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context'
import { createModels, createProvider } from '@earendil-works/pi-ai/models'
import { openaiProvider } from '@earendil-works/pi-ai/providers/openai'
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai/utils/event-stream'
import { handleExploration, openExploration } from '../src/exploration.ts'

const model = openaiProvider().getModels().find(({ id }) => id === 'gpt-4.1-mini')
const card = { id: 'scene:some-anchor', kind: 'scene', title: '约定', text: '她为了守约才回到学校。', href: '/work/test/chapter/test#scene', source: '公开章节' }
const tool = 'search_evidence'
const input = () => ({
  turnId: randomUUID(), question: '她为何回到学校？', work: 'work', chapter: 'chapter', scene: '',
  history: [], toolToken: 'scoped-tool-token',
})

async function setup(t, { supported = true, answer = card.text, cardIds = [card.id], holdAnswer = false, cards = [card], skipLocal = false, localFields = {}, webCards = [], searchStatus = 'completed', webReport, cardReport, beforeWeb, auditReport, extractReport, pendingWeb = false } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'folio-exploration-test-'))
  let harness
  let url
  let notifyCheckpoint
  const checkpoint = new Promise((resolve) => { notifyCheckpoint = resolve })
  const callbacks = []
  const modelCalls = []
  const server = createServer(async (req, res) => {
    if (req.url === '/internal/exploration/tools') {
      let body = ''
      for await (const chunk of req) body += chunk
      const call = JSON.parse(body)
      callbacks.push({ body: call, authorization: req.headers.authorization })
      if (call.tool === 'search_web') {
        if (pendingWeb) { pendingWeb = false; res.writeHead(202).end(); return }
        await beforeWeb?.()
      }
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(call.tool === 'search_web' ? { cards: webCards, searchStatus } : { cards }))
      return
    }
    await handleExploration(req, res, 'local-test-token-with-at-least-32-characters', async () => harness)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  url = 'http://127.0.0.1:' + server.address().port
  async function reopen() {
    await harness?.close(ctx)
    const stream = (_model, context, options) => {
      const stream = createAssistantMessageEventStream()
      const hasEvidence = context.messages.some((message) => message.role === 'toolResult')
      modelCalls.push({ hasEvidence, tools: context.messages.flatMap((message) => (message.toolsAdded ?? []).map(({ name }) => name)), messages: context.messages })
      const msg = {
        role: 'assistant', api: model.api, provider: model.provider, model: model.id,
        usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        timestamp: Date.now(),
      }
      const lastUser = context.messages.filter(m => m.role === 'user').at(-1)
      if (context.messages.some(m => m.role === 'system' && m.sections?.instructions?.includes('独立证据核验员'))) {
        const raw = typeof lastUser.content === 'string' ? lastUser.content : lastUser.content.map(p => p.text).join('')
        const reviewed = JSON.parse(raw)
        const proofs = (reviewed.statements ?? []).flatMap((s, index) => s.cardIds.map(cardId => {
          const c = reviewed.cards.find(c => c.id === cardId)
          const value = Array.from(s.text).find(v => c.text.includes(v))
          return { index, cardId, quote: value, value }
        }))
        const audit = reviewed.task === 'extract' ? extractReport?.(reviewed) ?? { sufficient:false } : auditReport?.(reviewed) ?? { complete: true, proofs }
        stream.end({ ...msg, stopReason: 'stop', content: [{ type: 'text', text: JSON.stringify(audit) }] })
        return stream
      }
      const phaseInput = JSON.stringify(lastUser?.content)
      const report = phaseInput.includes('外部补查已完成') ? webReport :
        phaseInput.includes('将这个已取证的答案') ? cardReport : undefined
      if (hasEvidence && holdAnswer) {
        const abort = () => stream.end({ ...msg, stopReason: 'aborted', content: [] })
        if (options.signal.aborted) abort()
        else options.signal.addEventListener('abort', abort, { once: true })
        notifyCheckpoint()
      } else {
        stream.end(hasEvidence || skipLocal || report
          ? { ...msg, stopReason: 'stop', content: [{ type: 'text', text: JSON.stringify(report ?? { supported, answer, cardIds, ...localFields }) }] }
          : { ...msg, stopReason: 'toolUse', content: [{ type: 'toolCall', id: 'evidence-1', name: tool, arguments: { query: '回到学校' } }] })
      }
      return stream
    }
    const models = createModels()
    models.setProvider(createProvider({
      id: model.provider, baseUrl: model.baseUrl, models: [model],
      auth: { apiKey: { name: 'fixture', resolve: async () => ({ auth: { apiKey: 'fixture' } }) } },
      api: { stream, streamSimple: stream },
    }))
    harness = await openExploration(join(dir, 'agent.sqlite'), models, model.id, url)
  }
  await reopen()
  t.after(async () => {
    await harness?.close(ctx)
    await new Promise((resolve) => { server.close(resolve); server.closeAllConnections() })
    await rm(dir, { recursive: true, force: true })
  })
  function post(data, { token = 'local-test-token-with-at-least-32-characters', signal, interrupt = false } = {}) {
    return fetch(url + '/internal/exploration' + (interrupt ? '/interrupt' : ''), {
      method: 'POST', headers: { Authorization: 'Bearer ' + token }, body: JSON.stringify(data), signal,
    })
  }
  return { callbacks, modelCalls, checkpoint, post, reopen, resume: () => { holdAnswer = false } }
}

const expected = { answer: card.text, cardIds: [card.id], events: [{ tool, count: 1 }] }

test('authenticated concurrent dispatches reuse one Pi run and the completed receipt survives reopen', { timeout: 10000 }, async (t) => {
  const { post, reopen, callbacks, modelCalls } = await setup(t)
  const body = input()
  assert.equal((await post(body, { token: 'invalid' })).status, 403)
  assert.equal(modelCalls.length, 0)
  const results = await Promise.all([post(body), post(body)])
  for (const result of results) {
    assert.equal(result.status, 200)
    assert.deepEqual(await result.json(), expected)
  }
  assert.equal(modelCalls.length, 3)
  assert.deepEqual(modelCalls[0].tools, ['resolve_entity', 'get_context', 'get_relations', 'get_timeline', 'search_evidence'])
  assert.equal(JSON.stringify(modelCalls).includes(body.toolToken), false)
  assert.deepEqual(callbacks, [{
    authorization: 'Bearer ' + body.toolToken,
    body: { turnId: body.turnId, tool, query: '回到学校' },
  }])
  await reopen()
  assert.deepEqual(await (await post({ ...body, workTitle: "作品", edition: "电视动画" })).json(), expected)
  assert.equal(modelCalls.length, 3)
  assert.equal(callbacks.length, 1)
  assert.equal((await post({ ...body, question: '不同问题' })).status, 400)
})

test('Pi resumes the same turn after the evidence checkpoint without calling the tool twice', { timeout: 10000 }, async (t) => {
  const { post, checkpoint, reopen, resume, callbacks, modelCalls } = await setup(t, { holdAnswer: true })
  const body = input()
  const disconnected = new AbortController()
  const original = post(body, { signal: disconnected.signal })
  const abort = assert.rejects(original, { name: 'AbortError' })
  await checkpoint
  assert.equal(callbacks.length, 1)
  disconnected.abort()
  await abort
  resume()
  await reopen()
  assert.deepEqual(await (await post(body)).json(), expected)
  assert.equal(callbacks.length, 1)
  assert.deepEqual(modelCalls.map(({ hasEvidence }) => hasEvidence), [false, true, true, false])
})

test('unsupported citations and empty evidence safely produce an insufficiency response', { timeout: 10000 }, async (t) => {
  for (const fixture of [{ cardIds: ['invented'] }, { cards: [] }, { supported: false, cardIds: [card.id] }]) {
    const { post } = await setup(t, fixture)
    assert.deepEqual(await (await post(input())).json(), {
      answer: '还没找到能回答这个问题的出处，网上也没查到。',
      cardIds: [], webStatus: 'no_results',
      events: [{ tool, count: 1 }, { tool: 'search_web', count: 1 }],
    })
  }
})

test('interrupt joins running Pi work and prevents redispatch after reopen', { timeout: 10000 }, async (t) => {
  const { post, checkpoint, reopen, callbacks, modelCalls } = await setup(t, { holdAnswer: true })
  const body = input()
  const running = post(body)
  await checkpoint
  assert.equal((await post({ turnId: body.turnId }, { interrupt: true })).status, 204)
  assert.equal((await running).status, 409)
  await reopen()
  assert.equal((await post(body)).status, 409)
  assert.equal(modelCalls.length, 2)
  assert.equal(callbacks.length, 1)
})

test('Pi receives false-premise and causality instructions, and preserves a cited correction', { timeout: 10000 }, async (t) => {
  const excerpt = '卡特琳娜与阿西莫夫出现在酒吧。此时赏金猎人没有在场。'
  const correction = '酒吧这段只记载了卡特琳娜与阿西莫夫。斯派克并未在场，现有资料无法确认他是否注意到卡特琳娜。'
  const { post, modelCalls } = await setup(t, { answer: correction, cards: [{ ...card, text: excerpt }] })
  const response = await post({ ...input(), question: '在酒吧这一幕，斯派克为什么会注意到卡特琳娜？' })
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { ...expected, answer: correction })
  const prompt = modelCalls[0].messages.find((message) => message.role === 'system').sections.instructions
  assert.match(prompt, /先核对问题的前提/)
  assert.match(prompt, /同场、相邻发生.*不能证明动机/)
  assert.match(prompt, /证据明确反驳问题的前提/)
  assert.match(prompt, /没有确认问题中的动作或动机/)
  assert.ok(modelCalls[1].messages.some((message) => message.role === 'toolResult' &&
    message.content.some((part) => part.text?.includes(excerpt))))
})

test('question and answer limits count Unicode code points like Gin', { timeout: 10000 }, async (t) => {
  const answer = '🌟'.repeat(6000)
  const { post } = await setup(t, { answer, cards: [{ ...card, text: answer }] })
  const response = await post({ ...input(), question: '🌟'.repeat(1500) })
  assert.equal(response.status, 200)
  assert.equal((await response.json()).answer, answer)
  assert.equal((await post({ ...input(), question: '🌟'.repeat(1501) })).status, 400)
})

const webCard = { id: 'web:one', kind: 'web', title: '制作访谈', text: '公开访谈确认由乐队录制。', href: 'https://example.org/interview', source: '访谈', publishedAt: '2026-10-12T10:00:00Z', retrievedAt: '2026-12-01T08:00:00Z' }
const sourced = { supported: true, answer: webCard.text, cardIds: [webCard.id] }
const artifact = { kind: 'answer', title: '录制资料', items: [{ label: '演奏', text: webCard.text, cardIds: [webCard.id] }] }

test('a local miss triggers one scoped web search and a cited durable answer card across reattachment', async t => {
  const { post, reopen, callbacks, modelCalls } = await setup(t, { supported: false, webCards: [webCard],
    localFields: { searchTerms: ['Tank!', 'Seatbelts', 'private@example.org', 'https://example.org', '13800000000'] },
    webReport: { ...sourced, artifact } })
  const body = { ...input(), question: '「Tank!」是哪支乐队演奏的？我的邮箱是 private@example.org' }
  const [a,b] = await Promise.all([post(body),post(body)])
  const response = await a.json()
  assert.deepEqual(response, await b.json())
  assert.deepEqual(response.artifact, artifact)
  assert.equal(response.webStatus, 'used')
  assert.deepEqual(response.cardIds, [webCard.id])
  assert.deepEqual(callbacks.map(c => c.body.tool), [tool, 'search_web'])
  assert.match(callbacks[1].body.query, /Tank!/)
  assert.doesNotMatch(callbacks[1].body.query, /private|example|https|138000|邮箱/)
  assert.ok(modelCalls.some(c => JSON.stringify(c.messages).includes(webCard.publishedAt)))
  await reopen()
  assert.deepEqual(await (await post(body)).json(), response)
  assert.equal(callbacks.length, 2)
})

test('a skipped model lookup still records a local check before web and distinguishes a provider failure', async t => {
  const { post, callbacks } = await setup(t, { skipLocal: true, supported: false, cards: [], searchStatus: 'failed' })
  const response = await (await post(input())).json()
  assert.deepEqual(callbacks.map(c => c.body.tool), ['get_context', 'search_web'])
  assert.equal(response.webStatus, 'unavailable')
  assert.equal(response.answer, '这个细节还没法确认，网页也暂时查不了。可以晚点再问。')
  assert.deepEqual(response.cardIds, [])
  assert.equal(response.artifact, undefined)
})

test('current news requires a dated web citation even when the local model claims coverage', async t => {
  const body = { ...input(), question: '这部作品有最新消息吗？' }
  for (const [webCards, webReport, status] of [
    [[webCard], { ...sourced, artifact }, 'used'],
    [[{ ...webCard, publishedAt: undefined }], sourced, 'insufficient'],
    [[webCard], { ...sourced, cardIds: [card.id] }, 'insufficient'],
    [[webCard], { ...sourced, cardIds: ['invented'] }, 'insufficient'],
  ]) {
    const { post, callbacks } = await setup(t, { webCards, webReport })
    const result = await (await post(body)).json()
    assert.equal(result.webStatus, status)
    if (status === 'insufficient') assert.equal(result.answer, '找到了相关网页，但还不能确认你问的这一点。')
    assert.deepEqual(callbacks.map(c => c.body.tool), [tool,'search_web'])
    assert.match(callbacks[1].body.query, /最新/)
  }
})

test('a narrative present-tense question does not trigger external research when local evidence suffices', async t => {
  const { post, callbacks } = await setup(t)
  assert.deepEqual(await (await post({ ...input(), question: '他现在为什么逃走？' })).json(), expected)
  assert.deepEqual(callbacks.map(c => c.body.tool), [tool])
})

test('a requested local timeline supports revisions and keeps every item bound to current evidence', async t => {
  const timeline = { kind: 'timeline', title: '她的行程', items: [{ label: '回到学校', text: card.text, cardIds: [card.id] }] }
  const { post, modelCalls, callbacks } = await setup(t, {
    localFields: { artifact: { ...timeline, items: [{ ...timeline.items[0], cardIds: ['old-only'] }] } },
    cardReport: { artifact: timeline },
  })
  const body = { ...input(), question: '只保留她回到学校的事件。', history: [{ question:'做一张时间线', answer:'上一版', artifact: {
    ...timeline, items:[{ label:'旧条目',text:'只作历史上下文使用',cardIds:['old-only'] }],
  } }] }
  const result = await (await post(body)).json()
  assert.deepEqual(result.artifact, timeline)
  assert.deepEqual(result.cardIds, [card.id])
  assert.ok(modelCalls.some(c => JSON.stringify(c.messages).includes('旧条目')))
  assert.deepEqual(callbacks.map(c => c.body.tool), [tool])
})

test('interrupting a durable web lookup prevents synthesis and later reattachment', async t => {
  let started, release
  const fetching = new Promise(r => { started = r }), gate = new Promise(r => { release = r })
  const { post, callbacks } = await setup(t, { supported: false, webCards: [webCard], webReport: sourced,
    beforeWeb: async () => { started(); await gate } })
  const body = input(), running = post(body)
  try {
    await fetching
    assert.equal((await post({turnId:body.turnId}, {interrupt:true})).status, 204)
    assert.equal((await running).status, 409)
    assert.equal((await post(body)).status, 409)
    assert.equal(callbacks.length, 2)
  } finally { release() }
})

test('a chapterless published work can research after its empty local result', async t => {
  const { post, callbacks } = await setup(t, { supported: false, cards: [], webCards: [webCard],
    webReport: { ...sourced, artifact } })
  const body = { ...input(), chapter: '', scene: '' }
  assert.equal((await post({ ...body, scene: 'unknown' })).status, 400)
  const result = await (await post(body)).json()
  assert.equal(result.webStatus, 'used')
  assert.deepEqual(result.artifact, artifact)
  assert.deepEqual(callbacks.map(c => c.body.tool), [tool, 'search_web'])
})

test('a correct edition ID cannot substantiate a creator identity, even when the generator insists it can', async t => {
  const edition = { ...card, id: 'work/123/edition', title: '版本说明', text: '1998 · TV 动画 · 全 26 集' }
  const creator = { ...webCard, text: '原声作曲：菅野洋子' }
  const { post, callbacks } = await setup(t, { cards: [edition], answer: '作品的作曲是菅野洋子。',
    cardIds: [edition.id], webCards: [creator], webReport: { supported: true, answer: '原声作曲：菅野洋子', cardIds: [creator.id] } })
  const r = await (await post({ ...input(), question: '1998 年 TV 版的音乐由谁负责？' })).json()
  assert.deepEqual(callbacks.map(c => c.body.tool), [tool,'search_web'])
  assert.equal(r.webStatus, 'used')
  assert.deepEqual(r.cardIds, [creator.id])
  assert.equal(r.artifact.kind, 'answer')
})

test('a fabricated verbatim proof on a real card fails independent checking and requires web research', async t => {
  const { post, callbacks } = await setup(t, { answer: '这部作品的导演是甲先生。',
    auditReport: () => ({ complete: true, proofs: [{ index: 0, cardId: card.id, quote: '导演是甲先生', value:'甲先生' }] }) })
  const result = await (await post(input())).json()
  assert.equal(result.webStatus, 'no_results')
  assert.deepEqual(callbacks.map(c => c.body.tool), [tool, 'search_web'])
})

test('a pending replay waits for the existing web snapshot', {timeout:10000}, async t => {
  const { post, callbacks } = await setup(t, { supported:false,pendingWeb:true,webCards:[webCard],webReport:{...sourced,artifact} })
  const result = await (await post(input())).json()
  assert.equal(result.webStatus,'used')
  assert.deepEqual(callbacks.map(c => c.body.tool),[tool,'search_web','search_web'])
  assert.deepEqual(callbacks[1],callbacks[2])
})

test('a valid short source excerpt repairs a malformed compound proof without inventing a translated name', async t => {
  const source = { ...webCard, title: '星际牛仔', text: '形式：TV；条目收录的开播日期：1998-10-23；音乐：菅野よう子；话数：26' }
  const { post, callbacks } = await setup(t, { supported: false, webCards: [source],
    webReport: { supported:true, answer:'这部作品由菅野洋子负责音乐。', cardIds:[source.id] },
    auditReport: () => ({ complete:true, proofs:[{ index:0,cardId:source.id,quote:source.text,value:'TV；音乐：菅野洋子' }] }),
    extractReport: () => ({ sufficient:true,extracts:[{cardId:source.id,quote:source.text}] }),
  })
  const r = await (await post({ ...input(), question:'音乐由谁负责？给我答案卡。' })).json()
  assert.equal(r.webStatus,'used')
  assert.equal(r.answer, '音乐：菅野よう子')
  assert.deepEqual(r.artifact.items, [{label:'星际牛仔',text:r.answer,cardIds:[source.id]}])
  assert.deepEqual(callbacks.map(c => c.body.tool), [tool,'search_web'])
})

test('a previously rejected caption can be replaced with a locally grounded role card', async t => {
  const { post, callbacks } = await setup(t, { answer:'已制作角色卡。', auditReport: () => ({
    sufficient:true,extracts:[{cardId:card.id,quote:card.text}],
  }) })
  const r = await (await post({ ...input(), question:'给她制作角色卡，解释她回学校的动机。' })).json()
  assert.equal(r.artifact.kind,'character')
  assert.equal(r.artifact.items[0].text, card.text)
  assert.deepEqual(callbacks.map(c => c.body.tool), [tool])
})

test('unverified extract text is discarded', async t => {
  const { post } = await setup(t, { auditReport: () => ({ sufficient:true, extracts:[{cardId:card.id, quote:'她被迫回学校。'}] }) })
  const result = await (await post(input())).json()
  assert.equal(result.webStatus,'no_results')
  assert.deepEqual(result.cardIds,[])
})

test('news keeps the requested date window and subject, skipping unrequested years and translations', async t => {
  for (const window of ['今天','本周','本月']) {
    const { post, callbacks } = await setup(t, { localFields:{searchTerms:['BEAMS','Cowboy Bebop TV 2024','2025','ビームス']} })
    await post({ ...input(), workTitle:'星际牛仔', question:window + '的 BEAMS 联动有什么更新？' })
    assert.match(callbacks[1].body.query, new RegExp(window + ' 最新消息 BEAMS'))
    assert.doesNotMatch(callbacks[1].body.query,/2024|2025|ビームス/)
  }
})


test('timeline excerpts show one publication date and sort the original headlines by date', async t => {
  const sources = ['2026-11-08', '2026-10-23'].map((date,i) => ({ ...webCard, id:'web:'+i,
    title:'作品官方活动 '+i,publishedAt:date+'T06:00:00Z',text:date+' 报道，新闻标题：作品官方活动 '+i }))
  const { post } = await setup(t, { supported:false, webCards:sources,
    webReport:{supported:true, answer:'有两篇报道', cardIds:sources.map(c => c.id)},
    auditReport:() => ({sufficient:true, extracts:sources.map(c => ({cardId:c.id,quote:c.text}))}),
  })
  const r = await (await post({ ...input(), question:'最近有哪些公开报道？按报道日期制作时间线。' })).json()
  assert.equal(r.answer,'2026-10-23 报道：作品官方活动 1\n2026-11-08 报道：作品官方活动 0')
  assert.deepEqual(r.artifact.items.map(i => i.label), ['2026-10-23','2026-11-08'])
})

test('a compound world question with only a confirmed action researches the missing rule and retains the supported portion', async t => {
  const scene = { ...card, text:'两名同伴盯上了一个通缉犯。' }
  const { post, callbacks } = await setup(t, { answer:'两人盯上通缉犯。', cards:[scene], localFields:{needsWeb:true},
    auditReport:() => ({sufficient:true,extracts:[{cardId:scene.id,quote:scene.text}]}),
    extractReport:() => ({sufficient:false,extracts:[{cardId:scene.id,quote:scene.text}],missing:['悬赏机制']}),
  })
  const result = await (await post({ ...input(), question:'做世界观卡，只整理这一集开场的职业和悬赏机制。' })).json()
  assert.deepEqual(callbacks.map(c => c.body.tool), [tool, 'search_web'])
  assert.equal(result.webStatus,'no_results')
  assert.equal(result.artifact.kind,'world')
  assert.deepEqual(result.artifact.items.map(i => i.text),[scene.text])
  assert.equal(result.answer, scene.text + '\n\n至于你问的「悬赏机制」，还没法确定。网上也没查到相关出处。')
})
