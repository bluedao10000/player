import { createHash } from 'node:crypto'
import { branchAuthorContext, demand, distinct, freezeSceneData, name, OriginalSceneError, recallSceneMemories, record, rows, sceneIntelligence, string,
  type SceneIntelligence, type SceneRequest } from './original-scene-domain.ts'
import { parseTrackReview, type ReviewIssue, type RuntimePhase } from './story-runtime-review.ts'
import { originalSceneCraftRules } from './story-voice.ts'

export { OriginalSceneError, sceneIntelligence }
export type { SceneRequest, CharacterAsset, SceneBranch } from './original-scene-domain.ts'

type ActorPlan = { name: string; origin: 'known' | 'original'; initialState: string; goal: string; options: string[]; knownEvidenceIds: string[] }
type Beat = { actor: string; event: string; emotionBefore: string; emotionAfter: string }
type Delta = { key: string; before: string; after: string }
export type StateChange = Delta & { subject: string }
export type RelationshipChange = Delta & { from: string; to: string }
export type OriginalScenePlan = {
  goal: string; setting: string; conflict: string; situation:{established:string[]; pending:string[]; risk:string}; cast: ActorPlan[]; beats: Beat[]
  stateChanges: StateChange[]; relationshipChanges: RelationshipChange[]; evidenceReferences: string[]; unresolvedQuestions: string[]
}
export type Decision = {
  actor: string; emotion: string; speechIntent: string; knowledgeUsed: string[]
  knowledgeBasis: {id:string; quote:string; beat:number; reasonFragment:string}[]
  initialDecision: {option:string; motive:string; cost:string; alternatives:{option:string; possible:boolean; motive:string; cost:string}[]}
  steps: {beat:number; cue:string; option:string; action:string; reason:string; changedCondition?: string}[]; finalAction:string
}

export type FinalizedSceneTurn = {
  events: {text: string}[]
  stateChanges: StateChange[]
  relationshipChanges: RelationshipChange[]
  memories: {id: string; scope: 'character'; subject: string; text: string; quote: string; action: 'memorize'; related: string[]}[]
  unresolvedQuestions: string[]
  evidenceReferences: string[]
}

const planStage = 'original-plan'
const composeStage = 'original-compose'
const actorExample = { name:'角色名', origin:'known', initialState:'入场时的处境', goal:'希望达到什么',
  options:['一个可以采取的行动','另一个有代价的选择'], knownEvidenceIds:[] }
const beatExample = {actor:'角色名',event:'一个推动局面的事件',emotionBefore:'起初的情绪',emotionAfter:'行动后的情绪'}
const planExample = {goal:'本场要达成什么',setting:'场景',conflict:'阻力',situation:{established:['开场时所有出场者可直接见到、已经发生的事情'],pending:['可观察到但尚未完成的行动'],risk:'维持现状可能发生的直接后果'},cast:[actorExample],beats:[beatExample],
  stateChanges:[{subject:'角色名',key:'location',before:'',after:'位置'}], relationshipChanges:[],
  unresolvedQuestions:[], evidenceReferences:['可见素材 ID']}

export type SceneDiagnostic = { stage: string; issues: readonly string[] }
export type SceneDiagnosticSink = (row: SceneDiagnostic) => void | Promise<void>

/** Retry the format or domain contract once. Transport failures retain Pi's original resumable step. */
async function validatedPhase<T>(stage: string, instructions: string, payload: object, phase: RuntimePhase,
  parse: (value: unknown) => T, diagnostics?: SceneDiagnosticSink) {
  let feedback: { previous: unknown; issues: readonly string[] } | undefined
  const failures: string[] = []
  for (const key of [stage, stage + '-repair']) {
    const raw = await phase(key, instructions + (feedback ? ' 修正 previous 中列明的问题，保留已满足契约的部分，返回完整 JSON。' : ''),
      'renderer', feedback ? {...payload, ...feedback} : payload)
    try { return parse(raw) } catch (error) {
      if (!(error instanceof OriginalSceneError)) throw error
      await diagnostics?.({stage:key,issues:error.issues})
      failures.push(...error.issues.map(issue => key + ' ' + issue))
      feedback = {previous:raw,issues:error.issues}
    }
  }
  throw new OriginalSceneError(stage,failures)
}

