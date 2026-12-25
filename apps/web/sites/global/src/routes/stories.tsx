import { messagesFor } from '../features/i18n/catalog'
import { createFileRoute } from '@tanstack/react-router'
import { siteOrigin, siteTitle } from '../site'
import { DirectoryPage } from '../features/worlds/discover-pages'
import { discoverDirectory, discoverySearch } from '../features/worlds/discover'

export const Route = createFileRoute('/stories')({
  validateSearch: discoverySearch,
  loaderDeps: ({ search }) => search,
  loader: ({ deps }) =>
    discoverDirectory({ data: { ...deps, kind: 'stories' } }),
  head: () => ({
    links: [{ rel: 'canonical', href: siteOrigin + '/stories' }],
    meta: [
      { title: siteTitle(messagesFor('zh').t('page.stories.title')) },
      { name: 'description', content: messagesFor('zh').t('page.stories.description') },
    ],
  }),
  component: () => (
    <DirectoryPage
      kind="stories"
      page={Route.useLoaderData()}
      search={Route.useSearch()}
    />
  ),
})
