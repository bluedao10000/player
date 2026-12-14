import { serverKnowledgeApiUrl, type ChapterCard, type WorldOverview } from '@anime/shared/knowledge'
import { imageUrl, imageVariant } from '../../lib/images'
import { roleplayChapterHref, roleplaySlug } from './episode-roleplay-links'

export type RoleplayWorkContext = {
  title: string
  cover?: string
  earlier: { episode: number; href: string }[]
}

export async function readRoleplayWorkContext(work: string, chapter: string, episode: number, signal?: AbortSignal): Promise<RoleplayWorkContext | undefined> {
  if (!roleplaySlug(work)) return
  const origin = typeof window === 'undefined' ? serverKnowledgeApiUrl() : window.location.origin
  const endpoint = new URL('/api/v1/knowledge/worlds/' + encodeURIComponent(work), origin)
  const timeout = AbortSignal.timeout(2500)
  try {
    const response = await fetch(endpoint, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout })
    if (!response.ok) {
      await response.body?.cancel()
      return
    }
    const overview: WorldOverview = await response.json()
    if (overview.work?.slug !== work || typeof overview.work.title !== 'string') return
    const chapters = overview.chapters ?? overview.storylines?.flatMap(line => line.chapters) ?? []
    const earlier = new Map<number, { episode: number; href: string }>()
    for (const item of chapters) {
      if (item.episode === undefined || !Number.isSafeInteger(item.episode) || item.episode < 1 || item.episode >= episode || !roleplaySlug(item.slug)) continue
      const href = publicChapter(work, item)
      if (href) earlier.set(item.episode, { episode: item.episode, href })
    }
    const hero = overview.work.hero_asset_key
    const poster = hero && !/(?:^|\/)(?:episode[-_]|episode-scenes\/|episodes\/|scenes\/)/i.test(hero) ? imageUrl(hero) : undefined
    const chapterImage = imageUrl(chapters.find(item => item.slug === chapter)?.image)
    return {
      title: overview.work.title,
      cover: poster && poster !== chapterImage ? imageVariant(poster, 240) : undefined,
      earlier: [...earlier.values()].sort((a, b) => b.episode - a.episode).slice(0, 5),
    }
  } catch {
    return
  }
}

function publicChapter(work: string, chapter: ChapterCard) {
  const href = chapter.href
  if (href === roleplayChapterHref(work, chapter.slug) || (work === 'tidepost' && href === '/story/' + chapter.slug)) return href
}
