import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sceneCopy, sceneReplies } from '../src/features/worlds/scene-copy.ts'

test('scene starters offer three distinct editable replies in every supported language', () => {
  for (const locale of ['zh', 'en', 'ja', 'ko']) {
    const labels = sceneCopy[locale]
    assert.deepEqual(Object.keys(labels), Object.keys(sceneCopy.zh))
    for (const casino of [true, false]) {
      const replies = sceneReplies(locale, '你想去哪？', casino, '你想先去哪？')
      assert.equal(new Set(replies).size, 3)
      assert.ok(!replies.includes('你想先去哪？'))
      assert.ok(!replies.includes(labels.casinoLine))
      if (locale !== 'zh') assert.ok(!replies.join('').includes('去哪'))
    }
  }
  assert.equal(sceneReplies('zh', '她把时刻表翻了回去。', false, '等谁呢？')[0], '等谁呢？')
})
