import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { imageBuildConfig, verifySite } from '../vite.images.ts'

const env = {
  FOLIO_SITE_DOMAIN: 'example.org',
  VITE_IMAGE_PUBLIC_ORIGIN: 'https://img.example.org',
  VITE_MEDIA_PUBLIC_ORIGIN: 'https://media.example.org',
}

test('release requires explicit approved HTTPS origins', () => {
  for (const key of Object.keys(env)) assert.throws(() => imageBuildConfig({ ...env, [key]: '' }))
  for (const value of ['https://img.folio.example', 'http://img.example.org', 'https://img.example.org.evil', 'https://img.example.org/'])
    assert.throws(() => imageBuildConfig({ ...env, VITE_IMAGE_PUBLIC_ORIGIN: value }))
  assert.throws(() => imageBuildConfig({ ...env, VITE_MEDIA_PUBLIC_ORIGIN: env.VITE_IMAGE_PUBLIC_ORIGIN }))
})

test('release rejects placeholders, missing origins and foreign domains in lazy chunks', t => {
  const dir = mkdtempSync(join(tmpdir(), 'image-release-'))
  t.after(() => rmSync(dir, { recursive: true }))
  const config = imageBuildConfig(env)
  writeFileSync(join(dir, 'entry.js'), config.img)
  assert.throws(() => verifySite(dir, config))
  writeFileSync(join(dir, 'lazy.js'), config.media)
  verifySite(dir, config)
  for (const bad of ['https://img.folio.example', 'https://media.bad.org', 'https://www.folio.example']) {
    writeFileSync(join(dir, 'chunk.js'), bad)
    assert.throws(() => verifySite(dir, config))
  }
})