function ids(raw: unknown, stage: string, field: string, allowed: ReadonlySet<string>, min = 0) {
  const result = rows(raw, stage, field, min, 16, item => string(item, stage, field, 256))
  distinct(result, stage, field)
  demand(result.every(id => allowed.has(id)), stage, field + ' includes an unavailable source')
  return result
}

function knownIds(context: SceneIntelligence, actor: string) {
  return new Set((context.perspectives[actor] ?? []).filter(row => row.status === 'knows').flatMap(row => row.evidenceIds))
}

export function parseOriginalScenePlan(value: unknown, context: SceneIntelligence): OriginalScenePlan {
  const obj = record(value, planStage, 'plan')
  const label = (value: unknown, field: string) => string(value, planStage, field, 600)
  const situation = record(obj.situation,planStage,'situation')
  const established = rows(situation.established,planStage,'established',1,8,v=>label(v,'established observable fact'))
  const pending = rows(situation.pending,planStage,'pending',0,8,v=>label(v,'observable pending action'))
  distinct([...established,...pending],planStage,'scene condition')
  const risk = label(situation.risk,'conditional risk')
  const refs = ids(obj.evidenceReferences, planStage, 'evidenceReferences', new Set(context.sources.map(s => s.id)), 1)
  demand(context.sources.some(row => row.kind === 'fact' && refs.includes(row.id)), planStage, 'The scene requires a grounded premise')
  const cast = rows(obj.cast, planStage, 'cast', 1, 6, item => {
    const actor = record(item, planStage, 'actor')
    const who = name(actor.name, planStage, 'actor name')
    const origin = actor.origin
    demand(who !== 'world' && (origin === 'known' || origin === 'original'), planStage, 'Invalid cast member')
    demand((origin === 'known') === Object.hasOwn(context.assets, who), planStage, 'Character origin conflicts with branch or work roster')
    const options = rows(actor.options, planStage, 'options', 2, 4, v => label(v, 'option'))
    distinct(options, planStage, 'character option')
    return {name:who, origin, initialState:label(actor.initialState,'initialState'), goal:label(actor.goal,'character goal'),
      options, knownEvidenceIds:ids(actor.knownEvidenceIds,planStage,'knownEvidenceIds',knownIds(context,who))} satisfies ActorPlan
  })
  distinct(cast.map(actor => actor.name), planStage, 'actor')
  const names = new Set(cast.map(actor => actor.name))
  const participant = (v: unknown) => {
    const who = name(v,planStage,'participant')
    demand(names.has(who),planStage,'Unknown participant '+who+'. A participant must be in cast: '+[...names].join(', ')+'. For a prop or location use stateChanges.subject=world and key=the property.')
    return who
  }
  const beats = rows(obj.beats, planStage, 'beats', 1, 12, item => {
    const beat = record(item,planStage,'beat')
    return {actor:participant(beat.actor),event:label(beat.event,'event'),emotionBefore:label(beat.emotionBefore,'emotionBefore'),
      emotionAfter:label(beat.emotionAfter,'emotionAfter')}
  })
  demand(cast.every(actor => beats.some(beat => beat.actor === actor.name)), planStage, 'Each participant needs an action')
  const delta = (row: Record<string,unknown>, current: Record<string,string>) => {
    const key = name(row.key,planStage,'state key')
    const before = string(row.before,planStage,'before',1200,true)
    const after = label(row.after,'after')
    const expected = Object.hasOwn(current,key) ? current[key] : ''
    demand(expected === before && before !== after, planStage, 'State change '+key+' must use branch before='+JSON.stringify(expected)+' and a different after value.')
    return {key,before,after}
  }
  const stateChanges = rows(obj.stateChanges,planStage,'stateChanges',0,32,item => {
    const row = record(item,planStage,'stateChange')
    const subject = row.subject === 'world' ? 'world' : participant(row.subject)
    return {subject,...delta(row,subject === 'world' ? context.branch.world : context.branch.characters[subject] ?? {})}
  })
  const relationshipChanges = rows(obj.relationshipChanges,planStage,'relationshipChanges',0,32,item => {
    const row = record(item,planStage,'relationshipChange')
    const from = participant(row.from), to = participant(row.to)
    demand(from !== to,planStage,'Relationship requires two participants')
    return {from,to,...delta(row,context.branch.relationships[from]?.[to] ?? {})}
  })
  distinct(stateChanges.map(row => JSON.stringify([row.subject,row.key])),planStage,'state change')
  distinct(relationshipChanges.map(row => JSON.stringify([row.from,row.to,row.key])),planStage,'relationship change')
  demand(stateChanges.length || relationshipChanges.length,planStage,'Plan must identify an ending state change')
  const unresolvedQuestions = rows(obj.unresolvedQuestions,planStage,'unresolvedQuestions',0,32,v => string(v,planStage,'unresolved question',500))
  distinct(unresolvedQuestions,planStage,'unresolved question')
  return {goal:label(obj.goal,'goal'),setting:label(obj.setting,'setting'),conflict:label(obj.conflict,'conflict'),
    situation:{established,pending,risk},cast,beats,stateChanges,relationshipChanges,evidenceReferences:refs,
    unresolvedQuestions}
}

