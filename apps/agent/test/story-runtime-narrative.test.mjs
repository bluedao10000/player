import assert from 'node:assert/strict'
import test from 'node:test'
import {
  composeRuntimeStory, discreteFrechet, narrativeStructureIssue, parseRuntimeSegments, planRuntimeStory,
  storyRuntimeReaderSnapshot, validTimeline,
} from '../src/story-runtime-narrative.ts'
import { freezeStoryUnderstandingState } from '../src/story-understanding-state.ts'

const intent = { mode: 'storytelling', primary: 'get_story_events', supporting: [] }
const version = 'test/canon'
const source = 'The courier grasped the iron railing with one hand and hauled himself up past the broken balcony.'
const row = (id, action, start, end, tag = 'NORMAL', state = 'Completed', visibility = 'visible', parents = []) => ({
  event: {
    event_id: id, narrative_time_interval: { start, end }, discourse_position: start, time_relation_tag: tag, state,
    action: { predicate: action, arguments: { actor: 'courier' } }, preconditions: [], postconditions: [],
    forbidden_changes: [], epistemic_scope: { character_ids: [], knowledge_ids: [] }, causal_parent_ids: parents,
    evidence: [{ evidence_id: id, evidence_type: 'grounded', strength: 'specific_data' }],
  },
  evidence: {
    evidence_id: id, source_id: 'scene', work_version: version, event_id: id, character_ids: ['courier'],
    story_time: { start, end }, reveal_time: start, reader_visibility: visibility, evidence_type: 'grounded',
    source_text: id === 'a' ? source : id === 'secret' ? 'The hidden culprit is X.' : `The courier will ${action}.`,
  },
})
const snapshot = (...rows) => freezeStoryUnderstandingState({
  schema_version: 1, work_version: version, evidence: rows.map(item => item.evidence), events: rows.map(item => item.event),
  observations: [], knowledge: [], interpretations: [], relationships: [], narrative_meanings: [],
})
const beat = (event_id, relation = 'NORMAL', completed = true, role = 'CharacterActions') => ({ event_id, relation, completed, role })
const segment = (text, ...cardIds) => ({ type: 'fact', text, cardIds })

test('compares interval boundaries and enforces explicit time jumps, unique actions and completed causal parents', () => {
  const state = snapshot(row('late', 'escape', 10, 13), row('wide', 'wait', 8, 15),
    row('back', 'cross', 2, 4, 'ANALEPSIS'), row('forward', 'return', 16, 17, 'PROLEPSIS'),
    row('parent', 'ask', 11, 11, 'NORMAL', 'Attempted'), row('effect', 'help', 12, 15, 'NORMAL', 'Completed', 'visible', ['parent']))
  assert(!validTimeline([beat('late'), beat('wide')], state))
  assert(!validTimeline([beat('late'), beat('back')], state))
  assert(validTimeline([beat('late'), beat('back', 'ANALEPSIS'), beat('forward', 'PROLEPSIS')], state))
  assert(!validTimeline([beat('late'), beat('late')], state))
  assert(!validTimeline([beat('parent', 'NORMAL', false), beat('effect')], state))
  assert(!validTimeline([beat('effect', 'NORMAL', false), beat('parent', 'NORMAL', false)], state))
})

test('keeps hidden evidence and events out of model payload and rejects their citation', async () => {
  const state = snapshot(row('a', 'grasp', 1, 2), row('secret', 'reveal', 2, 3, 'NORMAL', 'Completed', 'hidden'))
  const inputs = []
  const phase = async (stage, instructions, role, payload) => {
    inputs.push({ stage, instructions, payload })
    return stage.startsWith('runtime-plan')
      ? { beats: [{ ...beat('a', 'NORMAL', true, 'Opening'), arousal: 2 }] }
      : { segments: [segment('The courier scrambles upward.', 'a')] }
  }
  const plan = await planRuntimeStory(state, {}, 'What happens?', intent, phase)
  assert.equal(plan.beats[0].arousal, 2)
  assert.equal((await composeRuntimeStory(state, {}, plan, 'What happens?', intent, phase)).length, 1)
  assert(inputs.every(input => !JSON.stringify(input.payload).includes('hidden culprit')))
  assert(inputs.every(input => !input.payload.snapshot.events.some(event => event.event_id === 'secret')))
  assert.equal(storyRuntimeReaderSnapshot(state).evidence.length, 1)
  assert.deepEqual(parseRuntimeSegments({ segments: [segment('The culprit is X.', 'secret')] }, state, intent), [])
  await assert.rejects(composeRuntimeStory(state, {}, { ...plan, beats: [beat('secret')] }, '', intent, phase), /chronology/)
})

