import type { Context } from '@earendil-works/chord/context'
import type { Models } from '@earendil-works/pi-ai/models'
import { configure, type AgentChange, type Conversation, type Harness, type ModelRef, type Tx } from '@earendil-works/pi-durable'

export class PinnedModelUnavailable extends Error {
  constructor(ref?: ModelRef) {
    super(`未完成的 Pi 请求使用 ${ref?.provider ?? '?'}/${ref?.modelId ?? '?'}。请恢复原供应商端点、账户、协议和模型配置后重试此请求。`)
  }
}

// Existing requests keep their model and their committed results. A new step in
// an existing SQLite conversation can select a different generator or reviewer.
export async function submitContentStep(harness: Harness, conversation: Conversation, models: Models,
  agent: AgentChange, requestId: string, content: string, context: Context, guard?: (tx: Tx) => Promise<void>,
  onSubmitted?: () => Promise<void>) {
  const {id: initialId, submitted} = await conversation.commit(async tx => {
    await guard?.(tx)
    const existing = await tx.submissionByRequest(conversation.id, requestId)
    if (existing) return {id: existing.id, submitted: false}
    await configure(tx, conversation.id, agent)
    const id = await conversation.submit(tx, {type:'input', requestId, content, whenBusy:'reject'})
    return {id, submitted: true}
  }, context)
  if (submitted) await onSubmitted?.()
  let id = initialId
  for (;;) {
    const submission = await harness.submission(id, context)
    if (!submission) throw Error('Pi 请求不存在')
    const result = await submission.wait(context)
    if (result.status !== 'unanswered' || result.reason !== 'no_model') return result
    // pi-durable settles no_model before any HTTP dispatch and retains the
    // unanswered transcript, including tool results. After the original route
    // is restored, continue that transcript without duplicating the question.
    const ref = (await conversation.agent(context)).model
    const resumeId = requestId + '/restore-model/' + result.id
    id = await conversation.commit(async tx => {
      await guard?.(tx)
      const resumed = await tx.submissionByRequest(conversation.id, resumeId)
      if (resumed) return resumed.id
      if (!ref || !models.getModel(ref.provider, ref.modelId)) throw new PinnedModelUnavailable(ref)
      return conversation.submit(tx, {type:'continue', requestId:resumeId})
    }, context)
  }
}
