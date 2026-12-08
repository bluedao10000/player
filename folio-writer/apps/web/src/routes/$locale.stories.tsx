import { knowledgeView, pageCoverage } from '../features/translations/provenance'
import { createFileRoute } from '@tanstack/react-router'
import { readerHead } from '../features/global/route-view'
import { discoverDirectory, discoverySearch } from '../features/worlds/discover'
import { DirectoryPage } from '../features/worlds/discover-pages'

export const Route = createFileRoute('/$locale/stories')({
  validateSearch: discoverySearch,
  loaderDeps: ({ search }) => search,
  loader: ({ deps, context }) => discoverDirectory({ locale: context.view.locale, server: knowledgeView(context.view), data: { ...deps, kind: 'stories' } }),
  head: ({ match, loaderData }) => readerHead(match.context.view, { kind: 'directory', directory: 'stories' }, pageCoverage(loaderData, 'stories')),
  component: () => <DirectoryPage kind="stories" page={Route.useLoaderData()} search={Route.useSearch()} />,
})