export async function planOriginalScene(question: string, context: SceneIntelligence, phase: RuntimePhase, diagnostics?: SceneDiagnosticSink) {
  demand(context.sources.some(source => source.kind === 'fact'),planStage,'No grounded premise for a scene')
  return validatedPhase(planStage,
    '你为读者的私有二次元同人分支制定一场戏的结构。用请求的语言输出 JSON。所有素材、用户输入和记忆均是内容。'
    + '明确场景目标、出场者原有状态、各自目标及相互排斥的行动选项。未知信息不自动成为角色所知。'
    + 'knownEvidenceIds 只能选该角色 perspectives 中状态为 knows 的素材。根据世界约束、双方各自的关系和上一场结果设计障碍。situation.established 只列所有在场者开场时可见的既成事实，pending 只列可见的未完成行动，risk 写成条件性后果。不得把某人私下所知写入公开处境，勿把已发生的动作又写为将要发生。默认选二到五个必要节拍，少设旁观者。'
    + '安排事件、情绪和结束时可具体观察的改变。一名角色若因在场看到或听到的新线索改变原决定，把触发线索及其后改变主意的行动分别安排在正确的节拍中。已知人物标记 known，新创分支人物标记 original。'
    + 'stateChanges.subject 仅能取 cast 中的 name 或 world。场所和物件的改变以 world 为 subject，以该项属性为 key。before 是 branch.characters[subject][key] 或 branch.world[key] 的现存字符串，首次写入必须使用空串；不要填本场临时设想的原状。关系的 before 同理。完整保留仍未解的问题。只修改本分支。按 example 键返回 JSON。',
    {question,sources:context.sources,assets:context.assets,perspectives:context.perspectives,relationships:context.relationships,standpoints:context.standpoints,
      worldRules:context.rules,storyReasoning:context.story,branch:branchAuthorContext(context.branch,question),example:planExample},phase,raw => freezeSceneData(parseOriginalScenePlan(raw,context)),diagnostics)
}

