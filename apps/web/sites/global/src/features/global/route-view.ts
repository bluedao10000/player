import { siteOrigin } from '../../site'
import { metadataHead, pageMetadata, sourceCoverage, type Coverage } from '../seo/metadata'
import { domesticView, isPublishedLocale, type ReaderView } from '../i18n/registry'
import type { PageId } from './paths'

export function readerViewFor(pathname: string, localized: boolean): ReaderView {
  const locale = pathname.split('/')[1]
  return localized && isPublishedLocale(locale) ? { locale, localized: true } : domesticView
}

export function readerHead(view: ReaderView, page: PageId, coverage: Coverage = sourceCoverage) {
  return metadataHead(pageMetadata(view, page, coverage, siteOrigin))
}

export const privateReaderHeaders = {
  'Cache-Control': 'private, no-store',
  'X-Robots-Tag': 'noindex',
}
