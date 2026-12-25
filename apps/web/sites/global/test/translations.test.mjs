import assert from 'node:assert/strict'
import { test } from 'node:test'
import { execFileSync } from 'node:child_process'
import { cp, mkdir, readFile, rmdir, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { applyRecord, canonical, checkMappings, extract, parseStrict, pointerPart, reviewDigest } from '../src/features/translations/core.ts'
import { compile } from '../../../../../tools/global/translations.mjs'
import { pilotSources, syntheticSources, translationFixture } from './translation-fixtures.mjs'

test('canonical source hashes retain identities, order and structural presence', async () => {
  const { chapterDetail } = syntheticSources()
  const body = structuredClone(chapterDetail)
  body.blocks.push({ key: 'two', anchors: [], text: 'Cafe\u0301\r\n line ' })
  const normalized = structuredClone(body)
  normalized.blocks[1].text = 'Café\n line '
  const fingerprint = await extract(body, 'chapter/opening')
  assert.equal((await extract(normalized, 'chapter/opening')).hash, fingerprint.hash)
  assert.equal((await extract(Object.fromEntries(Object.entries(body).reverse()), 'chapter/opening')).hash, fingerprint.hash)
  assert.notEqual((await extract({ ...body, blocks: body.blocks.toReversed() }, 'chapter/opening')).hash, fingerprint.hash)
  assert.notEqual((await extract({ ...body, reader_passages: [] }, 'chapter/opening')).hash, fingerprint.hash)
  assert.notEqual((await extract({ ...body, work: { ...body.work, revision: 2 } }, 'chapter/opening')).hash, fingerprint.hash)
  const id = { ...fingerprint.identity, page: 'editorial/shared/test', revision_domain: 'bundled-editorial' }
  const escaped = await extract({ connections: { 'this/and~that': '原文' } }, id.page, id)
  assert.deepEqual(escaped.fields.map(field => field.path), ['/connections/this~1and~0that'])
  assert.equal(pointerPart('a/b~c'), 'a~1b~0c')
  assert.throws(() => parseStrict('{"a":1,"\\u0061":2}'), /Duplicate/)
  assert.throws(() => parseStrict('{"n":9007199254740993}'), /Unsafe/)
  for (const token of ['1.0000000000000001', '1e2', '1.0', '-1', '0', '9007199254740993']) {
    assert.throws(() => parseStrict('{"work":{"revision":' + token + '}}'), /Invalid revision token/)
    assert.throws(() => parseStrict('{"public_revision":' + token + '}'), /Invalid revision token/)
  }
  assert.throws(() => canonical({ n: Infinity }), /Unsafe/)
  assert.equal(canonical({ z: 1, a: ['e\u0301\r\n'] }), '{"a":["é\\n"],"z":1}')
})

test('v1 source digest binds artwork identity, visibility and caption review', async () => {
  const { world } = syntheticSources()
  world.work.hero_asset_key = '/art/cover.webp'
  const asset = '/i/' + 'a'.repeat(64)
  world.chapters[0].image = asset + '?w=480&format=webp'
  world.chapters[0].image_caption = '插圖標題'
  world.completed_scope = { first: 1, last: 1, picks: [
    { chapter: 'opening', block: 'arrival', anchor: 'passage-station', image: '/art/gallery.webp', name: '畫廊' },
  ] }
  const source = await extract(world, 'world')
  assert.equal(source.hash, '6e1520ad490cc094f157d481944502bee86725e97065026adb6f1014225bc39f')
  const review = { ...source.identity, schema: 1, locale: 'en', review_status: 'reviewed', source_hash: source.hash,
    strings: {}, extras: { '/chapters/0/image_caption': { source: '插圖標題', target: 'The artwork' } } }
  assert.equal(applyRecord(world, source, 'en', null, review).chapters[0].image_caption, 'The artwork')
  const variant = structuredClone(world)
  variant.chapters[0].image = asset + '?format=avif&w=800'
  assert.equal((await extract(variant, 'world')).hash, source.hash)
  for (const update of [
    item => { item.chapters[0].image = '/art/new.webp' },
    item => { delete item.chapters[0].image },
    item => { item.completed_scope.picks[0].image = '/art/different.webp' },
    item => { item.work.hero_asset_key = null },
  ]) {
    const changed = structuredClone(world)
    update(changed)
    const stale = await extract(changed, 'world')
    assert.notEqual(stale.hash, source.hash)
    assert.equal(applyRecord(changed, stale, 'en', null, review).chapters[0].image_caption, '插圖標題')
  }
})

test('Go and Node portable keys cover direct string properties and ignore bare array strings', async () => {
  const fixture = JSON.parse(await readFile(new URL('./portable-translation-fixture.json', import.meta.url), 'utf8'))
  const source = await extract(fixture.page, 'world')
  assert.equal(source.hash, '632334d6a11d04cffa02296fae066f964b522bd92286f661d38dea914ea1f9b7')
  assert.deepEqual(source.fields.filter(field => field.kind === 'portable').map(field => field.raw).sort(), Object.keys(fixture.portable).sort())
  assert.deepEqual(source.fields.filter(field => field.kind === 'extra').map(field => field.path), ['/topics/0'])
  const review = { ...source.identity, schema: 1, locale: 'en', review_status: 'reviewed', source_hash: source.hash,
    strings: fixture.portable, extras: { '/topics/0': { source: '看故事', target: 'Read the story' } } }
  assert.equal(checkMappings(source, review), true)
  assert.equal(checkMappings(source, { ...review, strings: { ...review.strings, 'Nested string': 'Unused' } }), false)
})

test('nested identities validate ownership and allow chapter reuse across storylines', async () => {
  const { listings, world, sceneDetail } = syntheticSources()
  const row = structuredClone(listings.discovery.items[0])
  row.chapters[0].href = '/work/other-work/chapter/opening'
  await assert.rejects(extract(row, 'discovery'), /Invalid chapter identity or parent/)
  for (const update of [
    item => { item.scene.chapter_slug = 'elsewhere' },
    item => { item.return_to.href = '/work/other-work/chapter/opening#passage-station' },
    item => { item.return_to.href = item.chapter.href + '#passage-elsewhere' },
    item => { item.scene_cast[0].work_id = '00000000-0000-4000-8000-000000000001' },
    item => { item.scene_cast.push(item.scene_cast[0]) },
  ]) {
    const changed = structuredClone(sceneDetail)
    update(changed)
    await assert.rejects(extract(changed, 'scene/station'), /Invalid|Duplicate/)
  }
  const chapter = world.chapters[0]
  world.storylines.push({ slug: 'first', chapters: [chapter] }, { slug: 'second', chapters: [chapter] })
  await extract(world, 'world')
  world.storylines[0].chapters.push(chapter)
  await assert.rejects(extract(world, 'world'), /Duplicate storyline chapters/)
})

test('original designations bind exact source and language to the signed review', async () => {
  const { world } = syntheticSources()
  world.work.title = 'Original English Title'
  world.characters[0].name = 'ミオ'
  const source = await extract(world, 'world')
  const originals = [
    { path: '/work/title', source: world.work.title, lang: 'en' },
    { path: '/characters/0/name', source: 'ミオ', lang: 'ja' },
  ]
  const strings = Object.fromEntries(source.fields.filter(field => field.required && !originals.some(item => item.path === field.path))
    .map(field => [field.raw, 'Reviewed ' + field.path]))
  const review = { ...source.identity, schema: 1, locale: 'en', review_status: 'reviewed', source_hash: source.hash, strings, extras: {}, originals }
  const projected = applyRecord(world, source, 'en', null, review)
  assert.equal(projected.translation_status, 'complete')
  assert.deepEqual(projected.work._i18n.fields['/title'], { state: 'original', lang: 'en' })
  assert.deepEqual(projected.characters[0]._i18n.fields['/name'], { state: 'original', lang: 'ja' })
  const changed = { ...review, originals: [{ ...originals[0], lang: 'en-GB' }, originals[1]] }
  assert.notEqual(await reviewDigest(changed), await reviewDigest(review))
  for (const bad of [
    { ...originals[0], lang: 'en_US' }, { ...originals[0], source: 'Other title' },
    { path: '/work/intro', source: world.work.intro, lang: 'zh-CN' },
  ]) assert.equal(checkMappings(source, { ...review, originals: [bad] }), false)
  assert.equal(checkMappings(source, { ...review, originals: [], strings: { ...strings, [world.work.title]: world.work.title } }), false)
  assert.equal(checkMappings(source, { ...review, strings: { ...strings, [world.work.intro]: '中文' } }), false)
})

test('CLI emits deterministic multilingual artifacts and rejects changed review copy', async t => {
  const model = syntheticSources()
  const built = await translationFixture({ ...model, partial: (locale, id) => locale === 'ko' && id.page === 'world',
    target: (locale, id) => locale === 'ko' && id.page === 'world' ? '검토된 답변' : undefined })
  t.after(built.close)
  assert.deepEqual(built.build(), built.report)
  const prefix = 'tr/v1/r/' + built.report.release
  const manifest = JSON.parse(built.map.get(prefix + '/manifest'))
  assert.deepEqual(manifest.locales, ['en', 'ja', 'ko'])
  const source = await extract(model.world, 'world')
  for (const locale of manifest.locales) {
    const { world: review } = JSON.parse(built.map.get(prefix + '/' + locale + '/work/' + model.work.slug))
    assert.equal(await reviewDigest(review), review.review_digest)
    const data = applyRecord(model.world, source, locale, built.report.release, review)
    assert.equal(data.translation_status, locale === 'ko' ? 'partial' : 'complete')
    const stale = await extract({ ...model.world, work: { ...model.work, title: '改版作品' } }, 'world')
    assert.equal(applyRecord(model.world, stale, locale, null, review).translation_status, 'untranslated')
    assert.equal(applyRecord(model.world, source, locale, null, { ...review, review_status: 'draft' }).translation_status, 'untranslated')
    assert.equal(applyRecord(model.world, source, locale, null, { ...review, work: 'other-work' }).translation_status, 'untranslated')
  }
  const file = join(built.reviewPath, 'en', model.work.slug, 'world.json')
  const invalid = JSON.parse(await readFile(file, 'utf8'))
  await writeFile(file, JSON.stringify(invalid).replace('"revision":1', '"revision":1.0000000000000001'))
  assert.throws(() => execFileSync(process.execPath, [built.cli, ...built.args], { stdio: 'pipe' }), /Invalid revision token/)
  invalid.strings[model.work.title] = 'Changed after sign-off'
  await writeFile(file, JSON.stringify(invalid))
  assert.throws(() => execFileSync(process.execPath, [built.cli, ...built.args], { stdio: 'pipe' }), /Review digest mismatch/)
  invalid.strings[model.work.title] = '漢字'
  await writeFile(file, JSON.stringify(invalid))
  assert.throws(() => execFileSync(process.execPath, [built.cli, ...built.args], { stdio: 'pipe' }), /Unexpected Han script/)
  const koSidecar = join(built.reviewPath, 'ko', model.work.slug, 'world.review.json')
  const wrongLocale = JSON.parse(await readFile(koSidecar, 'utf8'))
  await writeFile(koSidecar, JSON.stringify({ ...wrongLocale, locale: 'ja' }))
  assert.throws(() => execFileSync(process.execPath, [built.cli, ...built.args], { stdio: 'pipe' }), /Review locale differs/)
})

test('bundled editorial projections require current source fingerprints on the browser', async () => {
  const { checkEditorial, editorialDependencies, editorialSource } = await import('../src/features/translations/editorial.ts')
  const work = { slug: 'tidepost', work_id: '00000000-0000-4000-8000-000000000100' }
  const page = 'chapter/night-courier'
  const dependencies = editorialDependencies(work.slug, page)
  const projection = Object.fromEntries(await Promise.all(dependencies.map(async key =>
    [key, { source_hash: (await editorialSource(key, work.work_id)).hash, data: { title: 'Reviewed sentinel' } }])))
  projection['editorial/story/last-ferry'].source_hash = '0'.repeat(64)
  const result = await checkEditorial({
    work, translation_status: 'complete', reviewedLocales: ['en'],
    _i18n: { locale: 'en', reviewedLocales: ['en'] }, _folio_editorial: projection,
  }, page)
  assert.equal(result.translation_status, 'partial')
  assert.deepEqual(result.reviewedLocales, [])
  assert.equal(result._folio_editorial['editorial/story/last-ferry'], undefined)
  assert.equal(result._folio_editorial['editorial/story/night-courier'].data.title, 'Reviewed sentinel')
})

test('KV sharding measures individual records and stops on an indivisible oversized record', async () => {
  const make = (page, size) => ({ locale: 'en', work: 'fixture', page, strings: { source: 'x'.repeat(size) } })
  const wrap = (...values) => ({ records: new Map(values.map(record => ['en/fixture/' + record.page, { record, status: 'complete' }])), missing: [] })
  const compiled = await compile(wrap(make('world', 500), make('chapter/opening', 500)), 800)
  assert.deepEqual(Object.keys(compiled.manifest.artifacts), ['en/work/fixture/chapter/opening', 'en/work/fixture/world'])
  assert.ok(compiled.report.largestObject <= 800)
  await assert.rejects(compile(wrap(make('world', 2000)), 800), /Oversized KV record en\/fixture\/world/)
  await assert.rejects(compile(wrap(make('discovery', 2000)), 800), /Oversized KV record en\/fixture\/discovery/)
})

test('full-slice CLI validates, builds, reports offline deltas and promotes only verified invocation bytes', async t => {
  const built = await translationFixture(pilotSources())
  t.after(built.close)
  const run = (command, ...args) => JSON.parse(execFileSync(process.execPath, [built.cli, command, ...args], { encoding: 'utf8' }))
  const full = ['--source-dir', built.sourcePath, '--reviews', built.reviewPath]
  const { reviewed, missing, ...counts } = run('validate', ...full)
  assert.equal(reviewed, 119)
  assert.deepEqual(missing, [])
  assert.deepEqual(run('extract', '--source-dir', built.sourcePath), counts)
  assert.equal(counts.homeScenePreviews, 4)
  assert.deepEqual([counts.home, counts.discovery, counts.apiPages, counts.storylines, counts.editorialPages,
    counts.interactiveStories, counts.choiceBranches], [25, 25, 61, 19, 8, 4, 8])
  assert.deepEqual(built.build(), built.report)
  const manifestPath = join(built.output, 'manifest.json')
  const offline = ['--dry-run', '--wrangler', '/nonexistent/wrangler']
  assert.equal(run('publish', ...full, ...offline).deltas, null)
  const diff = run('publish', ...full, ...offline, '--previous-manifest', manifestPath)
  assert.deepEqual(diff.deltas, { added: [], changed: [], removed: [] })
  assert.equal(diff.objects, built.report.objects)
  const worldFeed = join(built.sourcePath, 'worlds.json')
  const unmodified = await readFile(worldFeed, 'utf8')
  const malformed = JSON.parse(unmodified)
  malformed.items[0].scene_previews.pop()
  await writeFile(worldFeed, JSON.stringify(malformed))
  assert.throws(() => run('extract', '--source-dir', built.sourcePath), /Slice 2.2 inventory mismatch/)
  await writeFile(worldFeed, unmodified)

  const bebop = join(built.sourcePath, 'pilots', 'cowboy-bebop-tv')
  const scenePath = join(bebop, 'scenes', 'bar-visit.json')
  const sourceScene = await readFile(scenePath, 'utf8')
  const scene = JSON.parse(sourceScene)
  const wrongParentPath = join(bebop, 'chapters', 'stray-dog-strut.json')
  const sourceWrongParent = await readFile(wrongParentPath, 'utf8')
  const wrongParentDetail = JSON.parse(sourceWrongParent)
  const { chapter: wrongParent } = wrongParentDetail
  scene.scene.chapter_slug = wrongParent.slug
  scene.chapter = wrongParent
  scene.return_to.href = wrongParent.href + '#passage-bar-visit'
  await extract(scene, 'scene/bar-visit')
  await writeFile(scenePath, JSON.stringify(scene))
  const parentError = /Scene parent differs from overview or chapter membership cowboy-bebop-tv\/scene\/bar-visit/
  assert.throws(() => run('extract', '--source-dir', built.sourcePath), parentError)
  assert.throws(() => run('validate', ...full), parentError)
  await writeFile(scenePath, sourceScene)
  const parentPath = join(bebop, 'chapters', 'asteroid-blues.json')
  const sourceParent = await readFile(parentPath, 'utf8')
  await writeFile(parentPath, JSON.stringify({ ...JSON.parse(sourceParent), scenes: [] }))
  assert.throws(() => run('extract', '--source-dir', built.sourcePath), parentError)
  await writeFile(parentPath, sourceParent)

  const barVisit = JSON.parse(sourceParent).scenes.find(({ slug }) => slug === 'bar-visit')
  wrongParentDetail.scenes.push({ ...barVisit, chapter_slug: wrongParent.slug })
  await writeFile(wrongParentPath, JSON.stringify(wrongParentDetail))
  assert.throws(() => run('extract', '--source-dir', built.sourcePath), { status: 1, stderr: parentError, stdout: '' })
  assert.throws(() => run('validate', ...full), { status: 1, stderr: parentError, stdout: '' })
  await writeFile(wrongParentPath, sourceWrongParent)

  const remote = join(built.output, '..', 'remote')
  const reviewsB = join(remote, 'reviews')
  await mkdir(remote)
  await cp(built.reviewPath, reviewsB, { recursive: true })
  const pagePath = join(reviewsB, 'en', 'tidepost', 'world')
  const portable = JSON.parse(await readFile(pagePath + '.json', 'utf8'))
  const sidecar = JSON.parse(await readFile(pagePath + '.review.json', 'utf8'))
  portable.strings[Object.keys(portable.strings)[0]] = 'Release B'
  sidecar.review_digest = await reviewDigest({ ...sidecar, strings: portable.strings })
  await writeFile(pagePath + '.json', JSON.stringify(portable))
  await writeFile(pagePath + '.review.json', JSON.stringify(sidecar))

  const wrangler = join(remote, 'wrangler')
  await writeFile(wrangler, `#!${process.execPath}
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const [ , , scope, command, action, value ] = process.argv
const file = name => path.join(__dirname, name)
const store = JSON.parse(fs.readFileSync(file('kv.json'), 'utf8'))
if (scope !== 'kv') process.exit(3)
if (command === 'bulk' && action === 'put') {
  if (path.dirname(value) === JSON.parse(fs.readFileSync(file('shared-output.json'), 'utf8'))) process.exit(4)
  const batch = JSON.parse(fs.readFileSync(value, 'utf8'))
  const interrupted = fs.existsSync(file('interrupt')) && batch[0].key !== 'tr/v1/current'
  for (const entry of interrupted ? batch.slice(0, 1) : batch) store[entry.key] = entry.value
  fs.writeFileSync(file('kv.json'), JSON.stringify(store))
  if (interrupted) process.exit(5)
} else if (command === 'key' && action === 'get') {
  if (fs.existsSync(file('overlap.json'))) {
    const args = JSON.parse(fs.readFileSync(file('overlap.json'), 'utf8'))
    fs.unlinkSync(file('overlap.json'))
    execFileSync(process.execPath, args)
  }
  process.stdout.write((store[value] ?? '') + '\\n')
} else process.exit(6)
`, { mode: 0o700 })
  const storePath = join(remote, 'kv.json')
  const pointer = 'tr/v1/current'
  const oldPointer = JSON.stringify({ release: 'a'.repeat(64) })
  await writeFile(storePath, JSON.stringify({ [pointer]: oldPointer }))
  await writeFile(join(remote, 'shared-output.json'), JSON.stringify(built.output))
  const namespace = 'b'.repeat(32)
  const upload = ['--out', built.output, '--wrangler', wrangler, '--namespace-id', namespace, '--promotion-lock-dir', remote]
  const remoteArgs = upload.slice(2)
  const buildB = [built.cli, 'build', '--source-dir', built.sourcePath, '--reviews', reviewsB, '--out', built.output]
  const current = async () => JSON.parse(await readFile(storePath, 'utf8'))[pointer]
  await writeFile(join(remote, 'interrupt'), '')
  assert.throws(() => run('publish', ...full, ...upload), /Command failed/)
  assert.equal(await current(), oldPointer)
  await unlink(join(remote, 'interrupt'))
  await writeFile(join(remote, 'overlap.json'), JSON.stringify(buildB))
  const publishedA = run('publish', ...full, ...upload)
  assert.equal(publishedA.release, built.report.release)
  assert.equal(JSON.parse(await current()).release, publishedA.release)
  const [{ value: sharedPointer }] = JSON.parse(await readFile(join(built.output, 'pointer.json'), 'utf8'))
  assert.notEqual(sharedPointer, await current())
  const publishedB = run('publish', '--source-dir', built.sourcePath, '--reviews', reviewsB, ...upload)
  assert.equal(await current(), sharedPointer)

  const lock = join(remote, 'folio-translation-release-' + namespace)
  await mkdir(lock)
  assert.throws(() => run('rollback', '--release', publishedA.release, ...remoteArgs), /already locked/)
  await rmdir(lock)
  const store = JSON.parse(await readFile(storePath, 'utf8'))
  const artifact = Object.keys(store).find(key => key.startsWith('tr/v1/r/' + publishedA.release + '/') && key.endsWith('/catalog'))
  await writeFile(storePath, JSON.stringify({ ...store, [artifact]: 'corrupt' }))
  assert.throws(() => run('rollback', '--release', publishedA.release, ...remoteArgs), /Readback mismatch/)
  assert.equal(JSON.parse(await current()).release, publishedB.release)
  await writeFile(storePath, JSON.stringify(store))
  assert.deepEqual(run('rollback', '--release', publishedA.release, ...remoteArgs), { release: publishedA.release, promoted: true })
  assert.equal(JSON.parse(await current()).release, publishedA.release)
})

test('Japanese and Korean release screening validates each translated occurrence and leaves originals intact', async () => {
  const { validateTargets } = await import('../../../../../tools/global/translation-editorial.mjs')
  const model = syntheticSources()
  model.world.work.intro = '港口的故事從這裡開始，夜班郵差走過白帆港。'
  model.world.work.companion_topics = ['这个故事讲述了港口的往事。']
  model.world.work.title = '猫猫'
  model.world.characters[0].name = '猫猫'
  model.world.chapters[0].title = '第57話「港口の物語」'
  model.world.chapters[0].label = '16:9'
  const source = await extract(model.world, 'world')
  const raw = model.world.work.intro
  const extra = '/work/companion_topics/0'
  const extraSource = model.world.work.companion_topics[0]
  const testText = (locale, target) => () => validateTargets(source, { locale, strings: { [raw]: target }, extras: {} })
  for (const [locale, target] of [
    ['ja', '薬屋のひとりごと'], ['ja', '国と体についての物語です。'],
    ['ja', '２０２６年の第１話！'], ['ja', '気温は20°Cです。'], ['ko', '비밥호의 승무원'],
    ['ja', '厚さは10㎛です。'], ['ko', '저항은 10Ω이에요.'],
    ['ko', 'KBS에서 12화가 공개됐어요.'], ['ko', '기온이 20°C로 올랐어요.'],
  ]) assert.doesNotThrow(testText(locale, target))
  assert.doesNotThrow(() => validateTargets(source, { locale: 'ko', strings: { '16:9': '１６：９' } }))
  assert.throws(() => validateTargets(source, { locale: 'ja',
    strings: { '第57話「港口の物語」': 'これは第５７話・「港口の物語」の紹介です。' },
  }), /Copied Chinese source text/)
  for (const [locale, target] of [
    ['ja', '这个故事讲述了'], ['ja', '物語です。この話は、这 个 故 事 讲 述 了…'],
    ['ja', ' 港口的故事從這裡開始！ 夜班郵差走過白帆港 … '], ['ja', 'これは夜班郵差走過白帆港の話です。'],
    ['ja', '登場人物'], ['ja', 'Placeholder'], ['ja', 'Ｔ Ｏ Ｄ Ｏ'],
    ['ja', 'ここで、谁也没留意到。'], ['ja', 'これはまだＴ．Ｂ．Ｄ．です'], ['ja', '1'],
    ['ko', '港口的故事從這裡開始。'], ['ko', '승무원 这个故事讲述了'], ['ko', '검토됨 漢字'],
    ['ko', '漢字'], ['ko', 'CBC'], ['ko', '번역 필요'], ['ko', '1'], ['ko', '16:9'],
  ]) assert.throws(testText(locale, target), new RegExp(locale + ' /work/intro'))

  const record = { locale: 'ja', strings: {}, extras: { [extra]: { source: extraSource, target: 'この港にはどんな歴史がありますか？' } },
    originals: [{ path: '/work/title', source: '猫猫', lang: 'ja' }] }
  assert.doesNotThrow(() => validateTargets(source, record))
  assert.throws(() => validateTargets(source, { ...record, strings: { 猫猫: '猫猫 ' } }), /ja \/characters\/0\/name — Copied source text/)
  for (const [locale, target] of [
    ['ja', '物語です。这个故事讲述了'], ['ko', '승무원 这个故事讲述了'],
    ['ja', 'これはまだＴ．Ｂ．Ｄ．です'], ['ko', '메모 · Ｔ．Ｂ．Ｄ．'], ['ko', '1'],
  ]) {
    assert.throws(() => validateTargets(source, { ...record, locale, extras: { [extra]: { source: extraSource, target } } }),
      new RegExp(locale + ' ' + extra))
  }

  const pilot = pilotSources().works['apothecary-diaries-s3-2026'].world
  pilot.work.cast_title = '登场人物'
  const label = await extract(pilot, 'world')
  const approved = { locale: 'ja', strings: { 登场人物: '登場人物' }, extras: {} }
  assert.doesNotThrow(() => validateTargets(label, approved))
  assert.throws(() => validateTargets({ ...label, identity: { ...label.identity, page: 'discovery' } }, approved), /exact editorial approval/)
})

test('catalog profile accepts captured works beyond the pilots and enforces tri-locale agreement', async t => {
  const model = pilotSources(['en', 'ja', 'ko'])
  const work = { slug: 'catalog-extra', work_id: '00000000-0000-4000-8000-000000000401', revision: 1,
    title: '擷取作品', intro: '擷取作品的大綱', cast_title: '人物', edition_label: '2026 版本',
    origin: 'external', format: 'series', href: '/work/catalog-extra' }
  const chapter = { slug: 'first-light', href: work.href + '/chapter/first-light', title: '第一章', intro: '黎明。', label: '第 1 集', episode: 1 }
  const person = { slug: 'guide', href: work.href + '/character/guide', name: '嚮導', role: '引路人' }
  const scene = { slug: 'harbor', href: work.href + '/scene/harbor', chapter_slug: chapter.slug, title: '港口', place: '碼頭' }
  model.works[work.slug] = {
    world: { work, chapters: [chapter], characters: [person], scenes: [scene],
      storylines: [{ slug: 'main', title: '主線', chapters: [chapter] }], completed_scope: null, reader_intro: null },
    'chapter/first-light': { work, chapter, next_chapter: null, scenes: [scene],
      blocks: [{ key: 'dawn', anchors: ['passage-harbor'], text: '天亮了。' }] },
    'character/guide': { work, character: person, intro: '嚮導抵達港口。', appearances: [chapter], scene_previews: [scene] },
    'scene/harbor': { work, chapter, scene: { ...scene, text: '潮聲響起。' }, scene_cast: [person], attribution: [],
      return_to: { block_key: 'dawn', href: chapter.href + '#passage-harbor' } },
  }
  // Swap one empty fixture card for the captured work so the catalog keeps 25 rows.
  for (const page of ['home', 'discovery']) {
    model.listings[page].items = model.listings[page].items.filter(item => item.slug !== 'fixture-4')
  }
  model.listings.home.items.push({ ...work, scene_previews: [] })
  model.listings.discovery.items.push({ ...work, chapters: [chapter], characters: [person], scene })
  const built = await translationFixture(model)
  t.after(built.close)
  const args = ['--profile', 'catalog', '--source-dir', built.sourcePath, '--reviews', built.reviewPath]
  const run = (command, ...rest) => JSON.parse(execFileSync(process.execPath, [built.cli, command, ...args, ...rest], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  }))
  const validated = run('validate')
  assert.equal(validated.reviewed, 369)
  assert.deepEqual(validated.missing, [])
  assert.equal(validated.apiPages, 65)
  assert.throws(() => run('build', '--locale', 'ja'), /--locale is not allowed/)
  const catalog = join(built.output, '..', 'catalog')
  const compiled = run('build', '--out', catalog)
  assert.equal(compiled.objects, 16)
  const manifest = JSON.parse(await readFile(join(catalog, 'manifest.json'), 'utf8'))
  assert.equal(Object.keys(manifest.artifacts).length, 15)
  assert.equal(Object.keys(manifest.inventory).length, 369)
  assert.ok(manifest.artifacts['ja/work/catalog-extra'])

  const page = join(built.reviewPath, 'ko', work.slug, 'chapter', 'first-light')
  const portable = await readFile(page + '.json', 'utf8')
  const sidecar = await readFile(page + '.review.json', 'utf8')
  await unlink(page + '.json')
  await unlink(page + '.review.json')
  assert.throws(() => run('validate'), /Missing ko\/catalog-extra\/chapter\/first-light/)
  await writeFile(page + '.json', portable)
  await writeFile(page + '.review.json', sidecar)
  assert.deepEqual(run('validate').missing, [])

  // Only the catalog profile screens the whole tri-locale set for a single
  // declared original language per field.
  const conflicting = await translationFixture({ ...model,
    originals: (locale, id, field) => id.work === work.slug && field.path === '/work/title' && locale !== 'en' ? locale : undefined })
  t.after(conflicting.close)
  assert.throws(() => JSON.parse(execFileSync(process.execPath, [conflicting.cli, 'validate', '--profile', 'catalog',
    '--source-dir', conflicting.sourcePath, '--reviews', conflicting.reviewPath], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })),
  /conflicting original languages at \/work\/title/)
})

