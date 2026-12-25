import { pageMetadata, metadataHead } from './metadata'
import { messagesFor } from '../i18n/catalog'
import { publishedLocales, registry, type ReaderView } from '../i18n/registry'

export const escapeHtml = (value: string) => value.replace(/[&<>"']/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!,
)

export function htmlMetadata(meta: ReturnType<typeof pageMetadata>) {
  const head = metadataHead(meta)
  const tags = head.meta.map(row => row.title !== undefined
    ? `<title data-landing>${escapeHtml(row.title)}</title>`
    : `<meta data-landing ${row.name ? 'name' : 'property'}="${escapeHtml(row.name ?? row.property!)}" content="${escapeHtml(row.content!)}">`)
  const links = head.links.map(({ rel, href, hrefLang }) =>
    `<link data-landing rel="${escapeHtml(rel)}" href="${escapeHtml(href)}"${hrefLang ? ` hreflang="${escapeHtml(hrefLang)}"` : ''}>`)
  return [...tags, ...links].join('\n')
}

export function htmlLanguageForm(view: ReaderView, next: string) {
  const { t } = messagesFor(view.locale)
  const { tag, nativeName } = registry[view.locale]
  const label = t('nav.language')
  const trigger = `<summary class="reader-language-trigger" aria-label="${escapeHtml(`${label}: ${nativeName}`)}"><span lang="${tag}">${escapeHtml(nativeName)}</span></summary>`
  const form = `<form class="reader-languages" method="post" aria-label="${escapeHtml(label)}"><input type="hidden" name="next" value="${escapeHtml(next)}">${publishedLocales().map(({ id: locale, tag, nativeName }) => {
    return `<button type="submit" name="to" value="${locale}" lang="${tag}"${locale === view.locale ? ' aria-current="true"' : ''}>${escapeHtml(nativeName)}</button>`
  }).join('')}</form>`
  return `<details class="reader-language">${trigger}${form}</details>`
}
