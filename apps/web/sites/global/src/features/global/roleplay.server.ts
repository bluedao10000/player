import { roleplayRequest } from '@anime/global-shared/exploration'
import { readBody } from '../../lib/request-body.server'
import { globalHome } from './paths'
import type { GlobalSettings } from './site.server'
import script from './roleplay-client.js?raw'

export const globalRoleplayPrefix = globalHome + 'roleplay/'
export const globalWeeklyFollowsPath = globalHome + 'weekly-follows'
export const globalRoleplayScriptPath = globalHome + 'roleplay-client.js'

const sessionPattern = /^[0-9a-f]{64}$/
const readerPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/

export function globalRoleplayScript() {
  return new Response(script, { headers: {
    'Content-Type': 'text/javascript; charset=utf-8',
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
  } })
}

export async function globalRoleplay(request: Request, path: string, settings: GlobalSettings) {
  return globalEpisodeRequest(request, 'roleplay/' + path, settings)
}

export function globalWeeklyFollows(request: Request, settings: GlobalSettings) {
  return globalEpisodeRequest(request, 'weekly-follows', settings)
}

async function globalEpisodeRequest(request: Request, action: string, settings: GlobalSettings) {
  const post = request.method === 'POST'
  const kind = action === 'weekly-follows' ? 'account' : roleplayRequest(action, post)
  const headers = new Headers({
    'Cache-Control': 'private, no-store', 'Content-Type': 'application/json', 'X-Robots-Tag': 'noindex',
  })
  const respond = (status: number, body?: ReadableStream | null) => new Response(body, { status, headers })
  if (!kind || (!post && request.method !== 'GET')) return respond(404)
  const cookies = request.headers.get('cookie')?.split(';').map(value => value.trim())
    .filter(value => value.startsWith('__Host-folio_global_reader=')) ?? []
  const token = cookies.length === 1 ? cookies[0].slice('__Host-folio_global_reader='.length) : undefined
  if (kind !== 'status' && (!settings.globalReader || !token || !sessionPattern.test(token))) return respond(401)
  if (post && (request.headers.get('Origin') !== settings.siteOrigin ||
    request.headers.get('Content-Type')?.split(';')[0] !== 'application/json')) return respond(403)

  const upstream = (target: string) => new URL('/api/v1/global-reader/' + target, settings.businessOrigin)
  const authorization = kind !== 'status' && token ? 'Bearer ' + token : ''
  const outgoing = new Headers({ Authorization: authorization })
  try {
    let body: string | undefined
    if (post) {
      try { body = await readBody(request, 8192) } catch { return respond(413) }
      outgoing.set('Content-Type', 'application/json')
    }
    const expectedReader = kind !== 'status' ? request.headers.get('X-Reader-ID') : null
    if (expectedReader !== null && !readerPattern.test(expectedReader)) return respond(400)
    if (expectedReader) outgoing.set('X-Reader-ID', expectedReader)
    const initialEpisode = kind === 'reader' && action.split('/').length === 3
    if (post || initialEpisode) {
      const session = await fetch(upstream('session'), { headers: outgoing, cache: 'no-store',
        redirect: 'error', signal: AbortSignal.any([request.signal, AbortSignal.timeout(8000)]) })
      if (!session.ok) {
        await session.body?.cancel()
        return respond(session.status === 401 ? 401 : 503)
      }
      const viewer: unknown = await session.json()
      if (typeof viewer !== 'object' || !viewer || !('id' in viewer) || typeof viewer.id !== 'string' ||
        !readerPattern.test(viewer.id)) return respond(503)
      if (expectedReader && viewer.id !== expectedReader) return respond(409)
      outgoing.set('X-Reader-ID', viewer.id)
      headers.set('X-Reader-ID', viewer.id)
    }
    const response = await fetch(upstream(action), { method: request.method, headers: outgoing, body, cache: 'no-store',
      redirect: 'error', signal: AbortSignal.any([request.signal, AbortSignal.timeout(kind === 'turn' ? 40000 : 12000)]) })
    return respond(response.status, response.body)
  } catch {
    return respond(503)
  }
}
