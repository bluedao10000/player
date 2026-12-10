import { messagesFor } from '../features/i18n/catalog'
import { knowledgeSearch } from '../features/reader/route-data'
import { Knowledge } from '../features/reader/knowledge-directory'
import { siteTitle } from '../site'
import { createFileRoute } from '@tanstack/react-router'
import { findWorks } from '../features/knowledge-api'

export const Route = createFileRoute('/knowledge/')({
  head: () => ({
    meta: [
      { title: siteTitle(messagesFor('zh').t('page.knowledge.title')) },
      { name: 'robots', content: 'noindex' },
    ],
  }),
  validateSearch: knowledgeSearch,
  loaderDeps: ({ search }) => search,
  loader: ({ deps }) =>
    findWorks({ data: { q: deps.q ?? '', after: deps.after ?? '' } }),
  component: () => <Knowledge page={Route.useLoaderData()} q={Route.useSearch().q} />,
})
