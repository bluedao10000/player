import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { extract, reviewDigest, schema } from '../src/features/translations/core.ts'
import { bundledEditorial, editorialPages, editorialSource } from '../src/features/translations/editorial.ts'

const cli = fileURLToPath(new URL('../../../../../tools/global/translations.mjs', import.meta.url))
const labels = { en: 'Reviewed', ja: '翻訳済み', ko: '검토됨' }

export async function translationFixture({ listings, works, locales = ['en', 'ja', 'ko'], exclude = () => false,
  partial = () => false, omit = () => false, target, originals } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'folio-translations-'))
  const sourcePath = join(dir, 'source')
  const reviewPath = join(dir, 'reviews')
  const output = join(dir, 'output')
  async function save(path, value) {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, JSON.stringify(value))
  }
  async function review(source) {
    const { identity, fields } = source
    for (const locale of locales) {
      if (exclude(locale, identity)) continue
      const designated = fields.flatMap(field => {
        const lang = originals?.(locale, identity, field) ?? (field.kind === 'original' && field.raw?.trim() ? 'zh-CN' : undefined)
        return lang ? [{ path: field.path, source: field.raw, lang }] : []
      })
      const entries = fields.filter(field => field.required && !omit(locale, identity, field) &&
        !designated.some(original => original.path === field.path))
      const reviewed = partial(locale, identity) ? entries.slice(0, 1) : entries
      const text = field => target?.(locale, identity, field) ?? labels[locale] + ' ' + identity.work + ' ' + identity.page + ' ' + field.path
      const strings = Object.fromEntries(reviewed.filter(field => field.kind === 'portable').map(field => [field.raw, text(field)]))
      const extras = Object.fromEntries(reviewed.filter(field => field.kind === 'extra').map(field => [field.path, { source: field.raw, target: text(field) }]))
      const portable = { work: identity.work, page: identity.page, locale, revision: identity.public_revision, strings }
      const record = { ...identity, schema, locale, source_hash: source.hash, review_status: 'reviewed', extras, strings,
        ...(designated.length ? { originals: designated } : {}) }
      const review_digest = await reviewDigest(record)
      const { strings: _, ...sidecar } = record
      const path = join(reviewPath, locale, identity.work, identity.page)
      await save(path + '.json', portable)
      await save(path + '.review.json', { ...sidecar, review_digest })
    }
  }
  for (const [page, body] of Object.entries(listings)) {
    await save(join(sourcePath, page === 'home' ? 'worlds.json' : 'discovery.json'), body)
    for (const row of body.items) await review(await extract(row, page))
  }
  for (const [work, entries] of Object.entries(works)) {
    for (const [page, body] of Object.entries(entries)) {
      if (page === 'world') await save(join(sourcePath, 'world_' + work + '.json'), body)
      else {
        const [kind, slug] = page.split('/')
        await save(join(sourcePath, 'pilots', work, kind + 's', slug + '.json'), body)
      }
      await review(await extract(body, page))
    }
    if (work === 'tidepost') {
      for (const page of editorialPages) {
        if (!bundledEditorial(page)) throw new Error('Missing fixture editorial entry')
        await review(await editorialSource(page, entries.world.work.work_id))
      }
    }
  }
  const args = ['build', '--profile', 'synthetic', '--source-dir', sourcePath, '--reviews', reviewPath, '--out', output]
  const build = () => JSON.parse(execFileSync(process.execPath, [cli, ...args], { encoding: 'utf8' }))
  const report = build()
  const map = new Map()
  for (const file of await readdir(output)) {
    if (!/^(?:pointer|objects-\d+)\.json$/.test(file)) continue
    for (const { key, value } of JSON.parse(await readFile(join(output, file), 'utf8'))) map.set(key, value)
  }
  return { map, report, build, output, sourcePath, reviewPath, args, cli,
    binding: { async get(key) { return map.get(key) ?? null } }, close: () => rm(dir, { recursive: true, force: true }) }
}

