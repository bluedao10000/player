import { knowledgeView, pageCoverage } from '../features/translations/provenance'
import { createFileRoute } from '@tanstack/react-router'
import { readerHead } from '../features/global/route-view'
import { discoverDirectory, discoverySearch } from '../features/worlds/discover'
import { DirectoryPage } from '../features/worlds/discover-pages'

export const Route = createFileRoute('/$locale/characters')({
  validateSearch: discoverySearch,
  loaderDeps: ({ search }) => search,
  loader: ({ deps, context }) => discoverDirectory({ locale: context.view.locale, server: knowledgeView(context.view), data: { ...deps, kind: 'characters' } }),
  head: ({ match, loaderData }) => readerHead(match.context.view, { kind: 'directory', directory: 'characters' }, pageCoverage(loaderData, 'characters')),
  component: () => <DirectoryPage kind="characters" page={Route.useLoaderData()} search={Route.useSearch()} />,
})
