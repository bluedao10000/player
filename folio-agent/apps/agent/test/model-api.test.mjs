import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createModels } from '@earendil-works/pi-ai/models'
import { contentProvider } from '../src/content-provider.ts'
import { createAdmission } from '../src/admission.ts'
import { closeAgentListener } from '../src/agent-http.ts'
import {
  profile,
  modelJSON,
  streamFetch,
  openUsage,
  pendingUsage,
  acknowledgeUsage,
  configureVisionCount,
  waitForStreamUsage,
} from '../src/model-api.ts'

test('Pi transports and image/vision calls retain independent, replayable provider receipts', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'model-receipts-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  openUsage(dir)
  const requests = []
  const usage = {
    input_tokens: 11,
    output_tokens: 5,
    total_tokens: 16,
    input_tokens_details: { cached_tokens: 3 },
  }
  const server = createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    requests.push({
      path: req.url,
      key: req.headers.authorization,
      body: raw ? JSON.parse(raw) : {},
    })
    res.setHeader('x-request-id', 'req-test')
    if (req.url === '/error') {
      res.writeHead(429).end('{}')
      return
    }
    if (req.url === '/images/generations') {
      res.end(JSON.stringify({ data: [{ b64_json: 'private-pixels' }] }))
      return
    }
    if (req.url === '/vision') {
      res.end(JSON.stringify({ id: 'v1', model: 'actual-vision', usage }))
      return
    }
    res.setHeader('content-type', 'text/event-stream')
    const emit = (o) => res.write('data: ' + JSON.stringify(o) + '\n\n')
    if (req.url === '/chat/completions') {
      emit({
        id: 'chat1',
        model: 'content-fixture',
        choices: [
          {
            index: 0,
            delta: { role: 'assistant', content: 'ok' },
            finish_reason: null,
          },
        ],
      })
      emit({
        id: 'chat1',
        choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
      })
      emit({
        id: 'chat1',
        choices: [],
        usage: { prompt_tokens: 7, completion_tokens: 1, total_tokens: 8 },
      })
      res.end('data: [DONE]\n\n')
      return
    }
    if (req.url === '/truncated') {
      emit({
        type: 'response.created',
        response: { id: 'unfinished', usage: { total_tokens: 0 } },
      })
      res.end()
      return
    }
    const response = {
      id: 'resp1',
      model: 'resolved-content',
      status: 'completed',
      usage,
      output: [],
    }
    emit({
      type: 'response.created',
      response: { ...response, status: 'in_progress', usage: undefined },
    })
    emit({ type: 'response.completed', response })
    res.end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const base = 'http://127.0.0.1:' + server.address().port
  for (const [prefix, model] of [
    ['CONTENT_AI', 'content-fixture'],
    ['VISION_AI', 'vision-fixture'],
    ['MEDIA_AI', 'image-fixture'],
  ]) {
    process.env[prefix + '_BASE_URL'] = base
    process.env[prefix + '_API_KEY'] = prefix
    process.env[prefix + '_MODEL'] = model
  }
  for (const mode of ['responses', 'chat-completions']) {
    process.env.CONTENT_AI_PROTOCOL = mode
    const models = createModels(),
      provider = contentProvider('test', mode)
    models.setProvider(provider)
    const result = await models
      .streamSimple(provider.getModels()[0], {
        messages: [{ role: 'user', timestamp: 1, content: 'private-prompt' }],
      })
      .result()
    assert.notEqual(result.stopReason, 'error', result.errorMessage)
  }
  for (const [purpose, path] of [
    ['image', '/images/generations'],
    ['vision', '/vision'],
  ]) {
    const p = profile(purpose)
    await modelJSON(
      { ...p, subject: 'media:1', operation: 'fixture' },
      base + path,
      { method: 'POST', headers: { Authorization: 'Bearer ' + p.key } },
    )
  }
  const p = profile('vision'),
    meta = { ...p, subject: 'fixture', operation: 'error' }
  await assert.rejects(
    modelJSON(meta, base + '/error', { method: 'POST' }),
    /429/,
  )
  await (await streamFetch(meta)(base + '/truncated')).text()
  const records = pendingUsage()
  assert.equal(records.length, 12)
  const finals = records.map((r) => r.event).filter((e) => e.finished)
  assert.deepEqual(
    finals.map((e) => e.outcome),
    ['ok', 'ok', 'ok', 'ok', 'http_error', 'unknown'],
  )
  assert.equal(finals[0].usage.input_tokens_details.cached_tokens, 3)
  assert.equal(finals[0].resolved, 'resolved-content')
  assert.equal(finals[1].usage.prompt_tokens, 7)
  assert.equal(requests[1].body.stream_options.include_usage, true)
  assert.equal(finals[2].images, 1)
  assert.equal(finals[2].usage, undefined)
  assert.equal(finals[4].status, 429)
  assert.equal(finals[5].usage, undefined)
  assert.deepEqual(
    requests.slice(0, 4).map((r) => [r.path, r.key]),
    [
      ['/responses', 'Bearer CONTENT_AI'],
      ['/chat/completions', 'Bearer CONTENT_AI'],
      ['/images/generations', 'Bearer MEDIA_AI'],
      ['/vision', 'Bearer VISION_AI'],
    ],
  )
  assert(!JSON.stringify(records).match(/private-prompt|private-pixels|Bearer/))
  openUsage(dir)
  assert.deepEqual(pendingUsage(), records)
  acknowledgeUsage(records.map((r) => r.event_id))
  assert.equal(pendingUsage().length, 0)
})

