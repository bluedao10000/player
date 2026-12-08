import { messagesFor } from '../features/i18n/catalog'
import { createFileRoute } from '@tanstack/react-router'
import { siteOrigin, siteTitle } from '../site'
import { DirectoryPage } from '../features/worlds/discover-pages'
import { discoverDirectory, discoverySearch } from '../features/worlds/discover'

export const Route = createFileRoute('/works')({
  validateSearch: discoverySearch,
  loaderDeps: ({ search }) => search,
  loader: ({ deps }) => discoverDirectory({ data: { ...deps, kind: 'works' } }),
  head: () => ({
    links: [{ rel: 'canonical', href: siteOrigin + '/works' }],
    meta: [
      { title: siteTitle(messagesFor('zh').t('page.works.title')) },
      {
        name: 'description',
        content: messagesFor('zh').t('page.works.description'),
      },
    ],
  }),
  component: () => (
    <DirectoryPage
      kind="works"
      page={Route.useLoaderData()}
      search={Route.useSearch()}
    />
  ),
})
