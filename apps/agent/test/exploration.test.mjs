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

async function setup(t, { supported = true, answer = card.text, cardIds = [card.id], holdAnswer = false, cards = [card] } = {}) {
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
      callbacks.push({ body: JSON.parse(body), authorization: req.headers.authorization })
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ cards }))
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
      if (hasEvidence && holdAnswer) {
        const abort = () => stream.end({ ...msg, stopReason: 'aborted', content: [] })
        if (options.signal.aborted) abort()
        else options.signal.addEventListener('abort', abort, { once: true })
        notifyCheckpoint()
      } else {
        stream.end(hasEvidence
          ? { ...msg, stopReason: 'stop', content: [{ type: 'text', text: JSON.stringify({ supported, answer, cardIds }) }] }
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
  assert.equal(modelCalls.length, 2)
  assert.deepEqual(modelCalls[0].tools, ['resolve_entity', 'get_context', 'get_relations', 'get_timeline', 'search_evidence'])
  assert.equal(JSON.stringify(modelCalls).includes(body.toolToken), false)
  assert.deepEqual(callbacks, [{
    authorization: 'Bearer ' + body.toolToken,
    body: { turnId: body.turnId, tool, query: '回到学校' },
  }])
  await reopen()
  assert.deepEqual(await (await post({ ...body, workTitle: "作品", edition: "电视动画" })).json(), expected)
  assert.equal(modelCalls.length, 2)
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
  assert.deepEqual(modelCalls.map(({ hasEvidence }) => hasEvidence), [false, true, true])
})

test('unsupported citations and empty evidence safely produce an insufficiency response', { timeout: 10000 }, async (t) => {
  for (const fixture of [{ cardIds: ['invented'] }, { cards: [] }, { supported: false, cardIds: [card.id] }]) {
    const { post } = await setup(t, fixture)
    assert.deepEqual(await (await post(input())).json(), {
      answer: '现有公开资料不足以回答这个问题。',
      cardIds: [],
      events: [{ tool, count: 1 }],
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
  const { post } = await setup(t, { answer })
  const response = await post({ ...input(), question: '🌟'.repeat(1500) })
  assert.equal(response.status, 200)
  assert.equal((await response.json()).answer, answer)
  assert.equal((await post({ ...input(), question: '🌟'.repeat(1501) })).status, 400)
})