test('Magpie content and image use their gateway routes independently of direct vision', async (t) => {
  const values = {
    CONTENT_AI_MODE: 'magpie',
    CONTENT_AI_API_KEY: 'direct-only',
    CONTENT_AI_MODEL: 'direct-model',
    MEDIA_AI_MODE: 'magpie',
    MAGPIE_IMAGE_MODEL: 'google/gemini-3.1-flash-image',
    MEDIA_AI_API_KEY: 'direct-image',
    VISION_AI_API_KEY: 'direct-vision',
    ORIGINAL_MEDIA_AI_MODE: 'magpie',
    MAGPIE_ORIGINAL_IMAGE_MODEL: 'volcengine/doubao-seedream-5-0-pro',
    MAGPIE_CONTENT_MODEL: 'vendor/suite/model',
    MAGPIE_API_KEY: 'gateway-only',
    MAGPIE_ACCOUNT: 'gateway-account',
    MAGPIE_BASE_URL: 'https://gateway.example/v1',
  }
  for (const [name, value] of Object.entries(values)) {
    const previous = process.env[name]
    t.after(() => previous === undefined ? delete process.env[name] : process.env[name] = previous)
    process.env[name] = value
  }
  const p = profile('content')
  assert.equal(p.model, values.MAGPIE_CONTENT_MODEL)
  assert.equal(p.key, 'gateway-only')
  assert.equal(p.account, 'gateway-account')
  assert.equal(profile('image').model, values.MAGPIE_IMAGE_MODEL)
  assert.equal(profile('image').key, 'gateway-only')
  assert.equal(profile('vision').key, 'direct-vision')
  process.env.MEDIA_AI_MODE = 'direct'
  assert.equal(profile('image').key, 'direct-image')
  assert.equal(profile('image', true).model, values.MAGPIE_ORIGINAL_IMAGE_MODEL)
  assert.equal(profile('image', true).key, 'gateway-only')
  assert.equal(contentProvider('test', 'research').getModels()[0].api, 'openai-completions')
  delete process.env.MAGPIE_API_KEY
  assert.throws(() => profile('content'), /MAGPIE_API_KEY/)
  process.env.MAGPIE_BASE_URL = 'http://host.docker.internal:3425/v1'
  assert.equal(profile('content').key, 'magpie')
  process.env.MAGPIE_BASE_URL = 'http://example.com/v1'
  assert.throws(() => profile('content'), /BASE_URL/)
  process.env.CONTENT_AI_MODE = 'direct'
  assert.equal(profile('content').key, 'direct-only')
  assert.equal(profile('content').model, 'direct-model')
})

