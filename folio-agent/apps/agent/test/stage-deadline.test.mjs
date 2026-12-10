import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { parseAgentConfig, productionTimeout, researchTimeout, sceneTimeout } from '../src/agent-config.ts'
import { createAgentHandler } from '../src/agent-http.ts'
import { createAdmission } from '../src/admission.ts'
import { ExecutionCounters } from '../src/executions.ts'
import { closeUsage, openUsage, pendingUsage } from '../src/model-api.ts'
import { storySceneHandler } from '../src/story-scene-service.ts'
import { runProductionModel } from '../src/production-model.ts'
import { outlineFingerprint, prepareEpisodeConfiguration } from '../src/episode-configuration-task.ts'
import { research } from '../src/research.ts'
import { readEpisodeDocuments } from '../src/episode-plan.ts'
import { fetchSourceText } from '../src/source-fetch.ts'
import { stageDeadline, StageDeadlineError } from '../src/stage-deadline.ts'
import { input as sceneInput } from './fixtures/original-scene.mjs'

const provider = 'https://provider.example/v1'
const token = 't'.repeat(32)
const rawRule = { kind: 'json_episode_list', episode: 'episode', title: 'title', body: 'body' }
const bundle = {
  official: 'https://official.example/episode.json', guide: 'https://guide.example/episode.json',
  guideTitle: 'Guide', officialTitle: 'Official', number: 1,
  sourceRules: { guide: 'paired', officialRule: rawRule, guideRule: rawRule },
}
const sourceDocuments = [
  { id: 'official-1', sentences: ['The harbor master signals all boats to turn around.'] },
  { id: 'guide-1', sentences: ['From the other side, Mara sees the lamp and sails away.'] },
]
const rawSource = (url) => {
  const guide = String(url).startsWith('https://guide.')
  return JSON.stringify([{ episode: '01', title: guide ? 'Guide' : 'Official', body: guide
    ? 'Mara walks along the harbor at dusk. The boats are waiting for her signal. Ivo opens the tower shutter. The crew finds shelter from the strong wind.'
    : 'The weather grows colder as night approaches. A damaged sailing vessel moves across the narrow channel toward the lighthouse. A wave breaks over the seawall. People gather near the market.' }])
}

const sse = value => 'data: ' + JSON.stringify(value) + '\n\n'
function answer(model, value, tool) {
  const delta = tool ? { role: 'assistant', tool_calls: [{ index: 0, id: 'tool-fixture', type: 'function', function: { name: tool, arguments: '{}' } }] }
    : { role: 'assistant', content: JSON.stringify(value) }
  return new Response(sse({ id: randomUUID(), model, choices: [{ index: 0, delta, finish_reason: tool ? 'tool_calls' : 'stop' }],
    usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 } }) + 'data: [DONE]\n\n',
    { headers: { 'Content-Type': 'text/event-stream' } })
}

function stalled(signal, body = false) {
  assert.ok(signal instanceof AbortSignal)
  const aborted = Promise.withResolvers()
  const canceled = Promise.withResolvers()
  const report = () => aborted.resolve(signal.reason)
  if (signal.aborted) report()
  else signal.addEventListener('abort', report, { once: true })
  let result
  if (body) {
    result = new Response(new ReadableStream({ cancel: () => canceled.resolve() }), { headers: { 'Content-Type': 'text/event-stream' } })
  } else {
    result = aborted.promise.then(reason => { throw reason })
  }
  return { aborted: aborted.promise, canceled: canceled.promise, result }
}

