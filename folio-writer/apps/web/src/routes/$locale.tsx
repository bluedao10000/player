import { createFileRoute, notFound, Outlet } from '@tanstack/react-router'
import { ReaderProvider } from '../features/i18n/provider'
import { isPublishedLocale } from '../features/i18n/registry'

export const Route = createFileRoute('/$locale')({
  beforeLoad: ({ params, context }) => {
    if (!context.localeRouting || !isPublishedLocale(params.locale)) throw notFound()
    return { view: { locale: params.locale, localized: true, overlay: context.overlay } as const }
  },
  component: () => <ReaderProvider view={Route.useRouteContext().view}><Outlet /></ReaderProvider>,
})
