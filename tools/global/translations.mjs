import { mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { parseArgs, TextDecoder, promisify } from 'node:util'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { execFile } from 'node:child_process'
import {
  agreedOriginalLanguages, applyRecord, canonical, capturedSceneParent, checkMappings, digest, digestPattern, extract, object, parseStrict,
  recordKey, reviewDigest, schema, slugPattern, targetLocales, validManifest,
} from '../../apps/web/sites/global/src/features/translations/core.ts'
import { bundledEditorial, editorialDependencies, editorialPages, editorialSource } from '../../apps/web/sites/global/src/features/translations/editorial.ts'
import { validateTargets } from './translation-editorial.mjs'

const decoder = new TextDecoder('utf-8', { fatal: true })
const pilots = {
  'apothecary-diaries-s3-2026': [9, 9, 3, 9],
  'cowboy-bebop-tv': [10, 10, 8, 9],
  tidepost: [4, 2, 3, 1],
}
const collections = ['chapters', 'scenes', 'characters']
const profiles = {
  'slice-2.2': ['en'],
  'slice-2.4': ['en', 'ja', 'ko'],
  catalog: ['en', 'ja', 'ko'],
  synthetic: null,
}
const profileName = profile => profile.replace(/^slice-/, 'Slice ')
const portableMax = 4 * 1024 * 1024
const valueMax = 25 * 1024 * 1024
// Leave room beneath Wrangler and provider request limits for encoded bulk data.
const batchMax = 40 * 1024 * 1024
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0
const bytes = text => Buffer.byteLength(text, 'utf8')
const encode = value => canonical(value, false)

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

async function json(file, limit = Infinity) {
  try {
    if (limit !== Infinity) assert((await stat(file)).size <= limit, 'file exceeds size limit')
    const buffer = await readFile(file)
    assert(buffer.length <= limit, 'file exceeds size limit')
    return parseStrict(decoder.decode(buffer))
  } catch (error) {
    throw new Error(file + ' — ' + (error.code === 'ENOENT' ? 'missing' : error.message))
  }
}

async function scan(dir, prefix = '') {
  const files = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const name = prefix + entry.name
    if (entry.isDirectory()) files.push(...await scan(join(dir, entry.name), name + '/'))
    else if (entry.isFile()) files.push(name)
    else throw new Error('Unexpected filesystem entry ' + name)
  }
  return files.sort(compare)
}

async function save(file, value) {
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, encode(value))
}

