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
      { title: siteTitle('角色图鉴') },
      {
        name: 'description',
        content: '想再见到哪个角色？顺着出场章节，翻回你记得的那一幕。',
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
