import { sitemapEntries } from '@anime/shared/knowledge'
import { readerPublicOrigin } from './public-origin.server'
import { publicDetail } from './public-path'

function missingPublicOrigin() {
  console.error('READER_PUBLIC_ORIGIN is required in production')
  return new Response(null, { status: 503, headers: { 'Cache-Control': 'no-store' } })
}

export function robots() {
  if (!readerPublicOrigin) return missingPublicOrigin()
  return new Response(`User-agent: *\nAllow: /\n\nSitemap: ${readerPublicOrigin}/sitemap.xml\n`, {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      // Without an explicit policy Cloudflare falls back to a 4h edge TTL,
      // which left a stale Sitemap line cached after the origin changed.
      'Cache-Control': 'public, max-age=300',
    },
  })
}

export async function sitemap(head = false) {
  if (!readerPublicOrigin) return missingPublicOrigin()
  const xmlOrigin = readerPublicOrigin.replaceAll('&', '&amp;')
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
          '  <url><loc>' + xmlOrigin + href + '</loc>' + modified + '</url>'
        )
      })
      .join('\n')
    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries}\n</urlset>\n`
    return new Response(head ? null : xml, {
      headers: {
        'Content-Type': 'application/xml; charset=utf-8',
        'Cache-Control': 'public, max-age=300',
      },
    })
  } catch (error) {
    console.error('Sitemap could not read published works', error)
    return new Response(head ? null : 'Sitemap temporarily unavailable\n', {
      status: 503,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
        'Retry-After': '60',
      },
    })
  }
}
