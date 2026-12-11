import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { parseAgentConfig } from '../src/agent-config.ts'
import { createAgentHandler, createAgentServer } from '../src/agent-http.ts'
import { ExecutionCounters } from '../src/executions.ts'
import { countVisionInput, countPath, createVisionCountClient } from '../src/episode-vision-count.ts'
import { acknowledgeUsage, closeUsage, openUsage, pendingUsage } from '../src/model-api.ts'
import { storySceneHandler } from '../src/story-scene-service.ts'

const id = '01234567-89ab-cdef-0123-456789abcdef'
const secondId = '11234567-89ab-cdef-0123-456789abcdef'
const turn = { turnId: id, sessionId: id, branchId: id, work: 'sample', revision: 0, version: 1, question: 'Next?', state: {}, cards: [] }
const keys = { 'reader-scene': 's'.repeat(32), status: 't'.repeat(32), usage: 'u'.repeat(32), producer: 'p'.repeat(32) }
const previous = { 'reader-scene': 'S'.repeat(32), status: 'T'.repeat(32), usage: 'U'.repeat(32), producer: 'P'.repeat(32) }
const exploration = 'e'.repeat(32)
const live = 'l'.repeat(32)
const keyEnv = Object.fromEntries(Object.keys(keys).flatMap(scope => {
  const name = 'FOLIO_AGENT_TOKEN_' + scope.toUpperCase().replace('-', '_')
  return [[name, keys[scope]], [name + '_PREVIOUS', previous[scope]]]
}))
const env = { ...keyEnv, FOLIO_EXPLORATION_TOKEN: exploration, FOLIO_GROWTH_REVIEW_TOKEN: live }
const routeRows = [
  ['POST', '/internal/story/scene', 'reader-scene', 'scene', 200, turn],
  ['GET', '/internal/status', 'status', 'status', 200],
  ['GET', '/internal/model-usage', 'usage', 'usage', 200],
  ['POST', '/internal/model-usage/ack', 'usage', 'ack', 204, [id]],
  ['POST', '/internal/growth', 'producer', 'growth', 200, { mode: 'rehearsal' }],
  ['POST', countPath, 'producer', 'count', 200, {}],
  ['POST', '/internal/media', 'producer', 'media', 200, {}],
  ['POST', '/internal/workbench/runs/' + id, 'producer', 'workbench', 200, {}],
  ['POST', '/internal/episode-configuration/' + id, 'producer', 'configuration', 200, {}],
  ['POST', '/internal/editor/' + id + '/2/3/planning', 'producer', 'planning', 200, {}],
  ['POST', '/internal/research/' + id + '/collect', 'producer', 'research', 200, {}],
  ['POST', '/internal/research/' + id + '/write', 'producer', 'research', 200, {}],
]

async function fixture(t, settings = env, overrides = {}) {
  const calls = []
  let reads = 0
  const record = name => (...args) => { calls.push([name, ...args]); return { available: true } }
  const deps = {
    counters: new ExecutionCounters(),
    scene: storySceneHandler('/unused', async (...args) => record('scene')(...args.slice(1, 3))),
    status: () => { record('status')(); return { version: 'test', startedAt: 'then', executions: {} } },
    pendingUsage: () => { record('usage')(); return [] },
    acknowledgeUsage: record('ack'),
    growth: record('growth'), media: record('media'), configuration: record('configuration'),
    planning: record('planning'), research: record('research'),
    count: async (_req, res) => { record('count')(); res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"input_tokens":1}') },
    workbench: async (_req, res, run) => { record('workbench')(run); res.writeHead(200, { 'Content-Type': 'application/x-ndjson' }).end('{}\n') },
    ...overrides,
  }
  const config = parseAgentConfig(settings)
  const handler = createAgentHandler(config, deps)
  const server = createAgentServer((req, res) => {
    const iterator = req[Symbol.asyncIterator]
    req[Symbol.asyncIterator] = function () { reads++; return iterator.call(this) }
    void handler(req, res)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise(resolve => server.close(resolve)))
  const url = 'http://127.0.0.1:' + server.address().port
  const send = (method, path, key, payload, bearer, options) => fetch(url + path, {
    method, body: payload === undefined ? undefined : typeof payload === 'string' ? payload : JSON.stringify(payload),
    headers: { ...(key && { 'X-Folio-Agent-Token': key }), ...(bearer && { Authorization: 'Bearer ' + bearer }) },
    ...options,
  })
  return { server, send, calls, reads: () => reads, url, deps }
}

async function expectError(res, status, code) {
  assert.equal(res.status, status)
  assert.equal(res.headers.get('cache-control'), 'no-store')
  assert.equal(res.headers.get('content-type'), 'application/json')
  assert.equal(res.headers.get('www-authenticate'), status === 401 ? 'FolioAgent realm="folio-agent"' : null)
  assert.equal(res.headers.get('retry-after'), status === 429 ? '2' : null)
  assert.deepEqual(await res.json(), { error: code })
}

function raw(server, method, path, headers, body) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: server.address().port, method, path, headers }, async res => {
      const chunks = []
      for await (const chunk of res) chunks.push(chunk)
      resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() })
    })
    req.on('error', reject)
    req.end(body)
  })
}

