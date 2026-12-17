import { explorationRequestAllowed, explorationSessionId, explorationTurnEventsPath, explorationUpstream, isExplorationSequence, roleplayRequest } from '@anime/shared/exploration'
import { copyCounter } from '../analytics/umami.server'
import { serverKnowledgeApiUrl } from '@anime/shared/knowledge'
import { imageUrl } from '../../lib/images'
import { BodyTooLargeError, readBody, readBodyBytes } from '../../lib/request-body.server'
import { returnPath } from './return-path'
import {
  globalActionOnly, globalReaderActionAllowed, globalReturnPath, globalVersion, globalVersionHeader,
  googleCallbackPath, readerAuthAction, readerAuthPrefix, readerLocale, trustedGlobalRelay, validGoogleAuthorization,
} from './auth-path.server'

const hexToken = /^[a-f0-9]{64}$/
const guestGlobalActions = new Set(['google/start', 'google/callback', 'google/confirm-email', 'wallet/challenge', 'wallet/verify'])
const googleFlow = 'folio_google_flow'
const googleContinuation = 'folio_google_continuation'
const walletFlow = 'folio_wallet_flow'
const walletLinkFlow = 'folio_wallet_link_flow'

function globalCredential(request: Request, name: string) {
  const values = (request.headers.get('cookie') ?? '').split(';')
    .map(value => value.trim()).filter(value => value.startsWith(name + '='))
  if (!values.length) return undefined
  const value = values[0].slice(name.length + 1)
  return values.length === 1 && hexToken.test(value) ? value : null
}

const paypalWebhook = 'paypal/webhook'
const paypalWebhookLimit = 262_144
const paypalSignatureHeaders = [
  'PAYPAL-AUTH-ALGO', 'PAYPAL-CERT-URL', 'PAYPAL-TRANSMISSION-ID',
  'PAYPAL-TRANSMISSION-SIG', 'PAYPAL-TRANSMISSION-TIME',
]

async function relayPayPalWebhook(request: Request, reply: (status: number, body?: BodyInit | null) => Response) {
  const type = request.headers.get('content-type') ?? ''
  const encoding = request.headers.get('content-encoding')?.toLowerCase()
  if (!/^application\/json(?:\s*;\s*charset\s*=\s*(?:[\w-]+|"[\w-]+"))?$/i.test(type) ||
    (encoding !== undefined && encoding !== 'identity')) return reply(415)
  const length = request.headers.get('content-length')
  if (length !== null) {
    if (!/^\d+$/.test(length)) return reply(400)
    if (Number(length) > paypalWebhookLimit) {
      void request.body?.cancel().catch(() => {})
      return reply(413)
    }
  }
  const headers = new Headers({ 'Content-Type': type, 'X-Reader-Site-Context': 'global-v1' })
  for (const name of paypalSignatureHeaders) {
    const value = request.headers.get(name)
    if (!value || Buffer.byteLength(value) > 4096 || /[,\x00-\x1f\x7f-\x9f]/.test(value)) return reply(400)
    headers.set(name, value)
  }

  let body
  try {
    body = await readBodyBytes(request, paypalWebhookLimit)
    const parsed: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(body))
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return reply(400)
  } catch (error) {
    return reply(error instanceof BodyTooLargeError ? 413 : 400)
  }

  try {
    const upstream = await fetch(new URL('/api/v1/reader/paypal/webhook', serverKnowledgeApiUrl()), {
      method: 'POST', headers, body, cache: 'no-store', redirect: 'manual',
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(20_000)]),
    })
    if (upstream.status >= 300 && upstream.status < 400) {
      void upstream.body?.cancel().catch(() => {})
      return reply(502)
    }
    return reply(upstream.status, upstream.body)
  } catch {
    return reply(503)
  }
}

