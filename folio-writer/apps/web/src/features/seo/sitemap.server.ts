import { KnowledgeError } from '@anime/shared/knowledge'
import { originPath, sameReaderPage } from '../global/paths'
import type { TranslationService } from '../translations/service.server'
import { pageHref, parseReaderHref, publicReaderPage } from '../global/paths'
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

class SitemapBudgetExceeded extends Error {}

export async function localizedSitemap(contentOrigin: string, siteOrigin: string, locale?: PublishedLocale,
  translations?: TranslationService, shard?: string, budget = 50) {
  let externalFetches = 0
  function beforeFetch() {
    if (externalFetches >= budget) throw new SitemapBudgetExceeded()
    externalFetches++
  }
  try {
    beforeFetch()
    const { entries } = await fetchSitemap(contentOrigin)
    const publicPages = entries.map(({ path, lastmod }) => {
      const parsed = parseReaderHref(path)
      if (!parsed || !publicReaderPage(parsed.page)) throw new Error('Invalid reader sitemap identity')
      return { page: parsed.page, lastmod }
    })
    const targets = publishedLocales().filter(({ id }) => id !== 'zh')
    const unique = new Map<string, (typeof publicPages)[number]>()
    for (const entry of publicPages) {
      const key = originPath(entry.page)
      const previous = unique.get(key)?.lastmod
      if (!unique.has(key) || (entry.lastmod && (!previous || Date.parse(entry.lastmod) > Date.parse(previous)))) unique.set(key, entry)
    }
    const all = [...unique.values()]
    const coverage = new Map<string, Promise<boolean>>()
    async function eligible(entry: (typeof all)[number], language: PublishedLocale) {
      if (language === 'zh') return true
      if (!translations) return false
      const { page } = entry
      const key = language + originPath(page)
      if (!coverage.has(key)) coverage.set(key, (async () => {
        const resource = page.kind === 'work' ? 'world' : page.kind === 'detail' ? page.detail + '/' + page.slug : undefined
        const path = 'work' in page
          ? 'worlds/' + page.work + (page.kind === 'detail' ? '/' + page.detail + 's/' + page.slug : '')
          : 'discovery'
        if (resource && 'work' in page && !await translations.candidate(page.work, resource, language)) return false
        if (!resource && !await translations.hasDiscovery(language)) return false
        try {
          const { body } = await translations.read(new URL('/api/v1/knowledge/' + path, contentOrigin), 'zh', true, null, beforeFetch)
          if (resource) {
            const item = (page.kind === 'detail' ? body[page.detail] : body.work) as { href?: string } | undefined
            if (!item?.href || !sameReaderPage(item.href, originPath(page))) return false
          }
          const name = page.kind === 'directory' ? page.directory : 'home'
          return !!(resource ? body.reviewedLocales : body._i18n?.coverage?.[name])?.includes(language)
        } catch (error) {
          if (error instanceof KnowledgeError) {
            if (error.upstream) discardBody(error.upstream)
            if (error.status === 404) return false
          }
          throw error
        }
      })())
      return coverage.get(key)!
    }
    // Keep each pilot's live validation in an independent urlset.
    const largestUnshardedCensus = 35
    const targetGroups = new Map<string, typeof all>()
    const details = all.filter(({ page }) => 'work' in page)
    if (details.length > largestUnshardedCensus) {
      targetGroups.set('', all.filter(({ page }) => !('work' in page)))
      for (const entry of details) {
        const { page } = entry
        if (!('work' in page)) continue
        const group = targetGroups.get(page.work) ?? []
        group.push(entry)
        targetGroups.set(page.work, group)
      }
    } else targetGroups.set('', all)
    const sitemapPath = (language: PublishedLocale, work = '') => '/' + language +
      (work ? '/sitemaps/' + work : '/sitemap') + '.xml'
    async function validated(entries: typeof all, language: PublishedLocale) {
      const result: typeof all = []
      for (let offset = 0; offset < entries.length; offset += 3) {
        const chunk = entries.slice(offset, offset + 3)
        const matches = await Promise.all(chunk.map(entry => eligible(entry, language)))
        result.push(...chunk.filter((_, index) => matches[index]))
      }
      return result
    }
    async function nonempty(entries: typeof all, language: PublishedLocale) {
      const overview = entries.find(entry => entry.page.kind === 'work')
      if (overview && await eligible(overview, language)) return true
      for (const entry of entries) {
        if (entry !== overview && await eligible(entry, language)) return true
      }
      return false
    }
    const rows: string[] = []
    const root = locale ? 'urlset' : 'sitemapindex'
    if (locale) {
      if (shard && (locale === 'zh' || !targetGroups.has(shard))) return new Response(null, { status: 404 })
      const valid = locale === 'zh' ? all : await validated(targetGroups.get(shard ?? '') ?? [], locale)
      for (const { page, lastmod } of valid) rows.push(`  <url><loc>${siteOrigin + pageHref(page, locale)}</loc>${lastmod ? `<lastmod>${lastmod}</lastmod>` : ''}</url>`)
    } else {
      if (all.length) rows.push(`  <sitemap><loc>${siteOrigin}/zh/sitemap.xml</loc></sitemap>`)
      for (const { id } of targets) {
        for (const [work, group] of targetGroups) {
          if (await nonempty(group, id)) rows.push(`  <sitemap><loc>${siteOrigin + sitemapPath(id, work)}</loc></sitemap>`)
        }
      }
    }
    return new Response(`<?xml version="1.0" encoding="UTF-8"?>
<${root} xmlns="${sitemapNamespace}">
${rows.join('\n')}
</${root}>
`,
      { headers: translations ? { ...sitemapHeaders, 'Cache-Control': 'no-cache, must-revalidate' } : sitemapHeaders })

  } catch (error) {
    if (error instanceof SitemapBudgetExceeded) console.warn('localized-sitemap', {
      reason: 'external-subrequest-budget', budget, externalFetches, locale: locale ?? 'root', shard,
    })
    return unavailable()
  }
}
