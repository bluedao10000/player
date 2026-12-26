import assert from 'node:assert/strict'
import test from 'node:test'
import { createServer } from 'vite'
import { landingPack } from '../src/features/worlds/landing-pack.ts'

test('retired reporting routes reject even authenticated requests without forwarding', async t => {
  const vite = await createServer({ configFile: false, server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true } })
  t.after(() => vite.close())
  const { authRequest } = await vite.ssrLoadModule('/src/features/reader/proxy.server.ts')
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail('unexpected upstream request'))
  const origin = 'https://reader.example'
  for (const path of ['analytics', 'companion-exposure']) {
    const req = new Request(origin + '/reader-auth/' + path, { method: 'POST', body: '{}',
      headers: { origin, 'content-type': 'application/json', cookie: 'folio_reader=' + 'a'.repeat(64) } })
    assert.equal((await authRequest(req, path)).status, 404)
  }
  assert.equal(fetch.mock.callCount(), 0)
})

test('shared invitations still recognize one valid pack without a visitor ID', () => {
  const id = '60000000-0000-4000-a000-000000000001'
  assert.equal(landingPack('?utm_content=' + id), id)
  assert.equal(landingPack('?utm_content=bad'), undefined)
  assert.equal(landingPack('?utm_content=' + id.replace('-4000-', '-1000-')), undefined)
  assert.equal(landingPack('?utm_content=' + id + '&utm_content=' + id), undefined)
})
