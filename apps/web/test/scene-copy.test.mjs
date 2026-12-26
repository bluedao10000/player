import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sceneReplies } from '../src/features/worlds/scene-copy.ts'

test('scene starters use server readerStarters, preserve distinct questions, and never fabricate templates', () => {
  const dynamic = ['袖子是干净了。手呢？', '药粉还没拍掉吗？', '你刚配完哪一味药？']
  const replies = sceneReplies('她擦着袖口，问你：“你也看见了？”', '你想先去哪？', dynamic)
  assert.deepEqual(replies, dynamic)

  // Missing readerStarters falls back ONLY to a valid non-echo scene prompt, never hardcoded templates.
  assert.deepEqual(sceneReplies('她把时刻表翻了回去。', '等谁呢？'), ['等谁呢？'])
  assert.deepEqual(sceneReplies('你想去哪？', '你想去哪？'), [])
  assert.deepEqual(sceneReplies('她看了你一眼。', ''), [])

  // Verified poster invitation is placed first, deduped, and capped at 3.
  const invited = sceneReplies('她合起扇子。', '原提示', ['扇子都收了，还要我猜？', '直接说吧。', '第三条'], '直接说吧。')
  assert.deepEqual(invited, ['直接说吧。', '扇子都收了，还要我猜？', '第三条'])
})
