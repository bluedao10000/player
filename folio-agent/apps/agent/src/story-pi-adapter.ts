import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import type { Models } from '@earendil-works/pi-ai/models'
import { configure, type Conversation, type ConversationId, type Harness, type ModelRef, type Tx } from '@earendil-works/pi-durable'
import type { RuntimePhase } from './story-runtime-review.ts'

type Route = 'generate' | 'review'
type PiStorySession = {
  harness: Harness
  turnId: string
  models: Models
  selection: Record<Route, ModelRef>
  /** Loads the existing Pi turn document and enforces the host cancellation guard. */
  turn(tx: Tx): Promise<{ wholePhases?: Record<string, number> }>
  submit(agent: Conversation, requestId: string, content: string, route: Route): Promise<{ parsed: unknown; raw?: string }>
}

/** Each task owns one Pi conversation. Pi persists the conversation and its
 * submissions under the original keys so old turns can reattach after restart. */
export function createStoryPiAdapter(session: PiStorySession, context = BACKGROUND_CONTEXT) {
  const { harness, turnId } = session
  const phase: RuntimePhase = async (stage, instructions, role, payload) => {
    context.abortSignal?.throwIfAborted()
    const route = role === 'verifier' ? 'review' : 'generate'
    const id = await harness.commit(async tx => {
      const turn = await session.turn(tx)
      turn.wholePhases ??= {}
      const phases = turn.wholePhases
      if (Object.hasOwn(phases, stage)) return phases[stage] as ConversationId

      const conversation = await tx.createConversation({ ownership: { kind: 'ownerless' } })
      const model = session.selection[route]
      const reasoning = role === 'verifier' && session.models.getModel(model.provider, model.modelId)?.reasoning
      await configure(tx, conversation.id, {
        model, tools: [], extensions: [], instructions, maxTurns: 1,
        thinkingLevel: reasoning ? 'low' : 'off', compaction: { enabled: false },
      })
      phases[stage] = conversation.id
      return conversation.id
    }, context)
    const agent = await harness.conversation(id, context)
    if (!agent) throw Error('终稿核验回合不存在')
    const result = await session.submit(agent, turnId + '/story/final/' + stage, JSON.stringify(payload), route)
    return result.parsed
  }
  return { phase }
}
