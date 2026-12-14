import { readableChapters } from '../features/worlds/work-chat-data'
import { EpisodeRoleplayPage } from '../features/worlds/episode-roleplay'
import { episodeRoleplayRequested, episodeRoleplayTarget } from '../features/worlds/episode-roleplay-links'
import { chapterHead, characterHead, sceneHead } from '../features/seo/world'
import { createFileRoute, notFound, redirect, useRouterState } from '@tanstack/react-router'
import { character, chapter, scene, overview } from '../features/worlds/api'
import { ChapterPage, PersonPage, ScenePage, WorkPage } from '../features/worlds/pages'

export const Route = createFileRoute('/work/$work/$kind/$slug')({
  loaderDeps: ({ search }) => ({
    explore: 'explore' in search && String(search.explore) === '1',
    roleplay: episodeRoleplayRequested('roleplay' in search ? search.roleplay : undefined, 'roleScene' in search || 'roleCharacter' in search),
  }),
  loader: async ({ params, location, deps }) => {
    const data = { work: params.work, slug: params.slug }
    switch (params.kind) {
      case 'character': {
        const page = await character({ data })
        if (page.character.href.startsWith('/character/'))
          throw redirect({ href: page.character.href + location.searchStr + (location.hash ? "#" + location.hash : "") })
        return {
          kind: 'character' as const,
          page,
        }
      }
      case 'chapter': {
        if (deps.roleplay) return { kind: 'roleplay' as const, ...data }
        if (deps.explore && !location.hash) {
          const world = await overview({ data: params.work })
          const selected = readableChapters(world).find(item => item.slug === data.slug)
          if (selected && !selected.href.startsWith('/story/')) return { kind: 'chat' as const, world, slug: data.slug }
        }
        const page = await chapter({ data })
        if (page.chapter.href.startsWith('/story/'))
          throw redirect({ href: page.chapter.href + location.searchStr + (location.hash ? "#" + location.hash : "") })
        return {
          kind: 'chapter' as const,
          page,
        }
      }
      case 'scene': {
        const page = await scene({ data })
        return {
          kind: 'scene' as const,
          page,
        }
      }
      default:
        throw notFound()
    }
  },
  head: ({ loaderData }) => {
    switch (loaderData?.kind) {
      case 'character': return characterHead(loaderData.page)
      case 'chapter': return chapterHead(loaderData.page)
      case 'scene': return sceneHead(loaderData.page)
      case 'chat':
      case 'roleplay': return { meta: [{ name: 'robots', content: 'noindex' }] }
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
    case 'chat': {
      const params = new URLSearchParams(search)
      params.set('chapter', data.slug)
      return <WorkPage {...data.world} search={params.toString()} entryChapter={data.slug}/>
    }
    case 'chapter':
      return <ChapterPage {...data.page} />
    case 'roleplay':
      return <EpisodeRoleplayPage work={data.work} chapter={data.slug}
        target={episodeRoleplayTarget(new URLSearchParams(typeof window === 'undefined' ? search : window.location.search))} />
    case 'scene':
      return <ScenePage {...data.page} />
  }
}