test('Magpie image receipts retain the image count when the upstream omits token usage', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'gateway-image-receipts-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  openUsage(dir)
  const server = createServer((req, res) => {
    const input = req.url === '/known' ? 8 : 0
    res.end(JSON.stringify({model: 'google/gemini-3.1-flash-image', data: [{b64_json: 'pixels'}],
      usage: {input_tokens: input, output_tokens: input, total_tokens: input * 2}}))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const previous = process.env.MEDIA_AI_MODE
  t.after(() => previous === undefined ? delete process.env.MEDIA_AI_MODE : process.env.MEDIA_AI_MODE = previous)
  process.env.MEDIA_AI_MODE = 'magpie'
  const base = 'http://127.0.0.1:' + server.address().port
  const meta = {purpose: 'image', gateway: true, model: 'google/gemini-3.1-flash-image', account: 'magpie', base, subject: 'media:fixture', operation: 'edit'}
  for (const path of ['/unknown', '/known']) await modelJSON(meta, base + path, {method: 'POST'})
  const [unknown, known] = pendingUsage().map(r => r.event).filter(e => e.finished)
  assert.equal(unknown.images, 1)
  assert.equal(unknown.usage, undefined)
  assert.equal(known.usage.total_tokens, 16)
  assert.equal(known.resolved, meta.model)
})

test('plan inputs keep paired Japanese sources inside the reserved range', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'model-plan-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  openUsage(dir)
  const server = createServer(async (req, res) => {
    for await (const _ of req) void _
    res.setHeader('content-type', 'text/event-stream')
    res.write('data: ' + JSON.stringify({ id: 'p1', choices: [{ index: 0, delta: { content: 'ok' } }] }) + '\n\n')
    res.write('data: ' + JSON.stringify({ id: 'p1', choices: [], usage: { prompt_tokens: 9, completion_tokens: 1, total_tokens: 10 } }) + '\n\n')
    res.end('data: [DONE]\n\n')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const base = 'http://127.0.0.1:' + server.address().port
  const saved = Object.fromEntries(['BASE_URL', 'API_KEY', 'MODEL'].map((k) => [k, process.env['CONTENT_AI_' + k]]))
  t.after(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env['CONTENT_AI_' + k]
      else process.env['CONTENT_AI_' + k] = v
    }
  })
  process.env.CONTENT_AI_BASE_URL = base
  process.env.CONTENT_AI_API_KEY = 'plan-fixture'
  process.env.CONTENT_AI_MODEL = 'content-fixture'
  const meta = { ...profile('content'), subject: 'plan:11111111-1111-1111-1111-111111111111', operation: 'configuration' }
  const body = (chars) => JSON.stringify({ model: 'content-fixture', messages: [{ role: 'user', content: 'あ'.repeat(chars) }] })
  const paired = body(6400)
  assert.ok(Buffer.byteLength(paired) > 19000)
  const res = await streamFetch(meta)(base + '/chat/completions', { method: 'POST', headers: { Authorization: 'Bearer plan-fixture' }, body: paired })
  assert.match(await res.text(), /DONE/)
  await assert.rejects(
    streamFetch(meta)(base + '/chat/completions', { method: 'POST', body: body(14000) }),
    /预留范围/,
  )
})

