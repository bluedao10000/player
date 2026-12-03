import {
  STORY_EVIDENCE_STRENGTHS,
  type StoryEventState,
  type StoryUnderstandingState,
} from './story-understanding-state.ts'

type Claim = StoryUnderstandingState['interpretations'][number]
type Event = StoryUnderstandingState['events'][number]
type Observation = StoryUnderstandingState['observations'][number]
type Knowledge = StoryUnderstandingState['knowledge'][number]
type Relationship = StoryUnderstandingState['relationships'][number]
type Binding = Observation['evidence'][number]
type SupportingFact = Observation & { event_state: StoryEventState | null }

export type StoryReasoningRequest = {
  category?: Claim['category']
  character_ids?: readonly string[]
  event_ids?: readonly string[]
}

type CausalLink = {
  cause_event_id: string
  effect_event_id: string
  cause_state: StoryEventState
  effect_state: StoryEventState
  evidence_ids: readonly string[]
}

type MainConclusion =
  | { kind: 'interpretation'; interpretation: Claim }
  | { kind: 'causal_link'; link: CausalLink }
  | { kind: 'observation'; observation: SupportingFact }

type AuditStep =
  | { kind: 'knowledge_basis'; knowledge_id: string; observation_ids: readonly string[] }
  | { kind: 'interpretation_basis'; interpretation_id: string; knowledge_ids: readonly string[]; evidence_ids: readonly string[] }
  | { kind: 'causal_basis'; cause_event_id: string; effect_event_id: string; observation_ids: readonly string[] }

export type StoryInterpretation = {
  main_conclusion: MainConclusion | null
  supporting_facts: readonly SupportingFact[]
  reasoning_steps: readonly AuditStep[]
  alternative_interpretations: readonly Claim[]
  contradictions: readonly { interpretation_id: string; evidence_ids: readonly string[] }[]
  confidence: 'high' | 'medium' | 'low' | 'insufficient'
  relationships: readonly Relationship[]
}

function grounds(evidence: readonly Binding[]) {
  return evidence.some(binding => binding.evidence_type === 'grounded')
}

function supports(evidence: readonly Binding[]) {
  return evidence.some(binding => binding.evidence_type === 'grounded' || binding.evidence_type === 'complementary')
}

function disputed(evidence: readonly Binding[]) {
  return evidence.some(binding => binding.evidence_type === 'contradicted')
}

function strongestGround(evidence: readonly Binding[]) {
  return evidence.reduce((rank, binding) => binding.evidence_type === 'grounded'
    ? Math.min(rank, STORY_EVIDENCE_STRENGTHS.indexOf(binding.strength)) : rank, Infinity)
}

function indexed<T>(values: readonly T[], enabled: (row: T) => boolean, id: (row: T) => string) {
  return new Map(values.filter(enabled).map(row => [id(row), row]))
}

function overlaps(requested: readonly string[] | undefined, found: readonly string[]) {
  return !requested?.length || requested.some(value => found.includes(value))
}

