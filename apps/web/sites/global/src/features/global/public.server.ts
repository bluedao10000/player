import { readRoleplayStatus, roleplayLandingCopy } from '../seo/roleplay-landing.server'
import discoverCss from '../worlds/discover.css?raw'
import roleplayStyle from '../worlds/episode-roleplay.css?raw'
import weeklyStyle from '../worlds/weekly-updates.css?raw'
import { renderWeeklyUpdates } from '../worlds/weekly-html.server'
import { parseWeeklyFollows, readWeeklyWatches, weeklyFollowsAction, weeklyUpdates, weeklyWatchesAction } from '../worlds/weekly-updates'
import { arrangeDiscoverHome } from '../worlds/discover'
import designTokens from '../post/tokens.css?raw'
import componentsCss from '../../components/ui.css?raw'
import accountCss from './account.css?raw'
import {
  discoveryCatalog,
  getWorld,
  KnowledgeError,
  sitemapEntries,
  worldChapter,
  worldCharacter,
  worldScene,
} from '@anime/global-shared/knowledge'
import { defaultLocale, translate as t } from './locale'
import { globalHome, globalSitemap, localizedPath, localizedWorld } from './paths'
import { escape } from './markup'
import { globalRoleplay, globalRoleplayPrefix, globalRoleplayScriptPath, globalWeeklyFollowsPath } from './roleplay.server'
import { imageUrl } from '../../lib/images'
import { globalSettings, type GlobalSettings } from './site.server'

function image(settings: GlobalSettings, reference?: string | null, featured = false, className = featured ? 'featured-art' : 'card-art') {
  const published = imageUrl(reference)
  if (!published) return ''
  let src = published
  if (!published.startsWith('/')) {
    const { pathname, search } = new URL(published)
    src = (settings.imageOrigin ?? '') + pathname + search
  }
  return `<img class="${className}" src="${escape(src)}" alt="" ${featured ? 'fetchpriority="high"' : 'loading="lazy"'} decoding="async" referrerpolicy="no-referrer">`
}

function discoverLayout(settings: GlobalSettings, items: Awaited<ReturnType<typeof discoveryCatalog>>['items']) {
  const page = arrangeDiscoverHome(items.filter(item => localizedPath(item.href)).map(item => ({
    ...item, edition_label: item.edition_label ?? '', intro: item.intro ?? '',
    chapters: item.chapters ?? [], characters: item.characters ?? [],
  })))
  const [lead, ...other] = page.featured
  if (!lead) return `<section class="folio-feature"><article class="folio-lead"><div class="folio-copy">
    <h2>${t('discover')}</h2><p>${t('empty')}</p></div></article></section>`
  const card = (item: { href: string; title: string; image?: string | null }, kind: string) => {
    const href = localizedPath(item.href)
    return href ? `<a class="${kind}" href="${href}">${image(settings, item.image, false, kind === 'folio-companion' ? 'folio-art' : 'card-art')}<div><strong>${escape(item.title)}</strong></div></a>` : ''
  }
  const shelf = (title: string, entries: Parameters<typeof card>[0][], layout: string, kind: string) => {
    const content = entries.map(item => card(item, kind)).join('')
    return content ? `<section class="folio-section"><h2>${title}</h2><div class="${layout}">${content}</div></section>` : ''
  }
  return `<section class="folio-feature" aria-label="Featured works"><article class="folio-lead">
    ${image(settings, lead.image, true, 'folio-art')}<div class="folio-copy"><small>Featured work</small>
    <h2><a href="${localizedPath(lead.href)}">${escape(lead.title)}</a></h2>
    ${source(paragraph(lead.intro))}<a class="ui-btn" data-variant="primary" data-size="md" href="${localizedPath(lead.href)}">Explore work</a>
    </div></article>${other.length ? `<div class="folio-companions">${other.map(item => card(item, 'folio-companion')).join('')}</div>` : ''}</section>
    ${shelf('Explore works', page.covers, 'folio-strip', 'folio-tile')}
    ${shelf('Meet the characters', page.portraits, 'folio-strip', 'folio-person')}
    ${shelf('Read an episode', page.stories, 'folio-chapters', 'folio-chapter')}
    ${shelf('Explore scenes', page.scenes, 'folio-scenes', '')}`
}

