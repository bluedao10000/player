import { loadWork } from '../features/worlds/route-data'
import { createFileRoute, useRouterState } from '@tanstack/react-router'
import { workHead } from '../features/seo/world'
import { WorkPage } from '../features/worlds/pages'

export const Route = createFileRoute('/work/$work/')({
  validateSearch: (search: Record<string, unknown>) => search,
  loaderDeps: ({ search }) => ({ chapter: search.chapter, scene: search.scene, explore: search.explore, session: search.session }),
  loader: ({ params, deps }) => loadWork(params.work, deps),
  head: ({ loaderData }) => loaderData ? workHead(loaderData.world) : {},
  component: WorldEntry,
})

function WorldEntry() {
  const search = useRouterState({ select: state => state.location.searchStr })
  const { world, initialScene } = Route.useLoaderData()
  return <WorkPage {...world} search={search} initialScene={initialScene}/>
}
