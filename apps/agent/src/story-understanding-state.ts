export const STORY_EVENT_TRANSITIONS = Object.freeze({
  Planned: Object.freeze(['Prepared'] as const),
  Prepared: Object.freeze(['Attempted'] as const),
  Attempted: Object.freeze(['Completed', 'Failed', 'Interrupted'] as const),
  Completed: Object.freeze([] as const),
  Failed: Object.freeze([] as const),
  Interrupted: Object.freeze([] as const),
})

export type StoryEventState = keyof typeof STORY_EVENT_TRANSITIONS

export function canTransitionStoryEvent(from: StoryEventState, to: StoryEventState): boolean {
  return (STORY_EVENT_TRANSITIONS[from] as readonly StoryEventState[]).includes(to)
}

export const STORY_TIME_RELATIONS = Object.freeze(['NORMAL', 'ANALEPSIS', 'PROLEPSIS', 'ACHRONY'] as const)
export const STORY_EVIDENCE_TYPES = Object.freeze(['grounded', 'ungrounded', 'contradicted', 'complementary'] as const)
export const STORY_EVIDENCE_STRENGTHS = Object.freeze([
  'tool_match', 'specific_data', 'signal_match', 'complementary_finding', 'synthesis', 'neg_evidence', 'inference', 'domain',
] as const)
export const STORY_EMOTION_TYPES = Object.freeze([
  'explicit_emotion', 'behavioral_inference', 'narrative_convention_inference', 'unsupported',
] as const)

export type StoryEvidenceType = typeof STORY_EVIDENCE_TYPES[number]
export type StoryEvidenceStrength = typeof STORY_EVIDENCE_STRENGTHS[number]
export type StoryTimeRelation = typeof STORY_TIME_RELATIONS[number]
export type StoryEmotionType = typeof STORY_EMOTION_TYPES[number]
export type StoryReaderVisibility = 'visible' | 'hidden' | 'unknown'

// Coordinates are comparable within a work version. A null boundary is unknown.
export type StoryTimeInterval = { start: number | null; end: number | null }
export type StoryEvidence = {
  evidence_id: string
  source_id: string
  work_version: string
  event_id: string | null
  character_ids: string[]
  story_time: StoryTimeInterval
  reveal_time: number | null
  reader_visibility: StoryReaderVisibility
  evidence_type: StoryEvidenceType
  source_text: string
  /** Required on v2 evidence. Anchors identify the published receipts behind this assertion. */
  provenance?: { assertion_type: 'fact' | 'interpretation'; source: string; href: string; anchors: string[]; confidence: number | null }
}

// A binding classifies what one source supports about the particular field.
export type StoryEvidenceBinding = {
  evidence_id: string
  evidence_type: StoryEvidenceType
  strength: StoryEvidenceStrength
}

export type StoryPredicate = { predicate: string; arguments: Record<string, string> }
export type StoryEvent = {
  event_id: string
  narrative_time_interval: StoryTimeInterval
  discourse_position: number | null
  time_relation_tag: StoryTimeRelation
  state: StoryEventState
  action: StoryPredicate
  preconditions: StoryPredicate[]
  postconditions: StoryPredicate[]
  forbidden_changes: StoryPredicate[]
  epistemic_scope: { character_ids: string[]; knowledge_ids: string[] }
  causal_parent_ids: string[]
  evidence: StoryEvidenceBinding[]
}

export type StoryObservation = {
  observation_id: string
  event_id: string | null
  proposition: StoryPredicate
  evidence: StoryEvidenceBinding[]
}

export type StoryKnowledge = {
  knowledge_id: string
  viewpoint: { kind: 'reader_assessment' } | { kind: 'character'; character_id: string }
  status: 'knows' | 'believes' | 'suspects' | 'unaware'
  proposition: StoryPredicate
  observation_ids: string[]
  evidence: StoryEvidenceBinding[]
}

export type StoryInterpretationClaim = {
  interpretation_id: string
  category: 'character' | 'causal' | 'relationship' | 'world' | 'style'
  claim: StoryPredicate
  knowledge_ids: string[]
  evidence: StoryEvidenceBinding[]
}

export type StoryNarrativeMeaning = {
  meaning_id: string
  role: 'setup' | 'payoff' | 'turning_point' | 'theme' | 'contrast'
  claim: StoryPredicate
  interpretation_ids: string[]
  evidence: StoryEvidenceBinding[]
}

export type StoryRelationshipBehavior = {
  event_id: string
  actor_role: string
  action: StoryPredicate
  evidence: StoryEvidenceBinding[]
}