for (const profile of ['reader', 'producer']) {
  test('HTTP fixed routes and scoped authorization for ' + profile, async t => {
    const { send, calls, reads, server } = await fixture(t, {
      ...env, FOLIO_AGENT_STRICT: '1', AGENT_DB_PATH: '/tmp/test/agent.sqlite',
      FOLIO_AGENT_PROFILE: profile, FOLIO_AGENT_INSTANCE_ID: profile + '-test',
    })
    const health = await send('GET', '/healthz')
    assert.deepEqual(await health.json(), { service: 'agent', status: 'ok' })
    for (const [method, path, scope, name, status, body] of routeRows) {
      const bearer = name === 'scene' ? exploration : undefined
      const changed = calls.length
      const readCount = reads()
      const hidden = profile === 'reader' && scope === 'producer'
      const other = scope === 'status' ? keys.usage : keys.status
      for (const key of [undefined, 'invalid', 'i'.repeat(32), other, keys[scope] + ',' + keys[scope]]) {
        const expected = hidden ? [404, 'not_found'] : key === other ? [403, 'forbidden'] : [401, 'unauthorized']
        await expectError(await send(method, path, key, body, bearer), ...expected)
      }
      const duplicate = await raw(server, method, path, { 'x-FoLiO-aGeNt-ToKeN': [keys[scope], keys[scope]] })
      assert.equal(duplicate.status, hidden ? 404 : 401)
      assert.equal(duplicate.headers['cache-control'], 'no-store')
      // fetch strips an empty query string before sending the request.
      const emptyQuery = await raw(server, method, path + '?', {
        'X-Folio-Agent-Token': keys[scope], ...(bearer ? { Authorization: 'Bearer ' + bearer } : {}),
      })
      assert.equal(emptyQuery.status, 404)
      assert.equal(emptyQuery.headers['cache-control'], 'no-store')
      assert.deepEqual(JSON.parse(emptyQuery.body), { error: 'not_found' })
      await expectError(await send(method, path + '/extra', keys[scope], body, bearer), 404, 'not_found')
      await expectError(await send(method === 'GET' ? 'POST' : 'GET', path), 404, 'not_found')
      assert.equal(calls.length, changed, name)
      assert.equal(reads(), readCount, name)
      for (const key of [keys[scope], previous[scope]]) {
        const result = await send(method, path, key, body, bearer)
        if (hidden) await expectError(result, 404, 'not_found')
        else {
          assert.equal(result.status, status, name)
          assert.equal(result.headers.get('cache-control'), 'no-store')
          if (status === 204) assert.equal(await result.text(), '')
          else if (name === 'workbench') assert.equal(result.headers.get('content-type'), 'application/x-ndjson')
          else assert.equal(result.headers.get('content-type'), 'application/json')
          if (name === 'status') assert.deepEqual(await result.json(),
            { version: 'test', startedAt: 'then', executions: {}, instanceId: profile + '-test', profile })
          else await result.text()
        }
      }
      assert.deepEqual(calls.slice(changed).map(([name]) => name), hidden ? [] : [name, name])
    }
    await expectError(await send('POST', '/internal/research/' + id.toUpperCase() + '/collect', keys.producer), 404, 'not_found')
    await expectError(await send('GET', '/internal/unregistered', keys.status), 404, 'not_found')
  })
}

