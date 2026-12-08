import { displayHref, originPath, sameReaderPage, type PageId } from '../global/paths'
import { messagesFor } from '../i18n/catalog'
import { domesticView, registry, type ReaderView } from '../i18n/registry'
import { rawQuery } from '../../lib/worker-http'
import { escapeHtml as escape, htmlLanguageForm, htmlMetadata } from './html.server'
import { pageMetadata, sourceCoverage, type Coverage } from './metadata'
import {
  getWorld,
  worldChapter,
  worldCharacter,
  worldScene,
  KnowledgeError,
  type WorldOverview,
  type SceneDetail,
} from '@anime/shared/knowledge'
import { explorationSessionId } from '@anime/shared/exploration'
import { chapterReading } from '../reader/chapter-reading'
import { workOpening, workSelection, matchesWorkScene, overviewHero, type WorkSelection } from '../worlds/work-selection'
import { readableChapters, scopeOf } from '../worlds/work-chat-data'
import { imageUrl, imageVariant } from '../../lib/images'
import {
  discoverDirectory,
  discoverySearch,
  discoverHome,
} from '../worlds/discover'
import { chapterHead, characterHead, sceneHead, workHead } from './world'
import { publicDetail } from './public-path'
import { siteOrigin, siteTitle } from '../../site'
import skeletonStyle from './landing-skeleton.css?raw'

type Card = { href: string; title: string }
const people = (cards: { href: string; name: string }[]) =>
  cards.map((c) => ({ href: c.href, title: c.name }))
type Head = ReturnType<typeof chapterHead>
type LandingOptions = {
  contentOrigin?: string
  loadAssetTags?: () => Promise<string>
  view?: ReaderView
  page?: PageId
  coverage?: Coverage
}

// The static gateway also serves readers with JavaScript disabled. Use the
// published opening only; later scenes stay behind intentional navigation.
function publicWorkBody(world: WorldOverview, selected: WorkSelection, detail: SceneDetail | undefined, view: ReaderView) {
  const { t } = messagesFor(view.locale)
  const href = (path: string) => escape(displayHref(path, view))
  const source = (value: string) => `<span lang="zh-CN" data-source-text>${escape(value)}</span>`
  const { work } = world
  const chapters = readableChapters(world)
  const opening = workOpening(world)
  const chapter = selected.chapter ?? opening.chapter ?? chapters[0]
  const featured = selected.scene ?? (selected.chapter ? undefined : opening.scene)
  const scene = featured && publicDetail.test(featured.href) ? featured : undefined
  const hero = imageUrl(overviewHero(world, opening.scene))
  const sceneImage = imageUrl(scene?.image)
  const setting = world.reader_intro?.setting || world.world_setting
  const range = scopeOf(world, chapters.length, view.locale)
  const meta = [work.edition_label && source(work.edition_label), range && escape(range)].filter(Boolean).join(' · ')
  const banner = hero ? `<noscript><img class="folio-static-hero" src="${escape(imageVariant(hero, 1200))}" width="1200" height="500" alt=""></noscript>` : ''
  const first = chapter && publicDetail.test(chapter.href) ? `<section><h2>${source(chapter.title)}</h2>${(selected.chapter || opening.chapter) && chapter.intro ? `<p>${source(chapter.intro)}</p>` : ''}<a href="${href(chapter.href)}">${t('landing.read')}</a></section>` : ''
  let slice = ''
  if (scene) {
    const caption = [scene.image_caption, scene.image_credit].filter(Boolean).join(' · ')
    const figure = sceneImage && sceneImage !== hero ? `<noscript><figure><img src="${escape(imageVariant(sceneImage, 640))}" loading="lazy" width="640" height="360" lang="zh-CN" data-source-text alt="${escape(scene.image_caption || scene.place)}">${caption ? `<figcaption>${source(caption)}</figcaption>` : ''}</figure></noscript>` : ''
    slice = `<section><h2>${selected.scene ? t('landing.currentScene') : t('landing.opening')}</h2><a href="${href(scene.href)}">${figure}${source(scene.title)}</a><p>${source(scene.place)}</p>${detail?.scene.text ? `<p>${source(detail.scene.text)}</p>` : ''}</section>`
  }
  function directory(label: string, entries: Card[]) {
    const links = entries.filter(c => publicDetail.test(c.href)).map(c => `<li><a href="${href(c.href)}">${source(c.title)}</a></li>`).join('')
    return links ? `<details><summary>${label}</summary><ul>${links}</ul></details>` : ''
  }
  return `<div class="folio-static-world">${meta ? `<p>${meta}</p>` : ''}${banner}${first}${slice}
${setting ? `<section id="world-setting"><h2>${t('landing.setting')}</h2><p>${source(setting)}</p></section>` : ''}
${directory(t('landing.chapters'), chapters)}${directory(t('page.characters.title'), people(world.characters))}${directory(t('landing.moreScenes'), world.scenes.filter(s => s.href !== scene?.href))}
</div>`
}