function links(settings: GlobalSettings, title: string | undefined, entries: { href: string; title: string; image?: string | null }[]) {
  const items = entries.flatMap(entry => {
    const path = localizedPath(entry.href)
    return path ? [`<li><a href="${path}">${image(settings, entry.image)}${escape(entry.title)}</a></li>`] : []
  })
  return items.length ? `<section>${title ? `<h2>${escape(title)}</h2>` : ''}<ul>${items.join('')}</ul></section>` : ''
}

function source(content: string, status?: 'complete' | 'partial' | 'untranslated') {
  if (status === 'complete') return content
  if (status === 'partial') return content ? '<p class="source-note">Some text is shown in its original language.</p>' + content : ''
  return content ? `<p class="source-note">${t('source')}</p><div lang="">${content}</div>` : ''
}

function paragraph(text: string | null | undefined) {
  return text ? `<p>${escape(text)}</p>` : ''
}

export function globalPage(path: string, heading: string, body: string, status = 200, parent?: { path: string; title: string }, index = status === 200) {
  return renderGlobalPage(globalSettings(), path, heading, body, status, parent, index)
}

export function renderGlobalPage(settings: GlobalSettings, path: string, heading: string, body: string, status = 200, parent?: { path: string; title: string }, index = status === 200) {
  const title = escape(`${heading} · ${t('brand')}`)
  const origin = settings.siteOrigin
  const canonical = origin + path
  const crumbs = [
    { path: globalHome, title: t('brand') },
    ...(parent ? [parent] : []),
    { path, title: heading },
  ]
  const graph = JSON.stringify({
    '@context': 'https://schema.org',
    '@type': path === globalHome ? 'WebSite' : 'BreadcrumbList',
    ...(path === globalHome ? { name: t('brand'), url: canonical } : {
      itemListElement: crumbs.map((item, index) => ({
        '@type': 'ListItem', position: index + 1, name: item.title, item: origin + item.path,
      })),
    }),
  }).replace(/</g, '\\u003c')
  const seo = index ? `
<link rel="canonical" href="${canonical}">
<link rel="alternate" hreflang="${defaultLocale}" href="${canonical}">
<meta property="og:type" content="website">
<meta property="og:title" content="${title}">
<meta property="og:description" content="${t('summary')}">
<meta property="og:url" content="${canonical}">
<meta name="twitter:card" content="summary">
<meta name="twitter:title" content="${title}">
<meta name="twitter:description" content="${t('summary')}">
<script type="application/ld+json">${graph}</script>` : '<meta name="robots" content="noindex">'
  return new Response(`<!doctype html>
<html lang="${defaultLocale}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title><meta name="description" content="${t('summary')}">${seo}
<style>
${(path === globalHome || path === globalHome + 'account') ? designTokens + componentsCss : ''}
:root{color-scheme:dark;font:100%/1.65 system-ui;background:#0e1020;color:#f4f2ff}
body{margin:0;background:radial-gradient(ellipse at top,#252343,transparent 36rem);min-height:100vh}
header,main{max-width:58rem;margin:auto;padding:1rem clamp(1rem,5vw,3rem)}
header{display:flex;justify-content:space-between;gap:1rem;border-bottom:1px solid #34314f} header a{font-weight:700}
h1{font-size:clamp(2rem,7vw,4rem);line-height:1.08;margin:1.25rem 0;overflow-wrap:anywhere}
h2{font-size:1.2rem} a{color:#d6c8ff;text-underline-offset:.18em} a:focus-visible{outline:2px solid #fff;outline-offset:.2rem}
section,aside,form{margin:2rem 0}
input,select,button{font:inherit;margin-inline:.4rem;padding:.35rem;border-radius:.3rem}
form label{display:block} form input:not([type=hidden]){display:block;margin:.25rem 0 1rem;max-width:100%} form button{margin-block:.4rem}
figure{margin:1.5rem 0} figure svg{width:180px;height:auto;margin-bottom:.25rem}
ul{list-style:none;padding:0;display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,14rem),1fr));gap:.65rem}
li a{display:block;padding:.8rem 1rem;border:1px solid #3b365b;border-radius:.65rem;background:#1b1a31;overflow-wrap:anywhere}
.featured-art,.card-art{display:block;width:100%;aspect-ratio:16/9;object-fit:cover;border-radius:.5rem;background:#252343}.featured-art{max-height:24rem}.card-art{margin-bottom:.65rem}
.source-note{color:#bcb8d5} main p{max-width:68ch;white-space:pre-line;overflow-wrap:anywhere} li{overflow-wrap:anywhere}
 ${path === globalHome + 'account' ? accountCss : ''}
${!index && body.includes('data-episode-roleplay') ? roleplayStyle : ''}
${path === globalHome ? discoverCss + weeklyStyle + `body{background:var(--page);font-family:var(--font);color:var(--text)}
header, main{max-width:var(--max-width)} .folio-art{object-fit:cover}
.folio-copy h2{font-size:clamp(2rem,5vw,3.5rem);margin:var(--s3) 0}
.folio-copy a,.folio-companions a,.folio-section a{text-decoration:none}
.folio-section a{min-width:0}.folio-section img.card-art{object-fit:cover}
.folio-copy .ui-btn{margin-top:var(--s3)}` : ''}
</style></head>
<body><header><a href="${globalHome}">${t('brand')}</a>${settings.globalOnly && settings.globalReader ? `<a href="${globalHome}account">${t('account')}</a>` : ''}</header>
<main>${parent ? `<nav aria-label="Breadcrumb"><a href="${parent.path}">${escape(parent.title)}</a></nav>` : ''}
<h1>${escape(heading)}</h1>${body}</main></body></html>`, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Language': defaultLocale,
      'Cache-Control': index ? 'public, max-age=60' : 'no-store',
      ...(status === 503 ? { 'Retry-After': '60' } : {}),
    },
  })
}

