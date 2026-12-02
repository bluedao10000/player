import { renderSegments, type Assertion, type Segment } from './story-intelligence.ts'

// Gin rejects the entire turn if the story reply cites more than this many cards.
export const STORY_CITATION_LIMIT = 16

export function selectStoryEvidence(
  cards: readonly Assertion[],
  primaryIds: readonly string[],
  facetIds: readonly (readonly string[])[] = [],
): Assertion[] {
  const byId = new Map(cards.map(card => [card.id, card]))
  if (byId.size <= STORY_CITATION_LIMIT) return [...byId.values()]

  const viewpoints = new Map<string, string[]>()
  const passages = new Map<string, string[]>()
  for (const card of byId.values()) {
    if (card.perspective) {
      const group = viewpoints.get(card.perspective) ?? []
      group.push(card.id)
      viewpoints.set(card.perspective, group)
    }
    if (card.kind === 'evidence') {
      const chapter = card.id.split('/')[2] ?? ''
      const group = passages.get(chapter) ?? []
      group.push(card.id)
      passages.set(chapter, group)
    }
  }

  const selected = new Map<string, Assertion>()
  const groups = [primaryIds, ...viewpoints.values(), ...facetIds, ...passages.values()]
    .map(ids => ids.filter(id => byId.has(id)).values())
  // Give each materially different facet a chance before a long primary-tool
  // receipt fills the budget. Repeated evidence never consumes another slot.
  let active = groups
  while (selected.size < STORY_CITATION_LIMIT && active.length) {
    const pending: typeof groups = []
    for (const group of active) {
      let next = group.next()
      while (!next.done && selected.has(next.value)) next = group.next()
      if (next.done) continue
      selected.set(next.value, byId.get(next.value)!)
      if (selected.size === STORY_CITATION_LIMIT) break
      pending.push(group)
    }
    active = pending
  }
  for (const card of byId.values()) {
    if (selected.size === STORY_CITATION_LIMIT) break
    selected.set(card.id, card)
  }
  return [...selected.values()]
}

// Restored turns may reuse a draft made before evidence was bounded. Keep
// complete reviewed segments and their citations, retaining a primary source.
export function boundStorySegments(
  segments: readonly Segment[],
  primaryIds: readonly string[],
  english: boolean,
  suffix: string,
): Segment[] {
  const primary = segments.findIndex(segment => segment.cardIds.some(id => primaryIds.includes(id)))
  const ordered = primary < 0 ? [...segments] :
    [segments[primary], ...segments.slice(0, primary), ...segments.slice(primary + 1)]
  const kept = new Set<Segment>()
  const cited = new Set<string>()
  let chars = [...suffix].length
  for (const segment of ordered) {
    const additions = new Set(segment.cardIds.filter(id => !cited.has(id)))
    const length = [...renderSegments([segment], english)].length + (kept.size ? 2 : 0)
    if (kept.size === 12 || chars + length > 6000 || cited.size + additions.size > STORY_CITATION_LIMIT) continue
    kept.add(segment)
    chars += length
    for (const id of additions) cited.add(id)
  }
  return segments.filter(segment => kept.has(segment))
}
