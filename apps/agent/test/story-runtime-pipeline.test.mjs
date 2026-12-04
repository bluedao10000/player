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
  assert.deepEqual(await runRuntimePipeline({ ...input, checkpointStore: store, phase }), { failure: 'writing_failed' })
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

test('an ending-only story failure appends a grounded hook without rewriting approved facts', async () => {
  const store = new MemoryStoryTaskCheckpointStore()
  const storytelling = {
    ...input,
    taskId: 'fixture-ending-hook',
    question: 'Tell this scene to a new reader so they want more.',
    intent: { mode: 'storytelling', primary: 'get_story_events', supporting: [] },
  }
  const initial = [part('The gate is closed.')]
  const calls = []
  async function phase(name, _, role, payload) {
    calls.push({ name, payload })
    if (name.startsWith('runtime-plan')) return { beats: [] }
    if (name === 'runtime-compose') return { segments: initial }
    if (name === 'runtime-review-0-story-editor')
      return rejected(payload.criteria, 'ending', 0)
    if (name === 'runtime-repair-0-ending') {
      assert.deepEqual(payload.prior, initial)
      return { segments: [{ type: 'hook', text: 'Can they open the closed gate?', cardIds: [evidenceId] }] }
    }
    if (name.startsWith('runtime-review-1')) {
      assert.deepEqual(payload.items.map((item) => item.text), [
        'The gate is closed.',
        'Can they open the closed gate?',
      ])
    }
    return clean(payload.criteria)
  }
  const out = await runRuntimePipeline({ ...storytelling, phase, checkpointStore: store })
  assert.equal(out.answer, 'The gate is closed.\n\nCan they open the closed gate?')
  assert.deepEqual(calls.filter(({ name }) => name.startsWith('runtime-repair')).map(({ name }) => name),
    ['runtime-repair-0-ending'])
})

test('a partial answer is repaired before its uncited conclusion is excluded and fully reviewed', async () => {
  const store = new MemoryStoryTaskCheckpointStore()
  async function phase(name, _, role, payload) {
    if (name.startsWith('runtime-plan')) return { beats: [] }
    if (name === 'runtime-compose') return { segments: [] }
    if (name === 'runtime-limited')
      return { segments: [part('The gate is closed.'), { ...part('Everything is closed.'), cardIds: [] }] }
    if (name === 'runtime-limited-repair') return { segments: [part('The gate is closed.')] }
    assert.deepEqual(payload.items, [part('The gate is closed.')])
    return clean(payload.criteria)
  }
  const out = await runRuntimePipeline({ ...input, phase, checkpointStore: store })
  assert.equal(out.limited, true)
  assert.equal(out.answer, 'The gate is closed.')
  assert.equal((await store.load(input.taskId)).journal.at(-1).value.rounds.length, 1)
})

test('an invalid limited segment is repaired before any anchor is discarded', async () => {
  const store = new MemoryStoryTaskCheckpointStore()
  const calls = []
  const unknown = { ...part('The lock is still engaged.'), type: 'unknown' }
  async function phase(name, _, role, payload) {
    calls.push({ name, payload })
    if (name.startsWith('runtime-plan')) return { beats: [] }
    if (name === 'runtime-compose') return { segments: [] }
    if (name === 'runtime-limited') return { segments: [part('The gate is closed.'), unknown] }
    if (name === 'runtime-limited-repair') {
      assert.deepEqual(payload.issues, [
        '第 2 段的 type 必须是 "fact"，实际为 "unknown"。',
      ])
      return { segments: [part('The gate is closed.'), part('The lock is still engaged.')] }
    }
    return clean(payload.criteria)
  }
  const out = await runRuntimePipeline({ ...input, phase, checkpointStore: store })
  assert.equal(out.limited, true)
  assert.equal(out.answer, 'The gate is closed.\n\nThe lock is still engaged.')
  assert.equal(calls.filter(call => call.name === 'runtime-limited-repair').length, 1)
})

test('a hidden auxiliary citation is repaired to the visible grounded anchor', async () => {
  const store = new MemoryStoryTaskCheckpointStore()
  const hiddenId = 'fixture/1/auxiliary/2'
  async function phase(name, _, role, payload) {
    if (name.startsWith('runtime-plan')) return { beats: [] }
    if (name === 'runtime-compose') return { segments: [] }
    if (name === 'runtime-limited') return { segments: [{ ...part('The gate is closed.'), cardIds: [evidenceId, hiddenId] }] }
    if (name === 'runtime-limited-repair') {
      assert.deepEqual(payload.issues, [
        '第 1 段引用了读者不可见或未知的证据：' + hiddenId + '。',
      ])
      return { segments: [part('The gate is closed.')] }
    }
    return clean(payload.criteria)
  }
  const out = await runRuntimePipeline({ ...input, phase, checkpointStore: store })
  assert.equal(out.limited, true)
  assert.equal(out.answer, 'The gate is closed.')
  assert.deepEqual(out.cardIds, [evidenceId])
})

