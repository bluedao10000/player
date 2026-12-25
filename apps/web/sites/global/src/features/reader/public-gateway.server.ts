import { weeklyUpdatesPath } from '../worlds/weekly-updates'
import { KnowledgeError } from '@anime/global-shared/knowledge'
import { digest } from '../translations/core'
import { overlaySelectors, representationLanguage, type TranslationService } from '../translations/service.server'
import { explorationTurnEventsPath, roleplayRequest } from '@anime/global-shared/exploration'
import { readBody } from '../../lib/request-body.server'
import { discardBody, mediaType, pickHeaders, rawQuery, upstreamUrl, validators } from '../../lib/worker-http'
import type { FullSiteSettings } from '../global/site.server'
import {
  globalReaderActionAllowed, globalRelayHeader, globalReturnPath, globalVersion, globalVersionHeader,
  googleCallbackPath, readerAuthAction, readerAuthPrefix, readerLocale, validGoogleAuthorization,
} from './auth-path.server'
import { forwardPayPalWebhook, paypalWebhookAction } from './paypal-webhook.server'
import { globalMembership, unavailableMembership } from './web3-contract'

const sessionCookie = 'folio_reader'
const credentialNames = new Set([sessionCookie, 'folio_flow', 'folio_google_flow', 'folio_google_continuation',
  'folio_wallet_flow', 'folio_wallet_link_flow'])
const proofFor: Record<string, string> = {
  'google/callback': 'folio_google_flow', 'google/confirm-email': 'folio_google_continuation',
  'wallet/verify': 'folio_wallet_flow', 'wallet/link/verify': 'folio_wallet_link_flow',
}
const cookieWrites: Record<string, string[]> = {
  verify: [sessionCookie], logout: [sessionCookie],
  'google/start': ['folio_google_flow'],
  'google/callback': ['folio_google_flow', 'folio_google_continuation', sessionCookie],
  'google/confirm-email': ['folio_google_continuation', sessionCookie],
  'wallet/challenge': ['folio_wallet_flow'], 'wallet/verify': ['folio_wallet_flow', sessionCookie],
  'wallet/link/challenge': ['folio_wallet_link_flow'], 'wallet/link/verify': ['folio_wallet_link_flow'],
}
const token = /^[a-f0-9]{64}$/
const blockedActions = new Set(['wechat/start', 'wechat/link', 'wechat/callback', 'callback/wechat', 'membership/checkout'])
const googleResults = new Set(['confirm-email', 'cancelled', 'expired', 'conflict', 'failed', 'try_again'])
const eventsHeaderTimeout = 4500
// Match the public knowledge routes in the ingress configuration.
const publicKnowledgePath = /^\/api\/v1\/knowledge\/(?:discovery|weekly-updates|works(?:\/[0-9a-fA-F-]{36})?|worlds(?:\/[a-z0-9-]+(?:\/(?:characters|chapters|scenes)\/[a-z0-9-]+)?)?)$/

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
  const selection = url.pathname === weeklyUpdatesPath ? undefined : overlaySelectors(url, Boolean(translations))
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

function readerCookies(raw: string | null, action: string) {
  const seen = new Set<string>()
  const cookies = []
  for (const field of (raw ?? '').split(';')) {
    const cookie = field.trim()
    const [name, ...parts] = cookie.split('=')
    if (!credentialNames.has(name)) continue
    if (seen.has(name)) return null
    seen.add(name)
    if (name !== sessionCookie && name !== proofFor[action]) continue
    if (parts.length !== 1 || !token.test(parts[0])) return null
    cookies.push(cookie)
  }
  return cookies.join('; ')
}

