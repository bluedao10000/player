import { messagesFor } from '../features/i18n/catalog'
import { createFileRoute } from '@tanstack/react-router'
import { ReaderLogin, returnPath } from '../features/reader/login'
import { googleSearch } from '../features/reader/route-data'
import { libraryCatalog } from '../features/reader/library'
import { siteTitle } from '../site'

export const Route = createFileRoute('/login')({
  validateSearch: (s: Record<string, unknown>) => ({
    returnTo: returnPath(s.returnTo),
    google: googleSearch(s.google),
  }),
  loader: () => libraryCatalog(),
  headers: () => ({
    'Cache-Control': 'private, no-store',
    'X-Robots-Tag': 'noindex',
  }),
  head: () => ({
    meta: [
      { title: siteTitle(messagesFor('zh').t('page.login.title')) },
      { name: 'robots', content: 'noindex' },
    ],
  }),
  component: () => (
    <ReaderLogin
      google={Route.useSearch().google}
      returnTo={Route.useSearch().returnTo}
      chapters={Route.useLoaderData() ?? []}
    />
  ),
})
