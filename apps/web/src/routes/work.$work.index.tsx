import { createFileRoute, useRouterState } from '@tanstack/react-router'
import { workHead } from '../features/seo/world'
import { overview } from '../features/worlds/api'
import { WorkPage } from '../features/worlds/pages'

export const Route = createFileRoute('/work/$work/')({
  validateSearch: (search: Record<string, unknown>) => search,
  loader: ({ params }) => overview({ data: params.work }),
  head: ({ loaderData }) => loaderData ? workHead(loaderData) : {},
  component: WorldEntry,
})

function WorldEntry() {
  const search = useRouterState({ select: state => state.location.searchStr })
  return <WorkPage {...Route.useLoaderData()} search={search}/>
}