test('secondary bearers are independent and live growth authenticates only after bounded parsing', async t => {
  const { send, server, calls, reads } = await fixture(t)
  await expectError(await send('POST', '/internal/story/scene', keys['reader-scene'], turn, live), 403, 'forbidden')
  await expectError(await send('POST', '/internal/story/scene', exploration, turn, exploration), 401, 'unauthorized')
  const duplicated = await raw(server, 'POST', '/internal/story/scene', {
    'X-Folio-Agent-Token': keys['reader-scene'], Authorization: ['Bearer ' + exploration, 'Bearer ' + exploration],
  }, JSON.stringify(turn))
  assert.equal(duplicated.status, 403)
  assert.equal(reads(), 0)
  const path = '/internal/growth'
  await expectError(await send('POST', path, keys.producer, { mode: 'live' }, exploration), 403, 'forbidden')
  assert.equal(reads(), 1)
  const repeated = await raw(server, 'POST', path, {
    'X-Folio-Agent-Token': keys.producer, Authorization: ['Bearer ' + live, 'Bearer ' + live],
  }, '{"mode":"live"}')
  assert.equal(repeated.status, 403)
  assert.equal(reads(), 2)
  await expectError(await send('POST', path, keys.producer, ' '.repeat(8193)), 413, 'payload_too_large')
  await expectError(await send('POST', path, keys.producer, '{'), 400, 'invalid_request')
  assert.equal(calls.length, 0)
  assert.equal((await send('POST', path, keys.producer, { mode: 'rehearsal' })).status, 200)
  assert.equal((await send('POST', path, keys.producer, { mode: 'live' }, live)).status, 200)
  assert.equal(calls.length, 2)
})

test('the HTTP parser retains both credential headers past the default field limit', async t => {
  const { server, calls, reads } = await fixture(t)
  const body = JSON.stringify(turn)
  const path = '/internal/story/scene'
  const token = ['X-Folio-Agent-Token', keys['reader-scene']]
  const bearer = ['Authorization', 'Bearer ' + exploration]
  const headers = ['Host', 'localhost', 'Content-Length', String(Buffer.byteLength(body)), ...token, ...bearer,
    ...Array.from({ length: 1000 }, () => ['X', '0']).flat()]
  assert.equal((await raw(server, 'POST', path, [...headers, ...token], body)).status, 401)
  assert.equal((await raw(server, 'POST', path, [...headers, ...bearer], body)).status, 403)
  assert.equal((await raw(server, 'POST', path, [...headers, 'Padding', 'a'.repeat(20_000)], body)).status, 431)
  assert.equal(calls.length, 0)
  assert.equal(reads(), 0)
  assert.equal((await raw(server, 'POST', path, headers, body)).status, 200)
  assert.equal(calls.length, 1)
})

test('legacy with no keys keeps status and bearer-protected scene but count always requires a key', async t => {
  const { send, reads } = await fixture(t, { FOLIO_EXPLORATION_TOKEN: exploration })
  assert.equal((await send('GET', '/internal/status')).status, 200)
  await expectError(await send('POST', countPath, undefined, {}), 401, 'unauthorized')
  await expectError(await send('POST', '/internal/story/scene', undefined, turn), 403, 'forbidden')
  assert.equal(reads(), 0)
  assert.equal((await send('POST', '/internal/story/scene', undefined, turn, exploration)).status, 200)
  await expectError(await send('POST', '/internal/growth', undefined, { mode: 'live' }, live), 403, 'forbidden')
  const scoped = await fixture(t, { FOLIO_AGENT_TOKEN_STATUS: keys.status })
  assert.equal((await scoped.send('GET', '/internal/status', keys.status)).status, 200)
  await expectError(await scoped.send('GET', '/internal/model-usage', keys.status), 403, 'forbidden')
})

