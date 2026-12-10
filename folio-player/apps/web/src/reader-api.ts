import { isIP } from 'node:net'
import type { ServerRequest } from 'srvx'
import { serve } from 'srvx/node'
import { iosReaderResponse } from './features/reader/ios-data.server'
import { readerAuthPrefix } from './features/reader/auth-path.server'
import { authRequest } from './features/reader/proxy.server'
import { billingNotification } from './features/reader/billing.server'
import { iosAccountRequest } from './features/reader/ios-account.server'
import { landing } from './features/seo/landing.server'
import { robots, sitemap } from './features/seo/sitemap.server'

const proxyIP = process.env.READER_API_TRUSTED_PROXY_IP
if (proxyIP && !isIP(proxyIP)) throw new Error('READER_API_TRUSTED_PROXY_IP must be a single IP address')

async function dispatch(request: ServerRequest): Promise<Response> {
  const { pathname } = new URL(request.url)
  const read = request.method === 'GET' || request.method === 'HEAD'
  const post = request.method === 'POST'
  const allowed = (methods: string) => new Response(null, { status: 405, headers: { Allow: methods } })

  if (pathname === '/' || /^\/(?:works|characters|stories)\/?$/.test(pathname) || /^\/(?:work|story|character)\//.test(pathname))
    return read ? landing(new URL(request.url)) : allowed('GET, HEAD')
  if (pathname === '/healthz') return read ? new Response('ok\n') : allowed('GET, HEAD')
  if (pathname === '/privacy-policy') {
    if (!read) return allowed('GET, HEAD')
    const policy = URL.canParse(process.env.PRIVACY_POLICY_URL ?? '')
      ? new URL(process.env.PRIVACY_POLICY_URL!) : null
    if (!policy || policy.protocol !== 'https:' || policy.username || policy.password ||
      policy.pathname.replace(/\/+$/, '') === pathname && policy.host === new URL(request.url).host) {
      return new Response('隐私政策暂不可用。', {
        status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
      })
    }
    return new Response(null, { status: 302, headers: { Location: policy.href, 'Cache-Control': 'no-store' } })
  }
  if (pathname === '/robots.txt')
    return read ? robots() : allowed('GET, HEAD')
  if (pathname === '/sitemap.xml') return read ? sitemap(request.method === 'HEAD') : allowed('GET, HEAD')
  if (pathname === '/api/billing/alipay/notify')
    return post ? billingNotification(request) : allowed('POST')
  if (pathname.startsWith(readerAuthPrefix)) {
    const path = pathname.slice(readerAuthPrefix.length)
    const rawPath = request.runtime?.node?.req.url ?? pathname
    return path === 'paypal/webhook' || request.method === 'GET' || post ? authRequest(request, path, rawPath) : allowed('GET, POST')
  }
  if (pathname.startsWith('/ios-account/'))
    return request.method === 'GET' || post
      ? iosAccountRequest(request, pathname.slice('/ios-account/'.length))
      : allowed('GET, POST')
  if (pathname.startsWith('/ios-data/'))
    return read ? iosReaderResponse(pathname.slice('/ios-data/'.length)) : allowed('GET, HEAD')
  return new Response(null, { status: 404 })
}

serve({
  hostname: process.env.READER_API_HOST ?? '127.0.0.1',
  port: Number(process.env.READER_API_PORT ?? 4310),
  trustProxy: proxyIP ? [proxyIP] : 'loopback',
  gracefulShutdown: true,
  async fetch(request) {
    const response = await dispatch(request)
    if (request.method !== 'HEAD') return response
    await response.body?.cancel()
    return new Response(null, { status: response.status, headers: response.headers })
  },
})
