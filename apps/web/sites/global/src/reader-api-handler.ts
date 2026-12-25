import { publicKnowledge } from './features/reader/public-gateway.server'
import { weeklyUpdatesPath } from './features/worlds/weekly-updates'
import { bundledImages } from './lib/images.generated'
import { globalPublic } from './features/global/public.server'
import { globalRoleplay, globalRoleplayPrefix, globalRoleplayScript, globalRoleplayScriptPath, globalWeeklyFollows, globalWeeklyFollowsPath } from './features/global/roleplay.server'
import { accountPath, globalAccount, globalWallet, globalTestPayment, testPaymentPath } from './features/global/account.server'
import { globalHome, globalSitemap, localizedPath } from './features/global/paths'
import type { GlobalSettings } from './features/global/site.server'

type ReaderApiOptions = {
  settings: GlobalSettings
  bundledAsset: (request: Request, pathname: string) => Response | Promise<Response>
  domesticFallback?: (request: Request) => Response | Promise<Response>
}

export function createReaderApiHandler({ settings, bundledAsset, domesticFallback }: ReaderApiOptions) {
  async function dispatch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    const { pathname, search } = url
    if (pathname === '/api/billing/alipay/notify') return new Response(null, { status: 404 })
    const read = request.method === 'GET' || request.method === 'HEAD'
    const allowed = () => new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } })

    if (settings.globalOnly && Object.hasOwn(bundledImages, pathname)) {
      return read ? bundledAsset(request, pathname) : allowed()
    }
    if (settings.globalOnly && /^\/i\/[a-f0-9]{64}$/.test(pathname)) {
      if (!read) return allowed()
      const upstream = await fetch(new URL(pathname, settings.imageOrigin ?? settings.businessOrigin), { signal: AbortSignal.timeout(8000) })
      return new Response(upstream.body, { status: upstream.status, headers: {
        'Content-Type': upstream.headers.get('Content-Type') ?? 'application/octet-stream', 'Cache-Control': 'no-cache',
      } })
    }
    if (settings.globalEnabled && pathname === weeklyUpdatesPath) return publicKnowledge(request, url, settings.businessOrigin)
    if (settings.globalEnabled && pathname === globalWeeklyFollowsPath) return globalWeeklyFollows(request, settings)
    if (settings.globalEnabled && pathname === globalRoleplayScriptPath) return read ? globalRoleplayScript() : allowed()
    if (settings.globalEnabled && pathname.startsWith(globalRoleplayPrefix))
      return globalRoleplay(request, pathname.slice(globalRoleplayPrefix.length), settings)
    if (pathname === '/healthz') return read ? new Response('ok\n') : allowed()
    if (settings.globalReader && pathname === accountPath) return globalAccount(request, settings)
    const walletPrefix = accountPath + '/wallet/'
    if (settings.globalReader && settings.walletEnabled && pathname.startsWith(walletPrefix))
      return globalWallet(request, pathname.slice(walletPrefix.length), settings)
    if (settings.globalReader && settings.testPaymentEnabled &&
      (pathname === testPaymentPath || pathname.startsWith(testPaymentPath + '/')))
      return globalTestPayment(request, pathname.slice(testPaymentPath.length), settings)
    if (settings.globalEnabled && (pathname === globalHome.slice(0, -1) || pathname.startsWith(globalHome)))
      return read ? globalPublic(request, settings) : allowed()
    if (settings.globalOnly) {
      if (pathname === '/robots.txt') return read
        ? new Response(`User-agent: *\nAllow: /\n\nSitemap: ${settings.siteOrigin + globalSitemap}\n`, {
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        })
        : allowed()
      if (pathname === '/' || pathname === '/sitemap.xml') return read
        ? new Response(null, { status: 308, headers: { Location: pathname === '/' ? globalHome : globalSitemap } })
        : allowed()
      const legacy = localizedPath(pathname.replace(/\/$/, ''))
      if (legacy) return read
        ? new Response(null, { status: 308, headers: { Location: legacy + search } })
        : allowed()
    } else if (domesticFallback) {
      return domesticFallback(request)
    }
    return new Response(null, { status: 404 })
  }

  return async (request: Request): Promise<Response> => {
    const response = await dispatch(request)
    if (request.method !== 'HEAD') return response
    await response.body?.cancel()
    return new Response(null, { status: response.status, statusText: response.statusText, headers: response.headers })
  }
}
