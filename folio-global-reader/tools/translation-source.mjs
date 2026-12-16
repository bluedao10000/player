import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { canonical, digest, parseStrict, slugPattern } from '../apps/web/src/features/translations/core.ts'
import { capture } from './translations.mjs'

export function publicReader(origin, localized = false) {
  if (new URL(origin).origin !== origin || !origin.startsWith('https://')) throw Error('Expected an HTTPS site origin')
  return async path => {
    for (let attempt = 0; ; attempt++) {
      try {
        const response = await fetch(origin + '/api/v1/knowledge/' + path, {
          redirect: 'error', signal: AbortSignal.timeout(20000), headers: { Accept: 'application/json' },
        })
        if (response.status !== 200) throw Error('Source HTTP ' + response.status)
        const body = parseStrict(await response.text())
        if (!body || (!localized && body._i18n)) throw Error('Expected source content')
        return body
      } catch (error) {
        if (attempt >= 2) throw error
        await wait(1500 * (attempt + 1))
      }
    }
  }
}

function slug(row) {
  if (typeof row.slug !== 'string' || !slugPattern.test(row.slug)) throw Error('Invalid slug')
  return row.slug
}

export async function directories(read) {
  const [worlds, discovery] = await Promise.all(['worlds', 'discovery'].map(read))
  if (!worlds.items.length || worlds.items.length !== discovery.items.length) throw Error('Incomplete directories')
  return { worlds, discovery, hash: await digest(canonical([worlds, discovery], false)) }
}

export async function pooled(jobs, fn) {
  const iterator = jobs.values()
  const results = await Promise.allSettled(Array.from({ length: 5 }, async () => {
    for (const job of iterator) await fn(job)
  }))
  for (const result of results) if (result.status === 'rejected') throw result.reason
}

export async function snapshot(dir, read, feeds) {
  await mkdir(dir, { recursive: true })
  const save = (key, body) => writeFile(join(dir, key + '.json'), JSON.stringify(body))
  await save('worlds', feeds.worlds)
  await save('discovery', feeds.discovery)
  const jobs = []
  await pooled(feeds.worlds.items, async row => {
    const work = slug(row)
    const world = await read('worlds/' + work)
    await save('world_' + work, world)
    for (const group of ['chapters', 'scenes', 'characters']) {
      await mkdir(join(dir, 'details', work, group), { recursive: true })
      for (const item of world[group]) jobs.push([work, group, slug(item)].join('/'))
    }
  })
  await pooled(jobs, async key => save('details/' + key, await read('worlds/' + key)))
  const result = await capture(dir, 'catalog', true)
  if (result.counts.works !== feeds.worlds.items.length || feeds.worlds.items.some(row => !result.inventory.has(slug(row) + "/world"))) throw Error('Missing work')
  return result
}