test('media HTTP errors retain actionable diagnostics without echoing private input', async () => {
  const { mediaProviderFailure } = await import('../src/media-provider-error.ts')
  const failure = (status, error) => mediaProviderFailure(new Response(null, {
    status, headers: { 'x-request-id': 'req_test' },
  }), error, 'https://api.openai.com/v1/images/edits', 'gpt-image-2')
  const blocked = failure(400, {code:'moderation_blocked', message:'private prompt', moderation_details:{moderation_stage:'input',categories:['violence']}})
  assert.equal(blocked.action, 'moderation')
  assert.equal(blocked.moderation_stage, 'input')
  assert.equal(blocked.request_id, 'req_test')
  assert.deepEqual(blocked.categories, ['violence'])
  assert.ok(!JSON.stringify(blocked).includes('private prompt'))
  const invalid = failure(400,{type:'invalid_request_error',param:'image[0]',message:'Unsupported image format: private-filename'})
  assert.equal(invalid.action,'correct_input')
  assert.equal(invalid.message,'Unsupported image format')
  assert.equal(invalid.param,'image[0]')
  assert.equal(failure(400,{}).action,'inspect')
  assert.equal(failure(429,{code:'insufficient_quota'}).action,'inspect')
  assert.equal(failure(429,{}).action,'retry')
  assert.equal(failure(503,{}).action,'retry')
})

const { closeUsage } = await import('../src/model-api.ts')
const { createVisionCountClient } = await import('../src/episode-vision-count.ts')
const sse = value => 'data: ' + JSON.stringify(value) + '\n\n'
const completeFrame = sse({ type: 'response.completed', response: {
  id: 'response-known', model: 'provider-model', usage: { input_tokens: 7, output_tokens: 5, total_tokens: 12 },
} })
const contentBody = '{"model":"fixture","input":[{"role":"user","content":[]}]}'

function setEnv(t, values) {
  for (const [key, value] of Object.entries(values)) {
    const saved = process.env[key]
    t.after(() => saved === undefined ? delete process.env[key] : process.env[key] = saved)
    process.env[key] = value
  }
}

async function loopback(t, handler) {
  const server = createServer(handler)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections() }))
  return { server, base: 'http://127.0.0.1:' + server.address().port }
}

async function budgetFixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'folio-budget-fixture-'))
  openUsage(dir)
  t.after(async () => { closeUsage(); await rm(dir, { recursive: true, force: true }) })
  const calls = []
  const budget = { reserveStatus: 200, settleStatus: 200 }
  const { base } = await loopback(t, async (req, res) => {
    let raw = ''
    for await (const bytes of req) raw += bytes
    calls.push({ path: req.url, headers: req.headers, body: JSON.parse(raw) })
    res.writeHead(req.url === '/reserve' ? budget.reserveStatus : budget.settleStatus).end('"fixture-owner"')
  })
  setEnv(t, { EPISODE_CALL_BUDGET: 'required', EPISODE_BUDGET_URL: base })
  const meta = { purpose: 'content', account: 'fixture', base: 'https://provider.example/v1',
    model: 'requested', subject: 'research:fixture', operation: 'write' }
  const warnings = []
  t.mock.method(console, 'warn', (...args) => warnings.push(args))
  return { dir, calls, budget, meta, warnings }
}

function assertDeliveries(rows, outcome, usage, extra = {}) {
  assert.equal(rows.length, 2)
  const [start, final] = rows
  assert.notEqual(start.event_id, final.event_id)
  assert.equal(start.event.id, final.event.id)
  assert.equal(start.event.outcome, 'started')
  assert.equal(final.event.outcome, outcome)
  assert.deepEqual(final.event.usage, usage)
  for (const [key, val] of Object.entries(extra)) assert.equal(final.event[key], val)
  return final.event.id
}

