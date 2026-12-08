import { messagesFor } from '../features/i18n/catalog'
import { createFileRoute } from '@tanstack/react-router'
import { siteOrigin, siteTitle } from '../site'
import { DirectoryPage } from '../features/worlds/discover-pages'
import { discoverDirectory, discoverySearch } from '../features/worlds/discover'

export const Route = createFileRoute('/characters')({
  validateSearch: discoverySearch,
  loaderDeps: ({ search }) => search,
  loader: ({ deps }) =>
    discoverDirectory({ data: { ...deps, kind: 'characters' } }),
  head: () => ({
    links: [{ rel: 'canonical', href: siteOrigin + '/characters' }],
    meta: [
      { title: siteTitle(messagesFor('zh').t('page.characters.title')) },
      {
        name: 'description',
        content: messagesFor('zh').t('page.characters.description'),
      },
    ],
  }),
  component: () => (
    <DirectoryPage
      kind="characters"
      page={Route.useLoaderData()}
      search={Route.useSearch()}
    />
  ),
})