export function reasonStoryUnderstanding(state: StoryUnderstandingState, request: StoryReasoningRequest = {}): StoryInterpretation {
  const visibleEvidence = indexed(state.evidence, row => row.reader_visibility === 'visible', row => row.evidence_id)
  const allVisible = (bindings: readonly Binding[]) => bindings.every(binding => visibleEvidence.has(binding.evidence_id))
  const usable = (bindings: readonly Binding[]) => allVisible(bindings) && !disputed(bindings)
  const events = indexed(state.events, row => usable(row.evidence) && grounds(row.evidence), row => row.event_id)
  const observations = indexed(state.observations,
    row => usable(row.evidence) && (row.event_id === null || events.has(row.event_id)), row => row.observation_id)
  const knowledge = indexed(state.knowledge,
    row => usable(row.evidence) && supports(row.evidence)
      && row.observation_ids.every(id => observations.has(id)), row => row.knowledge_id)

  function observationCharacters(row: Observation): string[] {
    return row.evidence.flatMap(binding => visibleEvidence.get(binding.evidence_id)?.character_ids ?? [])
  }

  const matchesCharacters = (ids: string[]) => request.category === 'relationship'
    ? (request.character_ids ?? []).every(id => ids.includes(id))
    : overlaps(request.character_ids, ids)

  function knowledgeObservations(entries: readonly Knowledge[]) {
    return [...new Set(entries.flatMap(row => row.observation_ids))].map(id => observations.get(id)!)
  }

  const ranked = state.interpretations.flatMap(claim => {
    if ((request.category && request.category !== claim.category) || !allVisible(claim.evidence)
      || !claim.knowledge_ids.every(id => knowledge.has(id))) return []
    const basis = claim.knowledge_ids.map(id => knowledge.get(id)!)
    const facts = knowledgeObservations(basis)
    const eventIds = facts.flatMap(row => row.event_id === null ? [] : [row.event_id])
    const characters = [...facts.flatMap(observationCharacters), ...basis.flatMap(row =>
      row.viewpoint.kind === 'character' ? [row.viewpoint.character_id] : [])]
    if (!overlaps(request.event_ids, eventIds) || !matchesCharacters(characters)) return []
    const contradictions = claim.evidence.filter(row => row.evidence_type === 'contradicted').map(row => row.evidence_id)
    const premiseIds = new Set(basis.flatMap(row => row.evidence.map(binding => binding.evidence_id)))
    const direct = claim.evidence.filter(binding => !premiseIds.has(binding.evidence_id))
    return [{ claim, basis, contradictions, strength: strongestGround(claim.evidence), directStrength: strongestGround(direct) }]
  }).sort((left, right) => {
    const contrast = Number(Boolean(left.contradictions.length)) - Number(Boolean(right.contradictions.length))
    return contrast || (left.strength === right.strength ? 0 : left.strength - right.strength)
  })

  const result = ranked.find(row => Number.isFinite(row.strength) && !row.contradictions.length)
  const supportingFacts = new Map<string, SupportingFact>()
  const withEventState = (fact: Observation): SupportingFact => ({
    ...fact, event_state: fact.event_id === null ? null : events.get(fact.event_id)!.state,
  })
  const addFacts = (facts: readonly Observation[]) => {
    for (const fact of facts) supportingFacts.set(fact.observation_id, withEventState(fact))
  }
  const audit: AuditStep[] = []
  const usedKnowledge = new Set<string>()
  function addKnowledge(basis: readonly Knowledge[]) {
    addFacts(knowledgeObservations(basis))
    for (const item of basis) {
      if (usedKnowledge.has(item.knowledge_id)) continue
      usedKnowledge.add(item.knowledge_id)
      audit.push({ kind: 'knowledge_basis', knowledge_id: item.knowledge_id, observation_ids: item.observation_ids })
    }
  }

  const relationships = state.relationships.filter(row => {
    if (request.category && request.category !== 'relationship') return false
    const { character_a_id: a, character_b_id: b } = row.initial_relationship
    const behaviors = [row.character_a_behavior, row.character_b_behavior]
    return (request.character_ids ?? []).every(id => id === a || id === b)
      && overlaps(request.event_ids, behaviors.map(item => item.event_id))
      && usable(row.evidence) && supports(row.evidence)
      && behaviors.every(item => events.has(item.event_id) && usable(item.evidence))
      && [...row.conflict.knowledge_ids, ...row.relationship_change.knowledge_ids].every(id => knowledge.has(id))
  }).map(row => {
    const emotion = row.emotional_consequence
    const visibleEmotion = usable(emotion.evidence) && emotion.knowledge_ids.every(id => knowledge.has(id))
    const emitted: Relationship = visibleEmotion ? row : {
      ...row,
      emotional_consequence: {
        character_id: emotion.character_id, label: 'unsupported', emotion: null, confidence: 'unsupported',
        knowledge_ids: [], evidence: [],
      },
    }
    const behaviorEvents = new Set([row.character_a_behavior.event_id, row.character_b_behavior.event_id])
    addFacts([...observations.values()].filter(fact => fact.event_id !== null && behaviorEvents.has(fact.event_id)))
    addKnowledge([...row.conflict.knowledge_ids, ...row.relationship_change.knowledge_ids,
      ...emitted.emotional_consequence.knowledge_ids].map(id => knowledge.get(id)!))
    return emitted
  })

  let main: MainConclusion | null = null
  let confidence: StoryInterpretation['confidence'] = 'insufficient'
  const alternatives: Claim[] = []
  const contradictions: StoryInterpretation['contradictions'][number][] = []
  for (const row of ranked) {
    if (row.contradictions.length) {
      contradictions.push({ interpretation_id: row.claim.interpretation_id, evidence_ids: row.contradictions })
      addKnowledge(row.basis)
    } else if (supports(row.claim.evidence)) {
      addKnowledge(row.basis)
      audit.push({
        kind: 'interpretation_basis',
        interpretation_id: row.claim.interpretation_id,
        knowledge_ids: row.claim.knowledge_ids,
        evidence_ids: row.claim.evidence.map(binding => binding.evidence_id),
      })
      if (row === result) {
        main = { kind: 'interpretation', interpretation: row.claim }
        confidence = row.directStrength <= STORY_EVIDENCE_STRENGTHS.indexOf('signal_match') ? 'high' : 'medium'
      } else {
        alternatives.push(row.claim)
      }
    }
  }

  const inScope = [...observations.values()].filter(row => matchesCharacters(observationCharacters(row))
    && overlaps(request.event_ids, row.event_id === null ? [] : [row.event_id]))
  if (!main && request.category === 'causal') {
    // A frozen parent edge establishes a causal relation. Event evidence and
    // observations establish the inputs without upgrading either event state.
    const observedByEvent = new Map<string, Observation>()
    for (const row of observations.values()) {
      if (row.event_id !== null && !observedByEvent.has(row.event_id)) observedByEvent.set(row.event_id, row)
    }
    for (const effect of state.events) {
      const effectFact = observedByEvent.get(effect.event_id)
      if (!effectFact) continue
      const causeId = effect.causal_parent_ids.find(id => {
        const causeFact = observedByEvent.get(id)
        return causeFact && (inScope.includes(effectFact) || inScope.includes(causeFact))
      })
      if (!causeId) continue
      const cause: Event = events.get(causeId)!
      const causeFact = observedByEvent.get(causeId)!
      const evidenceIds = [...new Set([...cause.evidence, ...effect.evidence].filter(row => row.evidence_type === 'grounded')
        .map(row => row.evidence_id))]
      main = {
        kind: 'causal_link',
        link: { cause_event_id: causeId, effect_event_id: effect.event_id, cause_state: cause.state, effect_state: effect.state,
          evidence_ids: evidenceIds },
      }
      addFacts([causeFact, effectFact])
      audit.push({ kind: 'causal_basis', cause_event_id: causeId, effect_event_id: effect.event_id,
        observation_ids: [causeFact.observation_id, effectFact.observation_id] })
      confidence = 'medium'
      break
    }
  }

  if (!main && inScope.length) {
    main = { kind: 'observation', observation: withEventState(inScope[0]) }
    addFacts(inScope)
    confidence = 'low'
  }

  return {
    main_conclusion: main,
    supporting_facts: [...supportingFacts.values()],
    reasoning_steps: audit,
    alternative_interpretations: alternatives,
    contradictions,
    confidence,
    relationships,
  }
}

export function reasoningForTool(tool: import('./story-intelligence.ts').DomainTool): StoryReasoningRequest {
  switch(tool) {
    case 'get_relationship': return {category:'relationship'}
    case 'get_event_causes': return {category:'causal'}
    case 'get_style_profile': return {category:'style'}
    case 'get_world_knowledge': return {category:'world'}
    case 'get_character_profile':
    case 'get_character_state':
    case 'get_character_decision': return {category:'character'}
    default: return {}
  }
}
