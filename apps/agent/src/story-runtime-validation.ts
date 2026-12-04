import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { isRecord } from './record.ts'
import type { Assertion, Segment, StoryIntent } from './story-intelligence.ts'
import type { RuntimeEvidenceContext } from './story-runtime-evidence.ts'
import { isRuntimeBeat, parseRuntimeSegments, runtimeAnswerFits, validTimeline, type planRuntimeStory } from './story-runtime-narrative.ts'
import type { StoryInterpretation } from './story-runtime-reasoning.ts'
import type { reviewStoryTracks } from './story-runtime-review.ts'
import type { StoryTaskStage } from './story-task-runtime.ts'
import { validateStoryUnderstandingState, type StoryUnderstandingState } from './story-understanding-state.ts'

type Round = Awaited<ReturnType<typeof reviewStoryTracks>> & {
  candidate?: { stage: string; parts: Segment[]; limited: boolean; snapshotHash: string }
}
export type PipelineOutputs = {
  retrieval: {
    cards: Assertion[]
    primaryCardIds: readonly string[]
    facets: readonly { query: string; cardIds: readonly string[] }[]
    events: { tool: string; count: number }[]
  }
  evidence: { context: RuntimeEvidenceContext; reliable: boolean }
  understanding: StoryUnderstandingState
  reasoning: StoryInterpretation
  planning: Awaited<ReturnType<typeof planRuntimeStory>>
  composition: Segment[]
  review: { parts: Segment[]; limited: boolean; rounds: Round[]; failureReasons?: string[] }
}

const text = (v: unknown): v is string => typeof v === 'string' && !!v.trim()
const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every(text)
const arrayOf = (v: unknown, check: (row: unknown) => boolean) => Array.isArray(v) && v.every(check)

function assertion(row: unknown): row is Assertion {
  if (!isRecord(row) || ![row.id, row.title, row.text, row.source, row.href, row.predicate, row.domain].every(text)
    || !strings(row.evidenceIds) || !row.evidenceIds.length
    || (row.assertionType !== 'fact' && row.assertionType !== 'interpretation')) return false
  if (row.kind !== 'assertion' && !(row.kind === 'evidence' && row.evidenceIds.includes(String(row.id)))) return false
  return [row.subject, row.object, row.perspective].every(value => value === undefined || typeof value === 'string')
    && (row.links === undefined || arrayOf(row.links, link => isRecord(link) && text(link.targetId) && text(link.evidenceId)
      && ['cause', 'effect', 'trigger', 'setup', 'payoff'].includes(String(link.kind))))
}

function validEvidence(row: Record<string, unknown>, work: string) {
  const ctx = row.context
  if (typeof row.reliable !== 'boolean' || !isRecord(ctx) || !text(ctx.workVersion)
    || !strings(ctx.primaryCardIds) || !Array.isArray(ctx.candidates)) return false
  const [sourceWork, edition, ...rest] = ctx.workVersion.split('/')
  if (sourceWork !== work || rest.length || !(edition === 'unknown' && !ctx.candidates.length || /^\d+$/.test(edition))) return false
  const evidence = []
  for (const item of ctx.candidates) {
    if (!isRecord(item) || !assertion(item.card) || !isRecord(item.evidence)) return false
    const { card, evidence: proof } = item
    if (!card.id.startsWith(ctx.workVersion + '/') || !card.evidenceIds.every(id => id.startsWith(ctx.workVersion + '/'))
      || proof.evidence_id !== card.id || proof.source_id !== card.id || proof.source_text !== card.text
      || proof.reader_visibility !== 'visible' || proof.evidence_type !== (card.assertionType === 'fact' ? 'grounded' : 'complementary')) return false
    evidence.push(proof)
  }
  // Retrieval evidence has no event bindings until the understanding stage.
  validateStoryUnderstandingState({ schema_version: 1, work_version: ctx.workVersion, evidence,
    events: [], observations: [], knowledge: [], interpretations: [], narrative_meanings: [], relationships: [] })
  return true
}