test('a scene-led recomposition that reuses source prose gets one feedback-driven rewrite', async () => {
  const sceneId = 'fixture/1/chapter/evidence/bar'
  const source = '两人走进酒吧，打算把药卖给酒保。生意还没做成，追兵先到了。阿西莫夫当场用了药，硬是从围攻中杀出一条路。'
  const sceneCard = {
    ...card,
    id: sceneId,
    kind: 'evidence',
    text: source,
    domain: 'passage',
    predicate: 'observation',
    evidenceIds: [sceneId],
    position: 2,
  }
  const sceneInput = {
    ...input,
    taskId: 'fixture-scene-recompose',
    question: '把这段追捕讲给新读者。',
    intent: { mode: 'storytelling', primary: 'get_story_events', supporting: [] },
    cards: [sceneCard],
    primaryCardIds: [sceneId],
  }
  const scenePart = (text) => ({ type: 'fact', text, cardIds: [sceneId] })
  const calls = []
  async function phase(name, _, role, payload) {
    calls.push(name)
    if (name === 'runtime-understanding') {
      return {
        events: [{
          cardId: sceneId,
          quote: '阿西莫夫当场用了药',
          predicate: '用了',
          arguments: { actor: '阿西莫夫', target: '药' },
          state: 'Completed',
          timeRelation: 'ACHRONY',
        }],
      }
    }
    if (name.startsWith('runtime-plan')) {
      const eventId = payload.snapshot.events[0].event_id
      return { beats: [{ role: 'CharacterActions', event_id: eventId, relation: 'ACHRONY', completed: true }] }
    }
    if (name === 'runtime-compose' || name === 'runtime-recompose')
      return { segments: [scenePart(source)] }
    if (name === 'runtime-recompose-repair')
      return { segments: [scenePart('提华纳的酒吧里，阿西莫夫和卡特琳娜刚把偷来的药带进门，想卖给酒保，追兵便堵了上来。阿西莫夫随即服下这批货，冲出了包围。')] }
    if (name === 'runtime-repair-0-0') return { segments: [scenePart(source)] }
    if (name.endsWith('-strength')) return { rows: [{ i: 0, ok: true, source: 0, quote: source }] }
    if (!Array.isArray(payload.criteria)) throw Error('unexpected fixture stage: ' + name)
    return clean(payload.criteria)
  }
  const out = await runRuntimePipeline({ ...sceneInput, phase, checkpointStore: new MemoryStoryTaskCheckpointStore() })
  assert.equal(out.answer, '提华纳的酒吧里，阿西莫夫和卡特琳娜刚把偷来的药带进门，想卖给酒保，追兵便堵了上来。阿西莫夫随即服下这批货，冲出了包围。')
  assert.deepEqual(calls.filter(name => name.startsWith('runtime-recompose') || name.startsWith('runtime-review-recompose')), [
    'runtime-recompose',
    'runtime-review-recompose-facts',
    'runtime-review-recompose-story-editor',
    'runtime-review-recompose-story-reader',
    'runtime-recompose-repair',
    'runtime-review-recompose-repair-facts',
    'runtime-review-recompose-repair-story-editor',
    'runtime-review-recompose-repair-story-reader',
  ])
})

test('a failed limited repair keeps the independently valid segment instead of returning no answer', async () => {
  const store = new MemoryStoryTaskCheckpointStore()
  const invalid = { ...part('Everything is closed.'), cardIds: [] }
  async function phase(name, _, role, payload) {
    if (name.startsWith('runtime-plan')) return { beats: [] }
    if (name === 'runtime-compose') return { segments: [] }
    if (name === 'runtime-limited' || name === 'runtime-limited-repair')
      return { segments: [part('The gate is closed.'), invalid] }
    return clean(payload.criteria)
  }
  const out = await runRuntimePipeline({ ...input, phase, checkpointStore: store })
  assert.equal(out.limited, true)
  assert.equal(out.answer, 'The gate is closed.')
})

test('a factual fallback for a failed story remains limited and retains the failed story vote', async () => {
  const store = new MemoryStoryTaskCheckpointStore()
  const storyInput = {
    ...input,
    question: 'Tell this scene to a new reader.',
    intent: { mode: 'storytelling', primary: 'get_story_events', supporting: [] },
  }
  async function phase(name, _, role, payload) {
    if (name.startsWith('runtime-plan')) return { beats: [] }
    if (name === 'runtime-compose') return { segments: [] }
    if (name === 'runtime-limited') return { segments: [part('The gate is closed.')] }
    if (name === 'runtime-limited-review-story-editor')
      return rejected(payload.criteria, 'opening', 0)
    return clean(payload.criteria)
  }
  const output = await runRuntimePipeline({ ...storyInput, phase, checkpointStore: store })
  assert.equal(output.limited, true)
  assert.equal(output.answer, card.text)
  const review = (await store.load(storyInput.taskId)).journal.at(-1).value
  assert.equal(review.limited, true)
  assert.equal(review.rounds.at(-1).fact.pass, true)
  assert.equal(review.rounds.at(-1).story.pass, false)
})

