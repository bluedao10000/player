import {createHash} from 'node:crypto'
import {isRecord} from './record.ts'
import {freezeStoryUnderstandingState, type StoryUnderstandingState} from './story-understanding-state.ts'

export const STORY_TASK_TRANSITIONS = Object.freeze({
  retrieval: 'evidence',
  evidence: 'understanding',
  understanding: 'reasoning',
  reasoning: 'planning',
  planning: 'composition',
  composition: 'review',
  review: 'complete',
} as const)

export type StoryTaskStage = keyof typeof STORY_TASK_TRANSITIONS

export type StoryTaskOutputs = Record<StoryTaskStage, unknown> & {understanding: StoryUnderstandingState}

type PriorStage = {
  retrieval: never
  evidence: 'retrieval'
  understanding: 'retrieval' | 'evidence'
  reasoning: PriorStage['understanding'] | 'understanding'
  planning: PriorStage['reasoning'] | 'reasoning'
  composition: PriorStage['planning'] | 'planning'
  review: PriorStage['composition'] | 'composition'
}

type Frozen<T> = T extends object ? {readonly [K in keyof T]: Frozen<T[K]>} : T

export type StoryTaskStageContext = {
  taskId: string
  stage: StoryTaskStage
  attempt: number
  signal?: AbortSignal
  previousFailure?: StoryTaskFailure
  recovery?: string
}

export type StoryTaskStages<Outputs extends StoryTaskOutputs> = {
  [Stage in StoryTaskStage]: (
    state: Readonly<Pick<Outputs, PriorStage[Stage]>>,
    context: StoryTaskStageContext,
  ) => Outputs[Stage] | Promise<Outputs[Stage]>
}

export type StoryTaskFailure = Readonly<{
  kind: 'workflow' | 'agent'
  code: string
  message: string
  retryable: boolean
}>

export class StoryTaskStageError extends Error {
  readonly failure: StoryTaskFailure
  readonly stage?: StoryTaskStage
  readonly attempt?: number

  constructor(failure: StoryTaskFailure, stage?: StoryTaskStage, attempt?: number) {
    super(failure.message)
    this.name = 'StoryTaskStageError'
    this.failure = failure
    this.stage = stage
    this.attempt = attempt
  }
}

export class StoryTaskReplayError extends Error {
  readonly stage: StoryTaskStage

  constructor(stage: StoryTaskStage) {
    super(`Story task replay ended before ${stage} completed`)
    this.name = 'StoryTaskReplayError'
    this.stage = stage
  }
}

type Attempt = {stage: StoryTaskStage; attempt: number}

type StoryTaskJournalEntry = Attempt & (
  | {kind: 'output'; value: unknown}
  | {kind: 'failure'; failure: StoryTaskFailure}
  | {kind: 'recovery'; guidance: string | null}
  | {kind: 'recovery_failure'; message: string}
)

type StoryTaskPolicy = Readonly<{maxWorkflowRetries: number; maxAgentRetries: number}>

type CheckpointBody = Readonly<{
  taskId: string
  policy: StoryTaskPolicy
  journal: ReadonlyArray<Readonly<StoryTaskJournalEntry>>
}>

export type StoryTaskCheckpoint = CheckpointBody & (
  | Readonly<{version: 1}>
  | Readonly<{version: 2; identity: string; sha256: string}>
)