export async function capture(dir, profile, editorial) {
  const complete = profiles[profile] !== null
  const catalog = new Map()
  const inventory = new Map()
  const counts = { works: 0, home: 0, discovery: 0, homeScenePreviews: 0, chapters: 0, scenes: 0, characters: 0,
    storylines: 0, apiPages: 0, editorialPages: 0, interactiveStories: 0, choiceBranches: 0,
    occurrences: 0, portableMappings: 0, extras: 0, required: 0, originals: 0 }

  function add(body, source) {
    const { work, page } = source.identity
    const key = work + '/' + page
    assert(!inventory.has(key), 'Duplicate page ' + key)
    inventory.set(key, { body, source })
    const fields = source.fields.filter(field => field.raw)
    counts.occurrences += fields.length
    counts.required += fields.filter(field => field.required).length
    counts.portableMappings += new Set(fields.filter(field => field.kind === 'portable').map(field => field.raw)).size
    counts.extras += fields.filter(field => field.kind === 'extra').length
    counts.originals += fields.filter(field => field.kind === 'original').length
  }

  for (const [page, file] of [['home', 'worlds.json'], ['discovery', 'discovery.json']]) {
    const { items } = await json(join(dir, file))
    assert(Array.isArray(items) && items.length > 0, 'Empty ' + file)
    if (complete) assert(profile === 'catalog' ? items.length >= 25 : items.length === 25, 'Incomplete inventory in ' + file)
    const ids = new Set()
    for (const body of items) {
      const source = await extract(body, page)
      const { work, work_id } = source.identity
      assert(!ids.has(work_id), 'Duplicate work UUID in ' + file)
      ids.add(work_id)
      if (page === 'home') {
        assert(Array.isArray(body.scene_previews), 'Missing scene previews for ' + work)
        catalog.set(work, work_id)
        counts.homeScenePreviews += body.scene_previews.length
      } else {
        assert(catalog.get(work) === work_id, 'Catalog membership mismatch for ' + work)
        assert(Array.isArray(body.chapters) && Array.isArray(body.characters) && Object.hasOwn(body, 'scene'), 'Invalid discovery row ' + work)
      }
      add(body, source)
      counts[page]++
    }
  }
  counts.works = catalog.size
  assert(counts.discovery === counts.home, 'Catalog membership differs between feeds')

  const files = await scan(dir)
  const overviews = files.filter(file => /^world_[^/]+\.json$/.test(file))
  const coveredWorks = new Set()
  for (const file of overviews) {
    const body = await json(join(dir, file))
    const source = await extract(body, 'world')
    const { work, work_id, public_revision } = source.identity
    assert(catalog.get(work) === work_id && file === 'world_' + work + '.json', 'World membership mismatch ' + file)
    coveredWorks.add(work)
    add(body, source)
    counts.apiPages++
    const capturedChapters = new Map()
    for (const [index, collection] of collections.entries()) {
      const children = body[collection]
      assert(Array.isArray(children), 'Missing ' + work + '/' + collection)
      // The catalog profile accepts whatever the public capture contains; the
      // fixed pilot inventories stay pinned for the frozen slice releases.
      if (profile === 'slice-2.4') assert(children.length === pilots[work]?.[index], 'Inventory mismatch ' + work + '/' + collection)
      const kind = collection.slice(0, -1)
      for (const child of children) {
        assert(typeof child.slug === 'string' && slugPattern.test(child.slug), 'Invalid child slug ' + work + '/' + collection)
        const page = kind + '/' + child.slug
        const relative = `${work}/${collection}/${child.slug}.json`
        const primary = 'pilots/' + relative
        const alternative = 'details/' + relative
        const detail = await json(join(dir, files.includes(alternative) && !files.includes(primary) ? alternative : primary))
        const childSource = await extract(detail, page)
        assert(childSource.identity.work === work && childSource.identity.work_id === work_id &&
          childSource.identity.public_revision === public_revision && detail[kind].href === child.href,
        'Detail identity differs from overview ' + work + '/' + page)
        if (kind === 'chapter') capturedChapters.set(child.slug, detail)
        if (kind === 'scene') assert(capturedSceneParent(detail, child, capturedChapters),
          'Scene parent differs from overview or chapter membership ' + work + '/' + page)
        add(detail, childSource)
        counts[collection]++
        counts.apiPages++
      }
    }
    const overviewParents = new Map(body.scenes.map(scene => [scene.slug, scene.chapter_slug]))
    for (const [chapterSlug, chapter] of capturedChapters) {
      for (const scene of chapter.scenes ?? []) {
        assert(overviewParents.get(scene.slug) === chapterSlug,
          'Scene parent differs from overview or chapter membership ' + work + '/scene/' + scene.slug)
      }
    }
    assert(Array.isArray(body.storylines), 'Missing storylines for ' + work)
    if (profile === 'slice-2.4') assert(body.storylines.length === pilots[work]?.[3], 'Storyline count mismatch for ' + work)
    counts.storylines += body.storylines.length
    if (work === 'tidepost' && editorial) {
      for (const page of editorialPages) {
        const editorialBody = bundledEditorial(page)
        if (page.startsWith('editorial/story/')) {
          assert(body.chapters.some(chapter => chapter.slug === editorialBody.slug), 'Bundled story missing from overview ' + page)
          assert(editorialBody.options.length === 2 && editorialBody.replies.length === 2, 'Invalid choice count ' + page)
          counts.interactiveStories++
          counts.choiceBranches += editorialBody.options.length
        }
        add(editorialBody, await editorialSource(page, work_id))
        counts.editorialPages++
      }
    }
  }
  if (complete) {
    assert(Object.keys(pilots).every(work => coveredWorks.has(work)) &&
      (profile === 'catalog' || (counts.home === 25 && counts.discovery === 25 && counts.homeScenePreviews === 4)), profileName(profile) + ' inventory mismatch')
  }
  if (profile === 'slice-2.2' || profile === 'slice-2.4') {
    assert(coveredWorks.size === 3 && counts.apiPages === 61 && counts.storylines === 19 &&
      counts.editorialPages === 8 && counts.interactiveStories === 4 && counts.choiceBranches === 8,
    profileName(profile) + ' inventory mismatch')
  }
  if (profile === 'catalog') {
    // The catalog profile grows with the public capture: the three pilots stay
    // mandatory, every other work is accepted as captured.
    assert(counts.apiPages >= 61 && counts.editorialPages === 8 && counts.interactiveStories === 4 &&
      counts.choiceBranches === 8, profileName(profile) + ' inventory mismatch')
  }
  return { inventory, counts }
}

