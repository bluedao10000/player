import { readFile } from 'node:fs/promises'
import { isIP } from 'node:net'
import { serve } from 'srvx/node'
import type { ServerRequest } from 'srvx'
import { readerAuthAction, readerAuthPrefix } from './features/reader/auth-path.server'
import { paypalWebhookAction } from './features/reader/paypal-webhook.server'
import { authRequest } from './features/reader/proxy.server'
import { billingNotification } from './features/reader/billing.server'
import { landing } from './features/seo/landing.server'
import { robots, sitemap } from './features/seo/domestic-sitemap.server'
import { createReaderApiHandler } from './reader-api-handler'
import { parseReaderApiSettings } from './features/global/site.server'

const settings = parseReaderApiSettings(process.env)
const proxyIP = process.env.READER_API_TRUSTED_PROXY_IP
if (proxyIP && !isIP(proxyIP)) throw new Error('READER_API_TRUSTED_PROXY_IP must be a single IP address')

function domesticFallback(request: ServerRequest) {
  const url = new URL(request.url)
  const { pathname } = url
  const read = request.method === 'GET' || request.method === 'HEAD'
  const post = request.method === 'POST'
  const allowed = (methods: string) => new Response(null, { status: 405, headers: { Allow: methods } })

  if (pathname === '/' || /^\/(?:works|characters|stories)\/?$/.test(pathname) || /^\/(?:work|story|character)\//.test(pathname))
    return read ? landing(url) : allowed('GET, HEAD')
  if (pathname === '/robots.txt')
    return read ? robots(request.method === 'HEAD') : allowed('GET, HEAD')
  if (pathname === '/sitemap.xml') return read ? sitemap(request.method === 'HEAD') : allowed('GET, HEAD')
  if (pathname === '/api/billing/alipay/notify')
    return post ? billingNotification(request) : allowed('POST')
  if (pathname.startsWith(readerAuthPrefix)) {
    const action = readerAuthAction(pathname)
    return action === paypalWebhookAction || request.method === 'GET' || post
      ? authRequest(request, action, false, request.runtime?.node?.req.url)
      : allowed('GET, POST')
  }
  return new Response(null, { status: 404 })
}

const serveReader = createReaderApiHandler({
  settings,
  async bundledAsset(request, pathname) {
    const data = await readFile(new URL('.' + pathname, import.meta.url))
    return new Response(request.method === 'HEAD' ? null : new Uint8Array(data), { headers: { 'Content-Type': 'image/webp' } })
  },
  domesticFallback,
})

serve({
  hostname: process.env.READER_API_HOST ?? '127.0.0.1',
  port: Number(process.env.READER_API_PORT ?? 4310),
  trustProxy: proxyIP ? [proxyIP] : 'loopback',
  gracefulShutdown: true,
  fetch(request: ServerRequest) {
    const action = readerAuthAction(new URL(request.url).pathname)
    if (settings.globalOnly && action.startsWith('paypal/')) {
      return authRequest(request, action, false, request.runtime?.node?.req.url)
    }
    return serveReader(request)
  },
})
