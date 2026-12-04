import { isRecord } from './record.ts'
import type { Assertion, Segment, StoryIntent } from './story-intelligence.ts'
import { sceneEntry as compositionSceneEntry } from './story-composition.ts'
import type { ReviewIssue, RuntimePhase } from './story-runtime-review.ts'
import type { StoryTimeRelation, StoryUnderstandingState } from './story-understanding-state.ts'
import { reusedNarrationAt } from './story-retelling.ts'
import { readerVoiceRules, storytellingVoiceRules } from './story-voice.ts'

const strategies = {
  storytelling: '从处境突变或受阻行动进入，酌情回叙背景，收在已知结果或真正未解处。',
  character_analysis: '从一个选择进入，交代原计划、后来得知什么、实际做什么，再谈可解释到哪里。',
  world_guide: '从具体生活或制度如何运作进入，再界定能推广到哪里。',
  narrative_analysis: '从两处有区别的叙事安排进入，再解释手法与效果。按证据区分单一场景、不同章节和全作的风格。',
  scene_interpretation: '从一个可观察的动作进入，说明它与场景变化的关系。',
}

const roles = ['Opening', 'Background', 'Conflict', 'CharacterActions', 'TurningPoint', 'Interpretation', 'Ending'] as const
const relations = ['NORMAL', 'ANALEPSIS', 'PROLEPSIS', 'ACHRONY'] as const
type Arousal = 0 | 1 | 2 | 3 | 4
type Beat = { role: typeof roles[number]; event_id: string; relation: StoryTimeRelation; completed: boolean; arousal?: Arousal }
type SceneEntry = {
  evidenceId: string
  interruption: string
  preceding?: string
  outcome?: string
  context?: { evidenceId: string; priorDetail: string }[]
}
type Plan = {
  strategy: string
  beats: Beat[]
  blocked?: boolean
  entry?: {
    setup?: string
    pressure?: string
    reserve?: string[]
    scene?: SceneEntry
  }
}
type Event = StoryUnderstandingState['events'][number]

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

export function isRuntimeBeat(value: unknown): value is Beat {
  return isRecord(value) && roles.some(role => role === value.role) && typeof value.completed === 'boolean'
    && typeof value.event_id === 'string' && relations.some(relation => relation === value.relation)
    && (value.arousal === undefined || [0, 1, 2, 3, 4].some(level => level === value.arousal))
}

export function validTimeline(beats: readonly Beat[], state: StoryUnderstandingState) {
  const events = new Map(state.events.map(event => [event.event_id, event]))
  const visibility = new Set(state.evidence.filter(row => row.reader_visibility === 'visible').map(row => row.evidence_id))
  const beatPositions = new Map(beats.map((beat, index) => [beat.event_id, index]))
  if (beatPositions.size !== beats.length) return false
  const supported = (event: Event) => event.evidence.every(row => visibility.has(row.evidence_id))
    && event.evidence.some(row => row.evidence_type === 'grounded')
    && !event.evidence.some(row => row.evidence_type === 'contradicted')

  let pointer: { start: number | null; end: number | null } | undefined
  for (const [index, beat] of beats.entries()) {
    const event = events.get(beat.event_id)
    if (!event || !supported(event) || beat.relation !== event.time_relation_tag) return false
    if (beat.completed && (event.state !== 'Completed' || event.causal_parent_ids.some(id => {
      const parent = events.get(id)
      return !parent || parent.state !== 'Completed' || !supported(parent)
    }))) return false
    if (beat.relation === 'NORMAL' && event.causal_parent_ids.some(id => (beatPositions.get(id) ?? -1) > index)) return false

    const current = event.narrative_time_interval
    if (beat.relation === 'NORMAL') {
      if (pointer?.start != null && current.start !== null && current.start < pointer.start) return false
      if (pointer?.end != null && current.end !== null && current.end < pointer.end) return false
      pointer = { start: current.start ?? pointer?.start ?? null, end: current.end ?? pointer?.end ?? null }
    } else if (pointer?.start != null && beat.relation === 'ANALEPSIS' && current.start !== null && current.start > pointer.start) {
      return false
    } else if (pointer?.end != null && beat.relation === 'PROLEPSIS' && current.end !== null && current.end < pointer.end) {
      return false
    }
  }
  return true
}