function validReasoning(row: Record<string, unknown>, snapshot: StoryUnderstandingState) {
  const observation = (value: unknown) => isRecord(value) && snapshot.observations.some(item =>
    isDeepStrictEqual(value, { ...item, event_state: snapshot.events.find(event => event.event_id === item.event_id)?.state ?? null }))
  const claim = (value: unknown) => snapshot.interpretations.some(item => isDeepStrictEqual(item, value))
  const event = (id: unknown) => snapshot.events.find(item => item.event_id === id)
  const evidence = (ids: unknown) => strings(ids) && ids.every(id => snapshot.evidence.some(item => item.evidence_id === id && item.reader_visibility === 'visible'))
  const observations = (ids: unknown) => strings(ids) && ids.every(id => snapshot.observations.some(item => item.observation_id === id))
  const knowledge = (ids: unknown) => strings(ids) && ids.every(id => snapshot.knowledge.some(item => item.knowledge_id === id))
  const interpretation = (id: unknown) => snapshot.interpretations.some(item => item.interpretation_id === id)
  const causal = (link: Record<string, unknown>) => event(link.effect_event_id)?.causal_parent_ids.some(id => id === link.cause_event_id) === true
  const main = row.main_conclusion
  if (main !== null) {
    if (!isRecord(main)) return false
    switch (main.kind) {
      case 'interpretation':
        if (!claim(main.interpretation)) return false
        break
      case 'observation':
        if (!observation(main.observation)) return false
        break
      case 'causal_link': {
        const link = main.link
        if (!isRecord(link) || !causal(link) || !evidence(link.evidence_ids)
          || link.cause_state !== event(link.cause_event_id)?.state || link.effect_state !== event(link.effect_event_id)?.state) return false
        break
      }
      default: return false
    }
  }
  return ['high','medium','low','insufficient'].includes(String(row.confidence))
    && arrayOf(row.supporting_facts, observation) && arrayOf(row.alternative_interpretations, claim)
    && arrayOf(row.contradictions, item => isRecord(item) && interpretation(item.interpretation_id) && evidence(item.evidence_ids))
    && arrayOf(row.relationships, item => snapshot.relationships.some(rel => isDeepStrictEqual(rel, item)))
    && arrayOf(row.reasoning_steps, item => isRecord(item) && (
      item.kind === 'knowledge_basis' && knowledge([item.knowledge_id]) && observations(item.observation_ids)
      || item.kind === 'interpretation_basis' && interpretation(item.interpretation_id) && knowledge(item.knowledge_ids) && evidence(item.evidence_ids)
      || item.kind === 'causal_basis' && causal(item) && observations(item.observation_ids)))
}

function validPlan(row: Record<string, unknown>, snapshot: StoryUnderstandingState) {
  if (!text(row.strategy) || !Array.isArray(row.beats) || row.beats.length > 12
    || !row.beats.every(isRuntimeBeat) || !validTimeline(row.beats, snapshot)) return false
  if (row.blocked !== undefined && (row.blocked !== true || row.beats.length || row.entry !== undefined)) return false
  const entry = row.entry
  if (entry === undefined) return true
  if (!isRecord(entry)) return false
  const eventIds = new Set(row.beats.map(beat => beat.event_id))
  if (![entry.setup, entry.pressure].every(id => id === undefined || text(id) && eventIds.has(id))
    || entry.reserve !== undefined && !(strings(entry.reserve) && entry.reserve.every(id => eventIds.has(id)))) return false
  const scene = entry.scene
  if (scene === undefined) return true
  if (!isRecord(scene)) return false
  const source = (id: unknown) => snapshot.evidence.find(row => row.evidence_id === id && row.reader_visibility === 'visible')?.source_text
  const passage = source(scene.evidenceId)
  return !!passage && text(scene.interruption) && passage.includes(scene.interruption)
    && [scene.preceding, scene.outcome].every(value => value === undefined || text(value) && passage.includes(value))
    && (scene.context === undefined || arrayOf(scene.context, item => isRecord(item) && text(item.priorDetail)
      && source(item.evidenceId)?.includes(item.priorDetail) === true))
}

function validSegments(value: unknown, state: StoryUnderstandingState, intent: StoryIntent) {
  return Array.isArray(value) && isDeepStrictEqual(parseRuntimeSegments({ segments: value }, state, intent), value)
}

export function reviewSnapshotHash(understanding: StoryUnderstandingState) {
  return createHash('sha256').update(JSON.stringify(understanding)).digest('hex')
}

