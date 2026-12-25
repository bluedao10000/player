import { sitemapEntries } from '@anime/global-shared/knowledge'
import { readerPublicOrigin } from './public-origin.server'
import { publicDetail } from './public-path'

function unavailable(head: boolean) {
  return new Response(head ? null : 'Sitemap temporarily unavailable\n', {
    status: 503,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
      'Retry-After': '60',
    },
  })
}

export function robots(head = false) {
  if (!readerPublicOrigin) return unavailable(head)
  return new Response(head ? null : `User-agent: *\nAllow: /\n\nSitemap: ${readerPublicOrigin}/sitemap.xml\n`, {
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  })
}

export async function sitemap(head = false) {
  if (!readerPublicOrigin) return unavailable(head)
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
    return unavailable(head)
  }
}
