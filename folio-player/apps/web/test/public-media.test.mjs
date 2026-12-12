import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

test('web uses published R2 variants and native URLs retain the legacy host', async t => {
  const vite = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), configFile: false,
    server: { middlewareMode: true, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true } })
  t.after(() => vite.close())
  const { imageVariant, nativeImageVariant, imageOrigin } = await vite.ssrLoadModule('/src/lib/images.ts')
  const [id] = JSON.parse(readFileSync(new URL('../src/lib/published-images.json', import.meta.url)))
  const src = imageOrigin + '/i/' + id
  assert.equal(imageVariant(src, 640), `https://media.folio.example/published/v1/${id}-w640.webp`)
  assert.equal(nativeImageVariant(src, 640), src + '?format=webp&w=640')
  assert.equal(imageVariant(src, 320), src + '?format=webp&w=320')
  const missing = imageOrigin + '/i/' + '0'.repeat(64)
  assert.equal(imageVariant(missing, 640), missing + '?format=webp&w=640')
  assert.equal(imageVariant(src + '?sign=fixture', 640), src + '?sign=fixture')
})
