import {
  getWorld,
  worldChapter,
  worldCharacter,
  worldScene,
  serverKnowledgeApiUrl,
  KnowledgeError,
  type WorldOverview,
  type SceneDetail,
} from '@anime/shared/knowledge'
import { explorationSessionId } from '@anime/shared/exploration'
import { chapterReading } from '../reader/chapter-reading'
import { workOpening, workSelection, matchesWorkScene, overviewHero, type WorkSelection } from '../worlds/work-selection'
import { readableChapters, scopeOf } from '../worlds/work-chat-data'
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
import { readRoleplayStatus, roleplayLandingCopy } from './roleplay-landing.server'
import { homeAgentEntry, homeChatHref, latestEpisodeImage } from '../worlds/home-agent'
import { latestRevision, staleLatestEpisode } from '../worlds/latest-updates'
import homeAgentStyle from '../worlds/home-agent.css?raw'
import weeklyStyle from '../worlds/weekly-updates.css?raw'
import { weeklyLabels } from '../worlds/weekly-labels'
import { weeklyChapterHref, weeklyLocalTime, weeklyRows, type WeeklyUpdate } from '../worlds/weekly-updates'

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
  stories: '故事书库',
}
type Head = ReturnType<typeof chapterHead>

// The static gateway also serves readers with JavaScript disabled. Use the
// published opening only; later scenes stay behind intentional navigation.
function publicWorkBody(world: WorldOverview, selected: WorkSelection, detail?: SceneDetail) {
  const { work } = world
  const chapters = readableChapters(world)
  const opening = workOpening(world)
  const chapter = selected.chapter ?? opening.chapter ?? chapters[0]
  const featured = selected.scene ?? (selected.chapter ? undefined : opening.scene)
  const scene = featured && publicDetail.test(featured.href) ? featured : undefined
  const hero = imageUrl(overviewHero(world, opening.scene))
  const sceneImage = imageUrl(scene?.image)
  const setting = world.reader_intro?.setting || world.world_setting
  const range = scopeOf(world, chapters.length)
  const meta = [work.edition_label, range].filter(Boolean).map(escape).join(' · ')
  const banner = hero ? `<noscript><img class="folio-static-hero" src="${escape(imageVariant(hero, 1200))}" width="1200" height="500" alt=""></noscript>` : ''
  const first = chapter && publicDetail.test(chapter.href) ? `<section><h2>${escape(chapter.title)}</h2>${(selected.chapter || opening.chapter) && chapter.intro ? `<p>${escape(chapter.intro)}</p>` : ''}<a href="${escape(chapter.href)}">开始阅读</a></section>` : ''
  let slice = ''
  if (scene) {
    const caption = [scene.image_caption, scene.image_credit].filter(Boolean).join(' · ')
    const figure = sceneImage && sceneImage !== hero ? `<noscript><figure><img src="${escape(imageVariant(sceneImage, 640))}" loading="lazy" width="640" height="360" alt="${escape(scene.image_caption || scene.place)}">${caption ? `<figcaption>${escape(caption)}</figcaption>` : ''}</figure></noscript>` : ''
    slice = `<section><h2>${selected.scene ? '当前场景' : '开场场景'}</h2><a href="${escape(scene.href)}">${figure}${escape(scene.title)}</a><p>${escape(scene.place)}</p>${detail?.scene.text ? `<p>${escape(detail.scene.text)}</p>` : ''}</section>`
  }
  function directory(label: string, entries: Card[]) {
    const links = entries.filter(c => publicDetail.test(c.href)).map(c => `<li><a href="${escape(c.href)}">${escape(c.title)}</a></li>`).join('')
    return links ? `<details><summary>${label}</summary><ul>${links}</ul></details>` : ''
  }
  return `<div class="folio-static-world">${meta ? `<p>${meta}</p>` : ''}${banner}${first}${slice}
${setting ? `<section id="world-setting"><h2>故事背景</h2><p>${escape(setting)}</p></section>` : ''}
${directory('章节目录', chapters)}${directory('角色图鉴', people(world.characters))}${directory('更多场景', world.scenes.filter(s => s.href !== scene?.href))}
</div>`
}

