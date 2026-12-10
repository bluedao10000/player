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
      { title: siteName + ' · 作品与剧情导读' },
      {
        name: 'description',
        content:
          '找一部想追的番，翻翻喜欢的角色出场的那几集，也读读原创短篇。',
      },
    ],
  }),
  component: () => <DiscoverHome page={Route.useLoaderData()} />,
})
