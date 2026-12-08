import { httpsOrigin } from './lib/https-origin'

export const siteName = 'Folio 时光'
const buildOrigin = import.meta.env.VITE_FOLIO_SITE_ORIGIN
export const siteOrigin = buildOrigin
  ? httpsOrigin(buildOrigin, 'VITE_FOLIO_SITE_ORIGIN')
  : 'https://www.folio.example'

export function siteTitle(page: string) {
  return `${page} · ${siteName}`
}