async function sitemap(settings: GlobalSettings) {
  const { items } = await sitemapEntries(settings.contentOrigin)
  const paths = new Set([globalHome])
  for (const item of items) {
    const path = localizedPath(item.href)
    if (path) paths.add(path)
  }
  const origin = settings.siteOrigin
  const itemsXml = [...paths].map(path => `<url><loc>${origin + path}</loc></url>`).join('\n')
  return new Response(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${itemsXml}\n</urlset>\n`, {
    headers: { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'public, max-age=300' },
  })
}

async function standaloneWeeklyRequest(settings: GlobalSettings, token: string, action: string, readerId?: string) {
  const url = new URL('/api/v1/global-reader/' + action, settings.businessOrigin)
  const response = await fetch(url, {
    headers: { Authorization: 'Bearer ' + token, ...(readerId ? { 'X-Reader-ID': readerId } : {}) }, cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(2500),
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error('Weekly data unavailable')
  }
  return response.json()
}

export async function globalPublic(request: Request, settings = globalSettings()) {
  const url = new URL(request.url)
  const requestPath = url.pathname
  const path = requestPath === globalHome.slice(0, -1) ? globalHome : requestPath
  try {
    if (requestPath !== path || (path.endsWith('/') && localizedWorld(path.slice(0, -1)))) {
      return new Response(null, { status: 308, headers: { Location: (requestPath !== path ? path : path.slice(0, -1)) + url.search } })
    }
    if (path === globalSitemap) return await sitemap(settings)
    if (path === globalHome) {
      const [{ items }, updates] = await Promise.all([
        discoveryCatalog(settings.contentOrigin), weeklyUpdates('global', settings.businessOrigin),
      ])
      const token = settings.globalReader && request.headers.get('cookie')?.match(/(?:^|;\s*)__Host-folio_global_reader=([a-f0-9]{64})(?:;|$)/)?.[1]
      const reader = token && updates?.length ? await (async () => {
        const session = await standaloneWeeklyRequest(settings, token, 'session').catch(() => null)
        const id = typeof session?.id === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(session.id)
          ? session.id : undefined
        if (!id) return { followsFailed: true, progressFailed: true }
        const [watchResult, followResult] = await Promise.allSettled([
          readWeeklyWatches(updates, query => standaloneWeeklyRequest(settings, token, weeklyWatchesAction + '?' + query, id)),
          standaloneWeeklyRequest(settings, token, weeklyFollowsAction, id),
        ])
        const follows = followResult.status === 'fulfilled' ? parseWeeklyFollows(followResult.value) : undefined
        return {
          follows, followsFailed: !follows, followPath: globalWeeklyFollowsPath, id,
          progress: watchResult.status === 'fulfilled' ? watchResult.value : undefined,
          progressFailed: watchResult.status === 'rejected',
        }
      })() : undefined
      const response = renderGlobalPage(settings, path, t('discover'),
        renderWeeklyUpdates(updates, defaultLocale, true, reader) + discoverLayout(settings, items) +
        `<script type="module" src="${globalRoleplayScriptPath}"></script>`)
      if (settings.globalReader) {
        response.headers.set('Vary', 'Cookie')
        if (token) response.headers.set('Cache-Control', 'private, no-store')
      }
      return response
    }
    const alias = localizedPath(path)
    if (alias) return new Response(null, { status: 308, headers: { Location: alias + url.search } })
    const entity = localizedWorld(path)
    if (!entity) return renderGlobalPage(settings, path, t('missing'), '', 404)
    const { work, kind, slug } = entity
    const parentPath = globalHome + 'anime/' + work
    if (!kind) {
      const overview = await getWorld(work, settings.contentOrigin, 'en')
      return renderGlobalPage(settings, path, overview.work.title,
        image(settings, overview.work.hero_asset_key, true) +
        source(paragraph(overview.reader_intro?.premise || overview.work.intro) + paragraph(overview.reader_intro?.setting || overview.world_setting), overview.translation_status) +
        links(settings, t('characters'), overview.characters.map(c => ({ href: c.href, title: c.name, image: c.portrait }))) +
        links(settings, t('chapters'), overview.chapters ?? []) + links(settings, t('scenes'), overview.scenes))
    }
    if (kind === 'character') {
      const detail = await worldCharacter(work, slug, settings.contentOrigin, 'en')
      return renderGlobalPage(settings, path, detail.character.name,
        image(settings, detail.character.portrait, true) + source(paragraph(detail.intro ?? detail.character.role), detail.translation_status) + links(settings, t('appearances'), detail.appearances),
        200, { path: parentPath, title: detail.work.title })
    }
    if (kind === 'chapter') {
      if (url.searchParams.get('roleplay') === '1') {
        const copy = roleplayLandingCopy.en
        const target = work + '/' + slug
        const status = await readRoleplayStatus(() => globalRoleplay(new Request(url, { signal: request.signal }), target + '/status', settings), work, slug)
        const description = status ? copy.episode(status.episode) + ' — ' + copy[status.status] : copy.unavailable
        return renderGlobalPage(settings, path, status?.title || copy.heading,
          `<section id="episode-roleplay" class="episode-roleplay" data-episode-roleplay="${globalRoleplayPrefix + target}"><p data-episode-status>${escape(description)}</p>
<noscript><p>${escape(copy.javascript)}</p></noscript><a href="${globalHome}">${escape(copy.back)}</a></section>
<script type="module" src="${globalRoleplayScriptPath}"></script>`, 200, undefined, false)
      }
      const detail = await worldChapter(work, slug, settings.contentOrigin, 'en')
      const passages = detail.reader_passages?.length ? detail.reader_passages : detail.blocks
      const blocks = passages.map(block => {
        const ids = [...new Set([`reading-${block.key}`, ...block.anchors])]
          .filter(anchor => /^(?:passage|reading)-[a-z0-9_-]+$/.test(anchor))
          .map(anchor => `<span id="${anchor}"></span>`).join('')
        return ids + paragraph(block.text)
      }).join('')
      return renderGlobalPage(settings, path, detail.chapter.title, `<p id="episode-roleplay"><a href="${path}?roleplay=1#episode-roleplay">Talk after watching</a></p>` +
        source(blocks || paragraph(detail.chapter.intro), detail.translation_status) + links(settings, t('scenes'), detail.scenes),
        200, { path: parentPath, title: detail.work.title })
    }
    const detail = await worldScene(work, slug, settings.contentOrigin, 'en')
    const chapterPath = localizedPath(detail.chapter.href)
    const anchor = detail.return_to?.href.split('#')[1]
    const returnPath = chapterPath && anchor && /^passage-[a-z0-9-]+$/.test(anchor)
      ? chapterPath + '#' + anchor : chapterPath
    return renderGlobalPage(settings, path, detail.scene.title, image(settings, detail.scene.image, true) + source(paragraph(detail.scene.text), detail.translation_status) +
      (returnPath ? `<p><a href="${returnPath}">${t('chapter')}</a></p>` : '') +
      links(settings, t('characters'), detail.scene_cast.map(c => ({ href: c.href, title: c.name, image: c.portrait }))),
      200, { path: parentPath, title: detail.work.title })
  } catch (error) {
    if (error instanceof KnowledgeError && error.status === 404) return renderGlobalPage(settings, path, t('missing'), '', 404)
    console.error('Global catalog read failed', error)
    return new Response(t('unavailable') + '\n', {
      status: 503, headers: { 'Cache-Control': 'no-store', 'Retry-After': '60', 'Content-Type': 'text/plain; charset=utf-8' },
    })
  }
}
