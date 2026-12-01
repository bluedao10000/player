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
      { title: siteTitle('作品目录') },
      {
        name: 'description',
        content: '想看哪一部？搜作品名，或挑一个版本，从第一篇故事读起。',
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
