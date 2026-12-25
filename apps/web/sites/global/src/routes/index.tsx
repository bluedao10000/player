import { messagesFor } from '../features/i18n/catalog'
import { siteName, siteOrigin } from '../site'
import { createFileRoute } from '@tanstack/react-router'
import { DiscoverHome } from '../features/worlds/discover-pages'

import { loadHome } from '../features/worlds/route-data'

export const Route = createFileRoute('/')({
  loader: () => loadHome(),
  head: () => ({
    links: [{ rel: 'canonical', href: siteOrigin + '/' }],
    meta: [
      { title: siteName + messagesFor('zh').t('route.animeWorldsAndStoryGuidesLeading') },
      {
        name: 'description',
        content:
          messagesFor('zh').t('page.home.description'),
      },
    ],
  }),
  component: () => <DiscoverHome page={Route.useLoaderData()} />,
})
