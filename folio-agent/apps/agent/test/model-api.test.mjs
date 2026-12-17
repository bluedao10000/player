import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { modelJSON, closeUsage, openUsage, pendingUsage, imageConfig } from '../src/model-api.ts'
import { mediaProviderFailure } from '../src/media-provider-error.ts'
import { settings } from './media-fixture.mjs'

const arkBase = 'https://ark.cn-beijing.volces.com/api/v3'

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'folio-usage-'))
  t.after(async () => { closeUsage(); await rm(dir, { recursive: true, force: true }) })
  openUsage(dir)
  settings(t, { ARK_API_KEY: 'mock-key', EPISODE_CALL_BUDGET: undefined })
}

test('image generation binds the Ark key to the fixed provider endpoint', async t => {
  settings(t, { ARK_API_KEY: undefined })
  assert.throws(() => imageConfig('frozen-model'), /ARK_API_KEY/)
  process.env.ARK_API_KEY = 'mock-key'
  const config = imageConfig('frozen-model')
  assert.equal(config.base, arkBase)
  assert.equal(config.model, 'frozen-model')
  await assert.rejects(modelJSON({ ...config, subject: 'media:test', operation: 'generate' },
    'https://other.example/images/generations', { headers: { Authorization: 'Bearer ' + config.key } }), /官方端点/)
})

test('media HTTP errors retain actionable diagnostics without echoing private input', async () => {
  const failure = (status, error) => mediaProviderFailure(new Response(null, {
    status, headers: { 'x-request-id': 'req_test' },
  }), error, 'https://ark.cn-beijing.volces.com/api/v3/images/generations', 'frozen-model')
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

test('Ark per-image failures retain provider usage and log ID without counting failed outputs', async t => {
  await fixture(t)
  const error = { code: 'OutputImageSensitiveContentDetected', message: 'private-provider-message' }
  const responses = [
    { data: [{ error }], usage: { input_images: 1, output_tokens: 0, total_tokens: 0 } },
    { data: [{ error }, { b64_json: 'successful-pixels' }], usage: { generated_images: 1, total_tokens: 32 } },
    { data: [{ b64_json: 'successful-pixels' }], usage: { generated_images: 1 } },
  ]
  let sent = 0
  t.mock.method(globalThis, 'fetch', async () => Response.json(responses[sent++], { headers: { 'x-tt-logid': 'ark-log-' + sent } }))
  const send = () => modelJSON({ ...imageConfig('frozen-model'), subject: 'media:1:r1:generate:a1', operation: 'generate' },
    arkBase + '/images/generations', { method: 'POST' })
  for (const id of ['ark-log-1', 'ark-log-2']) {
    await assert.rejects(send(), e => e.detail.status === 200 && e.detail.code === error.code && e.detail.request_id === id)
  }
  await send()
  const records = pendingUsage().map(r => r.event).filter(e => e.finished)
  assert.deepEqual(records.map(e => [e.outcome, e.status, e.images, e.request, e.usage]), [
    ['provider_error', 200, 0, 'ark-log-1', responses[0].usage],
    ['provider_error', 200, 1, 'ark-log-2', responses[1].usage],
    ['ok', 200, 1, 'ark-log-3', responses[2].usage],
  ])
  assert.doesNotMatch(JSON.stringify(records), /successful-pixels|private-provider-message|mock-key/)
})

test('required budget blocks unfunded calls and settles bounded vision usage independently', async t => {
  await fixture(t)
  const budget = 'http://127.0.0.1:14328'
  settings(t, { EPISODE_CALL_BUDGET: 'required', EPISODE_BUDGET_URL: budget })
  const meta = { purpose: 'vision', subject: 'media:3:r1:review:a1', operation: 'review', account: 'test',
    base: 'https://vision.example', model: 'model' }
  const calls = []
  let admitted = false, settle = true
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const body = JSON.parse(init.body)
    calls.push([url, body])
    if (url === budget + '/reserve') return Response.json('fixture-owner', { status: admitted ? 200 : 403 })
    if (url === budget + '/settle') return Response.json({}, { status: settle ? 200 : 503 })
    assert.equal(url, meta.base + '/responses')
    assert.equal(body.max_output_tokens, 1024)
    return Response.json({ usage: { input_tokens: 20, output_tokens: 5, private: 'secret' } })
  })
  const run = () => modelJSON(meta, meta.base + '/responses', { method: 'POST', body: '{"input":"private"}' })
  await assert.rejects(run(), /预算未获预留/)
  assert.equal(calls.length, 1)
  assert.deepEqual(pendingUsage(), [])
  admitted = true
  await run()
  const reserve = calls[1][1]
  assert.deepEqual(reserve, { call: reserve.call, subject: meta.subject, step: 'review', allowance: 16000 })
  assert.deepEqual(calls[3][1], { owner: 'fixture-owner', call: reserve.call, tokens: 25 })
  settle = false
  await assert.rejects(run(), /结算失败/)
  const events = pendingUsage().map(row => row.event)
  assert.deepEqual(events.map(e => e.outcome), ['started', 'ok', 'started', 'ok'])
  assert.deepEqual(events[3].usage, { input_tokens: 20, output_tokens: 5 })
  assert.doesNotMatch(JSON.stringify(events), /private|secret/)
})

test('lost responses stay unknown and HTTP failures preserve retry diagnostics', async t => {
  await fixture(t)
  const config = imageConfig('frozen-model')
  const meta = { ...config, operation: 'generate', subject: 'media:4:r1:generate:a1' }
  const run = () => modelJSON(meta, arkBase + '/images/generations', { method: 'POST' })
  const mock = t.mock.method(globalThis, 'fetch', async () => { throw new Error('disconnected') })
  await assert.rejects(run(), /disconnected/)
  mock.mock.restore()
  t.mock.method(globalThis, 'fetch', async () => Response.json({ error: { message: 'private input' } }, { status: 429 }))
  await assert.rejects(run(), e => e.detail.status === 429 && e.detail.action === 'retry')
  const rows = pendingUsage()
  assert.deepEqual(rows.map(r => r.event.outcome), ['started', 'unknown', 'started', 'http_error'])
  assert.equal(rows[0].event.id, rows[1].event.id)
  assert.notEqual(rows[0].event_id, rows[1].event_id)
  assert.doesNotMatch(JSON.stringify(rows), /private input|mock-key/)
})