function skeleton(path: string, label: string) {
  const primary = '<div class="folio-loading-lead"><i></i><i></i><i></i></div>'
  const home = `<div class="folio-loading-feature">${primary}
<div class="folio-loading-companions"><div></div><div></div></div></div>
<div class="folio-loading-strip"><i></i><div>${'<span></span>'.repeat(6)}</div></div>`
  const detail = '<div class="folio-loading-detail"><i></i><i></i><i></i><i></i></div>'
  return `<div class="folio-loading" role="status" aria-label="${escape(label)}">
<div class="folio-loading-header" aria-hidden="true"><div class="folio-loading-wrap"><i></i><i></i><i></i></div></div>
<div class="folio-loading-wrap" aria-hidden="true">${path === '/' ? home : detail}</div></div>`
}

async function documentPage(
  loadAssetTags: LandingOptions['loadAssetTags'],
  options: { url: URL; view: ReaderView; page?: PageId; coverage: Coverage },
  path: string,
  title: string,
  description: string,
  cards: Card[],
  head?: Head,
  body = '',
  home?: Awaited<ReturnType<typeof discoverHome>>,
) {
  const { url, view, page } = options
  const { t } = messagesFor(view.locale)
  const sourceBackedDetail = page?.kind === 'work' || page?.kind === 'detail'
  const coverage = sourceBackedDetail ? { title, description, ...options.coverage } : options.coverage
  const localized = view.localized && page ? pageMetadata(view, page, coverage, url.origin) : undefined
  const source = (value: string) => `<span lang="zh-CN" data-source-text>${escape(value)}</span>`
  const contentTitle = localized && page && (page.kind === 'work' || page.kind === 'detail') ? source(title)
    : escape(localized ? (page?.kind === 'home' ? t('page.home.title') : title) : title)
  const contentDescription = localized ? localized.description : (description || title)
  const href = (path: string) => escape(displayHref(path, view))
  const controls = localized ? htmlLanguageForm(view, url.pathname + rawQuery(url)) : ''
  const notice = localized?.fallback ? `<p>${escape(t('source.notice'))}</p>` : ''
  const assetTags = loadAssetTags ? await loadAssetTags() : '<!--# include virtual="/folio-assets.html" -->'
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
  const legacyHead = `
<title data-landing>${escape(head?.meta.find((m) => m.title)?.title || (path === '/' ? title : siteTitle(title)))}</title>
<meta data-landing name="description" content="${escape(description || title)}">
<link data-landing rel="canonical" href="${siteOrigin + path}">
${openGraph}`
  const payload = home && localized ? { locale: view.locale, pathname: url.pathname, data: home } : home
  const html = `<!doctype html><html lang="${localized?.tag ?? 'zh-CN'}"${localized ? ' data-folio-localized="true"' : ''}><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#0b0e1a">
${localized ? htmlMetadata(localized) : legacyHead}
${localized ? openGraph.split('\n').filter(line => line.includes('property="og:image"')).join('\n') : ''}
${graph ? '<script data-landing type="application/ld+json">' + JSON.stringify(graph).replace(/</g, '\\u003c') + '</script>' : ''}
${home ? '<script data-landing id="folio-home-data" type="application/json">' + JSON.stringify(payload).replace(/</g, '\\u003c') + '</script>' : ''}
<style>${skeletonStyle}</style>
<noscript><style>.folio-loading{display:none}.folio-loading~.folio-landing-content{display:block}</style></noscript>
${assetTags}</head><body><div id="app">
${skeleton(path, t('status.loading'))}
<main class="wrap folio-landing-content">
<h1>${contentTitle}</h1><p>${localized && sourceBackedDetail && !localized.fallback ? source(contentDescription) : escape(contentDescription)}</p>${notice}${controls}${localized?.fallback && description && page && (page.kind === 'detail' || page.kind === 'work') ? `<p>${source(description)}</p>` : ''}${body}
${links.length ? `<nav>${links.map(c => `<p><a href="${href(c.href)}">${localized && !/^\/(works|characters|stories)$/.test(c.href) ? source(c.title) : escape(c.title)}</a></p>`).join('')}</nav>` : ''}
</main></div>
<script>setTimeout(() => document.querySelector('#app > .folio-loading')?.remove(), 15000)</script>
</body></html>`
  return new Response(html, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-cache, must-revalidate',
      ...(localized ? { 'Content-Language': localized.tag } : {}),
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
export async function landing(url: URL, {
  contentOrigin, loadAssetTags, view = domesticView, page: identity, coverage = sourceCoverage,
}: LandingOptions = {}): Promise<Response> {
  const path = identity ? originPath(identity) : url.pathname.replace(/\/$/, '') || '/'
  const page = documentPage.bind(undefined, loadAssetTags, { url, view, page: identity, coverage })
  const { t } = messagesFor(view.locale)
  const directoryTitles = {
    works: t('page.works.title'),
    characters: t('page.characters.title'),
    stories: t('page.stories.title'),
  }
  const server = contentOrigin ? { origin: contentOrigin, redirect: 'manual' as const } : undefined
  try {
    if (path === '/') {
      const home = await discoverHome(server, view.localized ? view.locale : undefined)
      return await page(
        '/',
        t('brand.name') + ' · ' + t('page.home.title'),
        t('page.home.description'),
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
        server,
        locale: view.localized ? view.locale : undefined,
        data: {
          kind,
          ...discoverySearch(Object.fromEntries(url.searchParams)),
        },
      })
      return await page(
        path,
        directoryTitles[kind],
        t(`page.${kind}.description`),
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
      const p = await worldChapter(work, content, server)
      if (view.localized) {
        if (!sameReaderPage(p.chapter.href, path)) throw new KnowledgeError(404)
      } else if (p.chapter.href !== path) return alias(p.chapter.href, url)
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
            `<p id="${escape(b.anchors[0] || 'reading-' + b.key)}">${view.localized ? `<span lang="zh-CN" data-source-text>${escape(b.text)}</span>` : escape(b.text)}</p>`,
        )
        .join('')
      return await page(
        path,
        p.chapter.title,
        p.chapter.intro,
        [p.work, ...p.scenes, ...(p.next_chapter ? [p.next_chapter] : [])],
        chapterHead(p, view, url.origin, coverage),
        body,
      )
    }
    if (root === 'character' || child === 'character') {
      const p = await worldCharacter(work, content, server)
      if (view.localized) {
        if (!sameReaderPage(p.character.href, path)) throw new KnowledgeError(404)
      } else if (p.character.href !== path) return alias(p.character.href, url)
      return await page(
        path,
        p.character.name,
        p.intro || p.character.role,
        [p.work, ...p.appearances, ...p.scene_previews],
        characterHead(p, view, url.origin, coverage),
      )
    }
    if (child === 'scene') {
      const p = await worldScene(work, content, server)
      if (view.localized && !sameReaderPage(p.scene.href, path)) throw new KnowledgeError(404)
      return await page(
        path,
        p.scene.title,
        p.scene.text,
        [
          p.work,
          { href: p.return_to.href, title: view.localized ? p.chapter.title : t('landing.back') + p.chapter.title },
          ...people(p.scene_cast),
        ],
        sceneHead(p, view, url.origin, coverage),
      )
    }
    const p = await getWorld(work, server)
    if (view.localized && !sameReaderPage(p.work.href, path)) throw new KnowledgeError(404)
    const search = url.searchParams
    const exploration = search.get('explore') === '1' || explorationSessionId(search.get('session'))
    const selected = exploration ? {} : workSelection(p, search)
    const { scene, chapter } = selected
    const detail = scene && await worldScene(work, scene.slug, server).catch(() => undefined)
    return await page(path, p.work.title, p.reader_intro?.premise || p.work.intro, [], workHead(p, view, url.origin, coverage),
      publicWorkBody(p, selected, detail && matchesWorkScene(p.work, chapter, scene, detail) ? detail : undefined, view))
  } catch (error) {
    const missing = error instanceof KnowledgeError && error.status === 404
    return new Response(t(missing ? 'status.missing' : 'status.unavailable'), {
      status: missing ? 404 : 503,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
        ...(view.localized ? { 'Content-Language': registry[view.locale].tag } : {}),
        ...(missing ? {} : { 'Retry-After': '60' }),
      },
    })
  }
}
