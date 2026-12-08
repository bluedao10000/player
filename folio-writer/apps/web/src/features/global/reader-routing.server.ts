import { mediaType, rawQuery } from '../../lib/worker-http'
import { readBody } from '../../lib/request-body.server'
import { isPublishedLocale, negotiateLocale, registry } from '../i18n/registry'
import { pageHref, parseReaderHref } from './paths'

const privateHeaders = { 'Cache-Control': 'private, no-store' }
export const allowReaderRead = () => new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } })
export const readerMissing = () => new Response(null, { status: 404 })
export const localeFormType = 'application/x-www-form-urlencoded'

function redirect(target: string, vary?: string) {
  return new Response(null, {
    status: 302, headers: { ...privateHeaders, Location: target, ...(vary ? { Vary: vary } : {}) },
  })
}

export async function switchLocale(request: Request, origin: string, current?: string) {
  const failure = (status: number, extra?: HeadersInit) =>
    new Response(null, { status, headers: { ...privateHeaders, ...extra } })
  if (request.method !== 'POST') return failure(405, { Allow: 'POST' })
  if (request.headers.get('Origin') !== origin) return failure(403)
  if (mediaType(request.headers) !== localeFormType) return failure(415)
  let raw: string
  try {
    raw = await readBody(request, 16_384)
  } catch {
    return failure(413)
  }
  try {
    decodeURIComponent(raw)
  } catch {
    return failure(400)
  }
  const fields = [...new URLSearchParams(raw)]
  const form = new URLSearchParams(fields)
  const to = form.get('to')
  const next = form.get('next')
  const parsed = parseReaderHref(next)
  if (fields.length !== 2 || !isPublishedLocale(to) || !parsed || !next || /[\\\x00-\x1f\x7f]/.test(next) ||
      (parsed.locale && !isPublishedLocale(parsed.locale)) ||
      (current !== undefined && next !== current)) return failure(400)
  return new Response(null, {
    status: 303,
    headers: {
      ...privateHeaders,
      Location: pageHref(parsed.page, to) + parsed.suffix,
      'Set-Cookie': `folio_locale=${registry[to].tag}; Path=/; Max-Age=31536000; Secure; HttpOnly; SameSite=Lax`,
    },
  })
}

export function readerRouting(request: Request, url: URL, siteOrigin: string) {
  const raw = url.pathname + rawQuery(url)
  if (url.pathname === '/locale/switch') return { response: switchLocale(request, siteOrigin) }
  // Retain the original path when the request adapter exposes it separately from
  // WHATWG URL normalization, so escapes cannot become valid reader addresses.
  const inputPath = /^https?:\/\/[^/?#]+([^?#]*)/i.exec(request.url)?.[1]
  const parsed = parseReaderHref((inputPath || url.pathname) + rawQuery(url))
  if (!parsed || (parsed.locale && !isPublishedLocale(parsed.locale))) return
  const read = request.method === 'GET' || request.method === 'HEAD'
  if (!parsed.locale && parsed.page.kind === 'home') {
    const locale = negotiateLocale(request.headers.get('Cookie'), request.headers.get('Accept-Language'))
    return { response: read ? redirect(pageHref(parsed.page, locale) + parsed.suffix, 'Cookie, Accept-Language') : allowReaderRead() }
  }
  if (!parsed.locale || parsed.alias) {
    return { response: read ? redirect(pageHref(parsed.page, parsed.locale ?? 'en') + parsed.suffix) : allowReaderRead() }
  }
  if (!read) {
    return { response: request.method === 'POST' && mediaType(request.headers) === localeFormType
      ? switchLocale(request, siteOrigin, raw) : allowReaderRead() }
  }
  return { page: parsed.page, view: { locale: parsed.locale, localized: true } as const }
}
