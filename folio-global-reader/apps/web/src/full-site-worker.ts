import type { TranslationService } from './features/translations/service.server'
import { domesticView, isAppLocale, isPublishedLocale } from './features/i18n/registry'
import { readerRouting } from './features/global/reader-routing.server'
import { validateReaderAssetTags } from './features/seo/asset-tags.server'
import { indexShell } from './features/seo/index-shell.server'
import { localizedWorld, publicReaderPage } from './features/global/paths'
import type { FullSiteSettings } from './features/global/site.server'
import { googleCallbackPath, readerAuthPrefix } from './features/reader/auth-path.server'
import { paypalWebhookPath, publicKnowledge, publicPayPalWebhook, publicReaderAuth } from './features/reader/public-gateway.server'
import { weeklyUpdatesPath } from './features/worlds/weekly-updates'
import { landing } from './features/seo/landing.server'
import { publicLanding } from './features/seo/public-path'
import { localizedSitemap, publicSitemap } from './features/seo/sitemap.server'
import { imageDeliveryPath } from './lib/images'
import { discardBody, pickHeaders, rawQuery, upstreamUrl, validators } from './lib/worker-http'

export type WorkerAssets = { fetch(request: Request): Promise<Response> }

const playPath = /^\/play\/[a-z0-9][a-z0-9-]*$/
const knowledgeId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const staticPath = /^\/(?:(?:assets|art|brand)\/.*|[a-z0-9_-][a-z0-9._-]*\.[a-z0-9]+)$/i
const withoutTrailingSlash = (path: string) => path.replace(/([^/])\/$/, '$1')
const missing = () => new Response(null, { status: 404 })
const allowRead = () => new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } })

function spaPath(path: string) {
  return /^\/(?:shelf|me|login|knowledge)$/.test(path) || playPath.test(path) ||
    (path.startsWith('/knowledge/') && knowledgeId.test(path.slice('/knowledge/'.length)))
}

function localizedRedirect(url: URL) {
  const path = withoutTrailingSlash(url.pathname)
  const world = localizedWorld(path)
  let target = '/'
  if (world) target = '/work/' + world.work + (world.kind ? `/${world.kind}/${world.slug}` : '')
  else if (path === '/en/account') target = '/me'
  else {
    const domestic = path.slice('/en'.length)
    if (publicLanding(domestic) || spaPath(domestic) || domestic === '/sitemap.xml') target = domestic
  }
  return new Response(null, {
    status: 302, headers: { Location: target + rawQuery(url), 'Cache-Control': 'no-store' },
  })
}

async function loadAssetTags(assets: WorkerAssets, url: URL) {
  const asset = await assets.fetch(new Request(new URL('/folio-assets.html', url)))
  if (asset.status !== 200) {
    discardBody(asset)
    throw new Error('Missing reader asset tags')
  }
  const tags = await asset.text()
  const marker = '<!--folio-site-policy:global-->\n'
  if (!tags.startsWith(marker)) throw new Error('Reader assets require global site policy')
  return validateReaderAssetTags(tags.slice(marker.length))
}

async function image(request: Request, url: URL, imageOrigin: string) {
  try {
    const upstream = await fetch(upstreamUrl(imageOrigin, url), {
      method: request.method,
      headers: pickHeaders(request.headers, ['Accept', 'Range', 'If-Range', ...validators]),
      redirect: 'manual',
      signal: request.signal,
    })
    if (upstream.status >= 300 && upstream.status < 400 && upstream.status !== 304) {
      discardBody(upstream)
      return new Response(null, { status: 502, headers: { 'Cache-Control': 'no-store' } })
    }
    const headers = pickHeaders(upstream.headers, [
      'Content-Type', 'Content-Encoding', 'ETag', 'Last-Modified', 'Vary', 'Cache-Control', 'Age', 'Expires',
      'Content-Length', 'Content-Range', 'Accept-Ranges', 'Cross-Origin-Resource-Policy',
    ])
    headers.set('X-Content-Type-Options', 'nosniff')
    return new Response(upstream.body, { status: upstream.status, headers })
  } catch {
    return new Response(null, { status: 503, headers: { 'Cache-Control': 'no-store' } })
  }
}

