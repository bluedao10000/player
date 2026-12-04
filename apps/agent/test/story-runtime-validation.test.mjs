import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runRuntimePipeline } from '../src/story-runtime-pipeline.ts'
import { validatePipelineOutput } from '../src/story-runtime-validation.ts'
import { MemoryStoryTaskCheckpointStore } from '../src/story-task-runtime.ts'

const id = 'fixture/1/assertion/1'
const card = {
  id, kind: 'assertion', title: 'Gate', text: 'The gate is closed.', source: 'Chapter', href: '/gate',
  assertionType: 'fact', domain: 'world', predicate: 'gate_status', evidenceIds: ['fixture/1/chapter/gate'],
}
const part = { type: 'fact', text: card.text, cardIds: [id] }
const intent = { mode: 'world_guide', primary: 'get_world_knowledge', supporting: [] }

async function run({ limited = false, reject = false } = {}) {
  const checkpointStore = new MemoryStoryTaskCheckpointStore()
  const calls = []
  const args = {
    taskId: 'foundation/test', foundation: true, identity: 'fixture-request', scope: { work: 'fixture' },
    question: 'Is the gate open?', intent, cards: [card], primaryCardIds: [id], checkpointStore,
    async phase(stage, instructions, role, payload) {
      calls.push(stage)
      if (stage.startsWith('runtime-plan')) return { beats: [] }
      if (stage === 'runtime-compose') return { segments: limited ? [] : [part] }
      if (stage === 'runtime-limited') return { segments: [part] }
      const checks = Object.fromEntries(payload.criteria.map(criterion => [criterion, true]))
      const issues = []
      if (stage.endsWith('-facts')) assert.doesNotMatch(instructions, /coverage 仅核对/)
      if (stage.endsWith('-story-reader') && reject) {
        checks.expression = false
        issues.push({ paragraph: 0, criterion: 'expression', reason: 'The paragraph repeats the source.' })
      }
      return { checks, issues }
    },
  }
  const result = await runRuntimePipeline(args)
  const journal = (await checkpointStore.load(args.taskId)).journal
  const states = Object.fromEntries(journal.map(({stage, value}) => [stage, value]))
  return { args, calls, result, states }
}

test('foundation binds full and limited delivery to the passing draft and resumes without a model call', async () => {
  for (const limited of [false, true]) {
    const { args, result, states, calls } = await run({ limited })
    assert.deepEqual(result.parts, [part])
    assert.equal(result.limited, limited)
    const round = states.review.rounds.at(-1)
    assert.equal(round.candidate.limited, limited)
    assert.deepEqual(round.candidate.parts, result.parts)
    assert.equal(round.fact.pass, true)
    assert.deepEqual(round.story.votes, [true, true])
    assert.equal(calls.filter(stage => stage.endsWith('story-reader')).length, 1)
    assert.deepEqual(await runRuntimePipeline({ ...args, phase: () => assert.fail('unexpected replay call') }), result)
  }
})

test('foundation records the actual rejected limited draft and both independent verdicts', async () => {
  const { result, states } = await run({ limited: true, reject: true })
  assert.deepEqual(result, { failure: 'writing_failed' })
  const { rounds, parts, failureReasons } = states.review
  const failed = rounds.at(-1)
  assert.deepEqual(parts, [])
  assert.deepEqual(failed.candidate.parts, [part])
  assert.deepEqual(failed.story.votes, [true, false])
  assert.equal(failed.fact.pass, true)
  assert.equal(failed.pass, false)
  assert.deepEqual(failureReasons, ['The paragraph repeats the source.'])
})

test('foundation validates restored stage data against source receipts and the exact reviewed candidate', async () => {
  const { states } = await run()
  const validate = validatePipelineOutput(intent, 'fixture')
  const mutations = [
    ['retrieval', row => { row.cards[0].links = [{}] }],
    ['evidence', row => { row.context.candidates[0].evidence.source_text = 'Another source.' }],
    ['understanding', row => { row.evidence[0].provenance.source = 'Different publication' }],
    ['reasoning', row => { row.supporting_facts[0].proposition.predicate = 'invented' }],
    ['planning', row => { row.beats = [{ role: 'Opening', event_id: 'future', relation: 'NORMAL', completed: true }] }],
    ['composition', row => { row[0].cardIds = ['future'] }],
    ['review', row => { row.parts[0].text = 'Unreviewed text.' }],
    ['review', row => { row.rounds[0].story.votes[1] = false }],
    ['review', row => { row.rounds[0].candidate.snapshotHash = 'different' }],
    ['review', row => { row.rounds[0].candidate.parts[0].cardIds = ['missing'] }],
    ['review', row => { row.limited = true }],
  ]
  const blocked = { ...states, planning: { strategy: 'Planning failed', beats: [], blocked: true } }
  assert.throws(() => validate('composition', states.composition, blocked), /Invalid Story Runtime composition/)
  assert.throws(() => validate('review', states.review, blocked), /Invalid Story Runtime review/)
  for (const [stage, mutate] of mutations) {
    const value = structuredClone(states[stage])
    mutate(value)
    assert.throws(() => validate(stage, value, states), /Invalid Story Runtime/, stage)
  }
})

test('empty evidence and malformed drafts persist a diagnostic gap and resume without model calls', async () => {
  for (const cards of [[], [card]]) {
    const args = {
      taskId: 'foundation/empty', foundation: true, checkpointStore: new MemoryStoryTaskCheckpointStore(),
      question: 'Is the gate open?', intent, scope: { work: 'fixture' }, cards, primaryCardIds: cards.map(row => row.id),
      async phase(stage) { return stage.includes('plan') ? { beats: [] } : {} },
    }
    const result = await runRuntimePipeline(args)
    assert.deepEqual(result, cards.length ? { failure: 'writing_failed' } : undefined)
    const saved = (await args.checkpointStore.load(args.taskId)).journal.at(-1).value
    assert.deepEqual(saved.parts, [])
    assert.deepEqual(saved.rounds, [])
    assert.ok(saved.failureReasons.some(reason => reason.includes('segments')))
    assert.deepEqual(await runRuntimePipeline({ ...args, phase: () => assert.fail('unexpected replay call') }), result)
  }
})

test('failed foundation planning checkpoints the reason without calling a writer or a limited reviewer', async () => {
  const calls = []
  const args = {
    taskId: 'foundation/blocked', foundation: true, checkpointStore: new MemoryStoryTaskCheckpointStore(),
    question: 'Is the gate open?', intent, scope: { work: 'fixture' }, cards: [card], primaryCardIds: [id],
    async phase(stage) {
      calls.push(stage)
      return { beats: [{ event_id: 'missing', role: 'Opening', relation: 'NORMAL', completed: true }] }
    },
  }
  assert.deepEqual(await runRuntimePipeline(args), { failure: 'writing_failed' })
  assert.deepEqual(calls, ['runtime-plan', 'runtime-plan-correct'])
  const journal = (await args.checkpointStore.load(args.taskId)).journal
  assert.equal(journal.find(entry => entry.stage === 'planning').value.blocked, true)
  assert.deepEqual(journal.find(entry => entry.stage === 'composition').value, [])
  const final = journal.at(-1).value
  assert.deepEqual(final.parts, [])
  assert.deepEqual(final.rounds, [])
  assert.match(final.failureReasons[0], /计划.*结构或事件时序/)
  assert.deepEqual(await runRuntimePipeline({ ...args, phase: () => assert.fail('unexpected replay call') }), { failure: 'writing_failed' })
})
