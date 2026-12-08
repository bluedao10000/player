import { pageHref, parseReaderHref, publicReaderPage } from '../global/paths'
import { pageMetadata, sourceCoverage } from './metadata'
import { publishedLocales, type PublishedLocale } from '../i18n/registry'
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
export function readPublicSitemap(xml: string, contentOrigin: string) {
  const document = /^(?<open>(?:<\?xml\s+version=(?:"1\.0"|'1\.0')(?:\s+encoding=(?:"UTF-8"|'UTF-8'))?\s*\?>)?\s*<urlset\s+xmlns\s*=\s*(["'])(?<namespace>[^"']+)\2\s*>)(?<entries>[\s\S]*)(?<close><\/urlset>\s*)$/.exec(xml)
  if (!document?.groups || document.groups.namespace !== sitemapNamespace) throw new Error('Invalid public sitemap')
  const { open, entries, close } = document.groups
  const entry = /\s*<url>\s*<loc>([^<]+)<\/loc>(?:\s*<lastmod>([\dTZ:.+\-]+)<\/lastmod>)?\s*<\/url>/y
  const parsed = []
  let position = 0
  for (let match; (match = entry.exec(entries)); position = entry.lastIndex) {
    const [element, location, lastmod] = match
    const path = location.slice(contentOrigin.length)
    if (!location.startsWith(contentOrigin + '/') || !publicLanding(path) ||
        (lastmod && !Number.isFinite(Date.parse(lastmod)))) throw new Error('Invalid public sitemap entry')
    parsed.push({ element, location, path, lastmod })
  }
  if (!parsed.length || entries.slice(position).trim()) throw new Error('Invalid public sitemap entries')
  return { open, close, tail: entries.slice(position), entries: parsed }
}

async function fetchSitemap(contentOrigin: string) {
    const upstream = await fetch(new URL('/sitemap.xml', contentOrigin), {
      headers: { Accept: 'application/xml, text/xml' }, redirect: 'manual', signal: AbortSignal.timeout(12000),
    })
    if (upstream.status !== 200 || !['application/xml', 'text/xml'].includes(mediaType(upstream.headers))) {
      discardBody(upstream)
      throw new Error('Invalid public sitemap response')
    }
    return readPublicSitemap(await upstream.text(), contentOrigin)
}

function unavailable() {
  return new Response('Sitemap temporarily unavailable\n', {
    status: 503,
    headers: { 'Cache-Control': 'no-store', 'Retry-After': '60' },
  })
}

export async function publicSitemap(contentOrigin: string, canonicalOrigin: string) {
  try {
    const { open, close, tail, entries } = await fetchSitemap(contentOrigin)
    const xml = open + entries.map(({ element, location, path }) => element.replace(location, canonicalOrigin + path)).join('') + tail + close
    return new Response(xml, { headers: sitemapHeaders })
  } catch {
    return unavailable()
  }
}

export async function localizedSitemap(contentOrigin: string, siteOrigin: string, locale?: PublishedLocale) {
  try {
    const { entries } = await fetchSitemap(contentOrigin)
    const publicPages = entries.map(({ path, lastmod }) => {
      const parsed = parseReaderHref(path)
      if (!parsed || !publicReaderPage(parsed.page)) throw new Error('Invalid reader sitemap identity')
      return { page: parsed.page, lastmod }
    })
    function pages(language: PublishedLocale) {
      const urls = new Map<string, string | undefined>()
      for (const { page, lastmod } of publicPages) {
        if (!pageMetadata({ locale: language, localized: true }, page, sourceCoverage, siteOrigin).indexable) continue
        const url = siteOrigin + pageHref(page, language)
        const previous = urls.get(url)
        if (!urls.has(url) || (lastmod && (!previous || Date.parse(lastmod) > Date.parse(previous)))) urls.set(url, lastmod)
      }
      return urls
    }
    const root = locale ? 'urlset' : 'sitemapindex'
    const rows = locale
      ? [...pages(locale)].map(([url, modified]) => `  <url><loc>${url}</loc>${modified ? `<lastmod>${modified}</lastmod>` : ''}</url>`)
      : publishedLocales().map(({ id }) => id).filter(language => pages(language).size > 0)
        .map(language => `  <sitemap><loc>${siteOrigin}/${language}/sitemap.xml</loc></sitemap>`)
    return new Response(`<?xml version="1.0" encoding="UTF-8"?>\n<${root} xmlns="${sitemapNamespace}">\n${rows.join('\n')}\n</${root}>\n`, { headers: sitemapHeaders })
  } catch {
    return unavailable()
  }
}
