import assert from 'node:assert/strict'
import test from 'node:test'
import {storyTaskCheckpointStore} from '../src/story-runtime-pi.ts'
import {STORY_TASK_TRANSITIONS, runStoryTask} from '../src/story-task-runtime.ts'

function fixture() {
  // Reconstruct the adapter on every run, retaining only the serialized Pi document.
  const doc = {}
  const harness = {
    snapshot: async () => doc,
    commit: async action => action({doc: async () => doc}),
  }
  const calls = []
  const stages = Object.fromEntries(Object.keys(STORY_TASK_TRANSITIONS).map(stage => [stage, () => {
    calls.push(stage)
    if (stage === 'understanding') return {
      schema_version: 1, work_version: 'fixture/original', evidence: [], events: [], observations: [],
      knowledge: [], interpretations: [], narrative_meanings: [], relationships: [],
    }
    return {stage}
  }]))
  return {calls, stages, doc, store: storyTaskCheckpointStore(harness), run: options => runStoryTask({
    taskId: 'one-turn', checkpointStore: storyTaskCheckpointStore(harness), stages, ...options,
  })}
}

test('versioned resume binds the input and restores only missing stages across Pi adapter instances', async () => {
  const fx = fixture()
  const identity = 'foundation/1/input'
  const controller = new AbortController()
  const stages = {...fx.stages, evidence() {
    controller.abort(Error('interrupted'))
    return fx.stages.evidence()
  }}
  await assert.rejects(fx.run({identity, stages, signal: controller.signal}), /interrupted/)
  const prefix = JSON.parse(fx.doc.encoded)
  assert.equal(prefix.version, 2)
  assert.equal(prefix.identity, identity)
  assert.equal(prefix.journal.length, 2)
  assert.match(prefix.sha256, /^[a-f0-9]{64}$/)
  for (const other of [undefined, 'foundation/1/another']) {
    await assert.rejects(fx.run({identity: other}), /input identity mismatch/)
  }
  assert.equal(fx.calls.length, 2)
  const result = await fx.run({identity})
  assert.deepEqual(await fx.run({identity, mode: 'replay'}), result)
  assert.deepEqual(fx.calls, Object.keys(STORY_TASK_TRANSITIONS))
})

test('corrupt output, truncated journal, damaged identity or malformed document cannot restart execution', async () => {
  const fx = fixture()
  const identity = 'frozen-input'
  await fx.run({identity})
  const original = fx.doc.encoded
  for (const mutate of [
    cp => { cp.journal[0].value.stage = 'other' },
    cp => { cp.journal.pop() },
    cp => { cp.identity = 'other' },
    cp => { cp.policy.maxAgentRetries = 3 },
  ]) {
    const cp = JSON.parse(original)
    mutate(cp)
    fx.doc.encoded = JSON.stringify(cp)
    await assert.rejects(fx.run({identity}), /checkpoint integrity/)
  }
  for (const encoded of ['', 'null', '{}']) {
    fx.doc.encoded = encoded
    await assert.rejects(fx.run({identity}))
    assert.equal(fx.doc.encoded, encoded)
  }
  assert.equal(fx.calls.length, 7)
})

test('version one journals remain replayable on their original route and cannot satisfy a versioned request', async () => {
  const fx = fixture()
  const result = await fx.run({})
  const cp = JSON.parse(fx.doc.encoded)
  assert.equal(cp.version, 1)
  assert.deepEqual(await fx.run({mode: 'replay'}), result)
  await assert.rejects(fx.run({identity: 'foundation/1/input'}), /input identity mismatch/)
  cp.policy = {}
  fx.doc.encoded = JSON.stringify(cp)
  await assert.rejects(fx.run({}), /checkpoint structure/)
  assert.equal(fx.calls.length, 7)
})

test('stage schema is applied to fresh outputs and restored outputs against the frozen upstream state', async () => {
  const fx = fixture()
  const validateOutput = (stage, value, prior) => {
    if (stage !== 'review') return
    assert.ok(Object.isFrozen(prior.understanding))
    assert.ok(Object.isFrozen(prior))
    assert.equal(value.approved, true, 'review requires approval')
  }
  await assert.rejects(fx.run({identity: 'input', validateOutput}), error =>
    error.stage === 'review' && error.failure.code === 'invalid_stage_output')
  assert.equal(JSON.parse(fx.doc.encoded).journal.at(-1).kind, 'failure')
  const old = fixture()
  await old.run({identity: 'input'})
  await assert.rejects(old.run({identity: 'input', validateOutput}), error =>
    error.stage === 'review' && error.failure.code === 'invalid_checkpoint_output')
  assert.equal(old.calls.length, 7)
})

test('Pi refuses an overtaken versioned writer before its next stage and preserves the newer journal', async () => {
  const fx = fixture()
  const identity = 'input'
  const controller = new AbortController()
  await assert.rejects(fx.run({identity, signal: controller.signal, stages: {
    ...fx.stages,
    retrieval() {
      controller.abort(Error('interrupted'))
      return fx.stages.retrieval()
    },
  }}), /interrupted/)
  const first = JSON.parse(fx.doc.encoded)
  await fx.run({identity})
  const complete = fx.doc.encoded
  await fx.store.save('one-turn', JSON.parse(complete))
  await assert.rejects(fx.store.save('one-turn', first), /advanced during execution/)
  assert.equal(fx.doc.encoded, complete)
})