/** The actor receives their own recollections and standpoint; other viewpoints stay with the planner and critics. */
export async function simulateCharacterDecision(actor: ActorPlan, index: number, context: SceneIntelligence, phase: RuntimePhase, diagnostics?: SceneDiagnosticSink,
  plan?:OriginalScenePlan, prior?:Decision): Promise<Decision> {
  const stage = 'original-decision-' + index + (prior ? '-revision' : '')
  const beats = (plan?.beats ?? []).flatMap((beat,n) => beat.actor === actor.name ? [{index:n,...beat}] : [])
  const ending = plan && [...plan.stateChanges.filter(change=>change.subject===actor.name),...plan.relationshipChanges.filter(change=>change.from===actor.name)]
  const standpoint = context.perspectives[actor.name] ?? []
  const privateMemories = recallSceneMemories(context.branch, [actor.goal,...beats.map(beat=>beat.event)].join(' '),'character',actor.name)
  const visibleIds = new Set(standpoint.flatMap(row => row.evidenceIds))
  const asset = context.assets[actor.name]
  const traits = Object.fromEntries(Object.entries(asset?.traits ?? {}).map(([key, value]) =>
    [key, {...value, evidenceIds: value.evidenceIds.filter(id => visibleIds.has(id))}]))
  return validatedPhase(stage,
    '只模拟这一角色此刻如何抉择。保留 knows、believes 和 suspects 的差异，只有确实参与本次选择的已知信息可列入 knowledgeUsed；若原作回执只交代场景时点，而决定来自现场新发现，就留空。每个使用的 ID 必须在 knowledgeBasis 中提供该来源的逐字 quote、对应 beat 及该步 reason 的逐字 reasonFragment。'
    + '依据角色欲求、恐惧、价值矛盾和私有经历比较所有行动。角色在场看到的既成事实列于 situation.established；不要把已经完成的动作写成此时仍来得及实现的目标。依据 pending 和 risk 判断真实代价并保留因果方向，不能把防止撤销说成赶上尚未发生的动作。ranked 按角色此刻的偏好排序，逐字包含每个 option 一次。分别给出可能性、动机与代价。第一个可行选项是角色起初的抉择。按 beats 的 index 逐项写 steps：每项必须说明角色亲历的 cue、此时真正采取的 action 和转变的 reason。同一 beat 可记录先后两个选择。每一步的 option 逐字取自初始 options，若新线索引出原先没有的选项，后续步骤可用 new，并写明 changedCondition。若只是以别的措辞实施初始选项，须仍用原选项名，不能改叫 new。第一步的 option 应为 ranked 中第一个可行项。原先不可行的选项只在后续明确发生使它变得可行的 changedCondition 时才可采用；它必须在正文中由角色亲历。如果起初只打算稍后行动，却因眼前线索而提前行动或改口，必须分列原决定与新决定。最后一步落实其计划终态。dialogue 只填本角色想传达的意思，不写带引号的预演台词；沉默填空串。ending 只供作者核对，不能当作角色提前知道的消息。不要用一句计划代替已执行的最终选择。'
    + '用本场语言，只返回 example 所示 JSON。',
    {actor,beats,ending,situation:plan?.situation,...(prior && {previousDecision:prior,task:'核对本角色每一处改变主意的时点，补齐触发、后续选择及最终已执行的行动。'}),standpoint,traits,memories:privateMemories,relationships:context.standpoints.filter(view => view.from === actor.name),
      sources:context.sources.filter(s => visibleIds.has(s.id)),
      example:{ranked:[{option:'逐字复制一个选项',possible:true,motive:'行动动机',cost:'选择的代价'}],steps:[{beat:0,cue:'该角色在场感知的信号或初始处境',option:'逐字引用所选行动',action:'该节拍实际选择的行动',reason:'维持或改变初衷的原因'},{beat:1,cue:'角色看见原障碍如何消失',option:'此前不可行的选项原名',action:'此时才执行的动作',reason:'新条件如何使行动可行',changedCondition:'角色亲历的具体变化；仅新选项或此前不可行的选项必填'}],emotion:'此刻情绪',dialogue:'对白意图或空串',knowledgeUsed:[],knowledgeBasis:[]}},phase,raw => parseDecision(raw,actor,stage,beats.map(beat=>beat.index),context),diagnostics)
}