export async function reviews(dir, source, locale, profile) {
  const files = await scan(dir)
  const records = new Map()
  const missing = []
  const failures = []
  const requiredLocales = profiles[profile]
  const complete = requiredLocales !== null
  for (const relative of files.filter(file => file.endsWith('.json') && !file.endsWith('.review.json'))) {
    const [target, folder, ...rest] = relative.split('/')
    if (locale && target !== locale) continue
    try {
      assert(targetLocales.includes(target), 'Unknown target locale')
      if (complete) assert(requiredLocales.includes(target), 'Unexpected target locale for ' + profileName(profile))
      const stem = rest.join('/').slice(0, -5)
      const entry = source.inventory.get(folder + '/' + stem)
      assert(entry, 'Page absent from source inventory')
      const portable = await json(join(dir, relative), portableMax)
      assert(object(portable) && Object.keys(portable).sort().join(',') === 'locale,page,revision,strings,work', 'Expected the five portable fields')
      assert(portable.locale === target && portable.work === folder && portable.page === stem &&
        portable.revision === entry.source.identity.public_revision && object(portable.strings), 'Portable identity mismatch')
      const sidecar = await json(join(dir, relative.slice(0, -5) + '.review.json'), portableMax)
      assert(object(sidecar), 'Invalid review sidecar')
      assert(sidecar.locale === target, 'Review locale differs from portable file and directory')
      const allowed = new Set(['schema', 'work', 'work_id', 'page', 'locale', 'public_revision', 'revision_domain',
        'source_hash', 'review_status', 'extras', 'originals', 'review_digest', 'title_attribution'])
      assert(Object.keys(sidecar).every(key => allowed.has(key)), 'Unknown review field')
      if (sidecar.title_attribution !== undefined) assert(typeof sidecar.title_attribution === 'string' && sidecar.title_attribution.trim(), 'Invalid title attribution')
      const record = { ...sidecar, strings: portable.strings }
      validateTargets(entry.source, record)
      assert(checkMappings(entry.source, record), 'Invalid source hash, revision, review, original or field mapping')
      assert(record.review_digest === await reviewDigest(record), 'Review digest mismatch')
      assert(Object.keys(record.strings).length || Object.keys(record.extras).length || record.originals?.length, 'Empty review')
      const output = applyRecord(entry.body, entry.source, target, null, record)
      if (complete) {
        const approved = new Set(record.originals?.map(original => original.path))
        const untagged = entry.source.fields.filter(field => field.raw?.trim() && field.kind === 'original' && !approved.has(field.path))
        assert(!untagged.length, 'Missing original language at ' + untagged.map(field => field.path).join(', '))
      }
      if (output.translation_status !== 'complete' && complete) {
        const unmapped = entry.source.fields.filter(field => field.required &&
          output._i18n.fields[field.path]?.state === 'fallback').map(field => field.path)
        throw new Error('Missing required targets ' + unmapped.join(', '))
      }
      records.set(recordKey(target, folder, stem), { record, status: output.translation_status })
    } catch (error) {
      failures.push(relative + ' — ' + error.message)
    }
  }
  for (const file of files.filter(file => file.endsWith('.review.json') && (!locale || file.startsWith(locale + '/')))) {
    if (!files.includes(file.replace(/\.review\.json$/, '.json'))) failures.push(file + ' — missing portable file')
  }
  const targets = locale ? [locale] : requiredLocales ?? [...new Set([...records.values()].map(({ record }) => record.locale))]
  for (const key of source.inventory.keys()) {
    const pageRecords = []
    for (const target of targets) {
      const entry = records.get(target + '/' + key)
      if (entry) pageRecords.push(entry.record)
      else missing.push(target + '/' + key)
    }
    if ((profile === 'slice-2.4' || profile === 'catalog') && !locale) {
      for (const [path, language] of agreedOriginalLanguages(pageRecords)) {
        if (language === null) failures.push(key + ' — conflicting original languages at ' + path)
      }
    }
  }
  missing.sort(compare)
  assert(!failures.length && (!complete || !missing.length), [...failures, ...(complete ? missing.map(key => 'Missing ' + key) : [])].join('\n'))
  assert(records.size > 0, 'No reviewed records')
  return { records, missing }
}

