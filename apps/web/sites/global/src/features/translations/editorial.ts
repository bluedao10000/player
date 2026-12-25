import type { EditorialProjection, Localized } from '@anime/global-shared/translation-types'
import { catalog, mio, people } from '../post/editorial-source.ts'
import { extract, type Source } from './core.ts'

const entries = Object.fromEntries([
  ...catalog.map(story => ['editorial/story/' + story.slug, story] as const),
  ...people.map(person => ['editorial/person/' + person.id, person] as const),
  ['editorial/shared/mio', mio],
])

export const editorialPages = Object.keys(entries).sort()

export function editorialDependencies(work: string, page: string) {
  if (work !== 'tidepost') return []
  const index = catalog.findIndex(story => page === 'chapter/' + story.slug)
  if (index >= 0) return [
    'editorial/story/' + catalog[index].slug,
    'editorial/story/' + catalog[(index + 1) % catalog.length].slug,
    'editorial/person/mio',
  ]
  return page === 'character/mio' ? editorialPages : []
}

export function editorialSource(page: string, workId: string): Promise<Source> {
  if (!Object.hasOwn(entries, page)) throw new Error('Unknown editorial page')
  return extract(entries[page], page, {
    work: 'tidepost', work_id: workId, page, public_revision: 1, revision_domain: 'bundled-editorial',
  })
}

export const bundledEditorial = (page: string) => entries[page]

export function editorialValue<T extends object>(projection: EditorialProjection | undefined, key: string, fallback: T): T & Localized {
  return (projection?.[key]?.data ?? fallback) as T & Localized
}

export async function checkEditorial<T extends Localized & { work: { slug: string; work_id: string }; _folio_editorial?: EditorialProjection }>(
  data: T, page: string,
) {
  if (!data._i18n || data.work.slug !== 'tidepost') return data
  let invalid = false
  const projection: EditorialProjection = {}
  await Promise.all(editorialDependencies(data.work.slug, page).map(async key => {
    const candidate = data._folio_editorial?.[key]
    const source = await editorialSource(key, data.work.work_id)
    if (candidate?.source_hash === source.hash) projection[key] = candidate
    else invalid = true
  }))
  if (invalid) {
    data._i18n.reviewedLocales = []
    data.reviewedLocales = []
    if (data.translation_status === 'complete') data.translation_status = 'partial'
  }
  data._folio_editorial = projection
  return data
}