export async function authRequest(request: Request, path: string, rawTarget?: string, clientIP?: string) {
  const headers = new Headers({
    'Cache-Control': 'private, no-store',
    'X-Robots-Tag': 'noindex',
    'Content-Type': 'application/json',
    'X-Content-Type-Options': 'nosniff',
  })
  const reply = (status: number, body: BodyInit | null = null) =>
    new Response(body, { status, headers })
  const url = new URL(request.url)
  const rawPathname = rawTarget?.split('?', 1)[0] ?? url.pathname
  const trusted = trustedGlobalRelay(request.headers)
  if (path === paypalWebhook) {
    if (rawPathname !== readerAuthPrefix + paypalWebhook || !trusted) return reply(404)
    if (request.method !== 'POST') {
      headers.set('Allow', 'POST')
      return reply(405)
    }
    if (rawTarget?.includes('?') || request.url.includes('?')) return reply(400)
    return relayPayPalWebhook(request, reply)
  }
  const post = request.method === 'POST'
  const roleplay = roleplayRequest(path, post)
  if (!post && request.method !== 'GET') return reply(405)
  if ((trusted || globalActionOnly(path)) && readerAuthAction(rawPathname) !== path) return reply(404)
  if (globalActionOnly(path) && !trusted) return reply(404)
  const oldArt = !post && /^companion-legacy-art\/([a-zA-Z0-9_./~-]+)$/.exec(path)
  if (oldArt) {
    const destination = !oldArt[1].includes('..') && imageUrl('/art/' + oldArt[1])
    if (!destination) return reply(404)
    headers.set('Location', destination)
    return reply(302)
  }
  const events = !post && explorationTurnEventsPath(path)
  const companionArt = !post && /^companion-art\/[a-f0-9]{64}\/(phone|desktop|thumbnail)$/.test(path)
  const callback = !post && path === 'callback/wechat'
  const start = post && ['wechat/start', 'wechat/link'].includes(path)
  if (
    trusted ? !globalReaderActionAllowed(path, post) && !companionArt :
    !explorationRequestAllowed(path, post) && !roleplay &&
    (post
      ? ![
          'guest/session',
          'analytics',
          'companion-exposure',
          'code',
          'verify',
          'logout',
          'merge',
          'bookmark',
          'progress',
          'email/link',
          'membership/checkout',
          'weekly-follows',
          'wechat/start',
          'wechat/link',
        ].includes(path)
      : !callback && !companionArt && !['state', 'methods', 'membership', 'weekly-watches', 'weekly-follows'].includes(path))
  )
    return reply(404)
  if (
    post &&
    (request.headers.get('origin') !== url.origin ||
      request.headers.get('content-type')?.split(';')[0] !== 'application/json')
  )
    return reply(403)
  const token = trusted ? globalCredential(request, 'folio_reader') : request.headers
    .get('cookie')
    ?.match(/(?:^|;\s*)folio_reader=([a-f0-9]{64})(?:;|$)/)?.[1]
  const provision = path === 'guest/session'
  const guestChat = (roleplay === 'reader' || roleplay === 'turn') ||
    (explorationRequestAllowed(path, post) && !/^exploration\/[^/]+\/branches/.test(path))
  const guest = !trusted && (guestChat || provision || callback || path === 'verify' || path === 'logout')
    ? globalCredential(request, 'folio_guest') : undefined
  const packVisit = guest && guestChat && post && request.headers.get('x-pack-visit')
  const googleStart = trusted && path === 'google/start'
  const googleCallback = trusted && path === 'google/callback'
  const confirmEmail = trusted && path === 'google/confirm-email'
  const walletChallenge = trusted && (path === 'wallet/challenge' || path === 'wallet/link/challenge')
  const walletVerify = trusted && (path === 'wallet/verify' || path === 'wallet/link/verify')
  const walletProof = path.startsWith('wallet/link/') ? walletLinkFlow : walletFlow
  if (
    !token && !guest && !provision && roleplay !== 'status' &&
    !callback && !companionArt && !(trusted && guestGlobalActions.has(path)) &&
    !['analytics', 'methods', 'wechat/start', 'code', 'verify'].includes(path)
  )
    return path === 'state' ? reply(200, 'null') : reply(401)
  const cursor = events ? request.headers.get('last-event-id') : null
  const after = events ? url.searchParams.get('after') : null
  if (events && (cursor !== null ? !isExplorationSequence(cursor) : after !== null && !isExplorationSequence(after)))
    return reply(400, JSON.stringify({ error: '这个回答的进度无效。' }))
  const secure =
    url.protocol === 'https:' ||
    !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
  const cookie = (value: string, ttl: number) =>
    `folio_reader=${value}; Path=/reader-auth; Max-Age=${ttl}; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`
  const guestCookie = (value: string) =>
    `folio_guest=${value}; Path=/reader-auth; Max-Age=${value ? 604800 : 0}; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`
  if (path === 'logout' && !token) {
    headers.append('Set-Cookie', guestCookie(''))
    return reply(204)
  }
  const flowCookie = (v: string, ttl: number) =>
    `folio_flow=${v}; Path=/reader-auth; Max-Age=${ttl}; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`
  const wechatReturnCookie = (value: string, ttl: number) =>
    `folio_wechat_return=${value}; Path=/reader-auth/callback/wechat; Max-Age=${ttl}; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`
  const wechatReturnPath = () => {
    const value = request.headers.get('cookie')?.match(/(?:^|;\s*)folio_wechat_return=([^;]*)(?:;|$)/)?.[1]
    try { return returnPath(decodeURIComponent(value ?? '')) } catch { return '/me' }
  }
  const wechatBack = (target: unknown, error?: string) => {
    const query = new URLSearchParams({ returnTo: returnPath(target) })
    if (error) query.set('wechat', error)
    headers.set('Location', '/login?' + query)
    headers.set('Referrer-Policy', 'no-referrer')
    headers.append('Set-Cookie', flowCookie('', 0))
    headers.append('Set-Cookie', wechatReturnCookie('', 0))
    return reply(303)
  }
  const globalCookie = (name: string, value: string, maxAge: number) =>
    `${name}=${value}; Path=${name === googleFlow ? googleCallbackPath : '/reader-auth'}; Max-Age=${maxAge}; HttpOnly; SameSite=Lax; Secure`
  const googleBack = (locale: string, target: unknown, error?: string) => {
    const query = new URLSearchParams({ returnTo: globalReturnPath(target, locale) })
    if (error) query.set('google', error)
    headers.set('Location', `/${locale}/login?${query}`)
    headers.set('Referrer-Policy', 'no-referrer')
    headers.append('Set-Cookie', globalCookie(googleFlow, '', 0))
    return reply(303)
  }
  const locale = readerLocale(url.searchParams.get('locale'))
  const target = globalReturnPath(url.searchParams.get('returnTo'), locale)
  if (trusted && token === null)
    return googleCallback || googleStart ? googleBack(locale, target, 'conflict') : reply(400)
  let body: string | undefined
  try {
    if (googleStart) {
      if (url.searchParams.getAll('locale').length > 1 || url.searchParams.getAll('returnTo').length > 1)
        return googleBack(locale, target, 'failed')
      body = JSON.stringify({ locale, returnTo: target })
    }
    if (googleCallback) {
      const proof = globalCredential(request, googleFlow)
      const states = url.searchParams.getAll('state')
      const codes = url.searchParams.getAll('code')
      const errors = url.searchParams.getAll('error')
      if (!proof || states.length !== 1 || !hexToken.test(states[0]) ||
        codes.length + errors.length !== 1 || (codes.length && !codes[0]) || (errors.length && !errors[0]))
        return googleBack(locale, target, 'expired')
      body = JSON.stringify({ proof, state: states[0], code: codes[0] ?? '', denied: errors.length === 1 })
    }
    if (callback) {
      const proof = request.headers
        .get('cookie')
        ?.match(/(?:^|;\s*)folio_flow=([a-f0-9]{64})(?:;|$)/)?.[1]
      if (!proof) return wechatBack(wechatReturnPath(), 'expired')
      body = JSON.stringify({
        proof,
        state: url.searchParams.get('state'),
        code: url.searchParams.get('code') || '',
      })
    }
    if (post)
      body = await readBody(request, path === 'merge' ? 512 * 1024 : 8192)
    if (confirmEmail || walletVerify) {
      const proof = globalCredential(request, confirmEmail ? googleContinuation : walletProof)
      if (!proof) return reply(400, JSON.stringify({ error: 'expired' }))
      let input: { code?: unknown; nonce?: unknown; signature?: unknown }
      try {
        input = JSON.parse(body ?? '')
        if (!input || typeof input !== 'object' || Array.isArray(input)) return reply(400)
      } catch {
        return reply(400)
      }
      body = JSON.stringify(confirmEmail ? { proof, code: input.code } :
        { proof, nonce: input.nonce, signature: input.signature })
    }
  } catch {
    return reply(413)
  }
  const headerController = events ? new AbortController() : undefined
  const headerTimer = headerController && setTimeout(() => headerController.abort(), 15000)
  try {
    const upstreamURL = explorationUpstream(callback ? 'wechat/finish' : googleCallback ? 'google/finish' : path, request.url, serverKnowledgeApiUrl())
    if (path === 'weekly-watches') upstreamURL.search = url.search
    const upstream = await fetch(
      upstreamURL,
      {
        method: callback || googleStart || googleCallback ? 'POST' : request.method,
        body,
        headers: {
          'Content-Type': 'application/json',
          Authorization: token ? 'Bearer ' + token : '',
          ...(packVisit && /^[a-f0-9-]{36}\/[a-f0-9-]{36}$/.test(packVisit) ? { 'X-Pack-Visit': packVisit } : {}),
          ...(guest && path !== 'logout' ? { 'X-Guest-Token': guest } : {}),
          ...(clientIP && (provision || (guest && guestChat && post)) ? { 'X-Guest-IP': clientIP } : {}),
          ...(trusted ? { 'X-Reader-Site-Context': 'global-v1' } : {}),
          ...(events ? { Accept: 'text/event-stream' } : {}),
          ...(cursor !== null ? { 'Last-Event-ID': cursor } : {}),
          ...(['analytics', 'companion-exposure'].includes(path) ? { 'User-Agent': request.headers.get('user-agent') || '' } : {}),
          ...(path === 'companion-exposure' ? { 'Sec-Purpose': request.headers.get('sec-purpose') ?? '',
            Purpose: request.headers.get('purpose') ?? '' } : {}),
          'X-Reader-ID': request.headers.get('x-reader-id') ?? '',
        },
        redirect: 'error',
        cache: 'no-store',
        signal: headerController ? AbortSignal.any([request.signal, headerController.signal])
          : roleplay === 'turn' ? AbortSignal.any([request.signal, AbortSignal.timeout(40000)])
          : AbortSignal.timeout(20000),
      },
    )
    clearTimeout(headerTimer)
    if (provision && upstream.ok) {
      const { id, token: issued } = await upstream.json()
      if (typeof id !== 'string' || !explorationSessionId(id)) return reply(502)
      if (issued !== undefined) {
        if (typeof issued !== 'string' || !hexToken.test(issued)) return reply(502)
        headers.append('Set-Cookie', guestCookie(issued))
      } else if (!guest) return reply(502)
      return reply(200, JSON.stringify({ id }))
    }
    if (trusted && ['methods', 'membership', 'state'].includes(path)) {
      if (upstream.ok && upstream.headers.get(globalVersionHeader) !== globalVersion) {
        await upstream.body?.cancel()
        return reply(502)
      }
      if (path !== 'state' && upstream.headers.get(globalVersionHeader) === globalVersion)
        headers.set(globalVersionHeader, globalVersion)
    }
    if (googleStart) {
      if (!upstream.ok) {
        await upstream.body?.cancel()
        return googleBack(locale, target, upstream.status === 409 ? 'conflict' : upstream.status === 429 ? 'try_again' : 'failed')
      }
      const { url: authorization, proof } = await upstream.json()
      if (typeof proof !== 'string' || !hexToken.test(proof) || !validGoogleAuthorization(authorization))
        return googleBack(locale, target, 'failed')
      headers.set('Referrer-Policy', 'no-referrer')
      headers.set('Location', authorization)
      headers.append('Set-Cookie', globalCookie(googleFlow, proof, 600))
      return reply(302)
    }
    if (googleCallback) {
      const result = await upstream.json()
      const nextLocale = readerLocale(result.locale)
      if (!upstream.ok) {
        const errors = ['expired', 'cancelled', 'failed', 'conflict', 'try_again']
        const error = upstream.status === 409 ? 'conflict' : errors.includes(result.error) ? result.error : 'failed'
        return googleBack(nextLocale, result.returnTo, error)
      }
      if (typeof result.token === 'string' && hexToken.test(result.token)) {
        headers.append('Set-Cookie', globalCookie('folio_reader', result.token, 2592000))
        headers.append('Set-Cookie', globalCookie(googleContinuation, '', 0))
        return googleBack(nextLocale, result.returnTo)
      }
      if (typeof result.continuation === 'string' && hexToken.test(result.continuation)) {
        headers.append('Set-Cookie', globalCookie(googleContinuation, result.continuation, 300))
        return googleBack(nextLocale, result.returnTo, 'confirm-email')
      }
      return googleBack(nextLocale, result.returnTo, 'failed')
    }
    if (walletChallenge && upstream.ok) {
      const { nonce, message, proof } = await upstream.json()
      if (typeof nonce !== 'string' || !hexToken.test(nonce) || typeof message !== 'string' ||
        typeof proof !== 'string' || !hexToken.test(proof)) return reply(502)
      headers.append('Set-Cookie', globalCookie(walletProof, proof, 300))
      return reply(upstream.status, JSON.stringify({ nonce, message }))
    }
    if ((confirmEmail || walletVerify) && upstream.ok) {
      if (confirmEmail || path === 'wallet/verify') {
        const { token: nextToken } = await upstream.json()
        if (typeof nextToken !== 'string' || !hexToken.test(nextToken)) return reply(502)
        headers.append('Set-Cookie', globalCookie('folio_reader', nextToken, 2592000))
      }
      headers.append('Set-Cookie', globalCookie(confirmEmail ? googleContinuation : walletProof, '', 0))
      return reply(204)
    }
    if (events && (upstream.status === 429 || upstream.status === 503)) {
      const retryAfter = upstream.headers.get('Retry-After')
      if (retryAfter !== null) headers.set('Retry-After', retryAfter)
    }
    if (events && upstream.status === 200) {
      if (!upstream.body || upstream.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'text/event-stream') {
        await upstream.body?.cancel()
        return reply(502)
      }
      headers.set('Content-Type', 'text/event-stream; charset=utf-8')
      headers.set('Cache-Control', 'private, no-store, no-transform')
      headers.set('X-Accel-Buffering', 'no')
      return reply(200, upstream.body)
    }
    if (companionArt && upstream.status === 200) {
      if (upstream.headers.get('content-type') !== 'image/webp') {
        await upstream.body?.cancel()
        return reply(502)
      }
      headers.set('Content-Type', 'image/webp')
      headers.set('Cache-Control', 'no-store, no-transform')
      return reply(200, upstream.body)
    }
    if (path === 'analytics' && upstream.status === 201) {
      copyCounter(await upstream.text())
      return reply(204)
    }
    if (start && upstream.ok) {
      const { url, proof } = await upstream.json()
      if (
        !/^[a-f0-9]{64}$/.test(proof) ||
        new URL(url).origin !== 'https://open.weixin.qq.com'
      )
        return reply(502)
      headers.set('Set-Cookie', flowCookie(proof, 600))
      const target = encodeURIComponent(returnPath(JSON.parse(body ?? '{}')?.returnTo))
      if (target.length < 3800) headers.append('Set-Cookie', wechatReturnCookie(target, 600))
      return reply(200, JSON.stringify({ url }))
    }
    if (callback) {
      if (!upstream.ok) {
        await upstream.body?.cancel()
        const error = upstream.status === 409 ? 'conflict' : url.searchParams.has('code') ? 'failed' : 'cancelled'
        return wechatBack(wechatReturnPath(), error)
      }
      const { token, returnTo } = await upstream.json()
      if (token) {
        if (!/^[a-f0-9]{64}$/.test(token)) return wechatBack(wechatReturnPath(), 'failed')
        headers.set('Set-Cookie', cookie(token, 2592000))
        headers.append('Set-Cookie', guestCookie(''))
      }
      return wechatBack(returnTo)
    }
    if (path === 'verify' && upstream.ok) {
      const { token } = await upstream.json()
      if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token))
        return reply(502)
      headers.set('Set-Cookie', cookie(token, 2592000))
      if (!trusted) headers.append('Set-Cookie', guestCookie(''))
      return reply(204)
    }
    if (path === 'logout' && upstream.ok) {
      headers.set('Set-Cookie', cookie('', 0))
      if (!trusted) headers.append('Set-Cookie', guestCookie(''))
    }
    if (upstream.status === 401 && path === 'state') return reply(200, 'null')
    return reply(upstream.status, upstream.body)
  } catch {
    clearTimeout(headerTimer)
    return googleStart || googleCallback ? googleBack(locale, target, 'failed') :
      callback ? wechatBack(wechatReturnPath(), 'failed') : reply(503)
  }
}
