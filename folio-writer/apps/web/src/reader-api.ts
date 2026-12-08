import { readFile } from 'node:fs/promises'
import { isIP } from 'node:net'
import { serve } from 'srvx/node'
import { readerAuthAction, readerAuthPrefix } from './features/reader/auth-path.server'
import { authRequest } from './features/reader/proxy.server'
import { billingNotification } from './features/reader/billing.server'
import { landing } from './features/seo/landing.server'
import { sitemap } from './features/seo/sitemap.server'
import { siteOrigin } from './site'
import { createReaderApiHandler } from './reader-api-handler'
import { parseReaderApiSettings } from './features/global/site.server'

const settings = parseReaderApiSettings(process.env)
const proxyIP = process.env.READER_API_TRUSTED_PROXY_IP
if (proxyIP && !isIP(proxyIP)) throw new Error('READER_API_TRUSTED_PROXY_IP must be a single IP address')

function domesticFallback(request: Request) {
  const url = new URL(request.url)
  const { pathname } = url
  const read = request.method === 'GET' || request.method === 'HEAD'
  const post = request.method === 'POST'
  const allowed = (methods: string) => new Response(null, { status: 405, headers: { Allow: methods } })

  if (pathname === '/' || /^\/(?:works|characters|stories)\/?$/.test(pathname) || /^\/(?:work|story|character)\//.test(pathname))
    return read ? landing(url) : allowed('GET, HEAD')
  if (pathname === '/robots.txt')
    return read ? new Response(`User-agent: *\nAllow: /\n\nSitemap: ${siteOrigin}/sitemap.xml\n`) : allowed('GET, HEAD')
  if (pathname === '/sitemap.xml') return read ? sitemap() : allowed('GET, HEAD')
  if (pathname === '/api/billing/alipay/notify')
    return post ? billingNotification(request) : allowed('POST')
  if (pathname.startsWith(readerAuthPrefix))
    return request.method === 'GET' || post
      ? authRequest(request, readerAuthAction(pathname))
      : allowed('GET, POST')
  return new Response(null, { status: 404 })
}

const fetch = createReaderApiHandler({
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
  fetch,
})
