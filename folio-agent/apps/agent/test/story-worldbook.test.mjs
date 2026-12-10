import test from 'node:test'
import assert from 'node:assert/strict'
import { receiptWorldbook, retrieveWorldbook, sceneEvidence } from '../src/story-worldbook.ts'
const fact = (key) => ({
  id: 'anime/3/assertion/' + key,
  kind: 'assertion',
  title: key,
  source: 'chapter',
  href: '/chapter',
  text: key,
  domain: 'event',
  predicate: 'observed',
  assertionType: 'fact',
  evidenceIds: ['anime/3/a/evidence/1'],
})

test('worldbook loads selected rows after ranking and expands only visible same-version graph endpoints', () => {
  const gate = { ...fact('气闸'), links: [{ targetId: fact('会面').id, evidenceId: 'anime/3/a/evidence/1' }] }
  const facts = [fact('雨'), fact('会面'), gate, { ...fact('secret'), id: 'anime/4/new' }]
  const base = receiptWorldbook(facts)
  let loaded
  const result = retrieveWorldbook(
    {
      ...base,
      read(ids) {
        loaded = ids
        return base.read(ids)
      },
    },
    'anime/3',
    '气闸怎么开？',
    2,
  )
  assert.deepEqual(loaded, [gate.id, facts[1].id])
  assert.deepEqual(
    result.map((card) => card.id),
    loaded,
  )
  assert.deepEqual(
    sceneEvidence(
      [
        { ...gate, evidenceIds: ['anime/4/x'] },
        { ...gate, kind: 'web' },
      ],
      'anime',
      3,
      '气闸',
    ),
    [],
  )
})

test('conflicting receipts stay excluded even when a later copy repeats the first', () => {
  const seen = fact('气闸')
  const other = fact('水闸')
  const cards = [seen, { ...seen, text: '不同的原文' }, seen, other, { ...other, retrievedAt: 'later' }]
  const result = retrieveWorldbook(receiptWorldbook(cards), 'anime/3', '气闸', 4)
  assert.deepEqual(
    result.map((row) => row.id),
    [other.id],
  )
})
