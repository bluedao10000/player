import assert from 'node:assert/strict'
import test from 'node:test'
import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context'
import { createModels } from '@earendil-works/pi-ai/models'
import { createRegistry, defineDocFamily, Harness } from '@earendil-works/pi-durable'
import { MemoryStorage } from '@earendil-works/pi-durable/storage/memory'
import { createStoryPiAdapter } from '../src/story-pi-adapter.ts'

test('Pi isolates review and composition while reusing the persisted conversation and request key on reattachment', async t => {
  const harness = await Harness.open(new MemoryStorage(), { models: createModels(), registry: createRegistry() }, ctx)
  t.after(() => harness.close(ctx))
  const turns = defineDocFamily({ kind: 'test.story.turn', version: 1, family: true, scope: 'session',
    initial: () => ({}), checkpointWhen: () => true })
  const calls = []
  function adapter(turnId) {
    return createStoryPiAdapter({
      harness, turnId, work: 'bebop', mode: 'storytelling', protocol: 23,
      models: { getModel: () => ({ reasoning: true }) },
      selection: { generate: { provider: 'test', modelId: 'writer' }, review: { provider: 'test', modelId: 'critic' } },
      turn: tx => tx.doc(turns, turnId, null),
      async submit(conversation, requestId, content, route) {
        calls.push({ id: conversation.id, requestId, content: JSON.parse(content), route, config: await conversation.agent(ctx) })
        return { parsed: { ok: true } }
      },
    })
  }
  await adapter('one').phase('compose', 'write', 'renderer', { question: 'where?' })
  await adapter('one').phase('compose', 'write', 'renderer', { question: 'where?' })
  const snapshot = { work_version: 'bebop/17', evidence: [] }
  await adapter('one').runtimePhase('runtime-review-0-facts', 'judge', 'verifier', { criteria: ['identity'], snapshot, history: ['private'] })
  await adapter('two').phase('compose', 'write', 'renderer', { question: 'where?' })
  assert.equal(calls[0].id, calls[1].id)
  assert.notEqual(calls[0].id, calls[2].id)
  assert.notEqual(calls[0].id, calls[3].id)
  assert.deepEqual(calls.map(c => c.route), ['generate', 'generate', 'review', 'generate'])
  assert.equal(calls[0].requestId, 'one/story/final/compose')
  assert.equal(calls[1].requestId, calls[0].requestId)
  assert.equal(calls[2].requestId, 'one/story/final/runtime-review-0-facts')
  assert.equal(calls[0].config.thinkingLevel, 'low')
  assert.equal(calls[2].config.model.modelId, 'critic')
  assert.equal(calls[2].config.maxTurns, 1)
  assert.deepEqual(calls[2].config.tools, [])
  assert.deepEqual(calls[2].content.input, { criteria: ['identity'], snapshot })
})
