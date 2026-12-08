import { createFileRoute } from '@tanstack/react-router'
import { readerHead, privateReaderHeaders } from '../features/global/route-view'
import { Play, loadPlay } from '../features/post/ui'

export const Route = createFileRoute('/$locale/play/$slug')({
  loader: ({ params }) => loadPlay(params.slug),
  headers: () => privateReaderHeaders,
  head: ({ match, params }) => readerHead(match.context.view, { kind: 'play', slug: params.slug }),
  component: () => <Play story={Route.useLoaderData()} />,
})
