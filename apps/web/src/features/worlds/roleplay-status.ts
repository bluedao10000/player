import { getWorld, serverKnowledgeApiUrl, type CharacterCard, type ChapterCard } from '@anime/shared/knowledge'
import { episodeRoleplayHref, roleplayChapterHref, roleplaySlug } from './episode-roleplay-links'
import { latestRevision } from './latest-updates'
import { buildCastIdMap } from './roleplay-cast'
import { readableChapters } from './work-chat-data'

type Status = { title?: string; workTitle?: string; episode: number; status: 'aired' | 'scheduled'; revision?: number; characterAvailable?: boolean; characters?: string[] }

export async function publicRoleplayStatus(work: string, chapter: string, timeout: number, signal?: AbortSignal, character?: string | string[]): Promise<Status | undefined> {
  const server = typeof window === 'undefined'
  const origin = server ? serverKnowledgeApiUrl() : window.location.origin
  const prefix = server ? '/api/v1/reader/' : '/reader-auth/'
  const deadline = AbortSignal.timeout(timeout)
  try {
    const endpoint = new URL(`${prefix}roleplay/${encodeURIComponent(work)}/${encodeURIComponent(chapter)}/status`, origin)
    if (Array.isArray(character)) endpoint.searchParams.set('characters', character.join(','))
    else if (character) endpoint.searchParams.set('character', character)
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
    const characters = 'characters' in value && Array.isArray(value.characters)
      ? value.characters.filter(roleplaySlug) : undefined
    return { title, workTitle, episode: value.episode, status: value.status, revision, characterAvailable, characters }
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
    return [{ chapter, href: episodeRoleplayHref(canonical, { kind: 'character', revision: status.revision, character }) }]
  }))
  return candidates.flat()
}

type CharacterLinks = Map<string, { href: string; episode: number }>

// Published Ops scenes use cast- plus the first six SHA-256 bytes of the name.
// Only match names already visible and unambiguous in the work's public cast.
async function castIds(work: string, people: Pick<CharacterCard, 'slug' | 'name'>[]) {
  return buildCastIdMap(people, work)
}

// Focus on recent releases. Show each batch of matches as it arrives,
// without scanning hundreds of episodes on a long-running series.
export async function workRoleplayLinks(
  work: string,
  chapters: Pick<ChapterCard, 'slug' | 'episode'>[],
  characters: Pick<CharacterCard, 'slug' | 'name'>[],
  signal: AbortSignal,
  onMatch?: (links: CharacterLinks) => void,
  targetSlugs?: Iterable<string>,
) {
  const links: CharacterLinks = new Map()
  if (!roleplaySlug(work)) return links
  const ids = await castIds(work, characters)
  const scoped = targetSlugs ? new Set(targetSlugs) : undefined
  const remaining = new Set([...ids.values()].filter(slug => !scoped || scoped.has(slug)))
  const newest = chapters.filter(chapter => roleplaySlug(chapter.slug)).slice(-12).reverse()
  for (let i = 0; i < newest.length && remaining.size && !signal.aborted; i += 4) {
    const batch = newest.slice(i, i + 4)
    const previous = links.size
    const requested = [...ids.keys()].filter(id => remaining.has(ids.get(id)!))
    for (let j = 0; j < requested.length && !signal.aborted; j += 100) {
      const cast = requested.slice(j, j + 100)
      const statuses = await Promise.all(batch.map(chapter => publicRoleplayStatus(work, chapter.slug, 2500, signal, cast)))
      statuses.forEach((status, index) => {
        const chapter = batch[index]
        if (status?.status !== 'aired' || !status.revision || (chapter.episode && chapter.episode !== status.episode)) return
        for (const character of status.characters ?? []) {
          const slug = ids.get(character)
          if (!slug || !cast.includes(character) || !remaining.delete(slug)) continue
          const href = episodeRoleplayHref(roleplayChapterHref(work, chapter.slug),
            { kind: 'character', revision: status.revision, character })
          links.set(slug, { href, episode: status.episode })
        }
      })
    }
    if (links.size > previous && !signal.aborted) onMatch?.(new Map(links))
  }
  return links
}

export async function resolveCharacterRoleplay(
  work: string,
  character: Pick<CharacterCard, 'slug' | 'name'>,
  appearances: ChapterCard[],
  signal?: AbortSignal,
): Promise<{ href: string; episode?: number } | undefined> {
  if (!roleplaySlug(work) || !roleplaySlug(character.slug)) return undefined
  let ids = buildCastIdMap([character])

  const ordered = new Map<string, Pick<ChapterCard, 'slug' | 'episode'>>()
  try {
    const world = await getWorld(work)
    if (signal?.aborted) return undefined
    if (world.work.slug !== work) return undefined
    if (world.characters?.some(item => item.slug === character.slug))
      ids = buildCastIdMap(world.characters, work)
    for (const chapter of readableChapters(world)) {
      if (roleplaySlug(chapter.slug)) ordered.set(chapter.slug, chapter)
    }
  } catch {
    // Fall back to character appearances if work overview fetch fails.
  }
  for (const chapter of appearances) {
    if (roleplaySlug(chapter.slug) && !ordered.has(chapter.slug)) ordered.set(chapter.slug, chapter)
  }

  const cast = [...ids.keys()].filter(id => ids.get(id) === character.slug)
  if (!cast.length) return undefined
  const recent = [...ordered.values()].slice(-12).reverse()
  for (let i = 0; i < recent.length && !signal?.aborted; i += 4) {
    const batch = recent.slice(i, i + 4)
    const statuses = await Promise.all(
      batch.map(chapter => publicRoleplayStatus(work, chapter.slug, 2500, signal, cast)),
    )
    for (let idx = 0; idx < statuses.length; idx++) {
      const status = statuses[idx]
      const chapter = batch[idx]
      if (status?.status !== 'aired' || status.revision === undefined) continue
      const matched = status.characters?.find(id => cast.includes(id))
      if (!matched) continue
      return {
        href: episodeRoleplayHref(roleplayChapterHref(work, chapter.slug), {
          kind: 'character',
          revision: status.revision,
          character: matched,
        }),
        episode: status.episode,
      }
    }
  }
  return undefined
}
