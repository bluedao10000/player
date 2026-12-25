import { messagesFor } from '../features/i18n/catalog'
import { siteTitle } from '../site'
import { createFileRoute } from '@tanstack/react-router'
import { Play, loadPlay } from '../features/post/ui'

export const Route = createFileRoute('/play/$slug')({
  loader: ({ params }) => loadPlay(params.slug),
  head: ({ loaderData }) => ({
    meta: [
      { title: siteTitle((loaderData?.title ?? messagesFor('zh').t('route.storyNotFound')) + messagesFor('zh').t('route.interactiveStoryLeading')) },
      { name: 'description', content: loaderData?.intro },
      { name: 'robots', content: 'noindex' },
    ],
  }),
  component: () => <Play story={Route.useLoaderData()} />,
})