test('terminal SSE persists authoritative delivery and publishes once when settlement responds 503 or rejects', async t => {
  const { dir, calls, budget, meta, warnings } = await budgetFixture(t)
  const native = globalThis.fetch
  const timeout = new DOMException('fixture timeout', 'TimeoutError')
  let mode = 'http'
  const attempted = []
  budget.settleStatus = 503
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (String(url).startsWith(meta.base)) {
      return new Response(completeFrame, { headers: { 'x-request-id': 'request-known' } })
    }
    if (String(url).endsWith('/settle')) {
      attempted.push(JSON.parse(init.body))
      assert.ok(init.signal instanceof AbortSignal)
      if (mode === 'rejected') throw new TypeError('fixture budget transport')
      if (mode === 'timeout') throw timeout
    }
    return native(url, init)
  })
  for (const outcome of ['http', 'rejected', 'timeout']) {
    mode = outcome
    const observed = []
    const response = await streamFetch(meta, receipt => observed.push(receipt))(meta.base + '/responses', { method: 'POST', body: contentBody })
    await assert.rejects(response.text(), outcome === 'http' ? /结算失败/ : outcome === 'timeout' ? timeout : /budget transport/)
    const rows = pendingUsage()
    const callId = assertDeliveries(rows, 'ok', { input_tokens: 7, output_tokens: 5, total_tokens: 12 },
      { response: 'response-known', request: 'request-known', status: 200, resolved: 'provider-model' })
    assert.deepEqual(warnings.at(-1), ['[agent] usage settlement failed', { callId }])
    assert.equal(observed.length, 1)
    assert.equal(observed[0].id, callId)
    openUsage(dir)
    assert.deepEqual(pendingUsage(), rows)
    acknowledgeUsage(rows.map(row => row.event_id))
  }
  assert.equal(calls.filter(call => call.path === '/reserve').length, 3)
  assert.equal(calls.filter(call => call.path === '/settle').length, 1)
  assert.deepEqual(attempted.map(row => row.tokens), [12, 12, 12])
})

test('cancel during delayed terminal settlement shares the same rejected finalizer without a second callback', async t => {
  const { dir, calls, meta, warnings } = await budgetFixture(t)
  const pending = Promise.withResolvers()
  const settling = Promise.withResolvers()
  const failure = new Error('delayed settlement rejection')
  const native = globalThis.fetch
  let issued = 0, cancelCalls = 0
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (String(url).endsWith('/settle')) {
      issued++
      settling.resolve(JSON.parse(init.body))
      return pending.promise
    }
    if (String(url).startsWith(meta.base)) return new Response(new ReadableStream({
      start(controller) { controller.enqueue(Buffer.from(completeFrame)) },
      cancel() { cancelCalls++ },
    }))
    return native(url, init)
  })
  const callbacks = []
  const response = await streamFetch(meta, receipt => callbacks.push(receipt))(meta.base + '/responses', { method: 'POST', body: contentBody })
  assert.equal((await settling.promise).tokens, 12)
  const canceled = response.body.cancel('fixture disconnect')
  const rejected = assert.rejects(canceled, failure)
  pending.reject(failure)
  await rejected
  const rows = pendingUsage()
  assertDeliveries(rows, 'ok', { input_tokens: 7, output_tokens: 5, total_tokens: 12 }, { response: 'response-known' })
  assert.equal(callbacks.length, 1)
  assert.equal(issued, 1)
  assert.equal(warnings.length, 1)
  assert.equal(cancelCalls, 1)
  assert.deepEqual(calls.map(row => row.path), ['/reserve'])
  openUsage(dir)
  assert.deepEqual(pendingUsage(), rows)
})