test('Slice 2.4 requires all three reviewed inventories and verifies immutable objects before pointer promotion', async t => {
  const model = pilotSources(['en', 'ja', 'ko'])
  const world = model.works.tidepost['chapter/night-courier']
  world.attribution = [{ uri: 'https://source.example/edition', locator: '原典を参照' }]
  const built = await translationFixture({ ...model, originals: (_, id, field) => id.work === 'tidepost' &&
    id.page === 'chapter/night-courier' && field.path === '/attribution/0/locator' ? 'ja' : undefined })
  t.after(built.close)
  const releaseArgs = ['--profile', 'slice-2.4', '--source-dir', built.sourcePath, '--reviews', built.reviewPath]
  const run = (command, ...args) => JSON.parse(execFileSync(process.execPath, [built.cli, command, ...releaseArgs, ...args], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  }))
  assert.equal(run('validate').reviewed, 357)
  for (const locale of model.locales) {
    const result = run('validate', '--locale', locale)
    assert.equal(result.reviewed, 119)
    assert.deepEqual(result.missing, [])
  }
  assert.throws(() => run('validate', '--locale', 'zh'), /Unknown target locale/)
  assert.throws(() => run('validate', '--locale='), /Unknown target locale/)
  assert.throws(() => run('build', '--locale', 'ja'), /--locale is not allowed/)
  assert.throws(() => run('publish', '--locale', 'ko', '--dry-run'), /--locale is not allowed/)
  assert.throws(() => run('publish', '--locale=', '--dry-run'), /Unknown target locale/)
  assert.throws(() => run('validate', '--editorial', 'none'), /requires bundled editorial/)

  const manifest = JSON.parse(await readFile(join(built.output, 'manifest.json'), 'utf8'))
  assert.deepEqual(manifest.locales, model.locales)
  assert.equal(Object.keys(manifest.inventory).length, 357)
  assert.equal(Object.keys(manifest.artifacts).length, 12)
  const one = join(built.output, '..', 'one')
  const two = join(built.output, '..', 'two')
  const compiled = run('build', '--out', one)
  assert.deepEqual(run('build', '--out', two), compiled)
  assert.deepEqual(await readFile(join(one, 'objects-0001.json')), await readFile(join(two, 'objects-0001.json')))
  assert.equal(compiled.objects, 13)
  const dryRun = run('publish', '--dry-run')
  assert.equal(dryRun.release, compiled.release)
  assert.equal(dryRun.batches, 1)
  const objects = JSON.parse(await readFile(join(one, 'objects-0001.json'), 'utf8'))
  assert.deepEqual(objects.map(({ key }) => key.split('/').slice(4).join('/')).sort(),
    ['manifest', ...model.locales.flatMap(locale => [
      locale + '/catalog', ...Object.keys(model.works).map(work => locale + '/work/' + work),
    ])].sort())

  const records = new Map()
  for (const { key, value } of objects) {
    if (key.endsWith('/manifest')) continue
    const pages = Object.values(JSON.parse(value))
    const rows = key.endsWith('/catalog') ? pages.flatMap(Object.values) : pages
    for (const record of rows) records.set([record.locale, record.work, record.page].join('/'), { record, status: 'complete' })
  }
  const limit = 2 * Math.max(...objects.map(({ value }) => Buffer.byteLength(value)))
  for (const key of ['ja/tidepost/world', 'ja/tidepost/chapter/night-courier']) {
    records.get(key).record.strings.padding = 'x'.repeat(Math.ceil(limit * 0.6))
  }
  assert.ok((await compile({ records, missing: [] }, limit)).report.objects > 13)
  await assert.rejects(compile({ records, missing: [] }, limit, 'slice-2.4'), /requires exactly 13 objects/)

  const incomplete = join(built.output, '..', 'incomplete')
  for (const locale of ['en', 'ja']) await cp(join(built.reviewPath, locale), join(incomplete, locale), { recursive: true })
  assert.throws(() => run('validate', '--reviews', incomplete), /Missing ko\/.*\/home/)
  assert.equal(run('validate', '--reviews', incomplete, '--locale', 'ja').reviewed, 119)
  const nested = join(built.reviewPath, 'ja', 'tidepost', 'chapter', 'night-courier')
  const sidecarFile = nested + '.review.json'
  const validSidecar = await readFile(sidecarFile, 'utf8')
  const sidecar = JSON.parse(validSidecar)
  const { strings } = JSON.parse(await readFile(nested + '.json', 'utf8'))
  delete sidecar.originals
  sidecar.review_digest = await reviewDigest({ ...sidecar, strings })
  await writeFile(sidecarFile, JSON.stringify(sidecar))
  assert.throws(() => run('validate', '--locale', 'ja'), /Missing original language at \/attribution\/0\/locator/)
  await writeFile(sidecarFile, validSidecar)

  const wrangler = join(built.output, '..', 'bad-readback')
  await writeFile(wrangler, `#!${process.execPath}
const fs = require('node:fs')
const [, , scope, command, verb, file] = process.argv
if (scope !== 'kv') process.exit(2)
if (command === 'bulk' && verb === 'put') {
  const rows = JSON.parse(fs.readFileSync(file, 'utf8'))
  if (rows.some(({ key }) => key === 'tr/v1/current')) fs.writeFileSync(__filename + '.promoted', '')
} else if (command === 'key' && verb === 'get') {
  process.stdout.write('corrupt\\n')
} else process.exit(2)
`, { mode: 0o700 })
  assert.throws(() => run('publish', '--out', one, '--wrangler', wrangler, '--namespace-id', 'b'.repeat(32),
    '--promotion-lock-dir', one), /Readback mismatch/)
  await assert.rejects(readFile(wrangler + '.promoted'), { code: 'ENOENT' })
})
