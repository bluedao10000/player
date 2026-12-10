import assert from 'node:assert/strict'
import test from 'node:test'
import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context'
import { createModels } from '@earendil-works/pi-ai/models'
import { createRegistry, defineDocFamily, Harness } from '@earendil-works/pi-durable'
import { MemoryStorage } from '@earendil-works/pi-durable/storage/memory'
import { createStoryPiAdapter } from '../src/story-pi-adapter.ts'

test('Pi isolates private-scene review and generation while reusing the persisted conversation and request key on reattachment', async t => {
  const harness = await Harness.open(new MemoryStorage(), { models: createModels(), registry: createRegistry() }, ctx)
  t.after(() => harness.close(ctx))
  const turns = defineDocFamily({ kind: 'test.story.turn', version: 1, family: true, scope: 'session',
    initial: () => ({}), checkpointWhen: () => true })
  const calls = []
  function adapter(turnId) {
    return createStoryPiAdapter({
      harness, turnId,
      models: { getModel: () => ({ reasoning: true }) },
      selection: { generate: { provider: 'test', modelId: 'writer' }, review: { provider: 'test', modelId: 'critic' } },
      turn: tx => tx.doc(turns, turnId, null),
      async submit(conversation, requestId, content, route) {
        calls.push({ id: conversation.id, requestId, content: JSON.parse(content), route, config: await conversation.agent(ctx) })
        return { parsed: { ok: true } }
      },
    })
  }
  await adapter('one').phase('scene-draft', 'write', 'renderer', { question: 'where?' })
  await adapter('one').phase('scene-draft', 'write', 'renderer', { question: 'where?' })
  await adapter('one').phase('scene-review-facts', 'judge', 'verifier', { criteria: ['identity'] })
  await adapter('two').phase('scene-draft', 'write', 'renderer', { question: 'where?' })
  assert.equal(calls[0].id, calls[1].id)
  assert.notEqual(calls[0].id, calls[2].id)
  assert.notEqual(calls[0].id, calls[3].id)
  assert.deepEqual(calls.map(c => c.route), ['generate', 'generate', 'review', 'generate'])
  assert.equal(calls[0].requestId, 'one/story/final/scene-draft')
  assert.equal(calls[1].requestId, calls[0].requestId)
  assert.equal(calls[2].requestId, 'one/story/final/scene-review-facts')
  assert.equal(calls[0].config.thinkingLevel, 'off')
  assert.equal(calls[2].config.thinkingLevel, 'low')
  assert.equal(calls[2].config.model.modelId, 'critic')
  assert.equal(calls[2].config.maxTurns, 1)
  assert.deepEqual(calls[2].config.tools, [])
  assert.deepEqual(calls[2].content, { criteria: ['identity'] })
})
