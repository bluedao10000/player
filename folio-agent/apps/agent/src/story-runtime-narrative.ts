import type { StoryUnderstandingState } from './story-understanding-state.ts'

/** Use only this projection when passing the snapshot to reader-facing model calls. */
export function storyRuntimeReaderSnapshot(state: StoryUnderstandingState) {
  const visible = state.evidence.filter(row => row.reader_visibility === 'visible')
  const evidenceIds = new Set(visible.map(row => row.evidence_id))
  const publicBindings = (bindings: readonly { evidence_id: string }[]) => bindings.every(row => evidenceIds.has(row.evidence_id))
  const events = state.events.filter(row => publicBindings(row.evidence))
  const eventIds = new Set(events.map(row => row.event_id))
  const observations = state.observations.filter(row => publicBindings(row.evidence) && (!row.event_id || eventIds.has(row.event_id)))
  const observationIds = new Set(observations.map(row => row.observation_id))
  const knowledge = state.knowledge.filter(row => publicBindings(row.evidence) && row.observation_ids.every(id => observationIds.has(id)))
  const knowledgeIds = new Set(knowledge.map(row => row.knowledge_id))
  const interpretations = state.interpretations.filter(row => publicBindings(row.evidence) && row.knowledge_ids.every(id => knowledgeIds.has(id)))
  const interpretationIds = new Set(interpretations.map(row => row.interpretation_id))
  return {
    schema_version: state.schema_version,
    work_version: state.work_version,
    evidence: visible.map(row => row.event_id && !eventIds.has(row.event_id) ? { ...row, event_id: null } : row),
    events: events.map(row => ({
      ...row,
      causal_parent_ids: row.causal_parent_ids.filter(id => eventIds.has(id)),
      epistemic_scope: {
        knowledge_ids: row.epistemic_scope.knowledge_ids.filter(id => knowledgeIds.has(id)),
        character_ids: row.epistemic_scope.character_ids,
      },
    })),
    observations,
    knowledge,
    interpretations,
    narrative_meanings: state.narrative_meanings.filter(row =>
      publicBindings(row.evidence) && row.interpretation_ids.every(id => interpretationIds.has(id))),
    relationships: state.relationships.filter(row => publicBindings(row.evidence)
      && [row.character_a_behavior, row.character_b_behavior].every(behavior =>
        eventIds.has(behavior.event_id) && publicBindings(behavior.evidence))
      && [...row.conflict.knowledge_ids, ...row.relationship_change.knowledge_ids].every(id => knowledgeIds.has(id)))
      .map(row => publicBindings(row.emotional_consequence.evidence)
        && row.emotional_consequence.knowledge_ids.every(id => knowledgeIds.has(id)) ? row : {
          ...row, emotional_consequence: {
            character_id: row.emotional_consequence.character_id, label: 'unsupported', emotion: null, confidence: 'unsupported',
            knowledge_ids: [], evidence: [],
          },
        }),
  }
}
