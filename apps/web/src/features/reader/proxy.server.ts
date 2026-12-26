import { explorationRequestAllowed, explorationSessionId, explorationTurnEventsPath, explorationUpstream, isExplorationSequence, roleplayRequest } from '@anime/shared/exploration'
import { serverKnowledgeApiUrl } from '@anime/shared/knowledge'
import { imageUrl } from '../../lib/images'
import { readBody } from '../../lib/request-body.server'
import { returnPath } from './return-path'

const hexToken = /^[a-f0-9]{64}$/
function credential(request: Request, name: string) {
  const values = (request.headers.get('cookie') ?? '').split(';')
    .map(value => value.trim()).filter(value => value.startsWith(name + '='))
  if (!values.length) return undefined
  const value = values[0].slice(name.length + 1)
  return values.length === 1 && hexToken.test(value) ? value : null
}

export async function authRequest(request: Request, path: string, clientIP?: string) {
  const headers = new Headers({
    'Cache-Control': 'private, no-store',
    'X-Robots-Tag': 'noindex',
    'Content-Type': 'application/json',
    'X-Content-Type-Options': 'nosniff',
  })
  const reply = (status: number, body: BodyInit | null = null) =>
    new Response(body, { status, headers })
  const url = new URL(request.url)
  const post = request.method === 'POST'
  const roleplay = roleplayRequest(path, post)
  if (!post && request.method !== 'GET') return reply(405)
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
  const visit = post && path === 'pack/visit'
  const pack = request.headers.get('x-pack-visit') ?? ''
  const optOut = /(?:^|;\s*)folio_pack_off=1(?:;|$)/.test(request.headers.get('cookie') ?? '')
  const allowPack = !optOut && !/bot|spider|crawler|preview|headless/i.test(request.headers.get('user-agent') ?? '')
  const packVisit = /^[0-9a-f-]{36}\/[0-9a-f-]{36}$/.test(pack) && pack.split('/').every(explorationSessionId)
  if (visit && !packVisit) return reply(400)
  const start = post && ['wechat/start', 'wechat/link'].includes(path)
  if (
    !visit && !explorationRequestAllowed(path, post) && !roleplay &&
    (post
      ? ![
          'guest/session',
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
      : !callback && !companionArt && !['guest/allowance', 'state', 'methods', 'activity', 'membership', 'weekly-watches', 'weekly-follows'].includes(path))
  )
    return reply(404)
  if (
    post &&
    (request.headers.get('origin') !== url.origin ||
      request.headers.get('content-type')?.split(';')[0] !== 'application/json')
  )
    return reply(403)
  const token = credential(request, 'folio_reader')
  if (token === null) return reply(400)
  const provision = path === 'guest/session'
  const guestChat = roleplay === 'reader' || roleplay === 'turn' || roleplay === 'suggestions' || explorationRequestAllowed(path, post)
  const guest = (guestChat || path === 'guest/allowance' || path === 'activity' || provision || callback || path === 'verify' || path === 'logout')
    ? credential(request, 'folio_guest') : undefined
  if (
    !token && !guest && !visit && !provision && roleplay !== 'status' &&
    !callback && !companionArt &&
    !['methods', 'wechat/start', 'code', 'verify'].includes(path)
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
  let body: string | undefined
  try {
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
  } catch {
    return reply(413)
  }
  const headerController = events ? new AbortController() : undefined
  const headerTimer = headerController && setTimeout(() => headerController.abort(), 15000)
  try {
    const upstreamURL = explorationUpstream(callback ? 'wechat/finish' : path, request.url, serverKnowledgeApiUrl())
    if (!post && roleplay === 'reader' && url.searchParams.get('history') === '1')
      upstreamURL.searchParams.set('history', '1')
    if (path === 'activity' && url.searchParams.get('kind') === 'roleplay')
      upstreamURL.searchParams.set('kind', 'roleplay')
    if (path === 'weekly-watches') upstreamURL.search = url.search
    if (visit) {
      if (token || !allowPack) return reply(204)
      body = '{}'
    }
    const upstream = await fetch(
      upstreamURL,
      {
        method: callback ? 'POST' : request.method,
        body,
        headers: {
          'Content-Type': 'application/json',
          Authorization: token ? 'Bearer ' + token : '',
          ...(guest && path !== 'logout' ? { 'X-Guest-Token': guest } : {}),
          ...(clientIP && (provision || (guest && guestChat && post)) ? { 'X-Guest-IP': clientIP } : {}),
          ...(optOut && (path === 'verify' || callback) ? { 'X-Pack-Opt-Out': '1' } : {}),
          ...(!token && allowPack && packVisit && (visit || (guest && post && (roleplay === 'turn' || explorationRequestAllowed(path, true))))
            ? { 'X-Pack-Visit': pack } : {}),
          ...(events ? { Accept: 'text/event-stream' } : {}),
          ...(cursor !== null ? { 'Last-Event-ID': cursor } : {}),
          ...(!visit ? { 'X-Reader-ID': request.headers.get('x-reader-id') ?? '' } : {}),
        },
        redirect: 'error',
        cache: 'no-store',
        signal: headerController ? AbortSignal.any([request.signal, headerController.signal])
          : roleplay === 'turn' ? AbortSignal.any([request.signal, AbortSignal.timeout(40000)])
          : roleplay === 'suggestions' ? AbortSignal.any([request.signal, AbortSignal.timeout(12000)])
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
      headers.append('Set-Cookie', guestCookie(''))
      return reply(204)
    }
    if (path === 'logout' && upstream.ok) {
      headers.set('Set-Cookie', cookie('', 0))
      headers.append('Set-Cookie', guestCookie(''))
    }
    if (upstream.status === 401 && path === 'state') return reply(200, 'null')
    return reply(upstream.status, upstream.body)
  } catch {
    clearTimeout(headerTimer)
    return callback ? wechatBack(wechatReturnPath(), 'failed') : reply(503)
  }
}