test('authoritative EOF, provider or HTTP failure and unknown stream exits settle once with the right usage', async t => {
  const { calls, budget, meta, warnings } = await budgetFixture(t)
  const native = globalThis.fetch
  const receipt = { input_tokens: 7, output_tokens: 5, total_tokens: 12 }
  const transportFailure = new Error('provider fetch failure')
  const readFailure = new Error('provider read failure')
  const provisional = sse({ id: 'provisional', model: 'provider-model', usage: receipt })
  let provider
  t.mock.method(globalThis, 'fetch', (url, init) =>
    String(url).startsWith(meta.base) ? Promise.resolve().then(provider) : native(url, init))
  const failures = [
    ['terminal-at-eof', () => new Response(completeFrame.trimEnd()), 'ok', receipt, 12, 1],
    ['terminal-failed', () => new Response(sse({ type: 'response.failed', response: { usage: receipt } })), 'provider_error', receipt, 12, 1],
    ['error-event', () => new Response(sse({ type: 'error', code: 'server_error', message: 'unavailable' })), 'provider_error', undefined, null, 1],
    ['truncated', () => new Response(provisional), 'unknown', undefined, null, 0],
    ['http', () => Response.json({ id: 'http-error', usage: receipt }, { status: 500 }), 'http_error', receipt, 12, 0],
    ['bodyless', () => new Response(null, { status: 204 }), 'unknown', undefined, null, 0],
    ['read', () => new Response(new ReadableStream({ start(controller) { controller.error(readFailure) } })), 'unknown', undefined, null, 0, readFailure],
    ['fetch', () => { throw transportFailure }, 'unknown', undefined, null, 0, transportFailure],
  ]
  for (const [name, serve, outcome, usage, tokens, callbacks, error] of failures) {
    provider = serve
    budget.settleStatus = error ? 503 : 200
    const published = []
    const dispatch = async () => {
      const response = await streamFetch(meta, data => published.push(data))(meta.base + '/responses', { method: 'POST', body: contentBody })
      if (response.body) await response.text()
    }
    if (error) await assert.rejects(dispatch(), reason => reason === error, name)
    else await dispatch()
    const rows = pendingUsage()
    assertDeliveries(rows, outcome, usage)
    assert.equal(published.length, callbacks)
    assert.deepEqual(calls.slice(-2).map(row => row.path), ['/reserve', '/settle'])
    assert.equal(calls.at(-1).body.tokens, tokens)
    acknowledgeUsage(rows.map(row => row.event_id))
  }
  assert.equal(calls.length, failures.length * 2)
  assert.equal(warnings.length, 2)
})

test('decoder failure writes unknown usage and releases the stage drain', { timeout: 5000 }, async t => {
  const { calls, meta } = await budgetFixture(t)
  const nativeFetch = globalThis.fetch
  const nativeDecode = TextDecoder.prototype.decode
  const bytes = Buffer.from(completeFrame)
  const failure = new Error('fixture decoder failure')
  const canceled = []
  t.mock.method(TextDecoder.prototype, 'decode', function (input, options) {
    if (input === bytes) throw failure
    return nativeDecode.call(this, input, options)
  })
  t.mock.method(globalThis, 'fetch', (url, init) => String(url).startsWith(meta.base)
    ? Promise.resolve(new Response(new ReadableStream({
      start(controller) { controller.enqueue(bytes) },
      cancel(reason) { canceled.push(reason) },
    })))
    : nativeFetch(url, init))

  const signal = new AbortController().signal
  const admission = createAdmission(1, 1)
  const release = admission.tryAcquire('producer')
  assert.ok(release)
  const dispatch = async () => {
    try {
      const response = await streamFetch(meta, () => assert.fail('unknown usage was published'), signal)(
        meta.base + '/responses', { method: 'POST', body: contentBody })
      await response.text()
    } finally {
      await waitForStreamUsage(signal)
      release()
    }
  }
  await Promise.all([assert.rejects(dispatch(), reason => reason === failure), admission.waitForIdle()])
  assert.deepEqual(canceled, [failure])
  assertDeliveries(pendingUsage(), 'unknown', undefined, { status: 200 })
  assert.deepEqual(calls.map(row => row.path), ['/reserve', '/settle'])
  assert.equal(calls.at(-1).body.tokens, null)
})