test('detects long lexical overlap and repeated predicate-argument actions independently', () => {
  const state = snapshot(row('a', 'grasp', 1, 2))
  assert.equal(narrativeStructureIssue([segment(source, 'a')], [], state).criterion, 'expression')
  const repeated = [segment('The courier will grasp the railing.', 'a'), segment('Next the courier can grasp it firmly.', 'a')]
  assert.equal(narrativeStructureIssue(repeated, [], state).paragraph, 1)
  const paraphrase = [segment('He pulls his weight over the crumbling ledge.', 'a')]
  assert.equal(narrativeStructureIssue(paraphrase, [], state), undefined)
  assert.equal(discreteFrechet([0, 1, 2], [0, 1, 2]), 0)
  assert.equal(discreteFrechet([0, 1, 2], [2, 1, 0]), 2)
})

test('permits different supported tension paths and plans style analysis by scope', async () => {
  const state = snapshot(row('a', 'grasp', 1, 2), row('b', 'reach', 2, 3), row('c', 'leave', 3, 4))
  for (const path of [[1, 4, 1], [4, 1, 2]]) {
    const phase = async () => ({
      beats: ['a', 'b', 'c'].map((id, index) => ({ ...beat(id), arousal: path[index] })),
    })
    assert.deepEqual((await planRuntimeStory(state, null, 'What happens?', intent, phase)).beats.map(item => item.arousal), path)
  }
  const style = { mode: 'narrative_analysis', primary: 'get_style_profile', supporting: [] }
  const plan = await planRuntimeStory(state, null, 'How does the scene create tension?', style,
    async () => ({ beats: [] }))
  assert.match(plan.strategy, /单一场景、不同章节和全作/)
  assert.deepEqual(plan.beats, [])
})

test('a plan can enter through an interrupted transaction even without an extracted Conflict beat', async () => {
  const interrupted = '两人走进酒吧，打算把药卖给酒保。生意还没做成，追兵先到了。阿西莫夫当场用了药，硬是从围攻中杀出一条路。'
  const bar = row('bar', '用了', 2, 3)
  bar.evidence.source_text = interrupted
  const state = snapshot(bar)
  const cards = [{
    id: 'bar', kind: 'evidence', title: '酒吧', text: interrupted, source: 'Episode 1', href: '/bar',
    assertionType: 'fact', domain: 'passage', predicate: 'observation', evidenceIds: ['bar'], position: 2,
  }]
  const plan = await planRuntimeStory(state, null, '把这段追捕讲给新读者。', intent,
    async () => ({ beats: [{ ...beat('bar'), role: 'CharacterActions', arousal: 3 }] }), cards)
  assert.equal(plan.entry.scene.evidenceId, 'bar')
  assert.equal(plan.entry.scene.interruption, '生意还没做成，追兵先到了。')
  assert.equal(plan.entry.scene.outcome, '阿西莫夫当场用了药，硬是从围攻中杀出一条路。')
  assert.equal(narrativeStructureIssue([segment('The hunt opens on the colony.', 'bar')], cards, state,
    plan.entry.scene.evidenceId), undefined)
  assert.equal(narrativeStructureIssue([segment('First the ship arrives.', 'a')], cards, state,
    plan.entry.scene.evidenceId).criterion, 'opening')
})

test('cast names do not count as copied prose in a scene-led retelling', async () => {
  const source = '比波普号驶向提华纳。斯派克和杰特盯上了阿西莫夫。阿西莫夫带着卡特琳娜和药逃亡。'
  const cast = row('cast', '逃亡', 1, 2)
  cast.evidence.source_text = source
  const state = snapshot(cast)
  const card = {
    id: 'cast', kind: 'evidence', title: 'Asteroid Blues', text: source, source: 'Episode 1', href: '/cast',
    assertionType: 'fact', domain: 'passage', predicate: 'observation', evidenceIds: ['cast'], position: 1,
  }
  const text = '斯派克和杰特盯着阿西莫夫。阿西莫夫带着卡特琳娜和药逃亡。'
  assert.equal(narrativeStructureIssue([segment(text, 'cast')], [card], state, 'cast',
    ['斯派克', '杰特', '阿西莫夫', '卡特琳娜']), undefined)
})

test('flags the short verbatim resolution in the archived A7 recompose even beside original prose', () => {
  const ending = '阿西莫夫当场用了药，硬是从围攻中杀出一条路。'
  const bar = row('bar', '突围', 1, 2)
  bar.evidence.source_text = '生意还没做成，追兵先到了。' + ending
  const state = snapshot(bar)
  const card = { id: 'bar', title: '酒吧', text: bar.evidence.source_text }
  const parts = [segment('一笔还没成交的买卖，被突然现身的追兵打断。', 'bar'),
    segment(ending + '赏金猎人盯上的通缉犯，就这样在自己也成了猎物的一刻，把药变成了突围的赌注。', 'bar')]
  assert.equal(narrativeStructureIssue(parts, [card], state, 'bar', ['阿西莫夫'])?.paragraph, 1)
})
