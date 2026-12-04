import type { ExplorationCard } from '@anime/shared/exploration'
import { isRecord } from './record.ts'
import { reasonStoryUnderstanding } from './story-runtime-reasoning.ts'
import { storyRuntimeReaderSnapshot } from './story-runtime-narrative.ts'
import { freezeStoryUnderstandingState, type StoryUnderstandingState } from './story-understanding-state.ts'

export class OriginalSceneError extends Error {
  readonly stage: string
  readonly issues: readonly string[]
  constructor(stage: string, issues: readonly string[]) {

    super(stage + ' — ' + issues.join('；'))
    this.name = 'OriginalSceneError'
    this.stage = stage
    this.issues = issues
  }
}

export function demand(test: unknown, stage: string, issue: string): asserts test {
  if (!test) throw new OriginalSceneError(stage, [issue])
}

export function record(value: unknown, stage: string, field: string) {
  demand(isRecord(value), stage, field + ' must be an object')
  return value
}

export function string(value: unknown, stage: string, field: string, max = 1200, allowEmpty = false) {
  demand(typeof value === 'string' && !value.includes('\0') && (allowEmpty || !!value.trim()) && [...value].length <= max, stage, 'Invalid ' + field)
  return value
}

export function rows<T>(value: unknown, stage: string, field: string, min: number, max: number, read: (v: unknown) => T): T[] {
  demand(Array.isArray(value) && value.length >= min && value.length <= max, stage, 'Invalid ' + field + ' list')
  return value.map(read)
}

export function distinct<T>(items: readonly T[], stage: string, field: string) {
  demand(new Set(items).size === items.length, stage, 'Duplicate ' + field)
}

export function name(value: unknown, stage: string, field: string) {
  const id = string(value, stage, field, 96)
  demand(id === id.trim() && !['__proto__','constructor','prototype'].includes(id) && !/[\u0000-\u001f]/u.test(id), stage, 'Invalid ' + field)
  return id
}

type TextMap = Record<string, string>
type Memory = {
  id: string; scope: 'user' | 'session' | 'character'; subject: string; text: string; quote: string
  turn?: string; revision?: number; evidenceReferences?: string[]; related?: string[]
}
export type SceneBranch = {
  characters: Record<string, TextMap>
  world: TextMap
  relationships: Record<string, Record<string, TextMap>>
  memories: Record<string, Memory>
  unresolvedQuestions: string[]
  lastScene: string
}

function dictionary<T>(raw: unknown, field: string, read: (value: unknown, key: string) => T): Record<string,T> {
  return Object.assign(Object.create(null), Object.fromEntries(Object.entries(record(raw, 'context', field)).map(([key, value]) =>
    [name(key, 'context', field), read(value, key)])))
}

function textMap(value: unknown) {
  return dictionary(value, 'state field', item => string(item, 'context', 'state value', 1200, true))
}

function readBranch(raw: unknown): SceneBranch {
  const state = record(raw, 'context', 'state')
  const memories = dictionary(state.memories, 'memory', (value, key): Memory => {
    const row = record(value, 'context', 'memory')
    demand(row.id === key && (row.scope === 'character' || row.scope === 'session' || row.scope === 'user'), 'context', 'Invalid memory identity')
    const text = string(row.text,'context','memory text'), quote = string(row.quote,'context','memory quote')
    demand(quote.includes(text) && (row.scope === 'character' || row.subject === row.scope), 'context','Invalid memory source or owner')
    demand(row.revision===undefined || typeof row.revision==='number' && Number.isSafeInteger(row.revision) && row.revision>=0,'context','Invalid memory revision')
    return { id: key, scope: row.scope, subject: name(row.subject,'context','memory subject'), text, quote,
      ...(row.turn !== undefined && {turn:name(row.turn,'context','memory source turn')}),
      ...(row.revision !== undefined && {revision:row.revision}),
      ...(row.evidenceReferences != null && {evidenceReferences:rows(row.evidenceReferences,'context','memory evidence',0,16,v=>string(v,'context','evidence id',256))}),
      ...(row.related != null && {related:rows(row.related,'context','related memories',0,32,v=>name(v,'context','related memory'))}),
    }
  })
  return {
    characters: dictionary(state.characters, 'character', textMap),
    relationships: dictionary(state.relationships, 'relationship', value => dictionary(value, 'target', textMap)),
    world: textMap(state.world), memories,
    unresolvedQuestions: rows(state.unresolvedQuestions, 'context','unresolvedQuestions',0,32, item => string(item,'context','question')),
    lastScene: string(state.lastScene, 'context', 'lastScene', 12000, true),
  }
}

