import { IcpLink } from '../post/icp-link'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  getWorld,
  worldCharacter,
  worldScene,
  KnowledgeError,
  type WorldOverview,
} from '@anime/shared/knowledge'
import { overviewHero, workHook } from '../worlds/work-selection'
import { readableChapters } from '../worlds/work-chat-data'
import { imageUrl, imageVariant } from '../../lib/images'
import { brandMark } from '../../lib/brand'
import {
  discoverDirectory,
  discoverySearch,
  discoverHome,
} from '../worlds/discover'
import { chapterHead, characterHead, sceneHead, workHead } from './world'
import { publicDetail } from './public-path'
import { siteName, siteOrigin, siteTitle } from '../../site'
import skeletonStyle from './landing-skeleton.css?raw'
import { roleplayLandingCopy } from './roleplay-landing.server'
import { characterRoleplayLinks, publicRoleplayStatus } from '../worlds/roleplay-status'
import { readRoleplayWorkContext } from '../worlds/episode-roleplay-context'
import { episodeRoleplayHref, episodeRoleplayRequested, episodeRoleplayTarget } from '../worlds/episode-roleplay-links'
import { HomeDiscovery } from '../worlds/home-discovery'
import homeAgentStyle from '../worlds/home-agent.css?raw'
import weeklyStyle from '../worlds/weekly-updates.css?raw'

const escape = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        c
      ]!,
  )
type Card = { href: string; title: string }
const people = (cards: { href: string; name: string }[]) =>
  cards.map((c) => ({ href: c.href, title: c.name }))
const directoryTitles = {
  works: '作品目录',
  characters: '角色图鉴',
}
type Head = ReturnType<typeof chapterHead>

function publicWorkBody(world: WorldOverview) {
  const { work } = world
  const chapters = readableChapters(world)
  if (work.format !== 'film') chapters.reverse()
  const hero = imageUrl(overviewHero(world))
  const banner = hero ? '<noscript><img class="folio-static-hero" src="' + escape(imageVariant(hero, 1200)) +
    '" width="1200" height="500" alt=""></noscript>' : ''
  function directory(label: string, entries: Card[]) {
    const links = entries.filter(c => publicDetail.test(c.href)).map(c =>
      '<li><a href="' + escape(c.href) + '">' + escape(c.title) + '</a></li>').join('')
    return links ? '<section><h2>' + label + '</h2><ul>' + links + '</ul></section>' : ''
  }
  return '<div class="folio-static-world">' + banner +
    '<a href="/work/' + escape(work.slug) + '?explore=1">我的对话</a>' +
    directory('本剧角色', people(world.characters)) + directory(work.format === 'film' ? '片段' : '分集', chapters) + '</div>'
}

function skeleton() {
  const detail = '<div class="folio-loading-detail"><i></i><i></i><i></i><i></i></div>'
  return `<div class="folio-loading" role="status" aria-label="页面加载中">
<div class="folio-loading-header" aria-hidden="true"><div class="folio-loading-wrap"><i></i><i></i><i></i></div></div>
<div class="folio-loading-wrap" aria-hidden="true">${detail}</div></div>`
}