async function fixture(t, { ms = 380, scene, work } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'folio-deadline-'))
  openUsage(dir)
  t.after(async () => { closeUsage(); await rm(dir, { recursive: true, force: true }) })
  for (const [key, value] of Object.entries({ CONTENT_AI_MODE: 'direct', CONTENT_AI_PROVIDER: 'openai-compatible',
    CONTENT_AI_BASE_URL: provider, CONTENT_AI_API_KEY: 'fixture-key', CONTENT_AI_MODEL: 'fixture-generate',
    CONTENT_AI_REVIEW_MODEL: 'fixture-review', CONTENT_AI_PROTOCOL: 'chat-completions', EPISODE_CALL_BUDGET: '' })) {
    const previous = process.env[key]
    t.after(() => previous === undefined ? delete process.env[key] : process.env[key] = previous)
    process.env[key] = value
  }
  const config = parseAgentConfig({
    FOLIO_EXPLORATION_TOKEN: token, FOLIO_AGENT_SCENE_TIMEOUT_MS: String(ms),
    FOLIO_AGENT_PRODUCTION_TIMEOUT_MS: String(ms), FOLIO_AGENT_RESEARCH_TIMEOUT_MS: String(ms),
  })
  const admission = createAdmission(1, 1)
  const counters = new ExecutionCounters()
  const handler = createAgentHandler(config, {
    admission, counters, scene: storySceneHandler(dir, scene, admission, ms),
    status: async () => ({ executions: counters.snapshot() }),
    pendingUsage, acknowledgeUsage() {}, count() {},
    growth: async () => ({}), media: async () => ({}), workbench() {},
    configuration: (id, input, deadline) => prepareEpisodeConfiguration(dir, id, input, deadline),
    planning: (id, round, attempt, input, deadline) => runProductionModel(dir, id, round, attempt, 'planning', input, deadline),
    research: (id, phase, input, deadline) => research(dir, id, phase, input, deadline),
    ...work,
  })
  const server = createServer(handler)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections() }))
  const native = globalThis.fetch
  const post = (path, payload) => native('http://127.0.0.1:' + server.address().port + path, {
    method: 'POST', body: JSON.stringify(payload), headers: { Authorization: 'Bearer ' + token },
  })
  const recovered = async () => {
    await admission.waitForIdle()
    assert.deepEqual(counters.snapshot(), { research: 0, planning: 0, configuration: 0 })
    assert.equal((await post('/internal/growth', {})).status, 200)
    assert.ok((await readdir(dir)).every(name => !/^(scene-|editor-|research-).*(-wal|-shm)$/.test(name)))
  }
  return { dir, post, recovered, admission }
}

async function verifyDeadline(response) {
  const result = await response
  assert.equal(result.status, 504)
  assert.equal(result.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await result.json(), { error: 'deadline_exceeded' })
}

function waitForStart(started, response) {
  return Promise.race([started, response.then(result => {
    throw new Error('Stage returned HTTP ' + result.status + ' before the fixture started')
  })])
}

test('stage duration defaults and overrides produce one Chord context and typed expiry', () => {
  assert.deepEqual([sceneTimeout({}), productionTimeout({}), researchTimeout({})], [420000, 150000, 420000])
  const config = parseAgentConfig({ FOLIO_AGENT_SCENE_TIMEOUT_MS: '10', FOLIO_AGENT_PRODUCTION_TIMEOUT_MS: '20',
    FOLIO_AGENT_RESEARCH_TIMEOUT_MS: '30' })
  assert.deepEqual([config.sceneTimeoutMs, config.productionTimeoutMs, config.researchTimeoutMs], [10, 20, 30])
  const controller = new AbortController()
  const deadline = stageDeadline(controller.signal)
  assert.equal(deadline.context.abortSignal, deadline.signal)
  deadline.check()
  controller.abort()
  assert.throws(deadline.check, StageDeadlineError)
})

test('scene deadline aborts the actual provider read, blocks new phases, and shares expiry with a join', { timeout: 8000 }, async t => {
  const { post, recovered } = await fixture(t)
  const begun = Promise.withResolvers()
  const seen = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.ok(String(url).startsWith(provider))
    const stall = stalled(init.signal, true)
    seen.push(stall)
    begun.resolve(stall)
    return stall.result
  })
  const turn = { ...sceneInput, turnId: randomUUID(), branchId: randomUUID(), sessionId: randomUUID() }
  delete turn.understanding
  const first = post('/internal/story/scene', turn)
  const stall = await waitForStart(begun.promise, first)
  await delay(65)
  const joined = post('/internal/story/scene', turn)
  await Promise.all([verifyDeadline(first), verifyDeadline(joined), stall.aborted, stall.canceled])
  await recovered()
  assert.equal(seen.length, 1)
  assert.deepEqual(pendingUsage().map(row => row.event.outcome), ['started', 'unknown'])
  const next = post('/internal/story/scene', { ...turn, turnId: randomUUID() })
  await verifyDeadline(next)
  await recovered()
  assert.equal(seen.length, 2)
})

test('scene deadline returns while cleanup retains the slot and a join cannot create a fresh engine timer', { timeout: 8000 }, async t => {
  const start = Promise.withResolvers(), released = Promise.withResolvers()
  let calls = 0
  const { post, recovered } = await fixture(t, { ms: 220, scene: async (_dir, _input, _digest, _register, deadline) => {
    calls++
    start.resolve(deadline)
    await released.promise
    return { ok: true }
  } })
  const turn = { ...sceneInput, turnId: randomUUID(), branchId: randomUUID(), sessionId: randomUUID() }
  delete turn.understanding
  const first = post('/internal/story/scene', turn)
  try {
    const deadline = await waitForStart(start.promise, first)
    await verifyDeadline(first)
    assert.ok(deadline.signal.aborted)
    await verifyDeadline(post('/internal/story/scene', turn))
    const busy = await post('/internal/story/scene', { ...turn, turnId: randomUUID() })
    assert.equal(busy.status, 429)
    assert.equal(calls, 1)
  } finally {
    released.resolve()
  }
  await recovered()
  assert.equal((await post('/internal/story/scene', turn)).status, 200)
  assert.equal(calls, 2)
})

