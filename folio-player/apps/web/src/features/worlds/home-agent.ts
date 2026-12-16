import type { DiscoveryWork } from '@anime/shared/knowledge'
import { imageUrl } from '../../lib/images'
import type { DiscoverCard } from './discover'
import { publicEpisodeHook, type LatestUpdate } from './latest-updates'
import { publicRoleplayStatus } from './roleplay-status'
import { askHref } from './work-selection'
import type { EpisodeWatchTarget } from './episode-watch-entry'

type FeaturedChapter = Omit<EpisodeWatchTarget, 'revision'> & { image?: string; hook: string }
export type HomeUpdates = { latest: LatestUpdate[] | null; featuredRevision?: number }
type HomeAgentData = {
  featured: DiscoverCard[]
  covers: DiscoverCard[]
  openingChapters: Record<string, string | undefined>
  featuredChapter?: FeaturedChapter
}

const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

export function homeFeaturedChapter(work?: DiscoveryWork): FeaturedChapter | undefined {
  if (!work || !slug.test(work.slug) || work.href !== `/work/${work.slug}`) return
  let newest: (Omit<FeaturedChapter, 'hook'> & { hook?: string }) | undefined
  for (const chapter of work.chapters) {
    const { episode, href, image } = chapter
    if (!episode || !Number.isSafeInteger(episode) || episode < 1 || !slug.test(chapter.slug) ||
      href !== `/work/${work.slug}/chapter/${chapter.slug}` || (newest && episode <= newest.episode)) continue
    newest = { work: work.slug, chapter: chapter.slug, episode, href,
      image: typeof image === 'string' ? image : undefined, hook: publicEpisodeHook(chapter.edition_question) }
  }
  if (newest?.hook) return { ...newest, hook: newest.hook }
}

export async function homeFeaturedRevision(chapter: FeaturedChapter | undefined, latest: LatestUpdate[] | null, signal?: AbortSignal) {
  if (!chapter) return
  const sameChapter = latest?.find(item => item.href === chapter.href)
  if (sameChapter) return sameChapter.episode === chapter.episode ? sameChapter.revision : undefined
  if (latest?.some(item => item.work === chapter.work && item.episode >= chapter.episode) || !imageUrl(chapter.image)) return
  const status = await publicRoleplayStatus(chapter.work, chapter.chapter, 1500, signal)
  if (status?.status === 'aired' && status.episode === chapter.episode) return status.revision
}

function latestEpisodeImage(episode: LatestUpdate, page: HomeAgentData) {
  return episode.image ?? [...page.featured, ...page.covers].find(work => work.slug === episode.work)?.image
}

function homeAgentEntry(page: HomeAgentData, episode?: LatestUpdate) {
  if (episode) {
    return {
      label: 'Folio 时光 · 映后剧情与角色对话',
      description: publicEpisodeHook(episode.hook) ?? '看完这一集，挑一幕意难平的剧情，找当时的角色聊聊。',
      heading: episode.workName,
      accent: `第 ${episode.episode} 集`,
      episode,
      href: episode.href,
      image: latestEpisodeImage(episode, page),
    }
  }

  for (const work of [...page.featured, ...page.covers]) {
    if (!/^\/work\/[a-z0-9]+(?:-[a-z0-9]+)*$/.test(work.href)) continue
    return {
      label: 'Folio Agent · 剧情陪聊',
      heading: '哪段剧情，',
      accent: '还想再聊聊？',
      description: '和 Agent 回看剧情，聊聊人物和你在意的细节。',
      context: `《${work.title}》`,
      action: '打开剧情陪聊',
      href: askHref(work.href, page.openingChapters?.[work.slug]),
    }
  }

  return {
    label: 'Folio Agent · 追番对话',
    heading: '看完这一集，',
    accent: '找角色聊聊',
    description: '角色对话暂未开放。',
    action: '浏览作品目录',
    href: '/works',
  }
}

function homeFeature(page: HomeAgentData, { latest, featuredRevision }: HomeUpdates) {
  const works = [...page.featured, ...page.covers]
  const lead = page.featured[0]
  if (!lead) return
  const featuredChapter = page.featuredChapter
  const available = latest ?? []
  const current = available.find(item => item.href === featuredChapter?.href)
  const choices = featuredChapter && featuredRevision !== undefined
    ? [{ ...featuredChapter, revision: featuredRevision, hook: current?.hook ?? featuredChapter.hook,
        image: current?.image ?? featuredChapter.image }, ...available]
    : available
  const teasers = choices.flatMap(episode => {
    const work = works.find(item => item.slug === episode.work && item.href === `/work/${episode.work}`)
    const hook = publicEpisodeHook(episode.hook)
    if (!work || !hook || !episode.image || !imageUrl(episode.image)) return []
    return [{ work, hook, image: episode.image, episode }]
  })
  const teaser = teasers.find(item => item.work.slug !== latest?.[0]?.work) ?? teasers[0]
  const work = teaser?.work ?? lead
  return {
    title: work.title,
    image: teaser?.image ?? work.image,
    description: teaser?.hook ?? work.intro,
    href: teaser?.episode.href ?? work.href,
    episode: teaser?.episode.href === latest?.[0]?.href ? undefined : teaser?.episode,
    action: teaser ? '查看本集' : '进入作品',
    companions: page.featured.filter(item => item.slug !== work.slug).slice(0, 2),
  }
}

export function titleSize(heading: string) {
  const length = Array.from(heading).length
  return length > 18 ? 'long' : length > 12 ? 'compact' : undefined
}

export function homeDiscovery(page: HomeAgentData, updates: HomeUpdates) {
  const [episode, ...rest] = updates.latest ?? []
  return {
    agent: homeAgentEntry(page, episode),
    hasLatest: Boolean(episode),
    recent: rest.map(item => ({
      key: item.work,
      title: item.workName,
      episode: item,
      href: item.href,
      image: latestEpisodeImage(item, page),
    })),
    feature: homeFeature(page, updates),
  }
}
