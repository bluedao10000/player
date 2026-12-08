import { createFileRoute } from '@tanstack/react-router'
import { readerHead, privateReaderHeaders } from '../features/global/route-view'
import { findWorks } from '../features/knowledge-api'
import { Knowledge } from '../features/reader/knowledge-directory'
import { knowledgeSearch } from '../features/reader/route-data'

export const Route = createFileRoute('/$locale/knowledge/')({
  validateSearch: knowledgeSearch,
  loaderDeps: ({ search }) => search,
  loader: ({ deps }) => findWorks({ data: { q: deps.q ?? '', after: deps.after ?? '' } }),
  headers: () => privateReaderHeaders,
  head: ({ match }) => readerHead(match.context.view, { kind: 'knowledge' }),
  component: () => <Knowledge page={Route.useLoaderData()} q={Route.useSearch().q} />,
})
