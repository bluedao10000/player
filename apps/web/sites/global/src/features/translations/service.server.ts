import type { EditorialProjection, Localized } from '@anime/global-shared/translation-types'
import { KnowledgeError, type KnowledgeTransport } from '@anime/global-shared/knowledge'
import { discardBody, mediaType, rawQuery, upstreamUrl } from '../../lib/worker-http'
import { isAppLocale, isPublishedLocale, registry, type AppLocale, type TargetLocale } from '../i18n/registry'
import {
  agreedOriginalLanguages, applyRecord, canonical, checkMappings, digest, digestPattern, extract, object, parseStrict, recordKey, reviewDigest, validManifest,
  type Manifest, type RecordData, type Source,
} from './core'
import { bundledEditorial, editorialDependencies, editorialSource } from './editorial'
import { discoveryMembership } from '../worlds/discover'

export type TranslationKV = { get(key: string, type?: 'text'): Promise<string | null> }
type Resource = { page: string; work?: string }
type ViewData = Record<string, unknown> & Localized
const prefix = '/api/v1/knowledge/'
const slug = '[a-z0-9]+(?:-[a-z0-9]+)*'
const workResource = new RegExp(`^worlds/(${slug})(?:/(chapters|characters|scenes)/(${slug}))?$`)

export function knowledgeResource(path: string): Resource | undefined {
  if (!path.startsWith(prefix)) return
  const rest = path.slice(prefix.length)
  if (rest === 'worlds') return { page: 'home' }
  if (rest === 'discovery') return { page: 'discovery' }
  const match = workResource.exec(rest)
  if (match) return { work: match[1], page: match[2] ? match[2].slice(0, -1) + '/' + match[3] : 'world' }
}

export function overlaySelectors(url: URL, active: boolean) {
  if (!knowledgeResource(url.pathname)) return
  const locale = url.searchParams.getAll('locale')
  const meta = url.searchParams.getAll('folio_meta')
  if (!active && !meta.includes('1')) return
  if (locale.length > 1 || meta.length > 1 || (meta.length && meta[0] !== '1') ||
      (locale.length && !isAppLocale(locale[0])) || (!locale.length && meta.length)) return { error: 400 } as const
  if (!locale.length) return
  if (active && !isPublishedLocale(locale[0])) return { error: 404 } as const
  const source = new URL(url)
  const raw = rawQuery(url).slice(1).split('&').filter(pair => {
    const key = new URLSearchParams(pair).keys().next().value
    return key !== 'locale' && key !== 'folio_meta'
  })
  source.search = raw.length ? '?' + raw.join('&') : ''
  return { source, locale: active ? locale[0] as AppLocale : 'zh' as const,
    project: active && (locale[0] !== 'zh' || meta.length > 0) } as const
}

