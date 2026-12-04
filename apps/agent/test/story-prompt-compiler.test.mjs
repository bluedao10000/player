import assert from 'node:assert/strict'
import test from 'node:test'
import { assembleStoryContext } from '../src/story-context-assembler.ts'
import { compileStoryPrompt } from '../src/story-prompt-compiler.ts'
import { withStoryRuntimeWire } from '../src/story-runtime-wire.ts'

const work = 'bebop'
const snapshot = { work_version: 'bebop/17', evidence: [
  { evidence_id: 'bebop/17/a', work_version: 'bebop/17', reader_visibility: 'visible', evidence_type: 'grounded' },
] }

test('compiles each task with its own input slots, instructions and output shape', () => {
  const payload = Object.freeze({
    question: 'Why?', snapshot, plan: {}, criteria: ['accuracy'], items: [], receipts: [],
    prior: [], toolToken: 'private', history: ['another conversation'], strategy: 'contrast',
  })
  const plan = compileStoryPrompt('runtime-plan', 'Choose {beats:[]}', payload, work)
  const review = compileStoryPrompt('runtime-review-0-facts', 'Review {checks:{}}', payload, work)
  assert.deepEqual(plan.request.input, { question: 'Why?', snapshot, strategy: 'contrast' })
  assert.deepEqual(review.request.input, { question: 'Why?', snapshot, criteria: ['accuracy'], items: [] })
  assert.equal(plan.review, false)
  assert.equal(review.review, true)
  assert.ok(plan.request.exactJSONExample.beats)
  assert.deepEqual(review.request.exactJSONExample.checks, { accuracy: false })
  assert.ok(!plan.instructions.includes('beats:'))
  assert.ok(!JSON.stringify(plan).includes('private'))
})

test('rejects mismatched works, hidden evidence and mixed edition receipts before model dispatch', async () => {
  const phase = withStoryRuntimeWire(async () => { assert.fail('model called') }, undefined, work)
  for (const wrong of [
    { ...snapshot, work_version: 'naruto/17' },
    { ...snapshot, evidence: [{ ...snapshot.evidence[0], reader_visibility: 'hidden' }] },
    { ...snapshot, evidence: [{ ...snapshot.evidence[0], work_version: 'bebop/16' }] },
  ]) await assert.rejects(phase('runtime-compose', 'write', 'renderer', { snapshot: wrong }), /scope/)
  const receipt = { id: 'bebop/17/a', sourceIds: ['bebop/17/b'] }
  assert.deepEqual(assembleStoryContext('understanding', {
    workVersion: 'bebop/17', receipts: [receipt], hidden: 'x',
  }, work), { workVersion: 'bebop/17', receipts: [receipt] })
  for (const wrong of [{ ...receipt, id: 'bebop/16/a' }, { ...receipt, sourceIds: ['naruto/17/b'] }]) {
    assert.throws(() => assembleStoryContext('understanding', { workVersion: 'bebop/17', receipts: [wrong] }, work), /version/)
  }
  await assert.rejects(phase('runtime-plan', '', 'verifier', { snapshot }), /role/)
})

test('legacy D/F keep their full historical payloads, while foundation rejects unregistered stages', async () => {
  const old = { question: 'How?', previousReleaseFields: { pending: true } }
  const capture = async (_stage, _instructions, _role, input) => input
  const legacy = withStoryRuntimeWire(capture)
  const result = await legacy('runtime-plan', 'Plan', 'renderer', old)
  assert.equal(result.input, old)
  assert.equal(await legacy('runtime-review-0-strength', 'Check', 'verifier', old), old)
  const scoped = withStoryRuntimeWire(capture, undefined, work)
  assert.deepEqual(await scoped('runtime-review-0-strength', 'Check', 'verifier', old), { question: 'How?' })
  await assert.rejects(scoped('runtime-new', 'Read', 'renderer', old), /Unregistered/)
})

test('each foundation edit receives exactly the fields supplied by its pipeline stage', () => {
  const tasks = {
    'runtime-plan-correct': 'question snapshot reasoning strategy roles requirements',
    'runtime-compose': 'question intent snapshot reasoning plan requirements',
    'runtime-recompose-repair': 'question intent requirements snapshot reasoning plan prior issues',
    'runtime-review-1-compress': 'question intent snapshot draft maximumCodePoints requirements',
    'runtime-repair-1-ending': 'question intent requirements snapshot reasoning plan prior feedback',
    'runtime-repair-1-2': 'question intent requirements snapshot paragraph feedback preceding target following',
    'runtime-limited': 'question intent requirements snapshot plan prior issues',
    'runtime-limited-repair': 'question intent snapshot previous issues',
    'runtime-limited-review-facts': 'question mode snapshot items criteria',
  }
  for (const [stage, fields] of Object.entries(tasks)) {
    const payload = Object.fromEntries(fields.split(' ').map(key => [key, key === 'snapshot' ? snapshot : key === 'criteria' ? ['identity'] : key]))
    const { request } = compileStoryPrompt(stage, '', { ...payload, hiddenConversation: 'secret' }, work)
    assert.deepEqual(request.input, payload, stage)
  }
  assert.throws(() => compileStoryPrompt('runtime-compose', '', {}, work), /scope/)
})
