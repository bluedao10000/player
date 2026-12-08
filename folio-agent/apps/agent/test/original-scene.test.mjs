import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createOriginalScene, OriginalSceneError, sceneIntelligence } from '../src/original-scene.ts'
import {cards, desire, draft, first, fixture, input, plan, privateCode, rule, second, signal} from './fixtures/original-scene.mjs'

test('private scene plans before simulation and composition, independently reviews the exact final turn and anchors all updates', async () => {
  const {phase,log} = fixture()
  const result = await createOriginalScene({...input,phase})
  assert.deepEqual(log.map(call => call.stage),['original-plan','original-decision-0','original-decision-1','original-compose','original-canon-review','original-narrative-review'])
  assert.equal(result.factReviewed,true)
  assert.equal(result.narrativeReviewed,true)
  assert.deepEqual(log.at(-1).payload.finalization, result.finalization)
  assert.deepEqual(log.at(-2).payload.finalization, result.finalization)
  assert.equal(log[3].payload.decisions[0].initialDecision.option,'Light the lamp')
  assert.deepEqual(result.finalization.evidenceReferences,[rule.id,signal.id])
  assert.deepEqual(result.finalization.memories.map(row=>[row.subject,row.text,row.quote,row.action]),[['Mara',first,first,'memorize'],['Ivo',second,second,'memorize']])
  assert.deepEqual(result.finalization.relationshipChanges,plan.relationshipChanges)
  assert.equal(input.state.characters.Mara.location,'pier')
  assert.ok(Object.isFrozen(result.finalization))
})

test('character assets reference source cards and decision models receive only their own memories, knowledge and direction of trust', async () => {
  const intel = sceneIntelligence(input)
  assert.deepEqual(intel.assets.Mara.traits.desire.evidenceIds,[desire.id])
  assert.deepEqual(intel.assets.Mara.traits.fear.evidenceIds,[])
  assert.equal(intel.rules[0].category,'rule')
  const {phase,log} = fixture()
  await createOriginalScene({...input,phase})
  const mara = log.find(call=>call.stage==='original-decision-0').payload
  assert.deepEqual(mara.memories,[])
  assert.ok(!JSON.stringify(mara).includes(privateCode.text))
  assert.ok(!JSON.stringify(mara).includes('An unlit tower.'))
  assert.equal(mara.relationships[0].branchState.trust,'low')
  assert.equal(log[2].payload.relationships[0].branchState.trust,'high')
  assert.equal(log[2].payload.memories[0].text,'An unlit tower.')
})

test('a bad prior value, cross-character knowledge, offstage change or duplicate decision option prevents writing', async () => {
  for (const mutate of [
    p=>{p.stateChanges[0].before='tower'},
    p=>{p.cast[0].knownEvidenceIds=[privateCode.id]},
    p=>{p.relationshipChanges[0].to='Stranger'},
    p=>{p.cast[1].options=[p.cast[1].options[0],p.cast[1].options[0]]},
  ]) {
    const {phase,log} = fixture({'original-plan':()=>{const p=structuredClone(plan); mutate(p); return p}})
    await assert.rejects(createOriginalScene({...input,phase}),error=>error instanceof OriginalSceneError && error.stage==='original-plan')
    assert.deepEqual(log.map(row => row.stage),['original-plan','original-plan-repair'])
  }
})

test('infeasible decisions, an event outside the prose and either critic failure produce no committable turn', async () => {
  const changes = [
    ['original-decision-0', p => ({ranked:p.actor.options.map(option=>({option,possible:false,motive:'cost',cost:'risk'}))})],
    ['original-compose',()=>({...draft,events:[{text:'Made up'},draft.events[1]]})],
    ...['original-canon-review','original-narrative-review'].map(stage=>[stage, p=>({checks:Object.fromEntries(p.criteria.map((c,i)=>[c,i!==0])),
      issues:[{paragraph:0,criterion:p.criteria[0],reason:'Scene violates a specific constraint.'}]})]),
  ]
  for (const [stage,reply] of changes) {
    const {phase} = fixture({[stage]:reply})
    await assert.rejects(createOriginalScene({...input,phase}),e=>e instanceof OriginalSceneError && e.issues.length &&
      (stage.includes('review') ? e.stage==='review' && e.message.includes('specific constraint') : e.stage===stage))
  }
})

