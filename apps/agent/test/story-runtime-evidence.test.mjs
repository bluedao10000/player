import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  assessRuntimeEvidence, buildRuntimeUnderstanding, collectRuntimeEvidence,
} from '../src/story-runtime-evidence.ts'

const id = key => `fixture/4/assertion/${key}`
function card(key, domain, predicate, text, options = {}) {
  return {
    id: id(key), kind: 'assertion', title: 'Test receipt', text, source: 'Reviewed archive', href: '/folio',
    assertionType: 'fact', domain, predicate, evidenceIds: ['fixture/4/prologue/evidence/1'], ...options,
  }
}
const a = card(1, 'event', 'event.completed', 'Rin opens the gate.', { subject: 'Rin', narrativeOrder: 1 })
const b = card(2, 'event', 'event.completed', 'Kai closes the gate.', {
  subject: 'Kai', narrativeOrder: 2,
  links: [{ kind: 'cause', targetId: a.id, evidenceId: 'fixture/4/prologue/evidence/1' }],
})
const pair = { subject: 'Rin', object: 'Kai' }
const initial = card(3, 'relationship', 'relationship.initial', 'Rin and Kai initially trust one another.', pair)
const conflict = card(4, 'relationship', 'relationship.conflict', 'The gate creates a conflict between Rin and Kai.', pair)
const change = card(5, 'relationship', 'relationship.change', 'Closing the gate changes the alliance.', {
  ...pair, assertionType: 'interpretation',
})
const narrative = card(6, 'narrative', 'narrative.contrast', 'The closing contrasts with opening the gate.', {
  assertionType: 'interpretation',
})
const awareness = card(7, 'character', 'knowledge.unaware', 'Kai does not know what is beyond the gate.', {
  subject: 'Kai', perspective: 'Kai', knowledgeScope: 'character',
})

test('reliability checks grounded primary coverage and only retries uncovered facets', () => {
  const mixed = { ...b, id: 'fixture/5/assertion/2', evidenceIds: ['fixture/5/prologue/evidence/1'] }
  const external = { ...b, id: id(8), evidenceIds: ['other/4/prologue/evidence/1'] }
  const context = collectRuntimeEvidence([a, mixed, external, narrative], { work: 'fixture', primaryCardIds: [a.id] })
  assert.deepEqual(context.candidates.map(({ evidence }) => evidence.evidence_id), [a.id, narrative.id])
  assert.deepEqual(assessRuntimeEvidence(context), { reliable: true, queries: [] })
  assert.deepEqual(assessRuntimeEvidence(context, [
    { query: 'Open the gate', cardIds: [a.id] },
    { query: 'Close the gate', cardIds: [mixed.id, external.id] },
    { query: 'Compare the two', cardIds: [narrative.id] },
  ]), { reliable: false, queries: ['Close the gate'] })
})

test('unambiguous typed knowledge needs no extraction and a mixed primary fails closed', async () => {
  const context = collectRuntimeEvidence([awareness], { work: 'fixture', primaryCardIds: [awareness.id] })
  const state = await buildRuntimeUnderstanding(context, 'Does Kai know?', () => assert.fail('Unexpected extraction'))
  assert.equal(state.knowledge[0].status, 'unaware')
  assert.deepEqual(state.knowledge[0].viewpoint, { kind: 'character', character_id: 'Kai' })
  const mixed = { ...b, id: 'fixture/5/assertion/2', evidenceIds: ['fixture/5/prologue/evidence/1'] }
  const ambiguous = collectRuntimeEvidence([a, mixed], { work: 'fixture', primaryCardIds: [a.id, mixed.id] })
  assert.equal(assessRuntimeEvidence(ambiguous).reliable, false)
  assert.equal((await buildRuntimeUnderstanding(ambiguous, 'What happens?')).evidence.length, 0)
})

