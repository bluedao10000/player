import assert from 'node:assert/strict'
import test from 'node:test'
import worker from './worker.mjs'

test('the exact public PDF path supports browser preview and byte ranges', async () => {
  const url = 'https://img.folio.example/pdf/folio-app.pdf'
  const key = 'published/v1/pdf/folio-app.pdf'
  const body = '%PDF-test'
  const metadata = { size: body.length, httpEtag: '"pdf"' }
  const env = { PUBLISHED: {
    head: async name => { assert.equal(name, key); return metadata },
    get: async (name, options) => {
      assert.equal(name, key)
      const { offset = 0, length = body.length } = options?.range ?? {}
      return { ...metadata, body: body.slice(offset, offset + length) }
    },
  } }
  const read = init => worker.fetch(new Request(url, init), env, {})
  const full = await read()
  assert.equal(full.headers.get('content-type'), 'application/pdf')
  assert.equal(full.headers.get('content-disposition'), 'inline; filename="folio-app.pdf"')
  assert.equal(await full.text(), body)
  const head = await read({ method: 'HEAD' })
  assert.equal(head.headers.get('content-length'), String(body.length))
  assert.equal(await head.text(), '')
  const range = await read({ headers: { Range: 'bytes=0-3' } })
  assert.equal(range.status, 206)
  assert.equal(range.headers.get('content-range'), 'bytes 0-3/' + body.length)
  assert.equal(await range.text(), '%PDF')
  assert.equal(await (await read({ headers: { Range: 'bytes=-4' } })).text(), 'test')
  assert.equal((await read({ headers: { Range: 'bytes=100-' } })).status, 416)
  assert.equal((await read({ headers: { Range: 'bytes=0-3', 'If-Range': '"old"' } })).status, 200)
  assert.equal((await read({ headers: { 'If-None-Match': 'W/"pdf"' } })).status, 304)
  assert.equal((await read({ method: 'POST' })).status, 405)
})

test('published variants are cached, with originals and restricted requests passed through', async () => {
  const base = 'https://img.folio.example/i/' + 'a'.repeat(64)
  const variant = base + '?format=webp&w=360'
  let cached
  globalThis.caches = { default: {
    match: async () => cached?.clone(),
    put: async (_key, response) => { cached = response },
  } }
  const fetches = []
  globalThis.fetch = async request => {
    fetches.push(request.url)
    if (request.url === variant && !request.headers.has('range'))
      return new Response(null, { status: 429 })
    return new Response('original')
  }
  const data = {
    size: 4,
    httpEtag: '"test"',
    body: 'webp',
  }
  let enabled = false
  const read = async key => {
    assert.equal(key, 'published/v1/' + 'a'.repeat(64) + '-w360.webp')
    return enabled ? data : null
  }
  const env = { PUBLISHED: { head: read, get: read } }
  const ctx = { waitUntil: () => {} }
  const request = (url, init) => worker.fetch(new Request(url, init), env, ctx)
  const missing = await request(variant)
  assert.equal(await missing.text(), 'original')
  assert.equal(missing.headers.get('cache-control'), 'private, no-store')
  assert.deepEqual(fetches, [variant, base])
  assert.equal(fetches.at(-1), base)
  enabled = true
  const first = await request(variant)
  assert.equal(first.headers.get('x-folio-image'), 'r2-MISS')
  assert.equal(await first.text(), 'webp')
  const hit = await request(variant, { method: 'HEAD' })
  assert.equal(hit.headers.get('x-folio-image'), 'r2-HIT')
  assert.equal(await hit.text(), '')
  assert.equal((await request(variant, { headers: { 'If-None-Match': 'W/"test"' } })).status, 304)
  for (const url of [base, variant + '&sig=present', variant + '&q=82']) {
    assert.equal(await (await request(url)).text(), 'original')
    assert.equal(fetches.at(-1), url)
  }
  assert.equal(await (await request(variant, { headers: { Range: 'bytes=0-1' } })).text(), 'original')
})
