import type { ExplorationCard } from '@anime/shared/exploration'
import type { Assertion } from './story-intelligence.ts'

export function publishedPassage(card: ExplorationCard, work: string, chapter: string): Assertion | undefined {
  // The original ID travels unchanged through the audit and the Gin citation check.
  const [w, version, ch, group] = card.id.split('/')
  if (card.kind !== 'evidence' || w !== work || !/^\d+$/.test(version) || ch !== chapter ||
    group !== 'evidence' || !card.source || !card.href || !card.text.trim()) return
  return {...card, domain: 'passage', predicate: 'observation', assertionType: 'fact', evidenceIds: [card.id]}
}
