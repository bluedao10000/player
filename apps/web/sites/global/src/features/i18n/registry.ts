import type { TranslationLocale } from '@anime/global-shared/translation-types'

export type AppLocale = TranslationLocale
export type SourceLocale = 'zh'
export type TargetLocale = Exclude<AppLocale, SourceLocale>
export type Bcp47Locale = 'en' | 'zh-CN' | 'ja' | 'ko'
type LocaleMeta<L extends AppLocale> = {
  id: L
  tag: Bcp47Locale
  ogLocale: string
  nativeName: string
  ranges: readonly string[]
  published: boolean
}

export const registry = {
  en: { id: 'en', tag: 'en', ogLocale: 'en_US', nativeName: 'English', ranges: ['en'], published: true },
  zh: { id: 'zh', tag: 'zh-CN', ogLocale: 'zh_CN', nativeName: '简体中文', ranges: ['zh', 'zh-CN', 'zh-SG', 'zh-Hans'], published: true },
  ja: { id: 'ja', tag: 'ja', ogLocale: 'ja_JP', nativeName: '日本語', ranges: ['ja'], published: true },
  ko: { id: 'ko', tag: 'ko', ogLocale: 'ko_KR', nativeName: '한국어', ranges: ['ko'], published: true },
} as const satisfies { [L in AppLocale]: LocaleMeta<L> }

export type PublishedLocale = { [L in AppLocale]: (typeof registry)[L]['published'] extends true ? L : never }[AppLocale]
export type SitePolicy = 'domestic' | 'global'
export type ReaderView = { locale: PublishedLocale; localized: boolean; overlay?: boolean; sitePolicy?: SitePolicy }
export const domesticView: ReaderView = { locale: 'zh', localized: false }
export const supportedLocales = Object.keys(registry) as AppLocale[]

export function isAppLocale(value: unknown): value is AppLocale {
  return typeof value === 'string' && Object.hasOwn(registry, value)
}

export function isPublishedLocale(value: unknown): value is PublishedLocale {
  return isAppLocale(value) && registry[value].published
}

export function publishedLocales() {
  return supportedLocales.filter(isPublishedLocale).map(locale => registry[locale])
}

export function fromLanguageTag(tag: string): AppLocale | undefined {
  let parsed: Intl.Locale
  try {
    parsed = new Intl.Locale(tag)
  } catch {
    return
  }
  const { language, script, region } = parsed
  if (!isAppLocale(language)) return
  if (language !== 'zh') return language
  if (script) return script === 'Hans' ? 'zh' : undefined
  if (['TW', 'HK', 'MO'].includes(region ?? '')) return
  if (!region || ['CN', 'SG'].includes(region ?? '')) return 'zh'
}

export function preferenceLocale(cookie: string | null | undefined): PublishedLocale | undefined {
  const entries = cookie?.split(';').map(part => part.trim()).filter(part => /^folio_locale(?:=|\s|$)/.test(part))
  if (entries?.length !== 1) return
  const value = /^folio_locale=([a-z-]+)$/i.exec(entries[0])?.[1]
  return publishedLocales().find(({ id, tag }) => value === id || value?.toLowerCase() === tag.toLowerCase())?.id
}

export function negotiateLocale(cookie?: string | null, acceptLanguage?: string | null): PublishedLocale {
  const preference = preferenceLocale(cookie)
  if (preference) return preference
  const ranges = (acceptLanguage ?? '').split(',').flatMap((entry, index) => {
    const match = /^\s*(\*|[a-z]{1,8}(?:-[a-z0-9]{1,8})*)\s*(?:;\s*q=(0(?:\.\d{0,3})?|1(?:\.0{0,3})?)\s*)?$/i.exec(entry)
    if (!match) return []
    const tag = match[1] === '*' ? '*' : fromLanguageTag(match[1])
    return [{ tag, q: match[2] === undefined ? 1 : Number(match[2]), index }]
  })
  const highest = (matches: typeof ranges) => matches.sort((a, b) => b.q - a.q || a.index - b.index)[0]
  const wildcard = highest(ranges.filter(range => range.tag === '*'))
  const applicable = publishedLocales().flatMap(({ id: locale }) => {
    const range = highest(ranges.filter(range => range.tag === locale)) ?? wildcard
    return range && range.q > 0 ? [{ ...range, locale }] : []
  })
  return applicable.sort((a, b) => b.q - a.q || a.index - b.index)[0]?.locale ?? 'en'
}