test('planning closes after expiry, resumes the same durable request and preserves ordinary provider failure mapping', { timeout: 8000 }, async t => {
  const { post, recovered } = await fixture(t)
  let mode = 'stall'
  let calls = 0
  const first = Promise.withResolvers()
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.ok(String(url).startsWith(provider))
    calls++
    if (mode === 'success') return answer(JSON.parse(init.body).model, { episodes: [1] })
    if (mode === 'http') return Response.json({ error: { message: 'ordinary upstream' } }, { status: 400 })
    const stall = stalled(init.signal, true)
    first.resolve(stall)
    return stall.result
  })
  const path = '/internal/editor/' + randomUUID() + '/1/1/planning'
  const result = post(path, { gaps: [1] })
  const stall = await waitForStart(first.promise, result)
  await Promise.all([verifyDeadline(result), stall.aborted, stall.canceled])
  await recovered()
  assert.equal(calls, 1)
  mode = 'success'
  const retry = await post(path, { gaps: [1] })
  assert.equal(retry.status, 200, await retry.clone().text())
  assert.deepEqual((await retry.json()).value, { episodes: [1] })
  await recovered()
  mode = 'http'
  const ordinary = await post('/internal/editor/' + randomUUID() + '/1/1/planning', {})
  assert.equal(ordinary.status, 502, await ordinary.clone().text())
  await recovered()
})

test('configuration expiry propagates through paired source reads and both outline and cast model calls', async t => {
  const { post, recovered } = await fixture(t, { ms: 500 })
  const sources = []
  const models = []
  let mode = 'sources'
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (!String(url).startsWith(provider)) {
      if (mode !== 'sources') return new Response(rawSource(url))
      const stall = stalled(init.signal)
      sources.push(stall)
      return stall.result
    }
    const stall = stalled(init.signal, true)
    models.push({ ...stall, phase: JSON.parse(JSON.parse(init.body).messages.at(-1).content.split('\n').at(-1)).phase })
    return stall.result
  })
  const configPath = () => '/internal/episode-configuration/' + randomUUID()
  const previous = { sourceBundle: bundle, people: [] }
  await verifyDeadline(post(configPath(), { previous, number: 1, brief: '' }))
  await recovered()
  assert.equal(sources.length, 2)
  await Promise.all(sources.map(stall => stall.aborted))
  assert.equal(models.length, 0)
  mode = 'model'
  await verifyDeadline(post(configPath(), { previous, number: 1, brief: '' }))
  await recovered()
  const docs = await readEpisodeDocuments(bundle, () => assert.fail('uses raw'), async url => rawSource(url))
  const draft = { slug: 'story', sceneSlug: 'harbor', title: 'Story', intro: 'Intro', place: 'Harbor', setting: ['灯塔', 1],
    beats: docs[1].sentences.map((needle, index) => ({ needle, question: 'What?', kind: ['motive', 'turn', 'cause', 'cause'][index],
      ...(index === 0 && { officialSentence: 1 }) })) }
  const configurationOutline = { draft, fingerprint: outlineFingerprint({ source: bundle, docs }) }
  await verifyDeadline(post(configPath(), { previous: { ...previous, configurationOutline }, number: 1, brief: '' }))
  await recovered()
  assert.deepEqual(models.map(model => model.phase), ['outline', 'cast'])
  await Promise.all(models.flatMap(stall => [stall.aborted, stall.canceled]))
})

test('a failed configuration source cancels its sibling in backoff before producer admission is released', { timeout: 5000 }, async t => {
  const { post, recovered } = await fixture(t, { ms: 2000 })
  const guideStarted = Promise.withResolvers()
  let guideSignal
  let guideCalls = 0
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url === bundle.guide) {
      guideSignal = init.signal
      guideCalls++
      guideStarted.resolve()
      throw new TypeError('fetch failed')
    }
    assert.equal(url, bundle.official)
    await guideStarted.promise
    await delay(25)
    return new Response(null, { status: 404 })
  })
  const response = await post('/internal/episode-configuration/' + randomUUID(), {
    previous: { sourceBundle: bundle, people: [] }, number: 1, brief: '',
  })
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { tokens: 0, error: 'official.example · 来源 HTTP 404' })
  await recovered()
  assert.equal(guideSignal.aborted, true)
  await delay(350)
  assert.equal(guideCalls, 1)
})