export type StoryRelationshipInterpretation = {
  initial_relationship: { character_a_id: string; character_b_id: string; relation: string }
  character_a_behavior: StoryRelationshipBehavior
  character_b_behavior: StoryRelationshipBehavior
  conflict: { issue: string; knowledge_ids: string[] }
  emotional_consequence: {
    character_id: string
    label: StoryEmotionType
    emotion: string | null
    confidence: 'high' | 'medium' | 'low' | 'unsupported'
    knowledge_ids: string[]
    evidence: StoryEvidenceBinding[]
  }
  relationship_change: { relation: string; knowledge_ids: string[] }
  evidence: StoryEvidenceBinding[]
}

export type StoryUnderstandingStateInput = {
  schema_version: 1 | 2
  work_version: string
  evidence: StoryEvidence[]
  events: StoryEvent[]
  observations: StoryObservation[]
  knowledge: StoryKnowledge[]
  interpretations: StoryInterpretationClaim[]
  narrative_meanings: StoryNarrativeMeaning[]
  relationships: StoryRelationshipInterpretation[]
}

type Frozen<T> = T extends object ? { readonly [K in keyof T]: Frozen<T[K]> } : T

declare const frozenStoryUnderstandingState: unique symbol

export type StoryUnderstandingState = Frozen<StoryUnderstandingStateInput> & {
  readonly [frozenStoryUnderstandingState]: true
}

type Check = (value: unknown, path: string) => void

function invalid(path: string, reason: string): never {
  throw new TypeError(`${path}: ${reason}`)
}

function record(value: unknown, path: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    invalid(path, 'expected a JSON object')
  }
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key)!
    if (typeof key !== 'string' || !descriptor.enumerable || !('value' in descriptor)) {
      invalid(path, 'expected enumerable string data properties')
    }
  }
  return value as Record<string, unknown>
}

function shape(fields: Record<string, Check>): Check {
  return (value, path) => {
    const object = record(value, path)
    for (const key of Object.keys(object)) {
      if (!Object.hasOwn(fields, key)) invalid(`${path}.${key}`, 'unknown field')
    }
    for (const [key, check] of Object.entries(fields)) {
      const field = `${path}.${key}`
      if (!Object.hasOwn(object, key)) invalid(field, 'missing field')
      check(object[key], field)
    }
  }
}

function oneOf(...choices: readonly (string | number)[]): Check {
  return (value, path) => {
    if (!choices.some(choice => choice === value)) invalid(path, `expected one of ${choices.join(', ')}`)
  }
}

const nonblank: Check = (value, path) => {
  if (typeof value !== 'string' || !value.trim()) invalid(path, 'expected a nonblank string')
}

const finite: Check = (value, path) => {
  if (typeof value !== 'number' || !Number.isFinite(value)) invalid(path, 'expected a finite number')
}

function nullable(check: Check): Check {
  return (value, path) => {
    if (value !== null) check(value, path)
  }
}

function list(check: Check, min = 0): Check {
  return (value, path) => {
    if (!Array.isArray(value) || value.length < min) invalid(path, `expected an array with at least ${min} entries`)
    if (Reflect.ownKeys(value).length !== value.length + 1) invalid(path, 'expected a dense JSON array')
    for (let index = 0; index < value.length; index++) {
      const item = Object.getOwnPropertyDescriptor(value, index)
      if (!item || !item.enumerable || !('value' in item)) invalid(path, 'expected a dense JSON array')
      check(item.value, `${path}[${index}]`)
    }
  }
}

const ids = list(nonblank)
const requiredIds = list(nonblank, 1)
const binding = shape({
  evidence_id: nonblank,
  evidence_type: oneOf(...STORY_EVIDENCE_TYPES),
  strength: oneOf(...STORY_EVIDENCE_STRENGTHS),
})
const requiredEvidence = list(binding, 1)

const intervalFields = shape({ start: nullable(finite), end: nullable(finite) })
const interval: Check = (value, path) => {
  intervalFields(value, path)
  const { start, end } = value as StoryTimeInterval
  if (start !== null && end !== null && start > end) invalid(path, 'start must precede or equal end')
}

const predicate = shape({
  predicate: nonblank,
  arguments: (value, path) => {
    const argumentsByRole = Object.entries(record(value, path))
    if (!argumentsByRole.length) invalid(path, 'expected one or more argument roles')
    for (const [role, argument] of argumentsByRole) {
      nonblank(role, path)
      nonblank(argument, `${path}.${role}`)
    }
  },
})

