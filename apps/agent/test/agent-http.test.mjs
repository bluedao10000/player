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
import { acknowledgeUsage, closeUsage, openUsage, pendingUsage } from '../src/model-api.ts'
import { mediaJob } from './media-fixture.mjs'

const id = '01234567-89ab-cdef-0123-456789abcdef'
const secondId = '11234567-89ab-cdef-0123-456789abcdef'
const keys = { usage: 'u'.repeat(32), producer: 'p'.repeat(32) }
const previous = { usage: 'U'.repeat(32), producer: 'P'.repeat(32) }
const env = Object.fromEntries(Object.keys(keys).flatMap(scope => {
  const name = 'FOLIO_AGENT_TOKEN_' + scope.toUpperCase()
  return [[name, keys[scope]], [name + '_PREVIOUS', previous[scope]]]
}))
const routeRows = [
  ['GET', '/internal/model-usage', 'usage', 'usage', 200],
  ['POST', '/internal/model-usage/ack', 'usage', 'ack', 204, [id]],
  ['POST', '/internal/media', 'producer', 'media', 200, mediaJob(1)],
]

async function fixture(t, settings = env, overrides = {}) {
  const calls = []
  let reads = 0
  const record = name => (...args) => { calls.push([name, ...args]); return { available: true } }
  const deps = {
    pendingUsage: () => { record('usage')(); return [] },
    acknowledgeUsage: record('ack'),
    media: record('media'),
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
  const send = (method, path, key, payload) => fetch(url + path, {
    method, body: payload === undefined ? undefined : typeof payload === 'string' ? payload : JSON.stringify(payload),
    headers: { ...(key && { 'X-Folio-Agent-Token': key }) },
  })
  return { server, send, calls, reads: () => reads }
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

test('scoped authorization and rotation precede body parsing on every internal route', async t => {
  const { send, calls, reads, server } = await fixture(t)
  const health = await send('GET', '/healthz')
  assert.deepEqual(await health.json(), { service: 'agent', status: 'ok' })
  for (const [method, path, scope, name, status, body] of routeRows) {
    const changed = calls.length
    const readCount = reads()
    const other = scope === 'producer' ? keys.usage : keys.producer
    for (const key of [undefined, 'invalid', 'i'.repeat(32), other, keys[scope] + ',' + keys[scope]]) {
      const expected = key === other ? [403, 'forbidden'] : [401, 'unauthorized']
      await expectError(await send(method, path, key, body), ...expected)
    }
    const duplicate = await raw(server, method, path, { 'x-FoLiO-aGeNt-ToKeN': [keys[scope], keys[scope]] })
    assert.equal(duplicate.status, 401)
    assert.equal(duplicate.headers['cache-control'], 'no-store')
    const emptyQuery = await raw(server, method, path + '?', { 'X-Folio-Agent-Token': keys[scope] })
    assert.equal(emptyQuery.status, 404)
    await expectError(await send(method, path + '/extra', keys[scope], body), 404, 'not_found')
    await expectError(await send(method === 'GET' ? 'POST' : 'GET', path), 404, 'not_found')
    assert.equal(calls.length, changed, name)
    assert.equal(reads(), readCount, name)
    for (const key of [keys[scope], previous[scope]]) {
      const result = await send(method, path, key, body)
      assert.equal(result.status, status, name)
      assert.equal(result.headers.get('cache-control'), 'no-store')
      if (status === 204) assert.equal(await result.text(), '')
      else assert.equal(result.headers.get('content-type'), 'application/json')
    }
    assert.deepEqual(calls.slice(changed).map(([name]) => name), [name, name])
  }
})

test('the HTTP parser retains duplicate credential headers past the default field limit', async t => {
  const { server, calls, reads } = await fixture(t)
  const body = JSON.stringify(mediaJob(1))
  const path = '/internal/media'
  const token = ['X-Folio-Agent-Token', keys.producer]
  const headers = ['Host', 'localhost', 'Content-Length', String(Buffer.byteLength(body)), ...token,
    ...Array.from({ length: 1000 }, () => ['X', '0']).flat()]
  assert.equal((await raw(server, 'POST', path, [...headers, ...token], body)).status, 401)
  assert.equal((await raw(server, 'POST', path, [...headers, 'Padding', 'a'.repeat(20_000)], body)).status, 431)
  assert.equal(calls.length, 0)
  assert.equal(reads(), 0)
  assert.equal((await raw(server, 'POST', path, headers, body)).status, 200)
  assert.equal(calls.length, 1)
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
  await expectError(await ack([id], keys.producer), 403, 'forbidden')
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

test('invalid media jobs cannot launch work or select arbitrary file paths', async t => {
  const { send, calls } = await fixture(t)
  const job = mediaJob(12)
  const post = body => send('POST', '/internal/media', keys.producer, body)
  await expectError(await post(' '.repeat(4097)), 413, 'payload_too_large')
  for (const bad of ['{', 'null', {}, { ...job, batch: '../other' }, { ...job, slot: 1 },
    { ...job, step: 'unknown' }, { ...job, attempt: 2 }, { ...job, referenceSHA: 'b'.repeat(64) },
    ...[{ companionCard: false }, { imageModel: '' }, { brief: '' }, { kind: 'other' },
      { references: [null] }, { references: [{ public_sha: '../file' }] },
      { references: Array(3).fill({ public_sha: 'a'.repeat(64), image: 'test' }) }]
      .map(fields => ({ ...job, art: { ...job.art, ...fields } })),
  ]) await expectError(await post(bad), 400, 'invalid_request')
  assert.deepEqual(calls, [])
})

test('the media concurrency cap leaves usage available and recovers after a failure', async t => {
  const started = Promise.withResolvers(), finish = Promise.withResolvers()
  let fail = true
  const { send, reads } = await fixture(t, { ...env, FOLIO_AGENT_MAX_PRODUCER_REQUESTS: '1' }, {
    async media() {
      started.resolve()
      await finish.promise
      if (fail) throw new Error('private input')
      return { state: 'running' }
    },
  })
  const post = () => send('POST', '/internal/media', keys.producer, mediaJob(1))
  const held = post()
  await started.promise
  try {
    const count = reads()
    await expectError(await post(), 429, 'busy')
    assert.equal(reads(), count)
    assert.equal((await send('GET', '/internal/model-usage', keys.usage)).status, 200)
  } finally {
    finish.resolve()
  }
  await expectError(await held, 503, 'unavailable')
  fail = false
  assert.equal((await post()).status, 200)
})
