import { createOriginalScene, evaluateOriginalScene, parseOriginalSceneDraft, parseOriginalScenePlan, planOriginalScene,
  simulateCharacterDecision, type SceneDiagnosticSink, type SceneRequest } from './original-scene.ts'
import { demand, freezeSceneData, name, sceneIntelligence, string } from './original-scene-domain.ts'
import { reasonStoryUnderstanding } from './story-runtime-reasoning.ts'
import { storyRuntimeReaderSnapshot } from './story-runtime-narrative.ts'
import type { RuntimePhase } from './story-runtime-review.ts'
import { projectWorkUnderstanding, understandingDigest, type WorkUnderstandingProjection } from './story-work-understanding.ts'

export const animeExperts = Object.freeze({
  Astra:'Coordinate review and return the proposed private turn',
  'Sol-1':'Resolve entities, source receipts, world rules and exceptions',
  'Sol-2':'Analyze character psychology and simulate feasible decisions',
  'Sol-3':'Track directional relationship changes and perspectives',
  'Sol-4':'Trace events, causality, story order and reader knowledge',
  'Sol-5':'Plan and compose the private scene',
  'Sol-6':'Review canonical continuity and narrative quality independently',
})
type Expert = keyof typeof animeExperts
export type ExpertTrace = {expert:Expert; operation:string; snapshotId:string; outcome:'completed'|'failed'}
type Config = SceneRequest & {phase:RuntimePhase; diagnostics?:SceneDiagnosticSink}

/** One service instance is bound to one authorized reader scope. Expert methods only return proposals.
 * The Go reducer owns the private state transaction and the publication service owns canonical changes. */
