import { KnowledgeError } from '@anime/shared/knowledge'
import { digest } from '../translations/core'
import { overlaySelectors, representationLanguage, type TranslationService } from '../translations/service.server'
import { localizedCallback } from './return-path'
import { explorationTurnEventsPath } from '@anime/shared/exploration'
import { readBody } from '../../lib/request-body.server'
import { discardBody, mediaType, pickHeaders, rawQuery, upstreamUrl, validators } from '../../lib/worker-http'
import type { FullSiteSettings } from '../global/site.server'
import { readerAuthAction, readerAuthActionAllowed } from './auth-path.server'

const cookiePattern = /^(folio_reader|folio_flow)=([a-f0-9]{64}|)$/
const eventsHeaderTimeout = 4500
// Match the public knowledge routes in the ingress configuration.
const publicKnowledgePath = /^\/api\/v1\/knowledge\/(?:discovery|works(?:\/[0-9a-fA-F-]{36})?|worlds(?:\/[a-z0-9-]+(?:\/(?:characters|chapters|scenes)\/[a-z0-9-]+)?)?)$/

function gatewayFailure(status: number) {
  return new Response(null, { status, headers: { 'Cache-Control': 'no-store' } })
}

function relay(response: Response, headers: Headers) {
  return new Response(response.body, { status: response.status, headers })
}

export async function publicKnowledge(request: Request, url: URL, contentOrigin: string, translations?: TranslationService) {
  if (!publicKnowledgePath.test(url.pathname)) return gatewayFailure(404)
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } })
  }
  const selection = overlaySelectors(url, Boolean(translations))
  if (selection?.error !== undefined) return gatewayFailure(selection.error)
  if (translations && selection?.project) {
    return localizedKnowledge(request, selection.source, selection.locale, translations)
  }
  if (selection) url = selection.source
  try {
    const upstream = await fetch(upstreamUrl(contentOrigin, url), {
      method: request.method,
      headers: pickHeaders(request.headers, ['Accept', ...validators]),
      redirect: 'manual',
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(12000)]),
    })
    const type = mediaType(upstream.headers)
    if ((upstream.status >= 300 && upstream.status < 400 && upstream.status !== 304) ||
        (upstream.ok && upstream.status !== 204 && type !== 'application/json' && !type.endsWith('+json'))) {
      discardBody(upstream)
      return gatewayFailure(502)
    }
    const headers = pickHeaders(upstream.headers, [
      'Content-Type', 'Cache-Control', 'ETag', 'Last-Modified', 'Vary', 'Age', 'Expires', 'Retry-After',
    ])
    if (!headers.has('Cache-Control')) headers.set('Cache-Control', 'no-cache')
    headers.set('X-Content-Type-Options', 'nosniff')
    if (type === 'text/html') {
      discardBody(upstream)
      headers.delete('Content-Type')
      return new Response(null, { status: upstream.status, headers })
    }
    return relay(upstream, headers)
  } catch {
    return gatewayFailure(503)
  }
}

