import { createFileRoute } from '@tanstack/react-router'
import { chapterHead, characterHead, sceneHead } from '../features/seo/world'
import { loadDetail, WorldDetail } from '../features/worlds/detail-route'
import characterCss from '../features/post/character.css?url'

export const Route = createFileRoute('/$locale/anime/$work/$kind/$slug')({
  loaderDeps: ({ search }) => ({ roleplay: 'roleplay' in search && String(search.roleplay) === '1' }),
  loader: ({ params, location, context }) => loadDetail(params, location, context.view),
  head: ({ loaderData, match }) => {
    const { view } = match.context
    switch (loaderData?.kind) {
      case 'roleplay': return { meta: [{ name: 'robots', content: 'noindex' }] }
      case 'chapter': return chapterHead(loaderData.page, view)
      case 'scene': return sceneHead(loaderData.page, view)
      case 'character': {
        const head = characterHead(loaderData.page, view)
        if (loaderData.page.character.href === '/character/mio')
          return { ...head, links: [...head.links, { rel: 'stylesheet', href: characterCss }] }
        return head
      }
      default: return {}
    }
  },
  component: () => <WorldDetail data={Route.useLoaderData()} />,
})
