export const siteName = 'Folio 时光'

// Reserved documentation placeholder, used only when no public origin is
// configured (local development and tests). Production always supplies
// READER_PUBLIC_ORIGIN; see features/seo/public-origin.server.ts.
const developmentOrigin = 'https://www.folio.example'

// Canonical links, og:url and JSON-LD are rendered during SSR, where the
// runtime environment is readable. In the browser bundle this falls back to
// the placeholder so client-side navigation never throws.
function configuredOrigin() {
  return typeof process === 'undefined' ? undefined : process.env.READER_PUBLIC_ORIGIN
}

export const siteOrigin = configuredOrigin() ?? developmentOrigin

export function siteTitle(page: string) {
  return `${page} · ${siteName}`
}
