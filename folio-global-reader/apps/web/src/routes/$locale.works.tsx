import { knowledgeView, pageCoverage } from '../features/translations/provenance'
import { createFileRoute } from '@tanstack/react-router'
import { readerHead } from '../features/global/route-view'
import { discoverDirectory, discoverySearch } from '../features/worlds/discover'
import { DirectoryPage } from '../features/worlds/discover-pages'

export const Route = createFileRoute('/$locale/works')({
  validateSearch: discoverySearch,
  loaderDeps: ({ search }) => search,
  loader: ({ deps, context }) => discoverDirectory({ locale: context.view.locale, server: knowledgeView(context.view), data: { ...deps, kind: 'works' } }),
  head: ({ match, loaderData }) => readerHead(match.context.view, { kind: 'directory', directory: 'works' }, pageCoverage(loaderData, 'works')),
  component: () => <DirectoryPage kind="works" page={Route.useLoaderData()} search={Route.useSearch()} />,
})