async function dispatch(request: Request, url: URL, settings: FullSiteSettings, assets: WorkerAssets, translations?: TranslationService) {
  const { pathname } = url
  const { siteOrigin, contentOrigin, imageOrigin } = settings
  const host = request.headers.get('Host')
  if (url.origin !== siteOrigin || (host !== null && host.toLowerCase() !== url.host)) {
    return new Response(null, { status: 421, headers: { 'Cache-Control': 'no-store' } })
  }
  if (pathname === paypalWebhookPath) return publicPayPalWebhook(request, settings)
  if (!settings.localeRouting && (pathname === '/en' || pathname.startsWith('/en/'))) return localizedRedirect(url)
  const read = request.method === 'GET' || request.method === 'HEAD'
  const readRoleplay = (work: string, chapter: string) => {
    const target = new URL(`${readerAuthPrefix}roleplay/${work}/${chapter}/status`, url.origin)
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(4500)])
    return publicReaderAuth(new Request(target, { signal }), target, settings)
  }
  if (pathname === '/healthz') return read ? new Response('ok\n') : allowRead()
  if (pathname === '/robots.txt') return read
    ? new Response(`User-agent: *\nAllow: /\n\nSitemap: ${siteOrigin}/sitemap.xml\n`)
    : allowRead()
  if (pathname === '/sitemap.xml') return read
    ? (settings.localeRouting ? localizedSitemap(contentOrigin, siteOrigin, undefined, translations, undefined, settings.sitemapSubrequestBudget) : publicSitemap(contentOrigin, siteOrigin))
    : allowRead()
  if (pathname.startsWith('/api/v1/knowledge/')) {
    const localWorks = /^\/api\/v1\/knowledge\/works(?:\/|$)/.test(pathname) || pathname === weeklyUpdatesPath
    return publicKnowledge(request, url, localWorks ? settings.businessOrigin : contentOrigin, translations)
  }
  if (pathname === googleCallbackPath || pathname.startsWith(readerAuthPrefix)) return publicReaderAuth(request, url, settings)
  if (pathname.startsWith('/i/')) {
    if (!imageDeliveryPath.test(pathname)) return missing()
    return read ? image(request, url, imageOrigin) : allowRead()
  }
  if (settings.localeRouting) {
    const first = pathname.split('/')[1]
    const map = /^\/[a-z]+\/(?:sitemap|sitemaps\/([a-z0-9]+(?:-[a-z0-9]+)*))\.xml$/.exec(pathname)
    if (isAppLocale(first) && map && (!map[1] || translations)) {
      if (!isPublishedLocale(first)) return missing()
      return read ? localizedSitemap(contentOrigin, siteOrigin, first, translations, map[1], settings.sitemapSubrequestBudget) : allowRead()
    }
    const routing = readerRouting(request, url, siteOrigin)
    if (routing?.response) return routing.response
    if (routing?.page) {
      const { page } = routing
      const view = { ...routing.view, sitePolicy: settings.sitePolicy, overlay: Boolean(translations) }
      return publicReaderPage(page)
        ? landing(url, { contentOrigin, readRoleplay, weeklyOrigin: settings.businessOrigin, page, view, translations, loadAssetTags: () => loadAssetTags(assets, url) })
        : indexShell(url, page, view, req => assets.fetch(req), translations, contentOrigin)
    }
    if (isAppLocale(first)) return missing()
  }
  const path = withoutTrailingSlash(pathname)
  if (!settings.localeRouting && publicLanding(path)) return read
    ? landing(url, { contentOrigin, readRoleplay, weeklyOrigin: settings.businessOrigin, view: { ...domesticView, sitePolicy: settings.sitePolicy }, loadAssetTags: () => loadAssetTags(assets, url) })
    : allowRead()
  if (pathname === '/favicon.ico') return read
    ? new Response(null, { status: 302, headers: { Location: '/brand/folio-square.png' } })
    : allowRead()
  if (pathname === '/index.html' || pathname === '/folio-assets.html') return missing()
  if (staticPath.test(pathname)) {
    if (!read) return allowRead()
    if (pathname.startsWith('/assets/')) {
      try { await loadAssetTags(assets, url) } catch { return new Response(null, { status: 503 }) }
    }
    return assets.fetch(request)
  }
  if (!settings.localeRouting && spaPath(path)) {
    if (!read) return allowRead()
    const asset = await assets.fetch(new Request(new URL('/index.html', url)))
    if (asset.status !== 200) return asset
    const html = await asset.text()
    if (!/^<!doctype html>\s*<html lang="zh-CN" data-folio-site-policy="global">/i.test(html)) {
      return new Response(null, { status: 503, headers: { 'Cache-Control': 'no-store' } })
    }
    const headers = pickHeaders(asset.headers, ['Content-Type'])
    headers.set('Cache-Control', 'private, no-store')
    headers.set('X-Robots-Tag', 'noindex')
    return new Response(html, { headers })
  }
  return missing()
}

export async function fullSite(request: Request, url: URL, settings: FullSiteSettings, assets: WorkerAssets, translations?: TranslationService) {
  const response = await dispatch(request, url, settings, assets, translations)
  if (request.method !== 'HEAD') return response
  discardBody(response)
  return new Response(null, { status: response.status, statusText: response.statusText, headers: response.headers })
}
