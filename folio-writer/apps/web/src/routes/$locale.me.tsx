import { createFileRoute } from '@tanstack/react-router'
import { readerHead, privateReaderHeaders } from '../features/global/route-view'
import { GuestLibrary } from '../features/reader/guest'
import { libraryCatalog } from '../features/reader/library'

export const Route = createFileRoute('/$locale/me')({
  loader: ({ context }) => libraryCatalog(context.view),
  headers: () => privateReaderHeaders,
  head: ({ match }) => readerHead(match.context.view, { kind: 'me' }),
  component: () => <GuestLibrary catalog={Route.useLoaderData()} />,
})
