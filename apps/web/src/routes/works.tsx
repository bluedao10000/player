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
        content: '查找番剧，选一集和角色聊聊，猜猜下一集的走向。',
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
