import { localizedWorld } from './features/global/paths'
import type { FullSiteSettings } from './features/global/site.server'
import { readerAuthPrefix } from './features/reader/auth-path.server'
import { publicKnowledge, publicReaderAuth } from './features/reader/public-gateway.server'
import { landing } from './features/seo/landing.server'
import { publicLanding } from './features/seo/public-path'
import { publicSitemap } from './features/seo/sitemap.server'
import { imageDeliveryPath } from './lib/images'
import { discardBody, pickHeaders, rawQuery, upstreamUrl, validators } from './lib/worker-http'

export type WorkerAssets = { fetch(request: Request): Promise<Response> }

const playPath = /^\/play\/[a-z0-9][a-z0-9-]*$/
const knowledgeId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const assetPath = /^\/assets\/(?:[a-z0-9_-][a-z0-9_.-]*\/)*[a-z0-9_-][a-z0-9_.-]*$/i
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
  const tag = /\s*(?:<script([ \t\n\r\f][^<>]*)><\/script>|<link([ \t\n\r\f][^<>]*)>)/y
  let position = 0
  let moduleEntry = false
  for (let match; (match = tag.exec(tags)); position = tag.lastIndex) {
    const script = match[1] !== undefined
    const rawAttributes = match[1] ?? match[2]
    const attribute = /[ \t\n\r\f]+([a-z]+)(?:[ \t\n\r\f]*=[ \t\n\r\f]*(["'])(.*?)\2)?/y
    const allowed = script ? ['type', 'crossorigin', 'src'] : ['rel', 'crossorigin', 'href']
    const attributes = new Map<string, string>()
    let end = 0
    for (let field; (field = attribute.exec(rawAttributes)); end = attribute.lastIndex) {
      const [, name, , value] = field
      if (!allowed.includes(name) || attributes.has(name)) throw new Error('Invalid reader asset attributes')
      attributes.set(name, value ?? '')
    }
    const path = attributes.get(script ? 'src' : 'href')
    if (/[^ \t\n\r\f]/.test(rawAttributes.slice(end)) || !path || !assetPath.test(path))
      throw new Error('Invalid reader asset tag')
    if (script && attributes.get('type') === 'module' && path.endsWith('.js')) moduleEntry = true
  }
  if (tags.slice(position).trim()) throw new Error('Invalid reader asset fragment')
  if (!moduleEntry) throw new Error('Missing reader module entry')
  return tags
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

async function dispatch(request: Request, url: URL, settings: FullSiteSettings, assets: WorkerAssets) {
  const { pathname } = url
  const { siteOrigin, contentOrigin, imageOrigin } = settings
  const host = request.headers.get('Host')
  if (url.origin !== siteOrigin || (host !== null && host.toLowerCase() !== url.host)) {
    return new Response(null, { status: 421, headers: { 'Cache-Control': 'no-store' } })
  }
  if (pathname === '/en' || pathname.startsWith('/en/')) return localizedRedirect(url)
  const read = request.method === 'GET' || request.method === 'HEAD'
  if (pathname === '/healthz') return read ? new Response('ok\n') : allowRead()
  if (pathname === '/robots.txt') return read
    ? new Response(`User-agent: *\nAllow: /\n\nSitemap: ${siteOrigin}/sitemap.xml\n`)
    : allowRead()
  if (pathname === '/sitemap.xml') return read ? publicSitemap(contentOrigin, siteOrigin) : allowRead()
  if (pathname.startsWith('/api/v1/knowledge/')) return publicKnowledge(request, url, contentOrigin)
  if (pathname.startsWith(readerAuthPrefix)) return publicReaderAuth(request, url, settings)
  if (pathname.startsWith('/i/')) {
    if (!imageDeliveryPath.test(pathname)) return missing()
    return read ? image(request, url, imageOrigin) : allowRead()
  }
  const path = withoutTrailingSlash(pathname)
  if (publicLanding(path)) return read
    ? landing(url, { contentOrigin, loadAssetTags: () => loadAssetTags(assets, url) })
    : allowRead()
  if (pathname === '/favicon.ico') return read
    ? new Response(null, { status: 302, headers: { Location: '/brand/folio-square.png' } })
    : allowRead()
  if (staticPath.test(pathname)) return read ? assets.fetch(request) : allowRead()
  if (spaPath(path)) return read
    ? assets.fetch(new Request(new URL('/index.html', url), request)) : allowRead()
  return missing()
}

export async function fullSite(request: Request, url: URL, settings: FullSiteSettings, assets: WorkerAssets) {
  const response = await dispatch(request, url, settings, assets)
  if (request.method !== 'HEAD') return response
  discardBody(response)
  return new Response(null, { status: response.status, statusText: response.statusText, headers: response.headers })
}
