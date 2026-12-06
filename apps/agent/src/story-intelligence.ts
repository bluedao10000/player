import type { ExplorationCard } from '@anime/shared/exploration'

export type Assertion = ExplorationCard & { assertionType: 'fact' | 'interpretation'; predicate: string; domain: string; evidenceIds: string[] }
export function isAssertion(card: ExplorationCard): card is Assertion {
  return card.kind === 'assertion' && (card.assertionType === 'fact' || card.assertionType === 'interpretation') &&
    !!card.predicate && !!card.domain && Array.isArray(card.evidenceIds) && card.evidenceIds.length > 0 &&
    card.evidenceIds.every(id => typeof id === 'string' && id.trim() !== '') && !!card.source && !!card.href
}