function documentPage(
  path: string,
  title: string,
  description: string,
  cards: Card[],
  head?: Head,
  body = '',
  home?: Awaited<ReturnType<typeof discoverHome>>,
  showLoading = true,
) {
  const graph = head?.meta.find((m) => m['script:ld+json'])?.['script:ld+json']
  const openGraph = head?.meta.flatMap(m => m.property && m.content
    ? [`<meta data-landing property="${escape(m.property)}" content="${escape(m.content)}">`]
    : []).join('\n') ?? ''
  const links = cards.filter(
    (c) =>
      publicDetail.test(c.href) ||
      /^\/(works|characters)$/.test(c.href) ||
      (c.href.includes('#') &&
        publicDetail.test(c.href.split('#')[0]) &&
        /#passage-[a-z0-9-]+$/.test(c.href)),
  )
  const homeMast = home ? `<header class="folio-landing-mast"><a href="/">
<img src="${escape(brandMark)}" width="34" height="34" alt="">${escape(siteName)}</a></header>` : ''
  const content = home ? renderToStaticMarkup(createElement(HomeDiscovery, { page: home, updates: home, staticPage: true })) :
    `<h1>${escape(title)}</h1><p>${escape(description)}</p>${body}`
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="${home ? '#f4f6fa' : '#0b0e1a'}">
<title data-landing>${escape(head?.meta.find((m) => m.title)?.title || (path === '/' ? title : siteTitle(title)))}</title>
<meta data-landing name="description" content="${escape(description || title)}">
<link data-landing rel="canonical" href="${siteOrigin + path}">
${openGraph}
${graph ? '<script data-landing type="application/ld+json">' + JSON.stringify(graph).replace(/</g, '\\u003c') + '</script>' : ''}
<style>${skeletonStyle}${home ? homeAgentStyle : ''}${home ? weeklyStyle : ''}</style>
<noscript><style>.folio-loading{display:none}.folio-loading~.folio-landing-content{display:block}</style></noscript>
<!--# include virtual="/folio-assets.html" -->
${home ? '<script data-landing id="folio-home-data" type="application/json">' + JSON.stringify(home).replace(/</g, '\\u003c') + '</script>' : ''}
</head><body><div id="app">
${showLoading && !home ? skeleton() : ''}${homeMast}
<main class="wrap folio-landing-content${home ? ' folio-landing-home' : ''}">
${content}
${links.length ? `<nav class="folio-landing-links">${links.map(c => `<p><a href="${escape(c.href)}">${escape(c.title)}</a></p>`).join('')}</nav>` : ''}
</main>
<footer class="wrap foot"><div class="foot-links">${renderToStaticMarkup(createElement(IcpLink))}</div></footer>
</div>
<script>setTimeout(() => document.querySelector('#app > .folio-loading')?.remove(), 15000)</script>
</body></html>`
  return new Response(html, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-cache, must-revalidate',
    },
  })
}


function landingError(url: URL, path: string, missing: boolean) {
  const title = missing ? '没找到这一页。' : '这页暂时打不开。'
  const work = /^\/work\/[a-z0-9-]+/.exec(publicDetail.test(path) ? path : '')?.[0]
  const local = path === '/' || publicDetail.test(path) || /^\/(works|characters)$/.test(path)
  const retry = !missing && local ? `<a href="${escape(path + url.search)}">重试</a>` : ''
  const related = work && work !== path ? `<a href="${escape(work)}">查看作品</a>` : ''
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>${escape(siteTitle(title))}</title>
<style>html{color-scheme:dark;background:#0b0e1a;color:#f4efff;font:1rem system-ui,sans-serif}
main{width:min(40rem,92vw);margin:18vh auto}h1{font-size:clamp(1.5rem,5vw,2.5rem)}
nav{display:flex;flex-wrap:wrap;gap:.75rem}a{color:#e0ceff;border:1px solid #625875;padding:.65rem .9rem;border-radius:.55rem}
a:focus-visible{outline:2px solid #e0ceff;outline-offset:.2rem}</style></head>
<body><main><h1>${escape(title)}</h1><nav aria-label="浏览其他页面">${retry}${related}<a href="/works">浏览作品目录</a></nav></main></body></html>`
  return new Response(html, {
    status: missing ? 404 : 503,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex',
      ...(missing ? {} : { 'Retry-After': '60' }),
    },
  })
}