test('usage ACK is byte bounded, validates IDs before deletes and distinguishes storage failures', async t => {
  const acks = []
  const { send } = await fixture(t, env, {
    pendingUsage() { throw new SyntaxError('stored payload') },
    acknowledgeUsage(ids) { acks.push(ids); if (ids.includes(secondId)) throw new Error('db failed') },
  })
  const ack = (body, key = keys.usage) => send('POST', '/internal/model-usage/ack', key, body)
  await expectError(await send('GET', '/internal/model-usage', keys.usage), 503, 'storage_unavailable')
  for (const invalid of ['{', 'null', '{}', [42], [id.replaceAll('-', 'a')], [id.toUpperCase()], Array(51).fill(id)]) {
    await expectError(await ack(invalid), 400, 'invalid_request')
  }
  await expectError(await ack([id], 'q'.repeat(32)), 401, 'unauthorized')
  await expectError(await ack([id], keys.status), 403, 'forbidden')
  await expectError(await ack('[]' + ' '.repeat(4095)), 413, 'payload_too_large')
  assert.deepEqual(acks, [])
  for (const accepted of ['[]' + ' '.repeat(4094), [id, id], [id]]) {
    const res = await ack(accepted)
    assert.equal(res.status, 204)
    assert.equal(res.headers.get('cache-control'), 'no-store')
    assert.equal(await res.text(), '')
  }
  assert.deepEqual(acks, [[], [id, id], [id]])
  await expectError(await ack([secondId]), 503, 'storage_unavailable')
})

test('ACK rolls back the first delete when a trigger prevents the second, and succeeds on retry', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'folio-ack-'))
  openUsage(dir)
  const db = new DatabaseSync(join(dir, 'model-usage.sqlite'))
  t.after(async () => { db.close(); closeUsage(); await rm(dir, { recursive: true, force: true }) })
  const insert = db.prepare('INSERT INTO outbox VALUES (?, ?)')
  insert.run(id, '{"outcome":"started"}')
  insert.run(secondId, '{"outcome":"ok"}')
  db.exec(`CREATE TRIGGER fixture_fail BEFORE DELETE ON outbox WHEN OLD.event_id = '${secondId}'
    BEGIN SELECT RAISE(ABORT, 'fixture busy'); END;`)
  const { send } = await fixture(t, env, { pendingUsage, acknowledgeUsage })
  const ack = () => send('POST', '/internal/model-usage/ack', keys.usage, [id, secondId])
  await expectError(await ack(), 503, 'storage_unavailable')
  assert.deepEqual((await (await send('GET', '/internal/model-usage', keys.usage)).json()).map(row => row.event_id), [id, secondId])
  db.exec('DROP TRIGGER fixture_fail')
  assert.equal((await ack()).status, 204)
  assert.deepEqual(pendingUsage(), [])
  assert.equal((await ack()).status, 204)
})

