import { createHash } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { awaitWithContext } from '@earendil-works/chord/context'
import { join } from 'node:path'
import { createModels } from '@earendil-works/pi-ai/models'
import { AssistantEntry, createRegistry, defineDocFamily } from '@earendil-works/pi-durable'
import type { ExplorationCard } from '@anime/shared/exploration'
import { registerDurableContent } from './content-provider.ts'
import { submitContentStep } from './durable-content.ts'
import { createAnimeDomainService } from './anime-domain-service.ts'
import { OriginalSceneError } from './original-scene.ts'
import { isRecord } from './record.ts'
import { readRequestText, jsonResponse, agentError } from './request-body.ts'
import { createStoryPiAdapter } from './story-pi-adapter.ts'
import { buildRuntimeUnderstanding, collectRuntimeEvidence } from './story-runtime-evidence.ts'
import { readPriorUnderstanding, understandingDigest, type WorkUnderstandingProjection } from './story-work-understanding.ts'
import type { RuntimePhase } from './story-runtime-review.ts'
import { sceneEvidence } from './story-worldbook.ts'
import { uuid, validBearer } from './internal-auth.ts'
import { createAdmission, type Admission } from './admission.ts'
import { sceneTimeout } from './agent-config.ts'
import { closeStageHarness, openStageHarness, stageDeadline, StageDeadlineError, type StageDeadline } from './stage-deadline.ts'

type SceneInput = {
  turnId: string; sessionId: string; branchId: string; work: string; version: number; revision: number
  question: string; state: Record<string, unknown>; cards: ExplorationCard[]; castNames?: string[]
  previousUnderstanding?: WorkUnderstandingProjection; understandingAncestorId?: string
}
class InvalidRequest extends Error {}
class RequestConflict extends Error {}
const scenes = defineDocFamily<{digest?:string; wholePhases?:Record<string,number>; phaseBindings?:Record<string,string>; result?:string; resultDigest?:string; understandingRevision?:string; expertTrace?:string; diagnostics?:{stage:string;issues:string[]}[]}, null>({
  kind:'folio.story.original-scene', version:1, family:true, scope:'session', initial:()=>({}), checkpointWhen:()=>true,
})

/** A Pi request key can only be reused for an identical stage contract and candidate.
 * Existing unbound conversations remain available as historical receipts. */
export function bindScenePhase(doc: {wholePhases?:Record<string,number>; phaseBindings?:Record<string,string>}, stage:string, fingerprint:string) {
  doc.phaseBindings ??= {}
  if (!Object.hasOwn(doc.phaseBindings,stage)) doc.phaseBindings[stage] = Object.hasOwn(doc.wholePhases ?? {},stage) ? 'unbound' : fingerprint
  return doc.phaseBindings[stage] === fingerprint ? stage : stage + '-input-' + fingerprint
}

function readScene(value: unknown): SceneInput {
  if (!isRecord(value) || ![value.turnId,value.sessionId,value.branchId].every(id => typeof id === 'string' && uuid.test(id))
    || typeof value.work !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value.work)
    || !Number.isSafeInteger(value.version) || Number(value.version) < 1 || !Number.isSafeInteger(value.revision) || Number(value.revision) < 0
    || typeof value.question !== 'string' || !value.question.trim() || Array.from(value.question).length > 1500
    || value.castNames !== undefined && (!Array.isArray(value.castNames) || value.castNames.length > 128
      || !value.castNames.every(name => typeof name === 'string' && name.trim() && name.length <= 500))
    || value.understandingAncestorId !== undefined && (typeof value.understandingAncestorId !== 'string' || !uuid.test(value.understandingAncestorId))
    || !isRecord(value.state) || !Array.isArray(value.cards) || value.cards.length > 16
    || !value.cards.every(card => isRecord(card) && ['id','kind','title','text','href','source'].every(key => typeof card[key] === 'string'))) {
    throw new InvalidRequest('Invalid scene request')
  }
  if (value.previousUnderstanding !== undefined) readPriorUnderstanding(value.previousUnderstanding)
  return value as SceneInput
}

function fingerprint(input: SceneInput) {
  return createHash('sha256').update(JSON.stringify(input, (_key,value: unknown) =>
    isRecord(value) ? Object.fromEntries(Object.entries(value).sort(([a],[b])=>a < b ? -1 : a > b ? 1 : 0)) : value)).digest('hex')
}

