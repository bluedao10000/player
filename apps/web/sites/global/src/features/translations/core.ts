import type { FieldProvenance, Localized, TranslationMeta, TranslationStatus } from '@anime/global-shared/translation-types'
import { registry, supportedLocales, type TargetLocale } from '../i18n/registry.ts'

export const schema = 1
export const targetLocales = supportedLocales.filter((locale): locale is TargetLocale => locale !== 'zh')
export const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
export const uuidPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
export const digestPattern = /^[0-9a-f]{64}$/
export const normalizeText = (text: string) => text.replace(/\r\n?/g, '\n').normalize('NFC')
export const pointerPart = (key: string) => key.replace(/~/g, '~0').replace(/\//g, '~1')
export const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

export function canonical(value: unknown, normalize = true): string {
  if (typeof value === 'string') return JSON.stringify(normalize ? normalizeText(value) : value)
  if (typeof value === 'number' && (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value)))) {
    throw new Error('Unsafe JSON number')
  }
  if (Array.isArray(value)) return '[' + value.map(item => canonical(item, normalize)).join(',') + ']'
  if (object(value)) {
    return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key], normalize)).join(',') + '}'
  }
  if (value === null || typeof value === 'boolean' || typeof value === 'number') return JSON.stringify(value)
  throw new Error('Non-JSON value')
}

