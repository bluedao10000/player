import { serverKnowledgeApiUrl } from '@anime/shared/knowledge'

export type WeeklyUpdate = {
  work: string
  chapter: string
  workName: string
  episode: number
  status: 'aired' | 'scheduled'
}

export const weeklyUpdatesPath = '/api/v1/knowledge/weekly-updates'
export const weeklyWatchesAction = 'weekly-watches'
const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

export function episodeKey(item: Pick<WeeklyUpdate, 'work' | 'chapter'>) {
  return item.work + '/' + item.chapter
}

export function weeklyChapterHref(item: WeeklyUpdate, locale?: string) {
  const path = locale ? '/' + locale + '/anime/' : '/work/'
  return path + item.work + '/chapter/' + item.chapter + '?roleplay=1#episode-roleplay'
}

function parseUpdates(input: unknown): WeeklyUpdate[] {
  if (!input || typeof input !== 'object' || !('items' in input) || !Array.isArray(input.items)) return []
  const items: unknown[] = input.items
  const updates = new Map<string, WeeklyUpdate>()
  for (const item of items) {
    if (!item || typeof item !== 'object' || !('work' in item) || !('chapter' in item) ||
        !('workName' in item) || !('episode' in item) || !('status' in item) ||
        typeof item.work !== 'string' || !slug.test(item.work) ||
        typeof item.chapter !== 'string' || !slug.test(item.chapter) ||
        typeof item.workName !== 'string' || !item.workName.trim() ||
        typeof item.episode !== 'number' || !Number.isSafeInteger(item.episode) || item.episode < 1 ||
        item.status !== 'aired' && item.status !== 'scheduled') continue
    const { work, chapter, workName, episode, status } = item
    updates.set(episodeKey({ work, chapter }), { work, chapter, workName, episode, status })
    if (updates.size === 24) break
  }
  return [...updates.values()]
}

export async function weeklyUpdates(region: 'cn' | 'global', origin?: string) {
  try {
    const base = typeof window === 'undefined' ? origin ?? serverKnowledgeApiUrl() : window.location.origin
    const url = new URL(weeklyUpdatesPath, base)
    url.searchParams.set('region', region)
    const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(2500) })
    if (!response.ok) {
      await response.body?.cancel()
      return []
    }
    return parseUpdates(await response.json())
  } catch {
    return []
  }
}

export function weeklyWatchQuery(items: WeeklyUpdate[]) {
  const query = new URLSearchParams()
  for (const item of items) {
    if (item.status === 'aired') query.append('episode', episodeKey(item))
  }
  return query.toString()
}

export function parseWeeklyWatches(input: unknown): Set<string> | undefined {
  if (!input || typeof input !== 'object' || !('watched' in input) || !Array.isArray(input.watched)) return
  return new Set(input.watched.filter((value: unknown): value is string => typeof value === 'string'))
}
