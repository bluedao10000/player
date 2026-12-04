import { createHash, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { join } from 'node:path'
import { BACKGROUND_CONTEXT, withAbortSignal } from '@earendil-works/chord/context'
import { createModels } from '@earendil-works/pi-ai/models'
import { AssistantEntry, createRegistry, defineDocFamily, Harness } from '@earendil-works/pi-durable'
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node'
import type { ExplorationCard } from '@anime/shared/exploration'
import { registerDurableContent } from './content-provider.ts'
import { submitContentStep } from './durable-content.ts'
import { createAnimeDomainService } from './anime-domain-service.ts'
import { OriginalSceneError } from './original-scene.ts'
import { isRecord } from './record.ts'
import { readRequestText } from './request-body.ts'
import { createStoryPiAdapter } from './story-pi-adapter.ts'
import { buildRuntimeUnderstanding, collectRuntimeEvidence } from './story-runtime-evidence.ts'
import { readPriorUnderstanding, understandingDigest, type WorkUnderstandingProjection } from './story-work-understanding.ts'
import type { RuntimePhase } from './story-runtime-review.ts'
import { sceneEvidence } from './story-worldbook.ts'

type SceneInput = {
  turnId: string; sessionId: string; branchId: string; work: string; version: number; revision: number
  question: string; state: Record<string, unknown>; cards: ExplorationCard[]; castNames?: string[]
  previousUnderstanding?: WorkUnderstandingProjection; understandingAncestorId?: string
}
class InvalidRequest extends Error {}
class RequestConflict extends Error {}
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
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

export async function runScene(dir: string, input: SceneInput, digest: string, register = registerDurableContent) {
  const models = createModels()
  const selection = register(models, input.turnId, 'original-scene', 'story', true)
  const ctx = BACKGROUND_CONTEXT
  const harness = await Harness.open(await openNodeSqliteStorage(join(dir, 'scene-' + input.turnId + '.sqlite')), {models, registry:createRegistry()}, ctx)
  const deadline = withAbortSignal(AbortSignal.timeout(8 * 60_000), ctx)
  try {
    const saved = await harness.commit(async tx => {
      const doc = await tx.doc(scenes, input.turnId, null)
      if (doc.digest && doc.digest !== digest) throw new RequestConflict()
      doc.digest = digest
      if (doc.result && doc.resultDigest && doc.resultDigest !== understandingDigest([digest,doc.result]))
        throw new Error('Stored scene approval receipt differs from the completed turn')
      return doc.result
    }, ctx)
    if (saved) return JSON.parse(saved)
    harness.resume()
    const {phase:submit} = createStoryPiAdapter({
      harness, models, selection, turnId: input.turnId, mode:'storytelling',
      turn: tx => tx.doc(scenes, input.turnId, null),
      async submit(conversation, requestId, content, role) {
        const result = await submitContentStep(harness, conversation, models, {model:selection[role]}, requestId, content, deadline)
        if (result.type === 'write' || result.status !== 'done') throw Error('Scene model step incomplete')
        const answer = await conversation.commit(tx => tx.entry(AssistantEntry, result.answer), ctx)
        const message = answer?.model?.[0]
        if (message?.role !== 'assistant' || message.stopReason !== 'stop') throw Error('Scene model output incomplete')
        const raw = message.content.flatMap(item => item.type === 'text' ? item.text : []).join('').trim()
        try { return {parsed:JSON.parse(raw.replace(/^```(?:json)?\s*|\s*```$/gi,'')),raw} } catch { return {parsed:null,raw} }
      },
    })
    const phase:RuntimePhase = async (stage,instructions,role,payload) => {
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
      return result
    } catch (error) {
      await harness.commit(async tx => { (await tx.doc(scenes,input.turnId,null)).expertTrace = JSON.stringify(service.trace()) },ctx)
      throw error
    }
  } finally {
    await harness.close(ctx)
  }
}

export function storySceneHandler(dir: string, execute = runScene) {
  const active = new Map<string,{digest:string; promise:ReturnType<typeof runScene>}>()
  const hash = (value:string) => createHash('sha256').update(value).digest()
  return async (req: IncomingMessage, res: ServerResponse, token: string | undefined) => {
    if (!token || token.length < 32 || !timingSafeEqual(hash(req.headers.authorization ?? ''), hash('Bearer '+token))) {
      res.writeHead(403).end()
      return
    }
    try {
      const raw = await readRequestText(req,res,1024*1024)
      if (raw === null) return
      const input = readScene(JSON.parse(raw))
      const digest = fingerprint(input)
      const current = active.get(input.turnId)
      if (current && current.digest !== digest) throw new RequestConflict()
      const promise = current?.promise ?? execute(dir,input,digest).finally(() => active.delete(input.turnId))
      if (!current) active.set(input.turnId,{digest,promise})
      const result = await promise
      res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify(result))
    } catch (error) {
      if (error instanceof OriginalSceneError) res.writeHead(422,{'Content-Type':'application/json'}).end(JSON.stringify({stage:error.stage,issues:error.issues}))
      else if (error instanceof RequestConflict) res.writeHead(409).end()
      else if (error instanceof InvalidRequest || error instanceof SyntaxError) res.writeHead(400).end()
      else res.writeHead(503).end()
    }
  }
}
