import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { test } from 'node:test'
import {
  assessRuntimeEvidence, buildRuntimeUnderstanding, collectRuntimeEvidence,
} from '../src/story-runtime-evidence.ts'

import { reasonStoryUnderstanding } from '../src/story-runtime-reasoning.ts'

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

test('supplemental lookups cannot replace a primary receipt with conflicting content', () => {
  const scope = { work: 'fixture', primaryCardIds: [a.id] }
  const duplicate = { ...structuredClone(a), retrievedAt: '2026-12-03T08:00:00Z' }
  assert.equal(assessRuntimeEvidence(collectRuntimeEvidence([a, duplicate], scope)).reliable, true)
  const conflict = { ...a, text: 'Rin never opened the gate.' }
  for (const inputs of [[a, conflict, duplicate, b], [conflict, a, b]]) {
    const context = collectRuntimeEvidence(inputs, scope)
    assert.deepEqual(context.candidates.map(candidate => candidate.card.id), [b.id])
    assert.equal(assessRuntimeEvidence(context).reliable, false)
  }
})

test('an archived passage supports the immediate effect of both partners withholding answers', async () => {
  const archive = new URL('../../../evals/story-runtime/confirmed/D/checkpoints.json.gz', import.meta.url)
  const cases = JSON.parse(gunzipSync(readFileSync(archive)))
  const receipt = cases.find(row => row.id === 'bebop-partners').checkpoint.journal
    .find(entry => entry.stage === 'retrieval').value.cards.find(card => card.kind === 'evidence' && card.text.includes('杰特因为搭档'))
  const id = receipt.id
  const context = collectRuntimeEvidence([receipt], { work: 'cowboy-bebop-tv', primaryCardIds: [id], castNames: ['斯派克', '杰特'] })
  const events = [
    { cardId: id, quote: receipt.text.split('。')[0], predicate: '不肯', arguments: { actor: '斯派克' }, state: 'Completed' },
    { cardId: id, quote: receipt.text.split('；')[1], predicate: '没有透露', arguments: { actor: '杰特' }, state: 'Completed' },
  ]
  const relationship = {
    initialCardId: id, initialQuote: '搭档', conflictCardId: id, conflictQuote: '仍然沉默而恼火',
    changeCardId: id, changeQuote: '两人都无法从对方那里得到完整答案',
    aCharacter: '斯派克', bCharacter: '杰特', aEventCardId: id, bEventCardId: id,
    aRole: 'actor', bRole: 'actor', aPredicate: '不肯', bPredicate: '没有透露',
    emotionCardId: id, emotionQuote: '杰特因为搭档在这种时候仍然沉默而恼火', emotionLabel: 'explicit_emotion', emotionCharacter: '杰特',
  }
  const snapshot = changeQuote => buildRuntimeUnderstanding(context, '搭档之间的沉默有什么后果？', async () => ({
    events, relationships: [{ ...relationship, changeQuote }],
  }))
  const result = (await snapshot(relationship.changeQuote)).relationships
  assert.equal(result.length, 1)
  assert.equal(result[0].relationship_change.relation, relationship.changeQuote)
  assert.equal(result[0].emotional_consequence.label, 'explicit_emotion')
  assert.equal(result[0].emotional_consequence.character_id, '杰特')
  assert.deepEqual(result[0].evidence.map(row => row.evidence_id), [id])
  assert.deepEqual((await snapshot('两人不再信任对方')).relationships, [])
  assert.deepEqual((await snapshot(relationship.conflictQuote)).relationships, [])
})

