import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { cp, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as wait } from 'node:timers/promises'
import { digestPattern, extract, parseStrict } from '../../apps/web/sites/global/src/features/translations/core.ts'
import { compile, publish, reviews } from './translations.mjs'
import { gateway, json, prepare, save } from './episode-translations.mjs'
import { directories, pooled, publicReader, snapshot } from './translation-source.mjs'

const exec = promisify(execFile)
const optional = file => json(file).catch(err => {
  if (err.code !== 'ENOENT') throw err
})

function endpoint(key) {
  const [work, kind, slug] = key.split('/')
  if (kind === 'world') return 'worlds/' + work
  if (['chapter', 'character', 'scene'].includes(kind)) return 'worlds/' + work + '/' + kind + 's/' + slug
}

export async function fresh(read, feeds, source, changed) {
  await pooled(changed.filter(endpoint), async key => {
    const item = source.inventory.get(key).source
    const latest = await extract(await read(endpoint(key)), item.identity.page)
    assert(latest.hash === item.hash, 'Source changed: ' + key)
  })
  assert((await directories(read)).hash === feeds.hash, 'Catalogue changed during translation')
}

export async function verify(origin, release, changed) {
  const endpoints = [...new Set(['worlds', 'discovery', ...changed.map(endpoint).filter(Boolean)])]
  const read = publicReader(origin, true)
  for (let i = 0; i < 15; i++) {
    const index = await read('discovery?locale=en&folio_meta=1')
    if (index._i18n?.release === release) break
    await wait(6000)
  }
  await pooled(endpoints.flatMap(path => ['en','ja','ko'].map(lang => path + '?locale=' + lang + '&folio_meta=1')), async path => {
    const data = await read(path)
    assert(data._i18n?.release === release && data.translation_status === 'complete', 'Live coverage failed: ' + path)
  })
}

async function run(config) {
  const { root, host, origin, wrangler, namespace, lockDir, seed } = config
  const read = publicReader(origin)
  const ask = gateway(host)
  const signal = async () => {
    const { stdout } = await exec('ssh', ['-oBatchMode=yes', '-oConnectTimeout=10', host, 'cat /opt/folio-ops/newsroom/translation.signal'], { timeout: 20000 })
    assert(digestPattern.test(stdout.trim()), 'Invalid publication signal')
    return stdout.trim()
  }
  const current = async () => {
    const { stdout } = await exec(wrangler, ['kv','key','get','tr/v1/current','--namespace-id',namespace,'--remote','--config',config.wranglerConfig], { timeout: 60000 })
    const { release } = parseStrict(stdout.trim())
    assert(digestPattern.test(release), 'Invalid release')
    return release
  }
  const path = join(root, 'state.json')
  const state = await json(path)
  assert(digestPattern.test(state.release), 'Invalid baseline')
  const token = await signal()
  const feeds = await directories(read)
  const now = Date.now()
  if (!state.pending && !state.unverified && state.signal === token && state.hash === feeds.hash &&
      now - state.fullCheck < 3600000 && !process.argv.includes('--force')) return
  const remote = await current()
  if (state.pending === remote) {
    state.release = remote
    state.pending = null
    state.unverified = true
    await save(path, state)
  }
  assert(remote === state.release, 'Remote release changed outside automation. Reconcile before publishing.')
  const temp = await mkdtemp(join(root,'capture-'))
  try {
    const source = await snapshot(join(temp,'source'), read, feeds)
    const baseline = state.release === config.seedRelease ? seed : join(root, 'versions', state.release, 'reviews')
    const candidate = join(temp, 'reviews')
    await cp(baseline, candidate, { recursive: true })
    const { changed, translated } = await prepare(source, baseline, candidate, join(root,'cache'), ask)
    const valid = await reviews(candidate, source, undefined, 'catalog')
    const compiled = await compile(valid, undefined, 'catalog')
    const { release } = compiled
    const report = { release, previous: state.release, signal: token, date: new Date().toISOString(), changed, translated, pages: valid.records.size }
    console.log(JSON.stringify(report))
    if (release !== state.release) {
      assert(changed.length, 'Unrelated changes in baseline')
      const dir = join(root, 'versions', release)
      if (!await optional(join(dir, 'report.json'))) {
        await mkdir(dir, { recursive: true })
        await cp(candidate, join(dir,'reviews'), { recursive: true })
        await save(join(dir,'report.json'), report)
      }
      await publish(compiled, {
        parallelReadback: true, wrangler, config: config.wranglerConfig, 'namespace-id': namespace, 'promotion-lock-dir': lockDir,
        beforePromote: async () => {
          await fresh(read, feeds, source, changed)
          assert(await signal() === token, 'Superseded by another publication')
          assert(await current() === state.release, 'Concurrent translation release')
          await save(path, { ...state, pending: release })
        },
      })
      await save(path, { release, unverified: true })
    } else {
      assert(await signal() === token && (await directories(read)).hash === feeds.hash, 'Publication changed during capture')
    }
    if (release !== state.release || state.unverified) {
      const saved = await optional(join(root, 'versions', release, 'report.json'))
      await verify(origin, release, saved?.changed ?? changed)
    }
    await save(path, { release, signal: token, hash: feeds.hash, fullCheck: now })
    console.log('Verified translation release', release)
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.umask(0o077)
  run(await json(process.argv[2])).catch(error => {
    console.error(new Date().toISOString(), error.code || error.name, error.cmd ? 'Publisher command failed' : error.message.slice(0, 500))
    process.exitCode = 1
  })
}
