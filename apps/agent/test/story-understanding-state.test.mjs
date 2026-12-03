import assert from 'node:assert/strict'
import test from 'node:test'
import {
  canTransitionStoryEvent,
  freezeStoryUnderstandingState,
  restoreStoryUnderstandingState,
  serializeStoryUnderstandingState,
  validateStoryUnderstandingState,
} from '../src/story-understanding-state.ts'

function stateInput() {
  const work_version = 'fixture/original'
  const handover = { predicate: 'hand_over', arguments: { actor: 'a', recipient: 'b', item: 'food' } }
  const acceptance = { predicate: 'accept', arguments: { actor: 'b', item: 'food' } }
  const bind = id => ({ evidence_id: id, evidence_type: 'grounded', strength: 'specific_data' })
  const event = (event_id, order, action, causal_parent_ids) => ({
    event_id,
    narrative_time_interval: { start: order, end: order },
    discourse_position: order,
    time_relation_tag: 'NORMAL',
    state: 'Completed',
    action,
    preconditions: [],
    postconditions: [],
    forbidden_changes: [],
    epistemic_scope: { character_ids: ['b'], knowledge_ids: ['k1'] },
    causal_parent_ids,
    evidence: [bind(event_id + '-source')],
  })
  return {
    schema_version: 1,
    work_version,
    evidence: [
      ['e1', 1, 'A hands the food to B.'],
      ['e2', 2, 'B accepts the food.'],
    ].map(([id, order, source_text]) => ({
      evidence_id: id + '-source',
      source_id: 'scene-1',
      work_version,
      event_id: id,
      character_ids: ['a', 'b'],
      story_time: { start: order, end: order },
      reveal_time: order,
      reader_visibility: 'visible',
      evidence_type: 'grounded',
      source_text,
    })),
    events: [event('e1', 1, handover, []), event('e2', 2, acceptance, ['e1'])],
    observations: [{ observation_id: 'o1', event_id: 'e1', proposition: handover, evidence: [bind('e1-source')] }],
    knowledge: [{
      knowledge_id: 'k1',
      viewpoint: { kind: 'character', character_id: 'b' },
      status: 'knows',
      proposition: handover,
      observation_ids: ['o1'],
      evidence: [bind('e1-source')],
    }],
    interpretations: [{
      interpretation_id: 'i1', category: 'relationship', claim: acceptance,
      knowledge_ids: ['k1'], evidence: [bind('e2-source')],
    }],
    narrative_meanings: [{
      meaning_id: 'm1', role: 'turning_point', claim: acceptance,
      interpretation_ids: ['i1'], evidence: [bind('e2-source')],
    }],
    relationships: [{
      initial_relationship: { character_a_id: 'a', character_b_id: 'b', relation: 'strangers' },
      character_a_behavior: { event_id: 'e1', actor_role: 'actor', action: handover, evidence: [bind('e1-source')] },
      character_b_behavior: { event_id: 'e2', actor_role: 'actor', action: acceptance, evidence: [bind('e2-source')] },
      conflict: { issue: 'food is scarce', knowledge_ids: ['k1'] },
      emotional_consequence: {
        character_id: 'b', label: 'narrative_convention_inference', emotion: 'relief', confidence: 'low',
        knowledge_ids: ['k1'], evidence: [{ ...bind('e2-source'), evidence_type: 'complementary', strength: 'inference' }],
      },
      relationship_change: { relation: 'cooperation', knowledge_ids: ['k1'] },
      evidence: [bind('e1-source'), bind('e2-source')],
    }],
  }
}

test('captures a detached deep freeze and restores stable serialized snapshots', () => {
  const input = stateInput()
  const snapshot = freezeStoryUnderstandingState(input)
  input.events[0].action.arguments.actor = 'overwritten'
  assert.equal(snapshot.events[0].action.arguments.actor, 'a')
  assert.throws(() => { snapshot.events[0].action.arguments.actor = 'overwritten' }, TypeError)
  assert.throws(() => { snapshot.events[0].epistemic_scope.knowledge_ids.push('other') }, TypeError)

  const serialized = serializeStoryUnderstandingState(snapshot)
  const restored = restoreStoryUnderstandingState(serialized)
  assert.deepEqual(restored, snapshot)
  assert.equal(serializeStoryUnderstandingState(restored), serialized)
  assert(Object.isFrozen(restored.relationships[0].emotional_consequence.evidence[0]))
  assert.throws(() => restoreStoryUnderstandingState(serialized.replace('"schema_version":1', '"schema_version":2')),
    /schema_version/)
})

test('allows only the requested event transitions', () => {
  assert(canTransitionStoryEvent('Planned', 'Prepared'))
  assert(canTransitionStoryEvent('Prepared', 'Attempted'))
  for (const end of ['Completed', 'Failed', 'Interrupted']) {
    assert(canTransitionStoryEvent('Attempted', end))
    assert(!canTransitionStoryEvent(end, 'Attempted'))
  }
  assert(!canTransitionStoryEvent('Planned', 'Completed'))
  assert(!canTransitionStoryEvent('Prepared', 'Prepared'))
})

test('rejects evidence drift, causal cycles, and character knowledge leakage', () => {
  const wrongVersion = stateInput()
  wrongVersion.evidence[0].work_version = 'fixture/adaptation'
  assert.throws(() => validateStoryUnderstandingState(wrongVersion), /different work version/)

  const missingEvidence = stateInput()
  missingEvidence.observations[0].evidence[0].evidence_id = 'deleted'
  assert.throws(() => validateStoryUnderstandingState(missingEvidence), /unknown ID deleted/)

  const cycle = stateInput()
  cycle.events[0].causal_parent_ids = ['e2']
  assert.throws(() => validateStoryUnderstandingState(cycle), /cycle/)

  const leakage = stateInput()
  leakage.knowledge[0].viewpoint = { kind: 'reader_assessment' }
  assert.throws(() => validateStoryUnderstandingState(leakage), /outside the character scope/)
})

test('requires every cognition layer to reference its prerequisite', () => {
  const fields = [['knowledge', 'observation_ids'], ['interpretations', 'knowledge_ids'],
    ['narrative_meanings', 'interpretation_ids']]
  for (const [layer, field] of fields) {
    const input = stateInput()
    input[layer][0][field] = []
    assert.throws(() => validateStoryUnderstandingState(input), new RegExp(field))
    input[layer][0][field] = ['missing']
    assert.throws(() => validateStoryUnderstandingState(input), /unknown ID missing/)
  }
})

test('requires concrete relationship actions and the lowest supported confidence for convention', () => {
  const abstractBehavior = stateInput()
  abstractBehavior.relationships[0].character_b_behavior.action = {
    predicate: 'be_friendly', arguments: { actor: 'b' },
  }
  assert.throws(() => validateStoryUnderstandingState(abstractBehavior), /must match an event action/)

  const evidenceMismatch = stateInput()
  evidenceMismatch.relationships[0].character_a_behavior.evidence[0].evidence_id = 'e2-source'
  assert.throws(() => validateStoryUnderstandingState(evidenceMismatch), /grounded evidence shared with its event action/)

  const overstated = stateInput()
  overstated.relationships[0].emotional_consequence.confidence = 'high'
  assert.throws(() => validateStoryUnderstandingState(overstated), /requires low confidence/)
})
