import { displayHref, pageHref, parseReaderHref } from '../global/paths'
import { domesticView, isPublishedLocale, type ReaderView } from '../i18n/registry'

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