const traits = [
  'identity','background','personality','desire','need','fear','wound','belief','contradiction',
  'motivation','decisionPattern','characterArc','speechPattern','dialogueExamples',
] as const
type Trait = typeof traits[number]
const predicateTraits: Record<string, Trait> = {
  role: 'identity', history: 'background', traits: 'personality', values: 'belief', goal: 'desire', choice: 'decisionPattern',
  action: 'decisionPattern', arc: 'characterArc', speech: 'speechPattern', voice: 'speechPattern', dialogue: 'dialogueExamples',
}
type AssetSlot = { evidenceIds: string[]; branchValue?: string }
export type CharacterAsset = { name: string; traits: Record<Trait, AssetSlot> }

function slot(predicate: string): Trait | undefined {
  const pieces = predicate.toLowerCase().split(/[.:-]/)
  const key = pieces.at(-1)!.replace(/_/g,'')
  return traits.find(trait => trait.toLowerCase() === key) ?? predicateTraits[key]
    ?? (pieces.includes('speech') ? 'speechPattern' : undefined)
}

/** Keep source anchors in every recalled memory and rank within its owner scope. */
export function recallSceneMemories(branch: SceneBranch, query: string, scope: Memory['scope'], subject?: string, limit = 8) {
  const terms = [...new Set(query.normalize('NFKC').toLowerCase().match(/[\p{Script=Han}]|[\p{L}\p{N}]+/gu) ?? [])]
  return Object.values(branch.memories).filter(row=>row.scope===scope && (!subject || row.subject===subject)).map(row=>{
    const content=(row.subject+' '+row.text).normalize('NFKC').toLowerCase()
    return {row,score:terms.reduce((n,t)=>n+Number(content.includes(t)),0)}
  }).sort((a,b)=>b.score-a.score || (b.row.revision??0)-(a.row.revision??0) || a.row.id.localeCompare(b.row.id))
    .slice(0,limit).map(hit=>hit.row)
}

export function branchAuthorContext(branch: SceneBranch, query: string) {
  const recalled = (['user','session','character'] as const).flatMap(scope=>recallSceneMemories(branch,query,scope))
  return {...branch,memories:Object.fromEntries(recalled.map(memory=>[memory.id,memory]))}
}

export type SceneSource = {
  id: string; text: string; source: string; href: string; kind: 'fact' | 'interpretation'
  domain?: string; predicate?: string; subject?: string; object?: string
}

export type SceneRequest = {
  turnId: string; work: string; version: number; branchId: string; revision: number; question: string
  state: unknown; cards: readonly ExplorationCard[]; understanding: StoryUnderstandingState
  castNames?: readonly string[]; understandingAncestorId?: string
}

