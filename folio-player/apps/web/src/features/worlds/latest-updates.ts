import { serverKnowledgeApiUrl } from '@anime/shared/knowledge'
import { parseWeeklyUpdate, type WeeklyUpdate } from './weekly-updates'

export type LatestUpdate = WeeklyUpdate & {
  status: 'aired'
  airedAt: string
  availableAt: string
  revision: number
  href: string
  image?: string
  hook?: string
}

const path = '/api/v1/knowledge/latest-updates?region=cn'
const publicCover = /^\/(?:art\/(?:[a-z0-9_-]+\/)*[a-z0-9_-]+\.(?:webp|jpe?g|png)|i\/(?:[a-f0-9]{64}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}))$/i

export function latestRevision(value: unknown) {
  const revision = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value
  return typeof revision === 'number' && Number.isSafeInteger(revision) && revision > 0 ? revision : undefined
}

export function publicEpisodeHook(value: unknown) {
  if (typeof value !== 'string' || /https?:|www\.|[<>\r\n\v\f\u0085\u2028\u2029]/iu.test(value)) return undefined
  const hook = value.trim()
  return /[?？]$/u.test(hook) && Array.from(hook).length <= 90 ? hook : undefined
}

function parseLatestUpdates(input: unknown): LatestUpdate[] | null {
  if (!input || typeof input !== 'object' || !('items' in input) || !Array.isArray(input.items)) return null
  const updates = new Map<string, LatestUpdate>()
  for (const item of input.items as unknown[]) {
    const episode = parseWeeklyUpdate(item)
    if (!episode?.airedAt || episode.status !== 'aired' || updates.has(episode.work) || !item || typeof item !== 'object' ||
      !('revision' in item) || typeof item.revision !== 'number' || !Number.isSafeInteger(item.revision) || item.revision < 1 ||
      !('availableAt' in item) || typeof item.availableAt !== 'string' || !Number.isFinite(Date.parse(item.availableAt)) ||
      Date.parse(item.availableAt) < Date.parse(episode.airedAt) || !('href' in item) ||
      item.href !== `/work/${episode.work}/chapter/${episode.chapter}` &&
        (episode.work !== 'tidepost' || item.href !== `/story/${episode.chapter}`)) continue
    const image = 'image' in item && typeof item.image === 'string' && publicCover.test(item.image) ? item.image : undefined
    const hook = 'hook' in item ? publicEpisodeHook(item.hook) : undefined
    updates.set(episode.work, {
      ...episode, airedAt: episode.airedAt, status: episode.status, revision: item.revision,
      availableAt: item.availableAt, href: item.href, image, hook,
    })
    if (updates.size === 12) break
  }
  return [...updates.values()]
}

export async function latestUpdates(signal?: AbortSignal, home = false) {
  try {
    const origin = typeof window === 'undefined' ? serverKnowledgeApiUrl() : window.location.origin
    const deadline = AbortSignal.timeout(2500)
    const response = await fetch(new URL(home ? path + '&home=1' : path, origin), {
      cache: 'no-cache', redirect: 'error', signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    })
    if (!response.ok) {
      await response.body?.cancel()
      return null
    }
    return parseLatestUpdates(await response.json())
  } catch {
    return null
  }
}
