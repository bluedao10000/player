import { isDeepStrictEqual } from 'node:util'
import type { ExplorationCard } from '@anime/shared/exploration'
import { isAssertion, type Assertion } from './story-intelligence.ts'
import { publishedPassage } from './story-reasoning.ts'

/** Source adapters return only cards already visible at the reader's pinned release and progress.
 * An index lives for one request. It never carries evidence between readers or branches. */
export type WorldbookEntry = Pick<
  Assertion,
  'id' | 'title' | 'subject' | 'object' | 'domain' | 'predicate' | 'links'
>
export type WorldbookSource = {
  index(): readonly WorldbookEntry[]
  read(ids: readonly string[]): readonly Assertion[]
}

function terms(value: string) {
  return (
    value
      .normalize('NFKC')
      .toLowerCase()
      .match(/[\p{Script=Han}]|[\p{L}\p{N}]+/gu) ?? []
  )
}

function vector(value: string) {
  const words = terms(value)
  const counts = new Map<string, number>()
  for (const [i, word] of words.entries()) {
    counts.set(word, (counts.get(word) ?? 0) + 1)
    if (i) {
      const pair = words[i - 1] + '\u0001' + word
      counts.set(pair, (counts.get(pair) ?? 0) + 1)
    }
  }
  return counts
}

function cosine(a: Map<string, number>, b: Map<string, number>) {
  let dot = 0,
    normA = 0,
    normB = 0
  for (const [key, count] of a) {
    dot += count * (b.get(key) ?? 0)
    normA += count * count
  }
  for (const count of b.values()) normB += count * count
  return dot / (Math.sqrt(normA * normB) || 1)
}

export function retrieveWorldbook(
  source: WorldbookSource,
  version: string,
  question: string,
  limit: number,
): Assertion[] {
  if (!Number.isSafeInteger(limit) || limit <= 0) return []
  const index = source.index().filter((entry) => entry.id.startsWith(version + '/'))
  const query = vector(question)
  const ranked = index
    .map((entry, order) => {
      const labels = [entry.title, entry.subject, entry.object, entry.domain, entry.predicate]
        .filter(Boolean)
        .join(' ')
      const exact = [entry.title, entry.subject, entry.object].some(
        (label) => label && question.toLowerCase().includes(label.toLowerCase()),
      )
      return { entry, order, score: Number(exact) + cosine(query, vector(labels)) }
    })
    .sort((a, b) => b.score - a.score || a.order - b.order)
  const byId = new Map(index.map((row) => [row.id, row]))
  const selected = new Set<string>()
  for (const { entry } of ranked) {
    selected.add(entry.id)
    if (selected.size >= limit) break
    for (const link of entry.links ?? []) {
      if (byId.has(link.targetId) && link.evidenceId.startsWith(version + '/')) selected.add(link.targetId)
      if (selected.size >= limit) break
    }
    if (selected.size >= limit) break
  }
  const cards = new Map(source.read([...selected]).map((card) => [card.id, card]))
  return [...selected].flatMap((id) => {
    const card = cards.get(id)
    return card &&
      card.evidenceIds.length &&
      card.evidenceIds.every((anchor) => anchor.startsWith(version + '/'))
      ? [card]
      : []
  })
}

export function receiptWorldbook(cards: readonly Assertion[]): WorldbookSource {
  const byId = new Map<string, Assertion>()
  const conflicts = new Set<string>()
  for (const card of cards) {
    const previous = byId.get(card.id)
    if (
      previous &&
      !isDeepStrictEqual({ ...previous, retrievedAt: undefined }, { ...card, retrievedAt: undefined })
    ) {
      conflicts.add(card.id)
    } else {
      byId.set(card.id, card)
    }
  }
  for (const id of conflicts) byId.delete(id)
  return {
    index: () =>
      [...byId.values()].map(({ id, title, subject, object, domain, predicate, links }) => ({
        id,
        title,
        subject,
        object,
        domain,
        predicate,
        links,
      })),
    read: (ids) => ids.flatMap((id) => byId.get(id) ?? []),
  }
}

export function sceneEvidence(
  cards: readonly ExplorationCard[],
  work: string,
  version: number,
  question: string,
) {
  const assertions = cards.flatMap((card) =>
    isAssertion(card) ? [card] : (publishedPassage(card, work, card.id.split('/')[2]) ?? []),
  )
  return retrieveWorldbook(receiptWorldbook(assertions), work + '/' + version, question, 16)
}