function appendReaderCookies(headers: Headers, upstream: Headers, action: string) {
  const fields = 'getAll' in upstream && typeof upstream.getAll === 'function'
    ? upstream.getAll('Set-Cookie') as string[] : upstream.getSetCookie()
  const allowed = cookieWrites[action] ?? []
  const cookies: string[] = []
  const seen = new Set<string>()
  for (const field of fields) {
    const [cookie, ...attributes] = field.split(';').map(part => part.trim())
    const [name, ...parts] = cookie.split('=')
    if (!allowed.includes(name)) continue
    if (seen.has(name)) return false
    seen.add(name)
    const value = parts[0]
    const age = attributes.find(attribute => /^Max-Age=-?\d+$/i.test(attribute))
    if (parts.length !== 1 || (value === '' ? age?.toLowerCase() !== 'max-age=0' : !token.test(value))) continue
    const expires = attributes.find(attribute => /^Expires=/i.test(attribute) && Number.isFinite(Date.parse(attribute.slice(8))))
    const lifetime = [...(age ? ['Max-Age=' + age.slice(8)] : []), ...(expires ? ['Expires=' + expires.slice(8)] : [])]
    const cookiePath = name === 'folio_google_flow' ? googleCallbackPath : '/reader-auth'
    cookies.push([cookie, 'Path=' + cookiePath, 'Secure', 'HttpOnly', 'SameSite=Lax', ...lifetime].join('; '))
  }
  for (const cookie of cookies) headers.append('Set-Cookie', cookie)
  return true
}

