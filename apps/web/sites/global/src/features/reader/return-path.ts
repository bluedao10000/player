import { displayHref, pageHref, parseReaderHref } from '../global/paths'
import { domesticView, isPublishedLocale, preferenceLocale, type ReaderView } from '../i18n/registry'

function readerReturnTarget(raw: unknown) {
  if (typeof raw !== 'string' || /[\\\x00-\x1f\x7f]/.test(raw)) return
  const parsed = parseReaderHref(raw)
  if (parsed && parsed.page.kind !== 'login' && (!parsed.locale || isPublishedLocale(parsed.locale))) return parsed
}

export function returnPath(raw: unknown, view: ReaderView = domesticView) {
  if (view.localized) {
    const target = readerReturnTarget(raw)
    return target ? pageHref(target.page, view.locale) + target.suffix : displayHref('/me', view)
  }
  if (typeof raw !== 'string' || !raw.startsWith('/') || /[\\\x00-\x1f]/.test(raw)) return '/me'
  try {
    const url = new URL(raw, 'https://local.invalid')
    if (url.origin === 'https://local.invalid' &&
      /^\/(?:$|(?:me|shelf|works|stories|characters)$|(?:story|work|character|scene|world)\/[a-z0-9/-]+$)/.test(url.pathname))
      return url.pathname + url.search + url.hash
  } catch {}
  return '/me'
}

export function localizedCallback(location: string, cookie: string | null) {
  const route = parseReaderHref(location)
  if (!route || (route.locale && !isPublishedLocale(route.locale))) return
  const query = new URL(location, 'https://local.invalid').searchParams
  const nested = route.page.kind === 'login' ? readerReturnTarget(query.get('returnTo')) : undefined
  const locale = (isPublishedLocale(nested?.locale) ? nested.locale : undefined) ??
    (isPublishedLocale(route.locale) ? route.locale : undefined) ?? preferenceLocale(cookie) ?? 'en'
  if (route.page.kind !== 'login') return pageHref(route.page, locale) + route.suffix
  if (query.has('returnTo')) query.set('returnTo', returnPath(query.get('returnTo'), { locale, localized: true }))
  const search = query.toString()
  return pageHref(route.page, locale) + (search ? '?' + search : '')
}
