import { chapterHead } from '../features/seo/world'
import { createFileRoute } from '@tanstack/react-router'
import { chapter } from '../features/worlds/api'
import { Reader } from '../features/post/editorial'

export const Route = createFileRoute('/story/$slug')({
  loader: ({ params }) =>
    chapter({ data: { work: 'tidepost', slug: params.slug } }),
  head: ({ loaderData }) => loaderData ? chapterHead(loaderData) : {},
  component: () => <Reader page={Route.useLoaderData()} />,
})