test('failure to append a terminal delivery reaches the stream consumer', async t => {
  const { dir, meta } = await budgetFixture(t)
  const native = globalThis.fetch
  t.mock.method(globalThis, 'fetch', (url, init) => {
    if (String(url).endsWith('/settle')) closeUsage()
    return String(url).startsWith(meta.base) ? Promise.resolve(new Response(completeFrame)) : native(url, init)
  })
  let published = 0
  const response = await streamFetch(meta, () => { published++ })(meta.base + '/responses', { method: 'POST', body: contentBody })
  await assert.rejects(response.text(), /outbox is closed/)
  assert.equal(published, 0)
  openUsage(dir)
  assert.equal(pendingUsage().length, 1)
})

test('budgeted vision reserves from a private keyed count or conservatively falls back without leaking credentials', async t => {
  const { meta, calls, budget } = await budgetFixture(t)
  const serviceKey = 'z'.repeat(32)
  const native = globalThis.fetch
  const counted = []
  let mode = 'counted'
  const { server, base } = await loopback(t, (req, res) => {
    counted.push({ path: req.url, headers: req.headers })
    if (mode === 'redirect') res.writeHead(302, { Location: '/must-not-follow' }).end()
    else res.end(JSON.stringify({ input_tokens: mode === 'invalid' ? '42' : 42 }))
  })
  const requests = []
  const count = createVisionCountClient(server.address(), serviceKey, (url, init) => {
    assert.equal(url, base + '/internal/episode-vision-input-count')
    assert.equal(init.redirect, 'error')
    if (mode === 'timeout') return Promise.reject(new DOMException('fixture count timeout', 'TimeoutError'))
    return native(url, init)
  })
  t.mock.method(globalThis, 'fetch', (url, init) => {
    if (!String(url).startsWith(meta.base)) return native(url, init)
    requests.push(init)
    return Promise.resolve(Response.json({ id: 'actual', usage: { total_tokens: 14 } }))
  })
  const model = (visionProvider, client = count, enabled = true) => modelJSON({
    ...meta, purpose: 'vision', visionProvider, subject: 'media:fixture', operation: 'review',
  }, meta.base + '/responses', { method: 'POST', headers: { Authorization: 'Bearer provider-only' }, body: contentBody },
  undefined, { countClient: client, countEnabled: () => enabled })
  for (const value of ['counted', 'invalid', 'redirect', 'timeout']) {
    mode = value
    await model('openai')
  }
  await model('deepseek')
  const missing = createVisionCountClient(server.address(), undefined)
  assert.equal(missing, undefined)
  await model('openai', null)
  await model('openai', count, false)
  assert.deepEqual(calls.filter(row => row.path === '/reserve').map(row => row.body.allowance),
    [42 + 1024 + 128, 16000, 16000, 16000, 16000, 16000, 16000])
  assert.equal(counted.length, 3)
  assert.ok(counted.every(row => row.headers['x-folio-agent-token'] === serviceKey
    && row.headers['content-type'] === 'application/json' && !row.headers.authorization))
  assert.ok(requests.every(init => new Headers(init.headers).get('authorization') === 'Bearer provider-only'
    && !new Headers(init.headers).has('x-folio-agent-token')))
  assert.doesNotMatch(JSON.stringify([calls, pendingUsage()]), new RegExp(serviceKey))
  budget.reserveStatus = 403
  const before = requests.length
  await assert.rejects(model('openai', null), /403/)
  assert.equal(requests.length, before)
  assert.equal(calls.at(-1).path, '/reserve')
})

