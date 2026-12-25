import assert from 'node:assert/strict'
import test from 'node:test'
import { createServer } from 'vite'
import { fileURLToPath } from 'node:url'
import { copyCounter } from '../src/features/analytics/umami.server.ts'

async function analytics(t) {
  const vite = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), configFile: false,
    server: { middlewareMode: true, hmr: false, ws: false, watch: null }, optimizeDeps: { noDiscovery: true } })
  t.after(() => vite.close())
  return vite.ssrLoadModule('/src/features/analytics/events.ts')
}

test('reading statistics start enabled and preserve a browser opt-out', async t => {
  const { choose, consent } = await analytics(t)
  const values = new Map()
  const storage = {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key),
  }
  for (const [key, value] of Object.entries({ localStorage: storage, sessionStorage: storage, window: new EventTarget() })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, value })
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous)
      else delete globalThis[key]
    })
  }
  const first = consent()
  assert.ok(Number.isFinite(Date.parse(first)))
  assert.equal(consent(), first)
  storage.setItem('folio.analytics.anonymous', 'browser-id')
  choose(false)
  assert.equal(consent(), '')
  assert.equal(consent(), '')
  assert.equal(storage.getItem('folio.analytics.anonymous'), null)
  choose(true)
  assert.ok(Number.isFinite(Date.parse(consent())))
})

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

test('localized analytics routes retain enumerated origin IDs without private suffixes', async t => {
  const { analyticsPage } = await analytics(t)
  const original = analyticsPage('/story/last-ferry')
  assert.deepEqual(analyticsPage('/en/anime/tidepost/chapter/last-ferry?q=%E7%A7%98%E5%AF%86#passage-example'), original)
  assert.deepEqual(original, { page_type: 'chapter', work_id: 'tidepost', content_id: 'last-ferry' })
  assert.deepEqual(analyticsPage('/zh/account?email=fixture#private'), { page_type: 'me', work_id: '', content_id: '' })
  for (const locale of ['ja', 'ko']) {
    assert.deepEqual(analyticsPage('/' + locale + '/works?session=private#reading-1'), analyticsPage('/works'))
  }
  assert.equal(analyticsPage('/xx/works'), undefined)
})

test('campaign and source are public labels with explicit precedence', async t => {
  const { acquisition } = await analytics(t)
  const read = (q, host = 'tieba.baidu.com') => acquisition(q, 'https://' + host, 'reader.example')
  assert.deepEqual(read(''), { source: 'tieba', medium: 'social', campaign: '' })
  assert.equal(read('', 'mp.weixin.qq.com').source, 'wechat')
  assert.equal(read('', 'bbs.nga.cn').source, 'nga')
  assert.equal(read('', 'badbaidu.com').source, 'referral')
  assert.deepEqual(read('?utm_source=douyin&utm_campaign=%20Kusuriya-EP12', 'baidu.com'),
    { source: 'douyin', medium: 'social', campaign: 'kusuriya-ep12' })
  assert.equal(read('?utm_source=xiaohongshu').source, 'xiaohongshu')
  for (const bad of ['12345678901', 'private-note', 'a%40mail.example', 'first-readers&utm_campaign=xhs-profile', crypto.randomUUID()])
    assert.equal(read('?utm_campaign=' + bad).campaign, '')
})
