import { localizedCallback } from './return-path'
import { messagesFor } from '../i18n/catalog'
import { explorationTurnEventsPath, explorationUpstream, isExplorationSequence } from '@anime/shared/exploration'
import { copyCounter } from '../analytics/umami.server'
import { serverKnowledgeApiUrl } from '@anime/shared/knowledge'
import { forwardPayPalWebhook, paypalWebhookAction } from './paypal-webhook.server'
import { readBody } from '../../lib/request-body.server'
import {
  globalActionOnly, globalReaderActionAllowed, globalReturnPath, globalVersion, globalVersionHeader,
  googleCallbackPath, readerAuthAction, readerAuthActionAllowed, readerAuthPrefix, readerLocale, validGoogleAuthorization,
} from './auth-path.server'
import { trustedGlobalRelay } from './relay-secret.server'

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

export async function authRequest(request: Request, path: string, localeRouting = false, rawTarget?: string) {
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
  const paypalReaderAPI = (process.env.FOLIO_READER_API_UPSTREAM_GLOBAL ?? process.env.FOLIO_GLOBAL_READER) === 'true' ? 'global-reader' : 'reader'
  if (path === paypalWebhookAction) {
    if (rawPathname !== readerAuthPrefix + paypalWebhookAction || !trusted) return reply(404)
    return forwardPayPalWebhook(request, {
      target: new URL('/api/v1/' + paypalReaderAPI + '/' + paypalWebhookAction, serverKnowledgeApiUrl()),
      headers: { 'X-Reader-Site-Context': 'global-v1' },
      hasQuery: rawTarget?.includes('?') ?? false,
      timeout: 20_000,
    })
  }
  const post = request.method === 'POST'
  if (!post && request.method !== 'GET') return reply(405)
  if ((trusted || globalActionOnly(path)) && readerAuthAction(rawPathname) !== path) return reply(404)
  if (globalActionOnly(path) && !trusted) return reply(404)
  const events = !post && explorationTurnEventsPath(path)
  const callback = !post && path === 'callback/wechat'
  const start = post && ['wechat/start', 'wechat/link'].includes(path)
  if (!(trusted ? globalReaderActionAllowed(path, post) : readerAuthActionAllowed(path, post))) return reply(404)
  if (
    post &&
    (request.headers.get('origin') !== url.origin ||
      request.headers.get('content-type')?.split(';')[0] !== 'application/json')
  )
    return reply(403)
  const token = trusted ? globalCredential(request, 'folio_reader') : request.headers
    .get('cookie')
    ?.match(/(?:^|;\s*)folio_reader=([a-f0-9]{64})(?:;|$)/)?.[1]
  const googleStart = trusted && path === 'google/start'
  const googleCallback = trusted && path === 'google/callback'
  const confirmEmail = trusted && path === 'google/confirm-email'
  const walletChallenge = trusted && (path === 'wallet/challenge' || path === 'wallet/link/challenge')
  const walletVerify = trusted && (path === 'wallet/verify' || path === 'wallet/link/verify')
  const walletProof = path.startsWith('wallet/link/') ? walletLinkFlow : walletFlow
  if (token === null) return reply(400)
  if (
    !token &&
    !callback && !(trusted && guestGlobalActions.has(path)) &&
    !['analytics', 'methods', 'wechat/start', 'code', 'verify'].includes(path)
  )
    return path === 'state' ? reply(200, 'null') : reply(401)
  const cursor = events ? request.headers.get('last-event-id') : null
  const after = events ? url.searchParams.get('after') : null
  if (events && (cursor !== null ? !isExplorationSequence(cursor) : after !== null && !isExplorationSequence(after)))
    return reply(400, JSON.stringify({ error: messagesFor('zh').t('auth.invalidProgress') }))
  const secure =
    url.protocol === 'https:' ||
    !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
  const cookie = (value: string, ttl: number) =>
    `folio_reader=${value}; Path=/reader-auth; Max-Age=${ttl}; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`
  const flowCookie = (v: string, ttl: number) =>
    `folio_flow=${v}; Path=/reader-auth; Max-Age=${ttl}; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`
  const back = (path: string) => {
    headers.set('Location', localeRouting ? localizedCallback(path, request.headers.get('Cookie')) ?? '/en/login' : path)
    headers.set('Referrer-Policy', 'no-referrer')
    headers.append('Set-Cookie', flowCookie('', 0))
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
      if (!proof) return back('/login?wechat=expired')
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
    const upstream = await fetch(
      path.startsWith('paypal/')
        ? new URL('/api/v1/' + paypalReaderAPI + '/' + path, serverKnowledgeApiUrl())
        : explorationUpstream(callback ? 'wechat/finish' : googleCallback ? 'google/finish' : path, request.url, serverKnowledgeApiUrl()),
      {
        method: callback || googleStart || googleCallback ? 'POST' : request.method,
        body,
        headers: {
          'Content-Type': 'application/json',
          Authorization: token ? 'Bearer ' + token : '',
          ...(trusted ? { 'X-Reader-Site-Context': 'global-v1' } : {}),
          ...(events ? { Accept: 'text/event-stream' } : {}),
          ...(cursor !== null ? { 'Last-Event-ID': cursor } : {}),
          ...(path === 'analytics' ? { 'User-Agent': request.headers.get('user-agent') || '' } : {}),
          'X-Reader-ID': request.headers.get('x-reader-id') ?? '',
        },
        redirect: 'error',
        cache: 'no-store',
        signal: headerController ? AbortSignal.any([request.signal, headerController.signal]) : AbortSignal.timeout(20000),
      },
    )
    clearTimeout(headerTimer)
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
      if (typeof proof !== 'string' || !hexToken.test(proof) || !validGoogleAuthorization(authorization, process.env.GLOBAL_SITE_URL || process.env.SITE_URL || '', process.env.GOOGLE_CLIENT_ID || '', undefined, process.env.GOOGLE_REDIRECT_URI))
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
    if ((trusted || events) && (upstream.status === 429 || upstream.status === 503)) {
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
      return reply(200, JSON.stringify({ url }))
    }
    if (callback) {
      if (!upstream.ok)
        return back(
          '/login?wechat=' +
            (upstream.status === 409
              ? 'conflict'
              : url.searchParams.has('code')
                ? 'failed'
                : 'cancelled'),
        )
      const { token, returnTo } = await upstream.json()
      if (token) {
        if (!/^[a-f0-9]{64}$/.test(token)) return back('/login?wechat=failed')
        headers.set('Set-Cookie', cookie(token, 2592000))
      }
      return back('/login?returnTo=' + encodeURIComponent(returnTo))
    }
    if (path === 'verify' && upstream.ok) {
      const { token } = await upstream.json()
      if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token))
        return reply(502)
      headers.set('Set-Cookie', cookie(token, 2592000))
      return reply(204)
    }
    if (path === 'logout' && upstream.ok)
      headers.set('Set-Cookie', cookie('', 0))
    if (upstream.status === 401 && path === 'state') return reply(200, 'null')
    return reply(upstream.status, upstream.body)
  } catch {
    clearTimeout(headerTimer)
    return googleStart || googleCallback ? googleBack(locale, target, 'failed') :
      callback ? back('/login?wechat=failed') : reply(503)
  }
}
