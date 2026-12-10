import { chapterHead, characterHead, sceneHead } from '../features/seo/world'
import { createFileRoute } from '@tanstack/react-router'
import { loadDetail, WorldDetail } from '../features/worlds/detail-route'

export const Route = createFileRoute('/work/$work/$kind/$slug')({
  loader: ({ params, location }) => loadDetail(params, location),
  head: ({ loaderData }) => {
    switch (loaderData?.kind) {
      case 'character': return characterHead(loaderData.page)
      case 'chapter': return chapterHead(loaderData.page)
      case 'scene': return sceneHead(loaderData.page)
      default: return {}
    }
  },
  component: () => <WorldDetail data={Route.useLoaderData()} />,
})