export function createAnimeDomainService(config: Config, previous?:WorkUnderstandingProjection) {
  const input = {...config}
  const context = sceneIntelligence(input,false)
  const projection = projectWorkUnderstanding(input,context,previous)
  const {snapshotId} = projection
  const trace: ExpertTrace[] = []
  const mark = (expert:Expert, operation:string, outcome:ExpertTrace['outcome'] = 'completed') => {
    trace.push({expert,operation,snapshotId,outcome})
  }
  mark('Sol-1','scope_worldbook')
  mark('Sol-2','assemble_character_assets')
  mark('Sol-3','project_relationships')
  mark('Sol-4','reason_frozen_story')
  const sources = context.sources
  const visible = storyRuntimeReaderSnapshot(context.understanding)
  const findings = projection.findings
  const cited = (ids:readonly string[]) => [...new Set(ids)]
  const roots = (rows:readonly {citations:readonly {id:string}[]}[]) => cited(rows.flatMap(row=>row.citations.map(ref=>ref.id)))
  const receipt = <T>(expert:Expert,operation:string,output:T,evidenceReferences:readonly string[]) => {
    mark(expert,operation)
    return {expert,operation,snapshotId,workVersion:context.workVersion,evidenceReferences:cited(evidenceReferences),output}
  }
  const phaseFor = (namespace=''):RuntimePhase => async (stage,instructions,role,payload) => {
    const expert = role === 'verifier' ? 'Sol-6' : stage.startsWith('original-decision-') ? 'Sol-2' : 'Sol-5'
    const operation = namespace ? namespace+'-'+stage : stage
    try {
      const value = await input.phase(operation,instructions,role,payload)
      mark(expert,operation)
      return value
    } catch (error) {
      mark(expert,operation,'failed')
      throw error
    }
  }
  const actorFindings = (actor:string) => findings.filter(row=>row.characters.includes(actor))
  const analyzeCharacter = (actor:string) => {
    const nameKey = name(actor,'analyze_character','actor')
    const rows = actorFindings(nameKey).filter(row=>['psychology','perspective','character_arc'].includes(row.topic))
    return {actor:nameKey,asset:context.assets[nameKey] ?? null,rows,reasoning:reasonStoryUnderstanding(context.understanding,
      {category:'character',character_ids:[nameKey]})}
  }
  const scopedPhase = (tool:string, args:unknown) => phaseFor(tool+'-'+understandingDigest([snapshotId,args]).slice(0,16))

  const tools = {
    resolve_entity(query:string) {
      const q = string(query,'resolve_entity','query',500).trim().toLowerCase()
      const candidates = new Map<string,Set<string>>()
      for (const key of [input.work,...Object.keys(context.assets)]) candidates.set(key,new Set())
      for (const row of sources) for (const key of [row.subject,row.object]) if (key) {
        const evidence = candidates.get(key) ?? new Set()
        evidence.add(row.id)
        candidates.set(key,evidence)
      }
      const matches = [...candidates].filter(([key])=>key.toLowerCase().includes(q))
        .sort(([a],[b])=>Number(b.toLowerCase()===q)-Number(a.toLowerCase()===q) || a.localeCompare(b))
        .map(([key,refs])=>({name:key,kind:key===input.work ? 'work' : Object.hasOwn(context.assets,key) ? 'character' : 'entity',evidenceIds:[...refs]}))
      return receipt('Sol-1','resolve_entity',matches,matches.flatMap(row=>row.evidenceIds))
    },
    get_work_profile() {
      const facts = sources.filter(row=>row.domain==='work' || row.predicate==='edition')
      return receipt('Sol-1','get_work_profile',{work:input.work,edition:input.version,sources:facts},facts.map(row=>row.id))
    },
    get_character_profile(actor:string) {
      const rows=actorFindings(actor).filter(row=>['psychology','character_arc'].includes(row.topic))
      return receipt('Sol-2','get_character_profile',{asset:context.assets[name(actor,'get_character_profile','actor')] ?? null,traits:rows},roots(rows))
    },
    get_world_context() {
      const rules = findings.filter(row=>row.topic==='world_constraint')
      return receipt('Sol-1','get_world_context',{rules,branchRevision:input.revision},roots(rules))
    },
    get_story_timeline() {
      const events = visible.events.map(event=>({id:event.event_id,state:event.state,action:event.action,storyTime:event.narrative_time_interval,
        narrativeOrder:event.discourse_position,timeRelation:event.time_relation_tag,causes:event.causal_parent_ids,evidenceIds:event.evidence.map(row=>row.evidence_id)}))
      const known = events.filter(row=>row.storyTime.start!==null).sort((a,b)=>a.storyTime.start!-b.storyTime.start!)
      const reveals = visible.evidence.map(row=>({evidenceId:row.evidence_id,revealedAt:row.reveal_time}))
      return receipt('Sol-4','get_story_timeline',{chronological:known,undated:events.filter(row=>row.storyTime.start===null),
        narrativeOrder:events.filter(row=>row.narrativeOrder!==null).sort((a,b)=>a.narrativeOrder!-b.narrativeOrder!),
        unplaced:events.filter(row=>row.narrativeOrder===null),readerReveal:reveals},reveals.map(row=>row.evidenceId))
    },
    analyze_character(actor:string) {
      const result = analyzeCharacter(actor)
      return receipt('Sol-2','analyze_character',result,[...roots(result.rows),...result.reasoning.supporting_facts.flatMap(f=>f.evidence.map(b=>b.evidence_id))])
    },
    analyze_relationship(a:string,b:string) {
      name(a,'analyze_relationship','first actor'); name(b,'analyze_relationship','second actor')
      demand(a!==b,'analyze_relationship','A relationship needs two distinct participants')
      const rows=actorFindings(a).filter(row=>row.characters.includes(b) && row.topic==='relationship')
      const views=context.standpoints.filter(row=>row.from===a && row.to===b || row.from===b && row.to===a)
      const reasoning=reasonStoryUnderstanding(context.understanding,{category:'relationship',character_ids:[a,b]})
      return receipt('Sol-3','analyze_relationship',{views,evolution:rows,reasoning},[...roots(rows),...views.flatMap(v=>v.awareness.flatMap(k=>k.evidenceIds))])
    },
    analyze_story(eventIds?:string[]) {
      if (eventIds) demand(Array.isArray(eventIds) && eventIds.every(id=>visible.events.some(e=>e.event_id===id)),
        'analyze_story','Unknown event in reader scope')
      const reasoning = eventIds ? reasonStoryUnderstanding(context.understanding,{category:'causal',event_ids:eventIds}) : context.story
      const arcs=findings.filter(row=>['story_arc','character_arc','contradiction','unresolved'].includes(row.topic))
      return receipt('Sol-4','analyze_story',{reasoning,arcs},[...roots(arcs),...reasoning.supporting_facts.flatMap(f=>f.evidence.map(b=>b.evidence_id))])
    },
    explain_character_motivation(actor:string) {
      const analysis=analyzeCharacter(actor)
      const factors=analysis.rows.filter(row=>row.topic==='psychology' && typeof row.value==='object' && row.value!==null
        && 'trait' in row.value && ['desire','need','fear','belief','contradiction','motivation','decisionPattern'].includes(String(row.value.trait)))
      const claim=analysis.reasoning.main_conclusion
      const interpretation=claim?.kind==='interpretation' ? claim.interpretation : null
      return receipt('Sol-2','explain_character_motivation',{factors,interpretation,
        confidence:interpretation ? analysis.reasoning.confidence : 'insufficient'},[...roots(factors),...interpretation?.evidence.map(b=>b.evidence_id) ?? []])
    },
    async simulate_character_decision(planInput:unknown,actor:string) {
      const plan=parseOriginalScenePlan(planInput,context)
      const index=plan.cast.findIndex(row=>row.name===actor)
      demand(index>=0,'simulate_character_decision','Character is outside planned cast')
      const decision=await simulateCharacterDecision(plan.cast[index],index,context,scopedPhase('decision',[plan,actor]),input.diagnostics,plan)
      return receipt('Sol-2','simulate_character_decision',decision,[...plan.evidenceReferences,...decision.knowledgeUsed])
    },
    async what_if(premise:string) {
      const question=string(premise,'what_if','premise',1500)
      const phase=scopedPhase('what-if',question)
      const plan=await planOriginalScene(question,context,phase,input.diagnostics)
      const decisions=await Promise.all(plan.cast.map((actor,i)=>simulateCharacterDecision(actor,i,context,phase,input.diagnostics,plan)))
      return receipt('Sol-4','what_if',{kind:'hypothesis' as const,question,plan,decisions},[...plan.evidenceReferences,...decisions.flatMap(d=>d.knowledgeUsed)])
    },
    async plan_story(question=input.question) {
      const text=string(question,'plan_story','question',1500)
      const plan=await planOriginalScene(text,context,scopedPhase('plan',text),input.diagnostics)
      return receipt('Sol-5','plan_story',plan,plan.evidenceReferences)
    },
    async create_scene() {
      try {
        const result=await createOriginalScene({...input,phase:phaseFor()},context)
        return receipt('Astra','create_scene',result,result.finalization.evidenceReferences)
      } catch (error) {
        mark('Astra','create_scene','failed')
        throw error
      }
    },
    async evaluate_scene(planInput:unknown,draftInput:unknown) {
      const plan=parseOriginalScenePlan(planInput,context)
      const phase=scopedPhase('evaluate',[plan,draftInput])
      const decisions=await Promise.all(plan.cast.map((actor,i)=>simulateCharacterDecision(actor,i,context,phase,input.diagnostics,plan)))
      const draft=parseOriginalSceneDraft(draftInput,input,plan,decisions,'evaluate_scene')
      const tracks=await evaluateOriginalScene(input.question,context,plan,decisions,draft,phase)
      return receipt('Sol-6','evaluate_scene',tracks,draft.finalization.evidenceReferences)
    },
  }
  return {tools:Object.freeze(tools),understanding:projection,trace:()=>freezeSceneData(trace.map(row=>({...row})))}
}

export type AnimeDomainService = ReturnType<typeof createAnimeDomainService>
