import { explorationRequestAllowed, explorationTurnEventsPath, explorationUpstream, isExplorationSequence, roleplayRequest } from '@anime/shared/exploration'
import { serverKnowledgeApiUrl } from '@anime/shared/knowledge'
import { readBody } from '../../lib/request-body.server'

const gets = ['state', 'activity', 'membership', 'native/challenge', 'weekly-watches', 'weekly-follows']
const posts = ['guest/session', 'code', 'verify', 'logout', 'email/link', 'bookmark', 'progress', 'merge', 'native/apple', 'native/wechat',
  'weekly-follows', 'native/link/apple', 'native/link/wechat', 'native/store/receipt', 'native/store/notifications', 'native/account/delete']

export async function iosAccountRequest(request: Request, path: string, clientIP?: string) {
  const headers = {'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex', 'Content-Type': 'application/json'}
  const post = request.method === 'POST'
  if (!post && request.method !== 'GET') return new Response(null, {status: 405, headers})
  const roleplay = roleplayRequest(path, post)
  const authorization = request.headers.get('authorization')
  if ((path === 'weekly-follows' || roleplay === 'account') && !/^Bearer [a-f0-9]{64}$/i.test(authorization ?? '')) return new Response(null, {status: 401, headers})
  const exploration = explorationRequestAllowed(path, post)
  if (!roleplay && !exploration && !(post ? posts : gets).includes(path)) return new Response(null, {status: 404, headers})
  if (post && request.headers.get('content-type')?.split(';')[0] !== 'application/json') return new Response(null,{status:415, headers})
  // Native clients store the grant in Keychain. Never derive identity from web cookies
  // or accept an IP from the caller. An account credential always takes precedence.
  const provision = path === 'guest/session'
  const chat = roleplay === 'reader' || roleplay === 'turn' || roleplay === 'suggestions' || exploration
  const events = !post && explorationTurnEventsPath(path)
  const cursor = events ? request.headers.get('last-event-id') : null
  if (cursor !== null && !isExplorationSequence(cursor)) return new Response(null, {status: 400, headers})
  const login = post && ['verify', 'native/apple', 'native/wechat'].includes(path)
  const token = request.headers.get('x-guest-token')
  const guest = !authorization && (chat || login || provision || path === 'activity') && token && /^[a-f0-9]{64}$/.test(token)
    ? token : undefined
  let body: string | undefined
  try { if (post) body = await readBody(request, path === 'merge' ? 512*1024 : 128*1024) }
  catch { return new Response(null, {status:413, headers}) }
  try {
    const url = explorationUpstream(path, request.url, serverKnowledgeApiUrl())
    if (path === 'weekly-watches') url.search = new URL(request.url).search
    if (path === 'activity') {
      for (const value of new URL(request.url).searchParams.getAll('cursor')) url.searchParams.append('cursor', value)
    }
    if (!post && roleplay === 'reader' && new URL(request.url).searchParams.get('history') === '1') {
      url.searchParams.set('history', '1')
    }
    const r = await fetch(url, {
      method: request.method, redirect:'error', headers: {'Content-Type': 'application/json',
        ...(events ? { Accept: 'text/event-stream' } : {}),
        ...(cursor !== null ? { 'Last-Event-ID': cursor } : {}),
        Authorization: authorization ?? '', 'X-Reader-ID': request.headers.get('x-reader-id') ?? '',
        ...(guest ? { 'X-Guest-Token': guest } : {}),
        ...(clientIP && (provision || (guest && chat && post)) ? { 'X-Guest-IP': clientIP } : {}),
      },
      body, signal: events ? request.signal
        : roleplay === 'suggestions' ? AbortSignal.any([request.signal, AbortSignal.timeout(12000)])
        : AbortSignal.timeout(roleplay === 'turn' ? 40000 : 15000),
    })
    if (events && r.ok) {
      if (!r.body || r.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'text/event-stream') {
        await r.body?.cancel()
        return new Response(null, {status: 502, headers})
      }
      return new Response(r.body, {status: r.status, headers: {
        ...headers, 'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'private, no-store, no-transform', 'X-Accel-Buffering': 'no',
        'X-Content-Type-Options': 'nosniff',
      }})
    }
    return new Response(r.body,{status:r.status, headers})
  } catch {return new Response(null,{status:503, headers})}
}
