import assert from 'node:assert/strict'
import test from 'node:test'
import {
  MemoryStoryTaskCheckpointStore,
  STORY_TASK_TRANSITIONS,
  StoryTaskReplayError,
  StoryTaskStageError,
  runStoryTask,
} from '../src/story-task-runtime.ts'

function fixture(overrides = {}) {
  const understanding = {
    schema_version: 1, work_version: 'fixture/original', evidence: [], events: [], observations: [],
    knowledge: [], interpretations: [], narrative_meanings: [], relationships: [],
  }
  const calls = []
  const stages = Object.fromEntries(Object.keys(STORY_TASK_TRANSITIONS).map(stage => [stage, (state, context) => {
    calls.push([stage, context.attempt])
    if (overrides[stage]) return overrides[stage](state, context)
    return stage === 'understanding' ? understanding : {stage}
  }]))
  const options = {taskId: 'test', checkpointStore: new MemoryStoryTaskCheckpointStore(), stages}
  return {calls, options, understanding}
}

function fail(kind, code, retryable = true) {
  throw new StoryTaskStageError({kind, code, message: code, retryable})
}

function unexpectedStage() { assert.fail('Replay called a stage') }

const replayStages = Object.fromEntries(Object.keys(STORY_TASK_TRANSITIONS).map(stage => [stage, unexpectedStage]))

test('commits every stage once and passes one frozen understanding snapshot to all later stages', async () => {
  let snapshot
  const {calls, options, understanding} = fixture({
    reasoning(state) {
      snapshot = state.understanding
      assert.throws(() => snapshot.events.push({}), TypeError)
      assert.throws(() => { state.evidence = {} }, TypeError)
      return {stage: 'reasoning'}
    },
    planning(state) {
      assert.equal(state.understanding, snapshot)
      return {stage: 'planning'}
    },
    review(state) {
      assert.equal(state.understanding, snapshot)
      assert.equal(state.composition.stage, 'composition')
      return {passed: true}
    },
  })
  const result = await runStoryTask(options)
  assert.deepEqual(calls, Object.keys(STORY_TASK_TRANSITIONS).map(stage => [stage, 1]))
  assert.equal(result.understanding, snapshot)
  assert.notEqual(snapshot, understanding)
  assert.equal(result.review.passed, true)
  const replay = await runStoryTask({...options, stages: replayStages, mode: 'replay'})
  assert.deepEqual(replay, result)
  assert.ok(Object.isFrozen(replay.understanding.events))
})

test('resumes from an interruption after a checkpoint and only runs missing stages', async () => {
  const controller = new AbortController()
  const {calls, options} = fixture({
    reasoning() {
      controller.abort(new Error('interrupted'))
      return {recorded: true}
    },
  })
  await assert.rejects(runStoryTask({...options, signal: controller.signal}), /interrupted/)
  const before = ['retrieval', 'evidence', 'understanding', 'reasoning']
  assert.deepEqual(calls, before.map(stage => [stage, 1]))
  await assert.rejects(runStoryTask({...options, stages: replayStages, mode: 'replay'}), error =>
    error instanceof StoryTaskReplayError && error.stage === 'planning')
  const result = await runStoryTask(options)
  assert.deepEqual(calls, Object.keys(STORY_TASK_TRANSITIONS).map(stage => [stage, 1]))
  assert.deepEqual(result.reasoning, {recorded: true})
})

test('retries an explicitly recoverable workflow failure locally and replays terminal failures', async () => {
  const {calls, options} = fixture({
    evidence(_state, context) {
      if (context.attempt === 1) fail('workflow', 'source_timeout')
      assert.equal(context.previousFailure.code, 'source_timeout')
      return {recovered: true}
    },
    review() { fail('workflow', 'review_failed') },
  })
  const reject = error => error instanceof StoryTaskStageError && error.stage === 'review'
    && error.attempt === 2 && error.failure.code === 'review_failed'
  const resolveAgentFailure = () => assert.fail('workflow failure called agent recovery')
  await assert.rejects(runStoryTask({...options, resolveAgentFailure}), reject)
  assert.deepEqual(calls.filter(([stage]) => stage === 'evidence' || stage === 'review'), [
    ['evidence', 1], ['evidence', 2], ['review', 1], ['review', 2],
  ])
  await assert.rejects(runStoryTask({...options, resolveAgentFailure, stages: replayStages, mode: 'replay'}), reject)
})

test('records agent guidance before retry and uses it after resuming', async () => {
  const controller = new AbortController()
  const {calls, options} = fixture({
    reasoning(_state, context) {
      if (context.attempt === 1) fail('agent', 'ambiguous_cause')
      assert.equal(context.recovery, 'Distinguish the two causes')
      return {stage: 'reasoning'}
    },
  })
  await assert.rejects(runStoryTask({
    ...options,
    signal: controller.signal,
    resolveAgentFailure(state, context) {
      assert.ok(Object.isFrozen(state.understanding))
      assert.equal(context.previousFailure.code, 'ambiguous_cause')
      controller.abort(new Error('interrupted'))
      return 'Distinguish the two causes'
    },
  }), /interrupted/)
  assert.deepEqual(calls.filter(([stage]) => stage === 'reasoning'), [['reasoning', 1]])
  await runStoryTask({...options, resolveAgentFailure: unexpectedStage})
  assert.deepEqual(calls.filter(([stage]) => stage === 'reasoning'), [['reasoning', 1], ['reasoning', 2]])
})

test('rejects an invalid understanding snapshot before any consumer runs', async () => {
  const {calls, options} = fixture({understanding: () => ({schema_version: 0})})
  await assert.rejects(runStoryTask(options), error => error instanceof StoryTaskStageError
    && error.stage === 'understanding' && error.failure.kind === 'workflow' && !error.failure.retryable)
  assert.deepEqual(calls.map(([stage]) => stage), ['retrieval', 'evidence', 'understanding'])
})

test('a failed agent recovery remains terminal on resume and cold replay', async () => {
  const {options, calls} = fixture({planning: () => fail('agent', 'ambiguous_plan')})
  let recoveries = 0
  const args = {...options, resolveAgentFailure() {
    recoveries++
    throw Error('resolver unavailable')
  }}
  const rejects = error => error instanceof StoryTaskStageError && error.stage === 'planning'
    && error.failure.code === 'recovery_failed' && error.message === 'resolver unavailable'
  await assert.rejects(runStoryTask(args), rejects)
  await assert.rejects(runStoryTask(args), rejects)
  await assert.rejects(runStoryTask({...args, mode: 'replay', stages: replayStages}), rejects)
  assert.equal(recoveries, 1)
  assert.equal(calls.filter(([stage]) => stage === 'planning').length, 1)
})
