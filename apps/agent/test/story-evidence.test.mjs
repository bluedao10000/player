import assert from 'node:assert/strict'
import test from 'node:test'
import { boundStorySegments, selectStoryEvidence, STORY_CITATION_LIMIT } from '../src/story-evidence.ts'
import { renderSegments } from '../src/story-intelligence.ts'

const card = (id, fields = {}) => ({id, kind: 'assertion', text: '取证内容', ...fields})

test('long primary results leave room for explicit facets, both viewpoints, and scoped passages', () => {
  const primary = Array.from({length: 20}, (_, n) => card('main-' + n, {perspective: 'speaker-a'}))
  const secondary = card('secondary', {perspective: 'speaker-b'})
  const alternate = card('alternative')
  const passages = [card('work/1/chapter/evidence/ending', {kind: 'evidence'}),
    card('work/1/chapter/evidence/start', {kind: 'evidence'})]
  const cards = [...primary, secondary, alternate, ...passages]
  const facetIds = [['main-0', 'alternative', 'unavailable'], ['secondary']]
  const selected = selectStoryEvidence(cards, primary.map(c => c.id), facetIds)
  assert.equal(selected.length, STORY_CITATION_LIMIT)
  assert.equal(selected[0], primary[0])
  assert.ok([secondary, alternate, ...passages].every(c => selected.includes(c)))
  assert.equal(new Set(selected.map(c => c.id)).size, STORY_CITATION_LIMIT)
  assert.deepEqual(selectStoryEvidence(cards, primary.map(c => c.id), facetIds), selected)
})

test('an already bounded evidence map retains its original order', () => {
  const cards = [card('second'), card('first')]
  assert.deepEqual(selectStoryEvidence(cards, ['first']), cards)
})

test('an oversized restored reply keeps whole cited segments and reserves the primary proof', () => {
  const segments = Array.from({length: 6}, (_, n) => ({
    type: 'fact',
    text: '取证内容 ' + n,
    cardIds: Array.from({length: 6}, (_, ref) => 'source-' + n + '-' + ref),
  }))
  const result = boundStorySegments(segments, ['source-5-0'], false, '')
  assert.deepEqual(result, [segments[0], segments[5]])
  assert.ok(new Set(result.flatMap(part => part.cardIds)).size <= STORY_CITATION_LIMIT)
})

test('wire length includes rendered labels and the gap note, measured in Unicode code points', () => {
  const segments = Array.from({length: 8}, (_, n) => ({
    type: 'interpretation',
    text: '🍙'.repeat(895) + n,
    cardIds: ['shared'],
  }))
  const note = '\n\n至于「之后呢」，读到这里还不能确定。'
  const result = boundStorySegments(segments, ['shared'], false, note)
  assert.deepEqual(result, segments.slice(0, 6))
  assert.ok([...(renderSegments(result) + note)].length <= 6000)
})