test('a cause revealed in flashback reaches reasoning when its story time precedes the effect', async () => {
  const cause = { ...a, text: 'In a flashback Rin opens the gate.', narrativeOrder: 2, storyFrom: 1, storyTo: 1 }
  const effect = { ...b, narrativeOrder: 1, storyFrom: 2, storyTo: 2 }
  const extracted = { cardId: cause.id, quote: cause.text, predicate: 'opens', arguments: { actor: 'Rin' },
    state: 'Completed', timeRelation: 'ANALEPSIS' }
  async function capture(prior) {
    const context = collectRuntimeEvidence([effect, prior], { work: 'fixture', primaryCardIds: [effect.id] })
    return buildRuntimeUnderstanding(context, 'Why did Kai close the gate?', async () => ({ events: [extracted] }))
  }

  const state = await capture(cause)
  const [second, first] = state.events
  assert.equal(first.time_relation_tag, 'ANALEPSIS')
  assert(first.discourse_position > second.discourse_position)
  assert.deepEqual(second.causal_parent_ids, [first.event_id])
  const conclusion = reasonStoryUnderstanding(state, { category: 'causal' }).main_conclusion
  assert.equal(conclusion.kind, 'causal_link')
  assert.equal(conclusion.link.cause_event_id, first.event_id)
  assert.equal(conclusion.link.effect_event_id, second.event_id)
  for (const boundary of [undefined, 3]) {
    const rejected = await capture({ ...cause, storyTo: boundary })
    assert.deepEqual(rejected.events[0].causal_parent_ids, [])
    assert.notEqual(reasonStoryUnderstanding(rejected, { category: 'causal' }).main_conclusion?.kind, 'causal_link')
  }
})

test('equal-time causal cycles are withheld without erasing a separately supported edge', async () => {
  const link = targetId => ({ kind: 'cause', targetId, evidenceId: a.evidenceIds[0] })
  const make = (key, parents) => ({
    ...a, id: id(key), narrativeOrder: key, storyFrom: 1, storyTo: 1, links: parents.map(parent => link(id(parent))),
  })
  const cards = [make(1, [2]), make(2, [3]), make(3, [1]), make(4, [3])]
  for (const order of [cards, cards.toReversed()]) {
    const context = collectRuntimeEvidence(order, { work: 'fixture', primaryCardIds: [cards[3].id] })
    const state = await buildRuntimeUnderstanding(context, 'Which action came first?')
    for (const event of state.events) {
      const expected = event.event_id === 'event:' + id(4) ? ['event:' + id(3)] : []
      assert.deepEqual(event.causal_parent_ids, expected)
    }
  }
})

test('v2 preserves published anchors and confidence without elevating an interpretation to fact', async () => {
  const context = collectRuntimeEvidence([a, {...change, confidence: 0.65}], {work:'fixture', primaryCardIds:[a.id]})
  const state = await buildRuntimeUnderstanding(context, 'What changed?', undefined, 2)
  const { restoreStoryUnderstandingState } = await import('../src/story-understanding-state.ts')
  const restored = restoreStoryUnderstandingState(JSON.stringify(state))
  assert.equal(restored.schema_version, 2)
  const [fact, interpretation] = restored.evidence
  assert.deepEqual(fact.provenance, {
    assertion_type:'fact', source:a.source, href:a.href, anchors:a.evidenceIds, confidence:null,
  })
  assert.equal(interpretation.provenance.confidence, 0.65)
  assert.equal(interpretation.provenance.assertion_type, 'interpretation')
  assert(Object.isFrozen(fact.provenance.anchors))
  for (const corrupt of [
    row => { row.evidence_type = 'grounded' },
    row => { row.provenance.anchors[0] = 'fixture/5/other' },
    row => { row.provenance.confidence = 2 },
    row => { delete row.provenance },
  ]) {
    const input = structuredClone(state)
    corrupt(input.evidence[1])
    assert.throws(() => restoreStoryUnderstandingState(JSON.stringify(input)), TypeError)
  }
})

test('foundation retains grounded actions from different chapters without inventing a narrative order or causal edge', async () => {
  const cards = [a, b].map((source, i) => ({...source, narrativeOrder:undefined, position:1,
    evidenceIds:['fixture/4/chapter-'+i+'/evidence/1']}))
  cards[1].links = [{kind:'cause',targetId:a.id,evidenceId:cards[1].evidenceIds[0]}]
  const context = collectRuntimeEvidence(cards,{work:'fixture',primaryCardIds:cards.map(c=>c.id)})
  const legacy = await buildRuntimeUnderstanding(context,'How are the actions related?',undefined,1)
  assert.equal(legacy.events.length,0)
  const revised = await buildRuntimeUnderstanding(context,'How are the actions related?',undefined,2)
  assert.deepEqual(revised.events.map(e=>e.discourse_position),[null,null])
  assert.deepEqual(revised.events.map(e=>e.causal_parent_ids),[[],[]])
  assert.deepEqual(revised.events.map(e=>e.evidence[0].evidence_id),[a.id,b.id])
})