function skeleton() {
  const detail = '<div class="folio-loading-detail"><i></i><i></i><i></i><i></i></div>'
  return `<div class="folio-loading" role="status" aria-label="页面加载中">
<div class="folio-loading-header" aria-hidden="true"><div class="folio-loading-wrap"><i></i><i></i><i></i></div></div>
<div class="folio-loading-wrap" aria-hidden="true">${detail}</div></div>`
}

function weeklyBody(items: WeeklyUpdate[] | null) {
  const rows = items && weeklyRows(items)
  const content = rows?.length ? `<ul class="folio-weekly-list">${rows.map(item => {
    const time = item.airedAt ? `<time datetime="${escape(item.airedAt)}">${escape(weeklyLocalTime(item.airedAt, 'zh-CN', 'Asia/Shanghai'))}</time>` : ''
    return `<li><a class="folio-weekly-row" href="${escape(weeklyChapterHref(item))}">
<strong>${escape(item.workName)}</strong><span>${weeklyLabels.episode(item.episode)}</span><span>${weeklyLabels[item.status]}</span>${time}</a></li>`
  }).join('')}</ul>` : `<p>${items ? weeklyLabels.empty : weeklyLabels.failed}</p>`
  return `<section class="folio-weekly-updates" aria-labelledby="weekly-updates-heading"><h2 id="weekly-updates-heading">${weeklyLabels.title}</h2>${content}</section>`
}

function homeAgentBody(home: Awaited<ReturnType<typeof discoverHome>>) {
  const agent = homeAgentEntry(home)
  const hasLatest = Boolean(home.latest?.length)
  const cover = imageUrl(agent.image)
  return `<section class="folio-agent" aria-labelledby="home-agent-heading"${hasLatest ? ' data-latest="true"' : ''}>
<div class="folio-agent-art" aria-hidden="true"></div>
${cover ? `<div class="folio-agent-cover" aria-hidden="true"><img alt="" src="${escape(imageVariant(cover, 800))}" fetchpriority="high"></div>` : ''}<div class="folio-agent-copy">
<p class="folio-agent-label">${hasLatest ? '' : 'Folio Agent · '}${escape(agent.label)}</p>
<h1 id="home-agent-heading">${escape(agent.heading)}<span>${escape(agent.accent)}</span></h1>
${agent.description ? `<p class="folio-agent-description">${escape(agent.description)}</p>` : ''}
${agent.context ? `<p class="folio-agent-context" id="home-agent-context">${escape(agent.context)}</p>` : ''}
<a class="folio-agent-action" href="${escape(agent.href)}"${agent.context ? ' aria-describedby="home-agent-context"' : ''}>${escape(agent.action)}</a>
</div></section>`
}

