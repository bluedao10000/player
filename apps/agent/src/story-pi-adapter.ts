import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import type { Models } from '@earendil-works/pi-ai/models'
import { configure, type Conversation, type ConversationId, type Harness, type ModelRef, type Tx } from '@earendil-works/pi-durable'
import type { RuntimePhase } from './story-runtime-review.ts'
import { withStoryRuntimeWire, type RuntimeRawPhase } from './story-runtime-wire.ts'

type Route = 'generate' | 'review'
type PiStorySession = {
  harness: Harness
  turnId: string
  /** Foundation scopes each prompt. Omit for pinned historical protocols. */
  work?: string
  mode: string
  protocol?: 21 | 22 | 23
  models: Models
  selection: Record<Route, ModelRef>
  /** Loads the existing Pi turn document and enforces the host cancellation guard. */
  turn(tx: Tx): Promise<{ wholePhases?: Record<string, number> }>
  submit(agent: Conversation, requestId: string, content: string, route: Route): Promise<{ parsed: unknown; raw?: string }>
}

function needsReasoning(stage: string, role: 'renderer' | 'verifier', session: PiStorySession) {
  if (role === 'verifier' && stage !== 'sources' && stage !== 'brief') return true
  if (session.protocol !== 23) return false
  if (stage === 'direct-revise' || stage === 'correct-paragraph') return true
  return session.mode === 'storytelling' && ['story-plan', 'story-plan-repair', 'compose', 'revise'].includes(stage)
}

/** Each task owns one Pi conversation. Pi persists the conversation and its
 * submissions under the original keys so old turns can reattach after restart. */
export function createStoryPiAdapter(session: PiStorySession) {
  const { harness, turnId, work } = session
  const context = BACKGROUND_CONTEXT
  const submit: RuntimeRawPhase = async (stage, instructions, role, payload) => {
    const route = role === 'verifier' ? 'review' : 'generate'
    const id = await harness.commit(async tx => {
      const turn = await session.turn(tx)
      turn.wholePhases ??= {}
      const phases = turn.wholePhases
      if (Object.hasOwn(phases, stage)) return phases[stage] as ConversationId

      const conversation = await tx.createConversation({ ownership: { kind: 'ownerless' } })
      const model = session.selection[route]
      const reasoning = needsReasoning(stage, role, session) && session.models.getModel(model.provider, model.modelId)?.reasoning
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
    return { parsed: result.parsed, raw: result.raw }
  }
  const phase: RuntimePhase = async (...args) => (await submit(...args)).parsed
  return { phase, runtimePhase: withStoryRuntimeWire(phase, submit, work) }
}
