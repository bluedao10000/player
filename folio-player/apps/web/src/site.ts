export const siteName = 'Folio 时光'

// Keep server-rendered canonical links on the configured public origin.
export const siteOrigin = import.meta.env.SSR
  ? process.env.READER_PUBLIC_ORIGIN || 'https://www.folio.example'
  : window.location.origin

export function siteTitle(page: string) {
  return `${page} · ${siteName}`
}