function runtimeSceneEntry(state: StoryUnderstandingState, beats: readonly Beat[], cards: readonly Assertion[]): SceneEntry | undefined {
  const indices = new Map(cards.map((card, index) => [card.id, index]))
  const eventById = new Map(state.events.map(event => [event.event_id, event]))
  const chosen = [...new Set(beats.flatMap(beat => (eventById.get(beat.event_id)?.evidence ?? [])
    .flatMap(binding => indices.get(binding.evidence_id) ?? [])))]
  if (!chosen.length) return
  const entry = compositionSceneEntry(
    { beats: chosen.map(source => ({ source })) } as Parameters<typeof compositionSceneEntry>[0],
    [...cards],
  )
  if (!entry) return
  return {
    evidenceId: cards[entry.source].id,
    interruption: entry.interruption,
    ...(entry.preceding && { preceding: entry.preceding }),
    ...(entry.outcome && { outcome: entry.outcome }),
    ...(entry.context?.length && {
      context: entry.context.flatMap(item => item.priorDetail
        ? [{ evidenceId: cards[item.source].id, priorDetail: item.priorDetail }]
        : []),
    }),
  }
}

export async function planRuntimeStory(state: StoryUnderstandingState, reasoning: unknown, question: string, intent: StoryIntent,
  phase: RuntimePhase, cards: readonly Assertion[] = []): Promise<Plan> {
  const strategy = intent.primary === 'get_relationship'
    ? '从双方各自的行动切入，说明冲突如何影响关系。'
    : strategies[intent.mode]
  const payload = { snapshot: storyRuntimeReaderSnapshot(state), reasoning, question, strategy, roles }
  const instructions = '按策略从冻结快照选取必要事件。返回 {beats:[{role,event_id,relation,completed,arousal?}]}。'
    + '每个事件只安排一次。relation 必须取事件原有的时序标签。completed 表示正文会将事件叙述为已经完成。'
    + '讲述时可用 0 至 4 描述各段在已知行动、障碍和转折中的情绪张力。风格与说明类回答无需安排高潮。无相关事件可用空数组。'
  for (const stage of ['runtime-plan', 'runtime-plan-correct']) {
    const raw = await phase(stage, instructions, 'renderer', payload)
    if (!isRecord(raw) || !Array.isArray(raw.beats) || raw.beats.length > 12 || !raw.beats.every(isRuntimeBeat)) continue
    const beats: Beat[] = raw.beats.map(beat => ({
      role: beat.role, event_id: beat.event_id, relation: beat.relation, completed: beat.completed,
      ...(beat.arousal !== undefined && { arousal: beat.arousal }),
    }))
    if (!validTimeline(beats, state)) continue
    const pressure=beats.find(beat=>beat.role==='Conflict')
    const context=beats.find(beat=>beat.role==='Opening' || beat.role==='Background')
    const reserve=beats.filter(beat=>beat.role==='TurningPoint' || beat.role==='Ending').map(beat=>beat.event_id)
    const scene = intent.mode === 'storytelling' ? runtimeSceneEntry(state, beats, cards) : undefined
    const entry = intent.mode === 'storytelling'
      ? scene
        ? { ...(pressure && context && {setup: context.event_id, pressure: pressure.event_id, reserve}), scene }
        : pressure && context
          ? {setup:context.event_id,pressure:pressure.event_id,reserve}
          : undefined
      : undefined
    return {strategy,beats,...(entry && {entry})}
  }
  return { strategy, beats: [], blocked:true }
}

export const RUNTIME_ANSWER_LIMIT = 6000

export function renderRuntimeAnswer(parts: readonly Segment[]) {
  return parts.map(part => part.text).join('\n\n')
}

export function runtimeAnswerFits(parts: readonly Segment[]) {
  return [...renderRuntimeAnswer(parts)].length <= RUNTIME_ANSWER_LIMIT
}

