import assert from 'node:assert/strict'
import { test } from 'node:test'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('gateway redirects only published digests and the public PDF', t => {
  const dir = mkdtempSync(join(tmpdir(), 'public-media-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  execFileSync('python3', ['deploy/gateway/scripts/render.py', dir, '--docker'], {
    env: { ...process.env, API_UPSTREAM: 'api:4311', READER_API_UPSTREAM: 'reader:4310',
      IMAGE_UPSTREAM: 'images:14580', IMAGE_UPSTREAM_HOST: 'images' },
  })
  const config = readFileSync(join(dir, 'nginx.conf'), 'utf8')
  const digests = JSON.parse(readFileSync('apps/web/src/lib/published-images.json'))
  assert.equal(new Set(digests).size, digests.length)
  assert.deepEqual([...config.matchAll(/\/i\/([a-f0-9]{64}) \1;/g)].map(m => m[1]), digests)
  assert.ok(config.includes('return 302 https://media.folio.example/published/v1/pdf/folio-app.pdf;'))
  assert.ok(config.includes('if ($published_redirect) { return 302 $published_redirect; }'))
})
