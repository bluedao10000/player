import { EpisodeRoleplayPage } from '../features/worlds/episode-roleplay'
import { chapterHead } from '../features/seo/world'
import { createFileRoute } from '@tanstack/react-router'
import { chapter } from '../features/worlds/api'
import { Reader } from '../features/post/editorial'

export const Route = createFileRoute('/story/$slug')({
  loaderDeps: ({ search }) => ({ roleplay: 'roleplay' in search && String(search.roleplay) === '1' }),
  loader: async ({ params, deps }) => deps.roleplay
    ? { kind: 'roleplay' as const, slug: params.slug }
    : { kind: 'story' as const, page: await chapter({ data: { work: 'tidepost', slug: params.slug } }) },
  head: ({ loaderData }) => loaderData?.kind === 'story' ? chapterHead(loaderData.page) : { meta: [{ name: 'robots', content: 'noindex' }] },
  component: () => {
    const data = Route.useLoaderData()
    return data.kind === 'roleplay'
      ? <EpisodeRoleplayPage work="tidepost" chapter={data.slug} />
      : <Reader page={data.page} />
  },
})