export async function runScene(dir: string, input: SceneInput, digest: string, register = registerDurableContent,
  deadline = stageDeadline(sceneTimeout())) {
  deadline.check()
  const { context: ctx, signal } = deadline
  const models = createModels()
  const selection = register(models, input.turnId, 'original-scene', 'story', true, signal)
  const path = join(dir, 'scene-' + input.turnId + '.sqlite')
  const harness = await openStageHarness(path, {models, registry:createRegistry()}, deadline)
  try {
    deadline.check()
    const saved = await harness.commit(async tx => {
      const doc = await tx.doc(scenes, input.turnId, null)
      if (doc.digest && doc.digest !== digest) throw new RequestConflict()
      doc.digest = digest
      if (doc.result && doc.resultDigest && doc.resultDigest !== understandingDigest([digest,doc.result]))
        throw new Error('Stored scene approval receipt differs from the completed turn')
      return doc.result
    }, ctx)
    deadline.check()
    if (saved) return JSON.parse(saved)
    harness.resume()
    const {phase:submit} = createStoryPiAdapter({
      harness, models, selection, turnId: input.turnId,
      turn: tx => tx.doc(scenes, input.turnId, null),
      async submit(conversation, requestId, content, role) {
        const result = await submitContentStep(harness, conversation, models, {model:selection[role]}, requestId, content, ctx)
        if (result.type === 'write' || result.status !== 'done') throw Error('Scene model step incomplete')
        const answer = await conversation.commit(tx => tx.entry(AssistantEntry, result.answer), ctx)
        const message = answer?.model?.[0]
        if (message?.role !== 'assistant' || message.stopReason !== 'stop') throw Error('Scene model output incomplete')
        const raw = message.content.flatMap(item => item.type === 'text' ? item.text : []).join('').trim()
        try { return {parsed:JSON.parse(raw.replace(/^```(?:json)?\s*|\s*```$/gi,'')),raw} } catch { return {parsed:null,raw} }
      },
    }, ctx)
    const phase:RuntimePhase = async (stage,instructions,role,payload) => {
      deadline.check()
      const fingerprint = understandingDigest([instructions,role,payload])
      const key = await harness.commit(async tx => bindScenePhase(await tx.doc(scenes,input.turnId,null),stage,fingerprint),ctx)
      return submit(key,instructions,role,payload)
    }
    const cards = sceneEvidence(input.cards, input.work, input.version, input.question)
    if (!cards.length) throw new InvalidRequest('Source turn has no usable published evidence')
    const evidence = collectRuntimeEvidence(cards, {work:input.work, primaryCardIds:cards.map(card=>card.id), castNames:input.castNames})
    const understanding = await buildRuntimeUnderstanding(evidence, input.question,
      (instructions,payload) => phase('scene-understanding',instructions,'renderer',payload), 2)
    const service = createAnimeDomainService({...input,cards,understanding,phase,diagnostics:async row => {
      await harness.commit(async tx => {
        const doc = await tx.doc(scenes,input.turnId,null)
        doc.diagnostics ??= []
        if (!doc.diagnostics.some(entry => entry.stage === row.stage && JSON.stringify(entry.issues) === JSON.stringify(row.issues))) {
          doc.diagnostics.push({stage:row.stage,issues:[...row.issues]})
        }
      },ctx)
    }},input.previousUnderstanding)
    await harness.commit(async tx => { (await tx.doc(scenes,input.turnId,null)).understandingRevision ??= JSON.stringify(service.understanding) },ctx)
    try {
      const {output} = await service.tools.create_scene()
      const result = {...output, understanding:service.understanding}
      await harness.commit(async tx => {
        const doc = await tx.doc(scenes,input.turnId,null)
        doc.result = JSON.stringify(result)
        doc.resultDigest = understandingDigest([digest,doc.result])
        doc.expertTrace = JSON.stringify(service.trace())
      },ctx)
      deadline.check()
      return result
    } catch (error) {
      deadline.check()
      await harness.commit(async tx => { (await tx.doc(scenes,input.turnId,null)).expertTrace = JSON.stringify(service.trace()) },ctx)
      throw error
    }
  } catch (error) {
    deadline.check()
    throw error
  } finally {
    await closeStageHarness(path, harness, deadline)
  }
}

export function storySceneHandler(dir: string, execute = runScene,
  admission: Admission = createAdmission(2, 2), timeoutMs?: number) {
  const active = new Map<string, { digest: string; promise: ReturnType<typeof runScene>; deadline: StageDeadline }>()
  return async (req: IncomingMessage, res: ServerResponse, token: string | undefined) => {
    res.setHeader('Cache-Control', 'no-store')
    if (!token || token.length < 32 || !validBearer(req, token)) {
      agentError(res, 403, 'forbidden')
      return
    }
    let input: SceneInput
    try {
      const raw = await readRequestText(req, res, 1024 * 1024)
      if (raw === null) return
      input = readScene(JSON.parse(raw))
    } catch {
      agentError(res, 400, 'invalid_request')
      return
    }
    const digest = fingerprint(input)
    let current = active.get(input.turnId)
    if (current && current.digest !== digest) {
      agentError(res, 409, 'scene_conflict')
      return
    }
    if (!current) {
      const duration = timeoutMs ?? sceneTimeout()
      const release = admission.tryAcquire('scene')
      if (!release) {
        agentError(res, 429, 'busy')
        return
      }
      const deadline = stageDeadline(duration)
      const promise = Promise.resolve().then(async () => {
        try {
          deadline.check()
          const result = await execute(dir, input, digest, undefined, deadline)
          deadline.check()
          return result
        } catch (error) {
          deadline.check()
          throw error
        } finally {
          active.delete(input.turnId)
          release()
        }
      })
      current = { digest, promise, deadline }
      active.set(input.turnId, current)
    }
    try {
      const result = await awaitWithContext(current.promise, current.deadline.context)
      current.deadline.check()
      jsonResponse(res, 200, result)
    } catch (error) {
      if (current.deadline.signal.aborted || error instanceof StageDeadlineError) agentError(res, 504, 'deadline_exceeded')
      else if (error instanceof OriginalSceneError) jsonResponse(res, 422, {stage:error.stage, issues:error.issues})
      else if (error instanceof RequestConflict) agentError(res, 409, 'scene_conflict')
      else if (error instanceof InvalidRequest) agentError(res, 400, 'invalid_request')
      else agentError(res, 503, 'unavailable')
    }
  }
}
