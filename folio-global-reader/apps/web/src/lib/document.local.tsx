import { readerViewFor } from '../features/global/route-view'
import { registry } from '../features/i18n/registry'
import { Scripts, useRouterState } from '@tanstack/react-router'
import type { ReactNode } from 'react'
import postCss from '../features/post/post.css?url'

export function Document({ children }: { children: ReactNode }) {
  const pathname = useRouterState({ select: state => state.location.pathname })
  const view = readerViewFor(pathname, Boolean(import.meta.env.FOLIO_LOCALE_ROUTING))
  return (
    <html lang={registry[view.locale].tag} data-folio-localized={view.localized || undefined}
      data-folio-site-policy={import.meta.env.FOLIO_SITE_POLICY === 'global' ? 'global' : undefined}>
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        <meta name="theme-color" content="#0b0e1a" />
        <link rel="stylesheet" href={postCss} />
      </head>
      <body>{children}<Scripts /></body>
    </html>
  )
}
