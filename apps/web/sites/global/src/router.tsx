import { createRouter } from '@tanstack/react-router'
import { domesticView } from './features/i18n/registry'
import { routeTree } from './routeTree.localized.gen'

export function getRouter() {
  const sitePolicy = import.meta.env.FOLIO_SITE_POLICY === 'global' ? 'global' : 'domestic'
  return createRouter({
    routeTree, scrollRestoration: true, trailingSlash: 'preserve',
    context: { localeRouting: Boolean(import.meta.env.FOLIO_LOCALE_ROUTING), sitePolicy, view: { ...domesticView, sitePolicy } },
  })
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof getRouter>
  }
}
