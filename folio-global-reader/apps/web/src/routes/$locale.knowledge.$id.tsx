import { createFileRoute, notFound } from '@tanstack/react-router'
import { readerKnowledgeId } from '../features/global/paths'
import { readerHead, privateReaderHeaders } from '../features/global/route-view'
import { readWork } from '../features/knowledge-api'
import { Work } from '../features/reader/knowledge-detail'

export const Route = createFileRoute('/$locale/knowledge/$id')({
  loader: ({ params }) => {
    if (!readerKnowledgeId.test(params.id)) throw notFound()
    return readWork({ data: params.id })
  },
  headers: () => privateReaderHeaders,
  head: ({ params, match }) => readerHead(match.context.view, { kind: 'knowledge', id: params.id }),
  component: () => <Work w={Route.useLoaderData()} />,
})