async function localizedKnowledge(request: Request, source: URL, locale: Parameters<TranslationService['read']>[1], translations: TranslationService) {
  try {
    const { body, response } = await translations.read(source, locale, true, request.headers.get('Accept'))
    const headers = pickHeaders(response.headers, ['Cache-Control', 'Vary', 'Retry-After'])
    headers.set('X-Content-Type-Options', 'nosniff')
    if (response.status === 204) return new Response(null, { status: 204, headers })
    const cache = headers.get('Cache-Control') ?? ''
    headers.set('Cache-Control', translations.degraded() ? 'no-store'
      : /(?:^|,)\s*no-store\b/i.test(cache) ? cache : ['no-cache', 'must-revalidate', cache].filter(Boolean).join(', '))
    headers.set('Content-Type', 'application/json; charset=utf-8')
    headers.set('Content-Language', representationLanguage(body, locale))
    const json = JSON.stringify(body)
    const etag = '"' + await digest(JSON.stringify([locale, body._i18n?.release, source.pathname + rawQuery(source), json])) + '"'
    headers.set('ETag', 'W/' + etag)
    const provided = request.headers.get('If-None-Match')
    const matches = provided?.trim() === '*' ||
      [...(provided ?? '').matchAll(/(?:^|,)\s*(?:W\/)?("[^"]*")\s*(?=,|$)/g)].some(match => match[1] === etag)
    return new Response(matches || request.method === 'HEAD' ? null : json, { status: matches ? 304 : 200, headers })
  } catch (error) {
    if (!(error instanceof KnowledgeError)) return gatewayFailure(503)
    const { upstream } = error
    if (!upstream) return gatewayFailure(error.status)
    const headers = pickHeaders(upstream.headers, ['Retry-After', 'Vary'])
    headers.set('Cache-Control', 'no-store')
    headers.set('X-Content-Type-Options', 'nosniff')
    const type = mediaType(upstream.headers)
    const jsonError = upstream.status === error.status && (type === 'application/json' || type.endsWith('+json'))
    if (jsonError) headers.set('Content-Type', upstream.headers.get('Content-Type')!)
    if (request.method === 'HEAD' || !jsonError) {
      discardBody(upstream)
      return new Response(null, { status: error.status, headers })
    }
    return new Response(upstream.body, { status: error.status, headers })
  }
}

function appendReaderCookies(headers: Headers, upstream: Headers) {
  const fields = 'getAll' in upstream && typeof upstream.getAll === 'function'
    ? upstream.getAll('Set-Cookie') as string[] : upstream.getSetCookie()
  for (const field of fields) {
    const [cookie, ...attributes] = field.split(';').map(part => part.trim())
    if (!cookiePattern.test(cookie)) continue
    const lifetime = attributes.filter(attribute =>
      /^Max-Age=-?\d+$/i.test(attribute) ||
      (/^Expires=/i.test(attribute) && Number.isFinite(Date.parse(attribute.slice(8)))),
    )
    headers.append('Set-Cookie', [cookie, 'Path=/reader-auth', 'Secure', 'HttpOnly', 'SameSite=Lax', ...lifetime].join('; '))
  }
}

function callbackLocation(location: string | null, origin: string) {
  if (!location || /[\\\s]/.test(location)) return
  const local = location.startsWith('/') && !location.startsWith('//')
  const absolute = /^https:\/\/[^/?#]+([^?#]*)/.exec(location)
  if (!local && !absolute) return
  const rawPath = local ? location.split(/[?#]/, 1)[0] : absolute?.[1] || '/'
  if (/%|\/\/|(?:^|\/)\.{1,2}(?:\/|$)|[\x00-\x1f\x7f]/.test(rawPath)) return
  const target = URL.parse(location, origin)
  if (!target || target.origin !== origin || target.username || target.password || target.pathname.startsWith('//')) return
  return target.pathname + rawQuery(target) + target.hash
}

export async function publicReaderAuth(request: Request, url: URL, settings: FullSiteSettings) {
  const headers = new Headers({
    'Cache-Control': 'private, no-store',
    'X-Robots-Tag': 'noindex',
    'Content-Type': 'application/json',
    'X-Content-Type-Options': 'nosniff',
  })
  const reply = (status: number, body?: BodyInit) => new Response(body, { status, headers })
  const post = request.method === 'POST'
  if (!post && request.method !== 'GET') {
    headers.set('Allow', 'GET, POST')
    return reply(405)
  }
  const action = readerAuthAction(url.pathname)
  if (!readerAuthActionAllowed(action, post)) return reply(404)
  if (post && (request.headers.get('Origin') !== settings.siteOrigin ||
      request.headers.get('Content-Type')?.split(';')[0] !== 'application/json')) return reply(403)
  if (!settings.wechatEnabled) {
    if (action === 'methods') return reply(200, '{"wechat":false}')
    if (action === 'wechat/start' || action === 'wechat/link') return reply(404)
  }

  let body: string | undefined
  try {
    if (post) body = await readBody(request, action === 'merge' ? 512 * 1024 : 8192)
  } catch {
    return reply(413)
  }

  const callback = action === 'callback/wechat'
  if (callback) headers.set('Referrer-Policy', 'no-referrer')
  const events = explorationTurnEventsPath(action)
  const outgoing = pickHeaders(request.headers, ['Accept', 'X-Reader-ID'])
  if (post) {
    outgoing.set('Content-Type', request.headers.get('Content-Type')!)
    outgoing.set('Origin', settings.businessOrigin)
  }
  if (action === 'analytics') {
    const agent = request.headers.get('User-Agent')
    if (agent !== null) outgoing.set('User-Agent', agent)
  }
  const cookies = request.headers.get('Cookie')?.split(';').map(part => part.trim())
    .filter(cookie => cookiePattern.test(cookie) && !cookie.endsWith('='))
  if (cookies?.length) outgoing.set('Cookie', cookies.join('; '))
  if (events) {
    outgoing.set('Accept', 'text/event-stream')
    outgoing.set('Accept-Encoding', 'identity')
    const cursor = request.headers.get('Last-Event-ID')
    if (cursor !== null) outgoing.set('Last-Event-ID', cursor)
  }

  const deadline = new AbortController()
  const timer = setTimeout(() => deadline.abort(), events ? eventsHeaderTimeout : 20000)
  let upstream: Response
  try {
    upstream = await fetch(upstreamUrl(settings.businessOrigin, url), {
      method: request.method, headers: outgoing, body, redirect: 'manual', cache: 'no-store',
      signal: AbortSignal.any([request.signal, deadline.signal]),
    })
  } catch {
    return reply(503)
  } finally {
    clearTimeout(timer)
  }

  const retryAfter = upstream.headers.get('Retry-After')
  if (retryAfter !== null) headers.set('Retry-After', retryAfter)
  if (upstream.status >= 300 && upstream.status < 400) {
    discardBody(upstream)
    const location = callback && upstream.status === 303 && callbackLocation(upstream.headers.get('Location'), settings.businessOrigin)
    if (!location) return reply(502)
    const target = settings.localeRouting ? localizedCallback(location, request.headers.get('Cookie')) : location
    if (!target) return reply(502)
    headers.set('Location', target)
    appendReaderCookies(headers, upstream.headers)
    return reply(303)
  }
  if (events && upstream.status === 200) {
    if (!upstream.body || mediaType(upstream.headers) !== 'text/event-stream') {
      discardBody(upstream)
      return reply(502)
    }
    headers.set('Content-Type', 'text/event-stream; charset=utf-8')
    headers.set('Cache-Control', 'private, no-store, no-transform')
    headers.set('X-Accel-Buffering', 'no')
  }
  appendReaderCookies(headers, upstream.headers)
  return relay(upstream, headers)
}