const behavior = shape({ event_id: nonblank, actor_role: nonblank, action: predicate, evidence: requiredEvidence })
const viewpoint: Check = (value, path) => {
  const object = record(value, path)
  if (object.kind === 'character') {
    shape({ kind: oneOf('character'), character_id: nonblank })(value, path)
  } else {
    shape({ kind: oneOf('reader_assessment') })(value, path)
  }
}

const evidenceFields = {
  evidence_id: nonblank,
  source_id: nonblank,
  work_version: nonblank,
  event_id: nullable(nonblank),
  character_ids: ids,
  story_time: interval,
  reveal_time: nullable(finite),
  reader_visibility: oneOf('visible', 'hidden', 'unknown'),
  evidence_type: oneOf(...STORY_EVIDENCE_TYPES),
  source_text: nonblank,
}

const probability: Check = (value, path) => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) invalid(path, 'expected a probability')
}

const evidenceSchemas = {
  1: list(shape(evidenceFields)),
  2: list(shape({...evidenceFields, provenance: shape({
    assertion_type: oneOf('fact', 'interpretation'), source: nonblank, href: nonblank,
    anchors: requiredIds, confidence: nullable(probability),
  })})),
}

const eventsSchema = (order: Check) => list(shape({
  event_id: nonblank,
  narrative_time_interval: interval,
  discourse_position: order,
  time_relation_tag: oneOf(...STORY_TIME_RELATIONS),
  state: oneOf(...Object.keys(STORY_EVENT_TRANSITIONS)),
  action: predicate,
  preconditions: list(predicate),
  postconditions: list(predicate),
  forbidden_changes: list(predicate),
  epistemic_scope: shape({ character_ids: ids, knowledge_ids: ids }),
  causal_parent_ids: ids,
  evidence: requiredEvidence,
}))

const commonStateFields = {
  work_version: nonblank,
  observations: list(shape({
    observation_id: nonblank, event_id: nullable(nonblank), proposition: predicate, evidence: requiredEvidence,
  })),
  knowledge: list(shape({
    knowledge_id: nonblank, viewpoint, status: oneOf('knows', 'believes', 'suspects', 'unaware'),
    proposition: predicate, observation_ids: requiredIds, evidence: requiredEvidence,
  })),
  interpretations: list(shape({
    interpretation_id: nonblank, category: oneOf('character', 'causal', 'relationship', 'world', 'style'),
    claim: predicate, knowledge_ids: requiredIds, evidence: requiredEvidence,
  })),
  narrative_meanings: list(shape({
    meaning_id: nonblank, role: oneOf('setup', 'payoff', 'turning_point', 'theme', 'contrast'),
    claim: predicate, interpretation_ids: requiredIds, evidence: requiredEvidence,
  })),
  relationships: list(shape({
    initial_relationship: shape({ character_a_id: nonblank, character_b_id: nonblank, relation: nonblank }),
    character_a_behavior: behavior,
    character_b_behavior: behavior,
    conflict: shape({ issue: nonblank, knowledge_ids: requiredIds }),
    emotional_consequence: shape({
      character_id: nonblank, label: oneOf(...STORY_EMOTION_TYPES), emotion: nullable(nonblank),
      confidence: oneOf('high', 'medium', 'low', 'unsupported'), knowledge_ids: ids, evidence: list(binding),
    }),
    relationship_change: shape({ relation: nonblank, knowledge_ids: requiredIds }),
    evidence: requiredEvidence,
  })),
}

const stateSchemas = {
  1: shape({...commonStateFields, schema_version: oneOf(1), events: eventsSchema(finite), evidence: evidenceSchemas[1]}),
  2: shape({...commonStateFields, schema_version: oneOf(2), events: eventsSchema(nullable(finite)), evidence: evidenceSchemas[2]}),
}

function indexBy<T>(entries: T[], idOf: (entry: T) => string, path: string): Map<string, T> {
  const index = new Map<string, T>()
  for (const item of entries) {
    const id = idOf(item)
    if (index.has(id)) invalid(path, `duplicate ID ${id}`)
    index.set(id, item)
  }
  return index
}

function lookup<T>(index: Map<string, T>, id: string, path: string): T {
  const item = index.get(id)
  if (item === undefined) invalid(path, `unknown ID ${id}`)
  return item
}

function references<T>(values: string[], index: Map<string, T>, path: string): T[] {
  if (new Set(values).size !== values.length) invalid(path, 'duplicate references')
  return values.map(id => lookup(index, id, path))
}

function positive(bindings: StoryEvidenceBinding[]): boolean {
  return bindings.some(binding => binding.evidence_type === 'grounded' || binding.evidence_type === 'complementary')
}

