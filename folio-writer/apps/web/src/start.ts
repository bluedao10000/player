import { createMiddleware, createStart } from '@tanstack/react-start'
import { allowReaderRead, readerMissing, readerRouting } from './features/global/reader-routing.server'
import { globalSettings } from './features/global/site.server'
import { isAppLocale, isPublishedLocale } from './features/i18n/registry'
import { localizedSitemap } from './features/seo/sitemap.server'
import { discardBody, rawQuery } from './lib/worker-http'
import { siteOrigin } from './site'

const localized = createMiddleware().server(async ({ request, next }) => {
  if (!import.meta.env.FOLIO_LOCALE_ROUTING) return next()
  const url = new URL(request.url)
  const { pathname } = url
  const locale = pathname.split('/')[1]
  if (pathname === '/sitemap.xml' || (isAppLocale(locale) && pathname === `/${locale}/sitemap.xml`)) {
    const root = pathname === '/sitemap.xml'
    if (!root && !isPublishedLocale(locale)) return readerMissing()
    if (request.method !== 'GET' && request.method !== 'HEAD') return allowReaderRead()
    const settings = globalSettings()
    const response = await localizedSitemap(settings.contentOrigin, settings.globalEnabled ? settings.siteOrigin : siteOrigin,
      isPublishedLocale(locale) ? locale : undefined)
    if (request.method !== 'HEAD') return response
    discardBody(response)
    return new Response(null, { status: response.status, headers: response.headers })
  }
  const route = readerRouting(request, url, url.origin)
  if (route?.response) return route.response
  if (!route?.page) return isAppLocale(locale) ? readerMissing() : next()
  return next({ context: { readerRequestHref: pathname + rawQuery(url) } })
})

export const startInstance = createStart(() => ({ requestMiddleware: [localized] }))
