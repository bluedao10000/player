import { serverKnowledgeApiUrl } from '@anime/shared/knowledge'

export type WeeklyUpdate = {
  work: string
  chapter: string
  workName: string
  airedAt?: string
  episode: number
  status: 'aired' | 'scheduled'
}

export const weeklyUpdatesPath = '/api/v1/knowledge/weekly-updates'
export const weeklyWatchesAction = 'weekly-watches'
export const weeklyFollowsAction = 'weekly-follows'
const weeklyLimit = 24
const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

export function episodeKey(item: Pick<WeeklyUpdate, 'work' | 'chapter'>) {
  return item.work + '/' + item.chapter
}

export function weeklyChapterHref(item: WeeklyUpdate, locale?: string, resume = false) {
  const path = locale ? '/' + locale + '/anime/' : '/work/'
  return path + item.work + '/chapter/' + item.chapter + '?roleplay=1' + (resume ? '&continue=1' : '') + '#episode-roleplay'
}

function parseUpdates(input: unknown): WeeklyUpdate[] | null {
  if (!input || typeof input !== 'object' || !('items' in input) || !Array.isArray(input.items)) return null
  const items: unknown[] = input.items
  const updates = new Map<string, WeeklyUpdate>()
  for (const item of items) {
    const update = parseWeeklyUpdate(item)
    if (update) updates.set(episodeKey(update), update)
  }
  return [...updates.values()]
}

export function parseWeeklyUpdate(item: unknown): WeeklyUpdate | undefined {
  if (!item || typeof item !== 'object' || !('work' in item) || !('chapter' in item) ||
      !('workName' in item) || !('episode' in item) || !('status' in item) ||
      typeof item.work !== 'string' || !slug.test(item.work) ||
      typeof item.chapter !== 'string' || !slug.test(item.chapter) ||
      typeof item.workName !== 'string' || !item.workName.trim() ||
      typeof item.episode !== 'number' || !Number.isSafeInteger(item.episode) || item.episode < 1 ||
      item.status !== 'aired' && item.status !== 'scheduled') return
  const { work, chapter, workName, episode, status } = item
  const airedAt = 'airedAt' in item && typeof item.airedAt === 'string' && Number.isFinite(Date.parse(item.airedAt))
    ? item.airedAt : undefined
  return { work, chapter, workName, episode, status, airedAt }
}

export async function weeklyUpdates(region: 'cn' | 'global', origin?: string) {
  try {
    const base = typeof window === 'undefined' ? origin ?? serverKnowledgeApiUrl() : window.location.origin
    const url = new URL(weeklyUpdatesPath, base)
    url.searchParams.set('region', region)
    const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(2500) })
    if (!response.ok) {
      await response.body?.cancel()
      return null
    }
    return parseUpdates(await response.json())
  } catch {
    return null
  }
}

export function weeklyRows(updates: WeeklyUpdate[], follows?: Set<string>, progress?: WeeklyProgress) {
  if (!follows?.size) return updates.slice(0, weeklyLimit)
  const { watched, chatted } = progress ?? {}
  const followed = updates.filter(item => follows.has(item.work))
  const toWatch = followed.filter(item => item.status === 'aired' && !watched?.has(episodeKey(item)))
  const toAir = followed.filter(item => item.status === 'scheduled')
    .sort((first, second) => (first.airedAt ? Date.parse(first.airedAt) : Infinity) - (second.airedAt ? Date.parse(second.airedAt) : Infinity))
  const done = followed.filter(item => item.status === 'aired' && watched?.has(episodeKey(item)))
  const continueChat = done.filter(item => chatted?.has(episodeKey(item)))
  const finished = done.filter(item => !chatted?.has(episodeKey(item)))
  return [...toWatch, ...continueChat, ...finished, ...toAir, ...updates.filter(item => !follows.has(item.work))].slice(0, weeklyLimit)
}

export function weeklyLocalTime(airedAt: string | undefined, locale: string, timeZone?: string) {
  if (!airedAt) return ''
  return new Intl.DateTimeFormat(locale, {
    month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone,
  }).format(new Date(airedAt))
}

export function parseWeeklyFollows(input: unknown): Set<string> | undefined {
  if (!input || typeof input !== 'object' || !('works' in input) || !Array.isArray(input.works)) return
  if (!input.works.every((work: unknown) => typeof work === 'string' && slug.test(work))) return
  return new Set(input.works)
}

export type WeeklyProgress = { watched: Set<string>; chatted: Set<string> }

export async function readWeeklyWatches(items: WeeklyUpdate[], fetchBatch: (query: string) => Promise<unknown>) {
  const episodes = items.filter(item => item.status === 'aired').map(episodeKey)
  const batches = []
  for (let start = 0; start < episodes.length; start += weeklyLimit) {
    const query = new URLSearchParams()
    for (const episode of episodes.slice(start, start + weeklyLimit)) query.append('episode', episode)
    batches.push(fetchBatch(query.toString()))
  }
  const watched = new Set<string>()
  const chatted = new Set<string>()
  for (const result of await Promise.all(batches)) {
    if (!result || typeof result !== 'object' || !('watched' in result) || !Array.isArray(result.watched)) {
      throw new Error('Invalid weekly watches')
    }
    for (const key of result.watched) {
      if (typeof key !== 'string') throw new Error('Invalid weekly watch')
      watched.add(key)
    }
    if ('chatted' in result && Array.isArray(result.chatted)) {
      const batchWatched = new Set(result.watched)
      for (const key of result.chatted) {
        if (typeof key === 'string' && batchWatched.has(key)) chatted.add(key)
      }
    }
  }
  return { watched, chatted }
}
