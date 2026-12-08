import { sitemapEntries } from '@anime/shared/knowledge'
import { discardBody, mediaType } from '../../lib/worker-http'
import { siteOrigin } from '../../site'

import { publicDetail, publicLanding } from './public-path'

const sitemapNamespace = 'http://www.sitemaps.org/schemas/sitemap/0.9'
const sitemapHeaders = {
  'Content-Type': 'application/xml; charset=utf-8',
  'Cache-Control': 'public, max-age=300',
}

export async function sitemap() {
  try {
    const { items } = await sitemapEntries()
    const pages = ['/', '/works', '/characters', '/stories'].map((href) => ({
      href,
      lastmod: null,
    }))
    const entries = [
      ...pages,
      ...items.filter((item) => publicDetail.test(item.href)),
    ]
      .map(({ href, lastmod }) => {
        const time = lastmod && Date.parse(lastmod)
        const modified =
          time && Number.isFinite(time)
            ? '<lastmod>' + new Date(time).toISOString() + '</lastmod>'
            : ''
        return (
          '  <url><loc>' + siteOrigin + href + '</loc>' + modified + '</url>'
        )
      })
      .join('\n')
    return new Response(
      `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="${sitemapNamespace}">\n${entries}\n</urlset>\n`,
      { headers: sitemapHeaders },
    )
  } catch (error) {
    console.error('Sitemap could not read published works', error)
    return new Response('Sitemap temporarily unavailable\n', {
      status: 503,
      headers: { 'Cache-Control': 'no-store', 'Retry-After': '60' },
    })
  }
}

// The public reader publishes a urlset of loc and optional lastmod fields.
// Validate that format before rebasing it, without interpreting XML entities.
function rebasePublicSitemap(xml: string, contentOrigin: string, canonicalOrigin: string) {
  const document = /^(?<open>(?:<\?xml\s+version=(?:"1\.0"|'1\.0')(?:\s+encoding=(?:"UTF-8"|'UTF-8'))?\s*\?>)?\s*<urlset\s+xmlns\s*=\s*(["'])(?<namespace>[^"']+)\2\s*>)(?<entries>[\s\S]*)(?<close><\/urlset>\s*)$/.exec(xml)
  if (!document?.groups || document.groups.namespace !== sitemapNamespace) throw new Error('Invalid public sitemap')
  const { open, entries, close } = document.groups
  const entry = /\s*<url>\s*<loc>([^<]+)<\/loc>(?:\s*<lastmod>([\dTZ:.+\-]+)<\/lastmod>)?\s*<\/url>/y
  const rebased = []
  let position = 0
  for (let match; (match = entry.exec(entries)); position = entry.lastIndex) {
    const [element, location, lastmod] = match
    const path = location.slice(contentOrigin.length)
    if (!location.startsWith(contentOrigin + '/') || !publicLanding(path) ||
        (lastmod && !Number.isFinite(Date.parse(lastmod)))) throw new Error('Invalid public sitemap entry')
    rebased.push(element.replace(location, canonicalOrigin + path))
  }
  if (!rebased.length || entries.slice(position).trim()) throw new Error('Invalid public sitemap entries')
  return open + rebased.join('') + entries.slice(position) + close
}

export async function publicSitemap(contentOrigin: string, canonicalOrigin: string) {
  try {
    const upstream = await fetch(new URL('/sitemap.xml', contentOrigin), {
      headers: { Accept: 'application/xml, text/xml' }, redirect: 'manual', signal: AbortSignal.timeout(12000),
    })
    if (upstream.status !== 200 || !['application/xml', 'text/xml'].includes(mediaType(upstream.headers))) {
      discardBody(upstream)
      throw new Error('Invalid public sitemap response')
    }
    const xml = rebasePublicSitemap(await upstream.text(), contentOrigin, canonicalOrigin)
    return new Response(xml, { headers: sitemapHeaders })
  } catch {
    return new Response('Sitemap temporarily unavailable\n', {
      status: 503,
      headers: { 'Cache-Control': 'no-store', 'Retry-After': '60' },
    })
  }
}
