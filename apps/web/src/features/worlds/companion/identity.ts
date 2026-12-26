import type { CharacterCard } from '@anime/shared/knowledge'
import { roleplaySlug } from '../episode-roleplay-links'
import { buildCastIdMap } from '../roleplay-cast'
import type { CompanionIdentity } from './types'

export function buildCompanionAssetKey(workSlug: string, canonicalSlug: string): string {
  return `${workSlug}/${canonicalSlug}`
}

/**
 * Resolves a scene's `character` slug (or Ops `cast-*` alias) strictly against the work's own
 * published cast list. Display names, chat text, mentions, URL params, and portrait filenames
 * are never used to determine identity.
 */
export function resolveCompanionIdentity(params: {
  workSlug: string | undefined
  sceneCharacter: string | undefined
  cast: Pick<CharacterCard, 'slug' | 'name'>[] | undefined
}): CompanionIdentity | null {
  const { workSlug, sceneCharacter, cast } = params
  if (!workSlug || !roleplaySlug(workSlug)) return null
  if (!sceneCharacter || !roleplaySlug(sceneCharacter)) return null
  if (!Array.isArray(cast) || cast.length === 0) return null

  const castMap = buildCastIdMap(cast, workSlug)
  const canonicalSlug = castMap.get(sceneCharacter)
  if (!canonicalSlug || !roleplaySlug(canonicalSlug)) return null

  return {
    workSlug,
    canonicalSlug,
    assetKey: buildCompanionAssetKey(workSlug, canonicalSlug),
    rawSceneCharacter: sceneCharacter,
  }
}
