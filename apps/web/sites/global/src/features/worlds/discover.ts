import { projectFields, sourceValue } from '../translations/provenance'
import { chapterFormat } from '../i18n/reader-labels'
import type { PublishedLocale } from '../i18n/registry'
import { chapterLabelDetails, discoveryCatalog } from '@anime/global-shared/knowledge'
import type { DiscoveryWork, KnowledgeServer } from '@anime/global-shared/knowledge'

import { featuredWork, homeSchedule } from './featured'
import { weeklyUpdates } from './weekly-updates'

export type Directory = 'works' | 'characters' | 'stories'
export function discoveryMembership(items: DiscoveryWork[]) {
  return {
    home: items.length > 0,
    works: items.length > 0,
    characters: items.some(item => item?.characters?.length > 0),
    stories: items.some(item => item?.chapters?.length > 0),
  }
}
export function discoverySearch(input: Record<string, unknown>) {
  const clean = (value: unknown) =>
    typeof value === 'string'
      ? value.trim().slice(0, 160) || undefined
      : undefined
  return { q: clean(input.q), work: clean(input.work) }
}
type Search = ReturnType<typeof discoverySearch>

function workCard(w: DiscoveryWork) {
  return {
    ...projectFields([w, { title: "title", intro: "intro", edition: "edition_label" }]),
    title: w.title,
    href: w.href,
    slug: w.slug,
    edition: w.edition_label,
    image: w.hero_asset_key,
    intro: w.intro,
    chapters: w.chapters.length,
  }
}
export type DiscoverCard = ReturnType<typeof workCard>
function portraits(w: DiscoveryWork) {
  const byIntroduction = (name: string) => {
    const index = sourceValue(w, "intro", w.intro).indexOf(name)
    return index < 0 ? Infinity : index
  }
  return [...w.characters]
    .sort((a, b) => byIntroduction(sourceValue(a, "name", a.name)) - byIntroduction(sourceValue(b, "name", b.name)))
    .map((p) => ({
      ...projectFields([p, { title: "name", subtitle: "role" }], [w, { work: "title" }]),
      title: p.name,
      href: p.href,
      subtitle: p.role,
      image: p.portrait,
      work: w.title,
    }))
}
function stories(w: DiscoveryWork, locale?: PublishedLocale) {
  const format = locale ? chapterFormat(locale) : undefined
  return w.chapters.map((c) => {
    const label = chapterLabelDetails(w, c, format)
    return {
      ...projectFields([c, { title: "title", subtitle: "intro", label: "label" }], [w, { work: "title" }]),
      title: c.title,
      href: c.href,
      subtitle: c.intro,
      label: label.text,
      ...(locale ? { labelKind: label.kind, sourceLabel: sourceValue(c, "label", c.label) } : {}),
      image: c.image,
      work: w.title,
    }
  })
}
export type Portrait = ReturnType<typeof portraits>[number]
export type StoryEntry = ReturnType<typeof stories>[number]

function recentEditions(works: DiscoveryWork[]) {
  const year = (work: DiscoveryWork) =>
    Number(sourceValue(work, "edition_label", work.edition_label).match(/\b(?:19|20)\d{2}\b/)?.[0] ?? 0)
  return [...works].sort((a, b) => year(b) - year(a))
}
export const discoverHome = async (server?: KnowledgeServer, locale?: PublishedLocale, weeklyOrigin?: string) => {
  const [{ items, _i18n }, weekly] = await Promise.all([discoveryCatalog(server), weeklyUpdates('global', weeklyOrigin)])
  const pinned = featuredWork(items)
  return { ...arrangeDiscoverHome(items, locale, pinned), ...homeSchedule(items, weekly, pinned), ...(_i18n ? { _i18n } : {}) }
}

export function arrangeDiscoverHome(items: DiscoveryWork[], locale?: PublishedLocale, pinned = featuredWork(items)) {
  const ordered = recentEditions(items)
  const lead = ordered.find(item => item.slug === pinned) ?? ordered[0]
  const classic = items.find(
    (w) =>
      w.origin === 'external' &&
      w !== lead &&
      sourceValue(w, 'edition_label', w.edition_label).slice(0, 4) !== (lead && sourceValue(lead, 'edition_label', lead.edition_label).slice(0, 4)),
  )
  const original = items.find((w) => w.origin === 'original')
  const featured = [
    ...new Set(
      [lead, classic, original, ...ordered].filter(
        (w): w is DiscoveryWork => !!w,
      ),
    ),
  ].slice(0, 3)
  const others = ordered.filter((w) => !featured.includes(w))
  return {
    total: items.length,
    featured: featured.map(workCard),
    covers: others.slice(0, 6).map(workCard),
    portraits: ordered
      .flatMap((w) => {
        const cast = portraits(w)
        const lead = cast.find((p) => p.image) ?? cast[0]
        return lead ? [lead] : []
      })
      .slice(0, 6),
    scenes: [classic, ...others]
      .flatMap((w) => {
        const scene = w?.scene
        if (!w || !scene) return []
        const image =
          scene.image ??
          w.chapters.find((c) => c.slug === scene.chapter_slug)?.image
        return [
          {
            ...projectFields([scene, { title: "title", place: "place" }], [w, { work: "title" }]),
            href: scene.href,
            title: scene.title,
            work: w.title,
            place: scene.place,
            image,
          },
        ]
      })
      .slice(0, 2),
    stories: [...others, ...featured]
      .flatMap((w) => stories(w, locale).slice(0, 1))
      .slice(0, 4),
  }
}

export const discoverDirectory = async ({ data, server, locale }: { data: Search & { kind: Directory }; server?: KnowledgeServer; locale?: PublishedLocale }) => {
  const { items, _i18n } = await discoveryCatalog(server)
  const works = recentEditions(items)
  const query = data.q?.toLocaleLowerCase() ?? ''
  const matches = (...words: string[]) =>
    words.some((word) => word.toLocaleLowerCase().includes(query))
  const aliases = (value: { _i18n?: { aliases?: Record<string, string> } }) => Object.values(value._i18n?.aliases ?? {})
  const scoped = works.filter((w) => !data.work || w.slug === data.work)
  const groups = scoped
    .map((w) => ({
      work: workCard(w),
      portraits:
        data.kind === 'characters'
          ? portraits(w).filter((p) => matches(w.title, p.title, p.subtitle, ...aliases(p)))
          : [],
      stories:
        data.kind === 'stories'
          ? stories(w, locale).filter((c) => matches(w.title, c.title, c.label, c.sourceLabel ?? '', ...aliases(c)))
          : [],
    }))
    .filter((g) =>
      data.kind === 'works'
        ? matches(g.work.title, g.work.edition, ...aliases(g.work))
        : g.portraits.length + g.stories.length > 0,
    )
  return {
    groups,
    ...(_i18n ? { _i18n: groups.length || (!data.q && !data.work && _i18n.coverage) ? _i18n :
      { ..._i18n, reviewedLocales: [], coverage: { ..._i18n.coverage, [data.kind]: [] } } } : {}),
    options: works.map((w) => ({
      ...projectFields([w, { title: "title", edition: "edition_label" }]),
      slug: w.slug,
      title: w.title,
      edition: w.edition_label,
    })),
  }
}
