import assert from 'node:assert/strict'
import test from 'node:test'
import { reasonStoryUnderstanding } from '../src/story-runtime-reasoning.ts'
import { freezeStoryUnderstandingState, serializeStoryUnderstandingState } from '../src/story-understanding-state.ts'

const version = 'fixture/original'
const bind = (evidence_id, evidence_type = 'grounded', strength = 'specific_data') => ({ evidence_id, evidence_type, strength })
const act = (predicate, actor) => ({ predicate, arguments: { actor } })

function input() {
  const actions = [act('warn', 'a'), act('retreat', 'b')]
  const times = [{ start: 1, end: 1 }, { start: 2, end: 2 }]
  return {
    schema_version: 1,
    work_version: version,
    evidence: [
      ['s1', 'e1', 'A tried to warn B.'],
      ['s2', 'e2', 'B retreated.'],
      ['s3', null, 'A later explained the danger.'],
      ['s4', null, 'The source attributes the retreat to the evacuation order.'],
      ['s5', null, 'B later expressed gratitude.'],
    ].map(([evidence_id, event_id, source_text], index) => ({
      evidence_id, source_id: 'scene', work_version: version, event_id, source_text, character_ids: ['a', 'b'],
      story_time: times[index] ?? { start: null, end: null }, reveal_time: index, reader_visibility: 'visible', evidence_type: 'grounded',
    })),
    events: actions.map((action, index) => ({
      event_id: `e${index + 1}`, narrative_time_interval: times[index], discourse_position: index + 1, time_relation_tag: 'NORMAL',
      state: index === 0 ? 'Attempted' : 'Completed', action, preconditions: [], postconditions: [], forbidden_changes: [],
      epistemic_scope: { character_ids: [], knowledge_ids: [] }, causal_parent_ids: index === 0 ? [] : ['e1'],
      evidence: [bind(`s${index + 1}`)],
    })),
    observations: actions.map((proposition, index) => ({
      observation_id: `o${index + 1}`, event_id: `e${index + 1}`, proposition, evidence: [bind(`s${index + 1}`)],
    })),
    knowledge: [{
      knowledge_id: 'k1', viewpoint: { kind: 'reader_assessment' }, status: 'knows',
      proposition: actions[0], observation_ids: ['o1'], evidence: [bind('s1')],
    }],
    interpretations: [{
      interpretation_id: 'supported', category: 'character', claim: act('act_on_danger', 'a'), knowledge_ids: ['k1'],
      evidence: [bind('s3')],
    }, {
      interpretation_id: 'possible', category: 'character', claim: act('care', 'a'), knowledge_ids: ['k1'],
      evidence: [bind('s3', 'complementary', 'inference')],
    }, {
      interpretation_id: 'unsupported', category: 'character', claim: act('feel_terror', 'a'), knowledge_ids: ['k1'],
      evidence: [bind('s3', 'ungrounded', 'domain')],
    }, {
      interpretation_id: 'contradicted', category: 'character', claim: act('escape_because_of_warning', 'b'), knowledge_ids: ['k1'],
      evidence: [bind('s4', 'contradicted', 'neg_evidence')],
    }],
    narrative_meanings: [],
    relationships: [{
      initial_relationship: { character_a_id: 'a', character_b_id: 'b', relation: 'acquaintances' },
      character_a_behavior: { event_id: 'e1', actor_role: 'actor', action: actions[0], evidence: [bind('s1')] },
      character_b_behavior: { event_id: 'e2', actor_role: 'actor', action: actions[1], evidence: [bind('s2')] },
      conflict: { issue: 'danger', knowledge_ids: ['k1'] },
      emotional_consequence: {
        character_id: 'b', label: 'explicit_emotion', emotion: 'gratitude', confidence: 'high',
        knowledge_ids: ['k1'], evidence: [bind('s5')],
      },
      relationship_change: { relation: 'protective action', knowledge_ids: ['k1'] },
      evidence: [bind('s1'), bind('s2')],
    }],
  }
}

