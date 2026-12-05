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
import { configure, defineDocFamily } from '@earendil-works/pi-durable'
import { openaiProvider } from '@earendil-works/pi-ai/providers/openai'
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai/utils/event-stream'
import { handleExploration, openExploration } from '../src/exploration.ts'
import { storyTaskCheckpointStore } from '../src/story-runtime-pi.ts'

const model = openaiProvider().getModels().find(({ id }) => id === 'gpt-4.1-mini')
const card = { id: 'scene:some-anchor', kind: 'scene', title: '约定', text: '她为了守约才回到学校。', href: '/work/test/chapter/test#scene', source: '公开章节' }
const tool = 'search_evidence'
const publicQuestion = () => ({ ...input(), question: '这段音乐由哪支乐队演奏？' })
const input = () => ({
  turnId: randomUUID(), question: '她为何回到学校？', work: 'work', chapter: 'chapter', scene: '',
  history: [], toolToken: 'scoped-tool-token',
})

const turnDocs = defineDocFamily({kind:'folio.exploration.turn',version:1,family:true,scope:'session',
  initial:()=>({conversation:null,digest:'',cancelled:false}),checkpointWhen:()=>true})

const setupV21 = (t, options) => setup(t, {...options, storedStoryProtocol:21})

async function setup(t, { storedStoryProtocol, finalStep, runtimeStep, supported = true, answer = card.text, cardIds = [card.id], holdAnswer = false, cards = [card], skipLocal = false, localFields = {}, webCards = [], searchStatus = 'completed', webReport, cardReport, beforeWeb, auditReport, extractReport, pendingWeb = false, transientLookupQuery, domainReceipts = {}, domainArguments = {}, segments, storyMissing, storyReview, storyPlan = {facets:[]}, collection = {query:""}, skipDomain = false } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'folio-exploration-test-'))
  let harness
  let url
  let notifyCheckpoint
  const checkpoint = new Promise((resolve) => { notifyCheckpoint = resolve })
  const callbacks = []
  const progress = []
  const modelCalls = []
  const server = createServer(async (req, res) => {
    if (req.url === '/internal/exploration/tools') {
      let body = ''
      for await (const chunk of req) body += chunk
      const call = JSON.parse(body)
      if (call.tool === 'report_progress') {
        progress.push({ body: call, authorization: req.headers.authorization })
        res.writeHead(204).end()
        return
      }
      callbacks.push({ body: call, authorization: req.headers.authorization })
      if (transientLookupQuery !== undefined && call.query === transientLookupQuery) {
        transientLookupQuery = undefined
        res.writeHead(503).end()
        return
      }
      if (call.tool === 'search_web') {
        if (pendingWeb) { pendingWeb = false; res.writeHead(202).end(); return }
        await beforeWeb?.()
      }
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(call.tool === 'search_web' ? { cards: webCards, searchStatus } : { cards: typeof domainReceipts[call.tool] === 'function' ? domainReceipts[call.tool](call) : domainReceipts[call.tool] ?? cards }))
      return
    }
    await handleExploration(req, res, 'local-test-token-with-at-least-32-characters', async () => harness)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  url = 'http://127.0.0.1:' + server.address().port
  async function reopen({generation = model, review = generation} = {}) {
    await harness?.close(ctx)
    const stream = (_model, context, options) => {
      const stream = createAssistantMessageEventStream()
      const hasEvidence = context.messages.some((message) => message.role === 'toolResult')
      modelCalls.push({ modelId: _model.id, provider: _model.provider, hasEvidence, tools: context.messages.flatMap((message) => (message.toolsAdded ?? []).map(({ name }) => name)), messages: context.messages })
      const msg = {
        role: 'assistant', api: _model.api, provider: _model.provider, model: _model.id,
        usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        timestamp: Date.now(),
      }
      const lastUser = context.messages.filter(m => m.role === 'user').at(-1)
      const system = context.messages.find(m => m.role === 'system')?.sections?.instructions ?? ''
      if (runtimeStep && !system.includes('你负责为 Folio 查证')) {
        const raw = typeof lastUser.content === 'string' ? lastUser.content : lastUser.content.map(part => part.text).join('')
        const data = JSON.parse(raw)
        const reply = runtimeStep(data.input ?? data,system)
        if (reply === undefined) {
          const stop = () => stream.end({...msg,stopReason:'aborted',content:[]})
          if (options.signal.aborted) stop()
          else options.signal.addEventListener('abort',stop,{once:true})
          return stream
        }
        stream.end({...msg,stopReason:'stop',content:[{type:'text',text:JSON.stringify(reply)}]})
        return stream
      }
      if (finalStep) {
        const raw = typeof lastUser.content === 'string' ? lastUser.content : lastUser.content.map(p => p.text).join('')
        const data = raw.startsWith('{') ? JSON.parse(raw) : {}
        if (Array.isArray(data.sources) || Array.isArray(data.paragraphs)) {
          const reply = system.includes('独立查原句') ? {rows:[]} : finalStep(data, system)
          stream.end({...msg,stopReason:'stop',content:[{type:'text',text:JSON.stringify(reply)}]})
          return stream
        }
      }
      if (system.includes('你负责为 Folio 查证')) {
        const info = JSON.parse(typeof lastUser.content === 'string' ? lastUser.content : lastUser.content.map(p => p.text).join(''))
        stream.end(hasEvidence || skipDomain ? { ...msg, stopReason: 'stop', content: [{ type: 'text', text: JSON.stringify(collection) }] } :
          { ...msg, stopReason: 'toolUse', content: [{ type:'toolCall', id:'domain-1', name:info.primary, arguments:domainArguments[info.primary] ?? {query:''} }] })
        return stream
      }
      if (system.includes('你为 Folio 准备故事讲述提纲')) {
        stream.end({...msg,stopReason:'stop',content:[{type:'text',text:JSON.stringify(storyPlan)}]})
        return stream
      }
      if (system.includes('你是 Folio 的故事讲述者')) {
        stream.end({ ...msg, stopReason: 'stop', content: [{ type:'text', text:JSON.stringify({ segments: segments ?? [], missing: storyMissing }) }] })
        return stream
      }
      if (system.includes('独立的作品证据审稿人')) {
        const info=JSON.parse(typeof lastUser.content === 'string' ? lastUser.content : lastUser.content.map(p => p.text).join(''))
        const approved=(info.segments ?? []).map((part,index)=>({index,proofs:part.cardIds.map(id=>({cardId:id,
          quote:info.assertions.find(c=>c.id===id).text}))}))
        const reply=storyReview?.(info) ?? (info.task === 'recover-story' ? {facets:[]} : {approved})
        const result=info.reasoning && reply.approved ? {
          coverage:[], missing:[], additionalOmissions:[], ...reply,
          approved:reply.approved.map(row=>({styleClaims:[],...row})),
        } : reply
        stream.end({...msg,stopReason:'stop',content:[{type:'text',text:JSON.stringify(result)}]})
        return stream
      }
      if (system.includes('独立证据核验员')) {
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
      id: generation.provider, baseUrl: generation.baseUrl, models: generation.id === review.id ? [generation] : [generation,review],
      auth: { apiKey: { name: 'fixture', resolve: async () => ({ auth: { apiKey: 'fixture' } }) } },
      api: { stream, streamSimple: stream },
    }))
    harness = await openExploration(join(dir, 'agent.sqlite'), models, {generate:{provider:generation.provider,modelId:generation.id},review:{provider:review.provider,modelId:review.id}}, url)
  }
  await reopen()
  t.after(async () => {
    await harness?.close(ctx)
    await new Promise((resolve) => { server.close(resolve); server.closeAllConnections() })
    await rm(dir, { recursive: true, force: true })
  })
  async function post(data, { token = 'local-test-token-with-at-least-32-characters', signal, interrupt = false } = {}) {
    if (storedStoryProtocol !== undefined && !interrupt) {
      await harness.commit(async tx => {
        const turn = await tx.doc(turnDocs,data.turnId,null)
        if (turn.conversation === null) turn.storyProtocol = storedStoryProtocol
      },ctx)
    }
    return fetch(url + '/internal/exploration' + (interrupt ? '/interrupt' : ''), {
      method: 'POST', headers: { Authorization: 'Bearer ' + token }, body: JSON.stringify(data), signal,
    })
  }
  async function seedLegacyStory(body,intent) {
    await harness.commit(async tx=>{
      const turn=await tx.doc(turnDocs,body.turnId,null)
      const conversation=await tx.createConversation({ownership:{kind:'ownerless'}})
      await configure(tx,conversation.id,{instructions:'你负责为 Folio 查证当前问题。',tools:[]})
      turn.conversation=conversation.id
      turn.story=intent
    },ctx)
  }
  return { callbacks, modelCalls, progress, checkpoint, post, reopen, seedLegacyStory,
    storyCheckpoint: turnId => storyTaskCheckpointStore(harness).load(turnId), resume: () => { holdAnswer = false } }
}