export function pilotSources(locales = ['en']) {
  const dimensions = [
    ['apothecary-diaries-s3-2026', 9, 9, 3, 9],
    ['cowboy-bebop-tv', 10, 10, 8, 9],
    ['tidepost', 4, 2, 3, 1],
  ]
  const worlds = {}
  const home = []
  const discovery = []
  const range = n => Array.from({ length: n }, (_, i) => i + 1)
  const card = (slug, id) => ({
    slug, work_id: '00000000-0000-4000-8000-' + String(id).padStart(12, '0'),
    title: '作品' + id, intro: '故事大綱', revision: 1, edition_label: '2026 版本',
    href: '/work/' + slug,
  })
  for (const [index, [slug, chapterCount, sceneCount, castCount, lineCount]] of dimensions.entries()) {
    const work = card(slug, index + 1)
    const chapters = (slug === 'tidepost' ? editorialPages.filter(page => page.startsWith('editorial/story/')).map(page => page.split('/').at(-1))
      : range(chapterCount).map(n => (slug === 'cowboy-bebop-tv' && ['asteroid-blues', 'stray-dog-strut'][n - 1]) || 'chapter-' + n)).map((key, i) => ({
      slug: key, href: work.href + '/chapter/' + key, title: '章節 ' + (i + 1),
    }))
    const scenes = range(sceneCount).map(n => {
      const key = slug === 'cowboy-bebop-tv' && n === 1 ? 'bar-visit' : 'scene-' + n
      return { slug: key, href: work.href + '/scene/' + key, title: '場景 ' + n, chapter_slug: chapters[n - 1].slug }
    })
    const characters = range(castCount).map(n => {
      const key = slug === 'tidepost' && n === 1 ? 'mio' : 'person-' + n
      return { slug: key, href: work.href + '/character/' + key, name: '角色 ' + n }
    })
    const entries = { world: { work, chapters, scenes, characters, storylines: range(lineCount).map(n => ({
      slug: 'storyline-' + n, title: '故事線 ' + n, chapters: chapters.slice(0, n),
    })) } }
    for (const chapter of chapters) entries['chapter/' + chapter.slug] = {
      work, chapter, blocks: [{ key: 'opening', anchors: [], text: '第一段。' }],
      scenes: scenes.filter(scene => scene.chapter_slug === chapter.slug),
    }
    for (const character of characters) entries['character/' + character.slug] = { work, character, appearances: chapters }
    for (const scene of scenes) {
      const chapter = chapters.find(item => item.slug === scene.chapter_slug)
      entries['scene/' + scene.slug] = {
        work, chapter, scene, scene_cast: characters, return_to: { href: chapter.href + '#passage-' + scene.slug },
      }
    }
    worlds[slug] = entries
    home.push({ ...work, scene_previews: scenes.slice(0, index === 0 ? 2 : 1) })
    discovery.push({ ...work, chapters, characters, scene: scenes[0] })
  }
  for (const id of range(22).map(n => n + dimensions.length)) {
    const work = card('fixture-' + id, id)
    home.push({ ...work, scene_previews: [] })
    discovery.push({ ...work, chapters: [], characters: [], scene: null })
  }
  return { listings: { home: { items: home }, discovery: { items: discovery } }, works: worlds, locales }
}

export function syntheticSources() {
  const work = {
    slug: 'fixture-world', work_id: '00000000-0000-4000-8000-000000000091', revision: 1,
    title: '測試作品', intro: '故事大綱', cast_title: '主要人物', edition_label: '2026 版本',
    origin: 'external', format: 'series', href: '/work/fixture-world',
  }
  const chapter = { slug: 'opening', href: work.href + '/chapter/opening', title: '章節開場', intro: '門打開了。', label: '第 1 集', episode: 1 }
  const person = { slug: 'guide', href: work.href + '/character/guide', name: '嚮導', role: '引路人' }
  const scene = { slug: 'station', href: work.href + '/scene/station', chapter_slug: chapter.slug, title: '車站', place: '月臺' }
  const world = { work, chapters: [chapter], characters: [person], scenes: [scene], storylines: [], completed_scope: null, reader_intro: null }
  const chapterDetail = {
    work, chapter, next_chapter: null, scenes: [scene], research: null, reader_passages: null, accepted_art: null,
    content_kind: 'editorial_guide', attribution: [], blocks: [{ key: 'arrival', anchors: ['passage-station'], text: '第一段。' }],
  }
  const characterDetail = { work, character: person, intro: '嚮導來到車站。', appearances: [chapter], scene_previews: [scene] }
  const sceneDetail = { work, chapter, scene: { ...scene, text: '開門聲迴響。' }, scene_cast: [person], attribution: [],
    return_to: { block_key: 'arrival', href: chapter.href + '#passage-station' } }
  const other = { ...work, slug: 'other-work', work_id: '00000000-0000-4000-8000-000000000092', href: '/work/other-work', title: '另一個作品' }
  return {
    work, world, chapterDetail, characterDetail, sceneDetail,
    listings: {
      home: { items: [{ ...work, scene_previews: [scene] }, { ...other, scene_previews: [] }] },
      discovery: { items: [{ ...work, chapters: [chapter], characters: [person], scene }, { ...other, chapters: [], characters: [], scene: null }] },
    },
    works: { [work.slug]: { world, 'chapter/opening': chapterDetail, 'character/guide': characterDetail, 'scene/station': sceneDetail } },
  }
}