function googleCallbackTarget(raw: string | null, origin: string, localeRouting: boolean) {
  if (!raw || !/^\/(?:en|zh|ja|ko)\/login\?/.test(raw) || /[\\\s]/.test(raw)) return
  const url = new URL(raw, origin)
  const locale = readerLocale(url.pathname.split('/')[1])
  if (url.origin !== origin || url.pathname !== `/${locale}/login` || url.hash) return
  const { searchParams: query } = url
  if ([...query.keys()].some(key => key !== 'returnTo' && key !== 'google') ||
    query.getAll('returnTo').length !== 1 || query.getAll('google').length > 1) return
  const target = query.get('returnTo')
  const result = query.get('google')
  if (target !== globalReturnPath(target, locale) || (result !== null && !googleResults.has(result))) return
  if (localeRouting) return url.pathname + rawQuery(url)
  query.set('returnTo', target.slice(locale.length + 1).replace(/^\/anime\//, '/work/'))
  return '/login?' + query
}

export const paypalWebhookPath = '/api/billing/paypal/webhook'

export function publicPayPalWebhook(request: Request, settings: FullSiteSettings) {
  return forwardPayPalWebhook(request, {
    target: new URL(readerAuthPrefix + paypalWebhookAction, settings.businessOrigin),
    headers: settings.relaySecret ? { [globalRelayHeader]: settings.relaySecret } : undefined,
    timeout: 22_000,
  })
}

export async function publicReaderAuth(request: Request, url: URL, settings: FullSiteSettings, testGoogleEndpoint?: URL) {
  const headers = new Headers({
    'Cache-Control': 'private, no-store',
    'X-Robots-Tag': 'noindex',
    'Content-Type': 'application/json',
    'X-Content-Type-Options': 'nosniff',
  })
  const reply = (status: number, body?: BodyInit) => new Response(body, { status, headers })
  const action = url.pathname === googleCallbackPath
    ? 'google/callback'
    : url.pathname === readerAuthPrefix + 'google/callback'
      ? ''
      : readerAuthAction(url.pathname)
  if (!action || action === paypalWebhookAction || blockedActions.has(action)) return reply(404)
  const post = request.method === 'POST'
  if (!post && request.method !== 'GET') {
    headers.set('Allow', 'GET, POST')
    return reply(405)
  }
  if (!globalReaderActionAllowed(action, post)) return reply(404)
  if (post && (request.headers.get('Origin') !== settings.siteOrigin ||
      request.headers.get('Content-Type')?.split(';')[0] !== 'application/json')) return reply(403)
  const googleStart = action === 'google/start'
  const googleCallback = action === 'google/callback'
  if (googleStart || googleCallback) headers.set('Referrer-Policy', 'no-referrer')
  if (googleStart) {
    if (url.searchParams.getAll('locale').length > 1 || url.searchParams.getAll('returnTo').length > 1) return reply(400)
    const locale = readerLocale(url.searchParams.get('locale'))
    const returnTo = globalReturnPath(url.searchParams.get('returnTo'), locale)
    url = new URL(url)
    url.search = new URLSearchParams({ locale, returnTo }).toString()
  }
  const capability = action === 'methods'
  const membership = action === 'membership'
  const unavailable = () => reply(200, JSON.stringify(capability
    ? { wechat: false, google: false, wallet: false } : unavailableMembership))
  const cookies = readerCookies(request.headers.get('Cookie'), action)
  if (cookies === null) return reply(400)
  if ((action === 'weekly-follows' || roleplayRequest(action, post) === 'account') &&
      !cookies.split('; ').some(value => value.startsWith(sessionCookie + '='))) return reply(401)

  let body: string | undefined
  try {
    if (post) body = await readBody(request, action === 'merge' ? 512 * 1024 : 8192)
  } catch {
    return reply(413)
  }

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
  if (cookies) outgoing.set('Cookie', cookies)
  if (settings.relaySecret) outgoing.set(globalRelayHeader, settings.relaySecret)
  if (events) {
    outgoing.set('Accept', 'text/event-stream')
    outgoing.set('Accept-Encoding', 'identity')
    const cursor = request.headers.get('Last-Event-ID')
    if (cursor !== null) outgoing.set('Last-Event-ID', cursor)
  }

  const deadline = new AbortController()
  const timer = setTimeout(() => deadline.abort(), events ? eventsHeaderTimeout : roleplayRequest(action, post) === 'turn' ? 42000 : 20000)
  let upstream: Response
  const upstreamTarget = googleCallback
    ? new URL(readerAuthPrefix + 'google/callback' + rawQuery(url), url.origin)
    : url
  try {
    upstream = await fetch(upstreamUrl(settings.businessOrigin, upstreamTarget), {
      method: request.method, headers: outgoing, body, redirect: 'manual', cache: 'no-store',
      signal: AbortSignal.any([request.signal, deadline.signal]),
    })
  } catch {
    return capability || membership ? unavailable() : reply(503)
  } finally {
    clearTimeout(timer)
  }

  const retryAfter = upstream.headers.get('Retry-After')
  if (retryAfter !== null) headers.set('Retry-After', retryAfter)
  if (capability || membership) {
    if (!upstream.ok || upstream.headers.get(globalVersionHeader) !== globalVersion ||
      mediaType(upstream.headers) !== 'application/json') {
      discardBody(upstream)
      return unavailable()
    }
    try {
      const parsed: unknown = JSON.parse(await readBody(upstream, 256 * 1024))
      if (capability) {
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return unavailable()
        const methods = parsed as Record<string, unknown>
        if (methods.wechat !== false || typeof methods.google !== 'boolean' || typeof methods.wallet !== 'boolean') return unavailable()
        return reply(200, JSON.stringify({ wechat: false, google: methods.google, wallet: methods.wallet }))
      }
      const summary = globalMembership(parsed)
      return summary ? reply(200, JSON.stringify(summary)) : unavailable()
    } catch {
      return unavailable()
    }
  }
  if (upstream.status >= 300 && upstream.status < 400) {
    discardBody(upstream)
    const raw = upstream.headers.get('Location')
    const endpoint = testGoogleEndpoint?.protocol === 'http:' &&
      ['127.0.0.1', 'localhost', '[::1]'].includes(testGoogleEndpoint.hostname)
      ? testGoogleEndpoint.origin + testGoogleEndpoint.pathname : undefined
    const target = googleStart && upstream.status === 302 && validGoogleAuthorization(raw, settings.siteOrigin, settings.googleClientId, endpoint, settings.googleRedirectUri)
      ? raw : googleCallback && upstream.status === 303 && googleCallbackTarget(raw, settings.siteOrigin, settings.localeRouting)
    if (!target || !appendReaderCookies(headers, upstream.headers, action)) return reply(502)
    headers.set('Location', target)
    return reply(upstream.status)
  }
  if (googleStart || googleCallback) {
    discardBody(upstream)
    return reply(502)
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
  if (upstream.ok && !appendReaderCookies(headers, upstream.headers, action)) {
    discardBody(upstream)
    return reply(502)
  }
  return relay(upstream, headers)
}