function homeSections(home: Awaited<ReturnType<typeof discoverHome>>) {
  const shelf = home.latest?.slice(1) ?? []
  const latest = shelf.length ? `<section class="folio-latest" aria-labelledby="latest-updates-heading"><h2 id="latest-updates-heading">最新可聊</h2>
<ul class="folio-latest-list">${shelf.map(item => {
    const cover = imageUrl(latestEpisodeImage(item, home))
    const image = cover ? `<img alt="" loading="lazy" src="${escape(imageVariant(cover, 360))}">` : ''
    return `<li><a class="folio-latest-card" href="${escape(homeChatHref(item, home))}"><div class="folio-latest-cover">${image}</div>
<strong>${escape(item.workName)}</strong><span>${weeklyLabels.episode(item.episode)}</span></a></li>`
  }).join('')}</ul></section>` : ''
  const featured = home.featured.length ? `<section aria-labelledby="featured-heading"><h2 id="featured-heading">精选作品</h2><ul>${home.featured
    .filter(work => publicDetail.test(work.href)).map(work => `<li><a href="${escape(work.href)}">${escape(work.title)}</a></li>`).join('')}</ul></section>` : ''
  return latest + featured + weeklyBody(home.weekly)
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
      /^\/(works|characters|stories)$/.test(c.href) ||
      (c.href.includes('#') &&
        publicDetail.test(c.href.split('#')[0]) &&
        /#passage-[a-z0-9-]+$/.test(c.href)),
  )
  const homeMast = home ? `<header class="folio-landing-mast"><a href="/">
<img src="${escape(brandMark)}" width="34" height="34" alt="">${escape(siteName)}</a></header>` : ''
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#0b0e1a">
<title data-landing>${escape(head?.meta.find((m) => m.title)?.title || (path === '/' ? title : siteTitle(title)))}</title>
<meta data-landing name="description" content="${escape(description || title)}">
<link data-landing rel="canonical" href="${siteOrigin + path}">
${openGraph}
${graph ? '<script data-landing type="application/ld+json">' + JSON.stringify(graph).replace(/</g, '\\u003c') + '</script>' : ''}
${home ? '<script data-landing id="folio-home-data" type="application/json">' + JSON.stringify(home).replace(/</g, '\\u003c') + '</script>' : ''}
<style>${skeletonStyle}${home ? homeAgentStyle : ''}${home ? weeklyStyle : ''}</style>
<noscript><style>.folio-loading{display:none}.folio-loading~.folio-landing-content{display:block}</style></noscript>
<!--# include virtual="/folio-assets.html" --></head><body><div id="app">
${showLoading && !home ? skeleton() : ''}${homeMast}
<main class="wrap folio-landing-content${home ? ' folio-landing-home' : ''}">
${home ? homeAgentBody(home) : `<h1>${escape(title)}</h1><p>${escape(description)}</p>`}${body}
${links.length ? `<nav>${links.map(c => `<p><a href="${escape(c.href)}">${escape(c.title)}</a></p>`).join('')}</nav>` : ''}
</main></div>
<script>setTimeout(() => document.querySelector('#app > .folio-loading')?.remove(), 15000)</script>
</body></html>`
  return new Response(html, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-cache, must-revalidate',
    },
  })
}

const alias = (href: string, url: URL) => {
  if (!publicDetail.test(href)) throw new Error('Invalid published address')
  return new Response(null, {
    status: 308,
    headers: { Location: href + url.search },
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
          ...home.stories,
          ...home.scenes,
          ...Object.entries(directoryTitles).map(([key, title]) => ({
            href: '/' + key,
            title,
          })),
        ],
        undefined,
        homeSections(home),
        home,
      )
    }
    const kind = path.slice(1)
    if (kind === 'works' || kind === 'characters' || kind === 'stories') {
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
          works: '按作品名或版本查找番剧与原创作品，翻看角色档案和分集导读。',
          characters: '按角色或作品查找角色档案，顺着出场集数重温经典片段。',
          stories: '汇集各作品的分集导读与原创短篇，随时挑一篇接着读。',
        }[kind],
        groups.flatMap<Card>((g) =>
          kind === 'works'
            ? [g.work]
            : kind === 'stories'
              ? g.stories
              : g.portraits,
        ),
      )
    }
    if (!publicDetail.test(path)) throw new KnowledgeError(404)
    const [, root, slug, child, id] = path.split('/')
    const work = root === 'work' ? slug : 'tidepost'
    const content = root === 'work' ? id : slug
    if (root === 'story' || child === 'chapter') {
      if (url.searchParams.get('roleplay') === '1') {
        const copy = roleplayLandingCopy.zh
        const status = await readRoleplayStatus((work, chapter) => fetch(
          new URL('/api/v1/reader/roleplay/' + work + '/' + chapter + '/status', serverKnowledgeApiUrl()),
          { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(4500) },
        ), work, content)
        const expected = latestRevision(url.searchParams.get('latestRevision'))
        const stale = expected !== undefined && (status?.status !== 'aired' || status.revision !== expected)
        const description = stale ? staleLatestEpisode : status ? copy.episode(status.episode) + ' · ' + copy[status.status] : copy.unavailable
        const result = documentPage(path, (stale ? undefined : status?.title) || copy.heading, '',
          [], undefined, `<section id="episode-roleplay"><p>${escape(description)}</p>
${stale ? '' : `<noscript><p>${escape(copy.javascript)}</p></noscript>`}<a href="/">${stale ? '返回首页' : escape(copy.back)}</a></section>`, undefined, false)
        result.headers.set('X-Robots-Tag', 'noindex')
        return result
      }
      const p = await worldChapter(work, content)
      if (p.chapter.href !== path) return alias(p.chapter.href, url)
      if (p.guide) {
        const src = imageUrl(p.chapter.image)
        const ask = escape(p.work.href+'?explore=1&chapter='+p.chapter.slug)
        const questions = p.guide.questions.map(q => '<p><a href="'+ask+'&amp;prompt='+encodeURIComponent(q)+'">'+escape(q)+'</a></p>').join('')
        return documentPage(path,p.chapter.title,p.chapter.intro,[p.work],chapterHead(p),
          (src ? '<img width="800" style="max-width:100%;height:auto" alt="" src="'+escape(imageVariant(src,800))+'">' : '') +
          '<p><a href="'+ask+'">聊这集</a>　<a href="'+escape(path)+'?roleplay=1">找角色聊</a></p>'+questions+
          '<details><summary>剧情回顾 · 含本集剧透</summary>'+p.guide.recap.map(t=>'<p>'+escape(t)+'</p>').join('')+'</details>'+
          '<h2>'+escape(p.guide.motiveTitle)+'</h2><p>'+escape(p.guide.motive)+'</p>')
      }
      const read = chapterReading(p)
      const blocks =
        read.kind === 'research'
          ? [...read.paragraphs, ...read.blocks]
          : read.blocks
      const body = blocks
        .map(
          (b) =>
            b.anchors
              .slice(1)
              .map((a) => `<span id="${escape(a)}"></span>`)
              .join('') +
            `<p id="${escape(b.anchors[0] || 'reading-' + b.key)}">${escape(b.text)}</p>`,
        )
        .join('')
      return documentPage(
        path,
        p.chapter.title,
        p.chapter.intro,
        [p.work, ...p.scenes, ...(p.next_chapter ? [p.next_chapter] : [])],
        chapterHead(p),
        `<p id="episode-roleplay"><a href="${escape(path)}?roleplay=1#episode-roleplay">看完本集，和角色聊聊</a></p>` + body,
      )
    }
    if (root === 'character' || child === 'character') {
      const p = await worldCharacter(work, content)
      if (p.character.href !== path) return alias(p.character.href, url)
      return documentPage(
        path,
        p.character.name,
        p.intro || p.character.role,
        [p.work, ...p.appearances, ...p.scene_previews],
        characterHead(p),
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
          { href: p.return_to.href, title: '回到章节 · ' + p.chapter.title },
          ...people(p.scene_cast),
        ],
        sceneHead(p),
      )
    }
    const p = await getWorld(work)
    const search = url.searchParams
    const exploration = search.get('explore') === '1' || explorationSessionId(search.get('session'))
    const selected = exploration ? {} : workSelection(p, search)
    const { scene, chapter } = selected
    const detail = scene && await worldScene(work, scene.slug).catch(() => undefined)
    return documentPage(path, p.work.title, p.reader_intro?.premise || p.work.intro, [], workHead(p),
      publicWorkBody(p, selected, detail && matchesWorkScene(p.work, chapter, scene, detail) ? detail : undefined))
  } catch (error) {
    const missing = error instanceof KnowledgeError && error.status === 404
    return new Response(missing ? '没找到这一页。' : '这页暂时打不开，稍后再试。', {
      status: missing ? 404 : 503,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
        ...(missing ? {} : { 'Retry-After': '60' }),
      },
    })
  }
}
