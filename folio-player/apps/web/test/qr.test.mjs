import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import jsQR from 'jsqr'
import { qrMatrix } from '../src/lib/qr.ts'

const vite = await createServer({
  root: fileURLToPath(new URL('..', import.meta.url)), configFile: false,
  server: { middlewareMode: true, ws: false, watch: null }, optimizeDeps: { noDiscovery: true },
})
test.after(() => vite.close())
const { cardUrl } = await vite.ssrLoadModule('/src/features/worlds/share-url.ts')
const { episodeRoleplayTarget } = await vite.ssrLoadModule('/src/features/worlds/episode-roleplay-links.ts')
const origin = 'https://reader.example'

test('independent decoder recovers public URLs longer than version 6 with scene and revision intact', async () => {
  const path = '/work/example-series-season-three/chapter/episode-11'
  const privateQuery = '&session=secret&prompt=private&continue=1'
  const role = cardUrl(origin, path + '?roleplay=1&latestRevision=42&roleScene=street&roleCharacter=alice' + privateQuery, true)
  assert.ok(role.length > 134)
  assert.deepEqual(episodeRoleplayTarget(new URL(role).searchParams),
    { kind: 'scene', revision: 42, scene: 'street', character: 'alice' })
  for (const href of [role, cardUrl(origin, path + '?explore=1' + privateQuery, false), cardUrl(origin, '/work/example', false)]) {
    assert.doesNotMatch(href, /secret|private|continue|session|prompt/)
    assert.equal(new URL(href).origin, origin)
    assert.equal(new URL(href).searchParams.get('utm_medium'), 'share')
    const matrix = await qrMatrix(href)
    const n = (matrix.length + 8) * 4
    const pixels = new Uint8ClampedArray(n * n * 4).fill(255)
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      const start = (y * n + x) * 4
      if (matrix[(y >> 2) - 4]?.[(x >> 2) - 4]) pixels.fill(0, start, start + 3)
    }
    assert.equal(jsQR(pixels, n, n)?.data, href)
  }
  for (const path of ['//evil.example/work/a', '/me', '/work/a/sessions/secret', 'https://evil.example'])
    assert.equal(cardUrl(origin, path, false), undefined)
  assert.equal(cardUrl(origin, path + '?roleplay=1', true), undefined)
})

test('community link is optional and rejects credentials and internal destinations', async () => {
  const { communityUrl } = await vite.ssrLoadModule('/src/features/post/community.tsx')
  for (const url of [undefined, 'https://localhost', 'https://[::1]/', 'https://0x7f000001', 'http://group.example', 'https://user@group.example', 'https://ops.internal'])
    assert.equal(communityUrl(url), undefined)
  assert.equal(communityUrl('https://group.example/wish'), 'https://group.example/wish')
})
