import {
  getWorld,
  worldChapter,
  worldCharacter,
  worldScene,
  KnowledgeError,
} from '@anime/shared/knowledge'
import { chapterReading } from '../reader/chapter-reading'
import { getStoryGuide } from '../worlds/work-chat-data'
import {
  discoverDirectory,
  discoverySearch,
  discoverHome,
} from '../worlds/discover'
import { chapterHead, characterHead, sceneHead, workHead } from './world'
import { publicDetail } from './public-path'
import { siteOrigin, siteTitle } from '../../site'
import skeletonStyle from './landing-skeleton.css?raw'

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

function skeleton(path: string) {
  const primary = '<div class="folio-loading-lead"><i></i><i></i><i></i></div>'
  const home = `<div class="folio-loading-feature">${primary}
<div class="folio-loading-companions"><div></div><div></div></div></div>
<div class="folio-loading-strip"><i></i><div>${'<span></span>'.repeat(6)}</div></div>`
  const detail = '<div class="folio-loading-detail"><i></i><i></i><i></i><i></i></div>'
  return `<div class="folio-loading" role="status" aria-label="页面加载中">
<div class="folio-loading-header" aria-hidden="true"><div class="folio-loading-wrap"><i></i><i></i><i></i></div></div>
<div class="folio-loading-wrap" aria-hidden="true">${path === '/' ? home : detail}</div></div>`
}

function documentPage(
  path: string,
  title: string,
  description: string,
  cards: Card[],
  head?: Head,
  body = '',
  home?: Awaited<ReturnType<typeof discoverHome>>,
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
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title data-landing>${escape(head?.meta.find((m) => m.title)?.title || (path === '/' ? title : siteTitle(title)))}</title>
<meta data-landing name="description" content="${escape(description || title)}">
<link data-landing rel="canonical" href="${siteOrigin + path}">
${openGraph}
${graph ? '<script data-landing type="application/ld+json">' + JSON.stringify(graph).replace(/</g, '\\u003c') + '</script>' : ''}
${home ? '<script data-landing id="folio-home-data" type="application/json">' + JSON.stringify(home).replace(/</g, '\\u003c') + '</script>' : ''}
<style>${skeletonStyle}</style>
<noscript><style>.folio-loading{display:none}.folio-loading~.folio-landing-content{display:block}</style></noscript>
<!--# include virtual="/folio-assets.html" --></head><body><div id="app">
${skeleton(path)}
<main class="wrap folio-landing-content">
<h1>${escape(title)}</h1><p>${escape(description)}</p>${body}
<nav>${links.map((c) => `<p><a href="${escape(c.href)}">${escape(c.title)}</a></p>`).join('')}</nav>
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
        'Folio 时光 · 二次元作品世界',
        '发现动画与原创作品，翻开角色图鉴，阅读每部作品的故事和场景。',
        [
          ...home.featured,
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
        '',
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
          works: '按名称或版本查找作品世界。',
          characters: '认识角色，找到他们出场的章节。',
          stories: '按作品浏览公开章节、短篇与分集故事。',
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
      const p = await worldChapter(work, content)
      if (p.chapter.href !== path) return alias(p.chapter.href, url)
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
        body,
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
    const { opening } = getStoryGuide(p)
    const premise = p.reader_intro?.premise || p.work.intro
    const setting = p.reader_intro?.setting || p.world_setting
    return documentPage(
      path,
      p.work.title,
      premise,
      [
        ...people(p.characters),
        ...p.storylines.flatMap((s) => s.chapters),
        ...p.scenes,
      ],
      workHead(p),
      (opening.text && opening.text !== premise ? `<section><h2>${escape(opening.title)}</h2><p>${escape(opening.text)}</p></section>` : '') +
        (setting ? `<details id="world-setting"><summary>故事背景</summary><p>${escape(setting)}</p></details>` : ''),
    )
  } catch (error) {
    const missing = error instanceof KnowledgeError && error.status === 404
    return new Response(missing ? '未找到公开页面' : '公开内容暂时无法载入', {
      status: missing ? 404 : 503,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
        ...(missing ? {} : { 'Retry-After': '60' }),
      },
    })
  }
}