test('uses frozen cognition layers for auditable conclusions and evidence-backed alternatives', () => {
  const state = freezeStoryUnderstandingState(input())
  const before = serializeStoryUnderstandingState(state)
  const result = reasonStoryUnderstanding(state, { category: 'character' })
  assert.equal(result.main_conclusion.interpretation.interpretation_id, 'supported')
  assert.equal(result.confidence, 'high')
  assert.deepEqual(result.supporting_facts.map(row => row.observation_id), ['o1'])
  assert.deepEqual(result.alternative_interpretations.map(row => row.interpretation_id), ['possible'])
  assert.deepEqual(result.contradictions, [{ interpretation_id: 'contradicted', evidence_ids: ['s4'] }])
  assert.deepEqual(result.reasoning_steps[0], { kind: 'knowledge_basis', knowledge_id: 'k1', observation_ids: ['o1'] })
  assert.equal(serializeStoryUnderstandingState(state), before)
})

test('withholds hidden and unknown support across layers and retains only visible emotional basis', () => {
  const draft = input()
  draft.evidence[2].reader_visibility = 'unknown'
  draft.evidence[4].reader_visibility = 'hidden'
  const state = freezeStoryUnderstandingState(draft)
  const result = reasonStoryUnderstanding(state)
  assert.equal(result.main_conclusion.kind, 'observation')
  assert.deepEqual(result.alternative_interpretations, [])
  assert.equal(result.relationships[0].emotional_consequence.label, 'unsupported')
  assert.equal(result.relationships[0].emotional_consequence.emotion, null)
  assert.equal(state.relationships[0].emotional_consequence.emotion, 'gratitude')

  draft.evidence[0].reader_visibility = 'hidden'
  const relationship = reasonStoryUnderstanding(freezeStoryUnderstandingState(draft))
  assert.deepEqual(relationship.relationships, [])
  assert.deepEqual(relationship.contradictions, [])
  assert.deepEqual(relationship.supporting_facts.map(row => row.observation_id), ['o2'])
})

test('reports a frozen causal edge without upgrading an attempted event state', () => {
  const result = reasonStoryUnderstanding(freezeStoryUnderstandingState(input()), { category: 'causal', event_ids: ['e2'] })
  assert.deepEqual(result.main_conclusion, {
    kind: 'causal_link',
    link: {
      cause_event_id: 'e1', effect_event_id: 'e2', cause_state: 'Attempted', effect_state: 'Completed', evidence_ids: ['s1', 's2'],
    },
  })
  assert.deepEqual(result.supporting_facts.map(row => row.observation_id), ['o1', 'o2'])
  assert.deepEqual(result.supporting_facts.map(row => row.event_state), ['Attempted', 'Completed'])
})

test('stays empty when there is no applicable evidence', () => {
  const state = freezeStoryUnderstandingState(input())
  const result = reasonStoryUnderstanding(state, { character_ids: ['unknown'] })
  assert.equal(result.main_conclusion, null)
  assert.equal(result.confidence, 'insufficient')
  assert.deepEqual(result.supporting_facts, [])
  assert.deepEqual(result.relationships, [])
})

test('scopes a relationship to both requested participants and retains observations of both actions', () => {
  const draft = input()
  draft.interpretations[0].category = 'relationship'
  const state = freezeStoryUnderstandingState(draft)
  const result = reasonStoryUnderstanding(state, { category: 'relationship', character_ids: ['a', 'b'] })
  assert.equal(result.relationships.length, 1)
  assert.deepEqual(result.supporting_facts.map(row => row.event_id), ['e1', 'e2'])
  const unrelated = reasonStoryUnderstanding(state, { category: 'relationship', character_ids: ['a', 'c'] })
  assert.deepEqual(unrelated.relationships, [])
  assert.equal(unrelated.main_conclusion, null)
})
