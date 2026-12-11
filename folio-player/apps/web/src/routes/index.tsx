import { siteName, siteOrigin } from '../site'
import { createFileRoute } from '@tanstack/react-router'
import { DiscoverHome } from '../features/worlds/discover-pages'

import { discoverHome } from '../features/worlds/discover'

function loadHome(): ReturnType<typeof discoverHome> {
  const payload = typeof document === 'undefined'
    ? null
    : document.getElementById('folio-home-data')?.textContent
  if (payload) {
    try {
      return Promise.resolve(JSON.parse(payload))
    } catch {
      return discoverHome()
    }
  }
  return discoverHome()
}

export const Route = createFileRoute('/')({
  loader: loadHome,
  head: () => ({
    links: [{ rel: 'canonical', href: siteOrigin + '/' }],
    meta: [
      { title: siteName + ' · 本周新番与角色对话' },
      {
        name: 'description',
        content:
          '看完本周更新，挑一幕意难平的剧情，找当时的角色聊聊。也可以回看线索，猜猜下一集会怎么走。',
      },
    ],
  }),
  component: () => <DiscoverHome page={Route.useLoaderData()} />,
})
