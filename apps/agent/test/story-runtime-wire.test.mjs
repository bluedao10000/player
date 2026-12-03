import assert from 'node:assert/strict'
import test from 'node:test'
import { withStoryRuntimeWire } from '../src/story-runtime-wire.ts'

test('appends strict examples for all new stages without legacy prompt shorthand', async () => {
  const calls = []
  const phase = withStoryRuntimeWire(async (stage, instructions, role, payload) => {
    calls.push({ stage, instructions, role, payload })
    return { value: 'unchanged object' }
  })
  for (const stage of ['runtime-understanding', 'runtime-plan', 'runtime-plan-correct', 'runtime-compose',
    'runtime-recompose', 'runtime-recompose-repair', 'runtime-repair-0-1', 'runtime-repair-0-ending',
    'runtime-limited', 'runtime-limited-repair', 'runtime-review-0-facts',
    'final-story-editor', 'final-story-reader']) {
    const result = await phase(stage, 'Keep rules. Return {checks:{thing:boolean},issues:[{paragraph:number}]}.', 'renderer',
      { criteria: ['accuracy'] })
    assert.deepEqual(result, { value: 'unchanged object' })
  }
  assert.equal(calls.length, 13)
  for (const { instructions, payload } of calls) {
    assert.doesNotMatch(instructions, /thing:boolean|\{|\}/)
    assert.match(instructions, /Keep rules/u)
    assert.deepEqual(Object.keys(payload).slice(-1), ['exactJSONExample'])
    assert.deepEqual(JSON.parse(JSON.stringify(payload.exactJSONExample)), payload.exactJSONExample)
  }
  assert.equal(calls[0].payload.exactJSONExample.events[0].state, 'Completed')
  assert.equal(calls[3].payload.exactJSONExample.segments[0].type, 'fact')
  assert.equal(calls[7].payload.exactJSONExample.segments[0].type, 'hook')
  assert.deepEqual(calls[10].payload.exactJSONExample.checks, { accuracy: false })
})

test('reformats at most once with a stable independent stage and the original text', async () => {
  const calls = []
  const phase = withStoryRuntimeWire(async () => { throw Error('This stage has raw text access') },
    async (stage, instructions, role, payload) => {
      calls.push({ stage, payload })
      return stage.endsWith('-wire-repair')
        ? { parsed: { segments: [] } } : { parsed: undefined, raw: '{segments:[]}' }
    })
  assert.deepEqual(await phase('runtime-compose', '', 'renderer', { question: 'original' }), { segments: [] })
  assert.deepEqual(calls.map(call => call.stage), ['runtime-compose', 'runtime-compose-wire-repair'])
  assert.equal(calls[1].payload.previousResponse, '{segments:[]}')
  assert.equal(calls[1].payload.input, undefined)
})

test('rejects a reviewer repair that changes any decision, while preserving equivalent repairs', async () => {
  const original = { checks: { accuracy: false }, issues: [{ paragraph: 0, criterion: 'accuracy', reason: 'Wrong event' }] }
  const raw = '{checks:{accuracy:false},issues:[{paragraph:0,criterion:"accuracy",reason:"Wrong event"}]}'
  for (const result of [original, { checks: { accuracy: true }, issues: [] }]) {
    const calls = []
    const phase = withStoryRuntimeWire(async () => { throw Error('This stage has raw text access') },
      async (stage, instructions, role, payload) => {
        calls.push(payload)
        return stage.endsWith('-wire-repair') ? { parsed: result } : { parsed: undefined, raw }
      })
    assert.equal(await phase('runtime-review-0-facts', '只看事实', 'verifier', { criteria: ['accuracy'] }),
      result === original ? original : undefined)
    assert.equal(calls.length, 2)
    assert.equal(calls[1].input, undefined)
  }
})

test('passes old phases through and does not rerun a review lacking verifiable original judgments', async () => {
  const calls = []
  const phase = withStoryRuntimeWire(async (...args) => { calls.push(args); return undefined })
  const old = { legacyKey: 'test' }
  await phase('compose', 'legacy instructions remain', 'renderer', old)
  await phase('runtime-review-0-facts', 'review original', 'verifier', { criteria: ['accuracy'] })
  assert.equal(calls.length, 2)
  assert.equal(calls[0][1], 'legacy instructions remain')
  assert.equal(calls[0][3], old)
})