test('structured extraction binds a four-layer snapshot, events, and distinct relationship actions', async () => {
  const context = collectRuntimeEvidence([a, b, initial, conflict, change, narrative, awareness], {
    work: 'fixture', primaryCardIds: [a.id], castNames: ['Rin', 'Kai'],
  })
  const state = await buildRuntimeUnderstanding(context, 'What changed their relationship?', async (_instructions, payload) => {
    assert.deepEqual(payload.receipts.map(receipt => receipt.id), [a, b, initial, conflict, change, narrative, awareness].map(receipt => receipt.id))
    return {
      events: [
        { cardId: a.id, quote: a.text, predicate: 'opens', arguments: { actor: 'Rin', target: 'gate' }, state: 'Completed' },
        { cardId: b.id, quote: b.text, predicate: 'closes', arguments: { actor: 'Kai', target: 'gate' }, state: 'Completed' },
        { cardId: awareness.id, quote: awareness.text, predicate: 'know', arguments: { actor: 'Kai' }, state: 'Completed' },
      ],
      relationships: [{
        initialCardId: initial.id, initialQuote: initial.text, conflictCardId: conflict.id, conflictQuote: conflict.text,
        changeCardId: change.id, changeQuote: change.text, aEventCardId: a.id, aRole: 'actor', bEventCardId: b.id, bRole: 'actor',
      }],
    }
  })
  assert.deepEqual(state.events.map(event => event.action.predicate), ['opens', 'closes'])
  assert.deepEqual(state.events[1].causal_parent_ids, [state.events[0].event_id])
  assert.deepEqual(state.evidence[0].character_ids, ['Rin'])
  assert.equal(state.observations.length, 5)
  assert.equal(state.knowledge.length, 5)
  assert.equal(state.interpretations.length, 2)
  assert.equal(state.narrative_meanings[0].interpretation_ids[0], state.interpretations[1].interpretation_id)
  assert.equal(state.relationships[0].character_b_behavior.action.arguments.actor, 'Kai')
  assert.equal(state.relationships[0].emotional_consequence.label, 'unsupported')
  assert.ok(Object.isFrozen(state.relationships[0].character_b_behavior.action.arguments))
})

test('malformed extraction preserves frozen facts and never establishes a new premise', async () => {
  const context = collectRuntimeEvidence([a, b, narrative], { work: 'fixture', primaryCardIds: [a.id] })
  const state = await buildRuntimeUnderstanding(context, 'What happened?', async () => ({
    events: [null, { cardId: a.id, quote: a.text, predicate: 'opens', arguments: { actor: 'invented' }, state: 'Completed' }],
    analyses: [{ cardId: narrative.id, quote: 'invented analysis', role: 'payoff' }],
    relationships: [{ initialCardId: 'invented' }],
  }))
  assert.equal(state.events[0].action.arguments.subject, 'Rin')
  assert.equal(state.interpretations[0].claim.arguments.statement, narrative.text)
  assert.equal(state.narrative_meanings[0].role, 'contrast')
  assert.deepEqual(state.relationships, [])
  const cancelled = new Error('cancelled')
  await assert.rejects(buildRuntimeUnderstanding(context, 'What happened?', async () => { throw cancelled }), cancelled)
})

test('a source passage keeps distinct actions in source order despite extraction order and duplicates', async () => {
  const text = 'Rin opens the gate, and Kai steps into the yard.'
  const passage = card(10, 'passage', 'observation', text, {
    id: 'fixture/4/prologue/evidence/1', kind: 'evidence', position: 3,
  })
  const context = collectRuntimeEvidence([passage], { work: 'fixture', primaryCardIds: [passage.id] })
  const open = { cardId: passage.id, quote: text, predicate: 'opens', arguments: { actor: 'Rin' }, state: 'Completed' }
  const move = { cardId: passage.id, quote: text, predicate: 'steps', arguments: { actor: 'Kai' }, state: 'Completed' }
  const state = await buildRuntimeUnderstanding(context, 'What happened at the gate?', async () => ({ events: [move, open, move] }))
  assert.deepEqual(state.events.map(event => event.action.predicate), ['opens', 'steps'])
  assert.ok(state.events[0].discourse_position < state.events[1].discourse_position)
  assert.equal(state.evidence[0].event_id, state.events[0].event_id)
  assert.deepEqual(state.knowledge[0].observation_ids, state.observations.map(row => row.observation_id))
})
