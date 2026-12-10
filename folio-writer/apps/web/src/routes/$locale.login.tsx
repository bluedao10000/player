import { createFileRoute } from '@tanstack/react-router'
import { readerHead, privateReaderHeaders } from '../features/global/route-view'
import { libraryCatalog } from '../features/reader/library'
import { ReaderLogin, returnPath } from '../features/reader/login'
import { loginSearch } from '../features/reader/route-data'

export const Route = createFileRoute('/$locale/login')({
  validateSearch: loginSearch,
  loader: ({ context }) => libraryCatalog(context.view),
  headers: () => privateReaderHeaders,
  head: ({ match }) => readerHead(match.context.view, { kind: 'login' }),
  component: Login,
})

function Login() {
  const { returnTo, wechat, google } = Route.useSearch()
  return <ReaderLogin wechat={wechat} google={google} returnTo={returnPath(returnTo, Route.useRouteContext().view)} chapters={Route.useLoaderData() ?? []} />
}