export function parseRuntimeSegments(raw: unknown, state: StoryUnderstandingState, intent: StoryIntent): Segment[] {
  if (!isRecord(raw) || !Array.isArray(raw.segments) || !raw.segments.length || raw.segments.length > 12) return []
  const visible = new Map(state.evidence.filter(row => row.reader_visibility === 'visible'
    && (row.evidence_type === 'grounded' || row.evidence_type === 'complementary')).map(row => [row.evidence_id, row]))
  const items: Segment[] = []
  for (const item of raw.segments) {
    if (!isRecord(item) || typeof item.text !== 'string' || !item.text.trim() || [...item.text].length > 1200
      || !Array.isArray(item.cardIds) || !item.cardIds.length || item.cardIds.length > 8
      || !item.cardIds.every(id => typeof id === 'string' && visible.has(id))) return []
    if (item.type !== 'fact' && item.type !== 'interpretation' && !(item.type === 'hypothesis' && intent.counterfactual)
      && !(item.type === 'hook' && intent.mode === 'storytelling')) return []
    if (item.type === 'fact' && !item.cardIds.every(id => visible.get(id)?.evidence_type === 'grounded')) return []
    if ((item.type === 'hypothesis' || item.type === 'hook')
      && !item.cardIds.some(id => visible.get(id)?.evidence_type === 'grounded')) return []
    if (item.type === 'hook' && (items.length !== raw.segments.length - 1 || !/[?？]$/u.test(item.text.trim()))) return []
    items.push({ type: item.type as Segment['type'], text: item.text.trim(), cardIds: [...new Set<string>(item.cardIds)] })
  }
  return items
}

export async function composeRuntimeStory(state: StoryUnderstandingState, reasoning: unknown, plan: Plan, question: string,
  intent: StoryIntent, phase: RuntimePhase) {
  if(plan.blocked) return []
  if (!validTimeline(plan.beats, state)) throw Error('Story plan violates event chronology')
  const instructions = '根据冻结快照和提纲用原问语言自然回答。' + readerVoiceRules + '\n' + storytellingVoiceRules + '\n'
    + '逐个小问覆盖有据行动和尚未交代处。事实、读法和反事实分段。'
    + '计划、准备、尝试、完成、失败和中断必须按原状态表达。人物知道什么与戏外能看到的信息分开写，不增加心理活动。'
    + '讲述从受阻的动作、物件或逆转进入，用行动改变张力；可写紧张增长、释放或低调收束，避免套用统一节奏。'
    + '保持自己的句法和取舍，去掉重复动作。收尾只用有据结果或已有冲突产生的疑问。'
    + '若 plan.entry.scene 存在，第一段必须从 interruption 所写的受阻动作进入，让读者先看见行动、计划或交易被打断；'
    + '再补 preceding 与 context 中的必要背景，后文才写 outcome。第一段必须引用 entry.scene.evidenceId。'
    + '原句只作为事实坐标，不能整句照抄；不要把来源摘要按卡片顺序逐条改写。'
    + '若原问要求让读者想继续看，且 plan.entry.scene 中有已建立但尚未解决的目标、冲突或中断的行动，'
    + '最后一段必须单独使用 type:"hook" 的具体问句；问句只能连接 plan 中已出现的人物、目标、行动或 interruption，'
    + '不得引入原文没有的新事实、动机或后续结局。没有可指认的未解处时，宁可停在已证结果，不要伪造 hook。'
    + '谈风格时说明具体画面、语言或叙述安排怎样造成效果；角色声音、场景特点和全作风格各有范围。'
    + '出处相邻不能证实同步或动机。返回 {segments:[{type:"fact|interpretation|hypothesis|hook",text,cardIds:["evidence_id"]}]}。'
  const raw = await phase('runtime-compose', instructions, 'renderer',
    { snapshot: storyRuntimeReaderSnapshot(state), reasoning, plan, question, intent })
  return parseRuntimeSegments(raw, state, intent)
}

// Compute distance over the event trajectories while retaining only one previous row.
export function discreteFrechet(left: readonly number[], right: readonly number[]) {
  if (!left.length || !right.length) return Infinity
  let previous: number[] = []
  for (const a of left) {
    const row: number[] = []
    for (const [index, b] of right.entries()) {
      const prior = previous.length || index
        ? Math.min(previous[index] ?? Infinity, row[index - 1] ?? Infinity, previous[index - 1] ?? Infinity)
        : 0
      row.push(Math.max(Math.abs(a - b), prior))
    }
    previous = row
  }
  return previous[right.length - 1]
}

function comparisonText(text: string) {
  return text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
}