type Release = { id: string; manifest: Manifest }
export function translationService(kv: TranslationKV, contentOrigin: string, signal: AbortSignal) {
  let generation: Promise<Release | undefined> | undefined
  let degraded = false
  const records = new Map<string, Promise<RecordData | undefined>>()
  const artifacts = new Map<string, Promise<Record<string, unknown> | undefined>>()
  const sources = new Map<string, Promise<{ body: ViewData; response: Response }>>()
  const projections = new Map<string, Promise<{ body: ViewData; response: Response }>>()

  async function readRelease() {
    try {
      const pointer = parseStrict(await kv.get('tr/v1/current', 'text') ?? '')
      if (!object(pointer) || typeof pointer.release !== 'string' || !digestPattern.test(pointer.release)) throw new Error()
      const raw = await kv.get(`tr/v1/r/${pointer.release}/manifest`, 'text')
      if (!raw || await digest(raw) !== pointer.release) throw new Error()
      const manifest = parseStrict(raw)
      if (!validManifest(manifest) || canonical(manifest) !== raw) throw new Error()
      return { id: pointer.release, manifest }
    } catch {
      degraded = true
    }
  }
  const release = () => generation ??= readRelease()

  function pack(r: Release, key: string) {
    if (!artifacts.has(key)) artifacts.set(key, (async () => {
      try {
        const raw = await kv.get(`tr/v1/r/${r.id}/${key}`, 'text')
        if (!raw || await digest(raw) !== r.manifest.artifacts[key]) throw new Error()
        const payload = parseStrict(raw)
        if (!object(payload)) throw new Error()
        return payload
      } catch {
        degraded = true
      }
    })())
    return artifacts.get(key)!
  }
  function record(r: Release | undefined, locale: TargetLocale, work: string, page: string) {
    const identity = recordKey(locale, work, page)
    if (!records.has(identity)) records.set(identity, (async () => {
      const entry = r?.manifest.inventory[identity]
      if (!r || !entry) return
      const payload = await pack(r, entry.artifact)
      const listing = page === 'home' || page === 'discovery'
      const container = listing ? payload?.[page] : payload
      const key = listing ? work : page
      if (!object(container) || !Object.hasOwn(container, key) || !object(container[key])) return
      const value = container[key] as RecordData
      if (value.review_status !== 'reviewed' || typeof value.review_digest !== 'string' ||
          !digestPattern.test(value.review_digest) || !Number.isSafeInteger(value.public_revision) ||
          value.locale !== locale || value.work !== work || value.page !== page) return
      try {
        return await reviewDigest(value) === value.review_digest ? value : undefined
      } catch {
        return undefined
      }
    })())
    return records.get(identity)!
  }
  async function candidate(work: string, page: string, locale: TargetLocale) {
    return Boolean(await record(await release(), locale, work, page))
  }

  // The watch gate receives only the public title, never the chapter body.
  async function roleplayTitle(work: string, title: string, locale: AppLocale) {
    if (locale === 'zh') return
    const reviewed = await record(await release(), locale, work, 'home')
    const strings = reviewed?.strings
    if (!strings || !Object.hasOwn(strings, title)) return
    const target = strings[title]
    return typeof target === 'string' && target.trim() ? target : undefined
  }

  async function hasDiscovery(locale: TargetLocale) {
    const pinned = await release()
    if (!pinned?.manifest.locales.includes(locale)) return false
    return Object.keys(pinned.manifest.inventory).some(key => key.startsWith(locale + '/') && key.endsWith('/discovery'))
  }

  async function readSource(url: URL, accept: string | null, beforeFetch?: () => void) {
    beforeFetch?.()
    let response: Response
    try {
      response = await fetch(upstreamUrl(contentOrigin, url), {
        headers: { Accept: accept ?? 'application/json' }, redirect: 'manual',
        signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
      })
    } catch {
      throw new KnowledgeError(503)
    }
    if (!response.ok || response.status !== 200) {
      if (response.status === 204) return { body: {}, response }
      throw new KnowledgeError(response.status >= 300 && response.status < 400 ? 502 : response.status, response)
    }
    const mime = mediaType(response.headers)
    if (mime !== 'application/json' && !mime.endsWith('+json')) {
      discardBody(response)
      throw new KnowledgeError(502)
    }
    try {
      const body = parseStrict(new TextDecoder('utf-8', { fatal: true }).decode(await response.arrayBuffer()))
      if (!object(body)) throw new Error()
      return { body, response }
    } catch {
      throw new KnowledgeError(502)
    }
  }

  async function project(body: ViewData, resource: Resource, locale: AppLocale) {
    const start = performance.now()
    const r = await release()
    const releaseId = r?.id ?? null
    const targets = r?.manifest.locales ?? []
    async function translated(entity: ViewData, source: Source | undefined, work: string, page: string) {
      const output = await Promise.all(targets.map(async target => {
        const reviewed = await record(r, target, work, page)
        return { target, reviewed, value: applyRecord(entity, source, target, releaseId, reviewed) }
      }))
      const originals = locale === 'zh' && source ? agreedOriginalLanguages(output.flatMap(({ reviewed }) =>
        reviewed && checkMappings(source, reviewed) ? [reviewed] : [])) : undefined
      return {
        output: output.find(({ target }) => target === locale)?.value ?? applyRecord(entity, source, locale, releaseId, undefined, originals),
        eligible: output.filter(({ value }) => value.translation_status === 'complete').map(({ target }) => target),
      }
    }
    async function sourceIdentity(entity: ViewData, page: string) {
      try {
        return await extract(entity, page)
      } catch {
        return undefined
      }
    }
    let data: ViewData
    if (!resource.work) {
      const rows = Array.isArray(body.items) ? body.items : []
      const slugs = new Set(rows.map(row => row?.slug))
      const ids = new Set(rows.map(row => row?.work_id))
      const annotated = await Promise.all(rows.map(async row => {
        if (!object(row)) return { output: row, eligible: [] as TargetLocale[] }
        const source = await sourceIdentity(row, resource.page)
        const item = await translated(row, source, source?.identity.work ?? '', resource.page)
        item.output.reviewedLocales = item.eligible
        item.output._i18n!.reviewedLocales = item.eligible
        return item
      }))
      const eligible = targets.filter(target => {
        const expected = Object.keys(r?.manifest.inventory ?? {}).filter(key =>
          key.startsWith(target + '/') && key.endsWith('/' + resource.page))
        return rows.length > 0 && slugs.size === rows.length && ids.size === rows.length && expected.length === rows.length &&
          annotated.every(item => item.eligible.includes(target))
      })
      data = applyRecord(body, undefined, locale, releaseId)
      if (Array.isArray(body.items)) data.items = annotated.map(item => item.output)
      data.reviewedLocales = eligible
      const meta = data._i18n!
      meta.identity = resource.page
      if (resource.page === 'discovery') {
        meta.coverage = Object.fromEntries(Object.entries(discoveryMembership(rows)).map(([directory, nonempty]) =>
          [directory, nonempty ? eligible : []]))
      }
      const statuses = annotated.map(item => (item.output as Localized | null)?._i18n && (item.output as Localized).translation_status)
      data.translation_status = eligible.some(target => target === locale) ? 'complete'
        : statuses.some(status => status === 'complete' || status === 'partial') ? 'partial' : 'untranslated'
    } else {
      const { work, page } = resource
      let source = await sourceIdentity(body, page)
      if (source?.identity.work !== work) source = undefined
      const { output, eligible } = await translated(body, source, work, page)
      data = output
      const dependencies = editorialDependencies(work, page)
      const projection: EditorialProjection = {}
      let reviewedLocales = eligible
      if (source && dependencies.length) {
        const items = await Promise.all(dependencies.map(async key => {
          const staticSource = await editorialSource(key, source.identity.work_id)
          const item = await translated(bundledEditorial(key), staticSource, work, key)
          return { key, staticSource, item }
        }))
        for (const { key, staticSource, item } of items) {
          projection[key] = { source_hash: staticSource.hash, data: item.output }
          reviewedLocales = reviewedLocales.filter(target => item.eligible.includes(target))
        }
        data._folio_editorial = projection
        if (data.translation_status === 'untranslated' && Object.values(projection).some(({ data }) =>
          (data as Localized).translation_status !== 'untranslated')) data.translation_status = 'partial'
      }
      data.reviewedLocales = reviewedLocales
      if (data.translation_status === 'complete' && !reviewedLocales.some(target => target === locale)) data.translation_status = 'partial'
    }
    data._i18n!.reviewedLocales = data.reviewedLocales
    console.info('translation-overlay', { resource: resource.page.split('/')[0], coverage: data.translation_status,
      reason: degraded ? 'kv-unavailable' : 'live-source', ms: Math.round(performance.now() - start) })
    return data
  }

  function read(url: URL, locale: AppLocale, projectSource = true, accept: string | null = null, beforeFetch?: () => void) {
    const key = url.pathname + rawQuery(url)
    if (!sources.has(key)) sources.set(key, readSource(url, accept, beforeFetch))
    const source = sources.get(key)!
    const resource = knowledgeResource(url.pathname)
    if (!projectSource || !resource) return source
    const view = locale + ':' + key
    if (!projections.has(view)) projections.set(view, source.then(async ({ body, response }) => ({
      body: response.status === 200 ? await project(body, resource, locale) : body, response,
    })))
    return projections.get(view)!
  }

  const transport: KnowledgeTransport = async (url, { locale }) => {
    try {
      const { body } = await read(url, locale ?? 'zh', Boolean(locale))
      return body
    } catch (error) {
      if (error instanceof KnowledgeError && error.upstream) discardBody(error.upstream)
      throw error
    }
  }
  return { read, release, candidate, hasDiscovery, roleplayTitle, transport, degraded: () => degraded }
}

export type TranslationService = ReturnType<typeof translationService>

export function representationLanguage(body: ViewData, locale: AppLocale) {
  const languages = new Set<string>()
  const collect = (value: Localized) => {
    for (const field of Object.values(value._i18n?.fields ?? {})) languages.add(field.lang)
  }
  collect(body)
  if (Array.isArray(body.items)) for (const row of body.items) if (object(row)) collect(row)
  if (object(body._folio_editorial)) for (const entry of Object.values(body._folio_editorial)) {
    if (object(entry) && object(entry.data)) collect(entry.data)
  }
  if ((locale !== 'zh' && body.translation_status !== 'complete') || !languages.size) languages.add('zh-CN')
  const target = registry[locale].tag
  const primary = languages.delete(target) ? [target] : []
  return [...primary, ...[...languages].sort()].join(', ')
}