function isRetryLimit(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function checkpointDigest(body: CheckpointBody, identity: string) {
  const {taskId, policy, journal} = body
  return createHash('sha256').update(JSON.stringify([2, taskId, identity, policy, journal])).digest('hex')
}

function makeCheckpoint(body: CheckpointBody, identity?: string): StoryTaskCheckpoint {
  if (identity === undefined) return {version: 1, ...body}
  return {version: 2, ...body, identity, sha256: checkpointDigest(body, identity)}
}

export function assertStoryTaskCheckpoint(value: unknown, taskId: string): asserts value is StoryTaskCheckpoint {
  if (!isRecord(value) || value.taskId !== taskId || (value.version !== 1 && value.version !== 2)) {
    throw new Error('Invalid story task checkpoint identity')
  }
  if (!isRecord(value.policy) || !Array.isArray(value.journal)
    || !isRetryLimit(value.policy.maxWorkflowRetries) || !isRetryLimit(value.policy.maxAgentRetries)) {
    throw new Error('Invalid story task checkpoint structure')
  }
  if (value.version === 1 && ('identity' in value || 'sha256' in value)) throw new Error('Invalid legacy story task checkpoint identity')
  if (value.version === 2 && (typeof value.identity !== 'string' || !value.identity.trim()
    || value.sha256 !== checkpointDigest(value as CheckpointBody, value.identity))) {
    throw new Error('Invalid story task checkpoint integrity')
  }
}

/** A task ID identifies one input and should have a single active executor. Saves replace the checkpoint atomically. */
export type StoryTaskCheckpointStore = {
  load(taskId: string): Promise<StoryTaskCheckpoint | undefined>
  save(taskId: string, checkpoint: StoryTaskCheckpoint): Promise<void>
}

export class MemoryStoryTaskCheckpointStore implements StoryTaskCheckpointStore {
  private readonly checkpoints = new Map<string, StoryTaskCheckpoint>()

  async load(taskId: string) {
    return this.checkpoints.get(taskId)
  }

  async save(taskId: string, checkpoint: StoryTaskCheckpoint) {
    this.checkpoints.set(taskId, jsonSnapshot(checkpoint) as StoryTaskCheckpoint)
  }
}

type StoryTaskOptions<Outputs extends StoryTaskOutputs> = Partial<StoryTaskPolicy> & {
  taskId: string
  identity?: string
  validateOutput?: (stage: StoryTaskStage, value: unknown, prior: Readonly<Partial<Outputs>>) => void
  stages: StoryTaskStages<Outputs>
  checkpointStore?: StoryTaskCheckpointStore
  signal?: AbortSignal
  mode?: 'resume' | 'replay'
  isInterruption?: (error: unknown) => boolean
  resolveAgentFailure?: (
    state: Readonly<Partial<Outputs>>,
    context: StoryTaskStageContext & {previousFailure: StoryTaskFailure},
  ) => string | undefined | Promise<string | undefined>
}

function deepFreeze(value: unknown): unknown {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) deepFreeze(child)
    Object.freeze(value)
  }
  return value
}

function jsonSnapshot(value: unknown): unknown {
  return deepFreeze(JSON.parse(JSON.stringify(value)))
}

function retryLimit(value: number) {
  if (!isRetryLimit(value)) throw new TypeError('Story task retry limits must be nonnegative integers')
  return value
}

function classifyFailure(error: unknown): StoryTaskFailure {
  if (error instanceof StoryTaskStageError) return Object.freeze({...error.failure})
  return {kind: 'workflow', code: 'stage_error', message: error instanceof Error ? error.message : String(error), retryable: false}
}

type Cursor = {
  stage: StoryTaskStage | 'complete'
  attempt: number
  workflowRetries: number
  agentRetries: number
  failure?: StoryTaskFailure
  recovery?: string | null
  outputs: Readonly<Partial<StoryTaskOutputs>>
}

function initialCursor(outputs: Cursor['outputs'] = {}, stage: Cursor['stage'] = 'retrieval'): Cursor {
  return {stage, outputs: Object.freeze(outputs), attempt: 1, workflowRetries: 0, agentRetries: 0}
}

function canRetry(cursor: Cursor, policy: StoryTaskPolicy) {
  const {failure} = cursor
  if (!failure?.retryable) return false
  return failure.kind === 'workflow'
    ? cursor.workflowRetries < policy.maxWorkflowRetries
    : cursor.agentRetries < policy.maxAgentRetries && cursor.recovery !== null
}

/** Each stage exclusively owns its output. The reducer commits it once and advances to the next node. */
function reduceJournal(cursor: Cursor, entry: StoryTaskJournalEntry, policy: StoryTaskPolicy): Cursor {
  if (!isRecord(entry) || cursor.stage === 'complete' || cursor.stage !== entry.stage) throw new Error('Invalid story task checkpoint stage')
  if (entry.kind === 'recovery' || entry.kind === 'recovery_failure') {
    if (entry.attempt !== cursor.attempt || cursor.failure?.kind !== 'agent' || cursor.recovery !== undefined || !canRetry(cursor, policy)
      || (entry.kind === 'recovery' ? !(typeof entry.guidance === 'string' || entry.guidance === null) : typeof entry.message !== 'string')) {
      throw new Error('Invalid story task checkpoint recovery')
    }
    if (entry.kind === 'recovery_failure') {
      return {...cursor, failure: Object.freeze({kind: 'agent', code: 'recovery_failed', message: entry.message, retryable: false})}
    }
    return {...cursor, recovery: entry.guidance}
  }
  if (cursor.failure) {
    if (!canRetry(cursor, policy) || (cursor.failure.kind === 'agent' && cursor.recovery === undefined)) {
      throw new Error('Invalid story task checkpoint retry')
    }
    cursor = {
      stage: cursor.stage,
      outputs: cursor.outputs,
      attempt: cursor.attempt + 1,
      workflowRetries: cursor.workflowRetries + Number(cursor.failure.kind === 'workflow'),
      agentRetries: cursor.agentRetries + Number(cursor.failure.kind === 'agent'),
    }
  }
  if (entry.attempt !== cursor.attempt) throw new Error('Invalid story task checkpoint attempt')
  if (entry.kind === 'failure') {
    const {failure} = entry
    if (!isRecord(failure) || !['agent', 'workflow'].includes(failure.kind) || typeof failure.message !== 'string'
      || typeof failure.code !== 'string' || typeof failure.retryable !== 'boolean') {
      throw new Error('Invalid story task checkpoint failure')
    }
    return {...cursor, failure: Object.freeze({...failure})}
  }
  if (entry.kind !== 'output' || entry.value === undefined) throw new Error('Invalid story task checkpoint entry')
  const value = entry.stage === 'understanding' ? freezeStoryUnderstandingState(entry.value) : jsonSnapshot(entry.value)
  return initialCursor({...cursor.outputs, [entry.stage]: value}, STORY_TASK_TRANSITIONS[entry.stage])
}