export async function landing(url: URL): Promise<Response> {
  const path = url.pathname.replace(/\/$/, '') || '/'
  try {
    if (path === '/') {
      const home = await discoverHome()
      return documentPage(
        '/',
        'Folio 时光 · 本周新番与角色对话',
        '看完本周更新，挑一幕意难平的剧情，找当时的角色聊聊。也可以回看线索，猜猜下一集会怎么走。',
        [
          ...home.covers,
          ...home.portraits,
          ...home.scenes,
          ...Object.entries(directoryTitles).map(([key, title]) => ({
            href: '/' + key,
            title,
          })),
        ],
        undefined,
        '',
        home,
      )
    }
    const kind = path.slice(1)
    if (kind === 'works' || kind === 'characters') {
      const { groups } = await discoverDirectory({
        data: {
          kind,
          ...discoverySearch(Object.fromEntries(url.searchParams)),
        },
      })
      return documentPage(
        path,
        directoryTitles[kind],
        {
          works: '查找番剧，选一集和角色聊聊，猜猜下一集的走向。',
          characters: '按角色或作品查找角色档案，顺着出场集数重温经典片段。',
        }[kind],
        groups.flatMap<Card>((g) =>
          kind === 'works'
            ? [...g.portraits, g.work]
            : g.portraits,
        ),
      )
    }
    if (!publicDetail.test(path)) throw new KnowledgeError(404)
    const [, , work, child, content] = path.split('/')
    if (child === 'chapter') {
      const targeted = episodeRoleplayRequested(url.searchParams.has('roleplay') ? url.searchParams.getAll('roleplay') : undefined,
        url.searchParams.has('roleScene') || url.searchParams.has('roleCharacter'))
      const target = targeted ? episodeRoleplayTarget(url.searchParams) : { kind: 'episode' as const, revision: undefined }
      const status = target.kind === 'invalid' ? undefined : await publicRoleplayStatus(work, content, 4500)
      if (targeted || status) {
        const copy = roleplayLandingCopy
        const scoped = target.kind === 'scene' || target.kind === 'character'
        const stale = status && scoped && (status.status !== 'aired' || status.revision !== target.revision)
        const oldRecommendation = status && target.kind === 'episode' && target.revision !== undefined && status.revision !== target.revision
        const context = status ? await readRoleplayWorkContext(work, content, status.episode) : undefined
        const description = target.kind === 'invalid' ? copy.invalid : stale ? copy.revised :
          status ? copy.episode(status.episode) + ' · ' + copy[status.status] : copy.unavailable
        const retry = !status && target.kind !== 'invalid' ? `　<a href="${escape(path + url.search)}#episode-roleplay">重试</a>` : ''
        const choices = stale || oldRecommendation ? `　<a href="${escape(episodeRoleplayHref(path))}">选择本集场景</a>` : ''
        const cover = context?.cover ? `<img alt="" width="80" height="112" src="${escape(context.cover)}" style="object-fit:cover;border-radius:.5rem">` : ''
        const earlier = context?.earlier.length ? `<p>此前各集　${context.earlier.map(item =>
          `<a href="${escape(item.href)}">${copy.episode(item.episode)}</a>`).join('　')}</p>` : ''
        const result = documentPage(path, context?.title || status?.workTitle || copy.heading, '',
          [], undefined, `<section id="episode-roleplay"><p>${escape(description)}</p>
${cover}${earlier}<noscript><p>${escape(copy.javascript)}</p></noscript>
<p><a href="/work/${escape(work)}">查看作品</a>${retry}${choices}</p></section>`, undefined, false)
        if (targeted || url.searchParams.has('explore')) result.headers.set('X-Robots-Tag', 'noindex')
        return result
      }
      const world = await getWorld(work)
      const chapter = readableChapters(world).find(item => item.slug === content && item.href === path)
      if (!chapter) throw new KnowledgeError(404)
      const title = world.work.title + ' · ' + (chapter.label || chapter.title)
      const result = documentPage(path, title, '剧情问答', [world.work], chapterHead({ work: world.work, chapter }),
        '<section id="exploration"><noscript>启用 JavaScript 后可以聊聊这一集。</noscript></section>')
      if (url.searchParams.has('explore') || url.searchParams.has('session')) result.headers.set('X-Robots-Tag', 'noindex')
      return result
    }
    if (child === 'character') {
      const p = await worldCharacter(work, content)
      if (p.character.href !== path) throw new KnowledgeError(404)
      const chats = await characterRoleplayLinks(work, p.character.slug, p.appearances)
      const roleplay = chats.length
        ? `<section><h2>和${escape(p.character.name)}聊聊</h2><ul>${chats.map(({ chapter, href }) =>
          `<li><a href="${escape(href)}">${escape(chapter.title)}</a></li>`).join('')}</ul></section>`
        : ''
      return documentPage(
        path,
        p.character.name,
        p.intro || p.character.role,
        [p.work, ...p.appearances, ...p.scene_previews],
        characterHead(p),
        roleplay,
      )
    }
    if (child === 'scene') {
      const p = await worldScene(work, content)
      return documentPage(
        path,
        p.scene.title,
        p.scene.text,
        [
          p.work,
          { href: p.chapter.href, title: '聊聊这一集 · ' + p.chapter.title },
          ...people(p.scene_cast),
        ],
        sceneHead(p),
      )
    }
    const p = await getWorld(work)
    return documentPage(path, p.work.title, workHook(p), [], workHead(p), publicWorkBody(p))
  } catch (error) {
    return landingError(url, path, error instanceof KnowledgeError && error.status === 404)
  }
}
