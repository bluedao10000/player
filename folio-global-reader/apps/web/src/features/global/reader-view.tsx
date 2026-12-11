import { createContext, useContext, useEffect, useRef } from 'react'
import { fieldAttributes } from '../translations/provenance'
import { useRouter } from '@tanstack/react-router'
import type { ComponentPropsWithRef, ReactNode } from 'react'
import { displayHref } from './paths'
import { useMessages, useReaderView } from '../i18n/provider'
import { publishedLocales, registry } from '../i18n/registry'
import { sourceCoverage, usesSourceFallback, type Coverage } from '../seo/metadata'

export function useDisplayHref() {
  const view = useReaderView()
  return (href: string) => displayHref(href, view)
}

export function ReaderLink({ href, ...props }: ComponentPropsWithRef<'a'>) {
  const display = useDisplayHref()
  return <a {...props} href={href === undefined ? undefined : display(href)} />
}

const ParentLanguage = createContext<string | undefined>(undefined)

export function SourceText({ children, lang = 'zh-CN' }: { children: ReactNode; lang?: string }) {
  const view = useReaderView()
  const parentLang = useContext(ParentLanguage)
  return view.localized || lang !== 'zh-CN' || (parentLang !== undefined && parentLang !== lang)
    ? <span lang={lang} data-source-text=""><ParentLanguage.Provider value={lang}>{children}</ParentLanguage.Provider></span>
    : children
}

export function FieldText({ owner, field, children, inheritedLang }: { owner: unknown; field: string; children: ReactNode; inheritedLang?: string }) {
  const parentLang = useContext(ParentLanguage)
  const attrs = useFieldAttributes(owner, field, inheritedLang)
  return attrs.lang ? <span {...attrs}><ParentLanguage.Provider value={attrs.lang}>{children}</ParentLanguage.Provider></span>
    : inheritedLang !== undefined && inheritedLang !== parentLang
      ? <ParentLanguage.Provider value={inheritedLang}>{children}</ParentLanguage.Provider>
      : children
}

export function useFieldAttributes(owner: unknown, field: string, inheritedLang?: string) {
  const view = useReaderView()
  const parentLang = useContext(ParentLanguage)
  return fieldAttributes(owner, field, view.localized && view.locale, inheritedLang ?? parentLang)
}

export const RouteCoverage = createContext<Coverage>(sourceCoverage)

export function LanguageSwitcher() {
  const view = useReaderView()
  return view.localized ? <LocalizedLanguageSwitcher /> : null
}

function LocalizedLanguageSwitcher() {
  const { locale } = useReaderView()
  const { t } = useMessages()
  const router = useRouter({ warn: false })
  const href = router?.state.matches[0]?.context.readerRequestHref ?? router?.state.location.href ?? '/'
  const { tag, nativeName } = registry[locale]
  const disclosure = useRef<HTMLDetailsElement>(null)
  const trigger = useRef<HTMLElement>(null)
  const next = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const details = disclosure.current
    if (!details) return

    const dismissOutside = (event: PointerEvent) => {
      if (details.open && event.target instanceof Node && !details.contains(event.target)) details.open = false
    }

    const dismissOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || !details.open || !details.getClientRects().length) return
      event.preventDefault()
      details.open = false
      trigger.current?.focus()
    }

    document.addEventListener('pointerdown', dismissOutside, true)
    document.addEventListener('keydown', dismissOnEscape)
    return () => {
      document.removeEventListener('pointerdown', dismissOutside, true)
      document.removeEventListener('keydown', dismissOnEscape)
    }
  }, [])

  return (
    <details className="reader-language" ref={disclosure}
      onBlur={event => {
        const { currentTarget, relatedTarget } = event
        if (relatedTarget instanceof Node && !currentTarget.contains(relatedTarget)) currentTarget.open = false
      }}>
      <summary className="reader-language-trigger" ref={trigger} aria-label={`${t('nav.language')}: ${nativeName}`}>
        <span lang={tag}>{nativeName}</span>
      </summary>
      <form className="reader-languages" method="post" aria-label={t('nav.language')}
        onSubmit={event => {
          event.currentTarget.action = '/locale/switch'
          if (next.current) next.current.value = window.location.href.slice(window.location.origin.length)
        }}>
        <input type="hidden" name="next" value={href.split('#')[0]} ref={next} readOnly />
        {publishedLocales().map(({ id, tag, nativeName }) => (
          <button type="submit" key={id} name="to" value={id} lang={tag}
            aria-current={id === locale ? 'true' : undefined}>{nativeName}</button>
        ))}
      </form>
    </details>
  )
}

export function SourceNotice({ coverage }: { coverage?: Coverage }) {
  const routeCoverage = useContext(RouteCoverage)
  const view = useReaderView()
  const { t } = useMessages()
  return view.localized && usesSourceFallback(view.locale, coverage ?? routeCoverage) ? <p className="reader-source-notice">{t('source.notice')}</p> : null
}
