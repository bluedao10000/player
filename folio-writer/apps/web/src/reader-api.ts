import { readFile } from 'node:fs/promises'
import { bundledImages } from './lib/images.generated'
import { serverKnowledgeApiUrl } from '@anime/shared/knowledge'
import { isIP } from 'node:net'
import { serve } from 'srvx/node'
import { authRequest } from './features/reader/proxy.server'
import { billingNotification } from './features/reader/billing.server'
import { landing } from './features/seo/landing.server'
import { sitemap } from './features/seo/sitemap.server'
import { siteOrigin } from './site'
import { globalPublic } from './features/global/public.server'
import { globalImageOrigin, globalSiteOrigin } from './features/global/site.server'
import { accountPath, globalAccount, globalWallet, globalWalletEnabled, globalTestPayment, globalTestPaymentEnabled, testPaymentPath } from './features/global/account.server'
import { globalHome, globalSitemap, localizedPath } from './features/global/paths'

const globalOnly = process.env.FOLIO_GLOBAL_PUBLIC_ONLY === 'true'
const globalReader = process.env.FOLIO_GLOBAL_READER === 'true'
const globalEnabled = Boolean(process.env.SITE_URL)
if (globalOnly && !globalEnabled) throw new Error('SITE_URL is required in Global public mode')
if (globalEnabled) {
  globalSiteOrigin()
  globalImageOrigin()
}
if (globalReader && (!globalOnly || !globalSiteOrigin().startsWith('https://'))) {
  throw new Error('Global reader authentication requires Global public mode and an HTTPS SITE_URL')
}

const proxyIP = process.env.READER_API_TRUSTED_PROXY_IP
if (proxyIP && !isIP(proxyIP)) throw new Error('READER_API_TRUSTED_PROXY_IP must be a single IP address')

async function dispatch(request: Request): Promise<Response> {
  const { pathname, search } = new URL(request.url)
  const read = request.method === 'GET' || request.method === 'HEAD'
  const post = request.method === 'POST'
  const allowed = (methods: string) => new Response(null, { status: 405, headers: { Allow: methods } })

  if (globalOnly && Object.hasOwn(bundledImages, pathname)) {
    if (!read) return allowed('GET, HEAD')
    const data = await readFile(new URL('.' + pathname, import.meta.url))
    return new Response(request.method === 'HEAD' ? null : new Uint8Array(data), { headers: { 'Content-Type': 'image/webp' } })
  }
  if (globalOnly && /^\/i\/[a-f0-9]{64}$/.test(pathname)) {
    if (!read) return allowed('GET, HEAD')
    const upstream = await fetch(new URL(pathname, process.env.GLOBAL_CONTENT_API_URL ?? serverKnowledgeApiUrl()), { signal: AbortSignal.timeout(8000) })
    return new Response(request.method === 'HEAD' ? null : upstream.body, {status: upstream.status, headers: {
      'Content-Type': upstream.headers.get('Content-Type') ?? 'application/octet-stream', 'Cache-Control':'no-cache',
    }})
  }
  if (pathname === '/healthz') return read ? new Response('ok\n') : allowed('GET, HEAD')
  if (globalReader && pathname === accountPath) return globalAccount(request)
  const walletPrefix = accountPath + '/wallet/'
  if (globalReader && globalWalletEnabled() && pathname.startsWith(walletPrefix))
    return globalWallet(request, pathname.slice(walletPrefix.length))
  if (globalReader && globalTestPaymentEnabled() &&
    (pathname === testPaymentPath || pathname.startsWith(testPaymentPath + '/')))
    return globalTestPayment(request, pathname.slice(testPaymentPath.length))
  if (globalEnabled && (pathname === globalHome.slice(0, -1) || pathname.startsWith(globalHome)))
    return read ? globalPublic(request) : allowed('GET, HEAD')
  if (globalOnly) {
    if (pathname === '/robots.txt') return read
      ? new Response(`User-agent: *\nAllow: /\n\nSitemap: ${globalSiteOrigin() + globalSitemap}\n`, {
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      })
      : allowed('GET, HEAD')
    if (pathname === '/' || pathname === '/sitemap.xml') return read
      ? new Response(null, { status: 308, headers: { Location: pathname === '/' ? globalHome : globalSitemap } })
      : allowed('GET, HEAD')
    const legacy = localizedPath(pathname.replace(/\/$/, ''))
    if (legacy) return read
      ? new Response(null, { status: 308, headers: { Location: legacy + search } })
      : allowed('GET, HEAD')
    return new Response(null, { status: 404 })
  }
  if (pathname === '/' || /^\/(?:works|characters|stories)\/?$/.test(pathname) || /^\/(?:work|story|character)\//.test(pathname))
    return read ? landing(new URL(request.url)) : allowed('GET, HEAD')
  if (pathname === '/robots.txt')
    return read ? new Response(`User-agent: *\nAllow: /\n\nSitemap: ${siteOrigin}/sitemap.xml\n`) : allowed('GET, HEAD')
  if (pathname === '/sitemap.xml') return read ? sitemap() : allowed('GET, HEAD')
  if (pathname === '/api/billing/alipay/notify')
    return post ? billingNotification(request) : allowed('POST')
  if (pathname.startsWith('/reader-auth/'))
    return request.method === 'GET' || post
      ? authRequest(request, pathname.slice('/reader-auth/'.length))
      : allowed('GET, POST')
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