/** A turn-local projection. Asset slots contain references into the worldbook and optional private branch overrides. */
export function sceneIntelligence(input: SceneRequest, requireGrounded = true) {
  name(input.turnId,'context','turnId')
  name(input.branchId,'context','branchId')
  string(input.question,'context','question',4000)
  demand(Number.isSafeInteger(input.revision) && input.revision >= 0 && Number.isSafeInteger(input.version) && input.version > 0, 'context','Invalid branch or work version')
  demand(input.castNames === undefined || Array.isArray(input.castNames) && input.castNames.every(v => typeof v === 'string'), 'context','Invalid cast roster')
  demand(input.understanding.schema_version === 2 && input.understanding.work_version === input.work + '/' + input.version, 'context','Mismatched work understanding')
  const understanding = freezeStoryUnderstandingState(input.understanding)
  const snapshot = storyRuntimeReaderSnapshot(understanding)
  const branch = readBranch(input.state)
  const cards = new Map(input.cards.map(card => [card.id, card]))
  const sources: SceneSource[] = snapshot.evidence.flatMap(row => {
    const card = cards.get(row.evidence_id)
    if (!card || !row.provenance || card.text !== row.source_text || card.href !== row.provenance.href
      || card.source !== row.provenance.source || card.assertionType !== row.provenance.assertion_type
      || !card.evidenceIds || row.provenance.anchors.length !== new Set(card.evidenceIds).size
      || !row.provenance.anchors.every(id => card.evidenceIds!.includes(id)) || !['grounded','complementary'].includes(row.evidence_type)) return []
    return [{id: row.evidence_id, text: row.source_text, source: row.provenance.source, href: row.provenance.href,
      kind: row.provenance.assertion_type, domain: card.domain, predicate: card.predicate, subject: card.subject, object: card.object}]
  })
  demand(sources.length === snapshot.evidence.filter(row => ['grounded','complementary'].includes(row.evidence_type)).length, 'context','An authoritative receipt does not match the visible understanding')
  if (requireGrounded) demand(sources.some(row => row.kind === 'fact'), 'context', 'No visible, grounded source for this work version')
  const cast = new Set([...input.castNames ?? [], ...Object.keys(branch.characters)])
  for (const source of sources) {
    if (['character','decision','relationship'].includes(source.domain ?? '') && source.subject) cast.add(source.subject)
    if (source.domain === 'relationship' && source.object) cast.add(source.object)
  }
  for (const row of snapshot.knowledge) if (row.viewpoint.kind === 'character') cast.add(row.viewpoint.character_id)
  const sourceIds = new Set(sources.map(row => row.id))
  const assets = Object.fromEntries([...cast].map(actor => {
    name(actor,'context','cast member')
    const fields = branch.characters[actor] ?? {}
    const slots = Object.fromEntries(traits.map((field): [Trait,AssetSlot] => [field, { evidenceIds: [], ...(Object.hasOwn(fields, field) && {branchValue: fields[field]}) }])) as CharacterAsset['traits']
    for (const s of sources) {
      if (!['character','decision','style'].includes(s.domain ?? '') || !s.predicate || s.subject !== actor) continue
      const key = slot(s.predicate)
      if (key) slots[key].evidenceIds.push(s.id)
    }
    return [actor, {name: actor, traits: slots} satisfies CharacterAsset]
  }))
  const perspectives = Object.fromEntries([...cast].map(actor => [actor, snapshot.knowledge.flatMap(row => {
    if (row.viewpoint.kind !== 'character' || row.viewpoint.character_id !== actor || row.status === 'unaware') return []
    const evidenceIds = row.evidence.map(binding => binding.evidence_id)
    return evidenceIds.length && evidenceIds.every(id => sourceIds.has(id)) ? [{status: row.status, proposition: row.proposition, evidenceIds}] : []
  })]))
  const relationships = snapshot.relationships.map(row => ({
    from: row.initial_relationship.character_a_id, to: row.initial_relationship.character_b_id,
    initial: row.initial_relationship.relation, conflict: row.conflict.issue, change: row.relationship_change.relation,
    actions: [row.character_a_behavior.action, row.character_b_behavior.action],
    emotion: row.emotional_consequence, evidenceIds: row.evidence.map(binding => binding.evidence_id),
  })).filter(row => row.evidenceIds.every(id => sourceIds.has(id)))
  // Keep each direction independent, including an unreciprocated change in a private branch.
  const directions = new Map<string, {from:string; to:string}>()
  const addPair = (a: string, b: string) => {
    for (const [from,to] of [[a,b],[b,a]]) directions.set(JSON.stringify([from,to]), {from,to})
  }
  for (const row of relationships) addPair(row.from,row.to)
  for (const [from,targets] of Object.entries(branch.relationships)) for (const to of Object.keys(targets)) addPair(from,to)
  const standpoints = [...directions.values()].map(({from,to}) => ({
    from, to, branchState: branch.relationships[from]?.[to] ?? {},
    awareness: (perspectives[from] ?? []).filter(row => row.evidenceIds.some(id =>
      sources.some(s => s.id === id && s.domain === 'relationship' && (s.subject === to || s.object === to)))),
  }))
  const rules = sources.filter(source => source.domain === 'world' && source.kind === 'fact').map(source => {
    const terms = source.predicate?.toLowerCase().split(/[._:-]/) ?? []
    const category = terms.includes('exception') ? 'exception' : terms.includes('limit') || terms.includes('restriction') ? 'limit'
      : terms.includes('rule') || terms.includes('law') ? 'rule' : 'world_fact'
    return {...source, category}
  })
  return freezeSceneData({ workVersion: snapshot.work_version, understanding, story:reasonStoryUnderstanding(understanding, {category:'causal'}),
    sources, assets, perspectives, relationships, standpoints, rules, branch })
}
export function freezeSceneData<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freezeSceneData(child)
    Object.freeze(value)
  }
  return value
}
export type SceneIntelligence = ReturnType<typeof sceneIntelligence>