export async function compile({ records, missing }, maxValueBytes = valueMax, profile) {
  assert(Number.isSafeInteger(maxValueBytes) && maxValueBytes > 0 && maxValueBytes <= valueMax, 'Invalid KV value limit')
  const manifest = { schema, locales: [], inventory: {}, artifacts: {} }
  const packs = new Map()
  const statuses = {}
  for (const [key, { record, status }] of [...records.entries()].sort(([a], [b]) => compare(a, b))) {
    const { locale, work, page } = record
    if (!manifest.locales.includes(locale)) manifest.locales.push(locale)
    const listing = page === 'home' || page === 'discovery'
    const artifact = locale + (listing ? '/catalog' : '/work/' + work)
    if (!packs.has(artifact)) packs.set(artifact, {})
    const pack = packs.get(artifact)
    if (listing) (pack[page] ??= {})[work] = record
    else pack[page] = record
    manifest.inventory[key] = { artifact, dependencies: editorialDependencies(work, page) }
    statuses[key] = status
  }
  for (const [key, pack] of [...packs]) {
    if (bytes(encode(pack)) <= maxValueBytes) continue
    const listing = key.endsWith('/catalog')
    const recordsInPack = listing ? Object.values(pack).flatMap(rows => Object.values(rows)) : Object.values(pack)
    packs.delete(key)
    for (const record of recordsInPack) {
      const { locale, work, page } = record
      const shard = key + '/' + page + (listing ? '/' + work : '')
      const value = listing ? { [page]: { [work]: record } } : { [page]: record }
      const identity = recordKey(locale, work, page)
      assert(bytes(encode(value)) <= maxValueBytes, 'Oversized KV record ' + identity)
      packs.set(shard, value)
      manifest.inventory[identity].artifact = shard
    }
  }
  const artifacts = []
  for (const [key, pack] of [...packs.entries()].sort(([a], [b]) => compare(a, b))) {
    const value = encode(pack)
    assert(bytes(value) <= maxValueBytes, 'Oversized KV artifact ' + key)
    manifest.artifacts[key] = await digest(value)
    artifacts.push({ key, value })
  }
  const value = canonical(manifest)
  const release = await digest(value)
  assert(bytes(value) <= maxValueBytes, 'Oversized manifest')
  const entries = [...artifacts, { key: 'manifest', value }]
  if (profile === 'slice-2.4') {
    const expected = new Set(['manifest', ...profiles[profile].flatMap(locale => [
      locale + '/catalog', ...Object.keys(pilots).map(work => locale + '/work/' + work),
    ])])
    assert(entries.length === expected.size && entries.every(({ key }) => expected.delete(key)),
      'Slice 2.4 requires exactly 13 objects: the manifest, three catalogs and nine pilot work packs')
  }
  const objects = entries.map(object => ({ ...object, key: `tr/v1/r/${release}/${object.key}` }))
  const pointer = { key: 'tr/v1/current', value: encode({ release }) }
  const batches = []
  let batch = []
  let batchBytes = 2
  for (const object of objects) {
    const size = bytes(encode(object)) + 1
    assert(bytes(object.key) <= 512 && size < batchMax, 'Bulk entry exceeds limits')
    if (batch.length === 10000 || batchBytes + size > batchMax) {
      batches.push(batch)
      batch = []
      batchBytes = 2
    }
    batch.push(object)
    batchBytes += size
  }
  if (batch.length) batches.push(batch)
  return { release, manifest, batches, pointer, report: { release, locales: manifest.locales, statuses, missing, objects: objects.length,
    bytes: objects.reduce((total, object) => total + bytes(object.value), 0),
    largestObject: Math.max(...objects.map(object => bytes(object.value))) } }
}

