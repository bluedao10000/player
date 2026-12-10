import { httpsOrigin } from './lib/https-origin'

import { messagesFor } from './features/i18n/catalog'
export { pageMetadata } from './features/seo/metadata'

export const siteName = messagesFor('zh').t('brand.name')
const buildOrigin = import.meta.env.VITE_FOLIO_SITE_ORIGIN
export const siteOrigin = buildOrigin
  ? httpsOrigin(buildOrigin, 'VITE_FOLIO_SITE_ORIGIN')
  : 'https://www.folio.example'

export function siteTitle(page: string) {
  return `${page} · ${siteName}`
}