test('a cross-version, ungrounded, or source-mismatched request stops before model use', async () => {
  for (const changed of [{version:2},{cards:[]},{cards:cards.map(c=>({...c,source:'Counterfeit'}))}]) {
    await assert.rejects(createOriginalScene({...input,...changed,phase:()=>assert.fail('model called')}),e=>e.stage==='context')
  }
})

test('repairs the branch plan and wire errors once, then independently rechecks the entire rewritten scene', async () => {
  const diagnostics = []
  const {phase,log} = fixture({
    'original-plan':()=>({...structuredClone(plan),stateChanges:[{subject:'ledger',key:'entry',before:'open',after:'closed'}]}),
    'original-plan-repair':p=>{assert.match(p.issues[0],/world/); return structuredClone(plan)},
    'original-decision-0':()=>({ranked:[]}),
    'original-decision-0-repair':p=>({ranked:p.actor.options.map(option=>({option,possible:true,motive:'Motivation',cost:'risk'})),steps:p.beats.map(b=>({beat:b.index,cue:'A light',option:p.actor.options[0],action:b.event,reason:'Help'})),emotion:'tense',dialogue:'',knowledgeUsed:[]}),
    'original-compose':()=>({scene:'unfinished',events:[]}),
    'original-compose-repair':()=>structuredClone(draft),
    'original-canon-review':p=>({checks:Object.fromEntries(p.criteria.map((key,i)=>[key,i>0])),issues:[{paragraph:0,criterion:p.criteria[0],reason:'Unsupported description'}]}),
    'original-compose-revision':p=>{assert.equal(p.previous,draft.scene); assert.match(p.issues[0],/Unsupported/); return {...draft,scene:'Dusk. '+draft.scene}},
    'original-canon-review-revision':p=>{assert.match(p.scene,/^Dusk/); return {checks:Object.fromEntries(p.criteria.map(key=>[key,true])),issues:[]}},
  })
  const result = await createOriginalScene({...input,phase,diagnostics:row=>diagnostics.push(row)})
  assert.match(result.scene,/^Dusk/)
  assert.deepEqual(diagnostics.map(row=>row.stage),['original-plan','original-decision-0','original-compose','review'])
  assert.deepEqual(log.filter(call=>call.role==='verifier').map(call=>call.stage),[
    'original-canon-review','original-narrative-review','original-canon-review-revision','original-narrative-review-revision'])
})

test('an initially impossible action stays blocked until a later actor-observed change, and camera-only events create no character memories', async () => {
  const response=p=>({
    ranked:p.actor.options.map((option,i)=>({option,possible:i===1,motive:'Guide the boats',cost:'risk'})),
    steps:[{beat:0,cue:'Silent bell',option:p.actor.options[1],action:'Light the lamp',reason:'Lamp still works'},
      {beat:0,cue:'A new rope falls',option:p.actor.options[0],action:p.actor.options[0],reason:'Can now reach the bell'}],
    emotion:'relieved',dialogue:'',knowledgeUsed:[],
  })
  const invalid=fixture({'original-decision-0':response})
  await assert.rejects(createOriginalScene({...input,phase:invalid.phase}),/infeasible option requires an observed change/)
  const renamed=fixture({'original-decision-0':p=>{const decision=response(p); decision.steps[1].option='new'; decision.steps[1].action='Try another way'; return decision}})
  await assert.rejects(createOriginalScene({...input,phase:renamed.phase}),/requires an observed change/)
  const improved=fixture({'original-decision-0':p=>{
    const next=response(p)
    next.steps[1].changedCondition='A new bell rope has dropped within reach.'
    return next
  },'original-compose':()=>({...draft,events:[{text:first,memoryQuote:'Mara lit the lamp'},{text:second}]})})
  const result=await createOriginalScene({...input,phase:improved.phase})
  assert.equal(result.finalization.memories.length,1)
  assert.equal(result.finalization.memories[0].quote,'Mara lit the lamp')
  assert.equal(result.finalization.events.length,2)
  const ledger=improved.log.find(row=>row.stage==='original-compose').payload.decisions[0]
  assert.equal(ledger.finalAction,'Ring the fog bell')
  assert.ok(ledger.steps[1].changedCondition)
})

