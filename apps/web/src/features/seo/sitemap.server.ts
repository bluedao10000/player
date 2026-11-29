import { sitemapEntries } from '@anime/shared/knowledge'
import { siteOrigin } from '../../site'

import { publicDetail } from './public-path'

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
      `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries}\n</urlset>\n`,
      {
        headers: {
          'Content-Type': 'application/xml; charset=utf-8',
          'Cache-Control': 'public, max-age=300',
        },
      },
    )
  } catch (error) {
    console.error('Sitemap could not read published works', error)
    return new Response('Sitemap temporarily unavailable\n', {
      status: 503,
      headers: { 'Cache-Control': 'no-store', 'Retry-After': '60' },
    })
  }
}
