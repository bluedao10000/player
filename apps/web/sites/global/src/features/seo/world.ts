import { fieldLanguage, pageCoverage } from '../translations/provenance'
import { displayHref, parseReaderHref } from '../global/paths'
import { domesticView, type ReaderView } from '../i18n/registry'
import { messagesFor } from '../i18n/catalog'
import { metadataHead, pageMetadata, type Coverage } from './metadata'
import { imageUrl } from '../../lib/images'
import type { ChapterDetail, CharacterDetail, SceneDetail, WorldOverview } from '@anime/global-shared/knowledge'
import { overviewHero } from '../worlds/work-selection'
import { siteOrigin, siteTitle } from '../../site'

const language = 'zh-CN'

export function publicUrl(href: string) {
  return siteOrigin + href
}

const ref = (href: string) => ({ '@id': publicUrl(href) })

function publicImage(reference?: string | null) {
  const image = imageUrl(reference)
  return image?.startsWith('/') ? publicUrl(image) : image
}


function worldEntity(work: WorldOverview['work'], image?: string) {
  return {
    '@type': work.origin === 'original' ? 'CreativeWork'
      : work.format === 'film' ? 'Movie' : 'CreativeWorkSeries',
    ...ref(work.href + '#work'),
    url: publicUrl(work.href),
    name: work.title,
    description: work.intro,
    inLanguage: entityLanguage([work, 'title', work.title], [work, 'intro', work.intro]),
    image,
  }
}

function entityLanguage(...fields: [unknown, string, string][]) {
  const languages = [...new Set(fields.filter(([, , text]) => text).map(([owner, field]) => fieldLanguage(owner, field)))]
  return languages.length > 1 ? languages : languages[0] ?? language
}

type WorldHeadMeta = { title?: string; name?: string; property?: string; content?: string; 'script:ld+json'?: object }

function pageHead(
  href: string,
  title: string,
  description: string,
  crumbs: { name: string; href: string }[],
  entity: Record<string, unknown>,
  image: string | undefined,
  view: ReaderView,
  origin: string,
  entityTitle: string,
  coverage: Coverage,
): { links: ReturnType<typeof metadataHead>['links']; meta: WorldHeadMeta[] } {
  const parsed = parseReaderHref(href)
  const localized = view.localized && parsed
    ? pageMetadata(view, parsed.page, { title: entityTitle, description, ...coverage }, origin) : undefined
  const head = localized ? metadataHead(localized) : undefined
  const url = localized?.canonical ?? publicUrl(href)
  if (localized) {
    title = localized.title
    description = localized.description
    const localize = (value: unknown) => typeof value === 'string' && value.startsWith(siteOrigin + '/')
      ? origin + displayHref(value.slice(siteOrigin.length), view) : value
    entity = JSON.parse(JSON.stringify(entity, (_key, value) => localize(value)))
  }
  const { t } = messagesFor(view.locale)
  const breadcrumb = {
    '@type': 'BreadcrumbList',
    '@id': url + '#breadcrumb',
    itemListElement: [{ name: t('nav.home'), href: '/' }, ...crumbs].map(({ name, href }, index) => ({
      '@type': 'ListItem',
      position: index + 1,
      name: localized && localized.fallback && href !== '/' ? breadcrumbLabel(href, view) : name,
      item: localized ? origin + displayHref(href, view) : publicUrl(href),
    })),
  }
  return {
    links: head?.links ?? [{ rel: 'canonical', href: url }],
    meta: [
      ...(head?.meta ?? [{ title },
      { name: 'description', content: description },
      { property: 'og:url', content: url },
      { property: 'og:title', content: title },
      { property: 'og:description', content: description }]),
      ...(image ? [{ property: 'og:image', content: image }] : []),
      { 'script:ld+json': {
        '@context': 'https://schema.org',
        '@graph': [
          {
            '@type': 'WebPage',
            '@id': url,
            url,
            name: title,
            description,
            inLanguage: localized?.tag ?? language,
            breadcrumb: { '@id': breadcrumb['@id'] },
            mainEntity: { '@id': entity['@id'] },
          },
          entity,
          breadcrumb,
        ],
      } },
    ],
  }
}

export function workHead(world: WorldOverview, view = domesticView, origin = siteOrigin, coverage: Coverage = pageCoverage(world)) {
  const { work, reader_intro } = world
  const description = reader_intro?.premise || work.intro
  const image = publicImage(overviewHero(world))
  return pageHead(work.href, siteTitle(work.title), description,
    [{ name: work.title, href: work.href }], worldEntity(work, image), image, view, origin, work.title, coverage)
}

export function characterHead(data: CharacterDetail, view = domesticView, origin = siteOrigin, coverage: Coverage = pageCoverage(data)) {
  const { work, character, intro } = data
  const description = intro || character.role
  const image = publicImage(character.portrait)
  return pageHead(character.href, siteTitle(character.name + ' · ' + work.title), description,
    [{ name: work.title, href: work.href }, { name: character.name, href: character.href }], {
      '@type': 'Person',
      ...ref(character.href + '#character'),
      name: character.name,
      description,
      inLanguage: entityLanguage([character, 'name', character.name], [intro ? data : character, intro ? 'intro' : 'role', description]),
      image,
      subjectOf: ref(work.href + '#work'),
    }, image, view, origin, character.name, coverage)
}

export function chapterHead(data: ChapterDetail, view = domesticView, origin = siteOrigin, coverage: Coverage = pageCoverage(data)) {
  const { work, chapter, accepted_art } = data
  const image = publicImage(accepted_art?.[0]?.image || chapter.image)
  return pageHead(chapter.href, siteTitle(chapter.title + ' · ' + work.title), chapter.intro,
    [{ name: work.title, href: work.href }, { name: chapter.title, href: chapter.href }], {
      '@type': 'Article',
      ...ref(chapter.href + '#article'),
      headline: chapter.title,
      description: chapter.intro,
      inLanguage: entityLanguage([chapter, 'title', chapter.title], [chapter, 'intro', chapter.intro]),
      image,
      about: chapter.episode ? {
        '@type': 'Episode',
        name: chapter.title,
        inLanguage: fieldLanguage(chapter, 'title'),
        episodeNumber: chapter.episode,
        partOfSeries: ref(work.href + '#work'),
      } : ref(work.href + '#work'),
    }, image, view, origin, chapter.title, coverage)
}

export function sceneHead(data: SceneDetail, view = domesticView, origin = siteOrigin, coverage: Coverage = pageCoverage(data)) {
  const { work, chapter, scene, return_to } = data
  const image = publicImage(scene.image)
  return pageHead(scene.href, siteTitle(scene.title + ' · ' + work.title), scene.text,
    [
      { name: work.title, href: work.href },
      { name: chapter.title, href: chapter.href },
      { name: scene.title, href: scene.href },
    ], {
      '@type': 'CreativeWork',
      ...ref(scene.href + '#scene'),
      name: scene.title,
      description: scene.text,
      inLanguage: entityLanguage([scene, 'title', scene.title], [scene, 'text', scene.text]),
      image,
      isPartOf: ref(chapter.href + '#article'),
      about: ref(work.href + '#work'),
      url: publicUrl(scene.href),
      citation: publicUrl(return_to.href),
    }, image, view, origin, scene.title, coverage)
}

function breadcrumbLabel(href: string, view: ReaderView) {
  const parsed = parseReaderHref(href)
  const { t } = messagesFor(view.locale)
  if (parsed?.page.kind === 'detail') return t(`page.${parsed.page.detail}.title`)
  return t('page.work.title')
}
