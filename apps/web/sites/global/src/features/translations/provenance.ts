import type { Localized, TranslationMeta } from '@anime/global-shared/translation-types'
import type { KnowledgeServer } from '@anime/global-shared/knowledge'
import { isAppLocale, registry, type AppLocale, type ReaderView } from '../i18n/registry'
import type { Coverage } from '../seo/metadata'

export function knowledgeView(view?: ReaderView): KnowledgeServer | undefined {
  return view?.localized && view.overlay ? { locale: view.locale } : undefined
}

export function pageCoverage(data?: Localized, directory?: string): Coverage {
  const meta = data?._i18n
  const reviewed = directory ? meta?.coverage?.[directory] ?? meta?.reviewedLocales : meta?.reviewedLocales
  return { source: 'zh-CN', active: !!meta, reviewedLocales: reviewed?.filter(isAppLocale) }
}

export function entityCoverage(data?: Localized, locale?: AppLocale): Coverage {
  return { ...pageCoverage(data), reviewedLocales: locale && locale !== 'zh' &&
    data?._i18n?.locale === locale && data.translation_status === 'complete' ? [locale] : [] }
}
export function fieldMeta(value: unknown): TranslationMeta | undefined {
  if (value && typeof value === 'object') return (value as Localized)._i18n
}

export const fieldLanguage = (owner: unknown, field: string) =>
  fieldMeta(owner)?.fields['/' + field]?.lang ?? 'zh-CN'

export const fieldSourceLanguage = (owner: unknown, field: string) => {
  const fieldData = fieldMeta(owner)?.fields['/' + field]
  return fieldData?.state === 'original' ? fieldData.lang : 'zh-CN'
}

export const hasOriginalLanguage = (owner: unknown, field: string) => fieldSourceLanguage(owner, field) !== 'zh-CN'

export function fieldAttributes(owner: unknown, field: string, locale: AppLocale | false, inheritedLang?: string) {
  if (!locale) return {}
  const parentLang = inheritedLang ?? registry[locale].tag
  const fieldData = fieldMeta(owner)?.fields['/' + field]
  if (fieldData?.state === 'reviewed') return fieldData.lang === parentLang ? {} : { lang: fieldData.lang }
  if (fieldData?.state === 'original' && fieldData.lang === parentLang) return {}
  return { lang: fieldData?.lang ?? 'zh-CN', 'data-source-text': '' }
}

export function projectFields(...sources: [unknown, Record<string, string>][]): Localized {
  const base = sources.map(([value]) => fieldMeta(value)).find(Boolean)
  if (!base) return {}
  const fields: TranslationMeta['fields'] = {}
  const aliases: Record<string, string> = {}
  for (const [value, map] of sources) {
    const meta = fieldMeta(value)
    for (const [destination, source] of Object.entries(map)) {
      const key = '/' + source
      const field = meta?.fields[key]
      const alias = meta?.aliases?.[key]
      if (field) fields['/' + destination] = field
      if (alias !== undefined) aliases['/' + destination] = alias
    }
  }
  return { _i18n: { locale: base.locale, release: base.release, source: base.source, fields, aliases } }
}

export const sourceValue = (owner: unknown, field: string, display: string) =>
  fieldMeta(owner)?.aliases?.['/' + field] ?? display

export function sameRelease(a: Localized, b: Localized) {
  return a._i18n?.release === b._i18n?.release && a._i18n?.locale === b._i18n?.locale
}

export function narrowCoverage<T extends Localized>(data: T, other?: Localized): T {
  if (!data._i18n) return data
  const reviewedLocales = other && sameRelease(data, other)
    ? data._i18n.reviewedLocales?.filter(locale => other._i18n?.reviewedLocales?.includes(locale)) ?? []
    : []
  return { ...data, reviewedLocales, _i18n: { ...data._i18n, reviewedLocales },
    translation_status: data.translation_status === 'complete' && !reviewedLocales.some(locale => locale === data._i18n?.locale)
      ? 'partial' : data.translation_status }
}