// Scan before coercion, including keys that JSON.parse would silently overwrite.
export function parseStrict(raw: string): unknown {
  const token = /[\t\r\n ]*("(?:[^"\\\x00-\x1f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"|true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|[{}\[\]:,])/y
  let position = 0
  let next = ''
  function advance() {
    token.lastIndex = position
    const match = token.exec(raw)
    if (!match && !/^[\t\r\n ]*$/.test(raw.slice(position))) throw new Error('Invalid JSON token')
    next = match?.[1] ?? ''
    position = match ? token.lastIndex : raw.length
  }
  function consume(expected: string) {
    if (next !== expected) throw new Error('Invalid JSON syntax')
    advance()
  }
  const peek = () => next
  function value(depth: number, member?: string) {
    if (depth > 128 || !next) throw new Error('Invalid JSON nesting')
    if (next === '{' || next === '[') {
      const map = next === '{'
      const end = map ? '}' : ']'
      const seen = new Set<string>()
      advance()
      if (peek() !== end) {
        do {
          if (peek() === ',') advance()
          let key: string | undefined
          if (map) {
            if (!next.startsWith('"')) throw new Error('Invalid JSON key')
            key = JSON.parse(next) as string
            if (seen.has(key)) throw new Error('Duplicate JSON key')
            seen.add(key)
            advance()
            consume(':')
          }
          value(depth + 1, key)
        } while (peek() === ',')
      }
      consume(end)
      return
    }
    if (/^-?\d/.test(next)) {
      const number = Number(next)
      if ((member === 'revision' || member === 'public_revision') &&
          (!/^[1-9]\d*$/.test(next) || !Number.isSafeInteger(number))) throw new Error('Invalid revision token')
      if (!Number.isFinite(number) || (Number.isInteger(number) && !Number.isSafeInteger(number))) {
        throw new Error('Unsafe JSON number')
      }
    }
    advance()
  }
  advance()
  value(0)
  if (next) throw new Error('Trailing JSON data')
  return JSON.parse(raw)
}

export async function digest(text: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('')
}

export type Identity = { work: string; work_id: string; page: string; public_revision: number; revision_domain: 'public' | 'bundled-editorial' }
export type Field = { path: string; raw: string | null; kind: 'portable' | 'extra' | 'original'; required: boolean }
export type Source = { identity: Identity; fields: Field[]; hash: string }

const portable = new Set('title name label intro text role premise setting world_setting place edition_label cast_title caption description summary'.split(' '))
const containers = new Set('work chapters characters scenes storylines reader_intro completed_scope picks opening_scene chapter next_chapter scene scene_cast character appearances scene_previews blocks reader_passages research paragraphs cites attribution accepted_art return_to topics companion_topics options replies connections stops'.split(' '))
const structure = new Set('slug work_id work_slug revision id href chapter_slug chapter key block block_key anchors anchor episode first last format content_kind story_order kind story origin external_id read_state locator url uri sentence'.split(' '))
const extra = new Set('image_caption category alt location scene options replies quote connections detail topics companion_topics'.split(' '))
const originals = new Set(['original_name', 'quote', 'locator'])
const media = new Set(['image', 'hero_asset_key', 'portrait'])
const extraArrays = new Set(['topics', 'companion_topics', 'options', 'replies'])
const operational = new Set(['run_id', 'created_at', 'updated_at', 'published_at', 'generated_at', 'telemetry',
  '_i18n', 'translation_status', '_folio_editorial', 'reviewedLocales'])

function childAddress(href: unknown, work: string, kind: string, slug: string) {
  return href === `/work/${work}/${kind}/${slug}` || work === 'tidepost' &&
    (kind === 'chapter' && href === '/story/' + slug || kind === 'character' && slug === 'mio' && href === '/character/mio')
}

function validSlug(value: unknown): value is string {
  return typeof value === 'string' && slugPattern.test(value)
}

function members(value: unknown, path: string, check: (member: unknown) => string) {
  const ids = new Set<string>()
  if (value === undefined || value === null) return ids
  if (!Array.isArray(value)) throw new Error('Invalid collection ' + path)
  for (const item of value) {
    const id = check(item)
    if (ids.has(id)) throw new Error('Duplicate ' + path + ' member ' + id)
    ids.add(id)
  }
  return ids
}

function validateRelationships(body: Record<string, unknown>, { work, work_id, page }: Identity) {
  function child(value: unknown, kind: string, chapter?: unknown) {
    if (!object(value) || !validSlug(value.slug) || !childAddress(value.href, work, kind, value.slug) ||
        (Object.hasOwn(value, 'work_id') && value.work_id !== work_id) ||
        (Object.hasOwn(value, 'work_slug') && value.work_slug !== work) ||
        (kind === 'scene' && (!validSlug(value.chapter_slug) || (chapter !== undefined && value.chapter_slug !== chapter)))) {
      throw new Error('Invalid ' + kind + ' identity or parent')
    }
    return value.slug
  }

  function linkedScene(value: unknown, chapters?: Set<string>) {
    const slug = child(value, 'scene')
    if (chapters && !chapters.has((value as { chapter_slug: string }).chapter_slug)) throw new Error('Unknown scene chapter')
    return slug
  }

  function artwork(value: unknown, chapters?: Set<string>) {
    if (!object(value) || !validSlug(value.chapter) || (chapters && !chapters.has(value.chapter)) ||
        typeof value.block !== 'string' || !value.block || typeof value.anchor !== 'string' || !value.anchor) {
      throw new Error('Invalid artwork chapter or anchor')
    }
    return canonical([value.chapter, value.anchor, mediaIdentity(value.image)], false)
  }

  if (page === 'home') {
    members(body.scene_previews, 'scene previews', value => linkedScene(value))
  } else if (page === 'discovery' || page === 'world') {
    const chapters = members(body.chapters, 'chapters', value => child(value, 'chapter'))
    members(body.characters, 'characters', value => child(value, 'character'))
    if (page === 'discovery' && body.scene != null) linkedScene(body.scene, chapters)
    if (page === 'world') {
      const scenes = members(body.scenes, 'scenes', value => linkedScene(value, Array.isArray(body.chapters) ? chapters : undefined))
      if (body.opening_scene != null && (!object(body.opening_scene) || !validSlug(body.opening_scene.slug) ||
          !scenes.has(body.opening_scene.slug) || body.opening_scene.story_order !== 1)) throw new Error('Invalid opening scene')
      members(body.storylines, 'storylines', value => {
        if (!object(value) || !validSlug(value.slug)) throw new Error('Invalid storyline identity')
        members(value.chapters, 'storyline chapters', item => {
          const slug = child(item, 'chapter')
          if (Array.isArray(body.chapters) && !chapters.has(slug)) throw new Error('Unknown storyline chapter ' + slug)
          return slug
        })
        return value.slug
      })
      if (object(body.completed_scope)) {
        members(body.completed_scope.picks, 'gallery artwork', value => artwork(value, Array.isArray(body.chapters) ? chapters : undefined))
      }
    }
  } else {
    const [kind, slug] = page.split('/')
    if (child(body[kind], kind) !== slug) throw new Error('Invalid source page identity')
    if (kind === 'chapter') {
      if (body.next_chapter != null && child(body.next_chapter, 'chapter') === slug) throw new Error('Repeated next chapter')
      members(body.scenes, 'chapter scenes', value => child(value, 'scene', slug))
      const chapters = new Set([slug])
      members(body.accepted_art, 'chapter artwork', value => artwork(value, chapters))
    } else if (kind === 'character') {
      const appearances = members(body.appearances, 'character appearances', value => child(value, 'chapter'))
      members(body.scene_previews, 'scene previews', value => linkedScene(value, Array.isArray(body.appearances) ? appearances : undefined))
    } else if (kind === 'scene') {
      const chapter = child(body.chapter, 'chapter')
      child(body.scene, 'scene', chapter)
      members(body.scene_cast, 'scene cast', value => child(value, 'character'))
      const destination = body.return_to
      if (!object(destination) || typeof destination.href !== 'string') throw new Error('Missing scene return destination')
      const [href, fragment, ...rest] = destination.href.split('#')
      if (!childAddress(href, work, 'chapter', chapter) || rest.length ||
          (fragment !== undefined && fragment !== 'passage-' + slug)) throw new Error('Invalid scene return destination')
    }
  }
}

export function mediaIdentity(value: unknown) {
  if (typeof value !== 'string') return null
  if (/^data:/i.test(value)) return 'embedded'
  // A delivery URL already identifies the artwork by path. Keep its host and
  // fragment because those can change whether the renderer accepts the URL.
  return value.replace(/^(https?:\/\/[^/]+)?(\/i\/[a-f0-9-]+)\?[^#]*/i, '$1$2')
}

export function capturedSceneParent(detail: Record<string, unknown>, card: Record<string, unknown>,
  chapters: ReadonlyMap<string, Record<string, unknown>>) {
  const { scene, chapter, return_to: destination } = detail
  if (!object(scene) || !object(chapter) || !object(destination) || typeof destination.href !== 'string' ||
      !validSlug(card.chapter_slug) || scene.chapter_slug !== card.chapter_slug || chapter.slug !== card.chapter_slug) return false
  const captured = chapters.get(card.chapter_slug)
  return Boolean(captured && object(captured.chapter) && captured.chapter.href === chapter.href &&
    destination.href.split('#')[0] === chapter.href && Array.isArray(captured.scenes) &&
    captured.scenes.some(member => object(member) && member.slug === card.slug && member.href === card.href))
}


export function chapterFormatFact(label: unknown, film = false) {
  if (typeof label !== 'string') return false
  const text = label.trim().normalize('NFKC')
  return /^第\s*[0-9]+\s*集$/u.test(text) || (film && (!text || text === '全片'))
}

export async function extract(body: Record<string, unknown>, page: string, editorialIdentity?: Identity): Promise<Source> {
  const listing = page === 'home' || page === 'discovery'
  const work = listing ? body : body.work
  const identity: Identity = editorialIdentity ?? (() => {
    if (!object(work) || typeof work.slug !== 'string' || !slugPattern.test(work.slug) ||
        typeof work.work_id !== 'string' || !uuidPattern.test(work.work_id) ||
        typeof work.revision !== 'number' || !Number.isSafeInteger(work.revision) || work.revision < 1) {
      throw new Error('Invalid source work identity')
    }
    if (!listing && page !== 'world' && !/^(?:chapter|scene|character)\/[a-z0-9]+(?:-[a-z0-9]+)*$/.test(page)) throw new Error('Invalid source page')
    if (work.href !== '/work/' + work.slug) throw new Error('Invalid source work address')
    return { work: work.slug, work_id: work.work_id, page, public_revision: work.revision, revision_domain: 'public' }
  })()
  if (!editorialIdentity) validateRelationships(body, identity)
  const fields: Field[] = []
  const membership: unknown[] = []
  const editorial = !!editorialIdentity
  const film = object(work) && work.format === 'film'
  const requiredReading = body.reader_passages != null ? 'reader_passages' : body.research != null ? 'research' : 'blocks'

  function containsFingerprintField(value: unknown): boolean {
    if (Array.isArray(value)) return value.some(containsFingerprintField)
    return object(value) && Object.entries(value).some(([key, child]) => !operational.has(key) &&
      (media.has(key) || portable.has(key) && (typeof child === 'string' || child === null) || containsFingerprintField(child)))
  }

  function walk(value: unknown, path: string, key: string, parent?: Record<string, unknown>) {
    if (Array.isArray(value)) {
      membership.push([path, 'array', value.length])
      value.forEach((item, index) => walk(item, path + '/' + index, key))
      return
    }
    if (object(value)) {
      membership.push([path, 'object'])
      for (const child of Object.keys(value).sort()) {
        const next = value[child]
        if (operational.has(child)) continue
        if (media.has(child)) {
          membership.push([path + '/' + pointerPart(child), 'media', mediaIdentity(next)])
          continue
        }
        if (editorial || portable.has(child) || containers.has(child) || structure.has(child) ||
            originals.has(child) || child === 'image_caption' || child === 'image_credit' || containsFingerprintField(next)) {
          walk(next, path + '/' + pointerPart(child), child, value)
        }
      }
      return
    }
    const portableMember = parent !== undefined && portable.has(key)
    const original = parent !== undefined && ((!editorial && originals.has(key)) || (key === 'image_credit' && value !== 'AI 场景插画'))
    const translatedExtra = (parent !== undefined && (extra.has(key) || key === 'image_credit')) ||
      extraArrays.has(key) || (editorial && path.startsWith('/connections/'))
    if ((original || portableMember || translatedExtra) && (typeof value === 'string' || value === null)) {
      const prose = /^\/(blocks|research|reader_passages)\//.exec(path)?.[1]
      const shown = !prose || page.startsWith('chapter/') && (prose === requiredReading ||
        prose === 'blocks' && requiredReading === 'research' && Array.isArray(parent?.anchors) && parent.anchors.length > 0)
      fields.push({ path, raw: value, kind: original ? 'original' : editorial || !portableMember ? 'extra' : 'portable',
        required: !!value && shown && !original && !(key === 'label' && chapterFormatFact(value, film)) })
    } else {
      membership.push([path, key === 'revision' && typeof value === 'number' ? String(value) : value])
    }
  }
  walk(body, '', '')
  const identityForHash = { ...identity, public_revision: String(identity.public_revision) }
  const hash = await digest('folio.tr.source.v1\n' + canonical([identityForHash, membership, fields.map(({ path, raw }) => [path, raw])]))
  return { identity, fields, hash }
}

export type Extra = { source: string; target: string }
export type Original = { path: string; source: string; lang: string }
export type RecordData = Identity & {
  schema: number
  locale: TargetLocale
  review_status: 'reviewed'
  source_hash: string
  strings: Record<string, string>
  extras: Record<string, Extra>
  originals?: Original[]
  review_digest: string
  title_attribution?: string
}
export type Manifest = {
  schema: number
  locales: TargetLocale[]
  inventory: Record<string, { artifact: string; dependencies: string[] }>
  artifacts: Record<string, string>
}
export function validManifest(value: unknown): value is Manifest {
  if (!object(value) || value.schema !== schema || !Array.isArray(value.locales) ||
      !value.locales.every(locale => targetLocales.includes(locale)) || !object(value.inventory) ||
      !object(value.artifacts)) return false
  return Object.entries(value.artifacts).every(([key, hash]) =>
    /^(en|ja|ko)\/(?:catalog(?:\/(?:home|discovery)\/[a-z0-9-]+)?|work\/[a-z0-9/-]+)$/.test(key) &&
    typeof hash === 'string' && digestPattern.test(hash)) &&
    Object.values(value.inventory).every(page => object(page) && typeof page.artifact === 'string' &&
      Object.hasOwn(value.artifacts as object, page.artifact) && Array.isArray(page.dependencies) &&
      page.dependencies.every(dependency => typeof dependency === 'string'))
}
export const recordKey = (locale: TargetLocale, work: string, page: string) => `${locale}/${work}/${page}`
export const reviewDigest = ({ review_digest: _digest, review_status: _status, ...record }: RecordData) =>
  digest('folio.tr.review.v1\n' + canonical({ ...record, public_revision: String(record.public_revision) }))

export function targetTextIssue(target: unknown, locale: TargetLocale) {
  if (typeof target !== 'string' || !target.trim()) return 'Invalid target text'
  if (locale === 'en' && /\p{Script=Han}/u.test(target)) return 'Unexpected Han script in English target'
}

export function checkMappings(source: Source, record: RecordData) {
  if (record.schema !== schema || !targetLocales.includes(record.locale) || record.review_status !== 'reviewed' ||
      record.source_hash !== source.hash || Object.entries(source.identity).some(([key, value]) => record[key as keyof Identity] !== value) ||
      !object(record.strings) || !object(record.extras)) return false

  const byPath = new Map(source.fields.map(field => [field.path, field]))
  const originalPaths = new Map<string, Original>()
  if (record.originals !== undefined && !Array.isArray(record.originals)) return false
  for (const original of record.originals ?? []) {
    if (!object(original) || Object.keys(original).length !== 3 || typeof original.path !== 'string' ||
        typeof original.source !== 'string' || !original.source.trim() || typeof original.lang !== 'string' ||
        originalPaths.has(original.path)) return false
    const field = byPath.get(original.path)
    if (field?.raw !== original.source || (field.kind !== 'original' && !/\/(?:name|title|quote)$/.test(field.path))) return false
    try {
      if (!Intl.getCanonicalLocales(original.lang).length) return false
    } catch { return false }
    originalPaths.set(original.path, original)
  }
  const portableTexts = new Map<string, Field[]>()
  for (const field of source.fields) {
    if (field.kind !== 'portable' || !field.raw) continue
    const occurrences = portableTexts.get(field.raw) ?? []
    occurrences.push(field)
    portableTexts.set(field.raw, occurrences)
  }
  const extraPaths = new Map(source.fields.filter(field => field.kind === 'extra' && field.raw).map(field => [field.path, field.raw]))
  const validTarget = (target: unknown): target is string => !targetTextIssue(target, record.locale)
  const sameWords = (raw: string, target: string) => normalizeText(raw) === normalizeText(target) && /\p{Letter}/u.test(raw)
  const normalized = new Map<string, string>()
  for (const [raw, target] of Object.entries(record.strings)) {
    const occurrences = portableTexts.get(raw)
    if (!occurrences || !validTarget(target) || !occurrences.some(field => !originalPaths.has(field.path)) ||
        sameWords(raw, target)) return false
    const key = normalizeText(raw)
    if (normalized.has(key) && normalized.get(key) !== target) return false
    normalized.set(key, target)
  }
  for (const [path, mapping] of Object.entries(record.extras)) {
    if (!object(mapping) || Object.keys(mapping).length !== 2 || !extraPaths.has(path) || originalPaths.has(path) ||
        mapping.source !== extraPaths.get(path) || !validTarget(mapping.target) || sameWords(mapping.source, mapping.target)) return false
  }
  return true
}

export function coverageStatus(applied: number, required: number): TranslationStatus {
  return applied === 0 ? 'untranslated' : applied === required ? 'complete' : 'partial'
}

export function agreedOriginalLanguages(verified: readonly RecordData[]) {
  const languages = new Map<string, string | null>()
  for (const record of verified) for (const original of record.originals ?? []) {
    const lang = Intl.getCanonicalLocales(original.lang)[0]
    const previous = languages.get(original.path)
    languages.set(original.path, previous === undefined || previous === lang ? lang : null)
  }
  return languages
}

export function applyRecord<T extends object>(body: T, source: Source | undefined, locale: TargetLocale | 'zh',
  release: string | null, record?: RecordData, sourceLanguages?: ReadonlyMap<string, string | null>) {
  const data = structuredClone(body) as T & Localized
  function clearMetadata(value: unknown) {
    if (Array.isArray(value)) value.forEach(clearMetadata)
    else if (object(value)) {
      for (const key of ['_i18n', 'translation_status', 'reviewedLocales', '_folio_editorial']) delete value[key]
      Object.values(value).forEach(clearMetadata)
    }
  }
  clearMetadata(data)
  const meta: TranslationMeta = { locale, release, source: 'zh-CN', fields: {} }
  if (source) {
    meta.source_hash = source.hash
    meta.identity = source.identity.work + '/' + source.identity.page
  }
  data._i18n = meta
  let required = 0
  let reviewed = 0
  const valid = locale !== 'zh' && record && record.locale === locale && source && checkMappings(source, record)
  const designated = locale === 'zh' ? sourceLanguages : valid ? agreedOriginalLanguages([record]) : undefined
  for (const { path, raw, kind, required: needed } of source?.fields ?? []) {
    if (!raw) continue
    if (needed) required++
    const originalLang = designated?.get(path)
    const target = valid && !originalLang && (kind === 'portable' && Object.hasOwn(record.strings, raw) ? record.strings[raw]
      : kind === 'extra' && Object.hasOwn(record.extras, path) ? record.extras[path].target : undefined)
    if (needed && locale !== 'zh' && (target || originalLang)) reviewed++
    const field: FieldProvenance = target ? { lang: registry[locale].tag, state: 'reviewed' }
      : { lang: originalLang ?? 'zh-CN', state: originalLang || kind === 'original' ? 'original' : 'fallback' }
    meta.fields[path] = field

    const parts = path.slice(1).split('/').map(key => key.replace(/~1/g, '/').replace(/~0/g, '~'))
    const key = parts.pop()!
    const parent = parts.reduce<unknown>((node, part) => (node as Record<string, unknown>)[part], data)
    const owner = object(parent) ? parent : parts.slice(0, -1)
      .reduce<unknown>((node, part) => (node as Record<string, unknown>)[part], data)
    if (object(owner)) {
      const nested = (owner._i18n ??= { locale, release, source: 'zh-CN', fields: {} }) as TranslationMeta
      const localPath = '/' + (Array.isArray(parent) ? pointerPart(parts.at(-1)!) + '/' : '') + pointerPart(key)
      nested.fields[localPath] = field
      if (target && raw !== target && (['title', 'name', 'label', 'edition_label', 'intro', 'role'].includes(key) ||
          /^\/(?:blocks|reader_passages|research\/paragraphs)\/\d+\/text$/.test(path))) {
        const aliases = nested.aliases ??= {}
        aliases[localPath] = raw
      }
    }
    if (target) (parent as Record<string, unknown>)[key] = target
  }
  data.translation_status = coverageStatus(reviewed, required)
  return data
}
