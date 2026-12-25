import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import sharp from 'sharp'
import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context'
import { createModels } from '@earendil-works/pi-ai/models'
import { createRegistry, Harness } from '@earendil-works/pi-durable'
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node'
import { openUsage, closeUsage, pendingUsage, acknowledgeUsage } from '../src/model-api.ts'
import { mediaJob, settings } from './media-fixture.mjs'

const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const ark = 'https://ark.cn-beijing.volces.com/api/v3/images/generations'
const vision = 'https://api.deepseek.com/responses'
const referenceAPI = 'https://reference.example'

async function checkRenditions(results, sha, slot, portrait = false) {
  const sizes = portrait ? { phone: [400, 400], desktop: [640, 640], thumbnail: [240, 240] }
    : { phone: [480, 320], desktop: [768, 432], thumbnail: [240, 160] }
  assert.deepEqual(results.map(r => r.kind).sort(), ['desktop', 'phone', 'thumbnail'])
  for (const r of results) {
    const bytes = Buffer.from(r.body, 'base64')
    assert.equal(hash(bytes), r.sha)
    assert.equal(r.mime, 'image/webp')
    assert.ok(bytes.length <= 1_200_000)
    const meta = await sharp(bytes).metadata()
    assert.equal(meta.format, 'webp')
    assert.deepEqual([meta.width, meta.height], sizes[r.kind])
    assert.deepEqual([r.width, r.height], sizes[r.kind])
    assert.deepEqual(r.metadata, {
      Label: '1', ContentProducer: '火山引擎方舟 Seedream', ProduceID: 'log-' + slot,
      ReservedCode1: sha, ContentPropagator: 'Folio 时光',
      PropagateID: 'folio-' + slot + '-1-' + r.kind, ReservedCode2: '',
    })
    assert.ok(meta.xmp.includes(Buffer.from('<TC260:AIGC>' + JSON.stringify(r.metadata) + '</TC260:AIGC>')))
    const badge = await sharp(bytes).extract({ left: r.width - 132, top: r.height - 26, width: 132, height: 26 })
      .removeAlpha().raw().toBuffer()
    assert.equal(hash(badge), r.badge_sha)
    let light = 0, dark = 0
    for (let i = 0; i < badge.length; i += 3) {
      const pixel = badge.subarray(i, i + 3)
      if (pixel.every(v => v >= 220)) light++
      if (pixel.every(v => v <= 42)) dark++
    }
    assert.ok(light >= 40 && dark >= 1200)
  }
}