/** Resume recorded attempts in order. Replay mode never invokes a stage or a failure resolver. */
export async function runStoryTask<Outputs extends StoryTaskOutputs>(options: StoryTaskOptions<Outputs>): Promise<Frozen<Outputs>> {
  const {taskId, stages, checkpointStore, signal, mode = 'resume', resolveAgentFailure, isInterruption} = options
  const {identity, validateOutput} = options
  if (identity !== undefined && (typeof identity !== 'string' || !identity.trim())) throw new TypeError('Invalid story task input identity')
  const saved = await checkpointStore?.load(taskId)
  if (saved !== undefined) {
    assertStoryTaskCheckpoint(saved, taskId)
    if ((saved.version === 2 ? saved.identity : undefined) !== identity) throw new Error('Story task checkpoint input identity mismatch')
  }
  const policy = Object.freeze({
    maxWorkflowRetries: retryLimit(saved?.policy.maxWorkflowRetries ?? options.maxWorkflowRetries ?? 1),
    maxAgentRetries: retryLimit(saved?.policy.maxAgentRetries ?? options.maxAgentRetries ?? 1),
  })
  let journal = saved?.journal ?? []
  function checkOutput(stage: StoryTaskStage, value: unknown, prior: Cursor['outputs'], code: string) {
    try {
      validateOutput?.(stage, value, prior as Readonly<Partial<Outputs>>)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      throw new StoryTaskStageError({kind: 'workflow', code, retryable: false, message}, stage)
    }
  }
  let cursor = initialCursor()
  for (const entry of journal) {
    const next = reduceJournal(cursor, entry, policy)
    if (entry.kind === 'output') checkOutput(entry.stage, next.outputs[entry.stage], cursor.outputs, 'invalid_checkpoint_output')
    cursor = next
  }
  async function record(entry: StoryTaskJournalEntry) {
    const nextCursor = reduceJournal(cursor, entry, policy)
    const nextJournal = Object.freeze([...journal, entry])
    await checkpointStore?.save(taskId, makeCheckpoint({taskId, policy, journal: nextJournal}, identity))
    cursor = nextCursor
    journal = nextJournal
  }
  while (cursor.stage !== 'complete') {
    const {stage, failure, recovery} = cursor
    if (failure && !canRetry(cursor, policy)) throw new StoryTaskStageError(failure, stage, cursor.attempt)
    if (mode === 'replay') throw new StoryTaskReplayError(stage)
    signal?.throwIfAborted()
    const attempt = cursor.attempt + Number(Boolean(failure))
    const context = {taskId, stage, attempt, signal, previousFailure: failure, recovery: recovery ?? undefined}
    if (failure?.kind === 'agent' && recovery === undefined) {
      let guidance: string | undefined
      try {
        guidance = await resolveAgentFailure?.(cursor.outputs as Readonly<Partial<Outputs>>, {...context, previousFailure: failure})
      } catch (error) {
        signal?.throwIfAborted()
        if (isInterruption?.(error)) throw error
        await record({stage, attempt: cursor.attempt, kind: 'recovery_failure', message: classifyFailure(error).message})
        continue
      }
      await record({stage, attempt: cursor.attempt, kind: 'recovery', guidance: guidance?.trim() || null})
      continue
    }
    let output: unknown
    try {
      const run = stages[stage] as (state: Cursor['outputs'], context: StoryTaskStageContext) => unknown
      const rawOutput = await run(cursor.outputs, context)
      output = stage === 'understanding' ? freezeStoryUnderstandingState(rawOutput) : jsonSnapshot(rawOutput)
      checkOutput(stage, output, cursor.outputs, 'invalid_stage_output')
    } catch (error) {
      signal?.throwIfAborted()
      if (isInterruption?.(error)) throw error
      await record({stage, attempt, kind: 'failure', failure: classifyFailure(error)})
      continue
    }
    await record({stage, attempt, kind: 'output', value: output})
    signal?.throwIfAborted()
  }
  return cursor.outputs as Frozen<Outputs>
}
