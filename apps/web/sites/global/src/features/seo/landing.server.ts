import { readRoleplayStatus, roleplayLandingCopy, type ReadRoleplayStatus } from './roleplay-landing.server'
import weeklyStyle from '../worlds/weekly-updates.css?raw'
import { renderWeeklyUpdates } from '../worlds/weekly-html.server'
import { fieldAttributes, narrowCoverage, pageCoverage, projectFields } from '../translations/provenance'
import { editorialValue } from '../translations/editorial'
import type { TranslationService } from '../translations/service.server'
import type { Localized } from '@anime/global-shared/translation-types'
import { catalog, mio, people as authoredPeople } from '../post/editorial-source'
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
  serverKnowledgeApiUrl,
  KnowledgeError,
  type WorldOverview,
  type SceneDetail,
} from '@anime/global-shared/knowledge'
import { explorationSessionId } from '@anime/global-shared/exploration'
import { chapterReading, originalLocators } from '../reader/chapter-reading'
import { distinctArtwork, workOpening, workSelection, matchesWorkScene, overviewHero, type WorkSelection } from '../worlds/work-selection'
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

type Card = Localized & { href: string; title: string }
const people = (cards: { href: string; name: string }[]) =>
  cards.map((c) => ({ ...projectFields([c, { title: "name" }]), href: c.href, title: c.name }))
type Head = ReturnType<typeof chapterHead>
type LandingOptions = {
  readRoleplay?: ReadRoleplayStatus
  contentOrigin?: string
  weeklyOrigin?: string
  loadAssetTags?: () => Promise<string>
  view?: ReaderView
  page?: PageId
  coverage?: Coverage
  translations?: TranslationService
}

function sourceAttrs(view: ReaderView, owner: unknown, field: string) {
  const attrs = fieldAttributes(owner, field, view.locale)
  return attrs.lang ? ` lang="${escape(attrs.lang)}" data-source-text=""` : ''
}
function sourceText(view: ReaderView, value: string, owner?: unknown, field = '') {
  const attrs = sourceAttrs(view, owner, field)
  return attrs ? `<span${attrs}>${escape(value)}</span>` : escape(value)
}

