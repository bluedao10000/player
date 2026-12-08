import { originPath, pageHref, publicReaderPage, type PageId } from '../global/paths'
import { messagesFor } from '../i18n/catalog'
import { publishedLocales, registry, type AppLocale, type Bcp47Locale, type ReaderView } from '../i18n/registry'

export type Coverage = {
  active?: boolean
  source: Bcp47Locale
  reviewedLocales?: readonly AppLocale[]
  title?: string
  description?: string
}
export const sourceCoverage = { source: 'zh-CN' } as const

export function usesSourceFallback(locale: AppLocale, coverage: Coverage) {
  return coverage.source !== registry[locale].tag && !coverage.reviewedLocales?.includes(locale)
}

export function pageMetadata(view: ReaderView, page: PageId, coverage: Coverage, origin: string) {
  const { tag, ogLocale } = registry[view.locale]
  const { t } = messagesFor(view.locale)
  const key = page.kind === 'directory' ? page.directory : page.kind === 'detail' ? page.detail : page.kind
  const brand = t('brand.name')
  const fallback = usesSourceFallback(view.locale, coverage)
  const indexable = publicReaderPage(page) && !fallback
  const title = (coverage.title || t(`page.${key}.title`)) + ' · ' + brand
  const description = (!fallback && coverage.description) || t(`page.${key}.description`)
  const canonical = origin + (view.localized ? pageHref(page, view.locale) : originPath(page))
  const equivalents = view.localized && indexable
    ? publishedLocales().filter(({ id }) => !usesSourceFallback(id, coverage)) : []
  const alternates = equivalents.length > 1 ? equivalents.map(({ id, tag, ogLocale }) => ({
    locale: id,
    hrefLang: id === 'zh' ? 'zh-Hans' : tag,
    ogLocale,
    href: origin + pageHref(page, id),
  })) : []
  const xDefault = page.kind === 'home' ? alternates.find(alternate => alternate.locale === 'en')?.href : undefined
  return { active: coverage.active, tag, ogLocale, brand, title, description, canonical, fallback, indexable, alternates, xDefault }
}

export function metadataHead(meta: ReturnType<typeof pageMetadata>) {
  const links: { rel: string; href: string; hrefLang?: string }[] = [
    { rel: 'canonical', href: meta.canonical },
    ...meta.alternates.map(({ href, hrefLang }) => ({ rel: 'alternate', href, hrefLang })),
    ...(meta.xDefault ? [{ rel: 'alternate', href: meta.xDefault, hrefLang: 'x-default' }] : []),
  ]
  return {
    links,
    meta: [
      { title: meta.title },
      { name: 'description', content: meta.description },
      { property: 'og:site_name', content: meta.brand },
      { property: 'og:url', content: meta.canonical },
      { property: 'og:title', content: meta.title },
      { property: 'og:description', content: meta.description },
      { property: 'og:locale', content: meta.ogLocale },
      ...meta.alternates.filter(alternate => alternate.ogLocale !== meta.ogLocale)
        .map(alternate => ({ property: 'og:locale:alternate', content: alternate.ogLocale })),
      ...(!meta.indexable || meta.active ? [{ name: 'robots', content: meta.indexable ? 'index,follow' : 'noindex,follow' }] : []),
    ],
  }
}
