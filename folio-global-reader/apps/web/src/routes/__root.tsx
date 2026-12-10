import { createRootRouteWithContext, Outlet, useRouterState } from '@tanstack/react-router'
import '../features/post/post.css'
import { Document } from '../lib/document'
import { brandMark } from '../lib/brand'
import { imageUrl } from '../lib/images'
import { readerViewFor } from '../features/global/route-view'
import { messagesFor } from '../features/i18n/catalog'
import { ReaderProvider } from '../features/i18n/provider'
import { ReaderHead } from '../features/seo/reader-head'
import type { ReaderView, SitePolicy } from '../features/i18n/registry'

export type ReaderRouterContext = { localeRouting: boolean; view: ReaderView; overlay?: boolean; sitePolicy?: SitePolicy }

function ReaderStatus({ message }: { message: 'status.loading' | 'status.missing' | 'status.unavailable' }) {
  const context = Route.useRouteContext()
  const pathname = useRouterState({ select: state => state.location.pathname })
  return <main className="wrap" role="status">{messagesFor(readerViewFor(pathname, context.localeRouting).locale).t(message)}</main>
}

export const Route = createRootRouteWithContext<ReaderRouterContext>()({
  beforeLoad: ({ context, location, serverContext }: {
    context: ReaderRouterContext
    location: { pathname: string }
    serverContext?: { readerRequestHref?: string }
  }) => ({
    view: { ...readerViewFor(location.pathname, context.localeRouting), sitePolicy: context.sitePolicy, overlay: context.overlay },
    readerRequestHref: serverContext?.readerRequestHref,
  }),
  head: ({ match }) => {
    const brand = messagesFor(match.context.view.locale).t('brand.name')
    return {
      links: [
        { rel: 'icon', type: 'image/svg+xml', sizes: 'any', href: brandMark },
        { rel: 'apple-touch-icon', sizes: '180x180', href: imageUrl('/brand/apple-touch-icon.png') },
      ],
      meta: [{ title: brand }, { property: 'og:site_name', content: brand }],
    }
  },
  shellComponent: Document,
  pendingComponent: () => <ReaderStatus message="status.loading" />,
  errorComponent: () => <ReaderStatus message="status.unavailable" />,
  notFoundComponent: () => <ReaderStatus message="status.missing" />,
  component: () => <ReaderProvider view={Route.useRouteContext().view}><ReaderHead /><Outlet /></ReaderProvider>,
})