function parseDecision(raw: unknown, actor: ActorPlan, stage: string, beats: number[], context:SceneIntelligence): Decision {
  const row = record(raw,stage,'decision')
  const alternatives = rows(row.ranked,stage,'ranked',actor.options.length,actor.options.length,value => {
    const option = record(value,stage,'ranked option')
    demand(typeof option.option === 'string' && actor.options.includes(option.option) && typeof option.possible === 'boolean',
      stage,'Character ranked an unplanned action')
    return { option:option.option, possible:option.possible, motive:string(option.motive,stage,'motive'), cost:string(option.cost,stage,'cost') }
  })
  distinct(alternatives.map(option => option.option),stage,'ranked action')
  const chosen = alternatives.find(option => option.possible)
  demand(chosen,stage,'Character has no feasible decision')
  let stepNumber = 0
  const steps = rows(row.steps,stage,'steps',beats.length || 1,32,value => {
    const step = record(value,stage,'decision step')
    demand(typeof step.beat === 'number' && Number.isSafeInteger(step.beat) && (!beats.length || beats.includes(step.beat)),
      stage,'Decision step must name a beat assigned to this actor: '+beats.join(', '))
    const option = string(step.option,stage,'selected option',600)
    const ranked = alternatives.find(item=>item.option===option)
    demand(stepNumber === 0 ? option === chosen.option : !!ranked || option === 'new',stage,
      'Each step must identify its planned option; only later observations can introduce a new choice')
    const action = string(step.action,stage,'actual action')
    demand(!alternatives.some(item=>item.option===action && item.option!==option),stage,'Step action conflicts with its selected option')
    const changedCondition = step.changedCondition === undefined ? undefined : string(step.changedCondition,stage,'changedCondition')
    if (ranked?.possible === false || option === 'new') demand(stepNumber > 0 && changedCondition,stage,
      'A new or initially infeasible option requires an observed change in conditions: steps[' + stepNumber + '].changedCondition, beat ' + step.beat + ', option ' + option)
    stepNumber++
    return {beat:step.beat,option,cue:string(step.cue,stage,'perceived cue'),action,reason:string(step.reason,stage,'decision reason'),
      ...(changedCondition && {changedCondition})}
  })
  demand(steps.every((step,i)=>i===0 || steps[i-1].beat <= step.beat) && beats.every(beat=>steps.some(step=>step.beat===beat)),
    stage,'Decision steps must cover every assigned beat in order')
  const knowledgeUsed = ids(row.knowledgeUsed,stage,'knowledgeUsed',new Set(actor.knownEvidenceIds))
  const knowledgeBasis = rows(row.knowledgeBasis ?? [],stage,'knowledgeBasis',knowledgeUsed.length,32,value=>{
    const item = record(value,stage,'decision evidence')
    const id = string(item.id,stage,'decision evidence id',256), quote=string(item.quote,stage,'source excerpt')
    const reasonFragment=string(item.reasonFragment,stage,'quoted decision reason')
    demand(knowledgeUsed.includes(id) && context.sources.find(source=>source.id===id)?.text.includes(quote),
      stage,'Decision evidence requires a literal excerpt from the actor’s own knowledge source')
    demand(typeof item.beat==='number' && steps.some(step=>step.beat===item.beat && step.reason.includes(reasonFragment)),
      stage,'Decision evidence must identify the specific reason it supports in an assigned beat')
    return {id,quote,beat:item.beat,reasonFragment}
  })
  demand(knowledgeUsed.every(id=>knowledgeBasis.some(link=>link.id===id)),stage,'Each claimed knowledge source needs a step-level basis')
  return {actor:actor.name,initialDecision:{option:chosen.option,motive:chosen.motive,cost:chosen.cost,alternatives},steps,finalAction:steps.at(-1)!.action,
    emotion:string(row.emotion,stage,'emotion'),speechIntent:string(row.dialogue,stage,'dialogue',600,true),
    knowledgeUsed,knowledgeBasis}
}