test('listener shutdown aborts an in-flight self-count and a draining review reserves the full amount', { timeout: 5000 }, async t => {
  const { meta, calls } = await budgetFixture(t)
  const native = globalThis.fetch
  const started = Promise.withResolvers()
  let countRequests = 0
  let listeningAtAbort
  const { server } = await loopback(t, () => { started.resolve() })
  configureVisionCount(createVisionCountClient(server.address(), 'z'.repeat(32), (url, init) => {
    countRequests++
    init.signal.addEventListener('abort', () => { listeningAtAbort = server.listening }, { once: true })
    return native(url, init)
  }))
  t.after(() => configureVisionCount(undefined))
  t.mock.method(globalThis, 'fetch', (url, init) => String(url).startsWith(meta.base)
    ? Promise.resolve(Response.json({ usage: { total_tokens: 14 } }))
    : native(url, init))

  const model = () => modelJSON({ ...meta, purpose: 'vision', visionProvider: 'openai', subject: 'media:fixture', operation: 'review' },
    meta.base + '/responses', { method: 'POST', body: contentBody }, undefined, { countEnabled: () => true })
  const review = (async () => { await model(); await model() })()
  await Promise.race([started.promise, review.then(() => assert.fail('review finished before the count started'))])
  await Promise.all([closeAgentListener(server), review])
  assert.equal(listeningAtAbort, true)
  assert.equal(countRequests, 1)
  assert.deepEqual(calls.filter(row => row.path === '/reserve').map(row => row.body.allowance), [16000, 16000])
})

test('count self-client normalizes wildcard and IPv6 binds and skips concrete public addresses', async () => {
  const urls = []
  const transport = async (url, init) => {
    urls.push(url)
    assert.ok(init.signal instanceof AbortSignal)
    return Response.json({ input_tokens: 8 })
  }
  for (const [address, family] of [['0.0.0.0', 'IPv4'], ['::', 'IPv6'], ['fd00::2', 'IPv6'], ['100.96.0.2', 'IPv4']]) {
    assert.equal(await createVisionCountClient({ address, family, port: 52991 }, 'x'.repeat(32), transport)('{}'), 8)
  }
  assert.deepEqual(urls, ['127.0.0.1', '[::1]', '[fd00::2]', '100.96.0.2']
    .map(host => 'http://' + host + ':52991/internal/episode-vision-input-count'))
  assert.equal(createVisionCountClient({ address: '8.8.8.8', port: 52991, family: 'IPv4' }, 'x'.repeat(32)), undefined)
})

test('stream dispatch combines Request and stage signals with reserve, while settlement has its own timeout', async t => {
  const { meta, calls } = await budgetFixture(t)
  const native = globalThis.fetch
  let providerCalls = 0
  const stage = new AbortController()
  const requestSignal = new AbortController()
  const initialized = new AbortController()
  let abortOnReserve = false
  let reserved
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (String(url).startsWith(meta.base) || url instanceof Request) {
      providerCalls++
      const signal = init.signal
      assert.ok(signal instanceof AbortSignal)
      assert.notEqual(signal, requestSignal.signal)
      assert.notEqual(signal, stage.signal)
      return new Response(new ReadableStream({}))
    }
    if (String(url).endsWith('/reserve')) {
      reserved = init.signal
      const result = await native(url, init)
      if (abortOnReserve) return {
        ok: true,
        async json() {
          const owner = await result.json()
          stage.abort(new Error('deadline before provider'))
          return owner
        },
      }
      return result
    }
    assert.notEqual(init.signal, reserved)
    assert.equal(init.signal.aborted, false)
    return native(url, init)
  })
  const dispatch = streamFetch(meta, undefined, stage.signal)
  const req = new Request(meta.base + '/responses', { signal: requestSignal.signal })
  const response = await dispatch(req, { method: 'POST', body: contentBody, signal: initialized.signal })
  const failure = assert.rejects(response.text(), /request canceled/)
  requestSignal.abort(new Error('request canceled'))
  await failure
  assert.equal(reserved.aborted, true)
  assert.equal(calls.at(-1).body.tokens, null)
  assert.equal(providerCalls, 1)

  abortOnReserve = true
  await assert.rejects(dispatch(meta.base + '/responses', { method: 'POST', body: contentBody }), /deadline before provider/)
  assert.equal(providerCalls, 1)
  assert.equal(calls.at(-1).body.tokens, null)
  const previous = calls.length
  await assert.rejects(dispatch(meta.base + '/responses', { method: 'POST', body: contentBody }), /deadline before provider/)
  assert.equal(calls.length, previous)
})
