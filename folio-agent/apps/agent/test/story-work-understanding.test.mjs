import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createAnimeDomainService } from '../src/anime-domain-service.ts'
import { buildRuntimeUnderstanding, collectRuntimeEvidence } from '../src/story-runtime-evidence.ts'
import { card, cards, fixture, input, rule } from './fixtures/original-scene.mjs'

test('work understanding locates source and confidence, and separates private dynamics and disputed character knowledge', async () => {
  const more = [...cards,card('arc','character','character.arc','Mara has learned to ask for help.',{subject:'Mara',assertionType:'interpretation',confidence:.6}),
    card('setup','narrative','narrative.setup','The sound sets up the final return.',{assertionType:'interpretation',confidence:.7})]
  const understanding = structuredClone(await buildRuntimeUnderstanding(collectRuntimeEvidence(more,{work:'harbor',primaryCardIds:[rule.id]}),'Explain the scene.',undefined,2))
  const knows = understanding.knowledge.find(row=>row.viewpoint.character_id==='Mara')
  understanding.knowledge.push({...structuredClone(knows),knowledge_id:'knowledge:second-assessment',status:'unaware'})
  const state={...input.state,unresolvedQuestions:['Who keeps the tower?']}
  const service=createAnimeDomainService({...input,state,cards:more,understanding,phase:fixture().phase})
  const projection=service.understanding
  assert.deepEqual([...new Set(projection.findings.map(row=>row.topic))].sort(),[
    'psychology','perspective','relationship','character_arc','story_arc','world_constraint','unresolved','contradiction'].sort())
  const arc=projection.findings.find(row=>row.topic==='character_arc')
  assert.equal(arc.confidence,.6)
  assert.equal(arc.kind,'ai_interpretation')
  assert.deepEqual(arc.citations[0].anchors,['harbor/1/chapter/a'])
  const issue=projection.findings.find(row=>row.topic==='contradiction')
  assert.equal(issue.value.issue,'incompatible_knowledge')
  assert.equal(issue.kind,'ai_interpretation')
  assert.ok(projection.findings.filter(row=>row.topic==='unresolved' || row.topic==='relationship').every(row=>row.kind==='user_generated'))
  assert.ok(Object.isFrozen(projection.findings[0]))
})

test('revising a branch projection retains unchanged claims and records added, changed and removed evidence without changing canon', () => {
  const phase=fixture().phase
  const before=createAnimeDomainService({...input,phase}).understanding
  const unchanged=createAnimeDomainService({...input,phase},before).understanding
  assert.equal(unchanged,before)
  const state=structuredClone(input.state)
  state.relationships.Mara.Ivo.trust='growing'
  state.unresolvedQuestions=['When does the ferry return?']
  const after=createAnimeDomainService({...input,revision:1,state,phase},before).understanding
  assert.equal(after.parentSnapshotId,before.snapshotId)
  assert.equal(after.revision,before.revision+1)
  assert.ok(after.changes.some(change=>change.id.startsWith('relationship/') && change.before && change.after))
  assert.ok(after.changes.some(change=>change.id.startsWith('unresolved/') && !change.before && change.after))
  assert.ok(!after.changes.some(change=>change.id.startsWith('world_constraint/')))
  assert.equal(before.findings.find(row=>row.value?.field==='trust' && row.value?.from==='Mara').value.value,'low')
  const resolved=createAnimeDomainService({...input,revision:2,state:{...state,unresolvedQuestions:[]},phase},after).understanding
  assert.ok(resolved.changes.some(change=>change.id.startsWith('unresolved/') && change.before && !change.after))
  assert.throws(()=>createAnimeDomainService({...input,branchId:'sibling',phase},before),/same work version and branch/)
  assert.throws(()=>createAnimeDomainService({...input,phase},after),/later branch head/)
})