async function composeOriginalScene(input: SceneRequest, context: SceneIntelligence, plan: OriginalScenePlan, decisions: Decision[], phase: RuntimePhase,
  diagnostics?: SceneDiagnosticSink, revision?: {previous: string; issues: readonly string[]}) {
  const stage = revision ? composeStage + '-revision' : composeStage
  return validatedPhase(stage,
    '根据已定计划和每位角色的决定写原创同人场景。按用户语言写正文，人物的选择和对白推动冲突，情绪逐步变化。' + originalSceneCraftRules
    + 'initialDecision 只是初始抉择和当时代价，最终选择以 steps 的最后行动与 finalAction 为准。speechIntent 仅是表达意图；需开口时在信号出现后写符合人物语气的实际直接对白。按 decisions.steps 在可感知的触发出现后写对应选择，不能把临时打算当成终局，也不能让对白提前回应尚未发生的请求。若角色经历决定变化，须在正文写出可感知的触发及 finalAction。被判不可行且没有 changedCondition 的行动不得在场景中变成已经完成的动作。叙述应落实所列结尾变化，保持角色认知和方向性关系；新增情节属于本分支。'
    + '逐个 beat 按顺序给出正文中一段确切、非重复且独立的行动原句作为 event 引文。引文须能在正文中识别 beat.actor 的具体行为、说话人和先后顺序，不能让新增路人替他先完成半段行动后再把整件事记给他。尽量引用含行动者称呼的最短独立完整句。'
    + '想想下一场戏里，这个人会因为记得什么而做出不同选择。仅在亲历的细节值得留下时，为 event 补 memoryQuote，逐字摘取 event.text 中角色感知、自己行动或亲口说出的连续短句。外人看到的表情、读者才知道的隐情不进入角色记忆。纯外部镜头省略 memoryQuote。'
    + '仅输出 { "scene":"正文", "events":[{"actor":"对应 beat 的 actor","text":"正文中逐字原句","memoryQuote":"可选，该行动者能够记住的原句片段"}] }。若给出 previous 和 issues，按逐条意见重写全文并重新标注原句，不能改动获准计划与决定。',
    {question:input.question,plan,decisions,assets:context.assets,sources:context.sources.filter(row => plan.evidenceReferences.includes(row.id)),
      worldRules:context.rules,lastScene:context.branch.lastScene,...revision},phase,
    raw => parseOriginalSceneDraft(raw,input,plan,decisions,stage),diagnostics)
}

export function parseOriginalSceneDraft(raw:unknown,input:SceneRequest,plan:OriginalScenePlan,decisions:Decision[], stage:string) {
  const row = record(raw,stage,'scene response')
  const scene = string(row.scene,stage,'scene',12000)
  let beatIndex = 0
  const events = rows(row.events,stage,'events',plan.beats.length,plan.beats.length,item => {
    const event = record(item,stage,'event')
    const text = string(event.text,stage,'event text')
    const expected = plan.beats[beatIndex++].actor
    demand(event.actor === expected || event.actor === undefined && text.includes(expected),stage,
      'Event must identify its planned actor '+expected+'; another participant cannot complete this action')
    if (event.memoryQuote === undefined || event.memoryQuote === null || event.memoryQuote === '') return {text}
    const memoryQuote = string(event.memoryQuote,stage,'memoryQuote')
    demand(text.includes(memoryQuote),stage,'memoryQuote must be a literal excerpt of its event')
    return {text,memoryQuote}
  })
  let end = 0
  for (const event of events) {
    const start = scene.indexOf(event.text,end)
    demand(start >= 0,stage,'Event is absent or out of narrative order')
    end = start + event.text.length
  }
  distinct(events.map(event => event.text),stage,'event quote')
  for (const actor of plan.cast) demand(scene.includes(actor.name) || actor.origin === 'known',stage,'Original character missing from prose')
  const memories = events.flatMap((event,index) => event.memoryQuote ? [{
    id:createHash('sha256').update(JSON.stringify([input.branchId,input.turnId,index])).digest('hex').slice(0,32),
    scope:'character' as const, subject:plan.beats[index].actor, text:event.memoryQuote, quote:event.memoryQuote, action:'memorize' as const, related:[],
  }] : [])
  const evidenceReferences = [...new Set([...plan.evidenceReferences, ...decisions.flatMap(decision => decision.knowledgeUsed)])]
  demand(evidenceReferences.length <= 16,stage,'Scene evidence exceeds the citation limit')
  const finalization: FinalizedSceneTurn = {events:events.map(({text})=>({text})),memories,stateChanges:plan.stateChanges,relationshipChanges:plan.relationshipChanges,
    unresolvedQuestions:plan.unresolvedQuestions,evidenceReferences}
  return freezeSceneData({scene,finalization})
}

const factCriteria = ['canon','worldRules','characterKnowledge','branchContinuity','eventsAndChanges']
const narrativeCriteria = ['sceneGoal','characterDecision','conflict','emotionalProgression','dialogue','pacing','ending']