test('compresses a 6001-code-point draft before review and replays a 6000-code-point answer without calls', async () => {
  const store = new MemoryStoryTaskCheckpointStore()
  const exact = Array.from({ length: 5 }, (_, i) => part('🌟'.repeat(i === 4 ? 1192 : 1200)))
  const over = exact.map((p, i) => i === 4 ? part(p.text + '🌟') : p)
  let compressions = 0
  async function phase(id, _, role, payload) {
    if (id.startsWith('runtime-plan')) return { beats: [] }
    if (id === 'runtime-compose') return { segments: over }
    if (id.endsWith('-compress')) {
      compressions++
      assert.equal([...payload.draft.map(p => p.text).join('\n\n')].length, 6001)
      return { segments: exact }
    }
    assert.deepEqual(payload.items, exact)
    return clean(payload.criteria)
  }
  const args = { ...input, checkpointStore: store, phase }
  const output = await runRuntimePipeline(args)
  assert.equal([...output.answer].length, 6000)
  assert.equal(compressions, 1)
  const replay = { ...args, phase: () => assert.fail('unexpected model call') }
  assert.deepEqual(await runRuntimePipeline(replay), output)
  const checkpoint = structuredClone(await store.load(args.taskId))
  checkpoint.journal.at(-1).value.parts = over
  await store.save(args.taskId, checkpoint)
  assert.deepEqual(await runRuntimePipeline(replay), { failure: 'writing_failed' })
})

test('an oversized compression falls back to independently checked facts and drops its unused citations', async () => {
  const auxiliary = { ...card, id: 'fixture/1/assertion/2' }
  const parts = Array.from({ length: 6 }, () => ({ ...part('🌟'.repeat(1000)), cardIds: [auxiliary.id] }))
  const calls = []
  async function phase(id, _, role, payload) {
    calls.push(id)
    if (id.startsWith('runtime-plan')) return { beats: [] }
    if (id === 'runtime-compose' || id.endsWith('-compress')) return { segments: parts }
    if (id === 'runtime-limited') return { segments: [part(card.text)] }
    assert.match(id, /limited-review/)
    assert.deepEqual(payload.items, [part(card.text)])
    return clean(payload.criteria)
  }
  const store = new MemoryStoryTaskCheckpointStore()
  const args = { ...input, cards: [card, auxiliary], checkpointStore: store, phase }
  const output = await runRuntimePipeline(args)
  assert.equal(output.answer, card.text)
  assert.equal(output.limited, true)
  assert.deepEqual(output.cardIds, [card.id])
  assert.equal(calls.filter(id => id.endsWith('-compress')).length, 1)
})

test('a foundation analysis with a weak ending revises its conclusion without a storytelling hook', async () => {
  const calls = []
  async function phase(id, _, role, payload) {
    calls.push(id)
    if (id === 'runtime-understanding') return {events:[], analyses:[], relationships:[]}
    if (id.startsWith('runtime-plan')) return { beats: [] }
    if (id === 'runtime-compose') return {segments:[part('The gate is closed. What next?')]}
    if (id === 'runtime-review-0-story-reader') return rejected(payload.criteria, 'ending', 0)
    if (id === 'runtime-repair-0-0') return {segments:[part(card.text)]}
    return clean(payload.criteria)
  }
  const output = await runRuntimePipeline({...input, foundation:true, phase, checkpointStore:new MemoryStoryTaskCheckpointStore()})
  assert.equal(output.answer, card.text)
  assert.ok(!calls.includes('runtime-repair-0-ending'))
  assert.ok(calls.includes('runtime-review-1-story-reader'))
})

test('cross-paragraph analytical revisions are reviewed against the complete revised text', async () => {
  const calls = []
  async function phase(id, _, role, payload) {
    calls.push(id)
    if (id === 'runtime-understanding') return {}
    if (id.startsWith('runtime-plan')) return {beats:[]}
    if (id === 'runtime-compose') return {segments:[part('The gate is shut.'), part('No passage, since it is closed.')]}
    if (id === 'runtime-review-0-story-reader') return rejected(payload.criteria,'pace',1)
    if (id === 'runtime-review-0-facts') return rejected(payload.criteria,'coverage',0)
    if (id === 'runtime-revise-analysis') {
      assert.equal(payload.prior.length,2)
      assert.equal(payload.issues.length,2)
      return {segments:[part(card.text)]}
    }
    if (id.startsWith('runtime-review-1')) assert.deepEqual(payload.items,[part(card.text)])
    return clean(payload.criteria)
  }
  const out = await runRuntimePipeline({...input,foundation:true,phase,checkpointStore:new MemoryStoryTaskCheckpointStore()})
  assert.equal(out.answer,card.text)
  assert.ok(calls.includes('runtime-revise-analysis'))
  assert.equal(calls.filter(id=>id.startsWith('runtime-review-1')).length,3)
})
