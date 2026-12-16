import { siteOrigin } from '../../site'

export type EpisodeRoleplayTarget =
  | { kind: 'episode'; revision?: number }
  | { kind: 'character'; revision: number; character: string }
  | { kind: 'scene'; revision: number; character: string; scene: string }
  | { kind: 'invalid' }

export function roleplaySlug(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z0-9][a-z0-9_-]{0,159}$/.test(value)
}

export function episodeRoleplayRequested(roleplay: unknown, targeted: boolean) {
  const values = Array.isArray(roleplay) ? roleplay : [roleplay]
  return values.some(value => value === '1' || value === 1) || (roleplay !== undefined && targeted)
}

export function episodeRoleplayTarget(search: URLSearchParams): EpisodeRoleplayTarget {
  const parameters = ['roleplay', 'latestRevision', 'roleScene', 'roleCharacter']
  if (search.get('roleplay') !== '1' || parameters.some(key => search.getAll(key).length > 1)) return { kind: 'invalid' }
  const rawRevision = search.get('latestRevision')
  const revision = rawRevision && /^[1-9][0-9]*$/.test(rawRevision) ? Number(rawRevision) : undefined
  if (rawRevision !== null && (revision === undefined || !Number.isSafeInteger(revision))) return { kind: 'invalid' }
  const scene = search.get('roleScene')
  const character = search.get('roleCharacter')
  if (scene === null && character === null) return { kind: 'episode', revision }
  if (revision === undefined || !roleplaySlug(character)) return { kind: 'invalid' }
  if (scene === null) return { kind: 'character', revision, character }
  return roleplaySlug(scene) ? { kind: 'scene', revision, character, scene } : { kind: 'invalid' }
}

export function episodeRoleplayHref(path: string, target: Exclude<EpisodeRoleplayTarget, { kind: 'invalid' }> = { kind: 'episode' }) {
  const search = new URLSearchParams({ roleplay: '1' })
  if (target.revision !== undefined) search.set('latestRevision', String(target.revision))
  if (target.kind === 'scene') search.set('roleScene', target.scene)
  if (target.kind !== 'episode') search.set('roleCharacter', target.character)
  return path + '?' + search.toString() + '#episode-roleplay'
}

export function roleplayChapterHref(work: string, chapter: string) {
  return '/work/' + encodeURIComponent(work) + '/chapter/' + encodeURIComponent(chapter)
}

export function sharedRoleplayHref(work: string, chapter: string, revision: number | undefined, scene: string, character: string | undefined) {
  if (!roleplaySlug(work) || !roleplaySlug(chapter) || !roleplaySlug(scene) || !roleplaySlug(character) ||
      revision === undefined || !Number.isSafeInteger(revision) || revision < 1) return undefined
  return siteOrigin + episodeRoleplayHref(roleplayChapterHref(work, chapter), { kind: 'scene', revision, scene, character })
}