test('companion reference, generation and five-field review survive polling and restart', { timeout: 30000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'folio-media-'))
  settings(t, {
    FOLIO_MEDIA_DIR: dir, ARK_API_KEY: 'fixture-ark', ARK_ACCOUNT: 'test-account', EPISODE_CALL_BUDGET: undefined,
    VISION_AI_PROVIDER: 'deepseek', VISION_AI_BASE_URL: undefined, DEEPSEEK_API_KEY: 'fixture-vision',
    VISION_AI_MODEL: 'first-vision', VISION_AI_SECOND_MODEL: 'second-vision', COMPANION_MEDIA_REFERENCE_API: referenceAPI,
  })
  const { mediaExtension, mediaStatus } = await import('../src/media.ts')
  const registry = createRegistry()
  registry.install(mediaExtension)
  let harness
  async function restart() {
    await harness?.close(ctx)
    openUsage(dir)
    harness = await Harness.open(await openNodeSqliteStorage(join(dir, 'agent.sqlite')), { registry, models: createModels() }, ctx)
    harness.resume()
  }
  t.after(async () => {
    await harness?.close(ctx)
    closeUsage()
    await rm(dir, { recursive: true, force: true })
  })
  await restart()
  const run = async job => {
    for (let attempt = 0; attempt < 200; attempt++) {
      const response = await mediaStatus(harness, job)
      if (response.state !== 'running') return response
      await new Promise(resolve => setTimeout(resolve, 15))
    }
    throw Error('image job timed out')
  }
  const base = sharp({ create: { width: 768, height: 512, channels: 3, background: '#28a' } })
  const pixels = await base.png().toBuffer()
  const reference = await base.webp().toBuffer()
  const digest = hash(reference)
  const job = mediaJob(42, 'scene', [{ asset_id: digest, public_sha: digest, image: '/art/companion/' + digest + '.webp' }])
  const portrait = mediaJob(43, 'portrait')
  const generated = [], reviewed = []
  let response = 'pass'
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(init.redirect, 'error')
    if (String(url) === referenceAPI + '/api/v1/reader/companion-art/' + digest + '/desktop') {
      return new Response(reference, { headers: { 'content-type': 'image/webp' } })
    }
    const payload = JSON.parse(init.body)
    const headers = new Headers(init.headers)
    if (url === ark) {
      const slot = [42, 43, 44, 47][generated.length]
      assert.equal(headers.get('Authorization'), 'Bearer fixture-ark')
      assert.equal(headers.get('Idempotency-Key'), 'companion-' + slot + '-1-r1-' + job.referenceSHA)
      generated.push(payload)
      if (response === 'urlOnly') return Response.json({ data: [{ url: 'https://untrusted.example/file.png' }] })
      return Response.json({ model: 'actual-model', usage: { generated_images: 1, total_tokens: 23 },
        data: [{ b64_json: pixels.toString('base64') }],
      }, { headers: { 'x-tt-logid': 'log-' + slot } })
    }
    assert.equal(url, vision)
    assert.equal(headers.get('Authorization'), 'Bearer fixture-vision')
    reviewed.push(payload)
    if (response === 'busy') return Response.json({ error: { message: 'private text' } }, { status: 429 })
    const violations = response === 'pass' ? [] : [{ field: 'identity', detail: '面部存疑' }]
    const text = JSON.stringify({ violations, reason: '核对完成', focus: 40 })
    return Response.json({ output: [{ content: [{ text }] }], usage: { input_tokens: 54, output_tokens: 23 } })
  })

  assert.deepEqual(await run({ ...job, step: 'reference' }), { state: 'done', result: { reference_sha: job.referenceSHA } })
  const first = await run(job)
  assert.equal(first.state, 'done', first.error)
  assert.equal(first.result.sha, hash(pixels))
  assert.equal(first.result.reference_sha, job.referenceSHA)
  assert.equal(first.result.receipt.request, 'log-42')
  assert.equal(first.result.receipt.account, 'test-account')
  assert.deepEqual(await readFile(join(dir, first.result.image)), pixels)
  assert.equal(generated[0].model, job.art.imageModel)
  assert.equal(generated[0].size, '2K')
  assert.equal(generated[0].output_format, 'png')
  assert.equal(generated[0].response_format, 'b64_json')
  assert.equal(generated[0].watermark, true)
  assert.equal(generated[0].image, 'data:image/webp;base64,' + reference.toString('base64'))
  await restart()
  assert.deepEqual(await run(job), first)
  assert.equal(generated.length, 1)

  const review = { ...job, step: 'review', reviewVersion: 3 }
  const passed = await run(review)
  assert.equal(passed.state, 'done', passed.error)
  assert.equal(passed.result.decision, 'pass')
  assert.deepEqual(passed.result.checks, { identity: true, scene: true, anatomy: true, clean: true, crop: true })
  assert.equal(reviewed[0].input[0].content.filter(v => v.type === 'input_image').length, 3)
  await checkRenditions(passed.result.renditions, first.result.sha, 42)
  await restart()
  assert.deepEqual(await run(review), passed)
  assert.equal(reviewed.length, 1)
  const batch = pendingUsage()
  assert.deepEqual(batch.map(r => [r.event.subject, r.event.outcome]), [
    ['media:42:r1:generate:a1', 'started'], ['media:42:r1:generate:a1', 'ok'],
    ['media:42:r1:review:a1', 'started'], ['media:42:r1:review:a1', 'ok'],
  ])
  assert.doesNotMatch(JSON.stringify(batch), /fixture-ark|fixture-vision|base64|雨中亮起/)
  acknowledgeUsage(batch.map(r => r.event_id))
  assert.deepEqual(pendingUsage(), [])

  assert.equal((await run(portrait)).state, 'done')
  assert.equal(generated[1].image, undefined)
  response = 'busy'
  const portraitReview = { ...portrait, step: 'review', reviewVersion: 2 }
  const busy = await run(portraitReview)
  assert.equal(busy.state, 'failed')
  assert.equal(busy.result.provider_error.action, 'retry')
  assert.equal(busy.result.provider_error.status, 429)
  assert.doesNotMatch(JSON.stringify(busy), /private text/)
  response = 'pass'
  const retried = await run({ ...portraitReview, attempt: 2 })
  assert.equal(retried.result.decision, 'pass')
  await checkRenditions(retried.result.renditions, hash(pixels), 43, true)
  assert.equal(generated.length, 2)

  const other = mediaJob(44)
  assert.equal((await run(other)).state, 'done')
  response = 'redraw'
  const rejected = await run({ ...other, step: 'review', reviewVersion: 3 })
  assert.equal(rejected.result.decision, 'redraw')
  assert.equal(rejected.result.checks.identity, false)
  assert.equal(rejected.result.renditions, undefined)
  assert.deepEqual(reviewed.slice(-2).map(r => r.model), ['first-vision', 'second-vision'])

  // A request written before a worker crash cannot be silently charged again.
  await writeFile(join(dir, 'companion-45-1-r1.png.requested'), 'unknown')
  assert.equal((await run(mediaJob(45))).state, 'failed')
  assert.equal(generated.length, 3)
  await writeFile(join(dir, 'companion-reference-' + digest + '.webp'), 'wrong bytes')
  const badRef = mediaJob(46, 'scene', [{ public_sha: digest, image: 'local' }])
  assert.match((await run({ ...badRef, step: 'reference' })).error, /字节不合规/)
  response = 'urlOnly'
  const missing = await run(mediaJob(47))
  assert.equal(missing.state, 'failed')
  assert.match(missing.error, /可核验原图/)
  assert.equal(generated.length, 4)
})
