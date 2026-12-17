import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sceneReplies } from '../src/features/worlds/scene-copy.ts'

test('scene starters offer three distinct replies without echoing the role’s question', () => {
  const replies = sceneReplies('你想去哪？', '你想先去哪？')
  assert.equal(new Set(replies).size, 3)
  assert.ok(!replies.includes('你想先去哪？'))
  assert.equal(sceneReplies('她把时刻表翻了回去。', '等谁呢？')[0], '等谁呢？')
})