// The static gateway also serves readers with JavaScript disabled. Use the
// published opening only; later scenes stay behind intentional navigation.
function publicWorkBody(world: WorldOverview, selected: WorkSelection, detail: SceneDetail | undefined, view: ReaderView) {
  const { t } = messagesFor(view.locale)
  const href = (path: string) => escape(displayHref(path, view))
  const source = sourceText.bind(undefined, view)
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
  const meta = [work.edition_label && source(work.edition_label, work, 'edition_label'), range && escape(range)].filter(Boolean).join(' · ')
  const banner = hero ? `<noscript><img class="folio-static-hero" src="${escape(imageVariant(hero, 1200))}" width="1200" height="500" alt=""></noscript>` : ''
  const first = chapter && publicDetail.test(chapter.href) ? `<section><h2>${source(chapter.title, chapter, 'title')}</h2>${(selected.chapter || opening.chapter) && chapter.intro ? `<p>${source(chapter.intro, chapter, 'intro')}</p>` : ''}<a href="${href(chapter.href)}">${t('landing.read')}</a></section>` : ''
  let slice = ''
  if (scene) {
    const joinedCaption = [scene.image_caption, scene.image_credit].filter(Boolean).join(' · ')
    const caption = view.overlay
      ? [scene.image_caption && source(scene.image_caption, scene, 'image_caption'), scene.image_credit && source(scene.image_credit, scene, 'image_credit')].filter(Boolean).join(' · ')
      : joinedCaption && source(joinedCaption, undefined, 'image_caption')
    const figure = sceneImage && distinctArtwork(sceneImage, hero) ? `<noscript><figure><img src="${escape(imageVariant(sceneImage, 640))}" loading="lazy" width="640" height="360" ${sourceAttrs(view, scene, scene.image_caption ? "image_caption" : "place")} alt="${escape(scene.image_caption || scene.place)}">${caption ? `<figcaption>${caption}</figcaption>` : ''}</figure></noscript>` : ''
    slice = `<section><h2>${selected.scene ? t('landing.currentScene') : t('landing.opening')}</h2><a href="${href(scene.href)}">${figure}${source(scene.title, scene, 'title')}</a><p>${source(scene.place, scene, 'place')}</p>${detail?.scene.text ? `<p>${source(detail.scene.text, detail.scene, 'text')}</p>` : ''}</section>`
  }
  function directory(label: string, entries: Card[]) {
    const links = entries.filter(c => publicDetail.test(c.href)).map(c => `<li><a href="${href(c.href)}">${source(c.title, c, 'title')}</a></li>`).join('')
    return links ? `<details><summary>${label}</summary><ul>${links}</ul></details>` : ''
  }
  return `<div class="folio-static-world">${meta ? `<p>${meta}</p>` : ''}${banner}${first}${slice}
${setting ? `<section id="world-setting"><h2>${t('landing.setting')}</h2><p>${source(setting, world.reader_intro?.setting ? world.reader_intro : world, world.reader_intro?.setting ? "setting" : "world_setting")}</p></section>` : ''}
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
  routeCoverage = options.coverage,
  fields?: { title: Localized; description: Localized },
) {
  const { url, view, page } = options
  const { t } = messagesFor(view.locale)
  const sourceBackedDetail = page?.kind === 'work' || page?.kind === 'detail'
  const coverage = sourceBackedDetail ? { title, description, ...routeCoverage } : routeCoverage
  const localized = view.localized && page ? pageMetadata(view, page, coverage, url.origin) : undefined
  const source = sourceText.bind(undefined, view)
  const contentTitle = localized && page && (page.kind === 'work' || page.kind === 'detail') ? source(title, fields?.title, "title")
    : escape(localized ? (page?.kind === 'home' ? t('page.home.title') : title) : title)
  const contentDescription = localized ? localized.description : (description || title)
  const href = (path: string) => escape(displayHref(path, view))
  const controls = localized ? htmlLanguageForm(view, url.pathname + rawQuery(url)) : ''
  const notice = localized?.fallback ? `<p class="reader-source-notice">${escape(t('source.notice'))}</p>` : ''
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
  const payload = home && localized ? { locale: view.locale, pathname: url.pathname, data: home, ...(view.overlay ? { page: "home", release: home._i18n?.release, coverage } : {}) } : home
  const html = `<!doctype html><html lang="${localized?.tag ?? 'zh-CN'}"${view.sitePolicy === 'global' ? ' data-folio-site-policy="global"' : ''}${localized ? ' data-folio-localized="true"' : ''}${localized && view.overlay ? ' data-folio-overlay="true"' : ''}${view.overlay && home?._i18n ? ` data-folio-release="${escape(home._i18n.release ?? '')}"` : ''}><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#0b0e1a">
<style>@media (prefers-reduced-motion: no-preference) { @view-transition { navigation: auto } }</style>
${localized ? htmlMetadata(localized) : legacyHead}
${localized ? openGraph.split('\n').filter(line => line.includes('property="og:image"')).join('\n') : ''}
${graph ? '<script data-landing type="application/ld+json">' + JSON.stringify(graph).replace(/</g, '\\u003c') + '</script>' : ''}
${home ? '<script data-landing id="folio-home-data" type="application/json">' + JSON.stringify(payload).replace(/</g, '\\u003c') + '</script>' : ''}
<style>${skeletonStyle}${home ? weeklyStyle : ''}</style>
<noscript><style>.folio-loading{display:none}.folio-loading~.folio-landing-content{display:block}</style></noscript>
${assetTags}</head><body><div id="app">
${url.searchParams.get('roleplay') === '1' ? '' : skeleton(path, t('status.loading'))}
<main class="wrap folio-landing-content">
<h1>${contentTitle}</h1><p>${localized && sourceBackedDetail && !localized.fallback ? source(contentDescription, fields?.description, "description") : escape(contentDescription)}</p>${notice}${controls}${localized?.fallback && description && page && (page.kind === 'detail' || page.kind === 'work') ? `<p>${source(description, fields?.description, "description")}</p>` : ''}${body}
${links.length ? `<nav>${links.map(c => `<p><a href="${href(c.href)}">${localized && !/^\/(works|characters|stories)$/.test(c.href) ? source(c.title, c, 'title') : escape(c.title)}</a></p>`).join('')}</nav>` : ''}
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
  contentOrigin, weeklyOrigin, loadAssetTags, readRoleplay, view = domesticView, page: identity, coverage = sourceCoverage, translations,
}: LandingOptions = {}): Promise<Response> {
  const path = identity ? originPath(identity) : url.pathname.replace(/\/$/, '') || '/'
  const page = documentPage.bind(undefined, loadAssetTags, { url, view, page: identity, coverage })
  const coverageFor = (data: Localized, directory?: string) => data._i18n ? pageCoverage(data, directory) : coverage
  const { t } = messagesFor(view.locale)
  const directoryTitles = {
    works: t('page.works.title'),
    characters: t('page.characters.title'),
    stories: t('page.stories.title'),
  }
  const server = contentOrigin ? { origin: contentOrigin, redirect: 'manual' as const,
    ...(translations ? { transport: translations.transport, locale: view.locale } : {}) } : undefined
  try {
    if (path === '/') {
      const home = await discoverHome(server, view.localized ? view.locale : undefined, weeklyOrigin)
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
        renderWeeklyUpdates(home.weekly, view.locale, view.localized),
        home,
        coverageFor(home, "home"),
      )
    }
    const kind = path.slice(1)
    if (kind === 'works' || kind === 'characters' || kind === 'stories') {
      const directory = await discoverDirectory({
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
        directory.groups.flatMap<Card>((g) =>
          kind === 'works'
            ? [g.work]
            : kind === 'stories'
              ? g.stories
              : g.portraits,
        ),
        undefined, "", undefined, coverageFor(directory, kind),
      )
    }
    if (!publicDetail.test(path)) throw new KnowledgeError(404)
    const [, root, slug, child, id] = path.split('/')
    const work = root === 'work' ? slug : 'tidepost'
    const content = root === 'work' ? id : slug
    if (root === 'story' || child === 'chapter') {
      if (url.searchParams.get('roleplay') === '1') {
        const copy = roleplayLandingCopy[view.locale]
        const status = await readRoleplayStatus(readRoleplay ?? ((work, chapter) => fetch(
          new URL('/api/v1/reader/roleplay/' + work + '/' + chapter + '/status', serverKnowledgeApiUrl()),
          { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(4500) },
        )), work, content)
        const description = status ? copy.episode(status.episode) + ' · ' + copy[status.status] : copy.unavailable
        const translated = status?.title && await translations?.roleplayTitle(work, status.title, view.locale)
        const attrs = translated ? ` data-title="${escape(translated)}" data-path="${escape(url.pathname)}"` : ''
        const result = await page(path, translated || status?.title || copy.heading, '', [], undefined,
          `<section id="episode-roleplay"${attrs}><p>${escape(description)}</p><noscript><p>${escape(copy.javascript)}</p></noscript>
<a href="${view.localized ? '/' + view.locale + '/' : '/'}">${escape(copy.back)}</a></section>`)
        result.headers.set('X-Robots-Tag', 'noindex')
        return result
      }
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
            [...new Set([...b.anchors.slice(1), "reading-" + b.key])].filter(a => a !== (b.anchors[0] ?? "reading-" + b.key))
              .map((a) => `<span id="${escape(a)}"></span>`)
              .join('') +
            `<p id="${escape(b.anchors[0] || 'reading-' + b.key)}">${view.localized ? sourceText(view, b.text, b, "text") : escape(b.text)}</p>`,
        )
        .join('')
      const story = catalog.find(entry => entry.slug === p.chapter.slug && work === 'tidepost')
      const next = story && catalog[(catalog.indexOf(story) + 1) % catalog.length]
      const editorial = view.localized && story && next ? (() => {
        const value = editorialValue(p._folio_editorial, 'editorial/story/' + story.slug, story)
        const linked = editorialValue(p._folio_editorial, 'editorial/story/' + next.slug, next)
        return `<section id="scene"><p>${sourceText(view, value.location, value, 'location')}</p><p>${sourceText(view, value.scene, value, 'scene')}</p><a href="${escape(displayHref('/play/' + value.slug, view))}">${escape(t('editorial.startTheStory'))}</a></section><p><a href="${escape(displayHref('/story/' + linked.slug, view))}">${sourceText(view, linked.title, linked, 'title')}</a></p>`
      })() : ''
      const locators = view.overlay ? originalLocators(p.attribution).map(item =>
        `<p><a href="${escape(item.uri)}">${sourceText(view, item.locator, item, 'locator')}</a></p>`).join('') : ''
      const reviewed = coverageFor(p)
      return await page(
        path,
        p.chapter.title,
        p.chapter.intro,
        [p.work, ...p.scenes, ...(p.next_chapter ? [p.next_chapter] : [])],
        chapterHead(p, view, url.origin, reviewed),
        body + locators + editorial, undefined, reviewed,
        { title: p.chapter, description: projectFields([p.chapter, { description: 'intro' }]) },
      )
    }
    if (root === 'character' || child === 'character') {
      const p = await worldCharacter(work, content, server)
      if (view.localized) {
        if (!sameReaderPage(p.character.href, path)) throw new KnowledgeError(404)
      } else if (p.character.href !== path) return alias(p.character.href, url)
      const reviewed = coverageFor(p)
      const editorial = view.localized && p.character.href === '/character/mio' ? (() => {
        const details = editorialValue(p._folio_editorial, 'editorial/shared/mio', mio)
        return `<blockquote>${sourceText(view, details.quote, details, 'quote')}</blockquote><section id="relationships">${authoredPeople.filter(person => person.id !== 'mio').map(person => {
          const value = editorialValue(p._folio_editorial, 'editorial/person/' + person.id, person)
          return `<article id="${person.id}"><h2>${sourceText(view, value.name, value, 'name')}</h2><p>${sourceText(view, details.connections[person.id as keyof typeof mio.connections], details.connections, person.id)}</p></article>`
        }).join('')}</section>`
      })() : ''
      return await page(
        path,
        p.character.name,
        p.intro || p.character.role,
        [p.work, ...p.appearances, ...p.scene_previews],
        characterHead(p, view, url.origin, reviewed), editorial, undefined, reviewed,
        { title: projectFields([p.character, { title: 'name' }]),
          description: p.intro ? projectFields([p, { description: 'intro' }]) : projectFields([p.character, { description: 'role' }]) },
      )
    }
    if (child === 'scene') {
      const p = await worldScene(work, content, server)
      if (view.localized && !sameReaderPage(p.scene.href, path)) throw new KnowledgeError(404)
      const reviewed = coverageFor(p)
      return await page(
        path,
        p.scene.title,
        p.scene.text,
        [
          p.work,
          { ...projectFields([p.chapter, { title: "title" }]), href: p.return_to.href, title: view.localized ? p.chapter.title : t('landing.back') + p.chapter.title },
          ...people(p.scene_cast),
        ],
        sceneHead(p, view, url.origin, reviewed), '', undefined, reviewed,
        { title: p.scene, description: projectFields([p.scene, { description: 'text' }]) },
      )
    }
    const p = await getWorld(work, server)
    if (view.localized && !sameReaderPage(p.work.href, path)) throw new KnowledgeError(404)
    const search = url.searchParams
    const session = explorationSessionId(search.get('session'))
    const exploration = search.get('explore') === '1' || session
    const position = workSelection(p, search)
    const selected = exploration ? {} : position
    const { scene, chapter } = selected
    const detail = scene && await worldScene(work, scene.slug, server).catch(() => undefined)
    const matching = scene && detail && matchesWorkScene(p.work, chapter, scene, detail) ? detail : undefined
    const reviewed = coverageFor(scene || (exploration && (session || position.scene)) ? narrowCoverage(p, matching) : p)
    return await page(path, p.work.title, p.reader_intro?.premise || p.work.intro, [], workHead(p, view, url.origin, reviewed),
      publicWorkBody(p, selected, matching, view), undefined, reviewed,
      { title: p.work, description: p.reader_intro?.premise ? projectFields([p.reader_intro, { description: 'premise' }])
        : projectFields([p.work, { description: 'intro' }]) })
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