async function writeBuild(dir, compiled) {
  await mkdir(dir, { recursive: true })
  const lock = join(dir, '.build-lock')
  for (let attempt = 0; ; attempt++) {
    try {
      await mkdir(lock)
      break
    } catch (error) {
      if (error.code !== 'EEXIST' || attempt === 100) throw error
      await delay(50)
    }
  }
  try {
    const files = await uploadFiles(lock, compiled)
    await save(join(lock, 'coverage.json'), compiled.report)
    await save(join(lock, 'manifest.json'), compiled.manifest)
    for (const name of await readdir(lock)) await rename(join(lock, name), join(dir, name))
    const emitted = new Set(files.batches.map(file => file.slice(lock.length + 1)))
    for (const name of await readdir(dir)) {
      if (/^objects-\d+\.json$/.test(name) && !emitted.has(name)) await rm(join(dir, name))
    }
  } finally {
    await rm(lock, { recursive: true, force: true })
  }
}

async function uploadFiles(dir, compiled) {
  const batches = []
  for (const [i, batch] of compiled.batches.entries()) {
    const file = join(dir, 'objects-' + String(i + 1).padStart(4, '0') + '.json')
    await save(file, batch)
    batches.push(file)
  }
  const pointer = join(dir, 'pointer.json')
  await save(pointer, [compiled.pointer])
  return { batches, pointer }
}

async function withPromotionLock(options, action) {
  assert(options['namespace-id'] && /^[a-f0-9]{32}$/.test(options['namespace-id']), 'Supply a namespace ID outside Git')
  // Every publisher of a namespace must use the same shared filesystem directory.
  // Atomic mkdir also fails closed across hosts mounting that directory.
  const root = options['promotion-lock-dir'] ?? process.env.FOLIO_TRANSLATION_PROMOTION_LOCK_DIR
  assert(root && isAbsolute(root) && (await stat(root)).isDirectory(),
    'Supply --promotion-lock-dir on the shared publisher filesystem')
  const lock = join(root, 'folio-translation-release-' + options['namespace-id'])
  try {
    await mkdir(lock)
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error('Translation promotion already locked for this namespace')
    throw error
  }
  let dir
  try {
    dir = await mkdtemp(join(tmpdir(), 'folio-translation-upload-'))
    const run = (args, settings) => promisify(execFile)(options.wrangler ?? 'wrangler', [...args,
      '--namespace-id', options['namespace-id'], '--remote', ...(options.config ? ['--config', options.config] : [])], settings)
    const put = file => run(['kv', 'bulk', 'put', file], { timeout: 180000 })
    async function verified(key, expected) {
      const { stdout: actual } = await run(['kv', 'key', 'get', key, '--text'], { encoding: 'utf8', maxBuffer: valueMax + 1024, timeout: 60000 })
      if (await digest(actual) === expected) return actual
      if (actual.endsWith('\n') && await digest(actual.slice(0, -1)) === expected) return actual.slice(0, -1)
      throw new Error('Readback mismatch at ' + key)
    }
    await action({ dir, put, verified })
  } finally {
    try {
      if (dir) await rm(dir, { recursive: true, force: true })
    } finally {
      await rm(lock, { recursive: true })
    }
  }
}

export function publish(compiled, options) {
  return withPromotionLock(options, async ({ dir, put, verified }) => {
    const files = await uploadFiles(dir, compiled)
    for (const file of files.batches) await put(file)
    const concurrency = options.parallelReadback ? 4 : 1
    for (const batch of compiled.batches) {
      for (let i = 0; i < batch.length; i += concurrency) {
        await Promise.all(batch.slice(i, i + concurrency).map(async ({ key, value }) => verified(key, await digest(value))))
      }
    }
    await options.beforePromote?.()
    await put(files.pointer)
  })
}

export function rollback(release, options) {
  assert(typeof release === 'string' && digestPattern.test(release), 'Supply a verified release digest with --release')
  return withPromotionLock(options, async ({ dir, put, verified }) => {
    const prefix = 'tr/v1/r/' + release + '/'
    const raw = await verified(prefix + 'manifest', release)
    const manifest = parseStrict(raw)
    assert(validManifest(manifest) && canonical(manifest) === raw, 'Invalid rollback manifest')
    for (const [key, hash] of Object.entries(manifest.artifacts)) await verified(prefix + key, hash)
    const pointer = join(dir, 'pointer.json')
    await save(pointer, [{ key: 'tr/v1/current', value: encode({ release }) }])
    await put(pointer)
  })
}

