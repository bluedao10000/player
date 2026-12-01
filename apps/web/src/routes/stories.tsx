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
      { title: siteTitle('故事书库') },
      { name: 'description', content: '挑一篇分集导读，回味刚看完的剧情；也可以从一封信读起，走进原创短篇。' },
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
