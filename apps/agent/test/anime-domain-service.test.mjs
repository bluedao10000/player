import assert from 'node:assert/strict'
import { test } from 'node:test'
import { animeExperts, createAnimeDomainService } from '../src/anime-domain-service.ts'
import { draft, fixture, input, plan, rule } from './fixtures/original-scene.mjs'

test('all 14 domain tools read one frozen understanding and return traceable domain results', async () => {
  const service = createAnimeDomainService({...input,phase:fixture().phase})
  const {tools}=service
  const outputs = [
    tools.resolve_entity('mar'), tools.get_work_profile(), tools.get_character_profile('Mara'), tools.get_world_context(),
    tools.get_story_timeline(), tools.analyze_character('Mara'), tools.analyze_relationship('Mara','Ivo'), tools.analyze_story(),
    tools.explain_character_motivation('Mara'), await tools.simulate_character_decision(plan,'Mara'),
    await tools.what_if('What if the harbor lights fail?'), await tools.plan_story(), await tools.create_scene(), await tools.evaluate_scene(plan,draft),
  ]
  assert.deepEqual(outputs.map(row=>row.operation).sort(),Object.keys(tools).sort())
  assert.equal(new Set(outputs.map(row=>row.snapshotId)).size,1)
  assert.ok(outputs.every(row=>row.snapshotId===service.understanding.snapshotId && row.workVersion==='harbor/1' && Array.isArray(row.evidenceReferences)))
  assert.equal(outputs[0].output[0].name,'Mara')
  assert.equal(outputs[1].output.edition,1)
  assert.deepEqual(outputs[3].evidenceReferences,[rule.id])
  assert.deepEqual(outputs[6].output.views.map(row=>row.branchState.trust),['low','high'])
  assert.ok(outputs[8].output.factors.some(f=>f.value.trait==='desire'))
  assert.equal(outputs[9].output.initialDecision.option,'Light the lamp')
  assert.equal(outputs[10].output.kind,'hypothesis')
  assert.ok(!Object.hasOwn(outputs[10].output,'finalization'))
  assert.equal(outputs[12].output.finalization.events.length,2)
  assert.equal(outputs[13].output.fact.pass,true)
  assert.equal(outputs[13].output.narrative.pass,true)
  assert.deepEqual([...new Set(service.trace().map(row=>row.expert))].sort(),Object.keys(animeExperts).sort())
  assert.ok(service.trace().every(row=>row.snapshotId===outputs[0].snapshotId))
  assert.equal(input.state.characters.Mara.location,'pier')
})
