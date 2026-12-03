import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runRuntimePipeline } from '../src/story-runtime-pipeline.ts'
import { reviewStoryTracks } from '../src/story-runtime-review.ts'
import { MemoryStoryTaskCheckpointStore } from '../src/story-task-runtime.ts'

const evidenceId = 'fixture/1/assertion/1'
const card = {
  id: evidenceId,
  kind: 'assertion',
  title: 'Gate',
  text: 'The gate is closed.',
  source: 'Chapter',
  href: '/gate',
  assertionType: 'fact',
  domain: 'world',
  predicate: 'gate_status',
  evidenceIds: ['fixture/1/opening/evidence/1'],
}
const input = {
  taskId: 'fixture-e2e',
  question: 'Is this passage open?',
  intent: { mode: 'world_guide', primary: 'get_world_knowledge', supporting: [] },
  language: 'en',
  scope: { work: 'fixture' },
  cards: [card],
  primaryCardIds: [evidenceId],
}
const part = (text) => ({ type: 'fact', text, cardIds: [card.id] })
const clean = (criteria) => ({ checks: Object.fromEntries(criteria.map((key) => [key, true])), issues: [] })
function rejected(criteria, key, paragraph) {
  const result = clean(criteria)
  result.checks[key] = false
  result.issues.push({ paragraph, criterion: key, reason: 'check this paragraph' })
  return result
}

test('repair touches the cited paragraph, checks the whole answer again and replay costs no calls', async () => {
  const calls = []
  const store = new MemoryStoryTaskCheckpointStore()
  const initial = [part('The gate is closed.'), part('They went through it.')]
  async function phase(id, instructions, role, payload) {
    calls.push(id)
    if (id.startsWith('runtime-plan')) return { beats: [] }
    if (id === 'runtime-compose') return { segments: initial }
    if (id === 'runtime-review-0-facts') return rejected(payload.criteria, 'accuracy', 1)
    if (id === 'runtime-repair-0-1') return { segments: [part('It is unclear when it will open.')] }
    if (id.startsWith('runtime-review-1'))
      assert.deepEqual(
        payload.items.map((p) => p.text),
        [initial[0].text, 'It is unclear when it will open.'],
      )
    return clean(payload.criteria)
  }
  const args = { ...input, checkpointStore: store, phase }
  const output = await runRuntimePipeline(args)
  assert.equal(output.limited, false)
  assert.match(output.answer, /unclear/)
  assert.equal(calls.filter((name) => name.startsWith('runtime-repair')).length, 1)
  assert.equal(calls.filter((name) => name.startsWith('runtime-review-1')).length, 3)
  assert.deepEqual(
    await runRuntimePipeline({ ...args, phase: () => assert.fail('unexpected replay call') }),
    output,
  )
})

test('an unsupported fallback is withheld when the story reviewers approve its prose', async () => {
  const store = new MemoryStoryTaskCheckpointStore()
  const draft = { segments: [part('The gate opened.')] }
  async function phase(id, instructions, role, payload) {
    if (id.startsWith('runtime-plan')) return { beats: [] }
    if (id === 'runtime-compose' || id === 'runtime-limited' || id.startsWith('runtime-repair')) return draft
    return id.endsWith('-facts') ? rejected(payload.criteria, 'accuracy', 0) : clean(payload.criteria)
  }
  assert.equal(await runRuntimePipeline({ ...input, checkpointStore: store, phase }), undefined)
  const review = (await store.load(input.taskId)).journal.at(-1).value
  assert.equal(review.limited, true)
  assert.equal(review.rounds.at(-1).fact.pass, false)
  assert.equal(review.rounds.at(-1).story.pass, true)
})

test('fact and both story votes fail closed independently', async () => {
  const phase = async (id, _, role, payload) => (id.endsWith('reader') ? {} : clean(payload.criteria))
  const invalid = await reviewStoryTracks(
    'test',
    'Question',
    'world_guide',
    undefined,
    [{ id: card.id, text: card.text }],
    [part(card.text)],
    phase,
  )
  assert.equal(invalid.fact.pass, true)
  assert.deepEqual(invalid.story.votes, [true, false])
  assert.equal(invalid.pass, false)
  const unseen = await reviewStoryTracks(
    'test',
    'Question',
    'world_guide',
    undefined,
    [],
    [part(card.text)],
    async (...args) => clean(args[3].criteria),
  )
  assert.equal(unseen.fact.pass, false)
  assert.equal(unseen.story.pass, true)
})

test('a full-document edit only replaces its requested paragraph and preserves untouched wording', async () => {
  const initial = [part('The gate is closed.'), part('The path is in use.')]
  async function phase(name, _, role, payload) {
    if (name.startsWith('runtime-plan')) return { beats: [] }
    if (name === 'runtime-compose') return { segments: initial }
    if (name === 'runtime-review-0-facts') return rejected(payload.criteria, 'accuracy', 1)
    if (name === 'runtime-repair-0-1')
      return { segments: [part('Unrequested rewrite.'), part('The way is blocked.')] }
    return clean(payload.criteria)
  }
  const output = await runRuntimePipeline({
    ...input,
    phase,
    checkpointStore: new MemoryStoryTaskCheckpointStore(),
  })
  assert.equal(output.answer, 'The gate is closed.\n\nThe way is blocked.')
})

test('a partial answer is fully reviewed after excluding an uncited conclusion', async () => {
  const store = new MemoryStoryTaskCheckpointStore()
  async function phase(name, _, role, payload) {
    if (name.startsWith('runtime-plan')) return { beats: [] }
    if (name === 'runtime-compose') return { segments: [] }
    if (name === 'runtime-limited')
      return { segments: [part('The gate is closed.'), { ...part('Everything is closed.'), cardIds: [] }] }
    assert.deepEqual(payload.items, [part('The gate is closed.')])
    return clean(payload.criteria)
  }
  const out = await runRuntimePipeline({ ...input, phase, checkpointStore: store })
  assert.equal(out.limited, true)
  assert.equal(out.answer, 'The gate is closed.')
  assert.equal((await store.load(input.taskId)).journal.at(-1).value.rounds.length, 1)
})
