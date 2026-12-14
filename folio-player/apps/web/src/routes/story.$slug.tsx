import { EpisodeRoleplayPage } from '../features/worlds/episode-roleplay'
import { episodeRoleplayRequested, episodeRoleplayTarget } from '../features/worlds/episode-roleplay-links'
import { chapterHead } from '../features/seo/world'
import { createFileRoute, useRouterState } from '@tanstack/react-router'
import { chapter } from '../features/worlds/api'
import { Reader } from '../features/post/editorial'

export const Route = createFileRoute('/story/$slug')({
  loaderDeps: ({ search }) => ({
    roleplay: episodeRoleplayRequested('roleplay' in search ? search.roleplay : undefined, 'roleScene' in search || 'roleCharacter' in search),
  }),
  loader: async ({ params, deps }) => deps.roleplay
    ? { kind: 'roleplay' as const, slug: params.slug }
    : { kind: 'story' as const, page: await chapter({ data: { work: 'tidepost', slug: params.slug } }) },
  head: ({ loaderData }) => loaderData?.kind === 'story' ? chapterHead(loaderData.page) : { meta: [{ name: 'robots', content: 'noindex' }] },
  component: () => {
    const data = Route.useLoaderData()
    const search = useRouterState({ select: state => state.location.searchStr })
    return data.kind === 'roleplay'
      ? <EpisodeRoleplayPage work="tidepost" chapter={data.slug} chapterHref={'/story/' + encodeURIComponent(data.slug)}
          target={episodeRoleplayTarget(new URLSearchParams(typeof window === 'undefined' ? search : window.location.search))} />
      : <Reader page={data.page} />
  },
})
