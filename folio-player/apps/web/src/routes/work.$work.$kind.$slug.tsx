import { createFileRoute, notFound, useRouterState } from '@tanstack/react-router'
import { episodeRoleplayRequested, episodeRoleplayTarget, roleplaySlug } from '../features/worlds/episode-roleplay-links'
import { characterHead, sceneHead } from '../features/seo/world'
import { character, scene, overview } from '../features/worlds/api'
import { ChapterPage, PersonPage, ScenePage } from '../features/worlds/pages'
import { readableChapters } from '../features/worlds/work-chat-data'

export const Route = createFileRoute('/work/$work/$kind/$slug')({
  loaderDeps: ({ search }) => ({
    explore: 'explore' in search && String(search.explore) === '1',
    roleplay: episodeRoleplayRequested('roleplay' in search ? search.roleplay : undefined, 'roleScene' in search || 'roleCharacter' in search),
  }),
  loader: async ({ params, deps }) => {
    const data = { work: params.work, slug: params.slug }
    switch (params.kind) {
      case 'character':
        return { kind: 'character' as const, page: await character({ data }) }
      case 'chapter': {
        if (!roleplaySlug(data.work) || !roleplaySlug(data.slug)) throw notFound()
        if (deps.explore && !deps.roleplay) {
          const world = await overview({ data: data.work })
          const chapter = readableChapters(world).find(item => item.slug === data.slug)
          if (!chapter || world.work.slug !== data.work) throw notFound()
          return { kind: 'chat' as const, work: world.work, chapter }
        }
        return { kind: 'chapter' as const, targeted: deps.roleplay, ...data }
      }
      case 'scene':
        return { kind: 'scene' as const, page: await scene({ data }) }
      default:
        throw notFound()
    }
  },
  head: ({ loaderData }) => {
    switch (loaderData?.kind) {
      case 'character': return characterHead(loaderData.page)
      case 'scene': return sceneHead(loaderData.page)
      case 'chapter': if (!loaderData.targeted) return {}
      case 'chat': return { meta: [{ name: 'robots', content: 'noindex' }] }
      default: return {}
    }
  },
  component: WorldDetail,
})

function WorldDetail() {
  const data = Route.useLoaderData()
  const search = useRouterState({ select: state => state.location.searchStr })
  switch (data.kind) {
    case 'character':
      return <PersonPage {...data.page} />
    case 'chat':
      return <ChapterPage discussion={data}/>
    case 'chapter':
      return <ChapterPage work={data.work} chapter={data.slug}
        target={data.targeted ? episodeRoleplayTarget(new URLSearchParams(typeof window === 'undefined' ? search : window.location.search)) : undefined} />
    case 'scene':
      return <ScenePage {...data.page} />
  }
}
