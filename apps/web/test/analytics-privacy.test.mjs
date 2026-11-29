import assert from 'node:assert/strict'
import test from 'node:test'
import { copyCounter } from '../src/features/analytics/umami.server.ts'

test('optional Umami counter strips identities and private request context', async (t) => {
  const previous = [
    process.env.FOLIO_UMAMI_ORIGIN,
    process.env.FOLIO_UMAMI_WEBSITE,
  ]
  t.after(() => {
    for (const [index, key] of [
      'FOLIO_UMAMI_ORIGIN',
      'FOLIO_UMAMI_WEBSITE',
    ].entries()) {
      if (previous[index] === undefined) delete process.env[key]
      else process.env[key] = previous[index]
    }
  })
  process.env.FOLIO_UMAMI_ORIGIN = 'https://metrics.example.invalid'
  process.env.FOLIO_UMAMI_WEBSITE = 'fixture'
  const send = t.mock.method(
    globalThis,
    'fetch',
    async () => new Response(null, { status: 204 }),
  )
  copyCounter(
    JSON.stringify({
      event_name: 'chapter_view',
      page_type: 'chapter',
      source: 'direct',
      anonymous_id: 'private',
      user_id: 'private',
      session_id: 'private',
      email: 'private',
      token: 'private',
      referrer: 'private',
    }),
  )
  const [url, options] = send.mock.calls[0].arguments
  assert.equal(url.href, 'https://metrics.example.invalid/api/send')
  assert.deepEqual(JSON.parse(options.body), {
    type: 'event',
    payload: {
      website: 'fixture',
      hostname: 'www.folio.example',
      url: '/chapter',
      name: 'chapter_view',
      data: { source: 'direct' },
    },
  })
  assert.deepEqual(Object.keys(options.headers).sort(), [
    'Content-Type',
    'User-Agent',
  ])
  delete process.env.FOLIO_UMAMI_WEBSITE
  copyCounter('{}')
  assert.equal(send.mock.callCount(), 1)
})
