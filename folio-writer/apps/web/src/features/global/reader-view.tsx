import { createContext, useContext } from 'react'
import { fieldAttributes } from '../translations/provenance'
import { useRouter } from '@tanstack/react-router'
import type { ComponentPropsWithRef, ReactNode } from 'react'
import { displayHref } from './paths'
import { useMessages, useReaderView } from '../i18n/provider'
import { publishedLocales } from '../i18n/registry'
import { sourceCoverage, usesSourceFallback, type Coverage } from '../seo/metadata'

export function useDisplayHref() {
  const view = useReaderView()
  return (href: string) => displayHref(href, view)
}

export function ReaderLink({ href, ...props }: ComponentPropsWithRef<'a'>) {
  const display = useDisplayHref()
  return <a {...props} href={href === undefined ? undefined : display(href)} />
}

export function SourceText({ children, lang = 'zh-CN' }: { children: ReactNode; lang?: string }) {
  const view = useReaderView()
  return view.localized || lang !== 'zh-CN' ? <span lang={lang} data-source-text="">{children}</span> : children
}

export function FieldText({ owner, field, children }: { owner: unknown; field: string; children: ReactNode }) {
  const attrs = useFieldAttributes(owner, field)
  return attrs.lang ? <span {...attrs}>{children}</span> : children
}

export function useFieldAttributes(owner: unknown, field: string) {
  return fieldAttributes(owner, field, useReaderView().localized)
}

export const RouteCoverage = createContext<Coverage>(sourceCoverage)

export function LanguageSwitcher() {
  const view = useReaderView()
  return view.localized ? <LocalizedLanguageSwitcher /> : null
}

function LocalizedLanguageSwitcher() {
  const view = useReaderView()
  const { t } = useMessages()
  const router = useRouter({ warn: false })
  const href = router?.state.matches[0]?.context.readerRequestHref ?? router?.state.location.href ?? '/'
  return (
    <form className="reader-languages" method="post" aria-label={t('nav.language')}
      onSubmit={event => {
        event.currentTarget.action = '/locale/switch'
        const next = event.currentTarget.elements.namedItem('next') as HTMLInputElement
        next.value = window.location.href.slice(window.location.origin.length)
      }}>
      <input type="hidden" name="next" value={href.split('#')[0]} readOnly />
      {publishedLocales().map(({ id: locale, tag, nativeName }) => (
        <button key={locale} name="to" value={locale} lang={tag}
          aria-current={locale === view.locale ? 'true' : undefined}>{nativeName}</button>
      ))}
    </form>
  )
}

export function SourceNotice({ coverage }: { coverage?: Coverage }) {
  const routeCoverage = useContext(RouteCoverage)
  const view = useReaderView()
  const { t } = useMessages()
  return view.localized && usesSourceFallback(view.locale, coverage ?? routeCoverage) ? <p className="reader-source-notice">{t('source.notice')}</p> : null
}