function manifestDeltas(previous, current) {
  assert(validManifest(previous), 'Invalid previous manifest')
  const { artifacts: before } = previous
  const { artifacts: after } = current
  return {
    added: Object.keys(after).filter(key => !Object.hasOwn(before, key)).sort(compare),
    changed: Object.keys(after).filter(key => Object.hasOwn(before, key) && before[key] !== after[key]).sort(compare),
    removed: Object.keys(before).filter(key => !Object.hasOwn(after, key)).sort(compare),
  }
}

async function main() {
  const { positionals: [command], values } = parseArgs({ allowPositionals: true, options: {
    'source-dir': { type: 'string' }, reviews: { type: 'string' }, out: { type: 'string' },
    editorial: { type: 'string', default: 'bundled' }, locale: { type: 'string' }, profile: { type: 'string', default: 'slice-2.2' },
    'dry-run': { type: 'boolean' }, 'namespace-id': { type: 'string' }, config: { type: 'string' }, wrangler: { type: 'string' },
    'promotion-lock-dir': { type: 'string' }, 'previous-manifest': { type: 'string' }, release: { type: 'string' },
  } })
  if (command === 'rollback') {
    assert(!values['dry-run'], 'Rollback requires a remote promotion')
    await rollback(values.release, values)
    console.log(JSON.stringify({ release: values.release, promoted: true }))
    return
  }
  assert(['extract', 'validate', 'build', 'publish'].includes(command) && values['source-dir'],
    'Use extract, validate, build or publish with --source-dir, or rollback with --release')
  assert(Object.hasOwn(profiles, values.profile), 'Unknown profile')
  const requiredLocales = profiles[values.profile]
  const hasLocale = values.locale !== undefined
  assert(['bundled', 'none'].includes(values.editorial), 'Unknown editorial source')
  assert(!hasLocale || targetLocales.includes(values.locale), 'Unknown target locale')
  assert(command !== 'publish' || requiredLocales, 'Publishing requires a complete release profile')
  assert(!requiredLocales || values.editorial === 'bundled', 'A complete release profile requires bundled editorial')
  assert(!requiredLocales || !hasLocale || requiredLocales.includes(values.locale), 'Target locale is not part of ' + profileName(values.profile))
  assert(!(requiredLocales && requiredLocales.length > 1) || !hasLocale || !['build', 'publish'].includes(command),
    '--locale is not allowed for ' + profileName(values.profile) + ' build or publish')
  const sourceDir = resolve(values['source-dir'])
  const dir = values.out && resolve(values.out)
  assert(!dir || (dir !== sourceDir && !dir.startsWith(sourceDir + '/')), 'Output must be outside the immutable source capture')
  const source = await capture(sourceDir, values.profile, values.editorial === 'bundled')
  if (command === 'extract') {
    if (dir) {
      for (const [key, { source: entry }] of source.inventory) await save(join(dir, key + '.json'), entry)
      await save(join(dir, 'inventory.json'), source.counts)
    }
    console.log(JSON.stringify(source.counts))
    return
  }
  const result = await reviews(resolve(values.reviews ?? 'content/translations/v1'), source, values.locale, values.profile)
  if (command === 'validate') {
    console.log(JSON.stringify({ ...source.counts, reviewed: result.records.size, missing: result.missing }))
    return
  }
  assert(dir || (command === 'publish' && values['dry-run']), 'Supply --out')
  const compiled = await compile(result, undefined, values.profile)
  const deltas = values['previous-manifest'] ? manifestDeltas(await json(values['previous-manifest'], valueMax), compiled.manifest) : null
  if (dir) await writeBuild(dir, compiled)
  if (command === 'publish' && !values['dry-run']) await publish(compiled, values)
  console.log(JSON.stringify({ ...compiled.report, deltas, batches: compiled.batches.length,
    ...(command === 'publish' ? { plan: ['upload immutable batches', 'verify every value', 'promote pointer'], dryRun: Boolean(values['dry-run']) } : {}) }))
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main().catch(error => {
  console.error(error.message)
  process.exitCode = 1
})
