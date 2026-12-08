import { createFileRoute } from '@tanstack/react-router'
import { readerHead } from '../features/global/route-view'
import { DiscoverHome } from '../features/worlds/discover-pages'
import { loadHome } from '../features/worlds/route-data'

export const Route = createFileRoute('/$locale/')({
  loader: ({ context, location }) => loadHome(context.view, location.pathname),
  head: ({ match }) => readerHead(match.context.view, { kind: 'home' }),
  component: () => <DiscoverHome page={Route.useLoaderData()} />,
})
