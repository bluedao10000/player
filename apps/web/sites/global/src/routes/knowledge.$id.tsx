import { messagesFor } from '../features/i18n/catalog'
import { Work } from '../features/reader/knowledge-detail'
import { siteTitle } from '../site'
import { createFileRoute } from '@tanstack/react-router'
import { readWork } from '../features/knowledge-api'

export const Route = createFileRoute('/knowledge/$id')({
  loader: ({ params }) => readWork({ data: params.id }),
  head: ({ loaderData }) => ({
    meta: [
      { title: siteTitle((loaderData?.canonical_title ?? messagesFor('zh').t('nav.works')) + messagesFor('zh').t('route.workLookupLeading')) },
      { name: 'robots', content: 'noindex' },
    ],
  }),
  component: () => <Work w={Route.useLoaderData()} />,
})