test('producer and count admission are independent and return permits after errors and disconnect', async t => {
  const started = Promise.withResolvers(), finish = Promise.withResolvers()
  const countStarted = Promise.withResolvers(), countFinish = Promise.withResolvers()
  const streamClosed = Promise.withResolvers()
  const { send, reads, deps } = await fixture(t, { ...env, FOLIO_AGENT_MAX_PRODUCER_REQUESTS: '1' }, {
    async growth() { started.resolve(); await finish.promise; return {} },
    async count(_req, res) {
      countStarted.resolve()
      await countFinish.promise
      res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"input_tokens":1}')
    },
    async workbench(_req, res) {
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson' }).flushHeaders()
      await once(res, 'close')
      streamClosed.resolve()
    },
    async media() { throw new Error('fixture') },
  })
  const held = send('POST', '/internal/growth', keys.producer, {})
  await started.promise
  try {
    const count = reads()
    const route = '/internal/editor/' + id + '/1/1/planning'
    await expectError(await send('POST', route, keys.producer, {}), 429, 'busy')
    assert.equal(reads(), count)
    assert.deepEqual(deps.counters.snapshot(), { planning: 0, research: 0, configuration: 0 })
    assert.equal((await send('GET', '/internal/status', keys.status)).status, 200)
    assert.equal((await send('GET', '/internal/model-usage', keys.usage)).status, 200)
    const counting = send('POST', countPath, keys.producer, {})
    await countStarted.promise
    await expectError(await send('POST', countPath, keys.producer, {}), 429, 'busy')
    countFinish.resolve()
    assert.equal((await counting).status, 200)
  } finally {
    finish.resolve()
    countFinish.resolve()
  }
  assert.equal((await held).status, 200)
  await expectError(await send('POST', '/internal/media', keys.producer, {}), 503, 'unavailable')
  await expectError(await send('POST', '/internal/media', keys.producer, ' '.repeat(4097)), 413, 'payload_too_large')
  const abort = new AbortController()
  const running = await send('POST', '/internal/workbench/runs/' + id, keys.producer, {}, undefined, { signal: abort.signal })
  assert.equal(running.status, 200)
  await expectError(await send('POST', '/internal/growth', keys.producer, {}), 429, 'busy')
  abort.abort()
  await streamClosed.promise
  assert.equal((await send('POST', '/internal/growth', keys.producer, {})).status, 200)
})

test('count endpoint validates JSON and routes a current-key self-client on the actual ephemeral port', async t => {
  const inputs = []
  const statuses = []
  const saved = process.env.RESEARCH_OPENAI_API_KEY
  process.env.RESEARCH_OPENAI_API_KEY = 'fixture-upstream'
  t.after(() => saved === undefined ? delete process.env.RESEARCH_OPENAI_API_KEY : process.env.RESEARCH_OPENAI_API_KEY = saved)
  const { server, send } = await fixture(t, env, { count: (req, res) => countVisionInput(req, res, async (uri, options) => {
    inputs.push({ uri, options })
    switch (statuses.shift()) {
      case 503: return new Response(null, { status: 503 })
      case 'invalid': return Response.json({ input_tokens: 1.5 })
      default: return Response.json({ input_tokens: 27 })
    }
  }) })
  const input = { model: 'vision-v1', input: [{ role: 'user', content: [
    { type: 'input_text', text: 'fixture' }, { type: 'input_image', image_url: 'data:image/jpeg;base64,AAAA' },
  ] }] }
  for (const bad of ['{', 'null', { ...input, model: 'other/model' }, { ...input, input: [input.input[0], input.input[0]] },
    { ...input, input: [{ ...input.input[0], content: Array(13).fill(input.input[0].content[0]) }] },
    { ...input, input: [{ ...input.input[0], content: [{ type: 'input_image', image_url: 'https://example.invalid' }] }] }]) {
    await expectError(await send('POST', countPath, keys.producer, bad), 400, 'invalid_request')
  }
  await expectError(await send('POST', countPath, keys.producer, ' '.repeat(4_000_001)), 413, 'payload_too_large')
  assert.equal(inputs.length, 0)
  assert.deepEqual(await (await send('POST', countPath, previous.producer, input)).json(), { input_tokens: 27 })
  const client = createVisionCountClient(server.address(), keys.producer, async (uri, init) => {
    assert.notEqual(server.address().port, 4312)
    assert.equal(new URL(uri).port, String(server.address().port))
    assert.deepEqual(init.headers, { 'X-Folio-Agent-Token': keys.producer, 'Content-Type': 'application/json' })
    return fetch(uri, init)
  })
  assert.equal(await client(JSON.stringify(input)), 27)
  assert.deepEqual(inputs[1].options.headers, { Authorization: 'Bearer fixture-upstream', 'Content-Type': 'application/json' })
  for (const caseValue of [503, 'invalid']) {
    statuses.push(caseValue)
    await expectError(await send('POST', countPath, keys.producer, input), 503, 'unavailable')
  }
})
