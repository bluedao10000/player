import { dirname } from 'node:path'
import { BACKGROUND_CONTEXT, withAbortSignal } from '@earendil-works/chord/context'
import { Harness } from '@earendil-works/pi-durable'
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node'
import { waitForStreamUsage } from './model-api.ts'
import { validateStateDatabase } from './sqlite-runtime.ts'

export class StageDeadlineError extends Error {
  constructor() {
    super('Stage deadline exceeded')
    this.name = 'StageDeadlineError'
  }
}

export function stageDeadline(duration: number | AbortSignal) {
  const signal = typeof duration === 'number' ? AbortSignal.timeout(duration) : duration
  function check() {
    if (signal.aborted) throw new StageDeadlineError()
  }
  return { signal, context: withAbortSignal(signal, BACKGROUND_CONTEXT), check }
}

export type StageDeadline = ReturnType<typeof stageDeadline>
export const cleanupContext = () => withAbortSignal(AbortSignal.timeout(10_000), BACKGROUND_CONTEXT)

const failedCleanup = new Map<string, object>()

export function hasFailedStageCleanup(dir: string) {
  return [...failedCleanup.keys()].some(path => dirname(path) === dir)
}

export async function openStageHarness(path: string, options: Parameters<typeof Harness.open>[1], deadline?: StageDeadline) {
  if (failedCleanup.has(path)) throw new Error('Stage storage is unavailable after failed cleanup')
  deadline?.check()
  validateStateDatabase(path)
  const storage = await openNodeSqliteStorage(path)
  try {
    deadline?.check()
    return await Harness.open(storage, options, deadline?.context ?? BACKGROUND_CONTEXT)
  } catch (error) {
    try {
      await storage.close(cleanupContext())
    } catch (closeError) {
      failedCleanup.set(path, storage)
      throw closeError
    }
    deadline?.check()
    throw error
  }
}

export async function closeStageHarness(path: string, harness: Harness, deadline?: StageDeadline) {
  const cleanup = cleanupContext()
  try {
    try {
      await harness.close(cleanup)
    } catch (error) {
      if (!cleanup.abortSignal?.aborted) throw error
      // Pi bounds the waiter, while the memoized close continues in the background.
      await harness.close(BACKGROUND_CONTEXT)
    }
  } catch (error) {
    failedCleanup.set(path, harness)
    throw error
  } finally {
    // The SDK can stop waiting for response cancellation while settlement is still running.
    if (deadline) await waitForStreamUsage(deadline.signal)
  }
}
