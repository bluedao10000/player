import { createFileRoute } from '@tanstack/react-router'
import { readerHead } from '../features/global/route-view'
import { discoverDirectory, discoverySearch } from '../features/worlds/discover'
import { DirectoryPage } from '../features/worlds/discover-pages'

export const Route = createFileRoute('/$locale/characters')({
  validateSearch: discoverySearch,
  loaderDeps: ({ search }) => search,
  loader: ({ deps, context }) => discoverDirectory({ locale: context.view.locale, data: { ...deps, kind: 'characters' } }),
  head: ({ match }) => readerHead(match.context.view, { kind: 'directory', directory: 'characters' }),
  component: () => <DirectoryPage kind="characters" page={Route.useLoaderData()} search={Route.useSearch()} />,
})