function equalPredicate(left: StoryPredicate, right: StoryPredicate): boolean {
  const leftArgs = Object.entries(left.arguments)
  return left.predicate === right.predicate && leftArgs.length === Object.keys(right.arguments).length
    && leftArgs.every(([role, argument]) => Object.hasOwn(right.arguments, role) && right.arguments[role] === argument)
}

function validateCausalGraph(events: StoryEvent[]) {
  const downstream = new Map<string, StoryEvent[]>()
  const remaining = new Map<string, number>()
  const ready: StoryEvent[] = []
  for (const event of events) {
    if (!event.causal_parent_ids.length) ready.push(event)
    remaining.set(event.event_id, event.causal_parent_ids.length)
    for (const parent of event.causal_parent_ids) {
      const children = downstream.get(parent) ?? []
      children.push(event)
      downstream.set(parent, children)
    }
  }
  for (let offset = 0; offset < ready.length; offset++) {
    for (const child of downstream.get(ready[offset].event_id) ?? []) {
      const parents = remaining.get(child.event_id)! - 1
      remaining.set(child.event_id, parents)
      if (parents === 0) ready.push(child)
    }
  }
  if (ready.length !== events.length) invalid('state.events', 'causal parent links contain a cycle')
}

export function validateStoryUnderstandingState(value: unknown): asserts value is StoryUnderstandingStateInput {
  const version = record(value, 'state').schema_version
  if (version !== 1 && version !== 2) invalid('state.schema_version', 'unsupported version')
  stateSchemas[version](value, 'state')
  const state = value as StoryUnderstandingStateInput
  const events = indexBy(state.events, row => row.event_id, 'state.events')
  const evidence = indexBy(state.evidence, row => row.evidence_id, 'state.evidence')
  const observations = indexBy(state.observations, row => row.observation_id, 'state.observations')
  const knowledge = indexBy(state.knowledge, row => row.knowledge_id, 'state.knowledge')
  const interpretations = indexBy(state.interpretations, row => row.interpretation_id, 'state.interpretations')
  indexBy(state.narrative_meanings, row => row.meaning_id, 'state.narrative_meanings')

  function resolveEvidence(bindings: StoryEvidenceBinding[], path: string): StoryEvidence[] {
    const rows = references(bindings.map(binding => binding.evidence_id), evidence, path)
    if (version === 2 && bindings.some((binding, i) => binding.evidence_type === 'grounded' && rows[i].evidence_type !== 'grounded')) {
      invalid(path, 'grounded claim requires a grounded source')
    }
    return rows
  }

  for (const row of state.evidence) {
    const path = `state.evidence[${row.evidence_id}]`
    if (row.work_version !== state.work_version) invalid(path, 'evidence belongs to a different work version')
    if (row.provenance) {
      const {anchors, assertion_type} = row.provenance
      if (![row.evidence_id, row.source_id, ...anchors].every(id => id.startsWith(state.work_version + '/'))) {
        invalid(path, 'citation belongs to a different work version')
      }
      if (assertion_type === 'interpretation' && row.evidence_type === 'grounded') invalid(path, 'interpretation cannot establish a canonical fact')
      if (new Set(anchors).size !== anchors.length) invalid(path, 'duplicate citation anchor')
    }
    if (row.event_id !== null) lookup(events, row.event_id, `${path}.event_id`)
  }
  for (const event of state.events) {
    const path = `state.events[${event.event_id}]`
    references(event.causal_parent_ids, events, `${path}.causal_parent_ids`)
    resolveEvidence(event.evidence, `${path}.evidence`)
    for (const entry of references(event.epistemic_scope.knowledge_ids, knowledge, `${path}.epistemic_scope`)) {
      if (entry.viewpoint.kind !== 'character' || !event.epistemic_scope.character_ids.includes(entry.viewpoint.character_id)) {
        invalid(`${path}.epistemic_scope`, `knowledge ${entry.knowledge_id} is outside the character scope`)
      }
    }
  }
  validateCausalGraph(state.events)
  for (const observation of state.observations) {
    const path = `state.observations[${observation.observation_id}]`
    resolveEvidence(observation.evidence, `${path}.evidence`)
    if (!observation.evidence.some(item => item.evidence_type === 'grounded')) invalid(path, 'observation requires grounded evidence')
    if (observation.event_id !== null) lookup(events, observation.event_id, `${path}.event_id`)
  }
  for (const entry of state.knowledge) {
    const path = `state.knowledge[${entry.knowledge_id}]`
    references(entry.observation_ids, observations, `${path}.observation_ids`)
    resolveEvidence(entry.evidence, `${path}.evidence`)
  }
  for (const interpretation of state.interpretations) {
    const path = `state.interpretations[${interpretation.interpretation_id}]`
    references(interpretation.knowledge_ids, knowledge, `${path}.knowledge_ids`)
    resolveEvidence(interpretation.evidence, `${path}.evidence`)
  }
  for (const meaning of state.narrative_meanings) {
    const path = `state.narrative_meanings[${meaning.meaning_id}]`
    references(meaning.interpretation_ids, interpretations, `${path}.interpretation_ids`)
    resolveEvidence(meaning.evidence, `${path}.evidence`)
  }

  function validateBehavior(behavior: StoryRelationshipBehavior, actor: string, path: string) {
    const event = lookup(events, behavior.event_id, `${path}.event_id`)
    if (!equalPredicate(event.action, behavior.action) || !Object.hasOwn(event.action.arguments, behavior.actor_role)
      || event.action.arguments[behavior.actor_role] !== actor) {
      invalid(path, 'behavior must match an event action and bind the specified character to its actor role')
    }
    resolveEvidence(behavior.evidence, `${path}.evidence`)
    if (!behavior.evidence.some(item => item.evidence_type === 'grounded'
      && event.evidence.some(anchor => anchor.evidence_id === item.evidence_id && anchor.evidence_type === 'grounded'))) {
      invalid(path, 'behavior requires grounded evidence shared with its event action')
    }
  }

  for (const [index, relationship] of state.relationships.entries()) {
    const path = `state.relationships[${index}]`
    const { character_a_id: a, character_b_id: b } = relationship.initial_relationship
    if (a === b) invalid(path, 'relationship requires two distinct characters')
    validateBehavior(relationship.character_a_behavior, a, `${path}.character_a_behavior`)
    validateBehavior(relationship.character_b_behavior, b, `${path}.character_b_behavior`)
    references(relationship.conflict.knowledge_ids, knowledge, `${path}.conflict.knowledge_ids`)
    references(relationship.relationship_change.knowledge_ids, knowledge, `${path}.relationship_change.knowledge_ids`)
    resolveEvidence(relationship.evidence, `${path}.evidence`)

    const emotion = relationship.emotional_consequence
    const emotionPath = `${path}.emotional_consequence`
    if (emotion.character_id !== a && emotion.character_id !== b) invalid(emotionPath, 'character is outside the relationship')
    references(emotion.knowledge_ids, knowledge, `${emotionPath}.knowledge_ids`)
    resolveEvidence(emotion.evidence, `${emotionPath}.evidence`)
    if (emotion.label === 'unsupported') {
      if (emotion.confidence !== 'unsupported' || emotion.emotion !== null || positive(emotion.evidence)) {
        invalid(emotionPath, 'unsupported emotion must remain unknown and carry no supporting evidence')
      }
    } else {
      if (!emotion.emotion || !emotion.knowledge_ids.length || !positive(emotion.evidence)
        || emotion.confidence === 'unsupported') invalid(emotionPath, 'emotion requires a knowledge and evidence basis')
      if (emotion.label === 'explicit_emotion' && !emotion.evidence.some(item => item.evidence_type === 'grounded')) {
        invalid(emotionPath, 'explicit emotion requires grounded evidence')
      }
      if (emotion.label === 'narrative_convention_inference' && emotion.confidence !== 'low') {
        invalid(emotionPath, 'narrative convention inference requires low confidence')
      }
    }
  }
}

function canonicalCopy(value: unknown): unknown {
  if (Array.isArray(value)) {
    const copy = Array.from({ length: value.length }, (_, index) => canonicalCopy(value[index]))
    return Object.freeze(copy)
  }
  if (typeof value === 'object' && value !== null) {
    const object = value as Record<string, unknown>
    return Object.freeze(Object.fromEntries(Object.keys(object).sort().map(key => [key, canonicalCopy(object[key])])))
  }
  return Object.is(value, -0) ? 0 : value
}

/** Validate the input and capture a deeply frozen, independently owned snapshot. */
export function freezeStoryUnderstandingState(value: unknown): StoryUnderstandingState {
  validateStoryUnderstandingState(value)
  return canonicalCopy(value) as StoryUnderstandingState
}

/** Serialize the exact versioned snapshot, with stable field ordering. */
export function serializeStoryUnderstandingState(state: StoryUnderstandingState): string {
  return JSON.stringify(freezeStoryUnderstandingState(state))
}

/** Revalidate persisted data and restore the same read-only contract. */
export function restoreStoryUnderstandingState(serialized: string): StoryUnderstandingState {
  const value: unknown = JSON.parse(serialized)
  return freezeStoryUnderstandingState(value)
}