test('research write and restored review use the same stage abort without running a later phase', async t => {
  const { post, recovered } = await fixture(t, { ms: 520 })
  const catalog = { source_documents: sourceDocuments, plan: { number: 1, beats: [
    { kind: 'cause', needle: 'Mara sees the lamp', question: 'What happens?' },
  ] } }
  const calls = []
  let mode = 'write'
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.ok(String(url).startsWith(provider))
    const { model } = JSON.parse(init.body)
    const kind = model === 'fixture-review' ? 'review' : 'write'
    if (kind === mode) {
      const stall = stalled(init.signal, true)
      calls.push({ kind, stall })
      return stall.result
    }
    calls.push({ kind })
    return answer(model, { paragraphs: [{ n: 1, text: 'Mara sees the lamp.' }] })
  })
  const path = '/internal/research/' + randomUUID() + '/write'
  await verifyDeadline(post(path, catalog))
  await recovered()
  assert.deepEqual(calls.map(row => row.kind), ['write'])
  mode = 'review'
  await verifyDeadline(post(path, catalog))
  await recovered()
  assert.deepEqual(calls.map(row => row.kind), ['write', 'write', 'review'])
  mode = 'complete'
  const restored = await post(path, catalog)
  assert.equal(restored.status, 200, await restored.clone().text())
  assert.equal((await restored.json()).claims.length, 1)
  assert.deepEqual(calls.map(row => row.kind), ['write', 'write', 'review', 'review'])
  assert.deepEqual(pendingUsage().filter(row => row.event.finished).map(row => row.event.operation), ['write', 'write', 'review', 'review'])
  await Promise.all(calls.flatMap(row => row.stall ? [row.stall.aborted, row.stall.canceled] : []))
  await recovered()
})

test('research collect passes the stage to paired raw sources and the legacy HTML source tool', async t => {
  const { post, recovered } = await fixture(t, { ms: 500 })
  const providerCalls = []
  const sourceCalls = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (String(url).startsWith(provider)) {
      const { model, tools } = JSON.parse(init.body)
      const name = tools[0].function.name
      providerCalls.push(name)
      return answer(model, undefined, name)
    }
    const stall = stalled(init.signal)
    sourceCalls.push({ url: String(url), stall })
    return stall.result
  })
  const collect = input => post('/internal/research/' + randomUUID() + '/collect', input)
  await verifyDeadline(collect({ plan: bundle }))
  await recovered()
  assert.deepEqual(sourceCalls.map(call => call.url).sort(), [bundle.guide, bundle.official])
  await verifyDeadline(collect({ first_episode: 1 }))
  await recovered()
  assert.deepEqual(providerCalls, ['read_episode_sources', 'read_bebop_episode_sources'])
  assert.equal(sourceCalls.length, 4)
  await Promise.all(sourceCalls.map(call => call.stall.aborted))
})

test('source fetch stops transport retries during backoff when its parent expires', async t => {
  let calls = 0
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    calls++
    assert.ok(init.signal instanceof AbortSignal)
    throw new TypeError('fetch failed')
  })
  const deadline = stageDeadline(30)
  await assert.rejects(fetchSourceText(bundle.official, deadline.signal), { name: 'AbortError' })
  assert.ok(deadline.signal.aborted)
  assert.equal(calls, 1)
})

test('expired research owns its permit until issued stream settlement finishes even if the SDK stops waiting', { timeout: 8000 }, async t => {
  const { post, recovered } = await fixture(t, { ms: 550 })
  const release = Promise.withResolvers()
  const settling = Promise.withResolvers()
  const prior = process.env.EPISODE_BUDGET_URL
  const budget = 'http://127.0.0.1:49531'
  process.env.EPISODE_CALL_BUDGET = 'required'
  process.env.EPISODE_BUDGET_URL = budget
  t.after(() => prior === undefined ? delete process.env.EPISODE_BUDGET_URL : process.env.EPISODE_BUDGET_URL = prior)
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push(String(url))
    if (url === budget + '/reserve') return Response.json('fixture-owner')
    if (url === budget + '/settle') {
      assert.equal(JSON.parse(init.body).tokens, null)
      assert.equal(init.signal.aborted, false)
      settling.resolve()
      await release.promise
      return Response.json({})
    }
    assert.ok(String(url).startsWith(provider))
    return stalled(init.signal, true).result
  })
  const catalog = { source_documents: sourceDocuments, plan: { number: 1,
    beats: [{ kind: 'cause', needle: 'Mara sees the lamp', question: 'What happens?' }] } }
  const result = post('/internal/research/' + randomUUID() + '/write', catalog)
  try {
    await Promise.all([verifyDeadline(result), settling.promise])
    assert.deepEqual(pendingUsage().map(row => row.event.outcome), ['started'])
    assert.equal((await post('/internal/growth', {})).status, 429)
  } finally {
    release.resolve()
  }
  await recovered()
  assert.deepEqual(pendingUsage().map(row => row.event.outcome), ['started', 'unknown'])
  assert.deepEqual(calls, [budget + '/reserve', provider + '/chat/completions', budget + '/settle'])
})