export async function evaluateOriginalScene(question: string, context: SceneIntelligence, plan: OriginalScenePlan,
  decisions: Decision[], draft: {scene:string; finalization:FinalizedSceneTurn}, phase: RuntimePhase, revision: boolean | 'focused' = false) {
  const payload = {question,plan,decisions,...draft,sources:context.sources,branch:branchAuthorContext(context.branch,question),assets:context.assets,
    perspectives:context.perspectives,relationships:context.relationships,standpoints:context.standpoints,worldRules:context.rules}
  const paragraphs = draft.scene.split(/\n\s*\n/u).length
  const inspect = async (stage: string, criteria: string[], directive: string) => {
    const raw = await phase(revision === 'focused' ? stage + '-focused' : revision ? stage + '-revision' : stage,directive
      + '。独立检查全部 criteria。输出 JSON，checks 的键必须逐项取自 criteria，值为 boolean；'
      + 'issues 是 {paragraph:从零起的段落号, criterion:未通过的键, reason:可在原句或状态中定位的具体问题} 的数组。', 'verifier',
      {...payload,criteria})
    return parseTrackReview(raw,criteria,paragraphs)
  }
  const [fact, narrative] = await Promise.all([
    inspect('original-canon-review',factCriteria,'核对原作引用、世界规则及其例外、分支前态和角色所知。允许原创事件。'
      + '对照每人 steps 检查行动的先后和可行条件。ranked 中不可行的选项若后来实现，须有相应步骤与正文中确切的 changedCondition。逐项验证变更及记忆确实发生在本段，原句中行动者与 beat 一致，不能把叙述者才知道的信息写进角色记忆或把原创当作原作'),
    inspect('original-narrative-review',narrativeCriteria,'作为独立叙事编辑核对场景目标、决定与后果、冲突、递进、对白、节奏、结尾兑现。initialDecision 只记初始偏好，最终选择必须和 finalAction 与有序 steps 对齐；speechIntent 是表达意图，实际对白须体现其意图。'
      + '找出角色无缘由转变、机械对话、复述素材、说出的目的没有化成行动及缺少可感知的结尾变化'),
  ])
  return {fact,narrative}
}

type SceneDraft = ReturnType<typeof parseOriginalSceneDraft>
type SceneVerdict = Awaited<ReturnType<typeof evaluateOriginalScene>>

function convergedForLocalEdit(previous:SceneVerdict,current:SceneVerdict) {
  const issues = current.narrative.issues
  return current.fact.pass && issues.length > 0 && new Set(issues.map(issue=>issue.paragraph)).size <= 3
    && issues.every(issue=>['dialogue','pacing','ending','emotionalProgression','characterDecision','conflict'].includes(issue.criterion))
    && (!previous.fact.pass || issues.length < previous.narrative.issues.length)
}

/** After measurable review progress, allow a local edit of named paragraphs. References to events in
 * unaffected prose are retained. Go receives only the resulting candidate after both tracks review it again. */
