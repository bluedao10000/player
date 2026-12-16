import assert from 'node:assert/strict'
import test from 'node:test'
import { choose, consent } from '../src/features/analytics/events.ts'
import { copyCounter } from '../src/features/analytics/umami.server.ts'

test('reading statistics start enabled and preserve a browser opt-out', (t) => {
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

test('pack landing forwards only a valid UUID and keeps guest attribution until opt-out', async t => {
  const { createServer } = await import('vite')
  const vite = await createServer({
    root: new URL('..', import.meta.url).pathname, configFile: false,
    define: { 'import.meta.env.VITE_FOLIO_ANALYTICS': '"1"' },
    server: { middlewareMode: true, ws: false, watch: null }, optimizeDeps: { noDiscovery: true },
  })
  t.after(() => vite.close())
  const analytics = await vite.ssrLoadModule('/src/features/analytics/events.ts')
  const pack = crypto.randomUUID()
  const storage = () => {
    const map = new Map()
    return { getItem: k => map.get(k) ?? null, setItem: (k, v) => map.set(k, v), removeItem: k => map.delete(k) }
  }
  const location = { pathname: '/work/tidepost', search: '?utm_content=' + pack.toUpperCase() + '&prompt=private' }
  const events = []
  for (const [key, value] of Object.entries({
    location, localStorage: storage(), sessionStorage: storage(), window: new EventTarget(),
    document: { referrer: '' }, innerWidth: 800, history: {},
  })) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, value })
    t.after(() => old ? Object.defineProperty(globalThis, key, old) : delete globalThis[key])
  }
  t.mock.method(globalThis, 'fetch', async (_, { body }) => {
    events.push(JSON.parse(body))
    return new Response(null, { status: 204 })
  })
  for (const query of ['?utm_content=invalid', '?utm_content=' + pack + '&utm_content=' + pack])
    assert.equal(analytics.landingPack(query), undefined)
  analytics.view(location.pathname)
  assert.equal(events[0].utm_content, pack)
  assert.equal(events[1].utm_content, undefined)
  assert.ok(!JSON.stringify(events).includes('private'))
  location.search = ''
  analytics.view('/')
  assert.deepEqual(analytics.packHeaders(), { 'X-Pack-Visit': pack + '/' + events[0].anonymous_id })
  location.search = '?utm_source=folio&utm_medium=share&utm_campaign=roleplay-card&session=private'
  analytics.view(location.pathname)
  analytics.track('chat_reply')
  analytics.track('chat_reply')
  assert.equal(events.filter(e => e.event_name === 'share_landing').length, 1)
  assert.equal(events.filter(e => e.event_name === 'share_first_turn').length, 1)
  assert.equal(events.at(-1).source, events[0].source)
  assert.ok(!JSON.stringify(events).includes('private'))
  analytics.choose(false)
  const count = events.length
  analytics.track('share_card_preview')
  assert.equal(events.length, count)
  assert.deepEqual(analytics.packHeaders(), {})
})

test('campaign and source are public labels with explicit precedence', async () => {
  const { acquisition } = await import('../src/features/analytics/events.ts')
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
