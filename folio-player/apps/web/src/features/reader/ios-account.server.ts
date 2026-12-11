import { explorationRequestAllowed, explorationUpstream, roleplayRequest } from '@anime/shared/exploration'
import { serverKnowledgeApiUrl } from '@anime/shared/knowledge'
import { readBody } from '../../lib/request-body.server'

const gets = ['state', 'membership', 'native/challenge', 'weekly-watches']
const posts = ['code', 'verify', 'logout', 'email/link', 'bookmark', 'progress', 'merge', 'native/apple', 'native/wechat',
  'native/link/apple', 'native/link/wechat', 'native/store/receipt', 'native/store/notifications', 'native/account/delete']

export async function iosAccountRequest(request: Request, path: string) {
  const headers = {'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex', 'Content-Type': 'application/json'}
  const post = request.method === 'POST'
  const roleplay = roleplayRequest(path, post)
  if (!roleplay && !explorationRequestAllowed(path, post) && !(post ? posts : gets).includes(path)) return new Response(null, {status: 404, headers})
  if (post && request.headers.get('content-type')?.split(';')[0] !== 'application/json') return new Response(null,{status:415, headers})
  let body: string | undefined
  try { if (post) body = await readBody(request, path === 'merge' ? 512*1024 : 128*1024) }
  catch { return new Response(null, {status:413, headers}) }
  try {
    const url = explorationUpstream(path, request.url, serverKnowledgeApiUrl())
    if (path === 'weekly-watches') url.search = new URL(request.url).search
    const r = await fetch(url, {
      method: request.method, redirect:'error', headers: {'Content-Type': 'application/json',
      Authorization: request.headers.get('authorization') ?? '', 'X-Reader-ID': request.headers.get('x-reader-id') ?? ''},
      body, signal: AbortSignal.timeout(roleplay === 'turn' ? 40000 : 15000),
    })
    return new Response(r.body,{status:r.status, headers})
  } catch {return new Response(null,{status:503, headers})}
}
