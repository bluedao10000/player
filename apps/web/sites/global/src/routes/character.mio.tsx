import { characterHead } from '../features/seo/world'
import { createFileRoute } from '@tanstack/react-router'
import { Character } from '../features/post/character'
import characterCss from '../features/post/character.css?url'

import { character } from '../features/worlds/api'

export const Route = createFileRoute('/character/mio')({
  loader: () => character({ data: { work: 'tidepost', slug: 'mio' } }),
  head: ({ loaderData }) => {
    const head = loaderData ? characterHead(loaderData) : { links: [] }
    return { ...head, links: [...(head.links ?? []), { rel: 'stylesheet', href: characterCss }] }
  },
  component: () => <Character {...Route.useLoaderData()} />,
})
