import { createFileRoute, useRouterState } from '@tanstack/react-router'
import { explorationSessionId } from '@anime/shared/exploration'
import { worldScene } from '@anime/shared/knowledge'
import { workHead } from '../features/seo/world'
import { overview } from '../features/worlds/api'
import { WorkPage } from '../features/worlds/pages'
import { readableChapters } from '../features/worlds/work-chat-data'
import { workSelection } from '../features/worlds/work-overview'

export const Route = createFileRoute('/work/$work/')({
  loader: async ({ params, location }) => {
    const world = await overview({ data: params.work })
    const search = new URLSearchParams(location.searchStr)
    if (search.get('explore') === '1' || explorationSessionId(search.get('session'))) return { world }
    const selected = workSelection(world, search)
    const chapter = selected.chapter || readableChapters(world)[0]
    const opening = selected.scene || world.scenes.find(s => s.chapter_slug === chapter?.slug)
    // Scene detail owns the cast and the canonical paragraph anchor. Keep the
    // public overview usable when that independent read is temporarily unavailable.
    const initialScene = opening ? await worldScene(world.work.slug, opening.slug).catch(() => undefined) : undefined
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
