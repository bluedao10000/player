import { serverKnowledgeApiUrl, type ChapterCard } from '@anime/shared/knowledge'
import { episodeRoleplayHref, roleplayChapterHref, roleplaySlug } from './episode-roleplay-links'
import { latestRevision } from './latest-updates'

type Status = { title?: string; workTitle?: string; episode: number; status: 'aired' | 'scheduled'; revision?: number; characterAvailable?: boolean }

export async function publicRoleplayStatus(work: string, chapter: string, timeout: number, signal?: AbortSignal, character?: string): Promise<Status | undefined> {
  const server = typeof window === 'undefined'
  const origin = server ? serverKnowledgeApiUrl() : window.location.origin
  const prefix = server ? '/api/v1/reader/' : '/reader-auth/'
  const deadline = AbortSignal.timeout(timeout)
  try {
    const endpoint = new URL(`${prefix}roleplay/${encodeURIComponent(work)}/${encodeURIComponent(chapter)}/status`, origin)
    if (character) endpoint.searchParams.set('character', character)
    const response = await fetch(endpoint, {
      cache: 'no-store', credentials: 'omit', redirect: 'error', signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    })
    if (!response.ok) {
      await response.body?.cancel()
      return
    }
    const value: unknown = await response.json()
    if (typeof value !== 'object' || value === null || !('episode' in value) || !('status' in value) ||
      typeof value.episode !== 'number' || !Number.isSafeInteger(value.episode) || value.episode < 1 ||
      (value.status !== 'aired' && value.status !== 'scheduled')) return
    const title = 'title' in value && typeof value.title === 'string' ? value.title : undefined
    const workTitle = 'workTitle' in value && typeof value.workTitle === 'string' ? value.workTitle : undefined
    const revision = 'revision' in value ? latestRevision(value.revision) : undefined
    const characterAvailable = 'characterAvailable' in value && typeof value.characterAvailable === 'boolean'
      ? value.characterAvailable : undefined
    return { title, workTitle, episode: value.episode, status: value.status, revision, characterAvailable }
  } catch {
    return
  }
}

export async function characterRoleplayLinks(work: string, character: string, appearances: ChapterCard[], signal?: AbortSignal) {
  if (!roleplaySlug(work) || !roleplaySlug(character)) return []
  const chapters = [...new Map(appearances.filter(chapter => roleplaySlug(chapter.slug))
    .map(chapter => [chapter.slug, chapter])).values()].slice(-8).reverse()
  const candidates = await Promise.all(chapters.map(async chapter => {
    const status = await publicRoleplayStatus(work, chapter.slug, 2500, signal, character)
    if (status?.status !== 'aired' || status.revision === undefined || status.characterAvailable !== true) return []
    const canonical = roleplayChapterHref(work, chapter.slug)
    const story = '/story/' + chapter.slug
    const path = work === 'tidepost' && chapter.href === story ? story : canonical
    return [{ chapter, href: episodeRoleplayHref(path, { kind: 'character', revision: status.revision, character }) }]
  }))
  return candidates.flat()
}
