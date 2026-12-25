import { createFileRoute } from '@tanstack/react-router'
import { readerHead, privateReaderHeaders } from '../features/global/route-view'
import { Play, loadPlay, playCoverage } from '../features/post/ui'

export const Route = createFileRoute('/$locale/play/$slug')({
  loader: ({ params, context }) => loadPlay(params.slug, context.view),
  headers: () => privateReaderHeaders,
  head: ({ match, params, loaderData }) => readerHead(match.context.view, { kind: 'play', slug: params.slug }, playCoverage(loaderData, match.context.view.locale)),
  component: () => <Play story={Route.useLoaderData()} />,
})