export function validFoundationReview(row: Record<string, unknown>, state: StoryUnderstandingState, reliable: boolean, intent: StoryIntent) {
  if (!validSegments(row.parts, state, intent) || !Array.isArray(row.parts)
    || typeof row.limited !== 'boolean' || !Array.isArray(row.rounds)) return false
  const hash = reviewSnapshotHash(state)
  for (const round of row.rounds) {
    if (!isRecord(round) || !isRecord(round.candidate)) return false
    const candidate = round.candidate
    if (!text(candidate.stage) || candidate.snapshotHash !== hash || !Array.isArray(candidate.parts)
      || !candidate.parts.length || !validSegments(candidate.parts, state, intent) || !runtimeAnswerFits(candidate.parts)
      || candidate.limited !== (!reliable || candidate.stage.endsWith('limited-review'))) return false
    const length = candidate.parts.length
    const validTrack = (track: unknown) => isRecord(track) && Array.isArray(track.issues)
      && track.pass === (track.issues.length === 0) && track.issues.every(issue => isRecord(issue)
        && Number.isInteger(issue.paragraph) && Number(issue.paragraph) >= 0 && Number(issue.paragraph) < length
        && text(issue.criterion) && text(issue.reason))
    if (!validTrack(round.fact) || !validTrack(round.story) || !isRecord(round.fact) || !isRecord(round.story)
      || !Array.isArray(round.story.votes) || round.story.votes.length !== 2
      || !round.story.votes.every(vote => typeof vote === 'boolean') || round.story.pass && !round.story.votes.every(vote => vote)
      || round.pass !== (round.fact.pass && round.story.pass)) return false
  }
  const final = row.rounds.at(-1)
  if (!row.parts.length) return row.limited && strings(row.failureReasons) && row.failureReasons.length > 0 && !final?.pass
  return final?.pass === true && final.candidate.limited === row.limited && isDeepStrictEqual(final.candidate.parts, row.parts)
}

/** Validate the same JSON contract before a new commit and before consuming a restored stage. */
export function validatePipelineOutput(intent: StoryIntent, work: string) {
  return (stage: StoryTaskStage, value: unknown, prior: Readonly<Partial<PipelineOutputs>>) => {
    const state = prior.understanding
    let valid = false
    if (stage === 'composition') valid = !!state && validSegments(value, state, intent)
      && (!prior.planning?.blocked || Array.isArray(value) && value.length === 0)
    else if (isRecord(value)) switch (stage) {
      case 'retrieval':
        valid = arrayOf(value.cards, assertion) && strings(value.primaryCardIds)
          && arrayOf(value.facets, item => isRecord(item) && text(item.query) && strings(item.cardIds))
          && arrayOf(value.events, item => isRecord(item) && text(item.tool) && Number.isSafeInteger(item.count) && Number(item.count) >= 0)
        break
      case 'evidence': valid = validEvidence(value, work); break
      case 'understanding': {
        validateStoryUnderstandingState(value)
        const ctx = prior.evidence?.context
        valid = value.schema_version === 2 && value.work_version === ctx?.workVersion && value.evidence.length === ctx.candidates.length
          && value.evidence.every(proof => ctx.candidates.some(({ evidence, card }) =>
            isDeepStrictEqual(proof.provenance, { assertion_type: card.assertionType, source: card.source, href: card.href,
              anchors: [...new Set(card.evidenceIds)], confidence: card.confidence ?? null })
            && proof.evidence_id === evidence.evidence_id && proof.source_text === evidence.source_text
            && proof.evidence_type === evidence.evidence_type && proof.reader_visibility === evidence.reader_visibility
            && proof.source_id === evidence.source_id && proof.reveal_time === evidence.reveal_time
            && isDeepStrictEqual(proof.story_time, evidence.story_time)))
        break
      }
      case 'reasoning': valid = !!state && validReasoning(value, state); break
      case 'planning': valid = !!state && validPlan(value, state); break
      case 'review':
        valid = !!state && !!prior.evidence && validFoundationReview(value, state, prior.evidence.reliable, intent)
          && (!prior.planning?.blocked || Array.isArray(value.rounds) && value.rounds.length === 0)
        break
    }
    if (!valid) throw new TypeError('Invalid Story Runtime ' + stage + ' output')
  }
}
