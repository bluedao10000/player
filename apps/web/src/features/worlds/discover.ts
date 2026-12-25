import { discoveryCatalog } from '@anime/shared/knowledge'
import type { DiscoveryWork } from '@anime/shared/knowledge'

import { weeklyUpdates } from './weekly-updates'
import { latestUpdates } from './latest-updates'
import { homeFeaturedChapter, homeFeaturedRevision } from './home-agent'

export type Directory = 'works' | 'characters'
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
    title: w.title,
    href: w.href,
    slug: w.slug,
    edition: w.edition_label,
    image: w.hero_asset_key,
    intro: w.intro,
    chapters: w.chapters.length,
    characters: w.characters.map((c) => c.name),
  }
}
export type DiscoverCard = ReturnType<typeof workCard>
function portraits(w: DiscoveryWork) {
  const byIntroduction = (name: string) => {
    const index = w.intro.indexOf(name)
    return index < 0 ? Infinity : index
  }
  return [...w.characters]
    .sort((a, b) => byIntroduction(a.name) - byIntroduction(b.name))
    .map((p) => ({
      slug: p.slug,
      workSlug: w.slug,
      title: p.name,
      href: p.href,
      subtitle: p.role,
      image: p.portrait,
      work: w.title,
    }))
}
export type Portrait = ReturnType<typeof portraits>[number]
export type PortraitSource = {
  chapters: { slug: string; episode?: number }[]
  characters: { slug: string; name: string }[]
}

function recentEditions(works: DiscoveryWork[]) {
  const year = (work: DiscoveryWork) =>
    Number(work.edition_label.match(/\b(?:19|20)\d{2}\b/)?.[0] ?? 0)
  return [...works].sort((a, b) => year(b) - year(a))
}
export const discoverHome = async () => {
  const [{ items }, weekly, latest] = await Promise.all([discoveryCatalog(), weeklyUpdates(), latestUpdates(undefined, true)])
  const latestFetchedAt = Date.now()
  const ordered = recentEditions(items)
  const lead = ordered[0]
  const classic = items.find(
    (w) =>
      w.origin === 'external' &&
      w !== lead &&
      w.edition_label.slice(0, 4) !== lead?.edition_label.slice(0, 4),
  )
  const featured = [
    ...new Set(
      [lead, classic, ...ordered].filter(
        (w): w is DiscoveryWork => !!w,
      ),
    ),
  ].slice(0, 3)
  const others = ordered.filter((w) => !featured.includes(w))
  const featuredChapter = homeFeaturedChapter(lead)
  const featuredRevision = await homeFeaturedRevision(featuredChapter, latest)
  const homePortraits = ordered
    .flatMap((w) => {
      const cast = portraits(w)
      const lead = cast.find((p) => p.image) ?? cast[0]
      return lead ? [lead] : []
    })
    .slice(0, 6)
  const portraitSources: Record<string, PortraitSource> = Object.fromEntries(
    homePortraits.flatMap((person) => {
      const w = ordered.find((item) => item.slug === person.workSlug)
      if (!w) return []
      return [[w.slug, {
        chapters: w.chapters.map((c) => ({ slug: c.slug, episode: c.episode })),
        characters: w.characters.map((c) => ({ slug: c.slug, name: c.name })),
      }]]
    }),
  )
  return {
    weekly,
    latest,
    featuredChapter,
    featuredRevision,
    openingChapters: Object.fromEntries(items.map(w => [w.slug, w.chapters[0]?.slug])),
    portraitSources,
    latestFetchedAt,
    total: items.length,
    featured: featured.map(workCard),
    covers: others.slice(0, 6).map(workCard),
    portraits: homePortraits,
    scenes: [classic, ...others]
      .flatMap((w) => {
        const scene = w?.scene
        if (!w || !scene) return []
        const image =
          scene.image ??
          w.chapters.find((c) => c.slug === scene.chapter_slug)?.image
        return [
          {
            href: scene.href,
            title: scene.title,
            work: w.title,
            place: scene.place,
            image,
          },
        ]
      })
      .slice(0, 2),
  }
}

export const discoverDirectory = async ({ data }: { data: Search & { kind: Directory } }) => {
  const { items } = await discoveryCatalog()
  const works = recentEditions(items)
  const query = data.q?.toLocaleLowerCase() ?? ''
  const matches = (...words: string[]) =>
    words.some((word) => word.toLocaleLowerCase().includes(query))
  const scoped = works.filter((w) => !data.work || w.slug === data.work)
  const groups = scoped
    .map((w) => ({
      work: workCard(w),
      portraits:
        data.kind === 'characters'
          ? portraits(w).filter((p) => matches(w.title, p.title, p.subtitle))
          : query
            ? portraits(w).filter((p) => matches(p.title, p.subtitle))
            : [],
    }))
    .filter((g) =>
      data.kind === 'works'
        ? matches(g.work.title, g.work.edition) || g.portraits.length > 0
        : g.portraits.length > 0,
    )
  return {
    groups,
    options: works.map((w) => ({
      slug: w.slug,
      title: w.title,
      edition: w.edition_label,
    })),
  }
}
