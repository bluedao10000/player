import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import sharp from 'sharp'
import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context'
import { createModels } from '@earendil-works/pi-ai/models'
import { createRegistry, Harness } from '@earendil-works/pi-durable'
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node'
import { modelJSON, openUsage, pendingUsage, profile } from '../src/model-api.ts'

const arkBase = 'https://ark.cn-beijing.volces.com/api/v3'
function settings(t, values) {
  for (const [key, value] of Object.entries(values)) {
    const previous = process.env[key]
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
    t.after(() => {
      if (previous === undefined) delete process.env[key]
      else process.env[key] = previous
    })
  }
}

test('Ark image selection keeps explicit direct, gateway and original image settings independent', async t => {
  settings(t, {
    ARK_API_KEY: 'fixture-ark', ARK_IMAGE_MODEL: undefined, ARK_ACCOUNT: undefined,
    MEDIA_AI_MODE: undefined, MEDIA_AI_API_KEY: undefined, MEDIA_AI_BASE_URL: 'https://direct.example/v1',
    ORIGINAL_MEDIA_AI_MODE: undefined, MAGPIE_IMAGE_MODEL: 'vendor/image', MAGPIE_API_KEY: 'fixture-magpie',
  })
  assert.equal(profile('image').base, arkBase)
  assert.equal(profile('image').model, 'doubao-seedream-5-5-261028')
  assert.equal(profile('image').account, 'volcengine-ark')
  process.env.MEDIA_AI_API_KEY = 'fixture-direct'
  assert.equal(profile('image').base, 'https://direct.example/v1')
  process.env.ORIGINAL_MEDIA_AI_MODE = 'ark'
  assert.equal(profile('image', true).base, arkBase)
  process.env.MEDIA_AI_MODE = 'magpie'
  assert.equal(profile('image').model, 'vendor/image')
  const original = profile('image', true)
  assert.equal(original.key, 'fixture-ark')
  await assert.rejects(modelJSON({ ...original, subject: 'media:test', operation: 'edit' },
    'https://other.example/images/generations', { headers: { Authorization: 'Bearer ' + original.key } }), /官方端点/)
  delete process.env.ARK_API_KEY
  assert.throws(() => profile('image', true), /ARK_API_KEY/)
})

test('Seedream renders a reference and edits its exact verified PNG through Pi with usage receipts', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'folio-seedream-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  settings(t, {
    FOLIO_MEDIA_DIR: dir, MEDIA_AI_MODE: 'ark', ARK_API_KEY: 'fixture-ark',
    ARK_IMAGE_MODEL: 'ep-20261203000000-example', ARK_ACCOUNT: 'fixture-account',
    MEDIA_AI_BASE_URL: 'https://unrelated.example/v1', MEDIA_AI_API_KEY: 'other-provider',
  })
  const { mediaExtension, mediaStatus } = await import('../src/media.ts')
  const registry = createRegistry()
  registry.install(mediaExtension)
  openUsage(dir)
  const harness = await Harness.open(await openNodeSqliteStorage(join(dir, 'pi.sqlite')), { registry, models: createModels() }, ctx)
  harness.resume()
  t.after(() => harness.close(ctx))
  const seen = []
  const destinations = []
  let urlOnly = false
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    destinations.push(url)
    assert.equal(url, arkBase + '/images/generations')
    assert.equal(init.redirect, 'error')
    const headers = new Headers(init.headers)
    assert.equal(headers.get('Authorization'), 'Bearer fixture-ark')
    assert.equal(headers.get('Content-Type'), 'application/json')
    assert.ok(headers.get('Idempotency-Key'))
    const payload = JSON.parse(init.body)
    seen.push(payload)
    assert.equal(payload.model, process.env.ARK_IMAGE_MODEL)
    assert.equal(payload.response_format, 'b64_json')
    assert.equal(payload.output_format, 'png')
    assert.equal(payload.watermark, false)
    assert.equal(payload.n, undefined)
    assert.equal(payload.quality, undefined)
    const [width, height] = payload.size.split('x').map(Number)
    const bytes = await sharp({ create: { width, height, channels: 3, background: '#45c' } }).png().toBuffer()
    const usage = { input_images: payload.image ? 1 : 0, generated_images: 1, output_tokens: 6144, total_tokens: 6144 }
    return Response.json({
      model: 'doubao-seedream-5-5-261028', usage,
      data: [urlOnly ? { url: 'https://untrusted.example/image.png' } : { b64_json: bytes.toString('base64') }],
    }, { headers: { 'x-request-id': 'ark-request-' + seen.length } })
  })
  const baseJob = { batch: 'bebop', slot: 1, round: 1, focus: 50, reason: '' }
  async function run(job) {
    for (let i = 0; i < 200; i++) {
      const status = await mediaStatus(harness, { ...baseJob, ...job })
      if (status.state !== 'running') return status
      await new Promise(done => setTimeout(done, 15))
    }
    throw Error('Pi image job timed out')
  }
  const ref = await run({ step: 'reference' })
  assert.equal(ref.state, 'done', JSON.stringify(ref))
  assert.equal(seen[0].image, undefined)
  const bytes = await readFile(join(dir, ref.result.reference))
  assert.equal(seen[0].size, '1024x1536')
  const job = { step: 'generate', referenceSHA: ref.result.reference_sha }
  assert.equal(createHash('sha256').update(bytes).digest('hex'), job.referenceSHA)
  const image = await run(job)
  assert.equal(image.state, 'done', JSON.stringify(image))
  assert.deepEqual(await run(job), image)
  assert.equal(seen.length, 2)
  assert.equal(seen[1].image, 'data:image/png;base64,' + bytes.toString('base64'))
  assert.equal(seen[1].size, '1536x1024')
  assert.ok(await readFile(join(dir, image.result.image)))
  const receipts = pendingUsage().map(r => r.event).filter(e => e.finished)
  assert.deepEqual(receipts.map(e => [e.operation, e.resolved, e.images, e.usage.input_images, e.usage.total_tokens]), [
    ['reference', 'doubao-seedream-5-5-261028', 1, 0, 6144],
    ['edit', 'doubao-seedream-5-5-261028', 1, 1, 6144],
  ])
  assert.ok(receipts.every(e => e.account === 'fixture-account' && e.endpoint === arkBase && e.quality === undefined))
  assert.doesNotMatch(JSON.stringify(receipts), /fixture-ark|data:image\/|Bearer/)
  urlOnly = true
  const missing = await run({ ...job, slot: 2 })
  assert.equal(missing.state, 'failed')
  assert.equal(seen.length, 3)
  assert.deepEqual(destinations, Array(3).fill(arkBase + '/images/generations'))
})

test('Ark per-image failures retain provider usage and log ID without counting failed outputs', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'folio-ark-usage-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  openUsage(dir)
  settings(t, { MEDIA_AI_MODE: 'ark', ARK_API_KEY: 'mock-key' })
  const error = { code: 'OutputImageSensitiveContentDetected', message: 'private-provider-message' }
  const responses = [
    { data: [{ error }], usage: { input_images: 1, output_tokens: 0, total_tokens: 0 } },
    { data: [{ error }, { b64_json: 'successful-pixels' }], usage: { generated_images: 1, total_tokens: 32 } },
    { data: [{ b64_json: 'successful-pixels' }], usage: { generated_images: 1 } },
  ]
  let sent = 0
  t.mock.method(globalThis, 'fetch', async () => Response.json(responses[sent++], { headers: { 'x-tt-logid': 'ark-log-' + sent } }))
  const send = () => modelJSON({ ...profile('image'), subject: 'media:review', operation: 'edit' },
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
