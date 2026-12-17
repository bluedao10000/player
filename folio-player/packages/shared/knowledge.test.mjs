import assert from 'node:assert/strict'
import { test } from 'node:test'
import { getWorld } from './knowledge.ts'

test('knowledge reads use the configured server origin, but always stay same-origin in the browser', async (t) => {
  const old = process.env.KNOWLEDGE_API_URL
  t.after(() => {
    if (old === undefined) delete process.env.KNOWLEDGE_API_URL
    else process.env.KNOWLEDGE_API_URL = old
    delete globalThis.window
  })
  const fetch = t.mock.method(globalThis, 'fetch', () => Response.json({ items: [], next_cursor: null }))
  delete process.env.KNOWLEDGE_API_URL
  await getWorld('test')
  process.env.KNOWLEDGE_API_URL = 'http://fixture.invalid:9123'
  await getWorld('test')
  globalThis.window = { location: { origin: 'https://reader.invalid' } }
  await getWorld('test')
  assert.deepEqual(fetch.mock.calls.map(({ arguments: [url] }) => url.origin), [
    'http://127.0.0.1:4321', 'http://fixture.invalid:9123', 'https://reader.invalid',
  ])
})

test('only scoped exploration operations are proxied', async () => {
  const { explorationRequestAllowed, explorationUpstream } = await import('./exploration.ts')
  const id = '789afacd-54ad-4015-b64b-467bd9a1d711'
  const route = 'exploration/bebop'
  assert.equal(explorationRequestAllowed(route + '/turns/' + id, false), true)
  assert.equal(explorationRequestAllowed(route + '/unknown', true), false)
  const result = explorationUpstream(route, 'http://localhost/?session=' + id + '&reader=other', 'http://example.test')
  assert.equal(result.search, '?session=' + id)
})
