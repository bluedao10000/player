import assert from 'node:assert/strict'
import { test } from 'node:test'
import { searchWorks } from './knowledge.ts'

test('knowledge reads use the configured server origin, but always stay same-origin in the browser', async (t) => {
  const old = process.env.KNOWLEDGE_API_URL
  t.after(() => {
    if (old === undefined) delete process.env.KNOWLEDGE_API_URL
    else process.env.KNOWLEDGE_API_URL = old
    delete globalThis.window
  })
  const fetch = t.mock.method(globalThis, 'fetch', () => Response.json({ items: [], next_cursor: null }))
  delete process.env.KNOWLEDGE_API_URL
  await searchWorks('test')
  process.env.KNOWLEDGE_API_URL = 'http://fixture.invalid:9123'
  await searchWorks('test')
  globalThis.window = { location: { origin: 'https://reader.invalid' } }
  await searchWorks('test')
  assert.deepEqual(fetch.mock.calls.map(({ arguments: [url] }) => url.origin), [
    'http://127.0.0.1:4322', 'http://fixture.invalid:9123', 'https://reader.invalid',
  ])
})

test('branch proxy forwards only scoped reader operations and recognized query keys', async () => {
  const { explorationRequestAllowed, explorationUpstream } = await import('./exploration.ts')
  const id='789afacd-54ad-4015-b64b-467bd9a1d711'
  const route='exploration/bebop/branches/'+id
  assert.equal(explorationRequestAllowed(route+'/turns',true),true)
  assert.equal(explorationRequestAllowed(route+'/compare',true),false)
  assert.equal(explorationRequestAllowed(route+'/rollback',false),false)
  assert.equal(explorationRequestAllowed(route+'/unexpected',false),false)
  assert.equal(explorationRequestAllowed('exploration/bebop/branches/not-an-id',false),false)
  const result=explorationUpstream(route+'/compare','http://localhost/?other='+id+'&session='+id+'&reader=other','http://example.test')
  assert.equal(result.searchParams.get('other'),id)
  assert.equal(result.searchParams.get('session'),id)
  assert.equal(result.searchParams.has('reader'),false)
})

test('shared display formatters keep authored labels and default Chinese', async () => {
  const { chapterLabel } = await import('./knowledge.ts')
  const { assertionLabel } = await import('./exploration.ts')
  const format = { film: () => 'Full film', episode: episode => 'Episode ' + episode }
  assert.equal(chapterLabel({ format: 'film' }, { label: '第 １ 集' }), '全片')
  assert.equal(chapterLabel({ format: 'film' }, { label: '第 １ 集' }, format), 'Full film')
  assert.equal(chapterLabel({ format: 'series' }, { label: '第 １２ 集' }, format), 'Episode 12')
  assert.equal(chapterLabel({ format: 'film' }, { label: '序幕' }, format), '序幕')
  assert.equal(assertionLabel({ kind: 'assertion', assertionType: 'fact' }), '剧情片段')
  assert.equal(assertionLabel({ kind: 'assertion', assertionType: 'interpretation' }, kind => kind), 'interpretation')
  assert.equal(assertionLabel({ kind: 'assertion' }, kind => kind), 'related')
  assert.equal(assertionLabel({ kind: 'web' }, () => assert.fail('unexpected callback')), undefined)
})
