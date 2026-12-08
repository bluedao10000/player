import { createFileRoute, useRouterState } from '@tanstack/react-router'
import { explorationSessionId } from '@anime/shared/exploration'
import { worldScene } from '@anime/shared/knowledge'
import { workHead } from '../features/seo/world'
import { overview } from '../features/worlds/api'
import { WorkPage } from '../features/worlds/pages'
import { workSelection } from '../features/worlds/work-selection'

export const Route = createFileRoute('/work/$work/')({
  validateSearch: (search: Record<string, unknown>) => search,
  loaderDeps: ({ search }) => ({ chapter: search.chapter, scene: search.scene, explore: search.explore, session: search.session }),
  loader: async ({ params, deps }) => {
    const world = await overview({ data: params.work })
    const search = new URLSearchParams(Object.entries(deps).flatMap(([key, value]) =>
      typeof value === 'string' || typeof value === 'number' ? [[key, String(value)]] : []))
    if (search.get('explore') === '1' || explorationSessionId(search.get('session'))) return { world }
    const { scene } = workSelection(world, search)
    // Scene detail owns the cast and the canonical paragraph anchor. Keep the
    // public overview usable when that independent read is temporarily unavailable.
    const initialScene = scene ? await worldScene(world.work.slug, scene.slug).catch(() => undefined) : undefined
    return { world, initialScene }
  },
  head: ({ loaderData }) => loaderData ? workHead(loaderData.world) : {},
  component: WorldEntry,
})

function WorldEntry() {
  const search = useRouterState({ select: state => state.location.searchStr })
  const { world, initialScene } = Route.useLoaderData()
  return <WorkPage {...world} search={search} initialScene={initialScene}/>
}