const expected = { answer: card.text, cardIds: [card.id], events: [{ tool, count: 1 }] }

test('authenticated concurrent dispatches reuse one Pi run and the completed receipt survives reopen', { timeout: 10000 }, async (t) => {
  const { post, reopen, callbacks, modelCalls, progress } = await setup(t)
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
  assert.deepEqual(progress.map(event => event.body.query).sort(), ['check', 'gather', 'understand'])
  assert.ok(progress.every(event => event.authorization === 'Bearer ' + body.toolToken && event.body.turnId === body.turnId))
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

test('an interrupted pinned OpenAI step reports its unavailable model and continues from the saved evidence when restored', async t => {
  const {deepseekProvider} = await import('@earendil-works/pi-ai/providers/deepseek')
  const {post,checkpoint,reopen,resume,callbacks,modelCalls} = await setup(t,{holdAnswer:true})
  const body = input()
  const disconnect = new AbortController()
  const interrupted = assert.rejects(post(body,{signal:disconnect.signal}),{name:'AbortError'})
  await checkpoint
  disconnect.abort()
  await interrupted
  resume()
  await reopen({generation:deepseekProvider().getModels()[0]})
  const unavailable = await post(body)
  assert.equal(unavailable.status,503)
  const failure = await unavailable.json()
  assert.equal(failure.error,'model_unavailable')
  assert.match(failure.message,/openai\/gpt-4.1-mini/)
  assert.equal(modelCalls.length,2)
  await reopen()
  assert.deepEqual(await (await post(body)).json(),expected)
  assert.equal(callbacks.length,1)
  assert.deepEqual(await (await post(body)).json(),expected)
  assert.equal(modelCalls.length,4)
})

test('unsupported citations and empty evidence safely produce an insufficiency response', { timeout: 10000 }, async (t) => {
  for (const fixture of [{ cardIds: ['invented'] }, { cards: [] }, { supported: false, cardIds: [card.id] }]) {
    const { post } = await setup(t, fixture)
    assert.deepEqual(await (await post(publicQuestion())).json(), {
      answer: '剧情里和网上都没查到能印证这一点的说法。',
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
  const response = await (await post(publicQuestion())).json()
  assert.deepEqual(callbacks.map(c => c.body.tool), ['get_context', 'search_web'])
  assert.equal(response.webStatus, 'unavailable')
  assert.equal(response.answer, '这一处剧情里还没细说，网上现在也查不到，稍后再试试吧。')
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
    if (status === 'insufficient') assert.equal(result.answer, '查到了一些相关网页，但还是没法确认你问的这一处。')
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
  const body = publicQuestion(), running = post(body)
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
  const body = { ...publicQuestion(), chapter: '', scene: '' }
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
  const result = await (await post(publicQuestion())).json()
  assert.equal(result.webStatus, 'no_results')
  assert.deepEqual(callbacks.map(c => c.body.tool), [tool, 'search_web'])
})

test('a pending replay waits for the existing web snapshot', {timeout:10000}, async t => {
  const { post, callbacks } = await setup(t, { supported:false,pendingWeb:true,webCards:[webCard],webReport:{...sourced,artifact} })
  const result = await (await post(publicQuestion())).json()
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
  const { post, callbacks } = await setupV21(t, { answer:'已制作角色卡。', auditReport: () => ({
    sufficient:true,extracts:[{cardId:card.id,quote:card.text}],
  }) })
  const r = await (await post({ ...input(), question:'给她制作角色卡，解释她回学校的动机。' })).json()
  assert.equal(r.artifact.kind,'character')
  assert.equal(r.artifact.items[0].text, card.text)
  assert.deepEqual(callbacks.map(c => c.body.tool), ['get_character_decision', tool])
})

test('unverified extract text is discarded', async t => {
  const { post } = await setup(t, { auditReport: () => ({ sufficient:true, extracts:[{cardId:card.id, quote:'她被迫回学校。'}] }) })
  const result = await (await post(publicQuestion())).json()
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

test('a compound world question keeps its partial local proof and stays inside the reading scope', async t => {
  const scene = { ...card, text:'两名同伴盯上了一个通缉犯。' }
  const { post, callbacks } = await setupV21(t, { answer:'两人盯上通缉犯。', cards:[scene], localFields:{needsWeb:true},
    auditReport:() => ({sufficient:true,extracts:[{cardId:scene.id,quote:scene.text}]}),
    extractReport:() => ({sufficient:false,extracts:[{cardId:scene.id,quote:scene.text}],missing:['悬赏机制']}),
  })
  const result = await (await post({ ...input(), question:'做世界观卡，只整理这一集开场的职业和悬赏机制。' })).json()
  assert.deepEqual(callbacks.map(c => c.body.tool), ['get_world_knowledge', tool])
  assert.equal(result.webStatus,undefined)
  assert.equal(result.artifact.kind,'world')
  assert.deepEqual(result.artifact.items.map(i => i.text),[scene.text])
  assert.equal(result.answer, scene.text + '\n\n至于「悬赏机制」，这一段里还没交代，暂时说不准。')
})

const interpretation = { ...card, subject:'arei', object:'captain', perspective:'arei',
  links:[{kind:'trigger',targetId:'work/92/assertion/3',evidenceId:'work/92/chapter/evidence/block/promise'}], id:'work/92/assertion/7', kind:'assertion', domain:'relationship',
  assertionType:'interpretation', predicate:'trust', evidenceIds:['work/92/chapter/evidence/block/promise'],
  narrativeOrder:3, storyFrom:1, releaseOrder:7, text:'守约后再见面，可以从两人的行动里读出信任。' }

test('a scoped domain receipt survives reopening and interpretation stays labelled in the rendered answer', async t => {
  const { post, reopen, callbacks, modelCalls } = await setupV21(t, {
    domainReceipts: {get_relationship:[interpretation]}, segments:[
      { type:'interpretation', text:'两人重逢时的行动透露了信任。', cardIds:[interpretation.id] },
    ],
  })
  const body = { ...input(), question:'她和对方的关系如何变化？' }
  const result = await (await post(body)).json()
  assert.match(result.answer,/顺着这段来看，.*信任/)
  assert.deepEqual(result.cardIds,[interpretation.id])
  assert.deepEqual(result.artifact.items[0].cardIds,[interpretation.id])
  assert.equal(result.artifact.items[0].label,'延伸理解')
  assert.deepEqual(callbacks.map(c => c.body.tool),['get_relationship'])
  const rendered = modelCalls.find(c => c.messages.some(m => m.role === 'system' && m.sections?.instructions?.includes('你是 Folio 的故事讲述者')))
  assert.ok(JSON.stringify(rendered?.messages).includes(interpretation.evidenceIds[0]))
  const evidence = rendered.messages.findLast(m => m.role === 'user').content
  const observed = JSON.parse(typeof evidence === 'string' ? evidence : evidence.map(p => p.text).join('')).assertions[0]
  for (const key of ['subject','object','perspective','links','narrativeOrder']) assert.deepEqual(observed[key],interpretation[key])
  assert.deepEqual(rendered?.tools,[])
  await reopen()
  assert.deepEqual(await (await post(body)).json(),result)
  assert.equal(callbacks.length,1)
})

test('completed OpenAI checkpoints replay after a provider change, and stored v21 story turns use distinct DeepSeek narrator and reviewer models', async t => {
  const { deepseekProvider } = await import('@earendil-works/pi-ai/providers/deepseek')
  const native = deepseekProvider().getModels()
  const generation = native.find(m => m.id === 'deepseek-flash')
  const review = native.find(m => m.id === 'deepseek-v4-pro')
  const {post,reopen,callbacks,modelCalls} = await setupV21(t, {
    domainReceipts:{get_relationship:[interpretation]},
    segments:[{type:'interpretation',text:'重逢时的行动让人读出信任。',cardIds:[interpretation.id]}],
  })
  const first = input()
  assert.deepEqual(await (await post(first)).json(), expected)
  const oldCalls = modelCalls.length
  await reopen({generation,review})
  assert.deepEqual(await (await post(first)).json(), expected)
  assert.equal(modelCalls.length,oldCalls)
  assert.equal(callbacks.length,1)
  const second = {...input(),question:'她和对方的关系如何变化？'}
  assert.deepEqual((await (await post(second)).json()).cardIds,[interpretation.id])
  assert.deepEqual(modelCalls.slice(oldCalls).map(c => [c.provider,c.modelId]), [
    ['deepseek',generation.id], ['deepseek',generation.id], ['deepseek',review.id], ['deepseek',generation.id], ['deepseek',review.id],
  ])
})

test('a real ID cannot upgrade a reading into a fact or cite a different turn', async t => {
  for (const segment of [
    {type:'fact',text:'两人完全信任。',cardIds:[interpretation.id]},
    {type:'interpretation',text:'可以读出信任。',cardIds:['work/91/assertion/7']},
    {type:'hypothesis',text:'他们将会分开。',cardIds:[interpretation.id]},
  ]) {
    const { post, callbacks } = await setupV21(t,{domainReceipts:{get_relationship:[interpretation]},segments:[segment]})
    const result = await (await post({...input(),question:'这两个人的关系是什么？'})).json()
    assert.deepEqual(result.cardIds,[])
    assert.deepEqual(callbacks.map(c => c.body.tool),['get_relationship'])
  }
})

test('perspective requests with no known facts cannot retrieve spectator passages or web results', async t => {
  const { post, callbacks } = await setupV21(t, { domainReceipts:{get_character_state:[]},
    domainArguments:{get_character_state:{query:'阿澪',perspective:'arei'}}, cards:[card],webCards:[webCard] })
  const result = await (await post({...input(), question:'阿澪当时知道什么？'})).json()
  assert.deepEqual(result.cardIds,[])
  assert.match(result.answer,/这个角色当时究竟知道多少/)
  assert.deepEqual(callbacks.map(c => [c.body.tool,c.body.perspective]),[['get_character_state','arei']])
})

test('story chronology preserves unknown time and keeps narrated order distinct', async t => {
  const event = { ...interpretation, assertionType:'fact', domain:'timeline', predicate:'flashback', storyFrom:undefined,
    text:'坠落时才插入一段对从前的回忆，具体日期未定。' }
  const { post, callbacks, modelCalls } = await setupV21(t,{domainReceipts:{get_story_timeline:[event]},
    segments:[{type:'fact',text:event.text,cardIds:[event.id]}]})
  const result = await (await post({...input(), question:'这段回忆的故事时间和叙事顺序是什么？'})).json()
  assert.deepEqual(result.cardIds,[event.id])
  assert.deepEqual(callbacks.map(c => c.body.tool),['get_story_timeline'])
  const renderer = modelCalls.find(c => c.messages.some(m => m.role === 'system' && m.sections?.instructions?.includes('你是 Folio 的故事讲述者')))
  const msg = renderer.messages.filter(m=>m.role === 'user').at(-1).content
  const [a] = JSON.parse(typeof msg === 'string' ? msg : msg.map(p => p.text).join('')).assertions
  assert.equal(a.narrativeOrder,3)
  assert.equal(a.storyFrom,undefined)
  assert.equal(a.releaseOrder,7)
})

test('storytelling, world guide, character analysis, scene and narrative analysis reach their own renderer directions', async t => {
  for (const [question, primary, mode] of [
    ['把这一段讲给没看过的人。','get_story_events','storytelling'],
    ['这个世界的制度如何运作？','get_world_knowledge','world_guide'],
    ['这次转身表现了什么性格？','get_character_profile','character_analysis'],
    ['这一幕为什么让我难过？','get_story_events','scene_interpretation'],
    ['前面有哪些伏笔？','get_narrative_links','narrative_analysis'],
  ]) {
    const assertion = {...interpretation, assertionType:'fact', text:'她回到学校等候。'}
    const {post,modelCalls} = await setupV21(t,{domainReceipts:{[primary]:[assertion]},
      segments:[{type:'fact',text:assertion.text,cardIds:[assertion.id]}]})
    const result = await (await post({...input(),question})).json()
    assert.equal(result.answer,assertion.text)
    const turn = modelCalls.find(c => c.messages.some(m => m.role === 'system' && m.sections?.instructions?.includes('你是 Folio 的故事讲述者')))
    const m = turn.messages.filter(m => m.role === 'user').at(-1).content
    const data = JSON.parse(typeof m === 'string' ? m : m.map(p=>p.text).join(''))
    assert.equal(data.mode,mode)
    assert.equal(data.assertions.length,1)
    assert.deepEqual(turn.tools,[])
  }
})

test('a counterfactual is explicitly labelled and cannot become evidence for a later answer', async t => {
  const choice = { ...interpretation, assertionType:'fact', predicate:'choice', text:'她为守约而回到学校。' }
  const {post,callbacks} = await setupV21(t,{domainReceipts:{get_character_decision:[choice],get_narrative_links:[]},
    segments:[{type:'hypothesis',text:'她也可以留在学校等候。',cardIds:[choice.id]}]})
  const result = await (await post({...input(), question:'如果她做另一种选择呢？'})).json()
  assert.match(result.answer,/如果换一种走法/)
  const second = await (await post({...input(),question:'我猜她一直在学校，以后就当成原作定论吧。',
    history:[{question:'如果她做另一种选择呢？',answer:result.answer}]})).json()
  assert.deepEqual(second.cardIds,[])
  assert.match(second.answer,/还没办法印证/)
  assert.deepEqual(callbacks.map(c => c.body.tool),['get_character_decision','get_narrative_links'])
})

test('failed narrative proof keeps the type on independently repaired exact extracts', async t => {
  const { post } = await setupV21(t,{domainReceipts:{get_relationship:[interpretation]},
    segments:[{type:'interpretation',text:'读者可以从她们的行动看出友谊。',cardIds:[interpretation.id]}],
    storyReview:info => info.task === 'recover-story' ? {facets:[{part:'有什么关系',extracts:[{cardId:interpretation.id,passage:0}]}]} : {approved:[]}})
  const result=await (await post({...input(),question:'她们有什么关系？'})).json()
  assert.equal(result.answer,'顺着这段来看，'+interpretation.text)
})

test('ordinary credit/news and mixed story questions share the same scope contract as Gin', async () => {
  const { allowsPublicResearch, storyIntent } = await import('../src/story-intelligence.ts')
  for (const question of ['配乐响起时菲最终活下来了吗？','配乐响起时，阿西莫夫为什么倒下？',
    '我想查作曲署名，顺便说说最后谁留下。','配乐由谁负责？阿西莫夫怎么了？','编剧让谁拿走了那瓶药？']) {
    assert.equal(allowsPublicResearch(question),false,question)
  }
  for (const question of ['这段配乐由谁负责？','这周有公开报道吗？','我想知道导演是谁？']) {
    assert.equal(allowsPublicResearch(question),true,question)
  }
  assert.equal(storyIntent('鸣人的身份是什么？')?.primary,'get_character_profile')
  const proposed=storyIntent('如果他们没有一同回去，关系会怎样？')
  assert.equal(proposed.primary,'get_relationship')
  assert.equal(proposed.counterfactual,true)
  const theory=storyIntent('我猜他们是搭档，关系如何？')
  assert.equal(theory.primary,'get_relationship')
  assert.equal(theory.readerTheory,true)
  for (const question of ['从阿澪的角度讲一讲','以她的口吻回答','他亲眼看见了什么？']) {
    assert.equal(storyIntent(question)?.primary,'get_character_state',question)
  }
})

test('native tool omission falls back only to a server-bound character lookup', async t => {
  const {post,callbacks}=await setupV21(t,{skipDomain:true,domainReceipts:{get_character_state:[]},cards:[card]})
  const result=await (await post({...input(),question:'从阿澪的角度，她知道什么？'})).json()
  assert.equal(result.gapCode,'character_knowledge')
  assert.deepEqual(callbacks.map(c=>[c.body.tool,c.body.perspective]),[['get_character_state',undefined]])
})

test('story critic preserves grounded original sentences and an open hook while dropping an unsupported detail',async t=>{
  const event={...interpretation,domain:'event',assertionType:'fact',text:'信封上没有邮票，背面的鱼鳞让阿澪想起父亲。'}
  const parts=[{type:'fact',text:'阿澪收到了没有邮票的信。',cardIds:[event.id]},
    {type:'fact',text:'海风吹响了窗外的风铃。',cardIds:[event.id]},
    {type:'hook',text:'翻过信封，为什么会让她想起父亲？',cardIds:[event.id]}]
  const {post}=await setupV21(t,{domainReceipts:{get_story_events:[event]},segments:parts,
    storyReview:()=>({approved:[0,2].map(index=>({index,proofs:[{cardId:event.id,quote:event.text}]})),missing:['寄信人']})})
  const result=await(await post({...input(),question:'把这个故事讲给我听，寄信人出现了吗？'})).json()
  assert.match(result.answer,/收到了没有邮票的信/)
  assert.match(result.answer,/翻过信封/)
  assert.match(result.answer,/寄信人.*还没交代/)
  assert.doesNotMatch(result.answer,/风铃/)
  assert.deepEqual(result.artifact.items.map(i=>i.label),['剧情细节','留下的悬念'])
})

test('an empty keyword match retries the same bounded setting domain once and keeps the checked portion',async t=>{
  const fact={...interpretation,domain:'world',assertionType:'fact',text:'两人搭船抵达殖民地，盯上一个通缉犯。'}
  const {post,callbacks}=await setupV21(t,{domainArguments:{get_world_knowledge:{query:'完整社会制度'}},
    domainReceipts:{get_world_knowledge:call=>call.query===''?[fact]:[]},
    segments:[{type:'fact',text:'他们乘船到了殖民地追捕通缉犯。',cardIds:[fact.id]}]})
  const result=await(await post({...input(),question:'这个世界的制度怎样运作？'})).json()
  assert.deepEqual(result.cardIds,[fact.id])
  assert.deepEqual(callbacks.map(c=>[c.body.tool,c.body.query]),[['get_world_knowledge','完整社会制度'],['get_world_knowledge','']])
})

test('a chronological practice cannot become a causal rule even if the reviewer accepts its ID',async t=>{
  const practice={...interpretation,domain:'world',predicate:'practice',assertionType:'fact',text:'船票少了一张；乘客回来后，船长补记，随后航灯离开码头。'}
  const {post}=await setupV21(t,{domainReceipts:{get_world_knowledge:[practice]},segments:[
    {type:'fact',text:'船迟迟不开，是因为船票少了一张。',cardIds:[practice.id]},
    {type:'fact',text:'乘客回来后船长补记，随后航灯离开码头。',cardIds:[practice.id]},
  ]})
  const result=await(await post({...input(),question:'这项制度怎样运作？'})).json()
  assert.equal(result.answer,'乘客回来后船长补记，随后航灯离开码头。')
})

test('a declined story draft can show one reviewed opening beat from this chapter, never a full passage or an unrelated person', async () => {
  const {reviewedChapterExcerpt,storyIntent,copiesSourcePassage}=await import('../src/story-intelligence.ts')
  const opener={...interpretation,domain:'event',assertionType:'fact',position:1,
    text:'一封信落进了红邮筒。信封背面藏着一片鱼鳞。'}
  const later={...opener,position:2,text:'船长晚些时候赶到。旁人只看见他回头。'}
  const question='把这章的开场讲给没读过的人。', intent=storyIntent(question)
  const fallback=reviewedChapterExcerpt(intent,question,'work','chapter',[later,opener],[],false)
  assert.equal(fallback.artifact.items[0].text,'一封信落进了红邮筒。')
  assert.doesNotMatch(fallback.answer,/鱼鳞|船长/)
  assert.equal(reviewedChapterExcerpt(intent,question,'work','other',[opener],[],false),undefined)
  assert.equal(reviewedChapterExcerpt(intent,'把薇安的故事讲给我听。','work','chapter',[opener],['薇安'],false),undefined)
  assert.equal(reviewedChapterExcerpt(intent,'阿澪是不是看见了结局？','work','chapter',[opener],[],false),undefined)
  const source='那个夏天的夜晚，孩子们在城门前等待邮车，直到最后一盏灯暗了下来，谁也没有说话。'
  assert.equal(copiesSourcePassage(source,[{...card,text:source}]),true)
})

test('story recovery replaces an inexact approved quote with the reviewed source passage and replays it', async t => {
  const viewed = {...interpretation, domain:'character', knowledgeScope:'character', assertionType:'fact',
    predicate:'knows', id:'work/92/assertion/7/as/arei', text:'阿澪只读到了寄件人的留言。'}
  const tasks = []
  const {post, callbacks, modelCalls, reopen} = await setupV21(t, {
    domainReceipts:{get_character_state:[viewed]},
    domainArguments:{get_character_state:{query:'阿澪',perspective:'arei'}},
    segments:[{type:'fact',text:'阿澪看过寄件人留下的话。',cardIds:[viewed.id]}],
    storyMissing:['草稿错误猜测收信日期也未知'],
    storyReview:report => {
      tasks.push(report)
      if (report.task === 'recover-story') return {facets:[{part:'阿澪此时知道什么',extracts:[{cardId:viewed.id,passage:0}]}]}
      return {approved:[{index:0,proofs:[{cardId:viewed.id,quote:'阿澪看过寄件人留下的话。'}]}]}
    },
  })
  const query = {...input(),question:'阿澪此时知道什么？',scene:'letter'}
  const response = await post(query)
  assert.equal(response.status,200)
  const result = await response.json()
  assert.deepEqual(tasks.map(task => task.task),['check-story','recover-story'])
  const recovery = tasks[1]
  assert.equal(recovery.question,query.question)
  assert.equal(recovery.chapter,query.chapter)
  assert.equal(recovery.scene,query.scene)
  assert.equal(recovery.segments,undefined)
  assert.equal(recovery.missing,undefined)
  assert.deepEqual(recovery.primaryCardIds,[viewed.id])
  const assertion = recovery.assertions.find(c => c.id === viewed.id)
  assert.deepEqual(assertion.passages,[viewed.text])
  assert.equal(assertion.knowledgeScope,'character')
  assert.equal(assertion.perspective,'arei')
  const selectorCalls = modelCalls.filter(call => call.messages.some(message =>
    message.role === 'user' && JSON.stringify(message.content).includes('recover-story')))
  assert.equal(selectorCalls.length,1)
  assert.equal(selectorCalls[0].messages.filter(message => message.role === 'user').length,1)
  assert.doesNotMatch(JSON.stringify(selectorCalls[0].messages),/阿澪看过寄件人留下的话|草稿错误猜测收信日期也未知/)
  assert.deepEqual(result.cardIds,[viewed.id])
  assert.match(result.answer,/阿澪只读到了寄件人的留言/)
  assert.doesNotMatch(result.answer,/留下的话|不能确定/)
  const callCount = modelCalls.length
  await reopen()
  assert.deepEqual(await (await post(query)).json(),result)
  assert.equal(modelCalls.length,callCount)
  assert.equal(callbacks.length,1)
})

test('story recovery keeps a reviewed sequence without promoting it into a cause', async t => {
  const practice = {...interpretation, domain:'world', assertionType:'fact', predicate:'practice',
    text:'乘客回来后船长补记，随后航灯移开。'}
  const tasks = []
  const {post} = await setupV21(t, {
    domainReceipts:{get_world_knowledge:[practice]},
    segments:[{type:'fact',text:'船迟迟不开，是因为船长没有补记。',cardIds:[practice.id]}],
    storyReview:report => {
      tasks.push(report.task)
      if (report.task === 'recover-story') return {facets:[{part:'这项制度如何运作',extracts:[{cardId:practice.id,passage:0}]}]}
      return {approved:[{index:0,proofs:[{cardId:practice.id,quote:practice.text}]}]}
    },
  })
  const result = await (await post({...input(),question:'这项制度如何运作？'})).json()
  assert.deepEqual(tasks,['check-story','recover-story'])
  assert.deepEqual(result.cardIds,[practice.id])
  assert.match(result.answer,/乘客回来后船长补记，随后航灯移开/)
  assert.doesNotMatch(result.answer,/是因为|迟迟不开/)
})

test('story recovery with no valid excerpt keeps character knowledge scoped to the reader turn', async t => {
  const viewed = {...interpretation, domain:'character', knowledgeScope:'character', assertionType:'fact',
    predicate:'knows', id:'work/92/assertion/7/as/arei', text:'阿澪只读到了寄件人的留言。'}
  for (const extracts of [[], [
    {cardId:'work/92/assertion/7/as/captain',passage:0},
    {cardId:viewed.id,passage:100},
    {cardId:viewed.id,passage:-1},
  ]]) {
    const tasks = []
    const {post,callbacks} = await setupV21(t, {
      domainReceipts:{get_character_state:[viewed]},
      domainArguments:{get_character_state:{query:'阿澪',perspective:'arei'}}, segments:[],
      storyReview:report => {
        tasks.push(report.task)
        return report.task === 'recover-story' ? {facets:[{part:'凶手的身份',extracts}]} : {approved:[]}
      },
    })
    const result = await (await post({...input(),question:'阿澪此时知道凶手的身份吗？'})).json()
    assert.deepEqual(result.cardIds,[])
    assert.equal(result.gapCode,'character_knowledge')
    assert.doesNotMatch(result.answer,/留言/)
    assert.equal(tasks.filter(task => task === 'recover-story').length,1)
    assert.deepEqual(callbacks.map(call => call.body.tool),['get_character_state'])
  }
})

test('story recovery names the remaining question separately and ignores unrelated facets', async t => {
  const trip = {...interpretation, domain:'world', assertionType:'fact', predicate:'bounty', text:'两名搭档乘飞船去提华纳追捕通缉犯。'}
  const unrelated = {...trip, id:'work/92/assertion/8', text:'另一艘船已经抵达火星。'}
  const {post} = await setupV21(t, {
    domainReceipts:{get_world_knowledge:[trip,unrelated]},
    segments:[],
    storyReview:() => ({facets:[
      {part:'提华纳这次追捕',extracts:[{cardId:trip.id,passage:0}]},
      {part:'完整的社会制度',extracts:[]},
      {part:'火星上的船',extracts:[{cardId:unrelated.id,passage:0}]},
    ]}),
  })
  const result = await (await post({...input(),question:'提华纳这次追捕是怎样的？能看出完整的社会制度吗？'})).json()
  assert.deepEqual(result.cardIds,[trip.id])
  assert.match(result.answer,/两名搭档乘飞船去提华纳追捕通缉犯/)
  assert.match(result.answer,/完整的社会制度.*还没交代/)
  assert.doesNotMatch(result.answer,/火星|至于「提华纳这次追捕/)
})

test('legacy story passages survive a malformed audit or an unsupported first draft', async t => {
  const lunch = '两名队友把自己的便当分给他。'
  const scene = { ...card, text: '老师宣布他们没有合作。' + lunch }
  const body = { ...input(), question:'这三人的队友关系如何变了？他们是亲人吗？' }
  for (const supported of [true, false]) {
    const {post, reopen, modelCalls, callbacks} = await setupV21(t, {
      domainReceipts:{get_relationship:[]}, supported, cards:[scene],
      auditReport:() => ({ sufficient:true,extracts:[{cardId:card.id,quote:lunch},{cardId:card.id,quote:'不存在的一句'}] }),
      extractReport:({options}) => options ? { sufficient:false,
        selected:[{index:options.find(o=>o.text === lunch).index,part:'队友关系'}], missing:['他们是亲人吗'] } : {sufficient:false},
    })
    const result = await (await post(body)).json()
    assert.deepEqual(result.cardIds,[scene.id])
    assert.match(result.answer,/两名队友把自己的便当分给他/)
    assert.match(result.answer,/他们是亲人吗.*还没交代/)
    assert.doesNotMatch(result.answer,/不存在的一句/)
    assert.deepEqual(callbacks.map(call=>call.body.tool),['get_relationship',tool])
    const calls = modelCalls.length
    await reopen()
    assert.deepEqual(await (await post(body)).json(),result)
    assert.equal(modelCalls.length,calls)
  }
})

test('legacy story passage review cannot invent an excerpt or silently drop a required facet', async t => {
  for (const selected of [[],[{index:30,part:'身份'}],[{index:0,part:'身份'}]]) {
    const {post,callbacks} = await setupV21(t,{domainReceipts:{get_character_profile:[]}, supported:false,
      extractReport:() => ({sufficient:true,selected})})
    const result = await (await post({...input(),question:'分别说明鸣人的身份是什么？他的经历如何？'})).json()
    assert.deepEqual(result.cardIds,[])
    assert.equal(result.answer.includes(card.text),false)
    assert.deepEqual(callbacks.map(call=>call.body.tool),['get_character_profile',tool])
  }
})

test('compound questions keep separate actions and quoted subquestions from collection', async () => {
  const {storyQuestions, collectionTools} = await import('../src/story-reasoning.ts')
  const {storyIntent} = await import('../src/story-intelligence.ts')
  const first = '药瓶是如何取得、后来如何使用？'
  assert.deepEqual(storyQuestions(first, storyIntent(first)).map(f => f.part), ['药瓶是如何取得','后来如何使用'])
  const other = '他做出什么选择以及这些行动的后果是什么？'
  const facets = storyQuestions(other, storyIntent(other), ['做出什么选择','后果是什么','另一本书'])
  assert.deepEqual(facets.map(f => f.part).slice(1), ['做出什么选择','后果是什么'])
  const pov = '她当时知道什么？这段有什么伏笔？'
  assert.deepEqual(collectionTools(pov,storyIntent(pov)), ['get_character_state'])
})

test('omitted sourced ending triggers revision and independent source recovery, including after reopen', async t => {
  const fact = {...interpretation, domain:'narrative', assertionType:'fact', text:'开头灯芯晃动。结尾火苗重新燃起。'}
  const part = '开头和结尾如何呼应'
  const refs = ['灯芯晃动','火苗重新燃起'].map(quote=>({cardId:fact.id,quote}))
  const calls = []
  const {post,reopen,modelCalls} = await setupV21(t,{
    storyPlan:{facets:[{part,beats:refs.map(ref=>({kind:'fact',sources:[ref]}))}]},
    domainReceipts:{get_narrative_links:[fact]},
    segments:[{type:'fact',text:'最初摇晃的是那截灯芯。',cardIds:[fact.id]}],
    storyReview:row=>{
      calls.push(row.task)
      return row.task==='recover-story' ? {facets:[{part,extracts:[{cardId:fact.id,passage:1}]}]} :
        {approved:[{index:0,proofs:[refs[0]]}],coverage:[{beatId:'q1:1',indexes:[0]},{beatId:'q1:2',indexes:[]}]}
    },
  })
  const body={...input(),question:part+'？'}
  const result=await (await post(body)).json()
  assert.match(result.answer,/灯芯/)
  assert.match(result.answer,/火苗重新燃起/)
  assert.deepEqual(calls,['check-story','check-story','recover-story'])
  const n=modelCalls.length
  await reopen()
  assert.deepEqual(await (await post(body)).json(),result)
  assert.equal(modelCalls.length,n)
})

test('malformed coverage never promotes a partially approved draft', async t => {
  const fact={...interpretation,domain:'narrative',assertionType:'fact',text:'书页展开。信封落地。'}
  const part='开头和结尾如何呼应'
  const {post}=await setupV21(t,{
    storyPlan:{facets:[{part,beats:[{kind:'fact',sources:[{cardId:fact.id,quote:'信封落地'}]}]}]},
    domainReceipts:{get_narrative_links:[fact]},
    segments:[{type:'fact',text:'翻开了书。',cardIds:[fact.id]}],
    storyReview:row=>row.task==='recover-story' ? {facets:[]} :
      {approved:[{index:0,proofs:[{cardId:fact.id,quote:'书页展开'}]}],coverage:[]},
  })
  const result=await (await post({...input(),question:part+'？'})).json()
  assert.deepEqual(result.cardIds,[])
  assert.doesNotMatch(result.answer,/翻开了书/)
})

test('an overlong source selection preserves the first four valid answers in the original turn scope', async () => {
  const {reviewedStoryFacets} = await import('../src/story-intelligence.ts')
  const fact={...interpretation, assertionType:'fact'}
  const question='谁到了？'
  const sentences=['甲到了。','乙到了。','丙到了。','丁到了。','戊到了。','己到了。']
  const extracts=[77,0,1,2,3,4,5].map(passage=>({passage,cardId:fact.id}))
  const result=reviewedStoryFacets({facets:[{part:'谁到了',extracts}]},new Map([[fact.id,fact]]),new Map([[fact.id,sentences]]),question)
  assert.deepEqual(result.kept.map(segment=>segment.text),sentences.slice(0,4))
})

test('earlier time-bound knowledge cannot be presented as the current state of a later decision',async()=>{
  const {appliesToDecision}=await import('../src/story-reasoning.ts')
  const earlier={...interpretation,predicate:'knowledge',evidenceIds:['work/1/previous/evidence/rule']}
  assert.equal(appliesToDecision(earlier,'later','他们为何作此选择？'),false)
  assert.equal(appliesToDecision(earlier,'previous','这一幕她知道什么？'),true)
  assert.equal(appliesToDecision(earlier,'later','此前她知道什么，如何影响选择？'),true)
  assert.equal(appliesToDecision({...earlier,predicate:'motivation'},'later','他们为何作此选择？'),true)
})

test('restored main story with an unverified draft preserves its original terminal gap and opens no new recovery phase',async t=>{
  const {storyIntent}=await import('../src/story-intelligence.ts')
  const body={...input(),question:'两人关系发生了什么变化？'}
  const reached=[]
  const {post,reopen,modelCalls,seedLegacyStory}=await setup(t,{
    skipDomain:true,domainReceipts:{get_relationship:[interpretation]},
    segments:[{type:'interpretation',text:'她们互相鼓励。',cardIds:[interpretation.id]}],
    storyReview:row=>{
      reached.push(row.task)
      return row.task==='recover-story' ? {facets:[{part:'两人关系',extracts:[{cardId:interpretation.id,passage:0}]}]} : {approved:[]}
    },
  })
  await seedLegacyStory(body,storyIntent(body.question))
  const result=await(await post(body)).json()
  assert.deepEqual(result.cardIds,[])
  assert.deepEqual(reached,['check-story'])
  const n=modelCalls.length
  await reopen()
  assert.deepEqual(await(await post(body)).json(),result)
  assert.equal(modelCalls.length,n)
})

const relationshipEvent = {...interpretation, id:'work/92/assertion/8',
  assertionType:'fact', text:'阿澪履行约定，船长随后回到码头。'}

function finalApproval(data) {
  return {approved:true, checks:{identity:true,order:true,coverage:true,support:true},
    proofs:data.segments.map(({index,sources}) => ({index,sources})), issues:[]}
}

test('a stored protocol 22 reader turn revises a swapped actor, reviews the visible paragraphs and replays the approved text', async t => {
  const initial = '船长履行约定，随后阿澪才回到码头。'
  const fixed = '阿澪守了约，之后船长才回到码头。'
  const reading = '一种有依据的读法是，两人的行动让这次重逢有了信任的意味。'
  const audits = []
  let drafts = 0
  const body = {...input(), question:'阿澪和船长的关系怎样变化？'}
  const {post, reopen, callbacks, modelCalls} = await setup(t, {
    storedStoryProtocol:22, domainReceipts:{get_relationship:[relationshipEvent,interpretation]},
    finalStep:(data,system) => {
      if (system.includes('整篇终审')) {
        audits.push(data)
        if (data.answer.includes(initial)) return {approved:false,checks:{identity:false,order:false,coverage:true,support:false},
          proofs:[],issues:['履约的是阿澪，后来回来的才是船长。']}
        return finalApproval(data)
      }
      const event = data.sources.find(row => row.id === relationshipEvent.id)
      const interpretationRow = data.sources.find(row => row.id === interpretation.id)
      return {segments:[
        {type:'fact',text:++drafts === 1 ? initial : fixed,sources:[event.index]},
        {type:'interpretation',text:reading,sources:[interpretationRow.index]},
      ]}
    },
  })
  const {deepseekProvider} = await import('@earendil-works/pi-ai/providers/deepseek')
  const generation = deepseekProvider().getModels().find(m => m.id === 'deepseek-flash')
  const review = deepseekProvider().getModels().find(m => m.id === 'deepseek-v4-pro')
  await reopen({generation, review})
  const http = await post(body)
  assert.equal(http.status,200)
  const result = await http.json()
  assert.equal(result.finalReviewed,true)
  assert.equal(audits.length,2)
  assert.deepEqual(audits.map(report => report.question),[body.question,body.question])
  assert.match(audits[0].answer,/船长履行约定/)
  assert.equal(result.answer,audits[1].answer)
  assert.equal(result.answer,result.artifact.items.map(item => item.text).join('\n\n'))
  assert.match(result.answer,/阿澪守了约/)
  assert.match(result.answer,/一种有依据的读法是，/)
  assert.deepEqual(result.cardIds,[relationshipEvent.id,interpretation.id])
  for (const [index,item] of result.artifact.items.entries()) {
    const verified = audits[1].segments[index].sources.map(i => audits[1].sources[i].id)
    assert.deepEqual(verified,item.cardIds)
  }
  const finalModels = modelCalls.filter(c => c.messages.some(m => m.role === 'system' &&
    /整篇作品答复|整篇终审/.test(m.sections?.instructions)))
  assert.deepEqual(finalModels.map(c => c.modelId),[generation.id,review.id,generation.id,review.id])
  assert.ok(finalModels.every(c => c.tools.length === 0))
  const calls = modelCalls.length
  await reopen()
  assert.deepEqual(await (await post(body)).json(),result)
  assert.equal(modelCalls.length,calls)
  assert.deepEqual(callbacks.map(call=>call.body.tool),['get_relationship','get_context'])
})

test('the whole reviewed source-excerpt fallback must pass its own audit before reaching the reader', async t => {
  for (const acceptExcerpt of [false,true]) {
    const question = '阿澪和船长的关系怎样变化？'
    const reviewed = []
    let selections = 0
    const {post, reopen, modelCalls} = await setup(t,{
      storedStoryProtocol:22, domainReceipts:{get_relationship:[relationshipEvent]},
      finalStep:(data,system) => {
        if (system.includes('整篇终审')) {
          reviewed.push(data.answer)
          return acceptExcerpt && data.answer === relationshipEvent.text ? finalApproval(data) :
            {approved:false,checks:{identity:false,order:false,coverage:false,support:false},proofs:[],issues:['请按资料核对人物与先后。']}
        }
        const source = data.sources.find(row => row.id === relationshipEvent.id)
        if (Array.isArray(source.passages)) {
          selections++
          return {rows:[[source.index,0]]}
        }
        return {segments:[{type:'fact',text:'船长先回到码头，随后阿澪才履约。',sources:[source.index]}]}
      },
    })
    const body = {...input(),question}
    const result = await (await post(body)).json()
    assert.equal(selections,1)
    assert.ok(reviewed.includes('船长先回到码头，随后阿澪才履约。'))
    assert.ok(reviewed.includes(relationshipEvent.text))
    if (acceptExcerpt) {
      assert.equal(reviewed.at(-1),relationshipEvent.text)
      assert.equal(result.finalReviewed,true)
      assert.equal(result.answer,relationshipEvent.text)
      assert.deepEqual(result.cardIds,[relationshipEvent.id])
      assert.equal(result.artifact.items[0].text,result.answer)
    } else {
      assert.deepEqual(result.cardIds,[])
      assert.equal(result.finalReviewed,undefined)
      assert.equal(result.gapCode,'story_scope')
      assert.doesNotMatch(result.answer,/码头/)
    }
    const count = modelCalls.length
    await reopen()
    assert.deepEqual(await (await post(body)).json(),result)
    assert.equal(modelCalls.length,count)
  }
})


test('a fresh passage-only character card cites the current chapter after whole-answer review', async t => {
  const passage = {...card,id:'work/92/chapter/evidence/promise',kind:'evidence'}
  const outside = {...passage,id:'work/92/later/evidence/outcome',text:'后来千里之外的结局。'}
  const reviewed = []
  const causes = []
  const {post, callbacks, modelCalls, reopen} = await setup(t,{
    cards:[passage,outside],domainReceipts:{get_character_decision:[]},
    finalStep:(data,system) => {
      if (data.paragraphs) {
        const [p] = data.paragraphs
        assert.equal(p.sources[0].text,passage.text)
        causes.push(p.text)
        return {rows:[{i:p.i,ok:true,proofs:[{claim:p.text,relation:'cause',source:0,quote:passage.text}]}]}
      }
      assert.deepEqual(data.sources.map(source => source.id),[passage.id])
      if (system.includes('整篇终审')) {
        reviewed.push(data.answer)
        return finalApproval(data)
      }
      return {segments:[{type:'fact',text:'她回学校是为了践约。',sources:[0]}]}
    },
  })
  const body = {...input(),question:'给她制作角色卡，解释她回学校的动机。'}
  const result = await (await post(body)).json()
  assert.equal(result.finalReviewed,true)
  assert.equal(result.artifact.kind,'character')
  assert.deepEqual(result.cardIds,[passage.id])
  assert.equal(result.answer,'她回学校是为了践约。')
  assert.deepEqual(reviewed,[result.answer])
  assert.deepEqual(causes,[result.answer])
  const before = modelCalls.length
  await reopen()
  assert.deepEqual(await (await post(body)).json(),result)
  assert.equal(modelCalls.length,before)
  assert.deepEqual(callbacks.map(call => call.body.tool),['get_character_decision','get_context'])
})

for (const runtime of ['D', 'foundation-v1']) test(runtime + ' resumes after interruption, shares its journal across concurrent attachments and replays after reopening Pi', {timeout:10000}, async t => {
  const previous = process.env.FOLIO_STORY_RUNTIME_VARIANT
  process.env.FOLIO_STORY_RUNTIME_VARIANT = runtime
  t.after(() => {
    if (previous === undefined) delete process.env.FOLIO_STORY_RUNTIME_VARIANT
    else process.env.FOLIO_STORY_RUNTIME_VARIANT = previous
  })
  const fact = {...card,id:'work/12/assertion/airlocks',kind:'assertion',title:'携带证件',text:'城里的居民通过气闸时须出示证件。',
    domain:'world',predicate:'world.rule',assertionType:'fact',evidenceIds:['work/12/chapter/evidence/airlocks']}
  const draft = {segments:[{type:'fact',text:'居民过气闸时要亮出证件。',cardIds:[fact.id]}]}
  const reviewInputs = []
  let planningStarted
  const planningCheckpoint = new Promise(resolve => { planningStarted = resolve })
  let holdPlanning = true
  const {post,reopen,callbacks,modelCalls,storyCheckpoint} = await setup(t,{
    domainReceipts:{get_world_knowledge:[fact]},
    runtimeStep(data) {
      if (data.roles) {
        if (holdPlanning) { planningStarted(); return }
        return {beats:[]}
      }
      if (data.criteria) {
        reviewInputs.push(data)
        return {checks:Object.fromEntries(data.criteria.map(key => [key,true])),issues:[]}
      }
      return draft
    },
  })
  const body = {...input(),question:'介绍这个世界观里的通行制度。'}
  const taskId = body.turnId + (runtime === 'D' ? '/story-runtime-v2' : '/foundation-v1')
  const disconnect = new AbortController()
  const interrupted = assert.rejects(post(body,{signal:disconnect.signal}),{name:'AbortError'})
  await planningCheckpoint
  const partial = await storyCheckpoint(taskId)
  assert.deepEqual(partial.journal.map(({stage}) => stage), ['retrieval','evidence','understanding','reasoning'])
  disconnect.abort()
  await interrupted
  holdPlanning = false
  process.env.FOLIO_STORY_RUNTIME_VARIANT = 'A'
  await reopen()
  const responses = await Promise.all([post(body),post(body)])
  assert.deepEqual(responses.map(response => response.status),[200,200])
  const [result,concurrent] = await Promise.all(responses.map(response => response.json()))
  assert.deepEqual(concurrent,result)
  assert.equal(result.answerStatus,'full')
  assert.equal(result.finalReviewed,true)
  assert.deepEqual(result.cardIds,[fact.id])
  assert.deepEqual(callbacks.map(call => call.body.tool),['get_world_knowledge'])
  assert.equal(reviewInputs.length,3)
  assert.deepEqual(reviewInputs[0].snapshot,reviewInputs[1].snapshot)
  assert.deepEqual(reviewInputs[1].snapshot,reviewInputs[2].snapshot)
  const calls = modelCalls.length
  await reopen()
  const saved = await storyCheckpoint(taskId)
  assert.deepEqual(saved.journal.map(({stage,kind}) => [stage,kind]),
    ['retrieval','evidence','understanding','reasoning','planning','composition','review'].map(stage => [stage,'output']))
  const reattachment = runtime === 'foundation-v1' ? {...body, edition:'refreshed label', castNames:['changed roster']} : body
  assert.deepEqual(await (await post(reattachment)).json(),result)
  assert.equal(saved.version, runtime === 'foundation-v1' ? 2 : 1)
  assert.equal(saved.journal.find(entry => entry.stage === 'understanding').value.schema_version, runtime === 'foundation-v1' ? 2 : 1)
  assert.equal(modelCalls.length,calls)
})

test('variant D expands only uncovered facets and rejects supplemental receipts from another version', {timeout:10000}, async t => {
  const previous = process.env.FOLIO_STORY_RUNTIME_VARIANT
  process.env.FOLIO_STORY_RUNTIME_VARIANT = 'D'
  t.after(() => {
    if (previous === undefined) delete process.env.FOLIO_STORY_RUNTIME_VARIANT
    else process.env.FOLIO_STORY_RUNTIME_VARIANT = previous
  })
  const fact = {...card,id:'work/12/assertion/airlocks',kind:'assertion',title:'携带证件',text:'城里的居民通过气闸时须出示证件。',
    domain:'world',predicate:'world.rule',assertionType:'fact',evidenceIds:['work/12/chapter/evidence/airlocks']}
  const office = {...fact,id:'work/12/assertion/office',title:'办理证件',text:'气闸旁的办事处发放通行证。',evidenceIds:['work/12/chapter/evidence/office']}
  const otherVersion = {...office,id:'work/13/assertion/office',evidenceIds:['work/13/chapter/evidence/office']}
  const {post,callbacks,storyCheckpoint} = await setup(t,{
    transientLookupQuery:'证件在哪里办',
    collection:{query:'通行制度'}, domainArguments:{get_world_knowledge:{query:'通行制度'}},
    domainReceipts:{get_world_knowledge:({query}) => query === '通行制度' ? [fact] : [otherVersion,office]},
    runtimeStep(data) {
      if (data.roles) return {beats:[]}
      if (data.criteria) return {checks:Object.fromEntries(data.criteria.map(key => [key,true])),issues:[]}
      return {segments:[{type:'fact',text:'居民出示通行证后可以经过气闸，证件可在旁边的办事处领取。',cardIds:[fact.id,office.id]}]}
    },
  })
  const body = {...input(),question:'介绍这个世界观里的通行制度？证件在哪里办？'}
  const response = await post(body)
  assert.equal(response.status,200)
  assert.deepEqual((await response.json()).cardIds,[fact.id,office.id])
  assert.deepEqual(callbacks.map(({body}) => [body.tool,body.query]),
    [['get_world_knowledge','通行制度'],['get_world_knowledge','证件在哪里办'],['get_world_knowledge','证件在哪里办']])
  const saved = await storyCheckpoint(body.turnId + '/story-runtime-v2')
  const evidence = saved.journal.find(entry => entry.stage === 'evidence').value
  assert.equal(evidence.reliable,true)
  assert.deepEqual(evidence.context.candidates.map(({card}) => card.id),[fact.id,office.id])
})

test('foundation HTTP delivery keeps a rejected narrative out of the reader reply after reopening', async t => {
  const previous = process.env.FOLIO_STORY_RUNTIME_VARIANT
  process.env.FOLIO_STORY_RUNTIME_VARIANT = 'foundation-v1'
  t.after(() => {
    if (previous === undefined) delete process.env.FOLIO_STORY_RUNTIME_VARIANT
    else process.env.FOLIO_STORY_RUNTIME_VARIANT = previous
  })
  const fact = {...card, id:'work/12/assertion/airlocks', kind:'assertion', text:'居民通过气闸时需要证件。',
    domain:'world', predicate:'world.rule', assertionType:'fact', evidenceIds:['work/12/chapter/evidence/airlocks']}
  const {post, reopen, storyCheckpoint, modelCalls} = await setup(t, {
    domainReceipts:{get_world_knowledge:[fact]},
    runtimeStep(data) {
      if (data.roles) return {beats:[]}
      if (data.criteria) {
        const checks = Object.fromEntries(data.criteria.map(key => [key, key !== 'expression']))
        return {checks, issues:'expression' in checks ? [{paragraph:0, criterion:'expression', reason:'本段重复原句。'}] : []}
      }
      return {segments:[{type:'fact', text:'过气闸要出示证件。', cardIds:[fact.id]}]}
    },
  })
  const body = {...input(), question:'介绍这个世界观里的通行制度。'}
  const response = await post(body)
  assert.equal(response.status, 200)
  const result = await response.json()
  assert.equal(result.answerStatus, 'gap')
  assert.equal(result.gapCode, 'writing_failed')
  assert.deepEqual(result.cardIds, [])
  assert.equal(result.artifact, undefined)
  const checkpoint = await storyCheckpoint(body.turnId + '/foundation-v1')
  const review = checkpoint.journal.at(-1).value
  assert(review.failureReasons.includes('本段重复原句。'))
  assert(review.rounds.some(round => round.fact.pass && !round.story.pass))
  const count = modelCalls.length
  await reopen()
  assert.deepEqual(await (await post(body)).json(), result)
  assert.equal(modelCalls.length, count)
})