function editSimilarity(left: string, right: string): number {
  if (left.length < 60 || right.length < 60 || Math.min(left.length, right.length) / Math.max(left.length, right.length) < 0.82) return 0
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index)
  for (let i = 0; i < left.length; i++) {
    const row = [i + 1]
    for (let j = 0; j < right.length; j++) {
      row.push(Math.min(previous[j] + Number(left[i] !== right[j]), previous[j + 1] + 1, row[j] + 1))
    }
    previous = row
  }
  return 1 - previous[right.length] / Math.max(left.length, right.length)
}

export function narrativeStructureIssue(items: Segment[], cards: Assertion[], state: StoryUnderstandingState,
  sceneEvidenceId?: string, castNames: readonly string[] = []): ReviewIssue | undefined {
  // Verbatim overlap catches copied passages with connective changes. Edit
  // similarity also catches lightly rewritten receipts with broken n-grams.
  const sources = new Map(storyRuntimeReaderSnapshot(state).evidence.map(row => [row.evidence_id, row.source_text]))
  const visibleCards = cards.filter(card => sources.has(card.id))
  const protectedNames = [...new Set([
    ...castNames,
    ...state.evidence.flatMap(row => row.character_ids),
  ].filter(Boolean))]
  const ngramParagraph = reusedNarrationAt(items, visibleCards, protectedNames, true)
  const editParagraph = items.findIndex(item => item.type !== 'hook' && item.cardIds.some(id => {
    const source = sources.get(id)
    return source !== undefined && editSimilarity(comparisonText(item.text), comparisonText(source).slice(0, 2000)) >= 0.86
  }))
  const lexicalParagraph = ngramParagraph ?? (editParagraph === -1 ? undefined : editParagraph)
  if (sceneEvidenceId) {
    const first = items.findIndex(item => item.type !== 'hook')
    if (first >= 0 && !items[first].cardIds.includes(sceneEvidenceId)) {
      return {
        paragraph: first,
        criterion: 'opening',
        reason: '已识别出受阻场景。第一段应从这项行动被拦截的处境进入，并引用对应原段。',
      }
    }
  }

  // Match the predicate and an argument against a cited action. A citation
  // alone is weak evidence for action reuse because several beats can cite it.
  const events = state.events.flatMap(event => event.discourse_position === null ? [] : [{event, order:event.discourse_position}])
    .sort((a, b) => a.order - b.order || a.event.event_id.localeCompare(b.event.event_id)).map(row => row.event)
  const trajectory: { position: number; paragraph: number }[] = []
  const encountered = new Map<number, number>()
  for (const [paragraph, item] of items.entries()) {
    if (item.type === 'hook') continue
    const text = item.text.normalize('NFKC').toLowerCase()
    const linked = events.flatMap((event, position) => {
      if (!event.evidence.some(binding => item.cardIds.includes(binding.evidence_id))) return []
      const predicate = text.indexOf(event.action.predicate.normalize('NFKC').toLowerCase())
      const argument = Object.values(event.action.arguments).some(value => text.includes(value.normalize('NFKC').toLowerCase()))
      return predicate !== -1 && argument ? [{ position, predicate }] : []
    }).sort((a, b) => a.predicate - b.predicate)
    for (const match of linked) {
      const previous = encountered.get(match.position)
      if (previous !== undefined && items[previous].type === 'fact' && item.type === 'fact') {
        return { paragraph, criterion: 'expression', reason: '前文已经讲过这一行动。保留新发生的行动或结果。' }
      }
      encountered.set(match.position, paragraph)
      trajectory.push({ position: match.position, paragraph })
    }
  }

  if (lexicalParagraph === undefined) return
  const eventOrder = trajectory.map(match => match.position)
  const sourceOrder = [...new Set(eventOrder)].sort((a, b) => a - b)
  const coverage = eventOrder.filter((position, index) => position === sourceOrder[index]).length / eventOrder.length
  const followsSource = sourceOrder.length >= 3 && coverage >= 0.75 && discreteFrechet(eventOrder, sourceOrder) <= 1
  return {
    paragraph: lexicalParagraph,
    criterion: 'expression',
    reason: followsSource
      ? '这一段复用了原文措辞，全文还沿用了原文的行动组织。按所问的冲突重新组织。'
      : '这一段复用了原文的长句或用了相近句法。用自己的句法写出有据行动。',
  }
}