test('knowledge used in a choice must cite the actor’s source and a specific step reason', async () => {
  const {phase} = fixture({'original-decision-0':p=>({
    ranked:p.actor.options.map(option=>({option,possible:true,motive:'Safety',cost:'Time'})),
    steps:[{beat:0,cue:'A change',option:p.actor.options[0],action:'Signal',reason:'Watch the weather.'}],
    emotion:'tense',dialogue:'',knowledgeUsed:[signal.id],
    knowledgeBasis:[{id:signal.id,quote:signal.text,beat:0,reasonFragment:'Used the code.'}],
  })})
  await assert.rejects(createOriginalScene({...input,phase}),/specific reason/)
})

test('recall preserves an older relevant private memory and its source without exposing another owner', async () => {
  const state=structuredClone(input.state)
  for(let i=0;i<11;i++) state.memories['m'+i]={id:'m'+i,scope:'character',subject:'Mara',
    text:i===0?'Guide the boats':'Warm bread',quote:i===0?'Guide the boats':'Warm bread',turn:'older-'+i,revision:i,evidenceReferences:[signal.id]}
  const {phase,log}=fixture()
  await createOriginalScene({...input,state,phase})
  const recall=log.find(row=>row.stage==='original-decision-0').payload.memories
  assert.equal(recall.length,8)
  assert.equal(recall[0].id,'m0')
  assert.deepEqual(recall[0].evidenceReferences,[signal.id])
  assert.equal(recall[0].turn,'older-0')
  assert.ok(recall.every(memory=>memory.subject==='Mara'))
})

test('measurable review progress permits one paragraph patch while retaining all other wording and independently checking the final draft', async () => {
  const initial=first+'\n\nDusk. Dusk.\n\n'+second
  const revision=first+'\n\nBy dusk, dusk had fallen.\n\n'+second
  const reject=(p,criterion,paragraph)=>({checks:Object.fromEntries(p.criteria.map(c=>[c,c!==criterion])),
    issues:[{criterion,paragraph,reason:'Check this location'}]})
  const approve=p=>({checks:Object.fromEntries(p.criteria.map(c=>[c,true])),issues:[]})
  const {phase,log}=fixture({
    'original-compose':()=>({...draft,scene:initial}), 'original-compose-revision':()=>({...draft,scene:revision}),
    'original-canon-review':p=>reject(p,'canon',0), 'original-canon-review-revision':approve,
    'original-narrative-review':p=>reject(p,'pacing',1), 'original-narrative-review-revision':p=>reject(p,'pacing',1),
    'original-edit-paragraphs':p=>{assert.deepEqual(p.targets,[1]); return {edits:[{paragraph:1,text:'The air chilled.'}],anchors:[]}},
    'original-narrative-review-focused':approve, 'original-canon-review-focused':approve,
  })
  const result=await createOriginalScene({...input,phase})
  assert.equal(result.scene,first+'\n\nThe air chilled.\n\n'+second)
  assert.equal(log.filter(call=>call.role==='verifier').length,6)
  assert.deepEqual(log.at(-1).payload.finalization,result.finalization)
})

test('a new draft with the same unresolved objections does not unlock a third review round', async () => {
  const {phase,log}=fixture({
    'original-compose-revision':()=>({...draft,scene:'Dusk. '+draft.scene}),
    'original-narrative-review':p=>({checks:Object.fromEntries(p.criteria.map(c=>[c,c!=='pacing'])),
      issues:[{criterion:'pacing',paragraph:0,reason:'The same material is repeated.'}]}),
  })
  await assert.rejects(createOriginalScene({...input,phase}),e=>e.stage==='review')
  assert.equal(log.filter(call=>call.role==='verifier').length,4)
  assert.ok(!log.some(call=>call.stage==='original-edit-paragraphs'))
})
