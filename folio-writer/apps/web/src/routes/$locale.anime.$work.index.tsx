import { createFileRoute, notFound, useRouterState } from '@tanstack/react-router'
import { readerSlug } from '../features/global/paths'
import { readerHead } from '../features/global/route-view'
import { workHead } from '../features/seo/world'
import { WorkPage } from '../features/worlds/pages'
import { loadWork } from '../features/worlds/route-data'

export const Route = createFileRoute('/$locale/anime/$work/')({
  validateSearch: (search: Record<string, unknown>) => search,
  loaderDeps: ({ search }) => ({ chapter: search.chapter, scene: search.scene, explore: search.explore, session: search.session }),
  loader: ({ params, deps }) => {
    if (!readerSlug.test(params.work)) throw notFound()
    return loadWork(params.work, deps)
  },
  head: ({ loaderData, match, params }) => loaderData ? workHead(loaderData.world, match.context.view)
    : readerHead(match.context.view, { kind: 'work', work: params.work }),
  component: WorldEntry,
})

function WorldEntry() {
  const search = useRouterState({ select: state => state.location.searchStr })
  const { world, initialScene } = Route.useLoaderData()
  return <WorkPage {...world} search={search} initialScene={initialScene} />
}