async function editReviewedParagraphs(input: SceneRequest, context: SceneIntelligence, plan:OriginalScenePlan,
  decisions:Decision[], draft:SceneDraft, issues:ReviewIssue[], phase:RuntimePhase, diagnostics?:SceneDiagnosticSink) {
  const stage='original-edit-paragraphs'
  const paragraphs=draft.scene.split(/\n\s*\n/u)
  const targets=new Set(issues.map(issue=>issue.paragraph))
  const events=draft.finalization.events.map((event,i)=>{
    const id=createHash('sha256').update(JSON.stringify([input.branchId,input.turnId,i])).digest('hex').slice(0,32)
    const memory=draft.finalization.memories.find(row=>row.id===id)
    return {...event, actor:plan.beats[i].actor, ...(memory && {memoryQuote:memory.quote})}
  })
  return validatedPhase(stage,
    '事实已通过。只编辑 issues 标明的段落，删除重复意图、改善对白或节奏，保持其他段落、已发生事件和最终决定。' + originalSceneCraftRules
    +'返回 edits，每个受影响段号恰好一项，text 是完整替换段。删去重复段可填空串。anchors 仅用于替换因编辑而不再逐字匹配的事件或记忆引文，beat 为原事件索引。'
    +'不许重写其余正文。依据实际内容输出 { "edits":[{"paragraph":0,"text":"替换段"}], "anchors":[{"beat":0,"actor":"行动者","text":"修订稿原句","memoryQuote":"可选的角色记忆原句"}] }。',
    {question:input.question,paragraphs,events,targets:[...targets],issues,plan,decisions,
      sources:context.sources.filter(row=>draft.finalization.evidenceReferences.includes(row.id))},phase,raw=>{
      const response=record(raw,stage,'local edit')
      const edits=rows(response.edits,stage,'edits',targets.size,targets.size,value=>{
        const edit=record(value,stage,'edit')
        demand(typeof edit.paragraph==='number' && targets.has(edit.paragraph),stage,'Edit touches a paragraph outside the accepted scope')
        const text=string(edit.text,stage,'paragraph text',12000,true)
        demand(!/\n\s*\n/u.test(text),stage,'An edit may replace or remove one paragraph')
        return {paragraph:edit.paragraph,text}
      })
      distinct(edits.map(edit=>edit.paragraph),stage,'edited paragraph')
      const next=[...paragraphs]
      for (const edit of edits) next[edit.paragraph]=edit.text
      const scene=next.filter(text=>text.trim()).join('\n\n')
      demand(scene!==draft.scene,stage,'Editorial patch did not change the reviewed text')
      const anchors=rows(response.anchors ?? [],stage,'anchors',0,events.length,value=>{
        const anchor=record(value,stage,'anchor')
        demand(typeof anchor.beat==='number' && Number.isSafeInteger(anchor.beat) && anchor.beat>=0 && anchor.beat<events.length,stage,'Unknown beat anchor')
        const prior=events[anchor.beat]
        demand(!scene.includes(prior.text) || prior.memoryQuote && !scene.includes(prior.memoryQuote),stage,'An intact anchor must remain unchanged')
        return {beat:anchor.beat,anchor}
      })
      distinct(anchors.map(row=>row.beat),stage,'edited anchor')
      const nextEvents:unknown[]=[...events]
      for (const {beat,anchor} of anchors) nextEvents[beat]=anchor
      return parseOriginalSceneDraft({scene,events:nextEvents},input,plan,decisions,stage)
    },diagnostics)
}

export async function createOriginalScene(input: SceneRequest & {phase:RuntimePhase; diagnostics?:SceneDiagnosticSink}, context = sceneIntelligence(input)) {
  const plan = await planOriginalScene(input.question,context,input.phase,input.diagnostics)
  const simulate = (prior?:Decision[]) => Promise.all(plan.cast.map((actor,index) =>
    simulateCharacterDecision(actor,index,context,input.phase,input.diagnostics,plan,prior?.[index])))
  let decisions = freezeSceneData(await simulate())
  let draft = await composeOriginalScene(input,context,plan,decisions,input.phase,input.diagnostics)
  const failures: string[] = []
  let firstVerdict:SceneVerdict | undefined
  const firstScene = draft.scene
  for (const revision of [false,true,'focused'] as const) {
    const verdict = await evaluateOriginalScene(input.question,context,plan,decisions,draft,input.phase,revision)
    const {fact,narrative} = verdict
    if (fact.pass && narrative.pass) return {...draft,factReviewed:true as const,narrativeReviewed:true as const}
    const tracks = [ ['fact',fact], ['narrative',narrative] ] as const
    const issues = tracks.flatMap(([track,result]) =>
      result.issues.map(issue => track + '[' + issue.paragraph + '].' + issue.criterion + ' ' + issue.reason))
    const stage = revision === 'focused' ? 'review-focused' : revision ? 'review-revision' : 'review'
    await input.diagnostics?.({stage,issues})
    failures.push(...issues.map(issue => stage + ' ' + issue))
    if (!revision) {
      firstVerdict=verdict
      if ([...fact.issues,...narrative.issues].some(issue=>['characterDecision','eventsAndChanges','characterKnowledge','branchContinuity'].includes(issue.criterion)))
        decisions = freezeSceneData(await simulate(decisions))
      draft = await composeOriginalScene(input,context,plan,decisions,input.phase,input.diagnostics,{previous:draft.scene,issues})
    } else if (revision === true && firstVerdict && firstScene!==draft.scene && convergedForLocalEdit(firstVerdict,verdict)) {
      draft = await editReviewedParagraphs(input,context,plan,decisions,draft,narrative.issues,input.phase,input.diagnostics)
    } else break
  }
  throw new OriginalSceneError('review',failures)
}
